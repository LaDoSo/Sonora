'use strict'
// node tests/test_meters.cjs web [--measure]
// Uses real studio command handlers and a silent, frame-stepped VM.
// Only --measure accepts a failed behavioral check on the old source.
const {fixture,hz,frames,drain}=require('./phase_clock.cjs')
const assert=require('node:assert/strict')
const web=process.argv[2]||'web',result={web,hz,checks:[],data:{}}
const check=(name,ok,data)=>{result.checks.push({name,ok:!!ok});result.data[name]=data}
const near=(a,b,tol=1e-6)=>Math.abs(a-b)<tol
const cap=.8
const measurement=peak=>({output_gain:Math.min(1,cap/peak),peak})
const sum=request=>request.tracks.reduce((n,t)=>n+JSON.parse(t.path).peak*t.gain,0)
async function boot(n=2,peak=cap){
 const s=fixture(web)
 await s.add(...Array.from({length:n},(_,i)=>s.clip(i+1,{peak})))
 await s.cmd('play');await s.tick(500)
 const base=s.sandbox.rpc,q={calls:[],live:0,max:0}
 s.sandbox.rpc=(op,args)=>{
  if(op!=='headroom')return base(op,args)
  const request=structuredClone(args)
  return new Promise((resolve,reject)=>{
   q.live++;q.max=Math.max(q.live,q.max)
   q.calls.push({frame:s.now,request,resolve,reject,done:false})
  })
 }
 q.complete=async(i,value)=>{
  const call=q.calls.at(i);assert(call&&!call.done,'release exactly one existing request')
  call.done=true;q.live--;call.finished=s.now
  if(value==='fail')call.reject(Error('injected failure'))
  else call.resolve(value===undefined?measurement(sum(call.request)):value)
  await drain()
 }
 q.finish=async()=>{
  while(q.live){assert(q.calls.length<=100,'retry loop');await q.complete(q.calls.findIndex(x=>!x.done))}
 }
 q.gains=()=>q.calls.map(c=>c.request.tracks[0].gain)
 s.q=q;s.adj=(value,preview=false,id=1)=>s.cmd('adjust',{...(id?{uid:s.track(id).uid}:{group:'other'}),value,preview,k:'gain'})
 s.level=()=>s.run('dryGain');s.peak=()=>s.run('dryPeak');return s
}
async function backlog(){
 const s=await boot(),q=s.q,start=s.now,stamp=s.run('stamp'),origin=s.origin
 for(let i=0;i<30;i++){await s.adj((76+i)/100);await s.tick(4)}
 const during=q.live,coarse=s.level(),last=1.05
 await s.tick(600);await q.complete(0,measurement(.7));const stale=s.level()
 assert(q.calls.length>1,'latest commit must be scheduled')
 await s.tick(120);await q.complete(-1,measurement(1.09));const latest=s.level()
 await q.finish();await s.tick(200)
 const times=q.calls.map(t=>t.frame-start)
 check('thirty_commits',during===1&&q.max===1&&q.calls.length===2&&q.gains().at(-1)===last,
  {commits:30,activeAtEnd:during,concurrent:q.max,total:q.calls.length,firstTrackGains:q.gains(),requestFrames:times})
 check('stale_success',near(coarse,cap/(cap*(.75+last)))&&stale===coarse&&near(latest,.8/1.09)&&latest===s.level()&&near(s.output.value,latest,1e-4),
  {coarse,stale,latest,settled:s.output.value})
 check('transport_and_history',s.state().playing&&s.origin===origin&&s.run('stamp')===stamp+30&&s.track(1).gain===last&&s.run('historyStack.at(-1).list[0].gain')===1.04,
  {start:origin,after:s.origin,tracked:s.track(1).gain,saves:s.run('stamp')-stamp,undoGain:s.run('historyStack.at(-1).list[0].gain')})
 const a=await boot(1),r=a.q
 for(let id=2;id<=10;id++){await a.add(a.clip(id,{peak:.8}));await a.tick(10)}
 const waiting=a.state(),low=a.level();await r.finish()
 check('nine_adds',r.max===1&&r.calls.length===2&&r.calls.at(-1).request.tracks.length===10&&waiting.connected.length===10&&near(low,.8/6),
  {max:r.max,trackCounts:r.calls.map(c=>c.request.tracks.length),gainDuringWait:low,connected:waiting.connected.length})
}
async function drags(){
 const s=await boot(),q=s.q,stamp=s.run('stamp')
 for(let i=0;i<45;i++){await s.adj((76+i)/100,true);await s.tick(8)}
 const saved=s.run('snapshot().list[0].gain'),pre=q.calls.length,previewGain=s.level()
 await s.adj(1.2);const immediate=q.calls.length
 await s.tick(900);await q.finish()
 const history=s.run('historyStack.at(-1).list[0].gain'),commits=s.run('stamp')-stamp
 check('same_value_commit',pre===0&&immediate===1&&q.calls.length===1&&q.gains()[0]===1.2&&near(previewGain,1/1.95)&&saved===.75&&history===.75&&commits===1,
  {previews:45,pre,immediate,all:q.gains(),previewGain,saved,history,commits})
 await s.cmd('undo');const undo=s.track(1).gain;await s.cmd('redo');const redo=s.track(1).gain
 check('undo_redo',undo===.75&&redo===1.2&&s.state().playing,{undo,redo})
 const a=await boot(),r=a.q
 await a.adj(.84);await a.tick(10);await a.adj(.94,true);await a.tick(300)
 await a.adj(1.44,true);const finalFrame=a.now
 await a.tick(10);await r.complete(0,measurement(.65));await a.tick(245)
 const premature=r.calls.length;await a.tick(8)
 const silence=r.calls.length;await a.tick(350);await r.finish()
 check('drag_replaces_waiting',premature===1&&silence===2&&r.max===1&&r.calls.length===2&&r.gains().at(-1)===1.44,
  {callsAt255ms:premature,callsAt263ms:silence,max:r.max,gains:r.gains(),msAfterFinal:r.calls.map(c=>(c.frame-finalFrame)*1000/hz)})
 for(const again of ['commit','preview']){
  const b=await boot(),m=b.q
  await b.adj(.91);await b.tick(45);await b.adj(1.16);await b.tick(90);await b.adj(.91,again==='preview')
  await m.complete(0,measurement(.93));const first=b.level();await b.tick(350);await m.finish()
  check('return_to_A_'+again,m.calls.length===1&&near(first,.8/.93)&&first===b.level(),{calls:m.gains(),first,settled:b.level()})
 }
}
async function cancellation(){
 for(const choice of ['mute','solo','group_mute','low_group','remove','clear','bars','tempo']){
  const s=await boot(),q=s.q
  await s.adj(.84);await s.adj(.97);let job,g
  if(choice==='group_mute')await s.cmd('mute',{group:'other'})
  else if(choice==='low_group')await s.adj(.2,false,0)
  else if(choice==='clear')await s.cmd('clear')
  else if(choice==='bars'){await s.cmd('stop');await s.cmd('bars',{value:3})}
  else if(choice==='tempo'){g=s.hold(1,132);job=s.cmd('tempo',{value:132});await drain();assert(g.waiting)}
  else await s.cmd(choice,{uid:s.track(1).uid})
  const before=s.level();await s.tick(600);await q.complete(0,measurement(.63));await s.tick(500)
  const after=s.level(),count=q.calls.length
  await q.finish();const settled=s.level()
  if(g){g.release();await job;await q.finish()}
  const inactive=!['clear','bars','tempo'].includes(choice)
  check('supersede_'+choice,count===1&&before===after&&before===settled&&(!inactive||before===1),{calls:count,before,after,settled})
 }
}
async function errors(){
 const s=await boot(),q=s.q
 await s.adj(.9);await s.adj(1.1);await s.adj(1.32)
 const before=s.level();await s.tick(5000);const stalled=s.level(),clock=s.state().position
 await q.complete(0,'fail');const stale=s.level();await q.complete(-1,measurement(1.21));await q.finish()
 check('stalled_old_failure',q.max===1&&q.calls.length===2&&q.gains()[1]===1.32&&clock>8&&near(before,1/2.07)&&before===stalled&&before===stale&&near(s.level(),cap/1.21),{before,stalled,stale,final:s.level(),clock,gains:q.gains()})
 const fixtures={reject:'fail',invalid_gain:{output_gain:NaN,peak:1},bad_peak:{output_gain:.9,peak:-1},over_limit:{output_gain:1,peak:1.4},missing_peak:{output_gain:.94},null_reply:null}
 for(const [name,payload] of Object.entries(fixtures)){
  const a=await boot(),r=a.q;await a.adj(.88);const guard=a.level()
  await r.complete(0,payload);const gain=a.level(),peak=a.peak();a.run('refreshLevel()');await drain()
  if(r.live)await r.complete(-1,measurement(.91))
  check('retry_'+name,guard===gain&&near(peak,.8)&&r.calls.length===2&&near(a.level(),.8/.91),{guard,gain,peak,attempts:r.calls.length,final:a.level()})
 }
}

async function effectsAndListen(){
 for(const cancel of [false,true]){
  const s=await boot(),q=s.q,id=s.track(1).uid,origin=s.origin,old=s.fader(2),dry=s.track(1).render.path
  await s.adj(.96);await s.tick(25)
  const fx=s.cmd('fx',{uid:id,preview:true,fx:{verb:.24}});await s.tick(108);await fx
  const wet=s.run('monitorTrack(mix.list[0]).render.path');assert.notEqual(wet,dry)
  if(cancel)await s.cmd('fx',{uid:id,cancel:true})
  else await s.cmd('fx',{uid:id,fx:{delay:.38}})
  const expected=s.run('monitorTrack(mix.list[0]).render.path'),guard=s.level();await s.tick(30)
  await q.complete(0,measurement(.93));const posted=s.level()
  if(q.live)await q.complete(-1,measurement(.99))
  await q.finish();await s.tick(200)
  const paths=q.calls.map(c=>c.request.tracks[0].path)
  const ok=cancel?near(posted,.8/.93)&&q.calls.length===1:guard===posted&&near(s.level(),.8/.99)&&q.calls.length===2
  check(cancel?'fx_cancel_restore':'fx_only_latest_render',ok&&q.max===1&&paths.at(-1)===expected&&s.origin===origin&&old===s.fader(2),
   {requestedRenders:paths.map(x=>JSON.parse(x).n),target:JSON.parse(expected).n,guard,posted,final:s.level(),sameClock:origin===s.origin,sameOtherBus:old===s.fader(2)})
 }
 const s=await boot(),q=s.q,origin=s.origin
 await s.adj(.82);await s.adj(1.08);await s.sandbox.auditionClip(s.clip(9,{peak:.4}))
 await s.tick(600)
 const monitor=s.events(9)[0];assert(monitor&&monitor.when<=s.now)
 const mixPeak=()=>cap*(s.fader(1).gain.gain.value+s.fader(2).gain.gain.value)*s.output.value+.4*monitor.to.gain.value
 const before=mixPeak();await q.complete(0,measurement(.7));await s.tick(150);const waiting=mixPeak()
 await q.finish();await s.tick(160);const settled=mixPeak(),monitorPlaying=s.sandbox.auditionState().playing
 s.sandbox.stopAudition();await s.tick(210);const after=cap*(1.08+.75)*s.output.value
 check('audition_while_pending',q.max===1&&q.calls.every(c=>c.request.tracks.length===2)&&[before,waiting,settled,after].every(x=>near(x,.8,1e-4))&&monitorPlaying&&s.origin===origin,
  {before,waiting,settled,after,monitorPlaying,sameClock:s.origin===origin,requests:q.calls.length,concurrent:q.max})
}
// Evaluate full-scale, aligned plateaus before the waveshaper. All these loops
// are centered with one active voice each during the chosen time interval.
function envelope(s,ms=160){
 const gain=[...s.connected.values()].map(f=>f.gain.gain),bus=s.output,end=s.now+Math.ceil(hz*ms/1000)
 const at=f=>cap*bus.at(f)*gain.reduce((n,g)=>n+g.at(f),0)
 let max=0,offset=0
 for(let f=s.now;f<end;f++){
  const p=at(f);if(p>max){max=p;offset=f-s.now}
 }
 return {max,peakFrame:offset,first:at(s.now),last:at(end-1)}
}
async function safety(){
 const preview=[]
 for(const group of [false,true]){
  const s=await boot(group?8:2),uid=group?0:1
  await s.adj(.1,true,uid);await s.tick(1);await s.adj(group?1:1.5,true,uid)
  const values=envelope(s,60)
  preview.push({group,coarse:s.level(),...values})
 }
 check('rapid_rise',preview.every(x=>x.max<=.800001&&x.last>.79),preview)
 const data=[]
 for(const count of [2,8,32])for(const op of ['mute','solo','reduce']){
  const s=await boot(count)
  if(op==='mute')await s.cmd('mute',{group:'other'})
  else if(op==='solo')await s.cmd('solo',{uid:s.track(1).uid})
  else await s.adj(.06,false,0)
  const stats=envelope(s,220),expected=op==='mute'?0:op==='solo'?.6:Math.min(.8,.6*count*.06)
  data.push({op,count,expected,...stats})
 }
 check('fader_release',data.every(v=>v.max<=.800001&&near(v.last,v.expected,.0001)),data)
 const s=await boot(8),q=s.q,uid=s.track(1).uid,origin=s.origin
 await s.adj(1.2);await s.tick(40);await s.cmd('solo',{uid});await s.tick(110)
 await s.cmd('solo',{uid});const back=envelope(s);await s.tick(180);await q.finish()
 check('unsolo_under_load',back.max<=.800001&&near(back.last,.8,.0001)&&s.origin===origin&&q.max===1,{...back,concurrent:q.max,sameClock:s.origin===origin})
 const v=await boot(8);await v.adj(.1,false,0);await v.tick(10);await v.adj(1,false,0);await v.tick(1);await v.adj(.2,false,0)
 const transient=envelope(v,240)
 check('reverse_during_release',transient.max<=.800001&&near(transient.last,.8,.0001),transient)
}
async function inputs(){
 const cases=[]
 for(const [name,args] of Object.entries({negative:{value:-.1},too_high:{value:1.51},infinite:{value:Infinity},missing:{value:NaN},string:{value:'0.8'},group_high:{group:'other',value:1.01},vanished:{group:'missing'},wrong_field:{k:'other'}})){
  const s=await boot(),stamp=s.run('stamp');let error
  try{await s.cmd('adjust',{...(args.group?{}:{uid:s.track(1).uid}),k:'gain',value:.95,...args})}catch(e){error=e.message}
  const group=s.run('mix.faders'),changed=s.run('stamp')!==stamp||s.track(1).gain!==.75||Object.keys(group).length>0
  cases.push({name,changed,error,requests:s.q.calls.length})
 }
 check('reject_invalid_adjust',cases.every(c=>!c.changed&&!c.error&&!c.requests),cases)
 const s=await boot();await s.cmd('adjust',{uid:s.track(1).uid,k:'gain',value:.96,orig:99});const undo=s.run('historyStack.at(-1).list[0].gain')
 await s.adj(0,true);await s.adj(1.5);const high=s.track(1).gain
 await s.adj(0,false,0);const off=s.run('mix.faders.other.gain');await s.adj(1,false,0);const normal=s.run('mix.faders.other.gain')
 check('gain_limits_and_history',undo===.75&&high===1.5&&off===0&&normal===1,{undo,high,off,normal})
}
async function dense(){
 const s=await boot(32)
 s.run('mix.bars=16;for(const t of mix.list)t.steps=Array(16).fill(1);globalThis.eventReads=0;const originalEvents=trackEvents;trackEvents=function*(t){for(const e of originalEvents(t)){eventReads++;yield e}};refreshLevel()')
 await s.q.finish();s.sandbox.eventReads=0
 for(let i=0;i<90;i++){await s.adj(.51+(i%19)/100,true);await s.tick(8)}
 const eventReads=s.sandbox.eventReads
 check('dense_fader_event_work',eventReads<10000,{tracks:32,bars:16,previews:90,eventReads})
 const probes=[]
 for(const edit of ['t.offset=63','t.offset=0;t.pan=.55','t.steps[1]=0','t.steps=null;t.repeat=.5','mix.tempo=240','mix.bars=1']){
  s.run('(t=>{'+edit+'})(mix.list[0])');await s.adj(.67+probes.length*.01,true)
  const direct=s.run('Math.min(1,.8/mix.list.map(monitorTrack).filter(readyVoice).reduce((n,t)=>n+peakBound(t),0))')
  probes.push({edit,direct,guard:s.level()})
 }
 check('cache_invalidation',probes.every(x=>near(x.guard,x.direct,1e-10)),probes)
}

;(async()=>{
 await backlog();await drags();await cancellation();await errors()
 await effectsAndListen();await safety();await inputs();await dense()
 result.failed=result.checks.filter(t=>!t.ok).map(t=>t.name);result.passed=result.checks.length-result.failed.length
 console.log(JSON.stringify(result,null,2));if(result.failed.length&&!process.argv.includes('--measure'))process.exitCode=1
})().catch(e=>{console.error(e);process.exitCode=2})
