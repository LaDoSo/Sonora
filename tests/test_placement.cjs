'use strict'
const {withStudio}=require('./studio_harness.cjs')
withStudio(async({page:p,reset,eq,miniPage})=>{
 async function open(){
  await reset(0)
  await p.evaluate(async()=>{
   const orig=rpc
   rpc=async(op,args)=>{
    if(op==='file')return probe.sample(9,{kind:'shot',duration:.08,category:'clap'})
    const f=await orig(op,args)
    if(op==='audio'&&args.kind==='shot'){
     const b=music().createBuffer(2,3528,44100);buffers.set(f.path,b)
     Object.assign(f,{frames:b.length,duration:b.duration,beats:0})
    }
    return f
   }
   await addClips([probe.sample(1,{category:'drums',name:'Drum Loop',beats:4})])
   ghosts=[probe.sample(2,{category:'kick',kind:'shot',name:'Kick',match:'exact',styles:[],tags:[],duration:.08})]
   $('#suggestions').innerHTML=recCard(ghosts[0],0);cardsReady();drawAudition()
  })
 }
 const lane=(w,i)=>w.locator('#rack .tape').nth(i)
 const card=p.locator('.recHead b')
 async function drop(at,el=lane(p,0)){
  const r=await el.boundingBox()
  await card.dragTo(el,{targetPosition:{x:r.width*at/16,y:r.height/2}})
  await p.evaluate(()=>enqueue)
 }
 async function drag(w,delta,finish=true){
  const el=lane(w,1),r=await el.boundingBox(),b=await el.locator('.block').first().boundingBox()
  // Only the visible part of a hit (plus its handle) is inside the lane.
  const x=Math.min(b.x+b.width/2,r.x+r.width-3),y=b.y+b.height/2
  await w.mouse.move(x,y);await w.mouse.down()
  await w.mouse.move(x+delta*r.width/16,y,{steps:6})
  if(finish)await w.mouse.up()
 }
 await open();await drop(2)
 eq('Web Audio schedules one full attack exactly 1 second after the downbeat',await p.evaluate(async()=>{
  const log=[],proto=AudioBufferSourceNode.prototype,start=proto.start
  proto.start=function(when,at,...args){
   if(this.buffer===buffers.get(mix.list[1].render.path))log.push([Math.round((when-beginTime)*context.sampleRate),at])
   return start.call(this,when,at,...args)
  }
  try{await playMix();return [log,context.sampleRate]}finally{proto.start=start;stopMix(true)}
 }),[[[44100,0]],44100])
 eq('drop over a drum loop creates a separate one-shot on beat 3',await p.evaluate(()=>[
  mix.list.map(t=>[t.id,t.group,t.offset,interval(t),[...trackEvents(t)].map(e=>e[0])]),
  $$('.track')[1]?.querySelector('small').textContent,!!$('.placeGuide'),!!$('.dropHere')
 ]),[[[1,'drums',0,4,[0,4,8,12]],[2,'drums',2,0,[2]]],'第 1 小节 · 第 3 拍',false,false])
 const timing=()=>p.evaluate(()=>[mix.list[1].offset,historyStack.length,playing,previewUid,pausedBeat])
 await p.evaluate(()=>exportMix('tracks'))
 eq('arranged WAV request and saved project retain the same position',await p.evaluate(()=>{
  const args=probe.events.find(e=>e.op==='export').args,t=args.tracks[1]
  return [args.tracksMode,t.offset,t.repeat,t.steps,probe.saves.at(-1).list[1].offset]
 }),[true,2,0,null,2])
 await drag(p,4,false)
 eq('moving shows the destination without writing to history',await p.evaluate(()=>[
  $('.placeGuide')?.textContent,mix.list[1].offset,historyStack.length,rendered.length
 ]),['第 2 小节 · 第 3 拍 · 1/16',2,2,1])
 await p.mouse.up()
 eq('release commits exactly once, without preview or seek',await timing(),[6,3,false,'',0])
 eq('position change discards stale exports and survives reopening',await p.evaluate(()=>[
  rendered.length,restoreProject(probe.saves.at(-1)).list[1].offset,probe.requests.length
 ]),[0,6,2])
 await p.keyboard.press('Control+z');eq('undo move',await timing(),[2,2,false,'',0])
 await p.keyboard.press('Control+y');eq('redo move',await timing(),[6,3,false,'',0])
 await drag(p,3,false);await p.keyboard.press('Escape');await p.mouse.up()
 eq('Escape discards a drag and its release click',await timing(),[6,3,false,'',0])
 const r=await lane(p,1).boundingBox()
 await p.keyboard.down('Alt');await p.mouse.click(r.x+r.width*2.5/16,r.y+10);await p.keyboard.up('Alt')
 eq('Alt click can recover a very short hit',await timing(),[2.5,4,false,'',0])
 await p.keyboard.down('Alt');await drag(p,.37);await p.keyboard.up('Alt')
 eq('Alt bypasses the grid',await p.evaluate(()=>Math.abs(mix.list[1].offset-2.87)<.06),true)
 await drag(p,20)
 eq('right edge stays inside the arrangement',await timing(),[15.75,6,false,'',0])
 await p.keyboard.down('Alt');await drag(p,2);await p.keyboard.up('Alt')
 eq('free placement can reach the last hundredth of a beat',await timing(),[15.99,7,false,'',0])
 await drag(p,-18)
 eq('right-edge handle can drag back to the start',await timing(),[0,8,false,'',0])
 await drop(7.25,p.locator('#rackBar .ruler'))
 eq('same card on the ruler makes a second independent hit',await p.evaluate(()=>[
  mix.list.map(t=>t.offset),new Set(mix.list.map(t=>t.uid)).size
 ]),[[0,0,7.25],3])
 const w=await miniPage()
 await drag(w,2);await w.evaluate(()=>Promise.all(sent))
 eq('mini window commits the move to the main project',await p.evaluate(()=>mix.list.map(t=>t.offset)),[0,2,7.25])
 await w.close()
 await open();await p.locator('.previewBeat').click();await p.waitForFunction(()=>auditionState()?.playing)
 await drop(2)
 eq('manual placement overrides a repeating monitor and reuses its render',await p.evaluate(()=>{
  const t=mix.list[1]
  return [t.offset,t.repeat,!!t.followShot,playing,probe.requests.length,auditionState()]
 }),[2,0,false,true,2,null])
 await p.evaluate(()=>{probe.startTime=beginTime})
 await drag(p,4)
 eq('move preserves the running transport and does not rerender',await p.evaluate(()=>[
  mix.list[1].offset,playing,beginTime===probe.startTime,probe.requests.length
 ]),[6,true,true,2])
 await open()
 await p.evaluate(()=>probe.gate(2))
 await p.locator('.previewBeat').click()
 await p.waitForFunction(()=>probe.gates[2].started===1)
 const drum=await lane(p,0).boundingBox()
 await card.dragTo(lane(p,0),{targetPosition:{x:drum.width/8,y:12}})
 await p.waitForFunction(()=>mix.list.length===2)
 await p.evaluate(()=>{probe.gates[2].release();return enqueue})
 eq('late follow render never overwrites the requested placement',await p.evaluate(()=>[
  mix.list[1].offset,mix.list[1].repeat,probe.requests.length,probe.saves.at(-1).list[1].offset
 ]),[2,0,2,2])
 await p.evaluate(()=>stopMix(true))
 await p.locator('.trackName').nth(1).click()
 await p.locator('#offset').fill('2.125')
 eq('settings show the bar and fractional beat',await p.locator('#beatRead').textContent(),'第 1 小节 · 第 3 拍 + 0.125')
 await p.locator('[data-a="saveTrack"]').click()
 eq('manual input preserves finer offsets than the pixel grid',await p.evaluate(()=>mix.list[1].offset),2.125)
 await open()
 await p.evaluate(async()=>{
  const lane=$('.tape'),r=lane.getBoundingClientRect()
  function native(at){
   const dt=new DataTransfer();dt.items.add(new File(['x'],'clap.wav'))
   let startedAt
   window.addEventListener('drop',()=>{startedAt=performance.timeOrigin+performance.now()},{capture:true,once:true})
   lane.dispatchEvent(new DragEvent('drop',{dataTransfer:dt,clientX:r.left+r.width*at/16,bubbles:true,cancelable:true}))
   return {event:'drop',startedAt,paths:['X:/clap.wav'],group:'drums'}
  }
  const a=native(2);await new Promise(r=>setTimeout(r,10));const b=native(5)
  await onEvent(b);await onEvent(a)
 })
 eq('delayed native file replies use their own drop positions',await p.evaluate(()=>mix.list.map(t=>t.offset)),[0,5,2])
 await open()
 await p.evaluate(async()=>{
  const orig=rpc;probe.gate(42)
  rpc=async(op,args)=>{if(op==='file')await probe.gates[42].wait;return orig(op,args)}
  const job=addClips(['X:/kick.wav'],'drums',false,{place:{bars:4,offset:12}})
  await command('bars',{value:1});probe.gates[42].release();await job
 })
 eq('an obsolete drop cannot create an inaudible track after a resize',await p.evaluate(()=>[
  mix.list.length,historyStack.length,probe.notices.at(-1)?.includes('落点已失效')
 ]),[1,2,true])
}).catch(e=>{console.error(e);process.exitCode=1})
