'use strict'
// node tests/test_rapid_preview.cjs [web-folder]. No Sonora process, real files or audio device required.
const assert=require('node:assert/strict'),path=require('node:path'),{pathToFileURL}=require('node:url')
const {chromium}=require('playwright-core')
const web=path.resolve(process.argv[2]||path.join(__dirname,'../web'))
const executablePath=process.env.CHROMIUM_PATH||path.join(process.env['ProgramFiles(x86)']||'','Microsoft/Edge/Application/msedge.exe')

function mockBridge(){
 const listeners=new Set(),pending=new Map(),total=300
 const clip=id=>({id,category:'keys',name:'Loop '+id,path:'X:/Mock/'+id+'.wav',root:1,pack:'Test',state:1,styles:[],tags:[],wave:[2,8,5,2],duration:8,kind:'loop',bpm:110})
 const rapid=window.rapid={
  requests:[],sources:[],calls(op){return this.requests.filter(q=>q.op===op)},
  // Deliver a specific late reply, or drain held successes newest first even if cancelled.
  release(id,error){
   for(const key of id?[id]:[...pending.keys()].reverse()){
    const reply=pending.get(key);pending.delete(key);reply(error)
   }
  },
  click(i){document.querySelector('.row[data-i="'+i+'"] .naming').click()},
  pointer(i,pointerId,type,dx=0,isPrimary=true){
   const el=document.querySelector('.row[data-i="'+i+'"] .naming'),r=el.getBoundingClientRect()
   el.dispatchEvent(new PointerEvent(type,{bubbles:true,pointerId,isPrimary,button:0,buttons:['pointerup','pointercancel'].includes(type)?0:1,clientX:r.left+20+dx,clientY:r.top+10}))
  },
  card(id,action='recAudition'){document.querySelector('.rec[data-id="'+id+'"] [data-a="'+action+'"]').click()}
 }
 function response(q){
  switch(q.op){
   case 'read':return q.k==='prefs'?{auto:true,art:'icon',sync:false,tempo:120}:null
   case 'stats':return {total,roots:[{id:1,count:total,path:'X:/Mock',online:true}],categories:{keys:total},packs:{Test:total},styles:{},tags:{}}
   case 'query':{
    const offset=q.offset||0
    return {items:Array.from({length:Math.min(q.limit,total-offset)},(_,i)=>clip(offset+i+1)),total,offset}
   }
   case 'inspect':return clip(q.clip)
   case 'recommend':{
    const items=[41,42,43].filter(id=>!q.exclude.includes(id)).map(id=>({...clip(id),match:'exact',pitch:id===41?2:0,effectiveBpm:110}))
    return {items,hasMore:false,matched:items.length}
   }
   case 'claimListen':return {claimed:true}
   case '$drag':return false
   case 'headroom':return {output_gain:1,peak:.25}
   case 'audio':{
    const path=q.path+'.render.wav'
    if(view==='studio')buffers.set(path,music().createBuffer(1,44100*8,44100))
    return {path,duration:8,beats:16}
   }
   default:return null
  }
 }
 window.chrome=window.chrome||{}
 window.chrome.webview={addEventListener:(_,fn)=>listeners.add(fn),removeEventListener:(_,fn)=>listeners.delete(fn),postMessage(q){
  rapid.requests.push(q)
  const reply=error=>{
   const data=error?{id:q.id,ok:false,error}:{id:q.id,ok:true,result:response(q)}
   listeners.forEach(fn=>fn({data}))
  }
  if(['audio','inspect','$drag'].includes(q.op)||(q.op==='query'&&q.offset))pending.set(q.id,reply)
  else setTimeout(reply,0)
 }}
 window.Audio=class {
  paused=true;ended=false;currentTime=0;duration=NaN
  async play(){
   if(this.src===rapid.unsupported)throw new DOMException('Unsupported original','NotSupportedError')
   rapid.sources.push(this.src);this.duration=8;this.onloadedmetadata?.()
   this.paused=false;this.onplay?.()
  }
  pause(){this.paused=true;this.onpause?.()}
  removeAttribute(key){delete this[key]}
  load(){}
 }
}

// Keep the original geometry for the whole press, even when the selection changes.
async function mouseStrip(p,selector){
 const el=p.locator(selector),box=await el.boundingBox()
 assert.ok(box&&box.width>0&&box.height>0,'expected a visible '+selector)
 const x=f=>box.x+box.width*f,y=box.y+box.height/2
 return {
  async down(f){await p.mouse.move(x(f),y);await p.mouse.down()},
  move:f=>p.mouse.move(x(f),y,{steps:3}),up:()=>p.mouse.up(),click:f=>p.mouse.click(x(f),y),
  async progress(){
   // Let both the seek handler and the normal playback animation update the cursor.
   return el.evaluate(async el=>{
    await new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done())))
    return parseFloat(getComputedStyle(el).getPropertyValue('--time'))/100
   })
  }
 }
}
function near(value,expected,label){assert.ok(Math.abs(value-expected)<.025,label+' expected '+expected+', got '+value)}

async function run(){
 const browser=await chromium.launch({headless:true,executablePath,args:['--mute-audio','--disable-background-networking','--disable-sync','--disable-extensions','--no-first-run']})
 let failures=0
 async function test(name,fn){
  const p=await browser.newPage({viewport:{width:1440,height:900}}),errors=[]
  p.on('pageerror',e=>errors.push(e.message));p.setDefaultTimeout(5000)
  const ev=(f,arg)=>p.evaluate(f,arg),wait=(f,arg)=>p.waitForFunction(f,arg)
  const audioPending=id=>wait(id=>rapid.calls('audio').some(q=>q.path==='X:/Mock/'+id+'.wav'),id)
  async function openTrack(){
   await p.locator('[data-a=nav][data-v=studio]').first().click()
   await p.locator('.rec[data-id="43"] [data-a=recAdd]').click();await audioPending(43)
   await ev(async()=>{rapid.release();await enqueue})
  }
  async function claimTrack(switchImmediately=false){
   await p.locator('[data-a=nav][data-v=studio]').first().click()
   await wait(()=>!!$('.rec[data-id="41"] [data-a=recAudition]'))
   await ev(()=>rapid.card(41));await audioPending(41)
   assert.ok(await ev(()=>auditionState()?.pending&&mix.list.length===0))
   await ev(switchImmediately=>{
    rapid.card(41,'recAdd')
    // Stress the handoff before queued track preparation has run.
    if(switchImmediately){rapid.card(42);rapid.card(43);rapid.card(43)}
   },switchImmediately)
   await wait(()=>mix.list[0]?.pending)
   const gen=await ev(()=>rapid.calls('audio')[0].listenGen)
   assert.ok(Number.isInteger(gen)&&gen>0)
   assert.deepEqual(await ev(()=>rapid.calls('claimListen').map(q=>q.listenGen)),[gen])
   assert.equal(await ev(()=>auditionState()),null)
   return gen
  }
  async function checkTrack(){
   await wait(()=>mix.list.length&&!mix.list[0].pending&&todo.size===0)
   assert.deepEqual(await ev(()=>mix.list.map(t=>[t.id,t.pitch,t.render?.path,t.error])),[[41,2,'X:/Mock/41.wav.render.wav','']])
   assert.equal(await ev(()=>rapid.calls('audio').filter(q=>q.path==='X:/Mock/41.wav').length),1)
  }
  async function checkPlayback(file,id){
   await wait(()=>!loadingAudio&&todo.size===0)
   const state=await ev(file=>({current:current.id,sources:rapid.sources,expected:media(file),played:rapid.calls('played').map(q=>q.clip)}),file)
   assert.equal(state.current,id);assert.deepEqual(state.sources,[state.expected]);assert.deepEqual(state.played,[id])
  }
  try{
   await p.route(/^https?:/,r=>r.abort());await p.addInitScript(mockBridge)
   await p.goto(pathToFileURL(path.join(web,'index.html')).href)
   await wait(()=>ready&&$$('.row').length>6)
   await fn({p,ev,wait,audioPending,checkPlayback,claimTrack,checkTrack,openTrack})
   assert.deepEqual(errors,[]);assert.equal(await ev(()=>$('#toast.err:not([hidden])')?.innerText||''),'')
   console.log('PASS',name)
  }catch(e){
   failures++;console.error('FAIL',name,e.message,errors,await ev(()=>$('#toast')?.innerText).catch(()=>''))
  }finally{await p.close()}
 }
 try{
  await test('native window drag regions stay confined to the title bar',async({ev})=>{
   for(const [region,selectors] of [
    ['drag',['.top','.brand']],
    ['no-drag',['.search','#search','.top button','.top .controls button']],
    ['none',['.row','.row .wave','.row button','#deck button','#vol']]
   ])for(const selector of selectors){
    const actual=await ev(selector=>[...new Set($$(selector).map(el=>{
     const style=getComputedStyle(el)
     return style.getPropertyValue('app-region')||style.getPropertyValue('-webkit-app-region')
    }))],selector)
    assert.deepEqual(actual,[region],selector+' app-region')
   }
  })
  await test('repeated selections keep mounted rows, waveforms and volume control',async({ev})=>{
   const state=await ev(()=>{
    const nodes=$$('.row, .row .wave'),volume=$('#vol')
    for(const i of [1,3,2,4,1,5])rapid.click(i)
    return {removed:nodes.filter(el=>!el.isConnected).length,volumeKept:volume?.isConnected&&volume===$('#vol'),selected:$$('.row.cur').map(el=>+el.dataset.id),name:$('.nowInfo b').textContent}
   })
   assert.deepEqual(state,{removed:0,volumeKept:true,selected:[6],name:'Loop 6'})
  })
  await test('volume stays draggable across a selection change with the mouse held',async({p,ev,wait})=>{
   await ev(()=>rapid.click(1));await wait(()=>isPlaying()&&!loadingAudio)
   const vol=await mouseStrip(p,'#vol')
   await vol.down(.15);await vol.move(.4)
   assert.ok(await ev(()=>prefs.vol>.25&&prefs.vol<.55&&player.volume===prefs.vol))
   await ev(()=>rapid.click(2));await wait(()=>current.id===3&&isPlaying()&&!loadingAudio)
   await vol.move(.9);await vol.up()
   const [range,pref,volume]=await ev(()=>[+$('#vol').value,prefs.vol,player.volume])
   assert.ok(range>.8,'expected at least 80% volume, got '+range)
   assert.deepEqual([pref,volume],[range,range])
   assert.deepEqual(await ev(()=>rapid.calls('played').map(q=>q.clip)),[2,3])
  })
  for(const [surface,selector] of [['deck','.masterWave'],['library row','.row[data-i="1"] .wave']]){
   await test(surface+' waveform follows the held mouse, clamps outside and accepts a new click',async({p,ev,checkPlayback})=>{
    await ev(()=>rapid.click(1));await checkPlayback('X:/Mock/2.wav',2)
    const wave=await mouseStrip(p,selector)
    await wave.click(.34);near(await wave.progress(),.34,'normal click')
    await wave.down(.16);await wave.move(.69)
    const forward=await wave.progress()
    await wave.move(.42)
    const backward=await wave.progress()
    await wave.move(-.09);await wave.up()
    const edge=await wave.progress(),time=await ev(()=>player.currentTime/player.duration)
    await wave.click(.56);near(await wave.progress(),.56,'click after drag')
    near(await ev(()=>player.currentTime/player.duration),.56,'playback after click')
    near(forward,.69,'forward while held');near(backward,.42,'backward while held')
    near(edge,0,'cursor after release outside');near(time,0,'playback after release outside')
    assert.deepEqual(await ev(()=>[!!isPlaying(),rapid.calls('$drag').length]),[true,0])
    await checkPlayback('X:/Mock/2.wav',2)
   })
   await test(surface+' waveform shows progress during a pending sync and reuses its render',async({p,ev,audioPending,checkPlayback})=>{
    await ev(()=>{prefs.sync=true;rapid.click(1)});await audioPending(2)
    const wave=await mouseStrip(p,selector)
    await wave.down(.17);await wave.move(.43)
    const mid=await wave.progress()
    await wave.move(.77);await wave.up()
    const released=await wave.progress()
    assert.deepEqual(await ev(()=>[loadingAudio,rapid.calls('audio').length,rapid.calls('cancelListen').length,rapid.sources.length]),[true,1,0,0])
    await ev(()=>rapid.release());await checkPlayback('X:/Mock/2.wav.render.wav',2)
    near(await ev(()=>player.currentTime/player.duration),.77,'render playback')
    near(mid,.43,'pending while held');near(released,.77,'pending after release')
    assert.equal(await ev(()=>rapid.calls('audio').length),1)
   })
   await test(surface+' waveform releases its previous gesture on a new selection',async({p,ev,wait,checkPlayback})=>{
    await ev(()=>rapid.click(1));await checkPlayback('X:/Mock/2.wav',2)
    const wave=await mouseStrip(p,selector)
    await wave.down(.18);await wave.move(.48)
    await ev(()=>rapid.click(2))
    assert.equal(await ev(()=>current.id),3,'new selection must take effect while held')
    const assertUnchanged=async()=>assert.deepEqual(await ev(()=>[current.id,!!isPlaying(),player?.currentTime,rapid.calls('played').map(q=>q.clip)]),[3,true,0,[2,3]])
    await wave.move(.82);await assertUnchanged()
    await wave.up();await wait(()=>!loadingAudio&&todo.size===0);await assertUnchanged()
    assert.deepEqual(await ev(()=>rapid.sources),await ev(()=>[2,3].map(id=>media('X:/Mock/'+id+'.wav'))))
   })
  }
  for(const end of ['Escape','blur','pointercancel','lostpointercapture']){
   await test(end+' cancels a waveform drag without committing or blocking the next click',async({p,ev,checkPlayback})=>{
    await ev(()=>rapid.click(1));await checkPlayback('X:/Mock/2.wav',2)
    const wave=await mouseStrip(p,'.masterWave')
    await wave.click(.27)
    await ev(()=>$('.masterWave').addEventListener('pointerdown',e=>rapid.pointerId=e.pointerId,{once:true}))
    await wave.down(.14);await wave.move(.74)
    near(await wave.progress(),.74,'cursor while held')
    near(await ev(()=>player.currentTime/player.duration),.27,'audio while held')
    if(end==='Escape')await p.keyboard.press('Escape')
    if(end==='blur')await ev(()=>window.dispatchEvent(new Event('blur')))
    if(end==='pointercancel')await ev(()=>$('.masterWave').dispatchEvent(new PointerEvent('pointercancel',{bubbles:true,pointerId:rapid.pointerId,isPrimary:true})))
    if(end==='lostpointercapture'){
     assert.ok(await ev(()=>$('.masterWave').hasPointerCapture(rapid.pointerId)))
     await ev(()=>$('.masterWave').releasePointerCapture(rapid.pointerId))
    }
    // Edge delivers lostpointercapture at the next pointer event.
    await wave.move(.88);near(await wave.progress(),.27,'cursor after cancellation')
    await wave.up();near(await ev(()=>player.currentTime/player.duration),.27,'audio after release')
    await wave.click(.54);near(await ev(()=>player.currentTime/player.duration),.54,'next click')
    await checkPlayback('X:/Mock/2.wav',2)
   })
  }
  await test('an unreleased waveform click cannot seek a later selection',async({p,ev,wait,checkPlayback})=>{
   await ev(()=>rapid.click(1));await checkPlayback('X:/Mock/2.wav',2)
   const wave=await mouseStrip(p,'.masterWave')
   await wave.down(.72);await ev(()=>rapid.click(2));await wave.up()
   await wait(()=>!loadingAudio&&todo.size===0)
   assert.deepEqual(await ev(()=>[current.id,player.currentTime,rapid.calls('played').map(q=>q.clip)]),[3,0,[2,3]])
  })
  await test('stopping during a drag leaves playback stopped on release',async({p,ev,checkPlayback})=>{
   await ev(()=>rapid.click(1));await checkPlayback('X:/Mock/2.wav',2)
   const wave=await mouseStrip(p,'.masterWave')
   await wave.down(.19);await wave.move(.62);near(await wave.progress(),.62,'active drag')
   await ev(()=>stopPlayer());await wave.up()
   near(await wave.progress(),0,'stopped cursor')
   assert.equal(await ev(()=>player===null),true)
   await checkPlayback('X:/Mock/2.wav',2)
  })
  await test('dragging another row switches playback only on release',async({p,ev,wait,checkPlayback})=>{
   await ev(()=>rapid.click(1));await checkPlayback('X:/Mock/2.wav',2)
   const wave=await mouseStrip(p,'.row[data-i="2"] .wave'),deck=await mouseStrip(p,'.masterWave')
   await deck.click(.31);await wave.down(.15);await wave.move(.68)
   near(await wave.progress(),.68,'other row');near(await deck.progress(),.31,'current deck')
   await checkPlayback('X:/Mock/2.wav',2)
   await wave.up();await wait(()=>!loadingAudio&&todo.size===0)
   near(await ev(()=>player.currentTime/player.duration),.68,'new playback')
   near(await deck.progress(),.68,'new deck')
   assert.deepEqual(await ev(()=>[current.id,rapid.sources.length,rapid.calls('played').map(q=>q.clip)]),[3,2,[2,3]])
  })
  await test('detail waveform shares the current cursor and clamps a drag past its end',async({p,ev,wait,checkPlayback})=>{
   await ev(()=>rapid.click(1));await checkPlayback('X:/Mock/2.wav',2)
   await p.locator('.row[data-i="1"] .naming').click({button:'right'})
   await wait(()=>rapid.calls('inspect').length===1);await ev(()=>rapid.release())
   await wait(()=>!!$('#detailWave .wave'))
   const wave=await mouseStrip(p,'#detailWave .wave'),deck=await mouseStrip(p,'.masterWave')
   await wave.down(.21);await wave.move(.56)
   near(await wave.progress(),.56,'detail cursor');near(await deck.progress(),.56,'deck cursor')
   assert.equal(await ev(()=>player.currentTime),0)
   await wave.move(1.12);await wave.up()
   near(await wave.progress(),1,'detail right edge');near(await ev(()=>player.currentTime/player.duration),1,'audio right edge')
   await checkPlayback('X:/Mock/2.wav',2)
  })
  for(const cancel of [false,true]){
   await test('a sync render arriving during a drag respects '+(cancel?'cancellation':'release'),async({p,ev,audioPending,checkPlayback})=>{
    await ev(()=>{prefs.sync=true;rapid.click(1)});await audioPending(2)
    const wave=await mouseStrip(p,'.masterWave')
    await wave.click(.23);await wave.down(.14);await wave.move(.64)
    near(await wave.progress(),.64,'pending drag')
    await ev(()=>rapid.release());await checkPlayback('X:/Mock/2.wav.render.wav',2)
    near(await wave.progress(),.64,'cursor after render')
    near(await ev(()=>player.currentTime/player.duration),.23,'audio before release')
    await wave.move(.81)
    if(cancel)await p.keyboard.press('Escape')
    await wave.up()
    const expected=cancel ? .23 : .81
    near(await wave.progress(),expected,'final cursor');near(await ev(()=>player.currentTime/player.duration),expected,'final audio')
    assert.deepEqual(await ev(()=>[rapid.calls('audio').length,rapid.calls('cancelListen').length]),[1,0])
    await checkPlayback('X:/Mock/2.wav.render.wav',2)
   })
  }
  await test('only the last synchronized preview plays after out-of-order replies',async({ev,audioPending,checkPlayback})=>{
   await ev(()=>{prefs.sync=true;rapid.click(1)});await audioPending(2)
   await ev(()=>{for(const i of [2,3,4,5])rapid.click(i)});await audioPending(6)
   await ev(()=>rapid.release());await checkPlayback('X:/Mock/6.wav.render.wav',6)
   const calls=await ev(()=>rapid.calls('audio'))
   assert.ok(calls.every((q,i)=>Number.isInteger(q.listenGen)&&q.listenGen>(i?calls[i-1].listenGen:0)),'audio requests need increasing positive integer listenGen values')
   assert.ok(calls.every(q=>!q.preview&&q.source===110&&q.bpm===120),'sync must use tempo alignment, not the 30s conversion path')
  })
  await test('stopping a pending preview cancels processing and ignores its late result',async({ev,wait,audioPending})=>{
   await ev(()=>{prefs.sync=true;rapid.click(1)});await audioPending(2)
   const before=await ev(()=>rapid.calls('cancelListen').length)
   await ev(()=>{stopPlayer();rapid.release()});await wait(()=>todo.size===0)
   assert.deepEqual(await ev(()=>rapid.sources),[]);assert.deepEqual(await ev(()=>rapid.calls('played')),[])
   const cancel=await ev(i=>rapid.calls('cancelListen')[i],before)
   assert.ok(Number.isInteger(cancel?.listenGen)&&cancel.listenGen>0,'expected cancelListen with a positive listenGen after stopping')
   assert.equal(cancel.listenGen,await ev(()=>rapid.calls('audio')[0].listenGen))
  })
  await test('inspection and subsequent sync render share one listen generation',async({ev,wait,audioPending,checkPlayback})=>{
   await ev(()=>{prefs.sync=true;Object.assign(rows.get(1),{state:0,bpm:null});rapid.click(1)})
   await wait(()=>rapid.calls('inspect').length>0)
   assert.deepEqual(await ev(()=>rapid.calls('audio')),[])
   await ev(()=>rapid.release());await audioPending(2)
   const [inspect,audio]=await ev(()=>[rapid.calls('inspect')[0],rapid.calls('audio')[0]])
   assert.ok(Number.isInteger(inspect.listenGen)&&inspect.listenGen>0)
   assert.equal(audio.listenGen,inspect.listenGen);assert.equal(audio.source,110)
   await ev(()=>rapid.release());await checkPlayback('X:/Mock/2.wav.render.wav',2)
  })
  await test('leaving an inspecting clip cancels it before it can start rendering',async({ev,wait,checkPlayback})=>{
   await ev(()=>{prefs.sync=true;rows.get(1).state=0;rapid.click(1)})
   await wait(()=>rapid.calls('inspect').length>0)
   await ev(()=>{prefs.sync=false;rapid.click(2);rapid.release()})
   await checkPlayback('X:/Mock/3.wav',3)
   assert.deepEqual(await ev(()=>rapid.calls('audio')),[])
   const inspect=await ev(()=>rapid.calls('inspect')[0])
   assert.ok(Number.isInteger(inspect.listenGen)&&inspect.listenGen>0)
   assert.equal(await ev(()=>rapid.calls('cancelListen').at(-1)?.listenGen),inspect.listenGen)
  })
  await test('turning off sync starts the original immediately and discards the late render',async({ev,audioPending,checkPlayback})=>{
   await ev(()=>{prefs.sync=true;rapid.click(1)});await audioPending(2)
   await ev(()=>$('#deck [data-a=sync]').click())
   assert.ok(await ev(()=>rapid.sources[0]===media('X:/Mock/2.wav')),'the original must start before the old reply')
   const [audio,cancel]=await ev(()=>[rapid.calls('audio')[0],rapid.calls('cancelListen').at(-1)])
   assert.ok(Number.isInteger(audio.listenGen)&&audio.listenGen>0);assert.equal(cancel?.listenGen,audio.listenGen)
   await ev(()=>rapid.release());await checkPlayback('X:/Mock/2.wav',2)
  })
  for(const mode of ['unsupported original','long pitch shift'])await test(mode+' requests the limited preview conversion',async({ev,audioPending,checkPlayback})=>{
   await ev(mode=>{
    if(mode==='unsupported original')rapid.unsupported=media(rows.get(1).path)
    else Object.assign(rows.get(1),{pitch:2,duration:180})
    rapid.click(1)
   },mode)
   await audioPending(2)
   const calls=await ev(()=>rapid.calls('audio'))
   assert.equal(calls.length,1);assert.equal(calls[0].preview,true)
   assert.ok(Number.isInteger(calls[0].listenGen)&&calls[0].listenGen>0)
   if(mode==='long pitch shift')assert.equal(calls[0].pitch,2)
   await ev(()=>rapid.release());await checkPlayback('X:/Mock/2.wav.render.wav',2)
  })
  await test('a manual selection wins over a delayed next-page step',async({ev,wait,checkPlayback})=>{
   await ev(()=>{selectClip(rows.get(PAGE-1),PAGE-1);window.oldStep=step(1)})
   await wait(()=>rapid.calls('query').some(q=>q.offset===PAGE))
   await ev(()=>rapid.click(2));assert.equal(await ev(()=>current.id),3)
   await ev(async()=>{rapid.release();await window.oldStep});await checkPlayback('X:/Mock/3.wav',3)
  })
  for(const interrupt of [false,true]){
   const name=interrupt?'deck playback wins over a delayed studio page step':'studio steps across pages in both directions with auto-play'
   await test(name,async({p,ev,wait})=>{
    await p.locator('[data-a=nav][data-v=studio]').first().click()
    await p.locator('[data-a=browseMode]').click()
    await wait(()=>browsing&&ghosts.length===browseLimit&&!browseLoading)
    const last=await ev(()=>ghosts.at(-1).id)
    await ev(id=>rapid.card(id,'recListen'),last)
    await wait(()=>isPlaying()&&!loadingAudio)
    await ev(()=>$('#deck [data-a=next]').click())
    await wait(()=>browseLoading&&rapid.calls('query').some(q=>q.offset===browseLimit))
    // Leaving the playing card stops its player. A newer deck action still takes precedence.
    assert.equal(await ev(()=>!!isPlaying()),false)
    if(interrupt){
     await ev(()=>$('#deck [data-a=toggle]').click())
     await wait(()=>isPlaying()&&!loadingAudio)
     assert.equal(await ev(()=>current.id),last)
    }
    await ev(()=>rapid.release())
    await wait(()=>!browseLoading&&!loadingAudio&&todo.size===0)
    assert.deepEqual(await ev(()=>[browserState.offset,ghosts[0]?.id,current.id,!!isPlaying()]),[last,last+1,interrupt?last:last+1,true])
    if(!interrupt){
     await ev(()=>$('#deck [data-a=prev]').click())
     await wait(()=>!browseLoading&&!loadingAudio&&todo.size===0)
     assert.deepEqual(await ev(()=>[browserState.offset,current.id,!!isPlaying()]),[0,last,true])
    }
    const expected=interrupt?[last,last]:[last,last+1,last]
    assert.deepEqual(await ev(()=>rapid.calls('played').map(q=>q.clip)),expected)
    assert.deepEqual(await ev(()=>rapid.sources),await ev(ids=>ids.map(id=>media('X:/Mock/'+id+'.wav')),expected))
   })
  }
  for(const page of ['studio','library'])for(const act of ['play','preview']){
   await test('a late '+page+' page cannot interrupt newer '+(act==='play'?'mix playback':'track preview'),async({p,ev,wait,openTrack})=>{
    await openTrack()
    if(page==='studio'){
     await ev(()=>startBrowsing())
     await ev(()=>rapid.card(ghosts.at(-1).id,'recListen'));await wait(()=>isPlaying()&&!loadingAudio)
    }else{
     await ev(()=>navigate('all'))
     await ev(()=>selectClip(rows.get(PAGE-1),PAGE-1))
    }
    const last=await ev(()=>current.id)
    await ev(()=>{window.oldStep=step(1)})
    await wait(last=>rapid.calls('query').some(q=>q.offset===last),last)
    if(page==='studio')await p.locator('[data-a="m.'+act+'"]').first().click()
    // The mini window can issue the same commands while the library is visible.
    else await ev(act=>onEvent({event:'peer',data:{op:'cmd',act,v:{uid:mix.list[0].uid}}}),act)
    await wait(act=>act==='play'?playing&&nodes.size>0:!!trackPreview?.source,act)
    await ev(async()=>{rapid.release();await window.oldStep})
    await wait(()=>!browseLoading&&!loadingAudio&&todo.size===0)
    assert.equal(await ev(()=>view==='studio'?ghosts[0]?.id:rows.get(PAGE)?.id),last+1)
    assert.deepEqual(await ev(()=>[current.id,!!isPlaying(),playing&&nodes.size>0,!!trackPreview?.source]),[last,false,act==='play',act==='preview'])
    assert.deepEqual(await ev(()=>rapid.calls('played').map(q=>q.clip)),page==='studio'?[last]:[])
   })
  }
  await test('a pending beat audition supersedes a delayed studio page step',async({p,ev,wait,audioPending})=>{
   await p.locator('[data-a=nav][data-v=studio]').first().click()
   await ev(()=>startBrowsing())
   const last=await ev(()=>ghosts.at(-1).id)
   await ev(id=>rapid.card(id,'recListen'),last);await wait(()=>isPlaying()&&!loadingAudio)
   await ev(()=>{window.oldStep=step(1)})
   await wait(()=>browseLoading&&rapid.calls('query').some(q=>q.offset===browseLimit))
   // Isolate the audition from selectClip and from transport changes after audio decoding.
   await ev(()=>{window.beat=auditionClip(current)});await audioPending(last)
   await ev(async()=>{rapid.release(rapid.calls('query').find(q=>q.offset===browseLimit).id);await window.oldStep})
   assert.deepEqual(await ev(()=>[ghosts[0]?.id,current.id,!!isPlaying(),auditionState()?.id,auditionState()?.pending]),[last+1,last,false,last,true])
   assert.deepEqual(await ev(()=>rapid.calls('cancelListen')),[])
   await ev(async()=>{rapid.release();await window.beat})
   await wait(()=>auditionState()?.playing&&todo.size===0)
   assert.deepEqual(await ev(()=>[auditionState().id,!!isPlaying(),rapid.calls('played').map(q=>q.clip)]),[last,false,[last]])
  })
  for(const mode of ['sync','pitch'])await test('last waveform seek during '+mode+' processing is retained',async({ev,audioPending,checkPlayback})=>{
   await ev(mode=>{if(mode==='sync')prefs.sync=true;else rows.get(1).pitch=2;rapid.click(1)},mode)
   await audioPending(2)
   await ev(mode=>{
    const selectors=['.row[data-i="1"] .wave','.masterWave']
    if(mode==='pitch')selectors.reverse()
    for(const [i,selector] of selectors.entries()){
     const fraction=i===0 ? .25 : .75
     const el=$(selector),r=el.getBoundingClientRect()
     el.dispatchEvent(new MouseEvent('click',{bubbles:true,clientX:r.left+r.width*fraction,clientY:r.top+r.height/2}))
    }
    rapid.release()
   },mode)
   await checkPlayback('X:/Mock/2.wav.render.wav',2)
   const ratio=await ev(()=>player.currentTime/player.duration)
   assert.ok(Math.abs(ratio-.75)<.02,'expected last seek at 75%, got '+ratio*100+'%')
   const calls=await ev(()=>rapid.calls('audio'))
   assert.equal(calls.length,1,'seeks should reuse the pending render')
   assert.ok(Number.isInteger(calls[0].listenGen)&&calls[0].listenGen>0)
   assert.equal(!!calls[0].preview,false)
   if(mode==='pitch')assert.equal(calls[0].pitch,2)
  })
  await test('drag sends the original file while another preview is pending',async({p,ev,audioPending,checkPlayback})=>{
   await ev(()=>{prefs.sync=true;rapid.click(1)});await audioPending(2)
   const box=await p.locator('.row[data-i="3"] .naming').boundingBox(),x=box.x+24,y=box.y+box.height/2
   await p.mouse.move(x,y);await p.mouse.down();await p.mouse.move(x+20,y);await p.mouse.up()
   assert.deepEqual(await ev(()=>rapid.calls('$drag').map(q=>q.paths)),[['X:/Mock/4.wav']])
   assert.ok(await ev(()=>loadingAudio))
   assert.deepEqual(await ev(()=>rapid.sources),[])
   await ev(()=>rapid.release());await checkPlayback('X:/Mock/2.wav.render.wav',2)
  })
  for(const error of [null,'文件已移动']){
   await test('early drag '+(error?'error':'cancellation')+' suppresses only the release click',async({p,ev,wait,checkPlayback})=>{
    const row=p.locator('.row[data-i="3"] .naming'),box=await row.boundingBox(),x=box.x+24,y=box.y+box.height/2
    await p.mouse.move(x,y);await p.mouse.down();await p.mouse.move(x+20,y)
    await wait(()=>rapid.calls('$drag').length===1)
    await ev(error=>rapid.release(rapid.calls('$drag')[0].id,error),error)
    if(error){
     await wait(()=>!!$('#toast.err:not([hidden])'))
     assert.equal(await ev(()=>$('#toast span').textContent),error)
     await ev(()=>{$('#toast').hidden=true})
    }
    // Keep the button held past the former 50 ms timeout. The browser supplies the click on release.
    await ev(()=>new Promise(resolve=>setTimeout(resolve,120)))
    await p.mouse.up();await wait(()=>todo.size===0)
    assert.deepEqual(await ev(()=>rapid.sources),[])
    await row.click();await checkPlayback('X:/Mock/4.wav',4)
    assert.equal(await ev(()=>rapid.calls('$drag').length),1)
   })
  }
  await test('drag click suppression permits keyboard activation and still blocks the mouse release',async({p,ev,wait,checkPlayback})=>{
   const box=await p.locator('.row[data-i="3"] .naming').boundingBox(),x=box.x+24,y=box.y+box.height/2
   await p.mouse.move(x,y);await p.mouse.down();await p.mouse.move(x+20,y)
   await wait(()=>rapid.calls('$drag').length===1)
   // A real Enter activation produces a trusted click with detail zero and no pointerdown.
   await p.locator('.row[data-i="1"] .roundPlay').press('Enter')
   assert.deepEqual(await ev(()=>rapid.sources),[await ev(()=>media('X:/Mock/2.wav'))])
   await p.mouse.up();await ev(()=>rapid.release());await checkPlayback('X:/Mock/2.wav',2)
  })
  await test('a cancelled press and a secondary pointer cannot start a drag',async({ev})=>{
   await ev(()=>{
    rapid.pointer(1,11,'pointerdown');rapid.pointer(1,11,'pointermove',2)
    rapid.pointer(2,12,'pointerdown',0,false);rapid.pointer(2,12,'pointermove',12,false)
    rapid.pointer(1,11,'pointercancel');rapid.pointer(1,11,'pointermove',18)
   })
   assert.deepEqual(await ev(()=>rapid.requests.filter(q=>q.op.startsWith('$drag'))),[])
  })
  for(const end of ['pointerup','pointercancel'])await test('late drag callback cannot clear the next gesture before '+end,async({ev,wait})=>{
   const second=end==='pointerup'?22:11 // Mouse pointer IDs can be reused across presses.
   await ev(second=>{
    rapid.pointer(1,11,'pointerdown');rapid.pointer(1,11,'pointermove',16)
    if(second===11)rapid.pointer(1,11,'pointerup',16)
    rapid.pointer(3,second,'pointerdown');rapid.pointer(3,second,'pointermove',16)
    if(second!==11)rapid.pointer(1,11,'pointerup',16)
   },second)
   const drags=await ev(()=>rapid.calls('$drag'))
   assert.deepEqual(drags.map(q=>q.paths),[['X:/Mock/2.wav'],['X:/Mock/4.wav']])
   const gestures=drags.map(q=>q.gesture)
   assert.ok(gestures.every(g=>typeof g==='string'&&g.length>0));assert.notEqual(...gestures)
   assert.deepEqual(await ev(()=>rapid.calls('$dragCancel').map(q=>q.gesture)),[gestures[0]])
   await ev(({id,error})=>rapid.release(id,error),{id:drags[0].id,error:end==='pointerup'?'late first gesture error':null})
   // Outwait the former click suppression timer with the second request still in flight.
   await ev(()=>new Promise(resolve=>setTimeout(resolve,90)))
   await ev(({second,end})=>{
    rapid.pointer(3,second,end,16);rapid.pointer(3,second,'pointerup',16)
    if(end==='pointerup')rapid.click(3)
    rapid.release()
   },{second,end})
   await wait(()=>todo.size===0)
   assert.deepEqual(await ev(()=>rapid.calls('$dragCancel').map(q=>q.gesture)),gestures)
   assert.deepEqual(await ev(()=>rapid.sources),[],'a drag must not also start a row preview')
  })
  await test('switching and cancelling other auditions preserves a claimed in-flight track',async({ev,claimTrack,checkTrack})=>{
   const claimed=await claimTrack(true)
   assert.ok(await ev(()=>rapid.requests.indexOf(rapid.calls('claimListen')[0])<rapid.requests.indexOf(rapid.calls('audio')[1])),'claim must precede the next audition')
   const generations=await ev(()=>rapid.calls('audio').map(q=>q.listenGen))
   assert.equal(generations.length,3);assert.equal(generations[0],claimed)
   assert.ok(generations.every((g,i)=>Number.isInteger(g)&&g>(generations[i-1]||0)))
   assert.deepEqual(await ev(()=>rapid.calls('cancelListen').map(q=>q.listenGen)),generations.slice(1))
   await ev(()=>{$('[data-a="m.stop"]').click();rapid.release()});await checkTrack()
   assert.deepEqual(await ev(()=>[auditionState(),playing,rapid.calls('claimListen').length]),[null,false,1])
  })
  await test('switching to solo preview keeps the claimed render and the new player separate',async({ev,wait,claimTrack,checkTrack,audioPending,checkPlayback})=>{
   const claimed=await claimTrack()
   await ev(()=>{prefs.sync=true;rapid.card(42,'recListen')});await audioPending(42)
   assert.ok(await ev(gen=>rapid.calls('audio').at(-1).listenGen>gen,claimed))
   await ev(()=>rapid.release(rapid.calls('audio').at(-1).id))
   await wait(()=>isPlaying()&&mix.list[0]?.pending)
   await ev(()=>rapid.release());await checkTrack();await checkPlayback('X:/Mock/42.wav.render.wav',42)
   assert.ok(await ev(gen=>!rapid.calls('cancelListen').some(q=>q.listenGen===gen),claimed))
   assert.deepEqual(await ev(()=>[auditionState(),playing,!!isPlaying()]),[null,false,true])
  })
  for(const claim of [false,true])for(const stop of [false,true]){
   const name=(claim?'claimed':'directly added')+' track '+(stop?'stays stopped':'joins the live mix')+' after switching auditions'
   await test(name,async({p,ev,wait,audioPending,openTrack})=>{
    await openTrack()
    await p.locator('[data-a="m.play"]').click()
    await wait(()=>playing&&faders.has(mix.list[0].uid)&&nodes.size>0)
    await wait(()=>!!$('.rec[data-id="41"] [data-a=recAdd]'))
    if(claim){await ev(()=>rapid.card(41));await audioPending(41)}
    await ev(()=>rapid.card(41,'recAdd'));await audioPending(41)
    await wait(()=>mix.list[1]?.pending)
    assert.equal(await ev(()=>rapid.calls('claimListen').length),Number(claim))
    // A real change of selection invalidates auto-resume without stopping the transport.
    const switched=await ev(()=>{
     const valid=playbackGuard()
     rapid.first=faders.get(mix.list[0].uid);rapid.card(42)
     return [valid(),playing,auditionState()?.id,auditionState()?.pending]
    })
    assert.deepEqual(switched,[false,true,42,true])
    if(stop)await ev(()=>$('[data-a="m.stop"]').click())
    await ev(async()=>{rapid.release();await enqueue})
    await wait(()=>todo.size===0&&!auditionState()?.pending)
    const state=await ev(()=>({
     tracks:mix.list.map(t=>[t.id,t.render?.path,t.error]),
     calls:rapid.calls('audio').map(q=>q.path),playing,monitor:auditionState()?.id??null,
     faders:faders.size,originalKept:faders.get(mix.list[0].uid)===rapid.first,
     // Verify actual Web Audio sources for both tracks, independently of the audition bus.
     scheduled:mix.list.map(t=>[...nodes].some(n=>n.mixInput===faders.get(t.uid)?.input&&n.buffer===buffers.get(t.render?.path)))
    }))
    assert.deepEqual(state,{
     tracks:[[43,'X:/Mock/43.wav.render.wav',''],[41,'X:/Mock/41.wav.render.wav','']],
     calls:['X:/Mock/43.wav','X:/Mock/41.wav','X:/Mock/42.wav'],playing:!stop,monitor:stop?null:42,
     faders:stop?0:2,originalKept:!stop,scheduled:[!stop,!stop]
    })
   })
  }
 }finally{await browser.close()}
 if(failures)process.exitCode=1
}
run().catch(e=>{console.error(e);process.exitCode=1})
