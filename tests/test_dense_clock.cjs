'use strict'
const {fixture,hz}=require('./phase_clock.cjs')
const assert=require('node:assert/strict')
const even=x=>x%1===.5?Math.floor(x)+(Math.floor(x)%2):Math.round(x)
async function check(bpm){
 const s=fixture(process.argv[2]||'web')
 s.run('mix.bars=16;mix.tempo='+bpm)
 await s.add(...Array.from({length:32},(_,i)=>s.clip(i+1,{kind:'shot',duration:.012,peak:.003})))
 s.run('mix.list.forEach((t,i)=>{if(i%2)t.steps=Array(16).fill(.65);else t.repeat=.25})')
 await s.cmd('play')
 const batch=s.voices.length
 assert.ok(batch<=1800,'oversized initial burst: '+batch)
 const fpb=hz*60/bpm,period=even(fpb*64),start=s.origin
 // Force transitions between the foreground and background lookaheads.
 await s.tick(790);s.run('globalThis.document={hidden:true}')
 await s.tick(2400);s.run('document.hidden=false')
 await s.tickTo(start+2*period)
 const wanted=Array.from({length:512},(_,i)=>start+Math.floor(i/256)*period+even((i%256)*.25*fpb))
 for(let i=1;i<=32;i++){
  const log=s.events(i).filter(v=>v.when<start+2*period)
  assert.deepEqual(log.map(v=>v.when),wanted)
  assert.ok(log.every(v=>v.assignedAt<v.when&&v.offset===0))
 }
 await s.cmd('stop');assert.equal(s.run('nodes.size'),0)
 console.log('PASS',bpm,'BPM',batch,'initial voices, 16384 on-time attacks, no omissions or duplicates')
}
;(async()=>{for(const bpm of [120,179.7,400])await check(bpm)})().catch(e=>{console.error(e);process.exitCode=1})
