'use strict'
// From the source root: node tests/test_phase.cjs web [--measure]
// --measure keeps known behavioral failures in JSON. Unexpected exceptions
// and invariant failures always exit nonzero. No browser or real audio needed.
const {fixture,hz,frames,drain}=require('./phase_clock.cjs')
const assert=require('node:assert/strict')
const web=process.argv[2]||'web',result={web,hz,checks:[],data:{}}
const check=(name,ok,data)=>{result.checks.push({name,ok:!!ok});if(data!==undefined)result.data[name]=data}
const roundEven=x=>{const n=Math.trunc(x);return x-n===.5?n+(n%2):Math.round(x)}
const shot={kind:'shot',duration:.1,category:'other'}
async function start(...parts){
 const s=fixture(web);await s.add(...parts.map((v,i)=>s.clip(i+1,v)));await s.cmd('play');return s
}
function phase(s,id,bpm,bars=4){
 const period=roundEven(hz*60/bpm*4*bars),events=s.events(id),seen=new Set()
 assert(events.length>0,'absent loop')
 let maxError=0,minLead=Infinity,duplicates=0
 for(const e of events){
  const position=e.when-e.offset-s.origin,cycle=Math.floor(position/period)
  const error=Math.min(...Array.from({length:bars+1},(_,i)=>Math.abs(position-(cycle*period+roundEven(4*i*(hz*60/bpm))))))
  maxError=Math.max(maxError,error);minLead=Math.min(minLead,e.when-e.assignedAt)
  if(seen.has(position))duplicates++
  seen.add(position)
 }
 return {bpm,bars,voices:events.length,maxError,minLead,duplicates}
}
async function rulerSeek(){
 const s=await start({},{})
 await s.tick(430)
 const bus=s.fader(1),old=s.events(1)[0],count=s.events(1).length
 await s.cmd('seek',{p:2/16})
 const next=s.events(1)[count]
 check('ruler_seek_continuous',bus===s.fader(1)&&old.stopAt===next.when&&next.offset===hz&&next.when>s.now,
   {old:s.summary(old),next:s.summary(next)})
 await s.tick(7)
 const end=old.stopAt
 await s.cmd('seek',{p:4/16})
 const attack=s.events(1).find(e=>e.assignedAt===s.now)
 check('ruler_seek_rapid',old.stopAt===end&&next.stopAt===attack.when&&attack.offset===0&&s.requests.length===2)
 await s.tick(300)
 await s.cmd('stop')
 check('ruler_seek_stop',!s.state().playing&&s.state().nodes===0)
}
async function matrix(){
 const results=[]
 for(const bpm of [20,72,97.33,120,137,400])for(const bars of [1,4,7]){
  const s=fixture(web);await s.add(s.clip(1,{bpm}));if(bars!==4)await s.cmd('bars',{value:bars})
  await s.cmd('play');const origin=s.origin,bus=s.fader(1),period=roundEven(hz*60/bpm*4*bars)
  const ages=[.031,.499,.979,1.042,2.997]
  for(const [i,age] of ages.entries()){
   await s.tickTo(origin+Math.round(period*age));await s.add(s.clip(i+2,{bpm}));assert.equal(s.origin,origin);assert.equal(s.fader(1),bus)
  }
  await s.tick(6200)
  for(const [i,age] of ages.entries())results.push({...phase(s,i+2,bpm,bars),age})
 }
 const summary={cases:results.length,voices:results.reduce((n,e)=>n+e.voices,0),maxError:Math.max(...results.map(e=>e.maxError)),
   duplicates:results.reduce((n,e)=>n+e.duplicates,0),minLeadFrames:Math.min(...results.map(e=>e.minLead)),failures:results.filter(e=>e.maxError||e.duplicates||e.minLead<0)}
 check('loop_grid',!summary.failures.length,summary)
}
async function additions(){
 for(const together of [true,false]){
  const s=await start({});await s.tick(560);const original=s.fader(1),origin=s.origin
  const g=s.hold(2),a=s.clip(2),b=s.clip(3),jobs=together?[s.add(a,b)]:[s.add(a),s.add(b)]
  await s.tick(50);assert(g.waiting);const early=s.state();await s.tick(450);g.release();await Promise.all(jobs);await s.tick(6200)
  const p=phase(s,3,120),e=s.events(3)[0];assert.equal(original,s.fader(1));assert.equal(origin,s.origin)
  check(together?'same_drop':'independent_add',early.connected.includes(3)&&!early.connected.includes(2)&&!p.maxError&&!p.duplicates,
   {early,readyToSourceMs:(e.when-frames(.56))*1000/hz,first:s.summary(e),phase:p})
 }
 for(const duringResume of [true,false]){
  const s=fixture(web);await s.add(s.clip(1));const g=s.hold(2),a=s.add(s.clip(2));await drain();assert(g.waiting)
  let release;if(duringResume)s.run('music()').resumeWait=new Promise(r=>release=r)
  let error=null;const operation=s.cmd('play').catch(e=>error=e.message);await drain();const early=s.state()
  g.release();await a;release?.();await operation;await s.tick(600)
  check(duringResume?'arrival_during_resume':'play_during_render',!error&&s.state().connected.join()==='1,2'&&s.events(2).filter(e=>e.when<s.now).length===1,{error,early,after:s.state()})
 }
}
async function shots(){
 for(const delay of [25,150]){
  const s=await start({});await s.tick(60+delay);await s.add(s.clip(2,shot));await s.tick(16000)
  const voices=s.events(2).filter(e=>e.when<e.stopAt&&e.when<s.now),heads=voices.filter(e=>e.offset===0),tails=voices.filter(e=>e.offset>0)
  check(delay===25?'live_shot_tail':'expired_shot',tails.length===(delay===25?1:0)&&tails.every(e=>e.when-e.offset===s.origin)&&heads.length===2&&heads.every((e,i)=>e.when===s.origin+(i+1)*hz*8),voices.map(s.summary))
 }
 for(const pending of [true,false]){
  const s=await start({});await s.tick(250);const c=s.clip(2,shot),g=pending?s.hold(2):null,listen=s.sandbox.auditionClip(c)
  await drain();if(!pending){await listen;await s.tick(350)}
  const a=s.add(c);await drain();g?.release();await Promise.all([listen,a]);await s.tick(10000)
  const voices=s.events(2).filter(e=>e.when<e.stopAt&&e.when<s.now),attacks=voices.filter(e=>e.offset===0).map(e=>e.when)
  const t=s.track(2),expected=s.origin+Math.round(t.offset*hz/2)
  check(pending?'monitor_pending_shot':'monitor_live_shot',t.repeat===0&&attacks.length===2&&attacks[0]===expected&&attacks[1]===expected+8*hz&&voices.every(e=>(e.when-e.offset-expected)%(8*hz)===0),{expected,voices:voices.map(s.summary)})
 }
 const s=await start({},shot);await s.tick(85);await s.cmd('play');const paused=s.state();await s.cmd('play');await s.tick(10);await s.cmd('play');const fast=s.state()
 await s.cmd('play');await s.tick(150);const audible=s.events(2).filter(e=>e.when<e.stopAt&&e.when<s.now)
 check('pause_during_preroll',paused.position===fast.position&&audible.length===2&&audible[1].offset===audible[0].stopAt-audible[0].when,{paused,fast,voices:s.events(2).map(s.summary)})
}
async function transport(){
 for(const op of ['play','stop','remove','clear','seek']){
  const s=await start({});await s.tick(560);const g=s.hold(2),a=s.add(s.clip(2),s.clip(3));await s.tick(5)
  // This falls inside the 12 ms batch timer once track 3 has rendered.
  let error=null
  assert(g.waiting);await s.cmd(op,{...(op==='remove'?{uid:s.track(2).uid}:{}),p:.625}).catch(e=>{if(op!=='seek')throw e;error=e.message});await s.tick(100)
  const early=s.state(),earlyCount=s.events(2).length;g.release();await a;await s.tick(600);const after=s.state()
  let ok=!error&&earlyCount===0
  if(op==='remove')ok&&=after.connected.join()==='1,3'&&s.events(2).length===0
  else if(op==='seek'){
   const e=s.events(2)[0];ok&&=!!e&&after.playing&&e.when-e.offset===s.origin+4*hz&&s.events(3).filter(v=>v.when<v.stopAt&&v.when<s.now).length===1
  }else ok&&=!after.playing&&after.nodes===0&&!after.connected.length&&s.events(2).length===0&&(op==='play'?after.position===early.position:after.position===0)
  check('pending_'+op,ok,{error,early,after,track2:s.events(2).map(s.summary)})
 }
 for(const op of ['later_tempo','cancel_resume','remove_last_pending','remove_then_complete']){
  const s=await start({},{});await s.tick(560);const g=s.hold(2,137),second=op==='remove_then_complete'?s.hold(1,137):null
  const operation=s.cmd('tempo',{value:137});await s.tick(200);assert(g.waiting)
  let other
  if(op==='later_tempo')other=s.cmd('tempo',{value:133})
  else if(op==='cancel_resume')other=s.cmd('stop')
  else other=s.cmd('remove',{uid:s.track(2).uid})
  await s.tick(50);second?.release();await s.tick(3950)
  const before=s.state(),count=s.voices.length;g.release();await Promise.all([operation,other]);await drain()
  // Only the completion task runs before the next scheduler interval.
  const late=s.voices.slice(count).map(s.summary)
  await s.tick(200);const after=s.state()
  let ok=late.length===0&&before.playing===after.playing&&before.origin===after.origin
  if(op==='cancel_resume')ok&&=!before.playing&&after.position===0&&after.nodes===0
  else if(op==='later_tempo')ok&&=before.playing&&after.tempo===133&&after.connected.join()==='1,2'
  else ok&&=before.playing&&!before.pending.length&&before.connected.join()==='1'&&after.tempo===137
  check(op,ok,{before,after,late})
 }
}
function inspect(v,first,count,amplitude,frequency,origin=0){
 const params=[]
 for(let node=v.to;node;node=node.to)if(node.gain)params.push(node.gain)
 function at(f){
  if(f<v.when||f>=v.stopAt)return 0
  const wave=amplitude*Math.sin(2*Math.PI*frequency*(f-v.when+v.offset+origin)/hz)
  return params.reduce((n,param)=>n*param.at(f),wave)
 }
 let delta=0
 for(let f=first;f<first+count;f++)delta=Math.max(delta,Math.abs(at(f)-at(f-1)))
 return {atStart:at(first),before:at(first-1),delta,finalGain:params.reduce((n,p)=>n*p.at(first+count-1),1),curves:params.map(p=>({base:p.v,ops:p.ops}))}
}
async function envelope(){
 const s=await start({});await s.tick(560);await s.add(s.clip(2,{peak:.8}))
 const v=s.events(2)[0],tail=inspect(v,v.when,frames(.02),.8,250),steadyMax=2*.8*.75*Math.sin(Math.PI*250/hz)
 check('tail_fade',tail.delta<steadyMax*1.25&&Math.abs(tail.finalGain-.75)<.001,{first:s.summary(v),steadyMax,...tail})
 const b=await start({peak:.8});await b.tick(560);const old=b.events(1)[0];await b.add(b.clip(2,{peak:.8}))
 const dry=inspect(old,b.now,frames(.02),.8,40,276),target=.8/(.8*.75*2)*.75
 check('bus_gain',dry.delta<.02&&Math.abs(dry.finalGain-target)<.001,{target,...dry})
 const a=await start({});await a.tick(190);const gate=a.hold(2),job=a.add(a.clip(2,shot));await drain()
 await a.cmd('params',{uid:a.track(2).uid,params:{offset:1}});await a.tick(360);gate.release();await job
 const hit=a.events(2)[0],e=inspect(hit,hit.when,20,.5,250,44)
 check('natural_attack',hit.offset===0&&hit.when===a.origin+frames(.5)&&Math.abs(e.atStart)>.37,{hit:a.summary(hit),...e})
}
async function hotJoin(){
 // Coherent, full-amplitude plateaus. Inspect before the master waveshaper
 // so a transient over the .8 headroom limit cannot be masked by clipping.
 const levels=[]
 for(const bpm of [20,120,400])for(const total of [2,8,32]){
  const s=await start({peak:.8,bpm});await s.tick(350)
  await s.add(...Array.from({length:total-1},(_,i)=>s.clip(i+2,{peak:.8,bpm})))
  const voices=Array.from({length:total},(_,i)=>s.events(i+1)[0]);let max=0,when=0
  for(let f=s.now;f<s.now+frames(.02);f++){
   let sum=0
   for(const v of voices)if(v.when<=f&&v.stopAt>f){
    let value=.8
    for(let node=v.to;node;node=node.to)if(node.gain)value*=node.gain.at(f)
    sum+=value
   }
   if(sum>max){max=sum;when=f-s.now}
  }
  levels.push({bpm,total,max,when})
 }
 check('join_bus_bound',levels.every(t=>Math.abs(t.max-.8)<1e-6),levels)
}
;(async()=>{
 await rulerSeek();await matrix();await additions();await shots();await transport();await envelope();await hotJoin()
 result.failed=result.checks.filter(t=>!t.ok).map(t=>t.name);result.passed=result.checks.length-result.failed.length
 console.log(JSON.stringify(result,null,2))
 if(result.failed.length&&!process.argv.includes('--measure'))process.exitCode=1
})().catch(e=>{console.error(e);process.exitCode=2})
