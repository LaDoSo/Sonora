'use strict'
// Run node tests/test_gestures.cjs [web]. Isolated Chromium with the existing studio fixtures.
const {withStudio}=require('./studio_harness.cjs')
const track='.track [data-param=gain]',group='.populated .groupTitle [data-param=gain]'
async function press(w,selector,ratio=.5){
 const el=w.locator(selector).first(),b=await el.boundingBox()
 const move=(x,y=.5)=>w.mouse.move(b.x+b.width*x,b.y+b.height*y)
 await el.evaluate(el=>el.addEventListener('pointerdown',e=>window.pid=e.pointerId,{once:true}))
 await move(ratio);await w.mouse.down();return {el,move}
}
async function finish(w){
 await w.evaluate(()=>new Promise(r=>setTimeout(r,10)))
 await w.evaluate(()=>Promise.all(window.sent||[]))
}
const faderUI=el=>[+el.value,!!el.draggingGain,el.gainAtPress??null]
async function run({page:p,reset,miniPage,eq}){
 const ready=async()=>p.evaluate(()=>{window.start=[stamp,historyStack.length,probe.saves.length]})
 const values=async(which='track')=>p.evaluate(which=>{
  const item=m=>which==='track'?m.list[0]:m.faders.other
  return [item(mix).gain,item(snapshot()).gain,gainOrigins.has(item(mix)),stamp-start[0],historyStack.length-start[1],probe.saves.length-start[2]]
 },which)
 const sync=async w=>w.evaluate(data=>acceptMix(data),await p.evaluate(()=>probe.packet()))
 for(const mini of [false,true]){
  await reset();const tag=mini?'mini':'main',w=mini?await miniPage():p;await ready()
  const {el,move}=await press(w,track);await move(.27);await finish(w)
  eq(tag+' live input stays separate from saved value',await p.evaluate(()=>[mix.list[0].gain<.6,snapshot().list[0].gain]),[true,.75])
  await move(.5);await w.mouse.up();await finish(w)
  eq(tag+' return to origin leaves no pending preview or undo',await values(),[.75,.75,false,0,0,0])
  eq(tag+' releases thumb even without change',await el.evaluate(faderUI),[.75,false,null])
  await p.evaluate(()=>command('adjust',{uid:mix.list[0].uid,k:'gain',value:1.24}));if(mini)await sync(w)
  eq(tag+' next external edit moves thumb',await el.evaluate(faderUI),[1.24,false,null])
  await el.press('ArrowRight');await finish(w)
  eq(tag+' keyboard input still commits once',await values(),[1.25,1.25,false,2,2,2])
  if(mini)await w.close()
 }
 for(const [mini,which,end] of [[false,'track','touchCancel'],[true,'group','touchCancel'],[false,'track','touchEnd']]){
  await reset();const w=mini?await miniPage():p,el=w.locator(which==='track'?track:group).first(),b=await el.boundingBox()
  const c=await w.context().newCDPSession(w),orig=which==='track'?.75:1,tag=which+' '+end;await ready()
  const touch=(type,x)=>c.send('Input.dispatchTouchEvent',{type,touchPoints:x?[{x:b.x+b.width*x,y:b.y+b.height/2}]:[]})
  try{
   await c.send('Emulation.setTouchEmulationEnabled',{enabled:true})
   await touch('touchStart',.5);await touch('touchMove',.27);await touch('touchMove',.10);await finish(w)
   const v=(await values(which))[0];eq(tag+' preview reached main',v<orig,true)
   await touch(end);await finish(w)
   const commit=+(end==='touchEnd'),final=commit?v:orig
   eq(tag+' audio, snapshot and history agree',await values(which),[final,final,false,commit,commit,commit])
   eq(tag+' releases visible fader',await el.evaluate(faderUI),[final,false,null])
  }finally{await c.send('Emulation.setTouchEmulationEnabled',{enabled:false});await c.detach();if(mini)await w.close()}
 }
 for(const mode of ['lost','outside','blur','undo','blurMove','undoMove']){
  await reset()
  const op=mode.replace('Move','')
  if(op==='undo')await p.evaluate(()=>command('adjust',{uid:mix.list[0].uid,k:'gain',value:1.16}))
  await ready();const {el,move}=await press(p,track);await move(.27);const preview=+await el.inputValue()
  await el.evaluate(el=>el.dispatchEvent(new PointerEvent('pointercancel',{bubbles:true,pointerId:pid+1,isPrimary:false})))
  eq(mode+' unrelated pointer cannot cancel drag',await el.evaluate(e=>!!e.draggingGain),true)
  if(mode==='lost'){await p.evaluate(()=>document.body.setPointerCapture(pid));await move(.32);await move(.9)}
  if(mode==='outside')await move(2,8)
  if(op==='blur')await p.evaluate(()=>window.dispatchEvent(new Event('blur')))
  if(op==='undo')await p.keyboard.press('Control+z')
  if(mode!==op){await move(.3);await move(.5)}
  await p.mouse.up();await finish(p)
  const expected={lost:[preview,preview,false,1,1,1],outside:[1.5,1.5,false,1,1,1],blur:[.75,.75,false,0,0,0],undo:[.75,.75,false,1,-1,1]}[op]
  eq(mode+' exact change count and gain',await values(),expected)
  eq(mode+' releases thumb',await el.evaluate(faderUI),[expected[0],false,null])
  if(op==='undo'){
   await p.keyboard.press('Control+y');eq(mode+' release preserved redo',await values(),[1.16,1.16,false,2,0,2])
  }
 }
 await checkSources(p,reset,eq);await checkGenres(p,reset,eq);await checkDrops(p,reset,eq)
}
async function checkSources(p,reset,eq){
 for(const mode of ['blurBefore','noButtons','blurDuring','normal']){
  await reset();await p.evaluate(()=>{
   window.drags=[];probe.notices=[];const send=rpc
   rpc=async(op,v)=>{
    if(op==='$drag'||op==='$dragCancel')drags.push([op,v.gesture])
    if(op==='$drag')return new Promise((r,reject)=>window.rejectDrag=reject)
    return send(op,v)
   }
   action=async el=>drags.push([el.dataset.a])
  })
  const {move}=await press(p,'.track [data-drag=track]')
  if(mode==='blurBefore')await p.evaluate(()=>window.dispatchEvent(new Event('blur')))
  if(mode==='noButtons')await p.evaluate(()=>document.dispatchEvent(new PointerEvent('pointermove',{buttons:0,pointerId:pid})))
  await move(.32)
  if(mode==='blurDuring')await p.evaluate(()=>window.dispatchEvent(new Event('blur')))
  const pair=[['$drag','1'],['$dragCancel','1']],expected=['normal','blurDuring'].includes(mode)?pair:[]
  eq(mode+' active outbound request',await p.evaluate(()=>drags),mode==='normal'?pair.slice(0,1):expected)
  await p.mouse.up()
  if(mode==='blurDuring')await p.evaluate(()=>rejectDrag(Error('obsolete')))
  eq(mode+' clean release with no extra action',await p.evaluate(()=>[drags,!!arm,!!dragPending,probe.notices]),[expected,false,false,[]])
 }
}
async function checkGenres(p,reset,eq){
 for(const mode of ['leave','capture','blur','key','secondClick']){
  await reset();await p.evaluate(()=>{
   view='all';$('#studio').hidden=true;$('#library').hidden=false;prefs.genres=true
   stats.styles=Object.fromEntries(Array.from({length:12},(_,i)=>['style'+i,1]));head()
   window.clicks=[];action=async el=>clicks.push(el.dataset.a)
  })
  const {el,move}=await press(p,'#genresTrack',.52)
  if(mode==='leave'){await move(.52,2);await p.mouse.up();await p.mouse.down();await move(.21)}
  else {await move(.32);await move(.3)}
  if(mode==='capture'){await p.evaluate(()=>document.body.setPointerCapture(pid));await move(.25)}
  if(mode==='blur'){
   await p.evaluate(()=>window.dispatchEvent(new Event('blur')))
   eq('window blur releases genre strip immediately',await p.evaluate(()=>!!genreDrag),false)
  }
  await p.mouse.up()
  eq(mode+' genre drag ends without activation',await el.evaluate(el=>[!!genreDrag,el.classList.contains('grabbing'),el.scrollLeft>0,clicks]),[false,false,mode!=='leave',[]])
  if(mode==='key'||mode==='secondClick'){
   const card=p.locator('#genresTrack .genre').nth(3)
   if(mode==='key')await card.press('Enter');else await card.click()
   eq(mode+' new input immediately activates genre',await p.evaluate(()=>clicks),['style'])
  }
 }
}
async function checkDrops(p,reset,eq){
 await reset();await p.evaluate(()=>{
  ghosts=[probe.sample(31)];cardsPending=false
  $('#suggestions').innerHTML='<div draggable="true" data-r="0" data-id="31" class="rec">test</div>'
  window.added=[];addCard=async(c,g)=>added.push([c.id,g])
 })
 await p.locator('.rec').dragTo(p.locator('.populated.group').first())
 eq('native card drag adds exactly once',await p.evaluate(()=>added),[[31,'other']])
 for(const mode of ['file','fileWithoutOver','differentId','unrelated']){
  const state=await p.evaluate(mode=>{
   added=[];const card=$('.rec'),group=$('.populated.group')
   const fire=(type,el,dataTransfer)=>el.dispatchEvent(new DragEvent(type,{bubbles:true,cancelable:true,dataTransfer}))
   fire('dragstart',card,new DataTransfer());card.replaceWith(card.cloneNode(true)) // no dragend
   const other=new DataTransfer()
   if(mode.startsWith('file'))other.items.add(new File(['x'],'mock.wav'))
   if(mode==='differentId')other.setData('application/x-sonora','18')
   if(mode==='unrelated')other.setData('text/plain','text')
   if(mode!=='fileWithoutOver')fire('dragover',group,other)
   const hover=group.classList.contains('dropHere');fire('drop',group,other)
   return [hover,added,!!localDrag,$$('.dropHere').length,hoverTarget]
  },mode)
  eq(mode+' ignores interrupted card and clears overlay',state,[['file','differentId'].includes(mode),[],false,0,'other'])
 }
}
withStudio(run).catch(e=>{console.error(e);process.exitCode=1})
