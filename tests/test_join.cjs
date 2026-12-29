'use strict'
// node tests/test_join.cjs [web] — a 44.1 kHz virtual clock and synthetic media.
const {fixture,hz,frames,drain}=require('./phase_clock.cjs')
const assert=require('node:assert/strict'),web=process.argv[2]||'web',checks=[]
function eq(name,actual,expected){
 let ok=true;try{assert.deepEqual(actual,expected)}catch{ok=false}
 checks.push(ok);console.log(ok?'PASS':'FAIL',name,ok?'':JSON.stringify({actual,expected}))
}
function latch(){let release;const wait=new Promise(r=>release=r);return {wait,release}}
async function live(rack=false,bpm=120,initial={}){
 const s=fixture(web),base=s.sandbox.rpc,wire=[];let gen=0
 s.sandbox.nextListenGen=()=>++gen
 s.sandbox.rpc=async(op,args)=>{wire.push({op,...args});if(op==='inspect')return await s.inspect?.()||{state:1};return base(op,args)}
 s.calls=op=>wire.filter(x=>x.op===op).map(x=>x.listenGen)
 s.listen=c=>s.sandbox.auditionClip(c)
 s.clickAdd=c=>s.sandbox.addClips([c],'other',false,{followAdd:true})
 s.block=()=>{const g=latch();s.sandbox.prev=g.wait;s.run('insertionTail=prev');return g}
 s.run('mix.tempo='+bpm)
 if(rack){await s.add(s.clip(99,{bpm,peak:.92}));await s.cmd('play')}
 s.item=s.clip(1,{...initial,bpm,match:'exact'});await s.listen(s.item);s.start=s.origin
 await s.tickTo(s.start+frames(.095));s.at=s.now
 return s
}
// Faders, gate automation and stopped sources all affect the audible set.
function gain(v,f){
 if(!v.mixInput||f<v.when||f>=v.stopAt||f>=v.when+v.length||f>=v.off||f>=v.mixInput.off)return 0
 const node=v.mixInput.to
 if(f>=node.off)return 0
 const bus=node.pan?node.to.gain:node.gain
 return v.mixInput.gain.at(f)*(bus?.at(f)??1)
}
const heard=(s,f=s.now)=>s.voices.filter(v=>v.id!==99&&gain(v,f)>1e-10).map(v=>v.id)
const owned=(s,id)=>s.events(id).filter(v=>v.mixInput===s.fader(id)?.input&&v.when<v.stopAt)
function span(s,from,cue,to,before,after,natural=new Set()){
 let gaps=0,doubles=0,wrong=0
 const rows=s.voices.filter(v=>v.id!==99&&v.mixInput&&v.when<to&&v.stopAt>from)
 for(let f=from;f<to;f++){
  let n=0,id
  for(const v of rows)if(gain(v,f)>0){n++;id=v.id}
  if(natural.has(f)){if(n)wrong++;continue}
  if(!n)gaps++;else if(n>1)doubles++;else if(id!==(f<cue?before:after))wrong++
 }
 return [gaps,doubles,wrong]
}
// A short source at a fractional tempo may end one frame before the
// next absolute grid event. Compare those exact frames to untouched play.
async function gridReference(s,rack,bpm,end,count){
 if(bpm!==137||s.now<s.start+frames(2))return new Set()
 const ref=await live(rack,bpm);await ref.tickTo(s.now)
 const gaps=new Set(),base=frames(4*60/bpm),period=frames(16*60/bpm),want=[]
 for(let f=s.at;f<end;f++)if(!heard(ref,f).length)gaps.add(f)
 for(let pass=s.start;pass<end;pass+=period)for(let bar=0;bar<4;bar++){
  const tail=pass+frames(4*bar*60/bpm)+base,next=pass+frames(4*(bar+1)*60/bpm)
  if(tail<next&&tail<end)want.push(tail)
 }
 eq(bpm+' BPM '+end+' reference gaps are only source-rounding frames',[...gaps],want)
 eq(bpm+' BPM reference gap count '+end,gaps.size,count)
 return gaps
}
async function current(){
 for(const [rack,ms,bpm,inspect] of [[false,0,120,false],[false,180,120,false],[true,275,120,true],[false,10750,120,false],[true,9370,137,true]]){
  const s=await live(rack,bpm,{state:inspect?0:1}),hold=inspect?latch():s.block(),old=s.fader.bind(s),back=rack&&old(99)
  if(inspect)s.inspect=()=>hold.wait
  const job=s.clickAdd(s.item),label=(rack?'rack':'solo')+' '+bpm+' bpm '+ms+'ms '+(inspect?'inspect':'queue')
  await s.tick(ms);const join=s.now;hold.release();await job;await s.tick(116)
  const v=owned(s,1)[0],period=frames(16*60/bpm),per=frames(4*60/bpm),elapsed=(join-s.start)%period
  const hit=frames(Math.floor(elapsed/per)*4*60/bpm)
  const natural=await gridReference(s,rack,bpm,s.now,2)
  eq(label+' one copy, no added silence',span(s,s.at,join,s.now,1,1,natural),[0,0,0])
  eq(label+' same playback frame, render and clock',[v?.when,v?.offset,s.origin,s.requests.length,s.sandbox.auditionState(),!rack||s.fader(99)===back],[join,elapsed-hit,s.start,1+Number(rack),null,true])
 }
}
async function waiting(){
 for(const [rack,ms,bpm] of [[false,null,120],[true,null,137],[false,150,120],[true,400,120],[false,9200,120],[true,6200,137]]){
  const s=await live(rack,bpm),c=s.clip(2,{bpm,pitch:2,match:'exact'}),gate=ms===null?null:s.hold(2),job=s.listen(c)
  await drain();if(gate)assert(gate.waiting)
  const add=s.clickAdd(c),label=(rack?'rack':'solo')+' '+bpm+' bpm '+(gate?ms+'ms render':'ready')
  await s.tick(ms??0);const ready=s.now;gate?.release();await Promise.all([job,add]);const nowPlaying=heard(s)
  const fpb=hz*60/bpm,period=Math.round(16*fpb),ahead=ready-s.start+frames(.012),pass=Math.floor(ahead/period),beat=Math.ceil((ahead%period)/fpb)
  const cue=s.start+pass*period+Math.round(beat*fpb),offset=Math.round(beat*fpb)-Math.round(4*Math.floor(beat/4)*fpb)
  await s.tickTo(cue+frames(.12))
  const v=owned(s,2)[0]
  const natural=await gridReference(s,rack,bpm,cue,1)
  eq(label+' no added gap, overlap or wrong input',span(s,s.at,cue,s.now,1,2,natural),[0,0,0])
  eq(label+' previous loop until permanent cue',[nowPlaying,heard(s),s.sandbox.auditionState()],[[1],[2],null])
  eq(label+' original cue, phase and render count',[v?.when,v?.offset,s.origin,s.requests.length,s.calls('claimListen'),s.calls('cancelListen'),s.state().ids],[cue,offset,s.start,2+Number(rack),gate?[2]:[],[],rack?[99,2]:[2]])
 }
 for(const starting of [true,false]){
  const s=fixture(web),c=s.clip(2,{match:'exact'})
  if(!starting){await s.add(s.clip(99));await s.cmd('play');await s.tick(172)}
  await s.sandbox.auditionClip(c);const first=s.events(2)[0].when
  await s.sandbox.addClips([c],'other',false,{followAdd:true});await s.tick(650)
  eq((starting?'cold':'backing')+' without an audible predecessor stays silent before its cue',[heard(s,first-1),heard(s,first),owned(s,2)[0]?.when],[[],[2],first])
 }
}
async function exits(){
 for(const pending of [true,false])for(const action of ['stop','pause','mode','preview','undo','remove','switch','mute','solo']){
  const rack=action==='preview'||action==='solo',s=await live(rack),gate=pending?s.hold(2):null,c=s.clip(2,{match:'exact'}),job=s.listen(c)
  await drain();const add=s.clickAdd(c);await s.tick(50)
  const uid=s.track(2).uid
  if(action==='switch')await s.listen(s.clip(3))
  else if(action==='mode')s.sandbox.stopAudition()
  else if(action==='preview'||action==='solo')await s.cmd(action,{uid:s.track(99).uid})
  else await s.cmd(action==='pause'?'play':action,{uid})
  const silent=heard(s);gate?.release();await Promise.all([job,add]);await s.tick(1020)
  const label=(pending?'pending ':'waiting ')+action
  const expected=action==='switch'?[2,3]:action==='mode'?[2]:[]
  eq(label+' no detached or returning old voice',[silent,heard(s).sort(),s.sandbox.auditionId()],[[],expected,action==='switch'?3:null])
 }
 for(const op of ['invalid','changed','limit','undo','mute','solo','explicit','drag','batch','new','shot']){
  const s=await live(op==='solo',120,{state:['invalid','changed'].includes(op)?0:1})
  if(op==='solo')await s.cmd('solo',{uid:s.track(99).uid})
  if(op==='mute')s.run('mix.faders.other={mute:true}')
  if(op==='limit')s.sandbox.MAX_TRACKS=0
  if(op==='invalid'||op==='changed')s.inspect=()=>op==='invalid'?{state:-1}:{state:1,bpm:156}
  if(op==='shot')await s.listen(s.clip(2,{kind:'shot',category:'kick',duration:.06}))
  const g=s.block(),job=op==='drag'?s.add(s.item):op==='batch'?s.add(s.item,s.clip(4)):op==='new'?s.clickAdd(s.clip(5)):s.clickAdd(op==='shot'?s.clip(2,{kind:'shot',category:'kick',duration:.06}):s.item)
  await s.tick(60);if(op==='undo')await s.cmd('undo');if(op==='explicit')await s.cmd('stop')
  const cut=heard(s);g.release();await job.catch(e=>{if(op!=='limit')throw e});await s.tick(800)
  const silent=['invalid','limit','undo','mute','solo','explicit'].includes(op)
  const ended=s.events(1).filter(v=>v.mixInput?.to?.gain).every(v=>!gain(v,s.now))
  eq(op+' release or bypass',[ended,silent?heard(s):null,op==='changed'?s.track(1)?.source:null,s.sandbox.auditionId()],[true,silent?[]:null,op==='changed'?156:null,null])
  if(!['invalid','changed','limit'].includes(op))eq(op+' does not hold a preview',cut,[])
 }
}
async function overrides(){
 for(const action of ['tempo','key','fx','other-fx','other-gain','pitch','mute-group','gain-zero','seek','clear']){
  const s=await live(true),c=s.clip(2,{match:'exact'}),origin=s.start
  s.sandbox.studioOptions=()=>{}
  await s.listen(c);await s.clickAdd(c);await s.tick(120)
  const uid=s.track(2).uid,other=s.track(99).uid
  const keep=action.startsWith('other-')||action==='key'
  if(action==='tempo')await s.cmd('tempo',{value:144})
  if(action==='key')await s.cmd('select',{k:'key',value:'Dm'})
  if(action==='fx'||action==='other-fx')await s.cmd('fx',{uid:keep?other:uid,fx:{hp:60}})
  if(action==='other-gain')await s.cmd('adjust',{uid:other,k:'gain',value:.61})
  if(action==='pitch')await s.cmd('params',{uid,params:{pitch:3}})
  if(action==='mute-group')await s.cmd('mute',{group:'other'})
  if(action==='gain-zero')await s.cmd('adjust',{uid,k:'gain',value:0})
  if(action==='seek')await s.cmd('seek',{p:.4})
  if(action==='clear')await s.cmd('clear')
  const first=heard(s);await s.tick(900)
  const silent=['mute-group','gain-zero','clear'].includes(action)
  eq(action+' while waiting leaves no old loop or duplicated new voice',[first.includes(1),heard(s),s.sandbox.auditionState()],[keep,silent?[]:[2],null])
  if(keep)eq(action+' keeps take and arrangement phase',[owned(s,2)[0]?.when,s.origin],[origin+frames(.5),origin])
  if(action==='tempo')eq('tempo is not undone by the old clock',[s.state().tempo,s.events(2).at(-1).bpm],[144,144])
  if(action==='key')eq('key change is committed without a new stem',[s.run('mix.key'),s.requests.length],['Dm',3])
  if(action==='fx')eq('FX change remains committed',[s.track(2).fx.hp,s.requests.length],[60,4])
 }
 for(const phase of ['queued','rendering','ready']){
  const s=await live(),g=phase==='rendering'?s.hold(2):phase==='queued'?s.block():null,c=s.clip(2,{match:'exact'})
  const a=s.listen(c);await drain();const j=s.clickAdd(c);await s.tick(80)
  const other=s.clip(3),later=s.hold(3),newer=s.listen(other);await s.tick(50)
  const before=heard(s);g?.release();await Promise.all([a,j]);await s.tick(35);later.release();await newer;await s.tick(900)
  eq(phase+' old completion cannot stop a newer choice',[before,heard(s).sort(),s.sandbox.auditionId(),s.state().ids],[[],[2,3],3,[2]])
 }
 for(const type of ['failure','cancelled']){
  const s=await live(),c=s.clip(2,{match:'exact'}),hold=latch(),base=s.sandbox.rpc
  s.sandbox.rpc=async(op,args)=>{
   if(op!=='audio')return base(op,args)
   await hold.wait
   if(type==='failure')throw Error('fake error')
   return {cancelled:true}
  }
  const a=s.listen(c);await drain();const j=s.clickAdd(c);await s.tick(520);const early=heard(s)
  hold.release();await Promise.all([a,j]);await s.tick(1200)
  eq(type+' exits held audio and resets an otherwise empty clock',[early,heard(s),s.state().playing,s.sandbox.auditionState()],[[1],[],false,null])
 }
 {
  const s=await live(),set=s.sandbox.setTimeout;s.sandbox.setTimeout=(fn,ms)=>set(fn,ms+1800)
  const c=s.clip(2,{match:'exact'});await s.listen(c);await s.clickAdd(c)
  const cue=s.start+frames(.5);await s.tickTo(cue+frames(.35));s.run('applyMonitorLevel()')
  eq('a delayed cleanup timer cannot leak the old loop',span(s,s.at,cue,s.now,1,2),[0,0,0])
  await s.tick(2600);eq('cleanup timer eventually frees the old bank',[!s.run('mixAudition.transferTarget?.()'),heard(s)],[true,[2]])
 }
}
async function level(){
 for(const rack of [false,true])for(const [a,b] of [[.12,.99],[.99,.12],[.99,.99]]){
  const s=await live(rack,120,{peak:a}),c=s.clip(2,{match:'exact',peak:b}),cue=s.start+frames(.5)
  await s.listen(c);await s.clickAdd(c);await s.tick(160);s.run('applyMonitorLevel()');await s.tick(710)
  const rows=s.voices.filter(v=>v.id!==99)
  let low=1,high=0
  for(let i=s.at;i<s.now;i++){
   const wet=rows.reduce((sum,v)=>sum+gain(v,i)*(v.id===1?a:b)*(v.mixInput.to.pan?s.output.at(i):1),0)
   const total=wet+(rack?.92*.75*s.output.at(i):0)
   low=Math.min(low,total);high=Math.max(high,total)
  }
  eq((rack?'rack ':'empty ')+a+' -> '+b+' never clips and no doubled frame',[high<=.800001,span(s,s.at,cue,s.now,1,2)],[true,[0,0,0]])
  if(a===b)eq((rack?'rack ':'empty ')+'equal-peak loops do not dip',Math.round(low*1e6),rack?800000:742500)
 }
}
async function main(){
 await current();await waiting();await exits();await overrides();await level()
 const n=checks.filter(Boolean).length;console.log('RESULT',n,'passed',checks.length-n,'failed');if(n<checks.length)process.exitCode=1
}
main().catch(e=>{console.error(e);process.exitCode=1})
