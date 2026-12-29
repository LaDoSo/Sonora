'use strict'
const path=require('node:path'),fs=require('node:fs'),assert=require('node:assert/strict')
const {chromium}=require(process.env.PLAYWRIGHT_CORE||'playwright-core')
const web=path.resolve(process.argv[2]||'web'),origin='https://storage-unit.invalid/'
async function main(){
 const browser=await chromium.launch({channel:'msedge',headless:true,args:['--mute-audio','--disable-background-networking']})
 const ctx=await browser.newContext({viewport:{width:1250,height:820},serviceWorkers:'block'})
 const errors=[]
 try{
  await ctx.route('**/*',r=>{
   const u=new URL(r.request().url()),f=path.resolve(web,decodeURIComponent(u.pathname.slice(1)||'index.html'))
   if(u.origin+'/'!==origin||!f.startsWith(web+path.sep)||!fs.existsSync(f))return r.abort()
   return r.fulfill({path:f})
  })
  await ctx.addInitScript(()=>{
   const target=new EventTarget();window.chrome=window.chrome||{};window.chrome.webview=target
   const base={total:2,roots:[{id:1,path:'X:/Old House',online:true,count:1},{id:2,path:'X:/Other Techno',online:true,count:1}],categories:{},styles:{House:1,Techno:1},genres:['House','Techno'],packs:{'Old House':1,'Other Techno':1},packDefaultSlots:{'Old House':0,'Other Techno':1},packStyles:{'Old House':['House'],'Other Techno':['Techno']},tags:{},fav:0}
   window.fixtureStats=JSON.parse(localStorage.getItem('fixtureStats')||'null')||base
   window.nextSlot=Math.max(...Object.values(fixtureStats.packDefaultSlots))+1
   window.persistFixture=()=>localStorage.setItem('fixtureStats',JSON.stringify(fixtureStats))
   window.failGallery=false;window.failMix=false;window.failStats=false;window.failStatsAfterRelocate=false;window.probeClosed=0
   window.full='索引数据库所在磁盘空间不足。请先释放空间，再重试。'
   window.storeValue=k=>JSON.parse(localStorage.getItem('mock:'+k)||'null')
   target.postMessage=async q=>{
    let result=true,ok=true
    if(q.op==='read')result=storeValue(q.k)
    else if(q.op==='save'){
     if(q.k==='packImageGalleryV1'&&failGallery||q.k==='mix'&&failMix)ok=false
     else localStorage.setItem('mock:'+q.k,JSON.stringify(q.v))
    }else if(q.op==='stats'){if(failStats)ok=false;else result=fixtureStats}
    else if(q.op==='query')result={items:[],total:0,offset:0}
    else if(q.op==='relocate'){
     const root=fixtureStats.roots.find(x=>x.id===q.root),old=root.path.split('/').at(-1),name=q.path.split('/').at(-1)
     root.path=q.path;delete fixtureStats.packs[old];delete fixtureStats.packDefaultSlots[old];delete fixtureStats.packStyles[old]
     fixtureStats.packs[name]=1;fixtureStats.packDefaultSlots[name]=nextSlot++;fixtureStats.packStyles[name]=['House'];persistFixture()
     if(failStatsAfterRelocate)window.failStats=true
     result=['重新定位已完成，后续扫描未完成：空间不足。']
    }else if(q.op==='$window'&&q.action==='close'){probeClosed++;result=true}
    else if(q.op==='packpaths')result=q.names.map(n=>'X:/'+n+'/hit.wav')
    else if(q.op==='$covers')result=q.items.map(()=>null)
    else if(q.op==='recommend')result={items:[],total:0,matched:0,compatibleCount:0,hints:[]}
    setTimeout(()=>target.dispatchEvent(new MessageEvent('message',{data:{id:q.id,ok,result,error:full}})),0)
   }
  })
  const page=await ctx.newPage()
  page.on('pageerror',e=>errors.push(e.message))
  await page.goto(origin);await page.waitForFunction(()=>typeof ready!=='undefined'&&ready)
  const chosenId=await page.evaluate(async()=>{
   const canvas=document.createElement('canvas');canvas.width=canvas.height=24
   const ctx=canvas.getContext('2d');ctx.fillStyle='#0576bc';ctx.fillRect(0,0,24,24)
   const {id}=await saveManagedUpload('Old House',canvas.toDataURL('image/png'))
   return id
  })
  assert.match(chosenId,/^user:/)
  await page.evaluate(()=>{detail={id:7,path:'X:/Old House/hit.wav',pack:'Old House'};failGallery=true;failMix=true})
  // The engine says that relocation was committed. Optional disk-full
  // failures must not prevent in-memory paths and unique assignments updating.
  let report=await page.evaluate(async()=>{
   await relocateSource({id:1,path:'X:/Old House'},'X:/Moved House')
   return {path:detail.path.replaceAll('\\','/'),pack:detail.pack,dirty:galleryNeedsSave,choice:galleryChoice('Moved House'),choices:[...packGallery.active.keys()].map(n=>packGallery.choices.get(n).id),persisted:storeValue(PACK_GALLERY_KEY),style:mix.style}
  })
  assert.equal(report.path,'X:/Moved House/hit.wav');assert.equal(report.pack,'Moved House')
  assert.equal(report.dirty,true);assert.equal(report.choice.id,chosenId);assert.equal(report.choice.manual,true)
  assert.equal(new Set(report.choices).size,report.choices.length);assert.equal(report.style,'House')
  assert.ok(report.persisted.active.some(([n])=>n==='Old House'))
  await page.evaluate(()=>win('close'))
  assert.equal(await page.evaluate(()=>probeClosed),0)
  assert.match(await page.evaluate(()=>$('#modal').textContent),/工作台尚未保存/)
  assert.match(await page.evaluate(()=>$('#modal').textContent),/图库/)
  await page.evaluate(async()=>{dismiss();failGallery=false;failMix=false;galleryLastAttempt=0;await refresh(true);await save('mix',snapshot())})
  report=await page.evaluate(()=>({dirty:galleryNeedsSave,state:storeValue(PACK_GALLERY_KEY)}))
  assert.equal(report.dirty,false);assert.equal(new Map(report.state.choices).get('Moved House').id,chosenId)
  // If stats itself cannot refresh, persist a pending relocation and complete
  // it after a later successful refresh, without stealing another pack's cover.
  await page.evaluate(async()=>{failStatsAfterRelocate=true;await relocateSource({id:1,path:'X:/Moved House'},'X:/Final House')})
  report=await page.evaluate(()=>({path:detail.path.replaceAll('\\','/'),moves:storeValue(PACK_GALLERY_KEY).moves}))
  assert.equal(report.path,'X:/Final House/hit.wav');assert.deepEqual(report.moves,[['Moved House','Final House']])
  await page.evaluate(async()=>{failStats=false;failStatsAfterRelocate=false;await refresh(true)})
  report=await page.evaluate(()=>({choice:galleryChoice('Final House'),moves:storeValue(PACK_GALLERY_KEY).moves,choices:[...packGallery.active.keys()].map(n=>packGallery.choices.get(n).id)}))
  assert.equal(report.choice.id,chosenId);assert.equal(report.choice.manual,true);assert.deepEqual(report.moves,[]);assert.equal(new Set(report.choices).size,report.choices.length)
  // Automatic default assignment remains visible but cannot claim persistence
  // when its settings write fails. Closing offers a retry/abandon decision.
  await page.evaluate(async()=>{failGallery=true;fixtureStats.packs['Extra Pack']=1;fixtureStats.packDefaultSlots['Extra Pack']=nextSlot++;persistFixture();await refresh(true);await save('mix',snapshot())})
  assert.equal(await page.evaluate(()=>galleryNeedsSave),true)
  await page.evaluate(()=>win('close'))
  assert.equal(await page.evaluate(()=>probeClosed),0)
  assert.match(await page.evaluate(()=>$('#modal').textContent),/图库尚未保存/)
  await page.evaluate(async()=>{dismiss();failGallery=false;await win('close')})
  assert.equal(await page.evaluate(()=>galleryNeedsSave),false)
  assert.equal(await page.evaluate(()=>probeClosed),1)
  assert.deepEqual(errors,[])
  console.log('STORAGE_RESILIENCE_OK: committed relocation, gallery retry, persisted pending move, unique defaults, manual cover preservation and close retry')
 }finally{await ctx.close();await browser.close()}
}
main().catch(e=>{console.error(e);process.exitCode=1})
