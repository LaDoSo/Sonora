'use strict'
// node tests/test_layout.cjs [web-folder]. Requires playwright-core and Edge or CHROMIUM_PATH.
// All sample data and audio are simulated. Set LAYOUT_OBSERVE=1 to log failures without stopping.
const assert=require('node:assert/strict'),path=require('node:path'),{pathToFileURL}=require('node:url')
const {chromium}=require('playwright-core')
const web=path.resolve(process.argv[2]||path.join(__dirname,'../web'))
const executablePath=process.env.CHROMIUM_PATH||path.join(process.env['ProgramFiles(x86)']||'','Microsoft/Edge/Application/msedge.exe')

function mockBridge(){
 const listeners=new Set(),pending=[],calls=[]
 const clip=id=>({id,name:'鼓组 · Future Bass 128 BPM C# minor take '+id,path:'X:/Mock/'+id+'.wav',root:1,pack:'Rustic Future Bass House 2026 超长目录名',key:'C#m',bpm:128,category:id>500?'keys':id>400?'ambient':id>300?'bass':'kick',state:1,styles:[],tags:[],wave:[10,25,55,114,79,254,161,220,70,129,80,37],duration:2,kind:'shot'})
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
  if(q.op==='read')return q.k==='prefs'?{auto:false,genres:true,sync:false,art:'icon'}:null
  if(q.op==='stats')return {total:370,roots:[{id:1,path:'X:/Mock',count:370,online:true}],categories:{kick:148,bass:74,keys:74,ambient:74},packs:{'Rustic Future Bass House 2026 超长目录名':370},styles:{Dubstep:35,House:42,'Future Bass':34,Trap:18,EDM:17,Techno:94,'Color Bass':111,'Hip Hop':19},tags:Object.fromEntries(Array.from({length:38},(_,i)=>['标签名称超长混合 English Album Title Acoustic Mediterranean Percussion '+i,42]))}
  if(q.op==='query'||q.op==='recommend'){
   const rec=q.op==='recommend',text=q.intent||q.text
   const base=text==='水声'?400:text==='钢琴'?500:q.group==='bass'||q.categories?.includes('bass')?300:rec?100:0
   const ids=Array.from({length:74},(_,i)=>base+i+1).filter(id=>!q.exclude?.includes(id))
   const offset=q.offset||0,items=ids.slice(offset,offset+q.limit).map(clip)
   if(rec)return {items:items.map((c,i)=>({...c,match:q.supplement?['exact','related','compatible'][i%3]:'open'})),intent:q.intent,intentGroup:base===400?'fx':base===500?'melody':'',hasMore:ids.length>q.limit}
   return {items,offset,total:offset&&!q.includeTotal?null:ids.length}
  }
  if(q.op==='inspect')return {...clip(q.clip),size:42000,channels:2,rate:44100}
  if(q.op==='audio'){
   const path=q.path+'.silent';buffers.set(path,music().createBuffer(1,88200,44100));return {path,duration:2}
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
  paused=true;ended=false;currentTime=0;duration=2
  async play(){lab.played.push(current.id);this.paused=false;this.onloadedmetadata?.();this.onplay?.()}
  pause(){this.paused=true;this.onpause?.()}
  removeAttribute(key){delete this[key]}
  load(){}
 }
}

// A visible rectangle alone misses sticky headers, nested scroll clips and overflow into the footer.
function geometry({targets=[],fit=[],wide=[],focus=false}){
 const issues=[],measure={},nodes=new Set()
 const name=e=>!e?'outside':e.id||e.dataset?.a||e.classList[0]||e.tagName
 const add=e=>{
  if(!e||!e.getClientRects().length){issues.push('missing '+name(e));return}
  if(nodes.has(e))return
  nodes.add(e)
  const r=e.getBoundingClientRect(),hit=document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)
  if(r.width<12||r.height<12||r.left<-.5||r.right>innerWidth+.5||r.top<-.5||r.bottom>innerHeight+.5||!e.contains(hit)){
   issues.push(name(e)+' '+[r.x,r.y,r.width,r.height].map(Math.round).join(',')+' -> '+name(hit))
  }
 }
 for(const sel of targets){
  const els=$$(sel).filter(e=>e.getClientRects().length)
  if(!els.length)issues.push('missing '+sel)
  for(const el of els)add(el)
 }
 for(const sel of fit){
  const el=$(sel);if(!el){issues.push('missing '+sel);continue}
  if(el.scrollWidth>el.clientWidth+1||el.scrollLeft>1)issues.push(sel+' overflow '+(el.scrollWidth-el.clientWidth)+' left '+el.scrollLeft)
 }
 for(const [sel,min] of wide){const r=$(sel)?.getBoundingClientRect();measure[sel]=Math.round(r?.width||0);if(measure[sel]<min)issues.push(sel+' width '+measure[sel])}
 if(focus){
  const el=document.activeElement
  if(!el.matches(focus))issues.push('expected '+focus+' focused, got '+name(el))
  else add(el)
 }
 return {issues,measure,hits:nodes.size}
}
async function run(){
 const browser=await chromium.launch({headless:true,executablePath,args:['--mute-audio','--disable-background-networking','--disable-sync','--disable-extensions','--no-first-run']})
 const errors=[],failures=[],observe=process.env.LAYOUT_OBSERVE==='1'
 let count=0,hits=0
 try{
  const p=await browser.newPage({viewport:{width:936,height:626}}),url=pathToFileURL(path.join(web,'index.html')).href
  p.on('pageerror',e=>errors.push(e.message));p.setDefaultTimeout(5000)
  await p.route(/^https?:/,r=>r.abort());await p.addInitScript(mockBridge)
  const ev=(f,arg)=>p.evaluate(f,arg),wait=(f,arg)=>p.waitForFunction(f,arg),click=s=>p.locator(s).first().click(),key=k=>p.keyboard.press(k)
  const frame=()=>ev(()=>new Promise(f=>requestAnimationFrame(()=>requestAnimationFrame(()=>f()))))
  const list=()=>wait(()=>ready&&!listPending&&!todo.size&&!!$('.row[data-i="0"]'))
  const cards=()=>wait(()=>!cardsPending&&!todo.size&&!!$('.rec')&&!$('#suggestions .spin'))
  const reveal=async sel=>{await p.locator(sel).first().evaluate(el=>el.scrollIntoView({block:'center',inline:'nearest'}));await frame()}
  async function inspect(name,opts){
   const {issues,measure,hits:n}=await ev(geometry,opts);count++;hits+=n
   if(issues.length){failures.push({name,issues});console.log('MISS',name,issues.join(', '))}
   else if(Object.keys(measure).length)console.log('WIDTH',name,JSON.stringify(measure))
   return !issues.length
  }
  const menu=async(name,anchor)=>{
   await click(anchor);await wait(()=>!$('#pop').hidden);await frame()
   await inspect(name+' open',{targets:['#pop'],fit:['#pop',...(/tag|style/.test(name)?['#options']:[])],focus:'#pop :is(button,input,select)'})
   if(name.includes('tag')){
    await key('Tab');await key('End');await frame()
    await inspect(name+' end',{focus:'#options button:last-child',fit:['#options']})
    await key('Home');await key('Tab');await key('ArrowDown');await frame()
    await inspect(name+' start',{focus:'#options button:first-child'})
   }
   await key('Escape');await frame();assert(await ev(()=>$('#pop').hidden))
   await inspect(name+' restore',{focus:anchor})
  }
  const row='.row[data-i="0"]',library={
   targets:['.top button','#search','.titleRow button','.filters button','#cols button',row+' button',row+' .wave',row+' .naming','#deck button','#deck input','.masterWave','.sideFoot button'],
   fit:['.top','.controls','.titleRow','.filters','#cols','#scroll',row,'#deck','#sideScroll'],
   wide:[['#search',50],['.masterWave',30],['#vol',40],[row+' .naming b',52],[row+' .wave',36]]
  }
  let payload
  for(const [width,height] of [[936,626],[749,501],[624,417]]){
   await p.setViewportSize({width,height});await p.goto(url);await list();await frame()
   await click(row+' .naming');await wait(()=>current?.id===1&&isPlaying()&&!loadingAudio);await frame()
   const reachable=await inspect(width+' library',library)
   if(width===936){
    await click('.nextGenre');await wait(()=>$('#genresTrack').scrollLeft>2&&!$('.prevGenre').hidden)
    await inspect('genre track',{targets:['.prevGenre']});await click('.prevGenre');await wait(()=>$('#genresTrack').scrollLeft<2)
   }
   if(reachable||!observe){
    await click('.masterWave');await wait(()=>Math.abs(player.currentTime/player.duration-.5)<.08)
    await key('ArrowRight');assert(await ev(()=>player.currentTime/player.duration>.54))
    await click('#vol');assert(await ev(()=>prefs.vol>.38&&prefs.vol<.62))
    await key('ArrowRight');await click('[data-a=mute]');assert(await ev(()=>prefs.vol===0));await click('[data-a=mute]')
    await click('#deck [data-a=toggle]');assert(await ev(()=>!isPlaying()));await key('Space');await wait(()=>isPlaying())
    await click(row+' [data-a=details]');await wait(()=>!$('#shade').hidden);await key('Escape');await wait(()=>$('#shade').hidden)
    await click('#cols [data-v=bpm]');await list();await frame();assert(await ev(()=>sort==='bpm'))
    await inspect(width+' sorted',{targets:['#cols button',row+' .actions button'],fit:['#cols','#scroll','#cols [data-v=bpm]']})
    await p.locator(row+' [data-a=fav]').focus()
    for(const act of ['add','details','grip']){await key('Tab');await inspect(width+' keyboard '+act,{focus:row+' [data-a='+act+']',fit:['#scroll']})}
   }
   await p.locator(row+' .naming').click({modifiers:['Control']});await frame();assert(await ev(()=>picks.size===1))
   await inspect(width+' selected',library)
   await ev(async()=>{await navigate('all',{pack:Object.keys(stats.packs)[0],style:'Future Bass',tag:Object.keys(stats.tags)[0],lo:100,hi:150,category:'keys',key:'C#m',max:4})});await list();await frame()
   await inspect(width+' pack selection',library)
   assert(await ev(()=>$('#scroll').clientHeight>=2*$('.row').offsetHeight))
   await ev(()=>{selecting=false;picks.clear();return navigate('all')});await list();await frame()
   for(const k of ['style','category','tag','bpm','key','more'])await menu(width+' '+k,'[data-a=filter][data-v='+k+']')
   await menu(width+' sort','[data-a=sort]');await menu(width+' skins','[data-a=skins]')
   await key('Control+k');await p.keyboard.insertText('钢琴');await key('Enter');await list();await frame()
   await ev(()=>{
    stats.fav=1234567;stats.flex=223450;stats.total=2391000;stats.categories.synth=234567;trackCount=32
    progress={working:true,done:1632151,total:2391000};nav()
   })
   const prefsOK=await inspect(width+' progress',{targets:['.sideFoot button','.top button','#search'],fit:['#sideScroll','.sideFoot','.controls'],wide:[['#search',50]]})
   if(prefsOK||!observe){await click('.sideFoot [data-a=prefs]');await wait(()=>!$('#shade').hidden);await key('Escape');await wait(()=>$('#shade').hidden)}
   await click('[data-a=cancelSearch]');await list();assert(await ev(()=>!keyword))
   console.log('PASS library interactions',width)
   await click('[data-a=nav][data-v=studio]');await cards();await frame()
   for(const g of ['drums','bass','melody','vocal','fx','other']){
    const sel='.group[data-g='+g+'] .emptyDrop';await reveal(sel);await inspect(width+' empty '+g,{targets:[sel],fit:['#rack']})
   }
   await click('#recIntent');await p.keyboard.insertText('水声');await key('Enter');await wait(()=>ghosts[0]?.id===401);await cards()
   await reveal('.rec button[data-a=recListen]');await inspect(width+' intent',{targets:['.rec[data-r="0"] .roundPlay','.rec[data-r="0"] [data-a=recAdd]'],fit:['#suggestions']})
   await click('[data-a=clearIntent]');await wait(()=>!recIntent);await cards()
   await ev(async()=>{mix.style='House';await recommendations()});await wait(()=>!!$('.recJump'));await cards()
   await p.locator('.recJump').first().focus();await frame()
   await inspect(width+' section jump',{focus:'.recJump',fit:['#ideas','#suggestions']})
   for(let i=0;i<25;i++){
    await key(i<13?'Tab':'Shift+Tab');await frame()
    await inspect(width+' card tab '+i,{focus:'.rec button',fit:['#suggestions']})
   }
   await click('[data-a=browseMode]');await wait(()=>browsing);await cards()
   await menu(width+' pack finder','[data-a=browsePacks]')
   await key('Control+k');await p.keyboard.insertText('水声');await key('Enter');await wait(()=>ghosts[0]?.id===401);await cards()
   await reveal('#browseNumber');await inspect(width+' page',{targets:['#browseNumber','#browsePager button'],fit:['#ideas','#browsePager']})
   await click('[data-a=browseNext]');await wait(()=>browserState.offset>0);await cards()
   await click('[data-a=browsePrev]');await wait(()=>browserState.offset===0);await cards()
   await reveal('.rec .recHead');await reveal('.group[data-g=bass] .emptyDrop')
   const src='.rec[data-id="401"]',dst='.group[data-g=bass] .emptyDrop'
   await inspect(width+' drag',{targets:[src+' .recHead',dst]})
   await p.locator(src+' .recHead b').dragTo(p.locator(dst));await wait(()=>mix.list.some(t=>t.id===401&&t.group==='bass')&&!todo.size)
   await ev(()=>$('#toast').hidden=true);await reveal('.bounceGroup')
   await inspect(width+' group',{targets:['.bounceGroup','.group.populated .groupTitle button','.group.populated .groupTitle input'],fit:['.group.populated .groupTitle','#rack']})
   await menu(width+' group menu','.bounceGroup');await reveal('.dropRow');await inspect(width+' drop strip',{targets:['.dropRow']})
   payload=await ev(()=>({mix,playing:false,previewUid:'',at:0,rendered:[],lastLabel:'',busyExport:false,canBack:true,canRedo:false}))
   console.log('PASS studio interactions',width)
  }
  for(const [width,height] of [[456,486],[365,389],[304,324]]){
   await p.setViewportSize({width,height});await p.goto(url+'?mini=1');await wait(()=>!!$('.miniBar'));await frame()
   await inspect(width+' mini empty',{targets:['.miniBar button','.dropRow'],fit:['.miniBar','#rack','.dropRow']})
   await ev(x=>acceptMix(x),payload);await frame();await reveal('.bounceGroup')
   await inspect(width+' mini group',{targets:['.miniBar button','.groupTitle button','.groupTitle input'],fit:['.groupTitle','#rack']})
   await menu(width+' mini group menu','.bounceGroup')
   await p.locator('.dropRow').focus();await frame();await inspect(width+' mini strip',{focus:'.dropRow',fit:['.dropRow']})
   await p.locator('.bounceGroup').focus();await frame();await inspect(width+' mini return',{focus:'.bounceGroup'})
   assert(await ev(()=>{
    const el=$('.groupTitle'),r=el.getBoundingClientRect(),target=document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)
    const dataTransfer=new DataTransfer();dataTransfer.items.add(new File(['mock'],'take.wav',{type:'audio/wav'}))
    target.dispatchEvent(new DragEvent('dragover',{bubbles:true,cancelable:true,dataTransfer}))
    const active=target.closest('.group')?.classList.contains('dropHere')
    target.dispatchEvent(new DragEvent('dragleave',{bubbles:true,dataTransfer}))
    return active&&!$('.dropHere')
   }))
   console.log('PASS mini interactions',width)
  }
  assert.deepEqual(errors,[])
  console.log('RESULT',JSON.stringify({browser:browser.version(),count,hits,failed:failures.length,errors}))
  if(!observe)assert.deepEqual(failures,[])
 }finally{await browser.close()}
}
run().catch(error=>{console.error(error);process.exitCode=1})
