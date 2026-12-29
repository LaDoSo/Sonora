'use strict'
const path=require('node:path'),fs=require('node:fs'),assert=require('node:assert/strict')
const {chromium}=require(process.env.PLAYWRIGHT_CORE||'playwright-core')
const web=path.resolve(process.argv[2]||'web'),origin='https://sonora-unit.invalid/'
const names=['Z House Collection','B Future Bass Collection','A Techno Collection','Q Dubstep Collection','X Trap Collection','N Neutral Audio','C Pop Collection']
const genres=['House','Future Bass','Techno','Dubstep','Trap','','Pop']
async function main(){
 const browser=await chromium.launch({channel:'msedge',headless:true,args:['--mute-audio','--disable-background-networking']})
 const ctx=await browser.newContext({viewport:{width:1300,height:860},serviceWorkers:'block'})
 const errors=[]
 try{
  await ctx.route('**/*',r=>{
   const u=new URL(r.request().url()),f=path.resolve(web,decodeURIComponent(u.pathname.slice(1)||'index.html'))
   if(u.protocol==='data:'||u.protocol==='blob:')return r.continue()
   if(u.origin+'/'!==origin||!f.startsWith(web+path.sep)||!fs.existsSync(f)){errors.push('unexpected request '+u.href);return r.abort()}
   return r.fulfill({path:f})
  })
  await ctx.addInitScript(({names,genres})=>{
   const packs=Object.fromEntries(names.map((n,i)=>[n,1+(i*3)%7])), packDefaultSlots=Object.fromEntries(names.map((n,i)=>[n,i])),packStyles=Object.fromEntries(names.map((n,i)=>[n,genres[i]?[genres[i]]:[]]))
   window.probeStats=JSON.parse(localStorage.getItem('catalogue')||'null')||{total:25,roots:[],categories:{},styles:Object.fromEntries(genres.filter(Boolean).map(s=>[s,1])),genres:genres.filter(Boolean),packs,packDefaultSlots,packStyles,tags:{},fav:0}
   window.persistCatalogue=()=>localStorage.setItem('catalogue',JSON.stringify(probeStats))
   const target=new EventTarget();window.chrome=window.chrome||{};window.chrome.webview=target
   target.postMessage=async q=>{
    let result
    if(q.op==='read'){const value=localStorage.getItem('mock:'+q.k);result=value?JSON.parse(value):null}
    else if(q.op==='save'){localStorage.setItem('mock:'+q.k,JSON.stringify(q.v));result=true}
    else if(q.op==='stats')result=window.probeStats
    else if(q.op==='query')result={items:[],total:0,offset:0}
    else if(q.op==='packpaths')result=q.names.map(n=>'X:/Mock/'+n+'/hit.wav')
    else if(q.op==='$covers')result=q.items.map(()=>null)
    else if(q.op==='recommend')result={items:[],total:0,matched:0,compatibleCount:0,hints:[]}
    else if(q.op==='scan')result=[]
    else result=true
    setTimeout(()=>target.dispatchEvent(new MessageEvent('message',{data:{id:q.id,ok:true,result}})),0)
   }
   window.paintFile=(color,name)=>{
    const cv=document.createElement('canvas');cv.width=40;cv.height=40;const c=cv.getContext('2d');c.fillStyle=color;c.fillRect(0,0,40,40)
    const data=cv.toDataURL('image/png'),b=Uint8Array.from(atob(data.split(',')[1]),x=>x.charCodeAt(0))
    return new File([b],name,{type:'image/png'})
   }
   window.selectInput=(input,file)=>{const dt=new DataTransfer();dt.items.add(file);input.files=dt.files}
  },{names,genres})
  const page=await ctx.newPage()
  page.on('pageerror',e=>errors.push(e.message))
  const cards=()=>page.evaluate(()=>Array.from(document.querySelectorAll('.pack-card .pack')).map(n=>[n.dataset.v,n.querySelector('img')?.getAttribute('src')]))
  const choices=()=>page.evaluate(()=>Object.fromEntries([...packGallery.active.keys()].map(n=>[n,packGallery.choices.get(n).id])))
  const distinct=async()=>{const c=await choices(),ids=Object.values(c);assert.equal(new Set(ids).size,ids.length);const sources=(await cards()).map(x=>x[1]).filter(Boolean);assert.equal(new Set(sources).size,sources.length);return c}
  const open=async pack=>page.evaluate(n=>editPackCover(n),pack)
  const close=async()=>page.evaluate(()=>{cancelPackCoverEditor();dismiss()})
  const galleryButton=async id=>page.evaluate(id=>{const node=[...document.querySelectorAll('.galleryItem')].find(n=>n.dataset.v===id);return node?{disabled:node.disabled,title:node.title}:null},id)
  const upload=async(pack,color,filename)=>page.evaluate(async({pack,color,filename})=>{
   await editPackCover(pack);const input=$('#packCoverInput');selectInput(input,paintFile(color,filename));await handlePackCoverFile(input)
   try{await commitPackCover();return {ok:true}}catch(e){return {ok:false,error:e.message}}
  },{pack,color,filename})
  const importOnly=async(color,name)=>page.evaluate(async({color,name})=>{const input=$('#packGalleryInput');selectInput(input,paintFile(color,name));await handleGalleryFile(input)}, {color,name})
  const choose=async(pack,id)=>{await open(pack);await page.evaluate(async id=>{await pickGalleryCover(id);await commitPackCover()},id)}
  const refresh=async()=>page.evaluate(()=>refresh(true))
  const reload=async()=>{await page.reload();await page.waitForFunction(()=>typeof ready!=='undefined'&&ready);await page.evaluate(()=>navigate('packs'))}
  await page.goto(origin);await page.waitForFunction(()=>typeof ready!=='undefined'&&ready)
  await page.evaluate(()=>navigate('packs'))
  assert.equal((await cards()).filter(([,src])=>src).length,0)
  assert.equal(await page.evaluate(()=>artMode()),'icon')
  assert.equal(await page.evaluate(()=>document.querySelectorAll('.pack-card .pack .tile svg').length),names.length)
  assert.deepEqual((await cards()).map(v=>v[0]),names)
  const initialChoices=await distinct()
  const native=await page.evaluate(names=>{const src='data:image/png;base64,fixture';return [uniqueNativeArt(src,names[0]),uniqueNativeArt(src,names[1])]},names)
  assert.equal(native[0],'data:image/png;base64,fixture');assert.equal(native[1],'')

  await page.waitForFunction(()=>Array.from(document.querySelectorAll('.pack-card img')).every(i=>i.complete&&i.naturalWidth>0))
  await page.evaluate(()=>{sort='name';renderPacks()})
  assert.deepEqual(await choices(),initialChoices);assert.notDeepEqual((await cards()).map(v=>v[0]),names)
  await reload();assert.deepEqual(await choices(),initialChoices)
  await open(names[5])
  assert.equal(await page.locator('.galleryItem').count(),0)
  await close()
  assert.equal((await upload(names[0],'red','first.png')).ok,true)
  let c=await distinct(),userA=c[names[0]]
  assert.match(userA,/^user:/)
  await open(names[5]);assert.equal((await galleryButton(userA)).disabled,true)
  await importOnly('orange','unassigned.png')
  const orange=await page.evaluate(()=>[...packGallery.entries.values()].find(item=>item.name==='unassigned.png').id)
  assert.equal((await galleryButton(orange)).disabled,false);await close()
  await choose(names[5],orange);c=await distinct();assert.equal(c[names[5]],orange)
  const conflict=await upload(names[6],'red','same-image-different-name.png')
  assert.equal(conflict.ok,false);assert.match(conflict.error,/已被.*使用/)
  assert.equal((await choices())[names[6]],initialChoices[names[6]])
  await close()
  await open(names[6]);await importOnly('lime','second.png')
  const userB=await page.evaluate(()=>[...packGallery.entries.values()].find(item=>item.name==='second.png').id)
  assert.ok(userB);assert.equal((await galleryButton(userB)).disabled,false)
  const oldSize=await page.evaluate(()=>packGallery.entries.size);await importOnly('lime','same-second.png')
  assert.equal(await page.evaluate(()=>packGallery.entries.size),oldSize)
  await page.evaluate(async id=>{await pickGalleryCover(id);await commitPackCover()},userB)
  c=await distinct();assert.equal(c[names[6]],userB)
  assert.equal((await upload(names[0],'blue','third.png')).ok,true)
  c=await distinct();assert.notEqual(c[names[0]],userA)
  await choose(names[6],userA);c=await distinct();assert.equal(c[names[6]],userA)
  // Removing the sixth pack releases its manual resource. A new eighth
  // pack may take it; the removed pack must never steal it back on re-add.
  const eighth='Y Unknown Eighth'
  await page.evaluate(({removed,eighth})=>{delete probeStats.packs[removed];delete probeStats.packDefaultSlots[removed];probeStats.packs[eighth]=2;probeStats.packDefaultSlots[eighth]=7;persistCatalogue()},{removed:names[5],eighth})
  await refresh();c=await distinct();assert.equal(c[eighth],'icon:7')
  await choose(eighth,orange);c=await distinct();assert.equal(c[eighth],orange)
  await page.evaluate(removed=>{probeStats.packs[removed]=1;probeStats.packDefaultSlots[removed]=5;persistCatalogue()},names[5]);await refresh()
  c=await distinct();assert.equal(c[eighth],orange);assert.notEqual(c[names[5]],orange)
  await page.evaluate(name=>resetPackCover(name),names[0]);c=await distinct();assert.equal(c[eighth],orange);assert.notEqual(c[names[0]],orange)
  const stable=c
  await reload();assert.deepEqual(await distinct(),stable)
  const state=await page.evaluate(()=>({entries:packGallery.entries.size,active:packGallery.active.size}))
  assert.equal(state.entries,4);assert.equal(state.active,8)
  // Actual known style metadata remains independent of image choices.
  const report=await page.evaluate(({names,genres})=>{
   recommendations=()=>Promise.resolve()
   const track=i=>newTrack({id:i+1,name:'Fixture '+i,path:'X:/Mock/'+names[i]+'/hit.wav',pack:names[i],category:'drums',kind:'shot',styles:[],wave:[],duration:.01})
   const t=names.map((_,i)=>track(i)),result=t.map(row=>trackPackStyle(row))
   view='studio';document.querySelector('#library').hidden=true;document.querySelector('#studio').hidden=false
   mix=defaultMix();mix.list=[t[1]];syncAutomaticReference();enterStudio(()=>true)
   return {result,style:mix.style,auto:$('#refGenre').selectedOptions[0].textContent,subtitle:trackSubtitle(t[1])}
  },{names,genres})
  assert.deepEqual(report.result,genres);assert.equal(report.style,'Future Bass');assert.match(report.auto,/Future Bass/);assert.match(report.subtitle,/Future Bass/)
  await page.selectOption('#refGenre','__sonora_more_styles__')
  await page.locator('[data-a="chooseReference"][data-v="Trap"]').click();await page.waitForFunction(()=>mix.style==='Trap'&&mix.styleAuto===false)
  await page.evaluate(()=>{mix.list=[];syncAutomaticReference()});assert.equal(await page.evaluate(()=>mix.style),'Trap')
  await page.evaluate(first=>{mix.list=[newTrack({id:1,name:'Fixture',path:'X:/Mock/x.wav',pack:first,category:'drums',kind:'shot',styles:[],wave:[],duration:.01})]},names[0])
  await page.selectOption('#refGenre','__sonora_auto_pack_style__');await page.waitForFunction(()=>mix.style==='House'&&mix.styleAuto===true)
  assert.deepEqual(errors,[])
  console.log('PACK_GALLERY_BROWSER_OK: no bundled pictures, icons and local uploads, persistent ordering, gallery import/select/disable, duplicate filename/content rejection, release/change/reset/re-add/restart, unchanged style automation')
 }finally{await ctx.close();await browser.close()}
}
main().catch(e=>{console.error(e);process.exitCode=1})
