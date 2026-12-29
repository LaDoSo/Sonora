'use strict'
// Replay held renders and audio frames without the host or a sound card.
const {fixture,frames,drain}=require('./phase_clock.cjs')
const assert=require('node:assert/strict'),path=require('node:path')
const web=process.argv[2]||path.resolve(__dirname,'../web')
const live=(s,id)=>s.events(id).filter(e=>e.when<e.stopAt&&e.when<s.now)
const sounding=(s,id)=>live(s,id).filter(e=>e.stopAt>s.now&&e.mixInput.to.gain.at(s.now)>0)
const tests=[]
function test(name,fn){tests.push([name,fn])}
async function play(rack){
 const s=fixture(web)
 if(rack){await s.add(s.clip(99));await s.cmd('play')}
 return s
}
async function swap(rack){
 const s=await play(rack)
 await s.sandbox.auditionClip(s.clip(1))
 await s.tickTo(s.origin+frames(.125))
 const hold=s.hold(2),next=s.sandbox.auditionClip(s.clip(2))
 await drain();assert(hold.waiting)
 return {s,finish:async()=>{hold.release();await next}}
}
for(const loading of [true,false]){
 test('return to sounding loop during '+(loading?'render':'cue delay'),async()=>{
  const {s,finish}=await swap(false),origin=s.origin
  if(!loading)await finish()
  await s.tick(70)
  assert(s.run('mixAudition').carrying(s.clip(1)))
  await s.sandbox.auditionClip(s.clip(1))
  if(loading)await finish()
  await s.tick(2200)
  const state=s.sandbox.auditionState()
  assert.deepEqual([state.id,state.playing,state.pending,state.waiting],[1,true,false,false])
  assert.equal(s.origin,origin)
  assert.equal(s.requests.length,2)
  assert.equal(live(s,2).length,0)
  assert.equal(sounding(s,1).length,1)
 })
}
for(const elapsed of [20,500]){
 test(elapsed===20?'unheard kick waits for its attack after pause':'sounding kick resumes at its actual offset',async()=>{
  const s=await play(true)
  await s.tick(90)
  await s.sandbox.auditionClip(s.clip(1,{kind:'shot',duration:.25,category:'kick'}))
  await s.tick(elapsed)
  const cue=s.events(1)[0].when,stop=s.now
  await s.cmd('play');await s.tick(80);await s.cmd('play')
  const resumed=s.now+frames(.06)
  await s.tick(520)
  const heard=live(s,1).filter(e=>e.when>=resumed)
  assert.equal(heard.length,1)
  assert.deepEqual([heard[0].when,heard[0].offset],[resumed+Math.max(0,cue-stop),Math.max(0,stop-cue)])
 })
}
for(const rack of [false,true]){
 test('seek while a replacement loads '+(rack?'with backing':'on an empty rack'),async()=>{
  const {s,finish}=await swap(rack)
  await s.cmd('seek',{p:.53125})
  await s.tick(110)
  assert(Math.abs(s.state().position-8.6)<.001)
  assert.equal(sounding(s,1).length,1)
  const old=sounding(s,1)[0]
  assert.equal(old.offset,frames(.25))
  await finish();await s.tick(360)
  assert.equal(sounding(s,1).length,0)
  assert.equal(sounding(s,2).length,1)
  assert.equal(sounding(s,2)[0].when,s.origin+frames(4.5))
  assert.equal(s.requests.length,rack?3:2)
  if(rack)assert.equal(live(s,99).filter(e=>e.stopAt>s.now).length,1)
 })
}
for(const op of ['play','stop']){
 test(op+' after a seek wins over the delayed render',async()=>{
  const {s,finish}=await swap(false)
  await s.cmd('seek',{p:.75});await s.tick(120);await s.cmd(op)
  await finish();await s.tick(600)
  assert.equal(s.state().playing,false)
  assert.equal(sounding(s,1).length,0)
  assert.equal(live(s,2).length,0)
  assert.equal(s.sandbox.auditionState()?.id??null,op==='play'?2:null)
 })
}
async function main(){
 for(const [name,fn] of tests){
  try{await fn();console.log('PASS',name)}
  catch(e){console.error('FAIL',name,e);process.exitCode=1}
 }
}
main().catch(e=>{console.error(e);process.exitCode=1})
