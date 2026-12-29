'use strict'
// Run with node tests/test_handoff.cjs [web]. No host, files, hardware or wall clock.
const {fixture,hz,frames,drain}=require('./phase_clock.cjs')
const assert=require('node:assert/strict'),web=process.argv[2]||'web'
const checks=[],shot={kind:'shot',category:'kick',duration:.08,match:'exact'}
function eq(name,actual,expected){
 let ok=true;try{assert.deepEqual(actual,expected)}catch{ok=false}
 checks.push({name,ok,...ok?{}:{actual,expected}})
}
function setup(){
 const s=fixture(web),host=s.sandbox.rpc,wire=[],saves=[];let gen=0
 s.sandbox.nextListenGen=()=>++gen
 s.sandbox.save=(k,v)=>{if(k==='mix')saves.push(v)}
 s.sandbox.rpc=async(op,args)=>{
  wire.push({op,...args})
  if(op==='inspect')return s.inspect?.()||{state:1}
  return host(op,args)
 }
 s.calls=op=>wire.filter(x=>x.op===op)
 s.audio=()=>s.calls('audio').map(a=>[a.path,a.source??null,a.kind,a.pitch])
 s.gens=op=>s.calls(op).map(a=>a.listenGen)
 s.listen=c=>s.sandbox.auditionClip(c)
 s.preview=()=>s.sandbox.auditionState()
 s.grid=(t=s.track(2))=>[t.offset,t.repeat,t.steps]
 s.scan=(id=2)=>s.events(id).filter(e=>e.when<e.stopAt)
 s.saves=saves
 return s
}
async function live(ms=65){const s=setup();await s.add(s.clip(1));await s.cmd('play');await s.tick(ms);return s}
async function identity(){
 const variants={bpm:{bpm:165},effective:{effectiveBpm:180},kind:{kind:'loop'},path:{path:'virtual/3.wav'},pitch:{pitch:-2},category:{category:'snare'},id:{id:22}}
 for(const [k,extra] of Object.entries(variants))for(const mutates of [false,true]){
  const s=setup(),c=s.clip(2,shot);s.clip(3,shot);await s.listen(c)
  const v=mutates?Object.assign(c,extra):{...c,...extra},label=(mutates?'edited ':'new ')+k
  eq(label+' has no earlier rhythm',!!s.sandbox.auditionPattern(v),false)
  await s.add(v);const t=s.track(v.id),n=JSON.parse(t.render.path).n
  eq(label+' renders selected version and drops old rhythm',[s.audio().length,s.audio()[n],s.grid(t),t.name],
   [2,[v.path,v.effectiveBpm??v.bpm,v.kind,v.pitch||0],[0,null,null],v.name])
 }
 for(const [k,extra] of Object.entries(variants)){
  const s=setup(),c=s.clip(2,shot);s.clip(3,shot);await s.listen(c)
  const v={...c,...extra};await s.listen(v)
  eq('switching '+k+' plays the new version',[s.audio().length,s.preview()?.id??null,!!s.preview()?.playing],[2,v.id,true])
  await s.listen({...v});eq('repeating '+k+' toggles off without another render',[s.audio().length,s.preview()],[2,null])
 }
 {
  const s=setup(),c=s.clip(2,{...shot,effectiveBpm:130});await s.listen(c)
  const v={...c,bpm:65,name:'new label',fav:true};await s.add(v)
  eq('same effective tempo and changed display metadata retain the render',[s.audio().length,s.track(2).name,s.track(2).source,s.grid()],[1,v.name,130,[0,1,null]])
 }
 for(const bpm of [true,false]){
  const s=setup(),c=s.clip(2,{...shot,state:0});await s.listen(c)
  s.inspect=()=>({state:1,...bpm?{bpm:175}:{kind:'loop'}})
  await s.add(c);const t=s.track(2)
  eq('post-inspection '+(bpm?'BPM':'kind')+' invalidates prior shot grid',[s.audio().length,t.source,t.kind,s.grid()],[2,bpm?175:120,bpm?'shot':'loop',[0,null,null]])
 }
 for(const when of ['before','after']){
  const s=setup(),g=s.hold(2),c=s.clip(2,{match:'exact'}),listen=s.listen(c);await drain();assert(g.waiting)
  if(when==='before')c.effectiveBpm=180
  const add=s.add(c);if(when==='after')c.effectiveBpm=180
  await drain();g.release();await Promise.all([listen,add]);const t=s.track(2),n=JSON.parse(t.render.path).n
  eq('edit '+when+' claim keeps click-time source',[t.source,s.audio()[n][1],s.audio().length,s.gens('claimListen'),s.gens('cancelListen')],
   when==='before'?[180,180,2,[],[1]]:[120,120,1,[1],[]])
 }
}
async function pending(){
 for(const replaced of [false,true]){
  const s=setup(),c=s.clip(2,shot),g=s.hold(2),a=s.listen(c);await drain();assert(g.waiting)
  const b=s.add({...c});const newer=replaced?s.listen({...c,category:'hat',pitch:2}):null
  await drain();g.release();await Promise.all([a,b,newer]);const t=s.track(2)
  eq('claimed request survives '+(replaced?'new audition':'monitor close'),
   [s.gens('claimListen'),s.gens('cancelListen'),t.pitch,s.grid(),s.audio().length,JSON.parse(t.render.path).n,s.preview()?.id??null],[[1],[],0,[0,1,null],replaced?2:1,0,replaced?2:null])
 }
 {
  const s=setup(),c=s.clip(2,shot),g=s.hold(2),a=s.listen(c);await drain()
  const b=s.listen({...c,pitch:2});await b;const d=s.add(c);g.release();await Promise.all([a,d]);const t=s.track(2)
  eq('late reply cannot reclaim a switched version',[s.gens('claimListen'),s.gens('cancelListen'),s.audio().length,JSON.parse(t.render.path).n,s.grid(),s.preview()],[[],[1],3,2,[0,null,null],null])
 }
 {
  const s=setup(),c=s.clip(2,shot),g=s.hold(2),a=s.listen(c);await drain();const b=s.add(c),d=s.add(c)
  await drain();g.release();await Promise.all([a,b,d]);const rows=Array.from(s.run('mix.list'))
  eq('two add presses create two ordered rows with one claim',[rows.length,new Set(rows.map(t=>t.uid)).size,s.gens('claimListen'),s.audio().length,rows.map(t=>t.repeat),s.run('historyStack.length')],[2,2,[1],2,[1,null],2])
 }
 for(const undo of [false,true]){
  const s=setup(),c=s.clip(2,shot),g=s.hold(2),a=s.listen(c);await drain();const b=s.add(c);await drain()
  await s.cmd(undo?'undo':'stop');g.release();await Promise.all([a,b]);const st=s.state()
  eq('late claim honors '+(undo?'undo':'stop'),[st.playing,st.ids,st.nodes,s.preview()],[false,undo?[]:[2],0,null])
 }
}
async function pauses(){
 for(const pause of [false,true]){
  const s=setup(),c=s.clip(2,shot);let release;s.run('music()').resumeWait=new Promise(r=>release=r)
  const a=s.listen(c);await drain();assert(s.run('!!startingMix'));if(pause)await s.cmd('play')
  const b=s.add(c);await drain();release();await Promise.all([a,b]);const st=s.state()
  eq('resume in progress '+(pause?'respects explicit pause':'retains play intent'),[st.playing,st.connected,s.audio().length,s.grid()],[!pause,pause?[]:[2],1,[0,1,null]])
 }
 for(const pending of [false,true]){
  const s=await live(),c=s.clip(2,shot),g=pending?s.hold(2):null,a=s.listen(c);await drain();await s.cmd('play')
  const pos=s.state().position,b=s.add(c);g?.release();await Promise.all([a,b]);const st=s.state()
  eq('pause before '+(pending?'pending':'ready')+' handoff holds cursor and rhythm',[st.playing,st.position,st.nodes,s.grid()],[false,pos,0,[0,1,null]])
 }
}
async function clock(){
 for(const delta of [-52,-44,-10,0,5,13,45,200]){
  const s=setup(),c=s.clip(2,{...shot,frames:16});await s.listen(c);const origin=s.origin
  await s.tickTo(origin+delta);await s.add(c);await s.tick(300)
  const heard=s.scan().filter(e=>e.when<s.now)
  eq('16-frame shot transferred '+delta+' frames from attack',
   [heard.filter(e=>e.offset===0).length,heard.reduce((n,e)=>n+e.stopAt-e.when,0),heard.every(e=>e.when-e.offset===origin)],
   [1,16,true])
 }
 for(const ms of [485,486,487,488,489,490,491]){
  const s=await live(60+ms),c=s.clip(2,{...shot,category:'other',frames:3000}),g=s.hold(2),slow=s.hold(3)
  const a=s.listen(c);await drain();const b=s.add(c,s.clip(3));await drain();g.release();await s.tick(15)
  const early=s.state().connected;slow.release();await Promise.all([a,b]);await s.tick(1100)
  const beat=ms<=488?1:2,v=s.scan().filter(e=>e.when<s.now)
  eq('pending hit ready '+(500-ms)+' ms before next beat in a slow batch',
   [early,s.grid(),v.map(e=>[e.when,e.offset])],[[1,2],[beat,0,null],[[s.origin+frames(beat/2),0]]])
 }
 for(const ms of [45,75,145,575,8150]){
  const s=setup(),c=s.clip(2,shot);await s.listen(c);const origin=s.origin;await s.tick(ms);await s.add(c);await s.tick(525)
  const v=s.scan().filter(e=>e.when<s.now),heads=v.filter(e=>e.offset===0).map(e=>e.when)
  const expected=[];for(let i=origin;i<s.now;i+=hz/2)expected.push(i)
  eq('solo handoff at '+ms+' ms keeps every attack once on the original grid',[s.origin,heads,v.every(e=>(e.when-e.offset-origin)%(hz/2)===0),s.audio().length],[origin,expected,true,1])
 }
 for(const pending of [false,true])for(const category of ['kick','hat','snare','loop']){
  const ms=category==='hat'?315:category==='snare'?565:65,s=await live(ms)
  const c=s.clip(2,category==='loop'?{match:'exact'}:{...shot,category}),g=pending?s.hold(2):null,a=s.listen(c)
  await drain();const b=s.add(c);g?.release();await Promise.all([a,b])
  const first=s.scan()[0],beat=category==='hat'?1.5:category==='snare'?3:1,at=s.origin+frames(beat/2)
  eq((pending?'pending ':'waiting ')+category+' enters at its cue without an earlier tail',
   [first?.when,first?.offset,s.audio().length,s.state().connected],[at,category==='loop'?hz/2:0,2,[1,2]])
 }
 for(const category of ['kick','hat','snare','clap','other'])for(const pending of [false,true]){
  const s=await live(222),c=s.clip(2,{...shot,category,duration:4,frames:900}),g=pending?s.hold(2):null,a=s.listen(c);await drain()
  const grid=s.sandbox.auditionPattern(c),b=s.add(c);g?.release();await Promise.all([a,b]);const t=s.track(2),args=s.sandbox.argsFor(t)
  const exp=category==='kick'?[0,1]:category==='hat'?[.5,1]:category==='other'?[1,0]:[1,2]
  eq((pending?'pending ':'ready ')+category+' uses decoded frames for the heard, added and saved pattern',
   [pending||!!grid&&grid.offset===t.offset&&grid.repeat===t.repeat,[args.offset,args.repeat],s.grid(s.saves.at(-1).list.at(-1)),!!t.followShot],[true,exp,[...exp,null],false])
 }
 for(const overflow of [0,1]){
  const s=setup();s.run('mix.tempo=137');const limit=Math.floor(60*hz/137)
  const c=s.clip(2,{...shot,duration:.001,frames:limit+overflow});await s.listen(c);await s.add(c)
  eq('fractional beat length plus '+overflow+' frames never overlaps',s.grid(),[0,overflow?0:1,null])
 }
 for(const fail of ['inspect','capacity','muted']){
  const s=setup(),c=s.clip(2,{...shot,state:fail==='inspect'?0:1});await s.listen(c)
  if(fail==='inspect')s.inspect=()=>{throw Error('invalid sample')}
  if(fail==='capacity')s.sandbox.MAX_TRACKS=0
  if(fail==='muted')s.run('mix.faders.other={mute:true}')
  await s.add(c).catch(e=>{if(fail!=='capacity')throw e})
  eq(fail+' leaves no stranded transport',[s.state().playing,s.preview(),s.state().nodes],[false,null,0])
 }
}
async function main(){
 await identity();await pending();await pauses();await clock()
 const failed=checks.filter(c=>!c.ok).length
 console.log(JSON.stringify({passed:checks.length-failed,failed,checks},null,2))
 if(failed)process.exitCode=1
}
main().catch(e=>{console.error(e);process.exitCode=1})
