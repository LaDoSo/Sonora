'use strict'
// Only images a user explicitly imports live in this local catalog.
const PACK_GALLERY_KEY='packImageGalleryV1'
const galleryDataKey=id=>'pack-gallery-image:'+id
const validGalleryHash=s=>typeof s==='string'&&/^[a-f0-9]{64}$/.test(s)
let galleryEnabled=false,packGallery={entries:new Map(),choices:new Map(),active:new Map(),moves:new Map()}
let galleryNeedsSave=false,gallerySaveError='',galleryLastAttempt=0
function galleryPendingMessage(){
 return galleryNeedsSave?'图库图片分配尚未保存，当前运行中的分配仍保持不重复。请恢复磁盘可用空间或写入权限后刷新重试。'+(gallerySaveError?' · '+gallerySaveError:''):''
}
let galleryJob=Promise.resolve(),galleryReadJob=Promise.resolve()
const galleryImages=new Map(),galleryReads=new Map()
const galleryRecords=s=>[...s.entries.values()]
const galleryRecord=(s,id)=>s.entries.get(id)
function defaultChoice(slot,replacedLegacy=false){
 return {id:'icon:'+slot,manual:false,replacedLegacy}
}
function initPackGallery(value){
 const entries=new Map(),choices=new Map(),active=new Map(),moves=new Map()
 if(value&&value.version===1){
  const sourceHashes=new Set(),pixelHashes=new Set(),renderHashes=new Set()
  for(const entry of Array.isArray(value.entries)?value.entries:[]){
   if(!entry||typeof entry.id!=='string'||!/^user:[a-f0-9]{64}$/.test(entry.id)||!validGalleryHash(entry.sourceHash)||!validGalleryHash(entry.pixelHash)||!validGalleryHash(entry.renderHash))continue
   if(entries.has(entry.id)||sourceHashes.has(entry.sourceHash)||pixelHashes.has(entry.pixelHash)||renderHashes.has(entry.renderHash))continue
   entries.set(entry.id,{id:entry.id,name:typeof entry.name==='string'?entry.name.slice(0,160):'本地图片',sourceHash:entry.sourceHash,pixelHash:entry.pixelHash,renderHash:entry.renderHash})
   sourceHashes.add(entry.sourceHash);pixelHashes.add(entry.pixelHash);renderHashes.add(entry.renderHash)
  }
  for(const row of Array.isArray(value.choices)?value.choices:[]){
   if(!Array.isArray(row)||typeof row[0]!=='string'||!row[0]||row[0].length>1024||!row[1]||typeof row[1].id!=='string')continue
   choices.set(row[0],{id:row[1].id,manual:row[1].manual===true,replacedLegacy:row[1].replacedLegacy===true})
  }
  for(const row of Array.isArray(value.active)?value.active:[]){
   if(Array.isArray(row)&&typeof row[0]==='string'&&Number.isSafeInteger(row[1])&&row[1]>=0)active.set(row[0],row[1])
  }
  for(const row of Array.isArray(value.moves)?value.moves:[]){
   if(Array.isArray(row)&&row.length===2&&row.every(x=>typeof x==='string'&&x&&x.length<=1024)&&row[0]!==row[1])moves.set(row[0],row[1])
  }
 }
 packGallery={entries,choices,active,moves};galleryNeedsSave=false;gallerySaveError='';galleryLastAttempt=0
}
const galleryChoice=pack=>galleryEnabled&&packGallery.active.has(pack)?packGallery.choices.get(pack):null
function galleryOwner(s,id,except=''){
 for(const [name] of s.active)if(name!==except&&s.choices.get(name)?.id===id)return name
 return ''
}
function galleryState(s){
 return {version:1,entries:[...s.entries.values()],choices:[...s.choices],active:[...s.active],moves:[...s.moves]}
}
function cloneGallery(s){return {entries:new Map(s.entries),choices:new Map(s.choices),active:new Map(s.active),moves:new Map(s.moves)}}
function galleryAction(fn,{automatic=false}={}){
 const job=galleryJob.catch(()=>{}).then(async()=>{
  const next=cloneGallery(packGallery),prior=packGallery
  const result=await fn(next)
  const changed=JSON.stringify(galleryState(prior))!==JSON.stringify(galleryState(next))
  if(changed||galleryNeedsSave){
   // Do not retry unchanged automatic assignments continuously while the
   // disk is full. Explicit edits and close/retry requests remain strict.
   if(!changed&&automatic&&Date.now()-galleryLastAttempt<1500)return result
   galleryLastAttempt=Date.now()
   try{
    await save(PACK_GALLERY_KEY,galleryState(next))
    galleryNeedsSave=false;gallerySaveError=''
   }catch(e){
    if(!automatic)throw e
    const first=!galleryNeedsSave
    galleryNeedsSave=true;gallerySaveError=e?.message||String(e)
    if(first)toast(galleryPendingMessage(),true,6500)
   }
   packGallery=next
   const names=new Set($$('[data-cover-pack]').map(el=>el.dataset.coverPack))
   for(const name of names){
    const a=prior.choices.get(name),b=next.choices.get(name)
    if(a?.id!==b?.id||a?.manual!==b?.manual||a?.replacedLegacy!==b?.replacedLegacy)repaintPackCover(name)
   }
   // A gallery choice takes precedence over native artwork with identical
   // bytes. Redraw only currently displayed packs in the optional old mode.
   if(artMode()==='pack'){
    const visible=new Set($$('[data-cover-pack]').map(el=>el.dataset.coverPack))
    for(const name of visible)if(next.active.has(name))repaintPackCover(name)
   }
   if(typeof renderGalleryPicker==='function')renderGalleryPicker()
  }
  return result
 })
 galleryJob=job
 return job
}
function syncPackGallery(defaults){
 if(!defaults||typeof defaults!=='object')return Promise.resolve()
 galleryEnabled=true
 const incoming=new Map(Object.entries(defaults).filter(([n,i])=>n&&Number.isSafeInteger(i)&&i>=0).sort((a,b)=>a[1]-b[1]))
 return galleryAction(async s=>{
  // Retained manual choices win over re-added packs. Other slots show icons.
  // Never assign a user's private image to another pack without a selection.
  const used=new Set()
  for(const retained of [true,false])for(const [name,slot] of incoming){
   if(s.active.has(name)!==retained)continue
   const old=s.choices.get(name)
   if(old?.manual&&s.entries.has(old.id)&&!used.has(old.id)){
    used.add(old.id)
   }else{
    s.choices.set(name,defaultChoice(slot,old?.replacedLegacy===true))
   }
  }
  s.active=incoming
  // A committed relocation may temporarily have failed its catalogue refresh.
  // Resolve deferred manual-cover moves once both active identities are known.
  for(const [oldPack,newPack] of s.moves){
   if(!incoming.has(newPack))continue
   const old=s.choices.get(oldPack),current=s.choices.get(newPack)
   if(!incoming.has(oldPack)&&old?.manual&&!current?.manual&&galleryRecord(s,old.id)&&!galleryOwner(s,old.id,newPack))
    s.choices.set(newPack,{...old,replacedLegacy:true})
   s.moves.delete(oldPack)
  }
 },{automatic:true})
}
function loadGalleryImage(id){
 if(galleryImages.has(id))return Promise.resolve(galleryImages.get(id))
 if(galleryReads.has(id))return galleryReads.get(id)
 if(!packGallery.entries.has(id))return Promise.resolve(null)
 const job=galleryReadJob.catch(()=>{}).then(()=>read(galleryDataKey(id))).then(value=>{
  const data=validCoverDataUrl(value)?value:null
  if(data)galleryImages.set(id,data)
  else galleryImages.set(id,null)
  for(const [name] of packGallery.active)if(packGallery.choices.get(name)?.id===id)repaintPackCover(name)
  renderGalleryPicker();return data
 }).catch(e=>{console.warn('图库图片读取失败',e);galleryImages.set(id,null);return null}).finally(()=>galleryReads.delete(id))
 galleryReads.set(id,job);galleryReadJob=job
 return job
}
function gallerySource(id){
 if(!packGallery.entries.has(id))return ''
 if(galleryImages.has(id))return galleryImages.get(id)||''
 if(galleryEnabled)loadGalleryImage(id)
 return ''
}
function managedPackSource(pack){
 const choice=galleryChoice(pack)
 return choice?.manual?gallerySource(choice.id):''
}
async function shaGallery(bytes){
 const digest=await crypto.subtle.digest('SHA-256',bytes)
 return Array.from(new Uint8Array(digest),x=>x.toString(16).padStart(2,'0')).join('')
}
async function pixelGallery(bitmap){
 // A canonical small RGBA thumbnail detects identical decoded content even
 // when the source filename/metadata changes. Original file SHA is separate.
 const scale=Math.min(1,128/Math.max(bitmap.width,bitmap.height))
 const canvas=document.createElement('canvas');canvas.width=Math.max(1,Math.round(bitmap.width*scale));canvas.height=Math.max(1,Math.round(bitmap.height*scale))
 const ctx=canvas.getContext('2d',{willReadFrequently:true});if(!ctx)throw Error('无法计算图片指纹')
 ctx.imageSmoothingEnabled=true;ctx.imageSmoothingQuality='high';ctx.drawImage(bitmap,0,0,canvas.width,canvas.height)
 const rgba=ctx.getImageData(0,0,canvas.width,canvas.height).data,bytes=new Uint8Array(8+rgba.length)
 new DataView(bytes.buffer).setUint32(0,canvas.width);new DataView(bytes.buffer).setUint32(4,canvas.height);bytes.set(rgba,8)
 return shaGallery(bytes)
}
async function galleryFileIdentity(file,bitmap){
 return {sourceHash:await shaGallery(await file.arrayBuffer()),pixelHash:await pixelGallery(bitmap)}
}
async function galleryDataIdentity(data,identity){
 if(!validCoverDataUrl(data))throw Error('图片格式无效，请重新选择')
 let sourceHash=identity?.sourceHash,pixelHash=identity?.pixelHash
 if(!validGalleryHash(sourceHash)||!validGalleryHash(pixelHash)){
  const blob=await (await fetch(data)).blob(),bitmap=await createImageBitmap(blob)
  try{sourceHash=await shaGallery(await blob.arrayBuffer());pixelHash=await pixelGallery(bitmap)}finally{bitmap.close()}
 }
 return {sourceHash,pixelHash,renderHash:await shaGallery(new TextEncoder().encode(data))}
}
const matchingGallery=(s,id)=>galleryRecords(s).find(r=>r.sourceHash===id.sourceHash||r.pixelHash&&r.pixelHash===id.pixelHash||r.renderHash&&r.renderHash===id.renderHash)
function requireFree(s,id,pack){
 if(!s.active.has(pack))throw Error('采样包已移除，请重新添加后修改封面')
 const owner=galleryOwner(s,id,pack)
 if(owner)throw Error('这张图片已被「'+owner+'」使用，请先更换该采样包的封面')
}
async function storeGalleryResource(s,data,identity,name,pack=''){
 const existing=matchingGallery(s,identity)
 if(existing){
  if(pack)requireFree(s,existing.id,pack)
  // Re-cropping an existing unoccupied/own image is allowed. A bare gallery
  // import never overwrites an existing resource (including another pack).
  if(pack&&s.entries.has(existing.id)){
   const entry={...s.entries.get(existing.id),renderHash:identity.renderHash}
   await save(galleryDataKey(existing.id),data);s.entries.set(existing.id,entry);galleryImages.set(existing.id,data)
  }
  return {id:existing.id,known:true}
 }
 const id='user:'+identity.sourceHash
 if(pack)requireFree(s,id,pack)
 const entry={id,name:String(name||'本地图片').slice(0,160),...identity}
 await save(galleryDataKey(id),data);s.entries.set(id,entry);galleryImages.set(id,data)
 return {id,known:false}
}
async function saveManagedUpload(pack,data,identity=null,name='本地图片'){
 const info=await galleryDataIdentity(data,identity)
 return galleryAction(async s=>{
  const resource=await storeGalleryResource(s,data,info,name,pack)
  requireFree(s,resource.id,pack)
  s.choices.set(pack,{id:resource.id,manual:true,replacedLegacy:true})
  return resource
 }).then(result=>{repaintPackCover(pack);syncCoverEditor(pack,false,true);renderGalleryPicker();return result})
}
function chooseManagedImage(pack,id){
 return galleryAction(async s=>{
  if(!galleryRecord(s,id))throw Error('找不到这张图库图片')
  requireFree(s,id,pack)
  s.choices.set(pack,{id,manual:true,replacedLegacy:true})
 }).then(()=>{syncCoverEditor(pack,false,true);renderGalleryPicker()})
}
function restoreManagedImage(pack){
 return galleryAction(async s=>{
  if(!s.active.has(pack))throw Error('采样包已移除')
  s.choices.set(pack,defaultChoice(s.active.get(pack),true))
 }).then(()=>{syncCoverEditor(pack,false,false);renderGalleryPicker()})
}
function importGalleryImage(data,identity,name){
 return galleryDataIdentity(data,identity).then(info=>galleryAction(s=>storeGalleryResource(s,data,info,name))).then(result=>{renderGalleryPicker();return result})
}
function migrateManagedImage(oldPack,newPack){
 if(!galleryEnabled||oldPack===newPack)return Promise.resolve(false)
 return galleryAction(async s=>{
  const old=s.choices.get(oldPack),current=s.choices.get(newPack)
  if(!old?.manual||!galleryRecord(s,old.id))return false
  if(!s.active.has(newPack)){
   s.moves.set(oldPack,newPack)
   return true
  }
  if(s.active.has(oldPack)||current?.manual||galleryOwner(s,old.id,newPack))return false
  s.choices.set(newPack,{...old,replacedLegacy:true});return true
 },{automatic:true})
}
// A compact, paged local library. Imported resources are read from the local
// index lazily and another pack's resource is visibly disabled, never stolen.
let galleryPage=0,pendingGalleryId='',pendingPackCoverIdentity=null
const GALLERY_PAGE_SIZE=12
function galleryEditorMarkup(){
 return '<section class="packGallery"><header><b>图片库</b><span>只保存在本机</span><button class="btn galleryImport" data-a="randomGallery">随机换一张</button><button class="btn galleryImport" data-a="importGallery">+'+' 加入图库</button></header><input id="packGalleryInput" type="file" accept="image/png,image/jpeg,image/webp,image/bmp,image/gif" hidden><small id="packGallerySaveStatus" class="warning" hidden></small><input id="gallerySearch" type="search" placeholder="搜索本地图片名称" autocomplete="off"><div id="packGalleryGrid"></div><div id="packGalleryPages"></div></section>'
}
function renderGalleryPicker(){
 if(!galleryEnabled||!coverEditorPack)return
 const grid=$('#packGalleryGrid'),pages=$('#packGalleryPages');if(!grid||!pages)return
 const status=$('#packGallerySaveStatus')
 if(status){status.hidden=!galleryNeedsSave;status.textContent=galleryPendingMessage()}
 const search=$('#gallerySearch')
 if(search)search.oninput=()=>{galleryPage=0;renderGalleryPicker()}
 const term=search?.value.trim().toLowerCase()
 const records=galleryRecords(packGallery).filter(r=>!term||r.name.toLowerCase().includes(term)),count=Math.max(1,Math.ceil(records.length/GALLERY_PAGE_SIZE))
 galleryPage=Math.max(0,Math.min(count-1,galleryPage))
 grid.innerHTML=records.slice(galleryPage*GALLERY_PAGE_SIZE,(galleryPage+1)*GALLERY_PAGE_SIZE).map(item=>{
  const owner=coverEditorKind==='pack'&&galleryOwner(packGallery,item.id,coverEditorPack),src=gallerySource(item.id),selected=(pendingGalleryId||currentGalleryId())===item.id
  const hint=owner?'已用于 '+owner:selected?'当前选择':'可使用'
  return '<button class="galleryItem'+(selected?' selected':'')+'" data-a="pickGalleryCover" data-v="'+E(item.id)+'" '+(owner||coverSaving?'disabled':'')+' title="'+E(item.name+' · '+hint)+'" aria-label="'+E(item.name+' · '+hint)+'">'+(src?'<img src="'+E(src)+'" loading="lazy" alt="">':ic('image',22))+'<b>'+E(item.name)+'</b><small>'+E(hint)+'</small></button>'
 }).join('')||(term?'<small>没有匹配的图片</small>':'<small>加入自己的图片后，即可在这里选取或随机更换。</small>')
 pages.innerHTML=count>1?'<button class="btn" data-a="galleryPage" data-v="-1" '+(!galleryPage?'disabled':'')+'>上一页</button><span>'+(galleryPage+1)+' / '+count+'</span><button class="btn" data-a="galleryPage" data-v="1" '+(galleryPage===count-1?'disabled':'')+'>下一页</button>':''
}
function changeGalleryPage(step){galleryPage+=step;renderGalleryPicker()}
function currentGalleryId(){
 if(coverEditorKind!=='genre')return galleryChoice(coverEditorPack)?.id
 const current=genreCoverData.get(coverEditorPack)
 if(current)for(const [id,src] of galleryImages)if(src===current)return id
}
function randomGalleryCover(){
 if(coverSaving||!coverEditorPack)return
 const search=$('#gallerySearch');if(search)search.value=''
 const used=new Set([pendingGalleryId,currentGalleryId()])
 for(const name of packGallery.active.keys())used.add(packGallery.choices.get(name)?.id)
 const genres=new Set(genreCoverData.values())
 const pool=[...packGallery.entries.keys()].filter(id=>!used.has(id)&&!genres.has(galleryImages.get(id)))
 const id=pool[Math.floor(Math.random()*pool.length)]
 if(!id)return toast('暂无其他空闲图片，可导入新图片或恢复默认')
 galleryPage=Math.floor(galleryRecords(packGallery).findIndex(x=>x.id===id)/GALLERY_PAGE_SIZE)
 return pickGalleryCover(id)
}
async function pickGalleryCover(id){
 if(coverSaving||!coverEditorPack)return
 const item=galleryRecord(packGallery,id);if(!item)return toast('找不到这张图库图片',true)
 const owner=coverEditorKind==='pack'&&galleryOwner(packGallery,id,coverEditorPack);if(owner)return toast('这张图片已被「'+owner+'」使用',true)
 const token=++coverEditGeneration
 releaseCoverBitmap();pendingGalleryId='';pendingPackCoverIdentity=null;pendingPackCover=null
 const wrap=$('#coverCropWrap');if(wrap)wrap.hidden=true
 const src=await loadGalleryImage(id)
 if(token!==coverEditGeneration||!coverEditorPack)return
 if(!src){showPackCoverPreview(null,'图库图片无法读取');return}
 pendingGalleryId=id;pendingPackCover=src;showPackCoverPreview(src,item.name+' · 图库图片')
 const saveButton=$('#modal [data-a="savePackCover"]');if(saveButton)saveButton.disabled=false
 renderGalleryPicker()
}
function pickGalleryFile(){if(!coverSaving)$('#packGalleryInput')?.click()}
async function handleGalleryFile(input){
 if(coverSaving||!coverEditorPack||input!==$('#packGalleryInput'))return
 const file=input.files?.[0];if(!file)return
 const token=coverEditGeneration;let bitmap
 try{
  bitmap=await decodePackCover(file)
  const identity=await galleryFileIdentity(file,bitmap)
  const data=renderBitmapCover(bitmap,bitmap.height>bitmap.width?.18:.5)
  const result=await importGalleryImage(data,identity,file.name)
  if(token===coverEditGeneration){$('#gallerySearch').value='';galleryPage=Math.floor(galleryRecords(packGallery).findIndex(x=>x.id===result.id)/GALLERY_PAGE_SIZE);renderGalleryPicker()}
  if(token===coverEditGeneration)toast(result.known?'这张图片已在本地图库，不会重复导入':'已加入本地图库，仍可选择任意未占用图片')
 }finally{bitmap?.close();input.value=''}
}
