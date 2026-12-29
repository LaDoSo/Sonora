'use strict'
// node tests/test_card_navigation.cjs [web-folder]. Requires playwright-core and Edge or CHROMIUM_PATH.
// Held bridge replies isolate keyboard and drag races without a live library, files or audible output.
const assert=require('node:assert/strict'),path=require('node:path'),{pathToFileURL}=require('node:url')
const {chromium}=require('playwright-core')
const web=path.resolve(process.argv[2]||path.join(__dirname,'../web'))
const executablePath=process.env.CHROMIUM_PATH||path.join(process.env['ProgramFiles(x86)']||'','Microsoft/Edge/Application/msedge.exe')

function mockBridge(){
 const listeners=new Set(),pending=[],calls=[]
 const clip=id=>({id,name:'Card '+id,path:'X:/Mock/'+id+'.wav',root:1,pack:'Test',category:id>500?'keys':id>400?'ambient':id>300?'bass':'kick',state:1,styles:[],tags:[],wave:[1,5,2,8],duration:.12,kind:'shot'})
 const lab=window.lab={
  hold:'',played:[],calls:op=>calls.filter(q=>q.op===op),
  release(){this.hold='';for(const reply of pending.splice(0).reverse())reply()},
  input(selector,value){
   const el=$(selector);el.focus();el.value=value
   el.dispatchEvent(new InputEvent('input',{bubbles:true,data:value,inputType:'insertText'}))
  },
  // Dispatch in the same turn as a filter edit, before its debounce can expire.
  hit(selector){
   const el=$(selector);if(!el)return
   const r=el.getBoundingClientRect(),hit=document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)
   if(hit&&el.contains(hit))return el
  },
  drag(el){
   const dataTransfer=new DataTransfer()
   const fire=(node,type)=>node.dispatchEvent(new DragEvent(type,{bubbles:true,cancelable:true,dataTransfer}))
   if(!el||!fire(el,'dragstart'))return ()=>{}
   return ()=>{fire($('#rackBar'),'dragover');fire($('#rackBar'),'drop');fire(el,'dragend')}
  }
 }
 function result(q){
  if(q.op==='read')return q.k==='prefs'?{auto:true,sync:false,art:'icon'}:null
  if(q.op==='stats')return {total:370,roots:[{id:1,path:'X:/Mock',count:370,online:true}],categories:{kick:148,bass:74,keys:74,ambient:74},packs:{Test:370},styles:{},tags:{}}
  if(q.op==='query'||q.op==='recommend'){
   const rec=q.op==='recommend',text=q.intent||q.text
   const base=text==='水声'?400:text==='钢琴'?500:q.group==='bass'||q.categories?.includes('bass')?300:rec?100:0
   const ids=Array.from({length:74},(_,i)=>base+i+1).filter(id=>!q.exclude?.includes(id))
   const offset=q.offset||0,items=ids.slice(offset,offset+q.limit).map(clip)
   if(rec)return {items:items.map(c=>({...c,match:'open'})),intent:q.intent,intentGroup:base===400?'fx':base===500?'melody':'',hasMore:ids.length>q.limit}
   return {items,offset,total:offset&&!q.includeTotal?null:ids.length}
  }
  if(q.op==='audio'){
   const path=q.path+'.silent';buffers.set(path,music().createBuffer(1,5292,44100));return {path,duration:.12}
  }
  if(q.op==='headroom')return {output_gain:1,peak:.25}
  if(q.op==='claimListen')return {claimed:true}
  return null
 }
 window.chrome=window.chrome||{}
 window.chrome.webview={addEventListener:(_,fn)=>listeners.add(fn),removeEventListener:(_,fn)=>listeners.delete(fn),postMessage(q){
  calls.push(q)
  const reply=()=>{const data={id:q.id,ok:true,result:result(q)};listeners.forEach(fn=>fn({data}))}
  if(lab.hold===q.op)pending.push(reply);else setTimeout(reply,0)
 }}
 window.Audio=class {
  paused=true;ended=false;currentTime=0;duration=.12
  async play(){lab.played.push(current.id);this.paused=false;this.onloadedmetadata?.();this.onplay?.()}
  pause(){this.paused=true;this.onpause?.()}
  removeAttribute(key){delete this[key]}
  load(){}
 }
}

async function run(){
 const browser=await chromium.launch({headless:true,executablePath,args:['--mute-audio','--disable-background-networking','--disable-sync','--disable-extensions','--no-first-run']})
 let failures=0
 async function test(name,fn){
  const p=await browser.newPage({viewport:{width:1440,height:940}}),errors=[]
  p.on('pageerror',e=>errors.push(e.message));p.setDefaultTimeout(5000)
  const ev=(f,arg)=>p.evaluate(f,arg),wait=(f,arg)=>p.waitForFunction(f,arg),click=s=>p.locator(s).first().click()
  const card=(id,a='recListen')=>click('.rec[data-id="'+id+'"] button[data-a="'+a+'"]')
  const settled=()=>wait(()=>!todo.size&&!loadingAudio&&(!auditionState()||auditionState().playing)&&!$('#suggestions .spin'))
  const browse=async()=>{await click('[data-a=browseMode]');await wait(()=>browsing&&ghosts[0]?.id===1);await settled()}
  const hold=op=>ev(op=>lab.hold=op,op),release=async()=>{await ev(()=>lab.release());await settled()}
  const arrows=async dirs=>{for(const d of dirs)await p.keyboard.press(d==='+'?'ArrowDown':'ArrowUp')}
  const tracks=()=>ev(async()=>{await enqueue;return mix.list.map(t=>t.id)})
  try{
   await p.route(/^https?:/,r=>r.abort());await p.addInitScript(mockBridge)
   await p.goto(pathToFileURL(path.join(web,'index.html')).href);await wait(()=>ready)
   await click('[data-a=nav][data-v=studio]');await wait(()=>!!$('.rec[data-id="101"]'));await settled()
   await fn({p,ev,wait,click,card,settled,browse,hold,release,arrows,tracks})
   assert.deepEqual(errors,[]);console.log('PASS',name)
  }catch(e){
   failures++;const state=await ev(()=>({first:ghosts[0]?.id,current:current?.id,follow:auditionId(),mix:playing,tracks:mix.list.map(t=>t.id),played:lab.played,offsets:lab.calls('query').map(q=>q.offset||0),keyword,recIntent,error:$('.err#toast')?.innerText})).catch(()=>null)
   console.error('FAIL',name,e.message,JSON.stringify({state,errors}))
  }finally{await p.close()}
 }
 try{
  for(const [start,dirs,end] of [[20,'++++',24],[24,'++++',28],[25,'----',21],[24,'++-+',26]]){
   await test('browse '+start+' '+dirs+' selects '+end+' even with delayed paging',async({ev,click,card,browse,hold,release,arrows,settled})=>{
    await browse()
    if(start>24){await click('[data-a=browseNext]');await settled()}
    await card(start);await settled();await hold('query');await arrows(dirs);await release()
    const expectedPage=Math.floor((end-1)/24)*24
    assert.deepEqual(await ev(()=>[browserState.offset,current.id,lab.played.at(-1),!!$('.rec[data-id="'+current.id+'"]')]),[expectedPage,end,end,true])
   })
  }
  await test('recommendation swap and browse page controls display the requested cards',async({click,ev,browse,settled,p})=>{
   await click('.ideaTop [data-a=another]');await settled()
   assert.deepEqual(await ev(()=>[pageNumber,ghosts[0].id,+$('.rec').dataset.id]),[2,125,125])
   await browse();await p.fill('#browseNumber','4');await p.keyboard.press('Enter');await settled()
   assert.deepEqual(await ev(()=>[browserState.offset,ghosts.map(c=>c.id),$$('.rec').map(el=>+el.dataset.id)]),[72,[73,74],[73,74]])
   await click('[data-a=browsePrev]');await settled();assert.equal(await ev(()=>+$('.rec').dataset.id),49)
  })
  await test('Down during a recommendation swap applies to the new batch',async({card,hold,click,arrows,release,ev})=>{
   await card(102);await hold('recommend');await click('.ideaTop [data-a=another]');await arrows('++');await release()
   assert.deepEqual(await ev(()=>[pageNumber,ghosts[0]?.id,current.id,lab.played.slice(1).every(id=>id>=125),lab.played.at(-1)]),[2,125,126,true,126])
  })
  for(const kind of ['recommend','query']){
   await test('A cannot add the previous card during a '+kind+' filter change',async({p,browse,card,click,hold,wait,tracks,release})=>{
    if(kind==='query')await browse()
    await card(kind==='query'?2:102);await hold(kind)
    await click(kind==='query'?'[data-a=browseGroup][data-v=bass]':'#groupTabs [data-a=focus][data-g=bass]')
    await wait(()=>!!$('#suggestions .spin'));await p.keyboard.press('a')
    assert.deepEqual(await tracks(),[]);await release()
   })
   const selector=kind==='query'?'#search':'#recIntent'
   await test(selector+' submits two Down presses against fresh results only',async({ev,p,browse,card,hold,arrows,wait,release})=>{
    if(kind==='query')await browse()
    const id=kind==='query'?2:102
    await card(id);await hold(kind);await p.fill(selector,'水声');await p.keyboard.press('Enter');await arrows('++')
    await wait(kind=>lab.calls(kind).some(q=>(q.text||q.intent)==='水声'),kind);await release()
    assert.deepEqual(await ev(()=>[ghosts[0]?.id,current.id,lab.played.slice(1).every(id=>id>=401),lab.played.at(-1)]),[401,402,true,402])
   })
   await test(selector+' ignores an old preview click during debounce',async({ev,browse,wait})=>{
    if(kind==='query')await browse()
    // The browser can lay out a visible card one frame before the button inside it.
    await wait(()=>!!lab.hit('.rec button[data-a=recListen]'))
    const played=await ev(selector=>{
     const btn='.rec button[data-a=recListen]'
     if(!lab.hit(btn))throw Error('preview is not hittable before editing')
     lab.input(selector,'水声');lab.hit(btn)?.click();return lab.played
    },selector)
    assert.deepEqual(played,[])
   })
   await test(selector+' cannot start a drag from stale results during debounce',async({ev,browse,tracks})=>{
    if(kind==='query')await browse()
    await ev(selector=>{
     if(!lab.hit('.rec'))throw Error('card is not hittable before editing')
     lab.input(selector,'水声');lab.drag(lab.hit('.rec'))()
    },selector)
    assert.deepEqual(await tracks(),[])
   })
   await test(selector+' ignores a drag begun before the filter changed',async({ev,browse,tracks})=>{
    if(kind==='query')await browse()
    await ev(selector=>{const drop=lab.drag($('.rec'));lab.input(selector,'水声');drop()},selector)
    assert.deepEqual(await tracks(),[])
   })
   await test(selector+' leaves text and Chinese composition shortcuts to the input',async({ev,p,browse,settled,wait,tracks})=>{
    if(kind==='query')await browse()
    await p.focus(selector);await p.keyboard.press('a');await p.keyboard.press('ArrowDown');await p.keyboard.press('ArrowUp')
    assert.equal(await p.inputValue(selector),'a')
    await p.fill(selector,'');await p.keyboard.press('Enter');await ev(()=>new Promise(resolve=>setTimeout(resolve,350)));await settled()
    // Chromium sends the last input event with isComposing=true. Only compositionend
    // carries the completed term to handlers that skip intermediate input.
    await p.focus(selector)
    const session=await p.context().newCDPSession(p)
    await session.send('Input.imeSetComposition',{text:'shui',selectionStart:4,selectionEnd:4})
    const state=await ev(async selector=>{
     const el=$(selector)
     const handled=['ArrowDown','Enter','a','Escape'].map(key=>!el.dispatchEvent(new KeyboardEvent('keydown',{key,bubbles:true,cancelable:true,isComposing:true})))
     await new Promise(resolve=>setTimeout(resolve,350))
     return [document.activeElement===el,el.value,handled,lab.played,lab.calls('recommend').some(q=>q.intent==='shui'),lab.calls('query').some(q=>q.text==='shui')]
    },selector)
    assert.deepEqual(state,[true,'shui',[false,false,false,false],[],false,false])
    await session.send('Input.insertText',{text:'水声'});await session.detach()
    await wait(()=>ghosts[0]?.id===401)
    assert.deepEqual(await ev(selector=>[document.activeElement===$(selector),$(selector).value,lab.played],selector),[true,'水声',[]]);assert.deepEqual(await tracks(),[])
   })
  }
  await test('an ordinary recommendation drag adds the card once',async({ev,tracks})=>{
   await ev(()=>lab.drag($('.rec'))());assert.deepEqual(await tracks(),[101])
  })
  await test('newer search results win when two browse replies arrive in reverse order',async({ev,browse,p,hold,wait,release})=>{
   await browse();await hold('query')
   for(const term of ['钢琴','水声']){await p.fill('#search',term);await wait(s=>lab.calls('query').some(q=>q.text===s),term)}
   await release();assert.deepEqual(await ev(()=>[ghosts[0]?.id,+$('.rec').dataset.id,$('#search').value]),[401,401,'水声'])
  })
  for(const auto of [true,false]){
   await test('recommendation Down follows the new card with auto-play '+auto,async({ev,card,wait,arrows,settled,p,tracks})=>{
    await ev(value=>prefs.auto=value,auto)
    await card(102,'recAudition');await wait(()=>auditionState()?.playing);await arrows('+');await settled()
    assert.deepEqual(await ev(()=>[current.id,auditionId(),playing,lab.played,+$('.rec.following')?.dataset.id]),[103,103,true,[],103])
    await p.keyboard.press('a');assert.deepEqual(await tracks(),[103])
    assert.equal(await ev(()=>lab.calls('audio').filter(q=>q.path==='X:/Mock/103.wav').length),1)
   })
  }
  await test('rapid follow changes discard earlier audio replies',async({ev,card,hold,release,arrows,wait})=>{
   await hold('audio');await card(101,'recAudition');await wait(()=>auditionState()?.pending)
   await arrows('++');await release()
   assert.deepEqual(await ev(()=>[current.id,auditionId(),playing,lab.played]),[103,103,true,[]])
  })
  for(const [start,dirs,end] of [[2,'+',3],[24,'+++',27]]){
   await test('following '+start+' '+dirs+' keeps the running accompaniment and follows '+end,async({ev,click,card,browse,wait,tracks,hold,arrows,release})=>{
    await card(102,'recAdd');assert.deepEqual(await tracks(),[102]);await browse()
    await click('#rackBar [data-a="m.play"]');await wait(()=>playing&&faders.size===1)
    await ev(()=>{lab.clock=beginTime;lab.fader=faders.get(mix.list[0].uid)})
    await card(start,'recAudition');await wait(()=>auditionState()?.playing);await hold('query');await arrows(dirs);await release()
    assert.deepEqual(await ev(()=>[current.id,auditionId(),playing,beginTime===lab.clock,faders.get(mix.list[0].uid)===lab.fader,lab.played]),[end,end,true,true,true,[]])
    assert.deepEqual(await tracks(),[102])
   })
  }
 }finally{await browser.close()}
 if(failures)process.exitCode=1
}
run().catch(e=>{console.error(e);process.exitCode=1})
