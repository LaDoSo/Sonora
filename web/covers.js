'use strict'
// Unknown or obsolete bundled-art settings use the lightweight icon view.
const artMode=()=>prefs.art==='pack'?'pack':'icon'
const artCache=new Map(),artQueue=new Map(),artBusy=new Set(),nativeArtOwners=new Map()
function uniqueNativeArt(src,pack){
 if(!src||!pack||typeof galleryEnabled==='undefined'||!galleryEnabled||!packGallery.active.has(pack))return src
 // Native artwork is optional. Identical encoded artwork must not appear
 // on two packs even when the old "original pack artwork" mode is enabled.
 const token=hash(src)+':'+src.length,owner=nativeArtOwners.get(token)
 for(const [id,data] of galleryImages)if(data===src&&galleryOwner(packGallery,id,pack))return ''
 if(owner&&owner!==pack&&packGallery.active.has(owner))return ''
 nativeArtOwners.set(token,pack);return src
}
let artTimer=0,artJobs=0,artCacheGen=0
const packCoverKey=pack=>'pack-cover:'+pack
const genreCoverKey=genre=>'genre-cover:'+genre
let packCoverIndex=new Set(),packCoverIndexJob=Promise.resolve()
const packCoverData=new Map(),packCoverReads=new Map()
let genreCoverIndex=new Set(),genreCoverIndexJob=Promise.resolve()
const genreCoverData=new Map(),genreCoverReads=new Map()
const validCoverDataUrl=data=>typeof data==='string'&&/^data:image\/(?:jpeg|webp|png);base64,[A-Za-z0-9+/]+=*$/.test(data)&&data.length<1400000
const genrePalette=['#ae8aff','#5ac7eb','#ff97b4','#ffb67f','#84a2ff','#f4c76f','#59dbc7']
const genreIcons=['audio-lines','disc-3','sparkles','mic-vocal','keyboard-music','drum','guitar','piano']
function assignCovers(counts,defaults){
 return syncPackGallery(defaults)
}
function initPackCoverIndex(value){
 packCoverIndex=new Set(Array.isArray(value)?value.filter(x=>typeof x==='string'&&x.length>0&&x.length<1024):[])
}
function initGenreCoverIndex(value){
 genreCoverIndex=new Set(Array.isArray(value)?value.filter(x=>typeof x==='string'&&x.length>0&&x.length<1024):[])
}
function customCover(name,genre){
 return genre?{index:genreCoverIndex,data:genreCoverData,reads:genreCoverReads,key:genreCoverKey(name),repaint:repaintGenreCover}:
  {index:packCoverIndex,data:packCoverData,reads:packCoverReads,key:packCoverKey(name),repaint:repaintPackCover}
}
function loadCustomCover(name,genre){
 const {index,data,reads,key,repaint}=customCover(name,genre)
 if(data.has(name))return Promise.resolve(data.get(name))
 if(!index.has(name))return Promise.resolve(null)
 if(reads.has(name))return reads.get(name)
 const job=read(key).then(value=>{
  if(reads.get(name)!==job)return data.get(name)??null
  const src=validCoverDataUrl(value)?value:null
  data.set(name,src);repaint(name);return src
 },e=>{
  if(reads.get(name)!==job)return data.get(name)??null
  // Draw a default now, without caching a transient failure forever.
  console.warn('封面读取失败',e);data.set(name,null)
  try{repaint(name)}finally{data.delete(name)}
  return null
 }).finally(()=>{if(reads.get(name)===job)reads.delete(name)})
 reads.set(name,job);return job
}
const loadPackCover=pack=>loadCustomCover(pack,false),loadGenreCover=genre=>loadCustomCover(genre,true)
// Queue both the image and its index mutation. The next save must check the
// index after any previous removal, never against an in-flight snapshot.
function writeCustomCover(name,src,genre,from){
 const job=(genre?genreCoverIndexJob:packCoverIndexJob).catch(()=>{}).then(async()=>{
  const {index,data,reads,key,repaint}=customCover(name,genre),add=src!==null
  if(from&&(index.has(name)||!index.has(from)||data.get(from)!==src))return
  if(add&&!validCoverDataUrl(src))throw Error('图片格式无效，请重新选择')
  await save(key,src);reads.delete(name)
  if(!add){data.set(name,null);repaint(name)}
  if(index.has(name)!==add){
   const next=new Set(index);if(add)next.add(name);else next.delete(name)
   try{await save(genre?'genreCoverIndex':'packCoverIndex',[...next])}
   catch(e){if(add)await save(key,null);throw e}
   if(add)index.add(name);else index.delete(name)
  }
  if(add){data.set(name,src);repaint(name)}
  syncCoverEditor(name,genre,index.has(name))
 })
 if(genre)genreCoverIndexJob=job;else packCoverIndexJob=job
 return job
}
const savePackCover=(name,data,identity,nameHint)=>typeof galleryEnabled!=='undefined'&&galleryEnabled?saveManagedUpload(name,data,identity,nameHint):writeCustomCover(name,data,false)
const resetPackCover=name=>typeof galleryEnabled!=='undefined'&&galleryEnabled?restoreManagedImage(name):writeCustomCover(name,null,false)
const saveGenreCover=(name,data)=>writeCustomCover(name,data,true),resetGenreCover=name=>writeCustomCover(name,null,true)
// Reading base64 from the host is expensive even with img loading=lazy.
// Observe newly inserted cards, including the horizontally scrolling genre strip.
const pendingCovers=new Set()
let coverFrame=0,visibleReads=0
const coverObserver=typeof IntersectionObserver==='undefined'?null:new IntersectionObserver(entries=>{
 for(const {target,isIntersecting} of entries){
  if(isIntersecting&&target.isConnected)pendingCovers.add(target);else pendingCovers.delete(target)
 }
 pumpCustomCovers()
},{rootMargin:'120px'})
function observeCover(name,genre){
 if(!coverObserver){loadCustomCover(name,genre).catch(fail);return ''}
 if(!coverFrame)coverFrame=requestAnimationFrame(()=>{
  coverFrame=0
  for(const el of $$('[data-cover-wait]')){delete el.dataset.coverWait;coverObserver.observe(el)}
 })
 return ' data-cover-wait'
}
function pumpCustomCovers(){
 for(const el of pendingCovers){
  if(visibleReads>=3)break
  pendingCovers.delete(el);coverObserver.unobserve(el)
  if(!el.isConnected)continue
  const genre=el.dataset.genreCard!==undefined,name=genre?el.dataset.genreCard:el.dataset.coverPack
  const {data,reads}=customCover(name,genre)
  if(data.has(name)||reads.has(name))continue
  visibleReads++
  loadCustomCover(name,genre).catch(fail).finally(()=>{visibleReads--;pumpCustomCovers()})
 }
}
function resetArtCache(){
 artCacheGen++
 artCache.clear();artQueue.clear();artBusy.clear();nativeArtOwners.clear()
 if(artTimer){clearTimeout(artTimer);artTimer=0}
}
async function migratePackCover(oldPack,newPack){
 if(typeof galleryEnabled!=='undefined'&&galleryEnabled){
  try{if(await migrateManagedImage(oldPack,newPack))return}
  catch(e){toast('目录已重新定位，但图库封面迁移暂未保存：'+(e?.message||String(e)),true);return}
  if(packGallery.active.has(oldPack))return
 }
 if(!oldPack||!newPack||oldPack===newPack||!packCoverIndex.has(oldPack)||packCoverIndex.has(newPack))return
 const data=await loadPackCover(oldPack)
 if(typeof data==='string'){
  try{await writeCustomCover(newPack,data,false,oldPack)}
  catch{toast('采样目录已移动，未能复制封面，可稍后重新设置',true)}
 }else if(packCoverIndex.has(oldPack))toast('采样目录已移动，未能读取旧封面，可稍后重新设置',true)
}
function repaintPackCover(pack){
 for(const el of $$('[data-cover-pack]'))if(el.dataset.coverPack===pack){
  const props={pack,path:el.dataset.coverPath||'',category:el.dataset.coverCategory||''}
  const cls=el.dataset.coverCls||el.className.split(/\s+/).filter(c=>c&&c!=='tile').join(' ')||'cover'
  el.insertAdjacentHTML('beforebegin',cover(props,cls));el.remove()
 }
}
function repaintGenreCover(genre){
 for(const el of $$('[data-genre-card]'))if(el.dataset.genreCard===genre){
  const idx=+el.dataset.genreIdx||0,count=+el.dataset.genreCount||0
  const tpl=document.createElement('template');tpl.innerHTML=genreCard(genre,idx,count)
  const before=$('.genre',el),after=$('.genre',tpl.content)
  before.className=after.className;before.firstElementChild.replaceWith(after.firstElementChild)
 }
}
function genrePreviewMarkup(genre,idx=0){
 const src=genreCoverData.get(genre)
 const col=genrePalette[idx%genrePalette.length]
 return `<span class="tile coverPreviewArt" style="--tile:${col}">${src?`<img draggable="false" alt="" src="${E(src)}">`:ic(genreIcons[idx%genreIcons.length],48)}</span>`
}
let coverEditorPack='',coverEditorKind='pack',coverEditorIdx=0,pendingPackCover=null,coverEditorBitmap=null,coverEditorName='',coverCropPos=.5,coverEditGeneration=0,coverSaving=false,coverCropRaf=0
function releaseCoverBitmap(){if(coverCropRaf){cancelAnimationFrame(coverCropRaf);coverCropRaf=0}if(coverEditorBitmap){try{coverEditorBitmap.close()}catch{}coverEditorBitmap=null}}
async function openCoverEditor(kind,name,idx=0){
 if(!name)return
 const notice=$('#toast');if(notice&&!notice.classList.contains('err'))notice.hidden=true
 const isGenre=kind==='genre',{index,data}=customCover(name,isGenre)
 const managed=!isGenre&&typeof galleryChoice==='function'?galleryChoice(name):null
 const has=managed?.manual||(!managed?.replacedLegacy&&(index.has(name)||typeof data.get(name)==='string'))
 const preview=isGenre?genrePreviewMarkup(name,idx):cover(name,'coverPreviewArt')
 modal(isGenre?'更换曲风封面':'更换采样包封面',`<div class="packCoverEditor"><p>为「${E(name)}」选择一张图片。封面会按方形裁切并保存在 Sonora 本地，原图之后移动也不影响显示。</p><div id="packCoverPreview" data-a="pickPackCover" title="点击选择图片">${preview}</div><label id="coverCropWrap" class="coverCropRow" hidden><span id="coverCropLabel">裁切位置</span><input id="coverCropPos" type="range" min="0" max="1" step="0.01" value="0.5"></label><button class="btn" data-a="pickPackCover">${ic('image',16)}选择图片</button><input id="packCoverInput" type="file" accept="image/png,image/jpeg,image/webp,image/bmp,image/gif" hidden><small id="packCoverFileHint">支持 PNG、JPG、WebP、BMP、GIF，单张不超过 20 MB</small>${typeof galleryEnabled!=='undefined'&&galleryEnabled?galleryEditorMarkup():''}</div>`,`${txtBtn('resetPackCover','rotate-ccw','恢复默认','',has?'':'hidden')}${txtBtn('dismiss','','取消')}${txtBtn('savePackCover','check','保存封面','primary','disabled')}`,520)
 coverEditorKind=kind;coverEditorPack=name;coverEditorIdx=idx;pendingPackCover=null;coverEditorName='';coverCropPos=.5
 if(typeof galleryEnabled!=='undefined'){galleryPage=0;pendingGalleryId='';pendingPackCoverIdentity=null;renderGalleryPicker()}
 const token=++coverEditGeneration
 if(index.has(name)&&!data.has(name)&&!managed?.replacedLegacy){
  await loadCustomCover(name,isGenre)
  if(isGenre&&token===coverEditGeneration&&$('#packCoverPreview'))showPackCoverPreview(null,$('#packCoverFileHint').textContent)
 }
}
function editPackCover(pack){return openCoverEditor('pack',pack,0)}
function editGenreCover(genre,idx){
 if(idx==null){
  const el=$$('[data-genre-card]').find(x=>x.dataset.genreCard===genre)
  idx=el?+el.dataset.genreIdx||0:0
 }
 return openCoverEditor('genre',genre,idx)
}
function renderBitmapCover(bitmap,pos=.5){
 const side=Math.min(bitmap.width,bitmap.height)
 const x=bitmap.width>side?(bitmap.width-side)*clamp(pos):0
 const y=bitmap.height>side?(bitmap.height-side)*clamp(pos):0
 const canvas=document.createElement('canvas')
 canvas.width=512;canvas.height=512
 const ctx=canvas.getContext('2d');if(!ctx)throw Error('图片处理失败，请重试')
 ctx.imageSmoothingEnabled=true;ctx.imageSmoothingQuality='high'
 ctx.drawImage(bitmap,x,y,side,side,0,0,512,512)
 let data=canvas.toDataURL('image/webp',.9)
 if(!data.startsWith('data:image/webp;')){
  const fb=document.createElement('canvas');fb.width=512;fb.height=512
  const fctx=fb.getContext('2d',{alpha:false});if(!fctx)throw Error('图片处理失败，请重试')
  fctx.fillStyle='#181622';fctx.fillRect(0,0,512,512);fctx.drawImage(bitmap,x,y,side,side,0,0,512,512)
  data=fb.toDataURL('image/jpeg',.88)
 }
 if(data.length>=1400000)throw Error('处理后的图片仍然过大，请换一张图片')
 return data
}
async function decodePackCover(file){
 if(!file)throw Error('没有选择图片')
 if(file.size>20*1024*1024)throw Error('图片超过 20 MB，请选择较小的文件')
 if(file.type&&!file.type.startsWith('image/'))throw Error('请选择图片文件')
 let bitmap
 try{bitmap=await createImageBitmap(file)}catch{throw Error('无法读取这张图片，请尝试 PNG、JPG 或 WebP')}
 if(bitmap.width>8192||bitmap.height>8192||bitmap.width*bitmap.height>16000000){bitmap.close();throw Error('图片尺寸过大，请选择不超过 1600 万像素的图片')}
 return bitmap
}
function flushCoverCrop(){
 if(coverCropRaf){cancelAnimationFrame(coverCropRaf);coverCropRaf=0}
 if(!coverEditorBitmap)return
 const data=renderBitmapCover(coverEditorBitmap,coverCropPos)
 pendingPackCover=data;showPackCoverPreview(data,coverEditorName+' · 方形预览')
}
function updateCoverCrop(pos){
 if(!coverEditorBitmap)return
 coverCropPos=clamp(+pos)
 if(coverCropRaf)return
 coverCropRaf=requestAnimationFrame(()=>{
  coverCropRaf=0
  try{flushCoverCrop()}catch(e){fail(e)}
 })
}
function showPackCoverPreview(data,name='已就绪，可保存封面'){
 const preview=$('#packCoverPreview'),hint=$('#packCoverFileHint');if(!preview||!hint)return
 if(data){
  const existing=$('.coverPreviewImage',preview)
  if(existing)existing.src=data
  else preview.innerHTML=`<img class="coverPreviewImage" src="${E(data)}" alt="封面预览">`
 }else{
  preview.innerHTML=coverEditorKind==='genre'?genrePreviewMarkup(coverEditorPack,coverEditorIdx):cover(coverEditorPack,'coverPreviewArt')
 }
 hint.textContent=name
}
function cancelPackCoverEditor(){releaseCoverBitmap();coverEditorPack='';coverEditorKind='pack';coverEditorIdx=0;coverEditorName='';coverCropPos=.5;pendingPackCover=null;if(typeof galleryEnabled!=='undefined'){pendingGalleryId='';pendingPackCoverIdentity=null}coverEditGeneration++;coverSaving=false}
function pickPackCover(){if(coverSaving)return;const input=$('#packCoverInput');if(input)input.click()}
async function handlePackCoverFile(input){
 if(coverSaving||!coverEditorPack||input!==$('#packCoverInput'))return
 const file=input.files?.[0];if(!file)return
 const token=++coverEditGeneration,picker=$('#modal [data-a="pickPackCover"]'),saveButton=$('#modal [data-a="savePackCover"]'),hint=$('#packCoverFileHint'),cropWrap=$('#coverCropWrap'),cropInput=$('#coverCropPos'),cropLabel=$('#coverCropLabel')
 releaseCoverBitmap();pendingPackCover=null;if(typeof galleryEnabled!=='undefined'){pendingGalleryId='';pendingPackCoverIdentity=null}if(saveButton)saveButton.disabled=true;if(cropWrap)cropWrap.hidden=true;if(hint)hint.textContent='正在处理图片…';if(picker)picker.disabled=true
 let bitmap
 try{
  bitmap=await decodePackCover(file)
  const identity=coverEditorKind==='pack'&&typeof galleryEnabled!=='undefined'&&galleryEnabled?await galleryFileIdentity(file,bitmap):null
  if(token!==coverEditGeneration||!$('#packCoverPreview')){bitmap.close();return}
  if(typeof galleryEnabled!=='undefined')pendingPackCoverIdentity=identity
  const tall=bitmap.height>bitmap.width,wide=bitmap.width>bitmap.height
  coverCropPos=tall?.18:.5
  const data=renderBitmapCover(bitmap,coverCropPos)
  coverEditorBitmap=bitmap;coverEditorName=file.name;pendingPackCover=data
  showPackCoverPreview(data,file.name+' · 方形预览')
  if(cropWrap&&cropInput){
   cropWrap.hidden=!(tall||wide)
   if(cropLabel)cropLabel.textContent=tall?'上下裁切':'左右裁切'
   cropInput.value=String(coverCropPos);if(typeof rangeFill==='function')rangeFill(cropInput)
  }
  if(saveButton)saveButton.disabled=false
  if(typeof renderGalleryPicker==='function')renderGalleryPicker()
 }catch(e){
  if(bitmap&&bitmap!==coverEditorBitmap)bitmap.close()
  if(token!==coverEditGeneration)return
  releaseCoverBitmap();pendingPackCover=null;showPackCoverPreview(null,e.message);throw e
 }finally{if(token===coverEditGeneration){input.value='';if(picker)picker.disabled=false}}
}
// The previous dialog may have closed during a write. Only update a
// matching editor and keep any new crop or in-progress selection intact.
function syncCoverEditor(name,genre,has){
 if(name!==coverEditorPack||genre!==(coverEditorKind==='genre'))return
 const reset=$('#modal [data-a="resetPackCover"]'),preview=$('#packCoverPreview')
 if(!reset||!preview)return
 reset.hidden=!has
 if(genre&&!pendingPackCover&&!preview.disabled)showPackCoverPreview(null,$('#packCoverFileHint').textContent)
}
function setCoverSaving(active){
 coverSaving=active
 for(const el of $$('.packCoverEditor [data-a],#packCoverInput,#packGalleryInput,#coverCropPos,#modal [data-a="resetPackCover"]'))el.disabled=active
 if(!active&&typeof renderGalleryPicker==='function')renderGalleryPicker()
 $('#modal [data-a="savePackCover"]').disabled=active||!pendingPackCover
 $('.dialog-buttons [data-a="dismiss"]').textContent=active?'关闭':'取消'
}
async function submitCover(reset){
 if(coverSaving||!coverEditorPack)return
 if(!reset&&coverCropRaf)flushCoverCrop()
 if(!reset&&!pendingPackCover)return toast('先选择一张图片',true)
 const kind=coverEditorKind,name=coverEditorPack,data=reset?null:pendingPackCover,token=++coverEditGeneration
 const galleryId=typeof pendingGalleryId==='undefined'?'':pendingGalleryId,identity=typeof pendingPackCoverIdentity==='undefined'?null:pendingPackCoverIdentity,nameHint=coverEditorName
 const hint=$('#packCoverFileHint'),previous=hint.textContent
 setCoverSaving(true);hint.textContent='正在保存，关闭后仍会继续'
 try{
  if(kind==='genre')await writeCustomCover(name,data,true)
  else if(reset)await resetPackCover(name)
  else if(galleryId)await chooseManagedImage(name,galleryId)
  else await savePackCover(name,data,identity,nameHint)
  if(token===coverEditGeneration){cancelPackCoverEditor();dismiss()}
  toast(reset?'已恢复默认封面':kind==='genre'?'曲风封面已更新':'采样包封面已更新')
 }catch(e){
  if(token===coverEditGeneration){setCoverSaving(false);hint.textContent=previous}
  throw e
 }
}
function commitPackCover(){return submitCover(false)}
function restorePackCover(){return submitCover(true)}
function genreCard(g,i,count){
 const manual=genreCoverData.get(g),pending=manual===undefined&&genreCoverIndex.has(g)
 const wait=pending?observeCover(g,true):''
 const c=genrePalette[i%genrePalette.length],src=manual
 const art=src?`<span class="artFrame" aria-hidden="true"><img class="customArt" src="${E(src)}" alt="" draggable="false" loading="lazy" decoding="async"></span>`:ic(genreIcons[i%genreIcons.length],52)
 return `<div class="genre-card"${wait} data-genre-card="${E(g)}" data-genre-idx="${i}" data-genre-count="${count}"><button class="genre ${src?'withPic':''}" data-a="style" data-v="${E(g)}" style="--gc:${c}">${art}<b>${E(g)}</b><span>${num(count)} 个采样</span></button><button class="genreEdit" data-a="editGenreCover" data-v="${E(g)}" title="更换「${E(g)}」封面" aria-label="更换「${E(g)}」封面">${ic('image',14)}</button></div>`
}
const artKey=(pack,path)=>{
 const file=(path||'').replaceAll('/','\\')
 return pack+'|'+file.slice(0,Math.max(0,file.lastIndexOf('\\')))
}
function cover(c,cl='cover'){
 const {pack='',path,category=''}=typeof c==='string'?{pack:c}:c,code=hash(pack||path),key=artKey(pack,path)
 const managed=pack&&typeof galleryChoice==='function'?galleryChoice(pack):null,legacy=!managed?.replacedLegacy
 const manual=pack&&legacy?packCoverData.get(pack):undefined,pending=!!pack&&legacy&&manual===undefined&&packCoverIndex.has(pack)
 const wait=pending?observeCover(pack,false):''
 const selected=!pending&&typeof manual!=='string'&&managed?.manual?managedPackSource(pack):''
 const src=typeof manual==='string'?manual:pending?'':managed?.manual?selected:artMode()==='pack'&&uniqueNativeArt(artCache.get(key),pack)
 const lookup=!src&&!pending&&!managed?.manual&&artMode()==='pack'&&!artCache.has(key)
 if(lookup&&!artBusy.has(key)){
  artQueue.set(key,{path,pack});if(!artTimer)artTimer=setTimeout(drawCovers,65)
 }
 const col=category?color(category):genrePalette[code%genrePalette.length]
 return `<span class="tile ${cl}"${wait} data-cover-pack="${E(pack)}" data-cover-path="${E(path||'')}" data-cover-category="${E(category)}" data-cover-cls="${E(cl)}" ${lookup?`data-art="${E(key)}"`:''} style="--tile:${col}">${src?`<img draggable="false" alt="" loading="lazy" decoding="async" src="${E(src)}">`:ic(icons[cats[category]]||'disc-3',22)}</span>`
}
async function drawCovers(){
 artTimer=0;if(artJobs>=2||!artQueue.size)return
 if(artMode()!=='pack'){artQueue.clear();return}
 const gen=artCacheGen
 const els=$$('[data-art]'),live=new Set(els.map(el=>el.dataset.art))
 for(const k of artQueue.keys())if(!live.has(k))artQueue.delete(k)
 if(!artQueue.size)return
 const shown=els.filter(el=>{let rect=el.getBoundingClientRect();return rect.bottom>-90&&rect.top<innerHeight+150&&rect.width}).map(el=>el.dataset.art)
 const batch=Array.from(new Set(shown)).filter(k=>artQueue.has(k)).slice(0,16)
 if(!batch.length)return
 let items=batch.map(k=>artQueue.get(k));batch.forEach(k=>{artBusy.add(k);artQueue.delete(k)});artJobs++
 try{
  let needed=items.filter(t=>!t.path);if(needed.length){let paths=await rpc('packpaths',{names:needed.map(t=>t.pack)});needed.forEach((t,i)=>t.path=paths[i])}
  if(gen!==artCacheGen||artMode()!=='pack')return
  let results=await rpc('$covers',{items})
  if(gen!==artCacheGen||artMode()!=='pack')return
  batch.forEach((k,i)=>{artCache.set(k,uniqueNativeArt(results[i],items[i].pack));if(artCache.size>420)artCache.delete(artCache.keys().next().value)})
  for(let el of $$('[data-art]'))if(artCache.has(el.dataset.art)){
   let src=artCache.get(el.dataset.art);if(src){let img=new Image();img.alt='';img.draggable=false;img.src=src;el.replaceChildren(img)}delete el.dataset.art
  }
 }catch(e){console.warn(e.message)}finally{artJobs--;if(gen===artCacheGen)batch.forEach(k=>artBusy.delete(k));if(artQueue.size&&!artTimer)artTimer=setTimeout(drawCovers,60)}
}
window.addEventListener('scroll',()=>{if(artQueue.size&&!artTimer)artTimer=setTimeout(drawCovers,85)},{capture:true,passive:true})
