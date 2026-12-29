'use strict'
// Bound the cost of the worst grid without timing-sensitive wall-clock assertions.
const {withStudio}=require('./studio_harness.cjs')
withStudio(async({page:p,reset,eq,miniPage})=>{
 await reset(0)
 await p.evaluate(async()=>{
  mix.bars=16
  const clips=Array.from({length:32},(_,i)=>probe.sample(i+1,{category:'drums',wave:Array.from({length:192},(_,j)=>Math.floor(240*Math.abs(Math.cos((i+1)*.01+j*.06))))}))
  await addClips(clips,'drums')
  mix.list.forEach((t,i)=>{
   if(i===0)t.repeat=4
   else if(i===1){t.repeat=4;t.render={...t.render,duration:1}}
   else if(i%2)t.steps=Array.from({length:16},(_,j)=>[1,.65,.4,1][j%4])
   else t.repeat=.25
  })
  studioDraw();$('#rack').scrollTop=0
  await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))
 })
 eq('layout stays bounded at 32 tracks and 16 bars',await p.evaluate(()=>[
  mix.list.reduce((n,t)=>n+[...trackEvents(t)].length,0),$$('#rack *').length<2500,$$('.repeatStrip').length,$$('.stepMarks').length
 ]),[7712,true,17,15])
 const lane=i=>p.locator('.track .tape').nth(i)
 async function xy(i,beat,h=.5){
  const r=await lane(i).boundingBox()
  return [r.x+r.width*beat/64,r.y+r.height*h]
 }
 const click=async(i,at,h)=>p.mouse.click(...await xy(i,at,h))
 await p.evaluate(()=>{
  const original=previewTrack
  window.clicks=[]
  previewTrack=(t,pos)=>{clicks.push([t.id,pos]);return original(t,pos)}
 })
 await click(0,10)
 eq('click inside third cycle uses local sample time',await p.evaluate(()=>[clicks[0]?.[0],Math.abs(clicks[0]?.[1]-.5)<.08]),[1,true])
 await click(1,9)
 eq('partial-width hits use their own duration',await p.evaluate(()=>[clicks[1]?.[0],Math.abs(clicks[1]?.[1]-.5)<.11]),[2,true])
 await click(1,11)
 eq('between two hits the ruler seeks normally',await p.evaluate(()=>[clicks.length,Math.abs(pausedBeat-11)<.25,previewUid]),[2,true,''])
 await click(3,8.1,.77)
 eq('dense step paths still allow audition',await p.evaluate(()=>clicks.at(-1)),[4,0])
 await p.evaluate(()=>command('stop'))
 const [x,y]=await xy(0,6)
 await p.mouse.move(x,y);await p.mouse.down();await p.mouse.move(...await xy(0,10),{steps:6});await p.mouse.up()
 eq('dragging a later cycle shifts the whole track once',await p.evaluate(()=>[
  mix.list[0].offset,historyStack.length,[...trackEvents(mix.list[0])].length,clicks.length
 ]),[4,2,15,3])
 await p.evaluate(()=>command('undo'))
 eq('undo keeps the same compact geometry',await p.evaluate(()=>[mix.list[0].offset,$$('.repeatStrip').length]),[0,17])
 const w=await miniPage()
 eq('mini window reuses the compact lanes',await w.evaluate(()=>[$$('.repeatStrip').length,$$('.stepMarks').length]),[17,15])
 await w.close()
 await p.evaluate(()=>{for(const t of mix.list){t.steps=null;t.repeat=.25}studioDraw()})
 eq('8192 regular triggers share 32 waveform definitions',await p.evaluate(()=>[
  mix.list.reduce((n,t)=>n+[...trackEvents(t)].length,0),$$('.repeatStrip pattern').length,$$('#rack *').length<2000
 ]),[8192,32,true])
 await p.evaluate(()=>{for(const t of mix.list)t.steps=Array(16).fill(1);studioDraw()})
 eq('8192 step hits use 32 paths',await p.evaluate(()=>[
  mix.list.reduce((n,t)=>n+[...trackEvents(t)].length,0),$$('#rack .stepMarks path').length
 ]),[8192,32])
}).catch(e=>{console.error(e);process.exitCode=1})
