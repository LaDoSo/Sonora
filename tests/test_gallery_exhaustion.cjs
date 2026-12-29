'use strict'
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path')
const {chromium}=require(process.env.PLAYWRIGHT_CORE||'playwright-core')
const web=path.resolve(process.argv[2]||'web'),origin='https://gallery-exhaustion.invalid/'
const names=Array.from({length:7},(_,i)=>'Pack '+i)
async function main(){
 const browser=await chromium.launch({channel:'msedge',headless:true,args:['--mute-audio','--disable-background-networking']})
 const ctx=await browser.newContext({viewport:{width:1200,height:800},serviceWorkers:'block'})
 const errors=[]
 try{
  await ctx.route('**/*',r=>{
   const u=new URL(r.request().url()),f=path.resolve(web,decodeURIComponent(u.pathname.slice(1)||'index.html'))
   if(u.origin+'/'!==origin||!f.startsWith(web+path.sep)||!fs.existsSync(f))return r.abort()
   return r.fulfill({path:f})
  })
  await ctx.addInitScript(names=>{
   window.probeStats=JSON.parse(localStorage.getItem('catalogue')||'null')||{total:7,roots:[],categories:{},styles:{},genres:[],packs:Object.fromEntries(names.map(n=>[n,1])),packDefaultSlots:Object.fromEntries(names.map((n,i)=>[n,i])),packStyles:{},tags:{},fav:0}
   window.persistCatalogue=()=>localStorage.setItem('catalogue',JSON.stringify(probeStats))
   const target=new EventTarget();window.chrome=window.chrome||{};window.chrome.webview=target
   target.postMessage=async q=>{
    let result=true
    if(q.op==='read')result=JSON.parse(localStorage.getItem('mock:'+q.k)||'null')
    else if(q.op==='save')localStorage.setItem('mock:'+q.k,JSON.stringify(q.v))
    else if(q.op==='stats')result=probeStats
    else if(q.op==='query')result={items:[],total:0,offset:0}
    else if(q.op==='packpaths')result=q.names.map(n=>'X:/Mock/'+n+'/hit.wav')
    else if(q.op==='$covers')result=q.items.map(()=>null)
    setTimeout(()=>target.dispatchEvent(new MessageEvent('message',{data:{id:q.id,ok:true,result}})),0)
   }
  },names)
  const page=await ctx.newPage();page.on('pageerror',e=>errors.push(e.message))
  const load=async()=>{await page.waitForFunction(()=>typeof ready!=='undefined'&&ready);await page.evaluate(()=>navigate('packs'))}
  const readChoices=()=>page.evaluate(()=>Object.fromEntries([...packGallery.active].map(([n])=>[n,packGallery.choices.get(n).id])))
  const unique=async()=>{const c=await readChoices();assert.equal(new Set(Object.values(c)).size,Object.keys(c).length);return c}
  await page.goto(origin);await load()
  let choices=await unique()
  assert.ok(Object.values(choices).every(x=>x.startsWith('icon:')))
  assert.equal(await page.locator('.pack-card img').count(),0)
  // Explicitly import three local fixtures in a larger catalog, then exhaust the picker.
  const ids=await page.evaluate(async()=>{
   const ids=[]
   for(const color of ['red','green','blue']){
    const cv=document.createElement('canvas');cv.width=cv.height=25
    const ctx=cv.getContext('2d');ctx.fillStyle=color;ctx.fillRect(0,0,25,25)
    const {id}=await importGalleryImage(cv.toDataURL('image/png'),null,color+'.png')
    ids.push(id)
   }
   return ids
  })
  for(const name of names.slice(0,3))await page.evaluate(async name=>{
   await editPackCover(name);await randomGalleryCover();await commitPackCover()
  },name)
  choices=await unique()
  assert.deepEqual(new Set(Object.values(choices).filter(x=>x.startsWith('user:'))),new Set(ids))
  assert.equal(Object.values(choices).filter(x=>x.startsWith('icon:')).length,4)
  await page.waitForFunction(()=>document.querySelectorAll('.pack-card img').length===3&&Array.from(document.querySelectorAll('.pack-card img')).every(i=>i.complete&&i.naturalWidth>0))
  const sources=await page.evaluate(()=>[...document.querySelectorAll('.pack-card img')].map(x=>x.getAttribute('src')))
  assert.equal(new Set(sources).size,3)
  assert.ok(sources.every(src=>src.startsWith('data:image/png;')))
  const owner=names[0],other=names[3],id=choices[owner]
  const refusal=await page.evaluate(async({other,id})=>{try{await chooseManagedImage(other,id);return ''}catch(e){return e.message}},{other,id})
  assert.match(refusal,/已被.*使用/)
  await page.evaluate(n=>editPackCover(n),other)
  assert.equal(await page.evaluate(id=>[...document.querySelectorAll('.galleryItem')].find(n=>n.dataset.v===id).disabled,id),true)
  assert.equal(await page.evaluate(async()=>{await randomGalleryCover();return pendingGalleryId}),'')
  await page.evaluate(()=>{cancelPackCoverEditor();dismiss()})
  const renamed=await page.evaluate(async({other,id})=>{
   const blob=await (await fetch(await loadGalleryImage(id))).blob(),file=new File([blob],'same-file-renamed.png',{type:'image/png'}),bmp=await createImageBitmap(file)
   try{
    const identity=await galleryFileIdentity(file,bmp),data=renderBitmapCover(bmp)
    try{await savePackCover(other,data,identity,file.name);return ''}catch(e){return e.message}
   }finally{bmp.close()}
  },{other,id})
  assert.match(renamed,/已被.*使用/)
  // Simulate an old release that stored an occupied local image twice.
  // The manual choice wins and the stale choice falls back to its icon.
  await page.evaluate(({owner,other,id})=>{
   const saved=JSON.parse(localStorage.getItem('mock:'+PACK_GALLERY_KEY))
   const map=new Map(saved.choices);map.set(other,{id,manual:true,replacedLegacy:true});map.set(owner,{id,manual:false,replacedLegacy:false});saved.choices=[...map]
   localStorage.setItem('mock:'+PACK_GALLERY_KEY,JSON.stringify(saved))
  },{owner,other,id})
  await page.reload();await load();choices=await unique()
  assert.equal(choices[other],id);assert.notEqual(choices[owner],id)
  // Removing its owner makes the image available, but re-adding the old
  // pack must not steal it from the subsequently added pack.
  await page.evaluate(other=>{delete probeStats.packs[other];delete probeStats.packDefaultSlots[other];probeStats.packs.New=1;probeStats.packDefaultSlots.New=7;persistCatalogue()},other)
  await page.evaluate(()=>refresh(true));choices=await unique();assert.equal(choices.New,'icon:7')
  await page.evaluate(id=>chooseManagedImage('New',id),id);choices=await unique();assert.equal(choices.New,id)
  await page.evaluate(({other,slot})=>{probeStats.packs[other]=1;probeStats.packDefaultSlots[other]=slot;persistCatalogue()},{other,slot:names.indexOf(other)})
  await page.evaluate(()=>refresh(true));choices=await unique();assert.equal(choices.New,id);assert.notEqual(choices[other],id)
  await page.reload();await load();assert.deepEqual(await unique(),choices)
  // Unknown artwork references from older releases must never create broken URLs.
  await page.evaluate(name=>{
   const saved=JSON.parse(localStorage.getItem('mock:'+PACK_GALLERY_KEY))
   const map=new Map(saved.choices);map.set(name,{id:'builtin:2',manual:true,replacedLegacy:true});saved.choices=[...map]
   localStorage.setItem('mock:'+PACK_GALLERY_KEY,JSON.stringify(saved))
  },names[4])
  await page.reload();await load()
  assert.equal((await unique())[names[4]],'icon:4')
  assert.equal(await page.locator('.pack-card img[src*="mascots/"]').count(),0)
  assert.deepEqual(errors,[])
  console.log('GALLERY_EXHAUSTION_OK: random unused local images, icon overflow, disabled occupied local images, renamed-image conflict, restored duplicate correction and re-add persistence')
 }finally{await ctx.close();await browser.close()}
}
main().catch(e=>{console.error(e);process.exitCode=1})
