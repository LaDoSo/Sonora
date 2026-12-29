'use strict'
const {withStudio}=require('./studio_harness.cjs')
withStudio(async({page:p,reset,eq,miniPage})=>{
 await reset(1)
 await p.locator('#clipStretch').click()
 const drag=async(w,loc,dx,dy=0,hold=false,stop=false)=>{
  const r=await loc.boundingBox(),x=r.x+r.width/2,y=r.y+r.height/2
  await w.mouse.move(x,y);await w.mouse.down()
  if(hold)await w.waitForTimeout(260)
  await w.mouse.move(x+dx,y+dy,{steps:7})
  if(!stop)await w.mouse.up()
 }
 const lane=p.locator('.tape').first(),block=lane.locator('.block').first()
 const width=async()=> (await p.locator('.panel').first().boundingBox()).width
 const boardHeight=async()=>Math.round((await p.locator('.workspace').boundingBox()).height)
 const initialHeight=await boardHeight(),left=p.locator('#workspaceStart'),bottom=p.locator('#workspaceBottom'),initialWidth=await width()
 await drag(p,bottom,0,-70)
 eq('bottom outer edge resizes the workspace',await boardHeight(),initialHeight-70)
 await bottom.dblclick()
 eq('double click restores workspace height',await boardHeight(),initialHeight)
 await drag(p,left,-48)
 eq('left edge grows the board into sidebar space',Math.round(await width()-initialWidth),48)
 await left.dblclick()
 eq('double click restores workspace left edge',Math.round(await width()-initialWidth),0)
 const split=p.locator('#workspaceSplitter')
 const start=await width()
 await split.evaluate(el=>el.addEventListener('pointerdown',e=>{el.testPointer=e.pointerId},{once:true}))
 await drag(p,split,-68,0,false,true)
 await split.evaluate(el=>{
  const pointerId=el.testPointer
  el.releasePointerCapture(pointerId)
  el.dispatchEvent(new PointerEvent('lostpointercapture',{bubbles:true,pointerId}))
 })
 await p.mouse.up()
 eq('board right edge stretches even after early capture loss',Math.round(await width()-start),-68)
 await drag(p,split,30,0,false,true);await p.keyboard.press('Escape');await p.mouse.up()
 eq('escape restores board width',Math.round(await width()-start),-68)
 await drag(p,p.locator('#laneSplitter'),0,24)
 eq('bottom grip resizes waveform lanes',(await lane.boundingBox()).height,60)
 const beat=(await lane.boundingBox()).width/16
 await drag(p,block.locator('.right'),2*beat)
 await p.waitForFunction(()=>!mix.list[0].pending)
 eq('right edge changes render length and repeat, single render on release',await p.evaluate(()=>[mix.list[0].stretchBeats,interval(mix.list[0]),probe.requests.length,probe.requests.at(-1).stretchBeats]),[6,6,2,6])
 await drag(p,block.locator('.left'),beat)
 await p.waitForFunction(()=>!mix.list[0].pending)
 eq('left edge fixes the right endpoint',await p.evaluate(()=>[mix.list[0].offset,mix.list[0].stretchBeats,probe.requests.length]),[1,5,3])
 await p.keyboard.down('Control');await drag(p,block,3*beat);await p.keyboard.up('Control')
 eq('Ctrl-drag uses an independent one-shot with the same buffer',await p.evaluate(()=>[mix.list.length,mix.list[1]?.offset,mix.list[0].uid!==mix.list[1]?.uid,interval(mix.list[1]),probe.requests.length]),[2,4,true,0,3])
 await p.keyboard.press('Control+z')
 eq('undo copy',await p.evaluate(()=>mix.list.length),1)
 await block.click({button:'right'});await p.click('[data-a="m.duplicate"]')
 eq('menu copy on the next beat',await p.evaluate(()=>mix.list[1].offset),2)
 const ruler=p.locator('.ruler')
 await drag(p,ruler,-6*beat,0,true,true)
 eq('held ruler shows position without restarting the clock',await p.evaluate(()=>[scrubBeat,pausedBeat,!!$('.placeGuide')]),[2,0,true])
 await p.mouse.up()
 eq('ruler release sets beat 3',await p.evaluate(()=>[scrubBeat,pausedBeat,playing]),[null,2,false])
 await drag(p,ruler,-4*beat,0,true,true)
 await p.evaluate(()=>{
  const {pointer:pointerId,tape}=slide
  tape.releasePointerCapture(pointerId)
  tape.dispatchEvent(new PointerEvent('lostpointercapture',{bubbles:true,pointerId}))
  document.dispatchEvent(new PointerEvent('pointermove',{bubbles:true,pointerId,buttons:0,clientX:142}))
 })
 await p.mouse.up()
 eq('early capture loss still uses the matching release position',await p.evaluate(()=>[scrubBeat,pausedBeat,!!$('.placeGuide')]),[null,4,false])
 await drag(p,ruler,-6*beat,0,true,true)
 await p.evaluate(()=>{
  const {pointer:pointerId,tape}=slide
  tape.dispatchEvent(new PointerEvent('lostpointercapture',{bubbles:true,pointerId}))
  tape.dispatchEvent(new PointerEvent('pointercancel',{bubbles:true,pointerId}))
 })
 await p.mouse.up()
 eq('cancel after capture loss leaves position unchanged',await p.evaluate(()=>[scrubBeat,pausedBeat,!!$('.placeGuide')]),[null,4,false])
 await p.evaluate(()=>playMix())
 await drag(p,ruler,2*beat,0,true)
 eq('moving a running transport resumes at selected beat',await p.evaluate(()=>[playing,Math.abs(playhead()-10)<.9]),[true,true])
 await p.evaluate(()=>stopMix(true))
 const w=await miniPage()
 await drag(w,w.locator('.ruler'),0,0,true)
 await w.evaluate(()=>Promise.all(sent))
 eq('mini ruler sets main playhead',await p.evaluate(()=>pausedBeat),8)
 await w.close()
 await block.click({button:'right'});await p.click('[data-a="m.resetLength"]')
 await p.waitForFunction(()=>!mix.list[0].pending)
 eq('reset only affects original length',await p.evaluate(()=>[mix.list[0].stretchBeats,mix.list[1].stretchBeats]),[null,5])
 await reset(32)
 await p.evaluate(async()=>{
  await playMix()
  window.gaps=[];window.longs=[]
  const observer=new PerformanceObserver(list=>longs.push(...list.getEntries().map(e=>e.duration)));observer.observe({type:'longtask'})
  let last=0;window.measure=true
  function frame(t){if(last)gaps.push(t-last);last=t;if(measure)requestAnimationFrame(frame)}
  requestAnimationFrame(frame)
 })
 await p.waitForTimeout(350)
 const r=await ruler.boundingBox(),y=r.y+r.height/2
 await p.mouse.move(r.x+4,y);await p.mouse.down()
 await p.evaluate(()=>{gaps.length=0;longs.length=0})
 for(let i=0;i<3;i++){
  await p.mouse.move(r.x+r.width-4,y,{steps:32});await p.mouse.move(r.x+4,y,{steps:32})
 }
 await p.mouse.up()
 const measurement=await p.evaluate(()=>{
  measure=false;const active=playing;stopMix(true);const sorted=gaps.sort((a,b)=>a-b)
  return {frames:sorted.length,p95:sorted[Math.floor(sorted.length*.95)],worst:sorted.at(-1),longs,tracks:mix.list.length,audio:probe.requests.length,active}
 })
 console.log('RACK_STRESS',JSON.stringify(measurement))
 eq('32 tracks during fast scrubbing keep clock alive without rerendering', [measurement.tracks,measurement.audio,measurement.active],[32,32,true])
})
