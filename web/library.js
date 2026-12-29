'use strict'
let stats={roots:[],categories:{},styles:{},tags:{},packs:{},total:0,pending:0,fav:0},progress={},loading=true,prefs={auto:true,genres:true,vol:.72,repeat:false,sync:false,tempo:120},view='all',filters={},sort='rank',seed=0,keyword='',screenName='library'
let ver=0,total=0,rows=new Map(),fetching=new Map(),lastRange='',focusIndex=-1,current=null,detail=null,genreScroll=0,genreDrag=null,genreDragEnd=0,scrollTimer,refreshTimer,searchDelay,statsGen=0,trackCount=0
const PAGE=100,views={all:'全部采样',fav:'我的收藏',recent:'最近试听',packs:'采样包',studio:'工作台',errors:'读取异常'},sorts={rank:'默认排序',latest:'最近添加',name:'名称 A – Z',nameDesc:'名称 Z – A',duration:'时长从短到长',durationDesc:'时长从长到短',bpm:'BPM 从低到高',bpmDesc:'BPM 从高到低'}
let selecting=false,addingPicks=false,listPending=false,pendingStep=null,rowShift=0
// A reload restarts ver, so each document needs its own cancellation scope.
const querySession=globalThis.crypto?.randomUUID?.()??Date.now()+'-'+Math.random()
// An unfavorited sample may still be playing. Remember its former slot,
// separate from focusIndex, until the next explicit selection or filter.
let favoriteGap=-1,favoriteRevision=0,refreshingList=false
const picks=new Map()
function pickTools(){
 if(!selecting)return txtBtn('multi','','多选','pickStart','title="批量拖出原始采样，也可按 Ctrl 单击采样名"')
 const n=picks.size
 return `<div class="pickTools"><button data-a="addPicks" class="btn primary" title="按采样类别自动分组后加入工作台" ${n&&!addingPicks?'':'disabled'}>${ic('plus',16)}${addingPicks?'正在加入':'加入工作台'}${n?' · '+n:''}</button><button data-a="rawHelp" data-drag="selection" class="btn" title="拖出所有已勾选的原始采样" ${n?'':'disabled'}>${ic('grip-vertical',16)}${n?'拖入 FL · '+n+' 个原件':'勾选采样'}</button>${n?btn('emptyPicks','rotate-ccw','清空勾选','',15):''}${btn('multi','x','退出多选并清空勾选','',16)}</div>`
}
function updatePicks(){head();renderRows(true)}
function clearPicks(root){for(const [id,c] of picks)if(root==null||root===c.root)picks.delete(id);updatePicks()}
async function addPicked(){
 if(addingPicks||!picks.size)return
 const selected=new Map(picks)
 addingPicks=true;head()
 try{
  const added=await addClips([...selected.values()],null,true,{picked:true})
  for(const t of added||[])if(mix.list.includes(t)&&!t.error&&selected.get(t.id)===picks.get(t.id))picks.delete(t.id)
  if(!picks.size)selecting=false
 }finally{addingPicks=false;updatePicks()}
}
function togglePick(c){
 if(!c?.path)return
 selecting=true
 if(picks.has(c.id))picks.delete(c.id);else picks.set(c.id,{...c})
 updatePicks()
}
function mountLibrary(){
 $('#app').innerHTML=`<aside class="sidebar"><div class="brand"><div class="brandInner">${logo}<span class="brandByline">by LaDoSo</span></div></div><div id="sideScroll"><div id="nav"></div><div id="locations"></div><div id="sideCats"></div></div><div class="sideFoot"><button data-a="sources" id="indexState"></button>${btn('prefs','settings-2','设置与快捷键')}</div></aside>
 <header class="top"><div class="search">${ic('search',19)}<input id="search" autocomplete="off" spellcheck="false" placeholder="搜索采样名称、风格、乐器或 BPM" maxlength="240"><kbd>Ctrl K</kbd>${btn('cancelSearch','x','清除搜索')}</div><div class="spacer"></div>${btn('skins','palette','切换皮肤','changeSkin',19)}${txtBtn('folders','folder-plus','添加文件夹','add-dir')}<button class="btn primary" data-a="mini" title="打开置顶的组合小窗 · Ctrl M">${ic('panels-top-left',16)}组合小窗<span class="trackCount" hidden></span></button>${windowButtons()}</header>
 <main><section id="library"><div id="tools"></div><div id="cols"></div><div id="scroll"><div id="list"></div></div></section><section id="studio" hidden></section></main><footer id="deck"></footer>`
 $('#scroll').addEventListener('scroll',()=>{closePop();if(!scrollTimer)scrollTimer=requestAnimationFrame(()=>{scrollTimer=0;renderRows()})},{passive:true})
 const input=$('#search')
 input.addEventListener('input',e=>{if(!e.isComposing)searchNow()})
 input.addEventListener('compositionend',searchNow)
 nav();head();deck();$('#list').innerHTML=`<div class="center"><div class="spin"></div>正在读取本地采样库</div>`
}
function searchNow(){
 keyword=$('#search').value;$('.search').classList.toggle('filled',!!keyword);clearTimeout(searchDelay)
 // A new term invalidates even a page reply arriving during the debounce.
 if(view==='studio'){
  invalidateCards();clearTimeout(recTimer);clearTimeout(recIntentTimer);recIntentTimer=0
 }else if(view!=='packs')invalidateList()
 searchDelay=setTimeout(()=>{searchDelay=0;if(view==='studio')browseSearch();else loadList()},155)
}
function nav(){
 if(mini)return
 let navs=[['all','audio-lines'],['fav','heart'],['recent','history'],['packs','library-big'],['studio','panels-top-left']]
 $('#nav').innerHTML=navs.map(([key,id])=>`<button class="sideBtn ${view===key&&!filters.root&&!filters.pack&&!filters.flex?'active':''}" data-a="nav" data-v="${key}">${ic(id,19)}${views[key]}${key==='studio'?'<span class="trackCount" hidden></span>':key==='fav'&&stats.fav?`<small>${num(stats.fav)}</small>`:''}</button>`).join('')
 $('#nav').insertAdjacentHTML('beforeend',`<button class="sideBtn ${filters.flex?'active':''}" data-a="flex" title="已标记可跨风格搭配的声音">${ic('rainbow',19)}跨风格通用<small>${num(stats.flex)}</small></button>`)
 $('#locations').innerHTML=`<div class="sideHeading"><span>本地文件夹</span>${btn('sources','folder-cog','管理文件夹','',16)}${btn('folders','plus','添加文件夹','',17)}</div>`+stats.roots.map(r=>`<button class="sideBtn dir ${filters.root===r.id?'active':''}" data-a="root" data-v="${r.id}" title="${E(r.path)} · ${num(r.count)} 条">${ic(r.online?'folder':'folder-x',17)}<span>${E(leaf(r.path))}</span></button>`).join('')+(!stats.roots.length?txtBtn('folders','folder-plus','添加采样目录','no-dir'):'')
 $('#sideCats').innerHTML=`<div class="sideHeading"><span>声音分类</span>${btn('allcats','layout-grid','全部分类','',15)}</div>`+['drums','bass','synth','vocal','keys','guitar','perc','fx','ambient','strings'].filter(k=>stats.categories[k]).map(k=>`<button class="sideBtn cat ${filters.category===k?'active':''}" data-a="cat" data-v="${k}"><i style="color:${color(k)}">${ic(icons[cats[k]]||'music',17)}</i>${cats[k]}<small>${num(stats.categories[k])}</small></button>`).join('')
 updateStatus();counter()
}
function counter(){if(!mini)$$('.trackCount').forEach(e=>{e.hidden=!trackCount;e.textContent=trackCount})}
function updateStatus(){
 if(mini)return
 let p=progress,s=stats,sc=p.scanning??s.scanning,running=p.working??s.working
 let t=sc?'正在扫描':running?(p.paused?'分析已暂停':'正在分析'):'本地采样库',sub=sc?(p.seen?num(p.seen)+' 条':'读取目录…'):running&&p.total?num(p.done)+' / '+num(p.total):num(s.total)+' 个采样'
 $('#indexState').innerHTML=`<i class="statusDot ${running||sc?'busy':''}"></i><span>${t}<small>${sub}</small></span>`
 if($('#progress'))$('#progress').textContent=t+' · '+sub
 if($('#pause'))$('#pause').textContent=p.paused?'继续分析':'暂停分析'
}
async function refresh(relist=false){
 let token=++statsGen,d=await rpc('stats');if(statsGen!==token)return;stats=d;await assignCovers(d.packs,d.packDefaultSlots);if(statsGen!==token)return;loading=false
 let stale=false
 if(filters.pack&&!d.packs[filters.pack]){delete filters.pack;stale=true}
 if(filters.root&&!d.roots.some(r=>r.id===filters.root)){delete filters.root;stale=true}
 if(mix.styleAuto===false&&mix.style&&(d.total||!mix.list.length)&&!d.scanning&&!d.working&&!(d.styles[mix.style]>0)&&!mix.list.some(t=>trackPackStyle(t)===mix.style)){
  mix.styleAuto=true;delete mix.autoSourceStyle
 }
 if(filters.style&&!d.styles[filters.style]){delete filters.style;stale=true}
 nav();if(relist||stale||view==='packs')await loadList();else head();if($('#sources'))sources();if(typeof syncAutomaticReference==='function'&&syncAutomaticReference()){save('mix',snapshot()).catch(()=>{});if(view==='studio')updateArrangement()}if(view==='studio')studioOptions()
}
function navTitle(){return filters.flex?'跨风格通用':filters.pack||leaf(stats.roots.find(r=>filters.root===r.id)?.path||'')||views[view]}
function head(){
 if(view==='studio'||mini)return
 const packs=view==='packs',s=stats.styles,active=Object.keys(filters).some(k=>!['kind','pack','root'].includes(k)),title=navTitle()
 const pool=inferredStyles(Infinity)
 const cards=pool.length&&prefs.genres&&!packs&&view==='all'&&!keyword&&!filters.flex&&!filters.pack&&!filters.category&&!filters.style&&!filters.tag&&!filters.key&&!filters.root&&!filters.lo&&!filters.hi
 genreDrag=null
 $('#tools').innerHTML=`<div class="titleRow">${filters.pack?btn('backPacks','arrow-left','返回采样包')+`<button class="packHeadCover" data-a="editPackCover" data-v="${E(filters.pack)}" title="更换「${E(filters.pack)}」封面" aria-label="更换「${E(filters.pack)}」封面">${cover(filters.pack,'packHeadArt')}<span class="packHeadBadge" aria-hidden="true">${ic('image',12)}</span></button>`:''}<h1 title="${E(title)}">${E(title)}</h1><span id="found">${loading?'':num(total)}</span><div class="spacer"></div>${packs?'':`${pickTools()}<div class="segments">${[['','全部'],['loop','循环'],['shot','单次']].map(([t,label])=>`<button data-a="kind" data-v="${t}" class="${(filters.kind||'')===t?'on':''}">${label}</button>`).join('')}</div>`}${view==='recent'?btn('clearHistory','trash-2','清空最近试听'):''}${view==='all'&&!keyword&&!Object.keys(filters).length&&pool.length>0?btn('toggleGenres',prefs.genres?'panel-top-close':'panel-top-open',prefs.genres?'收起风格卡片':'展开风格卡片','',17):''}</div>
 ${cards?`<div class="genresWrap"><button class="genreNav prevGenre" data-a="slideGenre" data-v="-1" title="向左滑动风格" aria-label="向左滑动风格" hidden>${ic('chevron-left',16)}</button><div class="genresTrack" id="genresTrack" style="--num:${Math.min(5,pool.length)}">${pool.map((g,i)=>genreCard(g,i,s[g])).join('')}</div><button class="genreNav nextGenre" data-a="slideGenre" data-v="1" title="向右滑动风格" aria-label="向右滑动风格" hidden>${ic('chevron-right',16)}</button></div>`:''}
 ${!packs?`<div class="filters">${[['style','disc-3','音乐风格',filters.style],['category','layers','类别',cats[filters.category]],['tag','tag','音色标签',filters.tag],['bpm','gauge','BPM',filters.lo||filters.hi?`${filters.lo||0}–${filters.hi||400} BPM`:''],['key','music-2','调性',filters.key],['more','sliders-horizontal','更多',filters.channels||filters.ext||filters.min||filters.max?'更多筛选':'']].map(([k,id,label,val])=>`<button class="filter ${val?'applied':''}" title="${E(val||label)}" data-a="filter" data-v="${k}">${ic(id,15)}<span>${E(val||label)}</span>${ic('chevron-down',13)}</button>`).join('')}${active?btn('reset','rotate-ccw','重置筛选','reset',16):''}<div class="spacer"></div>${btn('shuffle','shuffle','随机换一批','shuffle '+(seed?'lit':''),17)}<button data-a="sort" class="sort" title="排序">${ic('arrow-down-wide-narrow',16)}<span>${sorts[sort]}</span></button></div>`:''}`
 if(cards)initGenreSlider()
 $('#cols').hidden=packs;$('#cols').className='grid';$('#cols').innerHTML=`<i></i><button data-a="order" data-v="name">采样名称 ${orderIcon('name')}</button><span>波形</span><span>分类</span><button data-a="order" data-v="duration">时长 ${orderIcon('duration')}</button><span>调性</span><button data-a="order" data-v="bpm">BPM ${orderIcon('bpm')}</button><span class="right">操作</span>`
}
let genreWheelTarget=0,genreWheelRaf=0,genreWheelLast=0,genreNavRaf=0
function stopGenreWheel(){if(genreWheelRaf){cancelAnimationFrame(genreWheelRaf);genreWheelRaf=0}}
function updateGenreNav(){
 const track=$('#genresTrack');if(!track)return
 genreScroll=track.scrollLeft
 const max=Math.max(0,track.scrollWidth-track.clientWidth)
 const prev=$('.prevGenre'),next=$('.nextGenre')
 const hidePrev=track.scrollLeft<=2,hideNext=max<=2||track.scrollLeft>=max-2
 if(prev&&prev.hidden!==hidePrev)prev.hidden=hidePrev
 if(next&&next.hidden!==hideNext)next.hidden=hideNext
}
function scheduleGenreNav(){if(!genreNavRaf)genreNavRaf=requestAnimationFrame(()=>{genreNavRaf=0;updateGenreNav()})}
function slideGenre(dir){
 const track=$('#genresTrack');if(!track)return
 stopGenreWheel()
 const step=Math.max(240,Math.round(track.clientWidth*.82))
 track.scrollBy({left:dir*step,behavior:'smooth'})
}
function endGenreDrag(e){
 const g=genreDrag;if(!g||e&&e.pointerId!==g.id)return
 genreDrag=null;g.track.classList.remove('grabbing')
 if(g.moved)genreDragEnd=Date.now()
}
// A release outside the strip can precede the movement threshold for capture.
document.addEventListener('pointerup',endGenreDrag)
document.addEventListener('pointercancel',endGenreDrag)
window.addEventListener('blur',()=>endGenreDrag())
function initGenreSlider(){
 const track=$('#genresTrack');if(!track)return
 stopGenreWheel()
 if(genreScroll)track.scrollLeft=genreScroll
 updateGenreNav()
 requestAnimationFrame(updateGenreNav)
 track.addEventListener('scroll',scheduleGenreNav,{passive:true})
 track.addEventListener('wheel',e=>{
  if(Math.abs(e.deltaY)>=Math.abs(e.deltaX)&&e.deltaY){
   e.preventDefault()
   const max=Math.max(0,track.scrollWidth-track.clientWidth)
   const step=e.deltaMode===1?e.deltaY*36:e.deltaMode===2?e.deltaY*track.clientWidth:e.deltaY*1.25
   if(!genreWheelRaf){genreWheelTarget=track.scrollLeft;genreWheelLast=performance.now()}
   genreWheelTarget=clamp(genreWheelTarget+step,0,max)
   const animate=now=>{
    const dt=Math.min(.05,Math.max(.002,(now-genreWheelLast)/1000))
    genreWheelLast=now
    const diff=genreWheelTarget-track.scrollLeft
    if(Math.abs(diff)<.6){track.scrollLeft=genreWheelTarget;genreWheelRaf=0;scheduleGenreNav();return}
    track.scrollLeft+=diff*(1-Math.exp(-dt*18))
    genreWheelRaf=requestAnimationFrame(animate)
   }
   if(!genreWheelRaf)genreWheelRaf=requestAnimationFrame(animate)
  }
 },{passive:false})
 track.addEventListener('pointerdown',e=>{
  if(e.button!==0||e.isPrimary===false||e.target.closest('.genreEdit'))return
  stopGenreWheel()
  genreDragEnd=0;genreDrag={track,id:e.pointerId,x:e.clientX,left:track.scrollLeft,moved:false}
 })
 track.addEventListener('pointermove',e=>{
  if(!genreDrag||e.pointerId!==genreDrag.id)return
  if(!(e.buttons&1))return endGenreDrag(e)
  const dx=e.clientX-genreDrag.x
  if(!genreDrag.moved&&Math.abs(dx)<6)return
  if(!genreDrag.moved){genreDrag.moved=true;track.classList.add('grabbing');try{track.setPointerCapture(e.pointerId)}catch{}}
  track.scrollLeft=genreDrag.left-dx
 })
 track.addEventListener('lostpointercapture',e=>{if(e.target===track)endGenreDrag(e)})
}
function orderIcon(k){return sort.startsWith(k)?ic(sort.endsWith('Desc')?'arrow-down':'arrow-up',12):''}
function clearText(){keyword='';$('#search').value='';$('.search').classList.remove('filled');clearTimeout(searchDelay);searchDelay=0}
let previousLibrary=null
function navigate(to,opts=null,keep=false,openIdeas=null){
 if(view==='studio'&&to==='studio')return openIdeas?.()
 if(to==='studio'){
  const resumable=!listPending&&['all','fav','recent'].includes(view)&&!filters.root&&!filters.pack&&!filters.flex
  if(mix.styleAuto===true){
   if(filters.pack)mix.autoSourcePack=filters.pack
   mix.autoSourceStyle=filters.style||''
  }
  previousLibrary=resumable?{view,filters,seed,sort,keyword,clip:current,index:focusIndex,top:$('#scroll').scrollTop}:null
 }
 const saved=view==='studio'?previousLibrary:null
 if(view==='studio'){leaveStudio();previousLibrary=null}
 // Same sidebar destination, no explicit scope and no other sample chosen.
 // A direct navigate('all') remains an unconditional reset.
 const restore=saved&&to===saved.view&&opts&&!keep&&!Object.keys(opts).length&&sameTune(current,saved.clip)&&sameIndexedClip(current,saved.clip)
 view=to;filters=restore?saved.filters:opts||{};seed=restore?saved.seed:0;sort=restore?saved.sort:'rank'
 if(!keep)clearText()
 if(restore){keyword=saved.keyword;$('#search').value=keyword;$('.search').classList.toggle('filled',!!keyword)}
 $('#library').hidden=to==='studio';$('#studio').hidden=to!=='studio';document.body?.classList?.toggle('in-studio',to==='studio');nav()
 if(to==='studio'){ver++;pendingStep=null;return enterStudio(openIdeas)}
 if(restore){focusIndex=saved.index;$('#scroll').scrollTop=saved.top;return loadList(true)}
 return loadList()
}
function filter(k,v){if(v!==''&&v!=null&&filters[k]!==v)filters[k]=v;else delete filters[k];nav();return loadList()}
function chooseSort(k){sort=k;seed=0;return loadList()}
let cachedRowH=0
function resetRowHeight(){cachedRowH=0}
function height(){return cachedRowH||(cachedRowH=parseInt(getComputedStyle(document.body).getPropertyValue('--rh'))||67)}
function packStyleLabels(pack){
 const byPack=stats.packStyles
 return byPack&&Object.hasOwn(byPack,pack)&&Array.isArray(byPack[pack])?byPack[pack]:[]
}
// Styles come from the files the user indexed. Keep the visible shelf and
// selectors compact so a large library does not turn the first screen into a
// wall of unrelated tags.
const STYLE_SHELF_LIMIT=5
function inferredStyleEntries(limit=STYLE_SHELF_LIMIT){
 const entries=Object.entries(stats.styles||{}).filter(([name,count])=>typeof name==='string'&&name.trim()&&Number(count)>0)
 entries.sort((a,b)=>Number(b[1])-Number(a[1])||a[0].localeCompare(b[0],'zh-CN'))
 return entries.slice(0,Math.max(1,limit))
}
function inferredStyles(limit=STYLE_SHELF_LIMIT){return inferredStyleEntries(limit).map(([name])=>name)}
function renderPacks(){
 let term=keyword.trim().toLowerCase(),packs=Object.keys(stats.packs).filter(v=>v.toLowerCase().includes(term)).sort((a,b)=>{const slots=stats.packDefaultSlots||{};if(sort==='name'||sort==='nameDesc')return (sort==='nameDesc'?-1:1)*a.localeCompare(b);return (Object.hasOwn(slots,a)?slots[a]:Number.MAX_SAFE_INTEGER)-(Object.hasOwn(slots,b)?slots[b]:Number.MAX_SAFE_INTEGER)||stats.packs[b]-stats.packs[a]});total=packs.length;head();let list=$('#list');list.style.height='auto';list.innerHTML=packs.length?`<div class="packs">${packs.map(p=>`<div class="pack-card"><button class="pack" data-a="pack" data-v="${E(p)}" title="${E(p)}">${cover(p,'packArt')}<b>${E(p)}</b><small title="${E(packStyleLabels(p).join(' · '))}">${num(stats.packs[p])} 条采样${packStyleLabels(p)[0]?' · '+E(packStyleLabels(p)[0]):''}</small></button><button class="packEdit" data-a="editPackCover" data-v="${E(p)}" title="更换「${E(p)}」封面" aria-label="更换「${E(p)}」封面">${ic('image',16)}</button></div>`).join('')}</div>`:emptyState()
}
function emptyState(){
 let none=!stats.roots.length
 return `<div class="center"><div class="emptyIcon">${ic(none?'folder-plus':view==='fav'?'heart':view==='recent'?'history':'search-x',36)}</div><h2>${none?'把你的采样带进 Sonora':view==='fav'&&!keyword?'暂时没有符合条件的收藏':view==='recent'&&!keyword?'这里会记录你试听过的声音':stats.scanning?'正在读取目录':'没有找到匹配的采样'}</h2><p>${none?'拖入采样文件夹，或选择本地目录。自动分析音频并保留原文件。':view==='fav'?'点击列表中的爱心即可收藏。':'可以换一个关键词，或清除筛选条件。'}</p>${none?txtBtn('folders','folder-plus','添加文件夹','primary'):txtBtn('clearAll','arrow-left','回到全部采样')}</div>`
}
// WebView caps the scrollable element height. Map only its travel range,
// keeping each rendered row at the normal size even for very large catalogs.
const MAX_LIST_HEIGHT=16000000
function listHeight(){return Math.min(total*height(),MAX_LIST_HEIGHT)+'px'}
function scrollScale(box){
 const full=total*height()
 return full<=MAX_LIST_HEIGHT?1:(full-box.clientHeight)/(MAX_LIST_HEIGHT-box.clientHeight)
}
function invalidateList(keep=false){
 ver++;listPending=true;$('#list').inert=true
 refreshingList=keep
 if(!keep)favoriteGap=-1
 // Detach a pending page wait from the old list while preserving its keys.
 pendingStep=keep&&pendingStep?.id===stepSerial&&pendingStep.valid()?{...pendingStep}:null
}
function rowClip(row){
 if(!row?.isConnected||listPending||view==='studio'||view==='packs')return
 const c=rows.get(+row.dataset.i)
 if(c?.id===+row.dataset.id)return c
}
function cachePage(items,offset){
 items.forEach((c,i)=>{
  rows.set(offset+i,c)
  if(sameIndexedClip(current,c)){focusIndex=offset+i;favoriteGap=-1}
 })
}
async function loadList(keep=false){
 if(mini||view==='studio'||keep&&listPending)return
 clearTimeout(searchDelay);searchDelay=0;invalidateList(keep);fetching=new Map()
 const token=ver,list=$('#list')
 if(!keep)$('#scroll').scrollTop=0
 if(view==='packs'){listPending=list.inert=false;list.style.overflow='';return renderPacks()}
 // A refresh can start on the selected page, validating its position by ID.
 const anchor=focusIndex<0?favoriteGap:focusIndex
 const offset=keep&&anchor>=PAGE?Math.floor(anchor/PAGE)*PAGE:0
 head();let info,revision
 const query={...filters,text:keyword,view,sort,shuffle:seed,limit:PAGE,offset,includeTotal:true,querySession,queryGen:token}
 try{
  // A second favorite write may have landed after this snapshot was taken.
  do{
   revision=favoriteRevision
   info=await rpc('query',query)
  }while(token===ver&&view==='fav'&&!info.cancelled&&revision!==favoriteRevision)
 }
 catch(e){
  if(ver!==token)return
  total=0;rows.clear();focusIndex=-1;pendingStep=null;$('#found').textContent='—'
  list.style.height='100%';list.innerHTML='<div class="center">读取采样失败，请重新搜索或选择分类</div>'
  throw e
 }finally{if(ver===token)listPending=list.inert=false}
 if(ver!==token||info.cancelled)return
 total=info.total;rows.clear();focusIndex=-1;cachePage(info.items,offset);lastRange='';$('#found').textContent=num(total)
 list.style.height=total?listHeight():'100%';list.innerHTML=total?'':emptyState()
 if(!current&&total&&!pendingStep)selectClip(info.items[0],offset)
 renderRows(true)
 if(pendingStep)return applyStep(pendingStep)
}
async function fetchPage(page){
 if(listPending||page<0||page*PAGE>=total||rows.has(page*PAGE))return
 if(fetching.has(page))return fetching.get(page)
 const token=ver,request=rpc('query',{...filters,text:keyword,view,sort,shuffle:seed,limit:PAGE,offset:page*PAGE,querySession,queryGen:token})
  .catch(e=>{if(ver===token)throw e})
 fetching.set(page,request)
 try{
  let res=await request
  if(ver!==token||res.cancelled)return
  cachePage(res.items,page*PAGE)
  if(!res.items.length){total=page*PAGE;$('#list').style.height=listHeight()}
  // The first row marks a cached page. Evict whole pages since the current
  // clip and its index are already retained separately for navigation.
  if(rows.size>1400)for(let i of rows.keys())if(Math.abs(Math.floor(i/PAGE)-page)>5)rows.delete(i)
  lastRange='';renderRows()
 }finally{if(ver===token)fetching.delete(page)}
}
function fetchVisibleRow(i){
 const page=Math.floor(i/PAGE)
 if(!fetching.has(page))fetchPage(page).catch(fail)
}
function rowMarkup(i,c,h){
 let cur=sameTune(current,c),picked=picks.has(c.id),active=cur&&isPlaying(),fav=!!c.fav,bad=c.state===-1,style=c.styles[0]||c.tags[0]||''
 return `<div class="grid row ${cur?'cur':''} ${picked?'picked':''}" data-i="${i}" data-id="${c.id}" data-a="listen" style="top:${h*i-rowShift}px;--cat:${color(c.category)}">
 ${selecting?`<button class="pickBox" data-a="pickRow" aria-pressed="${picked}" title="${picked?'取消勾选':'勾选'} · 点击名称或波形试听">${picked?ic('check',15):''}</button>`:btn('listen',active?'pause':'play',active?'暂停':'试听','roundPlay',14,true)}
 <div class="naming" data-a="listen" data-drag="row" title="${E(c.name)}&#10;${E(c.pack)} · ${picked?'拖出已选的 '+picks.size+' 个原件':'按住拖进宿主，Ctrl 单击多选'}，右键查看详情">${cover(c)}<div><b>${E(c.name)}</b><small>${bad?'无法解析 · 点击详情':E(c.pack)}</small></div></div>
 <div class="rowwav">${c.wave?.length?waveform(c):ic(bad?'file-warning':'ellipsis',17)}</div>
 <div class="type"><button data-a="cat" data-v="${c.category}" title="${E([cats[c.category],style,...c.tags].filter(Boolean).join(' · '))}">${E(cats[c.category]||'其他')}</button></div>
 <span class="time" title="${c.kind==='loop'?'循环':'单次'}">${c.duration!=null?secs(c.duration):'—'}</span><span title="${c.key_source==='offset'?'文件名标有 +50 音分，未参与调性匹配':''}">${E(c.key||'—')}${c.key_source==='offset'?'↑':''}</span><span title="${c.bpm_source==='audio'?'音频估算':'原始速度'}">${c.bpm||'—'}</span>
 <div class="actions">${btn('fav','heart',fav?'取消收藏':'收藏','like '+(fav?'liked':''),17,fav)}${btn('add','plus','加入工作台并打开小窗','',18)}${btn('details','ellipsis','详情与修改','',18)}${btn('grip','grip-vertical','按住拖进宿主','grip',17,false,'data-drag="row"')}</div></div>`
}
function renderRows(force=false){
 if(!total||mini||listPending||['packs','studio'].includes(view))return
 const box=$('#scroll'),list=$('#list'),h=height(),targetH=listHeight()
 if(list.style.height!==targetH)list.style.height=targetH
 // Overscan below the compressed scroll track must not lengthen it.
 const overflow=total*h>MAX_LIST_HEIGHT?'clip':''
 if(list.style.overflow!==overflow)list.style.overflow=overflow
 const top=box.scrollTop,shift=Math.round(top*(scrollScale(box)-1)),y=top+shift
 const a=Math.max(0,Math.floor(y/h)-4),b=Math.min(total,Math.ceil((y+box.clientHeight)/h)+5),key=a+':'+b
 const moved=shift!==rowShift
 if(lastRange===key&&!moved&&!force)return
 lastRange=key;rowShift=shift
 if(!force&&typeof document.createElement==='function'&&list.firstElementChild?.classList?.contains('row')){
  const kept=new Map()
  for(const el of $$('.row',list)){
   const idx=+el.dataset.i
   if(idx<a||idx>=b||!rows.has(idx))el.remove()
   else{if(moved)el.style.top=(h*idx-rowShift)+'px';kept.set(idx,el)}
  }
  let addedHtml='',curMounted=false
  for(let i=a;i<b;i++){
   let c=rows.get(i);if(!c){fetchVisibleRow(i);continue}
   if(!kept.has(i)){addedHtml+=rowMarkup(i,c,h);if(current&&c.id===current.id)curMounted=true}
  }
  if(addedHtml){
   const tpl=document.createElement('template');tpl.innerHTML=addedHtml
   list.append(tpl.content)
  }
  if(curMounted||isPlaying())syncPlay()
  return
 }
 let html=''
 for(let i=a;i<b;i++){
  let c=rows.get(i);if(!c){fetchVisibleRow(i);continue}
  html+=rowMarkup(i,c,h)
 }
 list.innerHTML=html;paintBatch($$('.row',list).map(div=>[$('.wave',div),rows.get(+div.dataset.i)?.wave]));syncPlay()
}
function customFilter(el,k){
 let labels={style:'音乐风格',category:'声音分类',tag:'音色标签',key:'调性 / 主音',bpm:'速度范围',more:'更多筛选'}
 let title=`<h3>${labels[k]}</h3>`
 if(k==='bpm'||k==='more'){
  let field=(title,key,pl)=>`<label>${title}<input type="number" min="0" step="any" placeholder="${pl}" data-field="${key}" value="${filters[key]??''}"></label>`
  pop(el,title+`<div class="fields">${k==='bpm'?field('最低 BPM','lo','20')+field('最高 BPM','hi','400'):field('最短时长 (秒)','min','0')+field('最长时长 (秒)','max','不限')+makeOpts('音频格式','ext',['WAV','AIFF','AIF','MP3','OGG','FLAC','CAF','OPUS','W64','AU','AIFC','RF64','BWF','WAVE','OGA'],filters.ext)+makeOpts('声道','channels',{1:'单声道',2:'立体声'},filters.channels)}</div>${k==='bpm'?`<div class="presets">${[80,100,120,128,140,150,174].map(n=>`<button data-a="quickBpm" data-v="${n}">${n}</button>`).join('')}</div>`:''}<div class="dialog-buttons">${txtBtn('resetRange','','清除','','data-v="'+k+'"')+txtBtn('apply','','应用','primary')}</div>`,306);return
 }
 let list=k==='style'?Object.fromEntries(inferredStyleEntries(Infinity)):k==='tag'?stats.tags:k==='category'?stats.categories:Object.fromEntries(keys.map(v=>[v,0]))
 let html=Object.keys(list).map(v=>`<button class="item ${filters[k]===v?'chosen':''}" data-a="pick" data-k="${k}" data-v="${E(v)}">${k==='category'?E(cats[v]):E(v)}${list[v]?`<small>${num(list[v])}</small>`:''}</button>`).join('')
 pop(el,title+(['style','tag'].includes(k)?`<input id="findOpt" placeholder="搜索${labels[k]}" autocomplete="off">`:'')+`<button class="item ${!filters[k]?'chosen':''}" data-a="pick" data-k="${k}" data-v="">不限</button><div id="options" class="opts ${k==='key'?'pitch':''}">${html}</div>`,k==='key'?296:282)
 let f=$('#findOpt');if(f){
  f.focus()
  const options=$$('#options button')
  const more=document.createElement('button');more.className='item';more.textContent='显示其余 '+(options.length-STYLE_SHELF_LIMIT)+' 种风格'
  if(k==='style'&&options.length>STYLE_SHELF_LIMIT)$('#options').append(more)
  const search=(all=false)=>{
   const term=f.value.trim().toLowerCase()
   options.forEach((b,i)=>b.hidden=term?!b.dataset.v.toLowerCase().includes(term):!all&&k==='style'&&i>=STYLE_SHELF_LIMIT)
   more.hidden=!!term||all
  }
  more.onclick=()=>search(true);f.oninput=()=>search();search()
 }
}
function rangeApply(el,clear){
 let next={...filters};for(let i of $$('#pop [data-field]')){let v=i.value.trim(),k=i.dataset.field;if(clear||!v)delete next[k];else next[k]=v}
 if((next.lo&&next.hi&&+next.lo>+next.hi)||(next.min&&next.max&&+next.min>+next.max))return toast('最小值不能超过最大值',true)
 if(['lo','hi','min','max'].some(k=>next[k]&&(!isFinite(+next[k])||+next[k]<0)))return toast('请输入有效的正数',true)
 filters=next;closePop();loadList()
}
function sources(){
 const lines=stats.roots.map(r=>`<div class="dirLine" data-root="${r.id}"><div>${ic(r.online?'folder':'folder-x',20)}<div><b>${E(r.path)}</b><small>${num(r.count)} 条 · ${r.online?(r.scanned?new Date(r.scanned*1000).toLocaleString('zh-CN'):'扫描中'):'离线，记录已保留'} ${E(r.warning)}</small></div></div><span>${btn('rescan','refresh-cw','更新此文件夹','',17)}${btn('moveSource','folder-symlink','重新定位文件夹','',17)}${btn('delSource','trash-2','移除索引','',17)}</span></div>`).join('')
 modal('文件夹管理',`<div id="sources"><p>可以添加多个目录。更换盘符后，用文件夹箭头重新定位到新目录，保留原有收藏和修改记录。</p>${lines}<div class="statusBar"><b id="progress"></b>${progress.working||stats.working?'<button id="pause" data-a="pause"></button>':''}${stats.errors?txtBtn('badList','circle-alert',num(stats.errors)+' 条异常','link'):''}</div><small class="path">索引与导出目录　${E(stats.directory)}</small></div>`,txtBtn('rescanAll','refresh-cw','更新全部')+txtBtn('folders','folder-plus','添加文件夹','primary'),664);updateStatus()
}
async function scan(paths,root){
 if(paths?.length===0)return
 if(!root&&!paths&&!stats.roots.length)return addFolder()
 const prior=new Set(Object.keys(stats.packs||{}))
 toast('正在读取采样目录…');let msg=await rpc(root?'relocate':'scan',root?{root,path:paths[0]}:{paths})
 if(typeof resetArtCache==='function')resetArtCache()
 const warnings=[]
 const summary=Array.isArray(msg)?msg.join('\n'):String(msg||'')
 try{await refresh(true)}
 catch(e){
  toast((summary||'目录操作已完成')+'\n目录索引操作已提交，但界面刷新未完成：'+(e?.message||String(e))+'。请刷新采样库。',true,6500)
  return
 }
 // An empty workbench follows the newly indexed pack even when the user
 // enters it directly from the sidebar. Never change a manual genre or
 // replace the reference evidence of tracks already on the rack.
 const slots=stats.packDefaultSlots||{},added=Object.keys(stats.packs||{}).filter(p=>!prior.has(p))
 if(added.length&&!mix.list.length){
  const last=added.reduce((a,b)=>(Object.hasOwn(slots,b)?slots[b]:-1)>=(Object.hasOwn(slots,a)?slots[a]:-1)?b:a,'')
  if(last&&last!==mix.autoSourcePack){
   mix.autoSourcePack=last;delete mix.autoSourceStyle
   const changed=syncAutomaticReference()
   try{await save('mix',snapshot())}
   catch(e){warnings.push('目录已更新，但工作台参考曲风暂未保存：'+(e?.message||String(e)))}
   if(view==='studio'){studioOptions();if(changed)updateArrangement()}
  }
 }
 if(typeof galleryNeedsSave!=='undefined'&&galleryNeedsSave)warnings.push(galleryPendingMessage())
 toast([summary||'目录已更新',...warnings].join('\n'),warnings.length>0||summary.includes('后续扫描未完成'),5200)
}
async function addFolder(){let dirs=await rpc('$folders');if(dirs.length){if(view==='packs'||view==='errors')navigate('all');return scan(dirs)}}
function settings(){
 modal('偏好设置',`<div class="themeTitle"><h3>外观</h3><span>主窗口与组合小窗同步</span></div>${skinPicker()}<div class="optionsList"><label><span>缩略图</span><select id="artMode">${selectOpts({icon:'简洁图标',pack:'采样包原封面'},artMode())}</select></label>${[['auto','用 ↑ ↓ 选择时自动试听'],['genres','在全部采样上方显示曲风卡片'],['repeat','循环播放单条采样'],['sync','按播放器目标 BPM 试听循环']].map(([k,name])=>`<label><span>${name}</span><input type="checkbox" data-pref="${k}" ${prefs[k]?'checked':''}></label>`).join('')}</div><h3>键盘快捷键</h3><div class="shortcuts">${[['Ctrl K','搜索'],['Space','播放或暂停'],['↑ ↓','上、下一条'],['F','收藏 / 取消'],['A','加入工作台'],['Ctrl M','打开组合小窗'],['← →','跳转试听位置'],['Esc','关闭弹层']].map(([k,name])=>`<span><kbd>${k}</kbd>${name}</span>`).join('')}</div><p>按名称、分类、曲风组合搜索，如 House 鼓组 128bpm。可用双引号指定完整词组，或用 -vocal 排除人声。标签来自文件和目录名称及音频估算，点击条目右侧的 ··· 可修改。</p><small>Sonora 1.1　·　离线本地版　·　Windows x64</small>`,txtBtn('sources','folder-cog','文件夹管理')+txtBtn('dismiss','check','完成','primary'))
}
const sourceNames={audio:'音频估算',user:'手动设置',name:'名称标注',offset:'+50 音分'}
async function details(c){
 if(!c?.id)return
 const d=await rpc('inspect',{clip:c.id});replaceClip(d);detail={...c,...d}
 const info=[d.path.split('.').pop().toUpperCase(),d.rate?fmt(d.rate/1000)+' kHz':'',d.channels===1?'单声道':d.channels===2?'立体声':'',secs(d.duration||0),d.size>1e6?fmt(d.size/1048576)+' MB':fmt(d.size/1024)+' KB']
 modal('采样详情',`<div class="detailTop">${d.pack?`<button class="detailCoverBtn" data-a="editPackCover" data-v="${E(d.pack)}" title="更换「${E(d.pack)}」封面" aria-label="更换「${E(d.pack)}」封面">${cover(d)}<span class="detailCoverBadge" aria-hidden="true">${ic('image',12)}</span></button>`:cover(d)}<div><b>${E(d.name)}</b><small>${detail.pitch||detail.key_source==='offset'?E(pitchText(detail))+'　·　':''}${info.filter(Boolean).join('　·　')}</small></div>${btn('detailPlay','play','试听','roundPlay',14,true)}</div><div id="detailWave">${waveform(d,'detailSeek')}</div>
 ${d.error?`<p class="warning">${E(d.error)}</p>`:''}${clipGuidance(d)}<div class="fields" id="edit">${makeOpts('分类','category',cats,d.category,undefined)}${makeOpts('类型','kind',{loop:'循环 Loop',shot:'单次 One-shot'},d.kind,undefined)}<label>BPM　${sourceNames[d.bpm_source]||''}<input data-field="bpm" type="number" placeholder="未知" value="${d.bpm||''}" step="any" min="20" max="400"></label>${makeOpts('调性 / 主音　'+(sourceNames[d.key_source]||''),'key',keys,d.key,'未知')}${makeOpts('跨风格使用','usage',{flex:'标为通用',special:'排除通用推荐'},d.manual?.usage,'自动判断')}<label>风格 · 逗号分隔<input data-field="styles" value="${E(d.styles.join(', '))}"></label><label class="full">标签 · 逗号分隔<input data-field="tags" value="${E(d.tags.join(', '))}"></label></div><small class="path">${E(d.path)}</small>`,txtBtn('reveal','folder-open','定位原件')+txtBtn('resetEdits','rotate-ccw','重新识别')+txtBtn('saveEdits','check','保存','primary'),590)
 $$('#edit select').slice(0,2).forEach(sel=>sel.options[0].remove());paint($('#detailWave .wave'),d.wave)
}
async function saveDetails(reset=false){
 let changes=reset?{reset:true}:{}
 if(!reset)for(let el of $$('#edit [data-field]')){let k=el.dataset.field,prev=k==='usage'?detail.manual?.usage||'':Array.isArray(detail[k])?detail[k].join(', '):String(detail[k]??'');if(prev!==el.value.trim())changes[k]=el.value.trim()||null}
 const d=await rpc('edit',{clip:detail.id,changes})
 dismiss();const persisted=syncEditedKey(d);replaceClip(d);if(sameIndexedClip(current,d))deck()
 await persisted;await refresh(false);if(view==='studio')await recommendations();else await loadList(true);toast(changes.usage==='flex'&&!d.flex?'已保存，当前采样暂不参与推荐':reset?'已恢复自动识别':'已保存到本地索引')
}
function replaceClip(c,inspected=false){
 if(!c?.id)return
 // Recommendation pitch belongs to the arrangement, never to the source file.
 const {pitch,targetKey,harmony,match,matchStyle,...raw}=c
 if(sameIndexedClip(current,c))current={...current,...raw}
 // Keep the pick identity used by addPicked when metadata changes mid-add.
 for(const x of picks.values())if(sameIndexedClip(x,c))Object.assign(x,raw)
 for(const [i,x] of rows)if(sameIndexedClip(x,c))rows.set(i,{...x,...raw})
 for(const card of ghosts)if(sameIndexedClip(card,c))Object.assign(card,raw)
 if(view==='studio'&&typeof document!=='undefined')for(const el of $$('.rec[data-id="'+c.id+'"] .recFav')){
  el.classList.toggle('liked',!!c.fav);el.setAttribute('aria-pressed',!!c.fav);el.innerHTML=ic('heart',14,!!c.fav)
  el.title=c.fav?'取消收藏':'收藏';el.setAttribute('aria-label',el.title)
 }
 if(sameIndexedClip(detail,c))detail.fav=c.fav
 if(!inspected)return renderRows(true)
 // Only the inspected row has new metadata. A full remount here can interrupt
 // a drag that began on a different sample while the analysis was running.
 for(const row of $$('.row[data-id="'+c.id+'"]')){
  const i=+row.dataset.i,updated=rows.get(i)
  if(sameIndexedClip(updated,c))row.outerHTML=rowMarkup(i,updated,height())
 }
}
async function favorite(c){
 if(!c?.id)return
 const token=ver,before=!!c.fav
 c.fav=Number(!before);replaceClip(c);stats.fav+=before?-1:1;nav();if(current?.id===c.id)markHeart()
 try{
  await rpc('favorite',{clip:c.id,value:!before})
  if(view==='fav'){
   favoriteRevision++
   if(before&&ver===token&&(!listPending||refreshingList)){
    const selected=sameIndexedClip(current,c)
    const at=selected?focusIndex:[...rows].find(([,row])=>sameIndexedClip(row,c))?.[0]
    if(at>=0){
     if(selected)favoriteGap=at
     else if(at<favoriteGap)favoriteGap--
     if(focusIndex>at)focusIndex--
     if(pendingStep?.idx>at)pendingStep.idx--
    }
   }
   loadList(true).catch(fail)
  }
  if(view==='studio'&&typeof browsing!=='undefined'&&browsing&&browserState.view==='fav'){
   await refreshFavorites()
  }
 }catch(e){c.fav=Number(before);replaceClip(c);markHeart();refresh(true);throw e}
}
let player=null,playingToken=0,audioPath='',previewOnly=false,loadingAudio=false,savedPos=0,lastElapsed='',lastLength=''
let listenSerial=0,activeListen=0,pendingSeek=null,stepSerial=0,waveScrub=null
let listenTimer=0
function showListenWait(){
 const button=$('#deck .playmain')
 if(!button)return
 const busy=loadingAudio&&!listenTimer
 if(button.hasAttribute('aria-busy')===busy)return
 if(busy)button.setAttribute('aria-busy','true');else button.removeAttribute('aria-busy')
 button.title=busy?'正在准备试听，点击取消':'播放 / 暂停 · 空格'
 button.setAttribute('aria-label',button.title)
}
function setListenLoading(value){
 if(loadingAudio===value)return
 loadingAudio=value
 if(value){
  // Don't flash on normal short previews. A pending preview stays cancellable.
  listenTimer=setTimeout(()=>{listenTimer=0;showListenWait()},180)
 }else if(listenTimer){clearTimeout(listenTimer);listenTimer=0}
 else showListenWait()
}
function nextListenGen(){return ++listenSerial}
async function listenJob(gen,op,args){
 activeListen=gen
 try{return await rpc(op,{...args,listenGen:gen})}
 finally{if(activeListen===gen)activeListen=0}
}
function isPlaying(){return player&&!player.paused&&!player.ended}
function markHeart(){let b=$('#deckFav');if(b){b.innerHTML=ic('heart',18,!!current?.fav);b.classList.toggle('liked',!!current?.fav)}}
function deck(selectionOnly=false){
 if(mini)return
 const c=current,playing=isPlaying()
 lastElapsed='';lastLength=''
 if(selectionOnly&&c&&$('#deck .nowInfo')){
  // Keep the transport, original-file handle and live range inputs mounted.
  const info=$('#deck .nowInfo'),wave=$('.masterWave')
  info.dataset.a=c.id?'deckDetail':'';info.title=(c.name||'')+'\n拖动原件，保留原始音高和速度'
  $('b',info).textContent=c.name||'未选择采样'
  $('small',info).textContent=(c.pitch||c.key_source==='offset'?pitchText(c)+' · ':'')+(c.pack||'点击列表开始试听')
  $('#deck .nowArt').outerHTML=cover(c,'nowArt');$('#deckFav').hidden=!c.id
  wave.style.setProperty('--c',color(c.category))
  if(c.wave?.length)paint(wave,c.wave)
  else{wave.innerHTML='<canvas></canvas><span></span>';wave.classList.add('empty');wave._wData=null}
  markHeart();syncPlay();return
 }
 $('#deck').innerHTML=`<div class="now">${c?cover(c,'nowArt'):`<div class="nowArt emptyIcon">${ic('audio-lines',24)}</div>`}<div data-a="${c?.id?'deckDetail':''}" data-drag="deck" class="nowInfo" title="${E(c?.name||'')}&#10;拖动原件，保留原始音高和速度"><b>${E(c?.name||'未选择采样')}</b><small>${c?.pitch||c?.key_source==='offset'?E(pitchText(c))+' · ':''}${E(c?.pack||'点击列表开始试听')}</small></div><button id="deckFav" class="ib like" data-a="deckFav" title="收藏" ${c?.id?'':'hidden'}></button></div>
 <div class="transport">${btn('prev','skip-back','上一条 ↑','',18,true)}${btn('toggle',playing?'pause':'play','播放 / 暂停 · 空格','playmain',21,true)}${btn('next','skip-forward','下一条 ↓','',18,true)}${btn('repeat','repeat','循环试听','repeat '+(prefs.repeat?'lit':''),17)}</div>
 <div class="seekbar"><small id="elapsed">0:00</small>${waveform(c||{},'deckSeek','masterWave')}<small id="length">${clock(c?.duration)}</small></div>
 <div class="synchronous"><button class="${prefs.sync?'lit':''}" data-a="sync" title="循环按目标速度试听，单次保持原速">${ic('link-2',15)}同步</button><label title="试听目标 BPM"><input type="number" min="20" max="400" step="any" id="tempo" value="${prefs.tempo}"> BPM</label></div>
 <div class="vol">${btn('mute',prefs.vol?'volume-2':'volume-x','静音或恢复','',19)}<input aria-label="试听音量" id="vol" type="range" min="0" max="1" step=".01" value="${prefs.vol}"></div>${btn('grip','grip-vertical','拖出当前原始文件','deckGrip',20,false,'data-drag="deck"')}`
 paint($('.masterWave'),c?.wave);markHeart();fillRanges($('#deck'));syncPlay();if(loadingAudio)showListenWait()
}
function syncPlay(){
 if(mini||!current)return
 let p=player,t=p?.currentTime||0,length=isFinite(p?.duration)?p.duration:current.duration||0,ratio=length?t/length:0
 // Paint the intended position while dragging or waiting for the first decode.
 // Seeking the decoder on every mouse move would interrupt preview playback.
 if(waveScrub?.moved&&waveScrub.valid()&&sameTune(waveScrub.clip,current))ratio=waveScrub.at
 else if(loadingAudio&&pendingSeek!==null&&!isFinite(p?.duration))ratio=pendingSeek
 t=ratio*length
 const elStr=clock(t),lenStr=length<1?fmt(length)+'s':clock(length)
 if(elStr!==lastElapsed){const e=$('#elapsed');if(e)e.textContent=elStr;lastElapsed=elStr}
 if(lenStr!==lastLength){const l=$('#length');if(l)l.textContent=lenStr;lastLength=lenStr}
 cursor($('.masterWave'),ratio);if(current.id)cursor($('.row.cur .wave'),ratio);if(sameTune(current,detail))cursor($('#detailWave .wave'),ratio)
 $$('.rec.cur').forEach(el=>cursor($('.wave',el),sameTune(ghosts[+el.dataset.r],current)?ratio:0))
}
function playIcons(){
 if(mini)return
 let live=isPlaying();if(live&&typeof ensureAnimLoop==='function')ensureAnimLoop()
 for(let el of $$('#deck [data-a=toggle], .row.cur .roundPlay, .rec .roundPlay, #modal [data-a=detailPlay]')){
  const row=el.closest('.rec'),selected=row&&sameTune(ghosts[+row.dataset.r],current)
  if(row){if(!selected&&row.classList.contains('cur'))cursor($('.wave',row),0);row.classList.toggle('cur',!!selected)}
  const yes=live&&(row?selected:el.dataset.a==='detailPlay'?sameTune(detail,current):true),pKey=yes?'1':'0'
  if(el.dataset.a==='listen'){el.title=yes?'暂停':'试听';el.setAttribute('aria-label',el.title)}
  if(el.dataset.p!==pKey){el.dataset.p=pKey;el.innerHTML=ic(yes?'pause':'play',el.classList.contains('playmain')?21:14,true)}
 }
}
// Short local WAVs can start directly on the audio clock. Keep native streaming
// for long or compressed files and for decoders that reject a particular WAV.
let previewRead=null
const shortPreview=(()=>{
 const limit=4*1024*1024,capacity=32*1024*1024,recent=new Map()
 let used=0
 function forget(path){const hit=recent.get(path);if(hit){used-=hit.size;recent.delete(path)}}
 function remember(path,version,pcm){
  const size=pcm.length*pcm.numberOfChannels*4
  if(!version||!(size>0&&size<=capacity))return
  forget(path)
  while(used+size>capacity||recent.size>=24)forget(recent.keys().next().value)
  recent.set(path,{version,pcm,size});used+=size
 }
 // Check the actual bytes as the file may have changed since it was indexed.
 // In particular, bound the decoded duration even for low-rate mono files.
 function boundedWav(bytes){
  const v=new DataView(bytes),n=v.byteLength
  if(n<44||n>limit||v.getUint32(0)!==0x52494646||v.getUint32(8)!==0x57415645)return false
  if(v.getUint32(4,true)!==n-8)return false
  let stride=0,rate=0,found=false,pos=12
  for(let j=0;pos+8<=n&&j<128;j++){
   const tag=v.getUint32(pos),length=v.getUint32(pos+4,true);pos+=8
   if(pos+length>n)return false
   if(tag===0x666d7420){
    if(length<16||stride)return false
    const type=v.getUint16(pos,true),ch=v.getUint16(pos+2,true),bits=v.getUint16(pos+14,true)
    if(ch<1||ch>2||!(type===1&&[8,16,24,32].includes(bits)||type===3&&bits===32))return false
    stride=v.getUint16(pos+12,true);rate=v.getUint32(pos+4,true)
    if(stride!==ch*bits/8||rate<8000||rate>192000)return false
   }else if(tag===0x64617461){
    if(found||!stride||!length||length>16*rate*stride||length%stride)return false
    found=true
   }
   pos+=length+(length&1)
  }
  return found&&pos===n
 }
 async function original(path,signal){
  const url=media(path),cached=recent.get(path),version=r=>r.headers.get('X-Sonora-Version')
  if(cached){
   const head=await fetch(url,{method:'HEAD',signal})
   if(signal.aborted)return
   if(head.ok&&version(head)===cached.version){
    recent.delete(path);recent.set(path,cached);return cached.pcm
   }
   forget(path)
   if(!head.ok)return
  }
  const r=await fetch(url,{signal}),size=Number(r.headers.get('Content-Length'))
  if(signal.aborted||!r.ok||!(size>=44&&size<=limit)){r.body?.cancel().catch(()=>{});return}
  const bytes=await r.arrayBuffer()
  if(signal.aborted||bytes.byteLength!==size||!boundedWav(bytes))return
  const pcm=await music().decodeAudioData(bytes)
  if(signal.aborted||!(pcm.duration>0&&pcm.duration<=16.001)||pcm.numberOfChannels>2)return
  remember(path,version(r),pcm);return pcm
 }
 return function(c,path,render){
  if(typeof AudioContext==='undefined'||!/[.](wav|wave|bwf)$/i.test(path))return
  if(render){
   if(!(render.duration>0&&render.duration<=16&&render.frames>0))return
  }else if(!(c.size>0&&c.size<=limit&&c.duration>0&&c.duration<=16&&(c.channels===1||c.channels===2)))return
  const read=previewRead=new AbortController()
  return (async()=>{
   try{
    // A render path already incorporates the source version, tuning and tempo.
    const pcm=await (render?readRender(path,read.signal):original(path,read.signal))
    if(pcm&&!read.signal.aborted)return new DeckBuffer(pcm)
   }catch{/* Native playback and the engine conversion remain available. */}
   finally{if(previewRead===read)previewRead=null}
  })()
 }
})()

class DeckBuffer{
 constructor(buffer){
  this.buffer=buffer;this.ctx=music();this.level=this.ctx.createGain();this.level.connect(this.ctx.destination)
  this.duration=buffer.duration;this.position=0;this.started=0;this.node=null;this.generation=0
  this.paused=true;this.ended=false;this.repeat=false
 }
 get currentTime(){
  if(!this.node)return this.position
  const t=this.position+Math.max(0,this.ctx.currentTime-this.started)
  return this.repeat?t%this.duration:Math.min(t,this.duration)
 }
 set currentTime(t){
  this.position=clamp(t,0,this.duration);this.ended=this.position===this.duration&&!this.repeat
  if(this.node){this.detach();this.start()}
 }
 get volume(){return this.level.gain.value}
 set volume(v){this.level.gain.value=v}
 get loop(){return this.repeat}
 set loop(value){
  if(this.repeat===!!value)return
  this.position=this.currentTime;this.started=this.ctx.currentTime;this.repeat=!!value
  if(this.node)this.node.loop=this.repeat
 }
 detach(){
  const node=this.node;if(!node)return
  this.node=null;node.onended=null;node.stop();node.disconnect()
 }
 finish(){
  this.position=this.duration;this.paused=true;this.ended=true;this.onended?.()
 }
 start(){
  if(this.position>=this.duration){if(!this.repeat){this.finish();return}this.position=0}
  const node=this.node=this.ctx.createBufferSource()
  node.buffer=this.buffer;node.loop=this.repeat;node.connect(this.level)
  node.onended=()=>{
   if(this.node!==node)return
   this.node=null;node.disconnect();this.finish()
  }
  this.started=this.ctx.currentTime;node.start(0,this.position);this.paused=false;this.ended=false
 }
 async play(){
  const id=++this.generation
  if(this.ctx.state!=='running')await this.ctx.resume()
  if(this.generation!==id||this.node||!this.buffer||this.ended&&!this.repeat)return
  this.start();this.onplay?.()
 }
 pause(){
  this.generation++;this.position=this.currentTime;this.detach();this.paused=true;this.onpause?.()
 }
 dispose(){this.pause();this.level.disconnect();this.buffer=null}
}
function releasePlayer(){
 previewRead?.abort();previewRead=null
 const el=player;player=null
 if(el){
  el.onplay=el.onpause=el.onended=el.onloadedmetadata=null
  if(el instanceof DeckBuffer)el.dispose()
  else{el.pause();el.removeAttribute('src');el.load()}
 }
 audioPath=''
}
function stopPlayer(refresh=true){
 stepSerial++;playingToken++;releasePlayer()
 if(activeListen){rpc('cancelListen',{listenGen:activeListen}).catch(()=>{});activeListen=0}
 pendingSeek=null;previewOnly=false;setListenLoading(false);savedPos=0
 if(refresh){playIcons();syncPlay()}
}
function selectClip(c,i=-1,restart=false){
 if(!c)return
 stepSerial++
 if(!sameIndexedClip(current,c))favoriteGap=-1
 if(restart||!sameTune(current,c))stopPlayer(false)
 current=c;focusIndex=i>=0?i:([...rows].find(([,v])=>v.id===c.id)?.[0]??-1)
 for(const row of $$('.row.cur')){
  if(sameTune(rows.get(+row.dataset.i),c))continue
  row.classList.remove('cur');cursor($('.wave',row),0)
  const play=$('.roundPlay',row)
  if(play){play.dataset.p='0';play.innerHTML=ic('play',14,true);play.title='试听';play.setAttribute('aria-label',play.title)}
 }
 const row=$('.row[data-i="'+focusIndex+'"]')
 if(row&&sameTune(rows.get(focusIndex),c))row.classList.add('cur')
 deck(true);playIcons()
}
async function listen(c,idx=-1,at=null,force=false){
 if(!c)return
 stepSerial++
 if(typeof stopTrackPreview==='function')stopTrackPreview()
 mixAudition?.stop()
 if(typeof playing!=='undefined'&&playing)stopMix()
 function seekPreview(el,point=at,resume=false){
  if(point===null||!isFinite(el.duration))return
  // Short one-shots often contain only a brief attack followed by silence.
  const ratio=!resume&&!force&&c.kind==='shot'&&el.duration<=1?0:clamp(point,0,1)
  // An explicit seek to the right edge is a stop, not a replay. Keep the
  // transport at the end until Play, even if the decoder is still waking.
  el.currentTime=ratio===1&&el.loop?0:ratio*el.duration
  if(ratio===1&&!el.loop){if(!el.paused)el.pause();return true}
 }
 function bindPlayer(el,path,resumeAt=null){
  player=el;el.volume=prefs.vol;el.loop=prefs.repeat;audioPath=path
  el.onended=()=>{if(player===el){playIcons();syncPlay()}}
  el.onplay=el.onpause=playIcons
  if(!(el instanceof DeckBuffer)){
   el.onloadedmetadata=()=>{if(player!==el)return;seekPreview(el,pendingSeek,resumeAt!==null&&pendingSeek===resumeAt);syncPlay()}
   el.src=media(path)
  }
  return el
 }
 async function playPreview(el,token){
  try{await el.play()}
  catch(e){
   if(!(el instanceof DeckBuffer)||token!==playingToken||player!==el)throw e
   // A wake failure may also occur after a pause. Resume the same file,
   // including any pitch or tempo render, at the last requested position.
   const path=audioPath
   pendingSeek=el.currentTime/el.duration
   releasePlayer();await bindPlayer(new Audio(),path,pendingSeek).play()
  }
 }
 function showPlayback(){
  playIcons()
  if(player?.volume===0)toast('试听已静音，请点击底部扬声器或调高音量')
 }
 const same=!force&&sameTune(current,c)
 if(same&&loadingAudio){
  if(at===null){stopPlayer();return}
  pendingSeek=at
  if(player)seekPreview(player)
  syncPlay()
  return
 }
 if(same&&player&&!player.error&&!(player instanceof DeckBuffer&&player.ended)){
  if(seekPreview(player)){syncPlay();playIcons();return}
  if(at!==null)syncPlay()
  if(at===null&&isPlaying()){playingToken++;player.pause();playIcons();return}
  if(!isPlaying()){
   const el=player,token=++playingToken;setListenLoading(true)
   try{if(at===null&&(el.ended||el.currentTime>=el.duration))el.currentTime=0;await playPreview(el,token)}
   catch(e){if(token!==playingToken||e.name==='AbortError'&&player?.paused)return;throw e}
   finally{if(token===playingToken){setListenLoading(false);pendingSeek=null}}
   if(token!==playingToken||!player||player.paused)return
   if(c.id)rpc('played',{clip:c.id})
  }
  showPlayback();return
 }
 selectClip(c,idx,true);const token=playingToken,gen=nextListenGen();setListenLoading(true);pendingSeek=at
 if(at!==null)syncPlay()
 try{
  if(c.state!==1&&c.id){
   const result=await listenJob(gen,'inspect',{clip:c.id})
   if(token!==playingToken||result?.cancelled)return
   c={...c,...result};replaceClip(c,true);deck(true)
  }
  let p=c.path,render=null,sync=prefs.sync&&c.bpm&&c.kind==='loop'
  if(sync||c.pitch){
   const file=await listenJob(gen,'audio',{path:p,pitch:c.pitch||0,source:sync?c.bpm:null,bpm:sync?prefs.tempo:120,kind:sync?'loop':'shot',preview:!sync&&c.duration>120})
   if(token!==playingToken||file.cancelled)return
   render=file;p=file.path;previewOnly=!!file.truncated;if(previewOnly)toast('长采样变调试听前 30 秒')
  }
  if(token!==playingToken)return
  async function start(path,file){
   const reading=shortPreview(c,path,file),pcm=reading&&await reading
   if(token!==playingToken){pcm?.dispose();return}
   const el=bindPlayer(pcm||new Audio(),path)
   if(pcm){const end=seekPreview(el,pendingSeek);syncPlay();if(end)return}
   await playPreview(el,token)
  }
  try{await start(p,render)}catch(e){
   if(token!==playingToken||e.name==='AbortError'&&player?.paused)return
   if(sync||c.pitch)throw e
   // Keep this request active while the backend converts the unsupported original.
   releasePlayer()
   let f=await listenJob(gen,'audio',{path:c.path,preview:true})
   if(token!==playingToken||f.cancelled)return
   previewOnly=!!f.truncated;if(f.truncated)toast('该格式已转换为前 30 秒试听')
   await start(f.path,f)
  }
  if(token!==playingToken||player?.paused)return
  if(c.id)rpc('played',{clip:c.id});showPlayback()
 }catch(e){if(token===playingToken){stopPlayer();fail(e)}}finally{if(token===playingToken){setListenLoading(false);pendingSeek=null}}
}
async function step(dir){
 if(view==='studio')return stepCards(dir)
 if(view==='packs')return
 if(searchDelay)loadList().catch(fail)
 if(!total&&!listPending)return
 // Carry the requested position across page waits. If even the first page
 // is pending, apply the directions to its actual selection after it arrives.
 const prev=pendingStep?.id===stepSerial&&pendingStep.valid()?pendingStep:null
 const move=pendingStep={id:++stepSerial,valid:playbackGuard(),idx:prev?.idx,dirs:prev?.dirs||[]}
 move.dirs.push(dir)
 if(!listPending)return applyStep(move)
}
async function applyStep(move){
 const valid=()=>pendingStep===move&&move.id===stepSerial&&move.valid()
 if(!total||!valid()){if(pendingStep===move)pendingStep=null;return}
 const idx=move.idx=move.dirs.reduce((i,d)=>{
  if(i>=0)return clamp(i+d,0,total-1)
  return favoriteGap<0?0:clamp(favoriteGap-(d<0?1:0),0,total-1)
 },move.idx??focusIndex)
 move.dirs.length=0
 if(!rows.has(idx)){
  try{await fetchPage(Math.floor(idx/PAGE))}
  catch(e){if(!valid())return;pendingStep=null;throw e}
 }
 if(!valid())return
 pendingStep=null
 const c=rows.get(idx);if(!c)return
 const box=$('#scroll'),h=height(),y=idx*h,scale=scrollScale(box),top=box.scrollTop*scale
 if(y<top)box.scrollTop=Math.floor(y/scale)
 else if(y+h>top+box.clientHeight)box.scrollTop=Math.ceil((y+h-box.clientHeight)/scale)
 if(prefs.auto)listen(c,idx,0);else selectClip(c,idx)
}
function changePrefs(){save('prefs',prefs);if(player){player.volume=prefs.vol;player.loop=prefs.repeat}if(typeof trackPreview!=='undefined'&&trackPreview?.gain)trackPreview.gain.gain.value=prefs.vol;head();deck()}
function changeSync(){let play=isPlaying()||loadingAudio,idx=focusIndex,at=pendingSeek??(player?.currentTime/player?.duration||0);stopPlayer();changePrefs();if(play)listen(current,idx,at,true)}
