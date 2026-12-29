'use strict'
// node tests/test_hitch.cjs [web] — synthetic samples, no device or wall clock.
const {fixture,hz,frames,drain}=require('./phase_clock.cjs')
const assert=require('node:assert/strict'),web=process.argv[2]||'web'
const shot={kind:'shot',category:'hat',duration:.08,beats:0},checks=[]
function eq(name,actual,expected){
 let ok=true;try{assert.deepEqual(actual,expected)}catch{ok=false}
 checks.push(ok);console.log(ok?'PASS':'FAIL',name,ok?'':JSON.stringify({actual,expected}))
}
async function live(rack=false,bpm=120,initial={}){
 const s=fixture(web),base=s.sandbox.rpc,wire=[];let gen=0
 s.sandbox.nextListenGen=()=>++gen
 s.sandbox.rpc=async(op,args)=>{wire.push({op,...args});return base(op,args)}
 s.calls=op=>wire.filter(x=>x.op===op).map(x=>x.listenGen)
 s.listen=c=>s.sandbox.auditionClip(c)
 s.ui=()=>{const a=s.sandbox.auditionState();return a?[a.id,a.pending,a.waiting,a.playing]:null}
 s.run('mix.tempo='+bpm)
 if(rack){await s.add(s.clip(99,{bpm,peak:.92}));await s.cmd('play')}
 await s.listen(s.clip(1,{...initial,bpm}));s.start=s.origin
 await s.tickTo(s.start+frames(.095));s.click=s.now
 return s
}
// Count only connected, unmuted sources. Scheduled-but-cancelled voices
// in the fixture remain in the log even when they never reach the bus.
function gain(v,f){
 if(f<v.when||f>=v.stopAt||f>=v.when+v.length||f>=v.off||f>=v.mixInput.off)return 0
 const gate=v.mixInput.to
 return f>=gate.off?0:v.mixInput.gain.at(f)*(gate.gain?.at(f)??1)
}
const heard=(s,f=s.now)=>s.voices.filter(v=>v.id!==99&&v.mixInput&&gain(v,f)>0).map(v=>v.id)
function span(s,from,cue,to,before,after){
 let gaps=0,doubles=0,wrong=0
 const rows=s.voices.filter(v=>v.id!==99&&v.mixInput&&v.when<to&&v.stopAt>from)
 for(let f=from;f<to;f++){
  let n=0,id
  for(const v of rows)if(gain(v,f)>0){n++;id=v.id}
  if(!n)gaps++;else if(n>1)doubles++;else if(id!==(f<cue?before:after))wrong++
 }
 return [gaps,doubles,wrong]
}
async function timing(){
 for(const [ms,bpm,rack] of [[0,120,false],[150,120,false],[400,120,false],[150,120,true],[400,137,true],[9800,120,true]]){
  const s=await live(rack,bpm),g=s.hold(2),job=s.listen(s.clip(2,{bpm,pitch:2})),label=(rack?'rack ':'solo ')+bpm+' bpm '+ms+'ms render'
  await drain();assert(g.waiting);const pending=s.ui()
  await s.tick(ms);g.release();await job
  const cue=s.start+frames(Math.ceil((s.now-s.start+frames(.012))*bpm/(60*hz))*60/bpm)
  const next=s.events(2)[0],waiting=s.ui();await s.tickTo(cue+frames(.08))
  eq(label+' original beat and phase',[next?.when,next?.offset,s.origin,s.state().ids],[cue,(cue-s.start)%frames(240/bpm),s.start,rack?[99]:[]])
  eq(label+' target selected while old loop still plays',[pending,waiting,s.ui()],[[2,true,false,true],[2,false,true,true],[2,false,false,true]])
  eq(label+' no gaps, overlaps or wrong samples',span(s,s.click,cue,s.now,1,2),[0,0,0])
 }
 for(const [category,beat] of [['hat',.5],['snare',1],['other',1]]){
  const s=await live(),cue=s.start+frames(.5*beat);await s.listen(s.clip(2,{...shot,category}));await s.tickTo(cue+frames(.16))
  eq(category+' exact attack then intentional silence',[span(s,s.click,cue,cue+frames(.08),1,2),heard(s),s.events(2)[0]?.offset],[[0,0,0],[],0])
 }
}
async function switches(){
 for(const late of [true,false]){
  const s=await live(),gate=late?s.hold(2):null,middle=s.listen(s.clip(2)),g=s.hold(3),cue=s.start+frames(1)
  await s.tick(130);const last=s.listen(s.clip(3));await s.tick(380)
  g.release();await last;gate?.release();await middle;await s.tickTo(cue+frames(.1))
  eq((late?'obsolete render':'obsolete cue')+' never silences or replaces latest loop',[span(s,s.click,cue,s.now,1,3),s.ui(),s.calls('cancelListen')],[[0,0,0],[3,false,false,true],late?[2]:[]])
 }
 {
  const s=await live(),set=s.sandbox.setTimeout;s.sandbox.setTimeout=(fn,ms)=>set(fn,ms+1800)
  await s.listen(s.clip(2));const cue=s.start+frames(.5);await s.tickTo(cue+frames(.16));s.run('applyMonitorLevel()')
  eq('timer delayed, audio clock alone cuts previous loop',span(s,s.click,cue,s.now,1,2),[0,0,0])
  const next=s.start+frames(1);await s.listen(s.clip(3));await s.tick(2600)
  eq('switch after cue before UI callback never revives A',[span(s,cue,next,s.now,2,3),s.ui()],[[0,0,0],[3,false,false,true]])
 }
 {
  const s=await live(),cue=s.start+frames(1.5)
  for(let id=2;id<=26;id++){await s.listen(s.clip(id));await s.tick(46)}
  await s.tickTo(cue+frames(.1))
  // At 95 + n * 46 ms the last choices before the three beats are 10, 21, 26.
  const first=s.start+frames(.5),second=s.start+frames(1)
  eq('25 clicks keep only the latest choice at each beat',
   [span(s,s.click,first,second,1,10),span(s,second,second,cue,10,21),span(s,cue,cue,s.now,21,26),s.ui(),s.state().ids,s.run('historyStack.length')],
   [[0,0,0],[0,0,0],[0,0,0],[26,false,false,true],[],0])
 }
 {
  const s=await live(false,120,{...shot,category:'kick'}),g=s.hold(2),a=s.listen(s.clip(2));await s.tick(1100)
  eq('do not retrigger an old shot while replacement loads',s.events(1).filter(v=>v.when<v.stopAt).length,1)
  g.release();await a
 }
 {
  const s=fixture(web);await s.sandbox.auditionClip(s.clip(1));await s.tick(20);const g=s.hold(2),a=s.sandbox.auditionClip(s.clip(2));await s.tick(700)
  eq('a never-started prior loop stays cancelled',s.events(1).filter(v=>v.when<v.stopAt).length,0)
  g.release();await a
 }
}
async function exits(){
 for(const pending of [false,true])for(const choice of ['toggle','stop','mode','solo','pause','add','add_stop']){
  const rack=choice==='solo',s=await live(rack),c=s.clip(2,{match:'exact'}),g=pending?s.hold(2):null,a=s.listen(c)
  await s.tick(35);assert(!g||g.waiting);let added
  if(choice==='toggle')await s.listen(c)
  if(choice==='stop')await s.cmd('stop')
  if(choice==='mode')s.sandbox.stopAudition()
  if(choice==='solo')await s.cmd('preview',{uid:s.track(99).uid})
  if(choice==='pause')await s.cmd('play')
  if(choice.startsWith('add')){added=s.add(c);await drain();if(choice==='add_stop')await s.cmd('stop')}
  const stopped=heard(s);g?.release();await Promise.all([a,added]);await s.tick(1150)
  const label=(pending?'pending ':'waiting ')+choice
  if(choice==='add'){
   const v=s.events(2).filter(x=>x.when<x.stopAt&&x.when<s.now)
   eq(label+' claims once on the live clock',[stopped,s.ui(),s.start===s.origin,s.state().playing,s.calls('claimListen'),s.calls('cancelListen'),s.requests.length,v.map(e=>[e.when,e.offset]),heard(s)],
    [[],null,true,true,pending?[2]:[],[],2,[[s.start+frames(.5),frames(.5)]],[2]])
  }else if(choice==='pause'){
   eq(label+' silence held after late reply',[stopped,heard(s),s.ui(),s.state().playing],[[],[],[2,false,false,false],false])
   await s.cmd('play');await s.tick(700);eq(label+' resume only latest loop',heard(s),[2])
  }else eq(label+' no old or late monitor audio',[stopped,heard(s),s.ui(),s.state().playing,!!s.run('trackPreview')],[[],[],null,false,choice==='solo'])
 }
 {
  const s=await live();s.sandbox.rpc=async op=>{if(op==='audio')throw Error('failed render')}
  await assert.rejects(s.listen(s.clip(2)),/failed render/);await s.tick(1000)
  eq('render failure releases outgoing loop',[s.ui(),heard(s),s.state().playing],[null,[],false])
 }
}
async function headroom(){
 for(const peak of [.14,.99]){
  const s=await live(true,120,{peak}),last=1.13-peak,cue=s.start+frames(.5)
  await s.listen(s.clip(2,{peak:last}));await s.tick(100);s.run('applyMonitorLevel()');await s.tick(500)
  let max=0
  const rows=s.voices.filter(v=>v.id!==99)
  for(let f=s.click;f<s.now;f++){
   const dry=.92*.75*s.output.at(f),wet=rows.reduce((sum,v)=>sum+gain(v,f)*(v.id===1?peak:last),0)
   max=Math.max(max,dry+wet)
  }
  eq('peak '+peak+' rebalancing during wait keeps ceiling and exact switch',[Math.round(max*1e6),span(s,s.click,cue,s.now,1,2)],[800000,[0,0,0]])
 }
}
async function main(){
 await timing();await switches();await exits();await headroom()
 const n=checks.filter(Boolean).length;console.log('RESULT',n,'passed',checks.length-n,'failed');if(n<checks.length)process.exitCode=1
}
main().catch(e=>{console.error(e);process.exitCode=1})