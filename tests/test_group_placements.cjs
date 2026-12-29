'use strict'
const {withStudio}=require('./studio_harness.cjs')
withStudio(async({page:p,eq,reset,miniPage})=>{
 await reset(0)
 await p.locator('#clipStretch').click()
 await p.evaluate(async()=>{
  const orig=rpc
  rpc=async(op,args)=>{
   const f=await orig(op,args)
   if(op==='audio'&&args.kind==='shot'&&!args.stretchBeats){
    const b=music().createBuffer(2,3528,44100);buffers.set(f.path,b)
    Object.assign(f,{frames:b.length,duration:b.duration,beats:0})
   }
   return f
  }
  await addClips([probe.sample(1,{name:'Drum Loop',category:'drums'}),probe.sample(2,{kind:'shot',name:'Kick',duration:.08,category:'kick'})],'drums')
  await addClips([probe.sample(3,{category:'bass'})],'bass')
 })
 const drums='.group[data-g="drums"]',bass='.group[data-g="bass"]'
 const hit=drums+' .track:last-child',at=n=>hit+' .block[data-at="'+n+'"]'
 const rect=async sel=>await p.locator(sel).first().boundingBox()
 async function drag(sel,dx,dy=0,opts={}){
  const w=opts.w||p,r=await w.locator(sel).first().boundingBox(),x=r.x+r.width/2,y=r.y+r.height/2
  await w.mouse.move(x,y)
  if(opts.shift)await w.keyboard.down('Shift')
  await w.mouse.down()
  if(opts.late)await w.keyboard.down('Shift')
  await w.mouse.move(x+dx,y+dy,{steps:9})
  if(opts.cancel)await w.keyboard.press('Escape')
  if(opts.held)await opts.held()
  await w.mouse.up()
  if(opts.shift||opts.late)await w.keyboard.up('Shift')
 }
 const points=()=>p.evaluate(()=>Array.from(trackEvents(mix.list[1]),e=>e[0]))
 const height=async sel=>(await rect(sel)).height
 // Compare the first-frame estimate with a rendered row in the same container.
 // A new clone has no remembered size, even on a fast machine.
 const rowHeights=()=>p.evaluate(()=>{
  const track=document.querySelector('.group[data-g="drums"] .track')
  const copy=track.cloneNode(true)
  copy.style.contentVisibility='hidden'
  track.after(copy)
  try{
   const reserved=copy.getBoundingClientRect().height
   copy.style.contentVisibility='visible'
   return [reserved,copy.getBoundingClientRect().height]
  }finally{copy.remove()}
 })
 eq('unpainted default row reserves its real height',await rowHeights(),[57,57])
 const sizes=()=>p.evaluate(()=>Array.from(document.querySelectorAll('.group[data-g="drums"] .track:first-of-type,.group[data-g="drums"] .track:last-child,.group[data-g="drums"] .track:last-child .trackTop *, .group[data-g="drums"] .groupTitle'),el=>[el.className,el.getBoundingClientRect().height]).filter(a=>a[1]>27))
 console.log('GROUP_GEOMETRY',await sizes())
 const base=await height(drums),h=await height(bass+' .tape'),trackW=(await rect(hit+' .tapeInner')).width
 await drag(drums+' .groupHeight',0,96)
 eq('unpainted enlarged row reserves its real height',await rowHeights(),[105,105])
 console.log('SIZED',await sizes())
 eq('dragging the group border only expands its two rows',[
  await height(drums)-base,await height(drums+' .tape'),await height(hit+' .tape'),await height(bass+' .tape')],[96,h+48,h+48,h])
 await drag(drums+' .groupHeight',0,-52,{cancel:true})
 eq('Escape cancels only the resize',await height(drums)-base,96)
 await drag(drums+' .groupScale.right',110)
 const px=(await rect(hit+' .tapeInner')).width/16
 eq('horizontal edge zoom is local, no render or project changes',[
  Math.round(px*16/trackW),Math.round((await rect(bass+' .tapeInner')).width/trackW),
  await p.evaluate(()=>[probe.requests.length,historyStack.length,mix.list.map(t=>t.stretchBeats??null)])],[2,1,[3,2,[null,null,null]]])
 eq('zoomed drop maps screen center to correct beat',await p.evaluate(()=>{
  const target=document.querySelector('.group[data-g="drums"] .tape'),b=target.getBoundingClientRect()
  return dropPlace({target,clientX:b.x+b.width/2,shiftKey:false}).offset
 }),4)
 await drag(at(0),px*2,0,{shift:true,held:async()=>{
  await p.waitForFunction(()=>!!document.querySelector('.copyGhost'))
  eq('preview has a separate ghost and does not edit source',await p.evaluate(()=>[
   mix.list[1].offset,mix.list[1].copies??null,slide.next,$('.placeGuide').textContent]),[0,null,2,'复制 · 第 1 小节 · 第 3 拍'])
 }})
 eq('Shift drag gives independent start in same row with shared audio',await p.evaluate(()=>[
  mix.list.length,probe.requests.length,mix.list[1].offset,mix.list[1].copies,$$('.group[data-g="drums"] .track:last-child .block').length,previewUid]),[3,3,0,[2],2,''])
 eq('copy uses real waveform and refreshes exports',await p.evaluate(()=>[
  document.querySelector('.block[data-copy] use')?.getBBox().width>0,argsFor(mix.list[1]).positions,recTrack(mix.list[1]).positions]),[true,[0,2],[0,2]])
 await p.keyboard.press('Control+z');eq('undo copy',await points(),[0])
 await p.keyboard.press('Control+y');eq('redo copy',await points(),[0,2])
 await drag(at(2),2*px,0,{late:true})
 eq('press then Shift drag a copy',await points(),[0,2,4])
 await drag(at(4),px)
 eq('move just the later hit',await points(),[0,2,5])
 await drag(at(2),3*px,0,{shift:true})
 eq('an occupied position never doubles the hit',await points(),[0,2,5])
 await drag(at(2),px,0,{shift:true,cancel:true})
 eq('Escape discards the copy',await points(),[0,2,5])
 await p.locator(at(5)).click({button:'right'})
 await p.locator('[data-a="m.removeHit"]').click()
 eq('local deletion keeps the original and other copy',await points(),[0,2])
 await p.locator(at(0)).click({button:'right'})
 await p.locator('[data-a="m.copyHit"]').click()
 eq('menu adds to same row',await points(),[0,1,2])
 await p.evaluate(()=>exportMix('tracks'))
 eq('one arranged export and project retain all attacks',await p.evaluate(()=>{
  const args=probe.events.find(e=>e.op==='export').args,t=restoreProject(probe.saves.at(-1)).list[1]
  return [args.tracks.length,args.tracks[1].positions,args.scope[1].positions,t.copies]
 }),[3,[0,1,2],[0,1,2],[1,2]])
 await p.locator(at(0)).click({button:'right'})
 await p.locator('[data-a="m.removeHit"]').click()
 eq('deleting original retains subsequent hits',await points(),[1,2])
 await p.keyboard.press('Control+z')
 eq('Web Audio actually queues the three attacks',await p.evaluate(async()=>{
  const log=[],proto=AudioBufferSourceNode.prototype,start=proto.start
  proto.start=function(when,...args){
   if(this.buffer===buffers.get(mix.list[1].render.path))log.push(Math.round((when-beginTime)*context.sampleRate))
   return start.call(this,when,...args)
  }
  try{await playMix();return log}finally{proto.start=start;stopMix(true)}
 }),[0,22050,44100])
 await p.evaluate(()=>playMix())
 await drag(at(2),px,0,{shift:true})
 eq('copy while playing keeps the clock and does not decode again',await p.evaluate(()=>[playing,probe.requests.length,mix.list[1].copies]),[true,3,[1,2,3]])
 await p.evaluate(()=>stopMix(true))
 await drag(drums+' .groupNavigator i',trackW/4)
 eq('panning maintains a consistent playhead and drop beat',await p.evaluate(async()=>{
  await command('seek',{p:6/16});refreshPlayheadMetrics()
  const target=document.querySelector('.group[data-g="drums"] .tape'),b=target.getBoundingClientRect()
  const cursor=target.querySelector(':scope > i').getBoundingClientRect()
  return [dropPlace({target,clientX:b.x+b.width/4,shiftKey:false}).offset,Math.round((cursor.x-b.x)*100/b.width)]
 }),[6,25])
 await p.locator(drums+' .fold').click()
 await p.locator(drums+' .fold').click()
 eq('fold and reopen keeps independent group size and zoom',[
  await height(hit+' .tape'),Math.round((await rect(hit+' .tapeInner')).width/trackW)],[h+48,2])
 await p.locator(drums+' .groupCorner').dblclick()
 eq('double click resets group, not audio',[
  await height(hit+' .tape'),Math.round((await rect(hit+' .tapeInner')).width/trackW),await points()],[h,1,[0,1,2,3]])
 await drag(drums+' .groupCorner',110,60)
 eq('corner changes both dimensions',[
  await height(hit+' .tape'),Math.round((await rect(hit+' .tapeInner')).width/trackW),await height(drums)-base],[h+30,2,60])
 const w=await miniPage()
 const wpx=(await w.locator(hit+' .tapeInner').boundingBox()).width/16
 await drag(at(3),wpx*2,0,{w,shift:true})
 await w.evaluate(()=>Promise.all(sent))
 eq('mini Shift drag reaches main project',await points(),[0,1,2,3,5])
 await w.close()

 // A short hit's edge initially starts a stretch. Holding Shift only after
 // that press must cancel the stretch, restore its visual geometry, and copy
 // the unchanged original into the same lane instead.
 const edge=at(0)+' .clipEdge[data-edge="right"]'
 const er=await rect(edge),ex=er.x+er.width/2,ey=er.y+er.height/2
 const beforeEdge=await p.evaluate(()=>{
  const t=mix.list[1],block=document.querySelector('.group[data-g="drums"] .track:last-child .block[data-at="0"]')
  return [t.offset,t.stretchBeats??null,t.copies,block.style.cssText,probe.requests.length]
 })
 await p.mouse.move(ex,ey);await p.mouse.down()
 await p.mouse.move(ex+px*.35,ey,{steps:4})
 await p.waitForFunction(()=>slide?.edge==='right'&&slide.block.classList.contains('stretching'))
 await p.keyboard.down('Shift')
 await p.mouse.move(ex+px*6,ey,{steps:9})
 await p.waitForFunction(()=>slide?.copy==='hit'&&!!document.querySelector('.copyGhost'))
 eq('late Shift on a short-hit stretch edge restores the unmodified source',await p.evaluate(()=>{
  const t=mix.list[1],block=document.querySelector('.group[data-g="drums"] .track:last-child .block[data-at="0"]')
  return [t.offset,t.stretchBeats??null,t.copies,block.style.cssText,probe.requests.length,block.classList.contains('stretching'),slide.next]
 }),[...beforeEdge,false,6])
 await p.mouse.up();await p.keyboard.up('Shift')
 eq('late Shift from the edge creates exactly one more same-row hit',await p.evaluate(()=>[mix.list.length,mix.list[1].offset,mix.list[1].stretchBeats??null,mix.list[1].copies,probe.requests.length]),[3,0,null,[1,2,3,5,6],3])

 await drag(edge,px)
 await p.waitForFunction(()=>mix.list[1].stretchBeats>0&&!mix.list[1].pending)
 eq('without Shift the original sample edge still stretches rather than copies',await p.evaluate(()=>[mix.list.length,mix.list[1].offset,mix.list[1].stretchBeats>0,mix.list[1].copies]),[3,0,true,[1,2,3,5,6]])
})
