'use strict'
// Keep the original evidence and the way a sound fits this arrangement separate.
const roleLabels={groove:'完整鼓组',top:'高频节奏',hit:'鼓点',fill:'加花',transition:'转场',low:'低频主体',mid:'中频贝斯',chords:'和弦',arp:'琶音',line:'旋律声部',chop:'人声切片',vox:'歌声',voice:'对白',accent:'点缀音效',bed:'氛围铺底',unknown:'其他',skip:'不自动推荐'}
const roleChoices={drums:'groove top hit fill transition',bass:'low mid fill',melody:'line chords arp fill',vocal:'vox chop voice',fx:'transition accent bed',other:'unknown'}
const sourceLabels={user:'手动指定',filename:'文件名',folder:'采样包目录',other:'其他标签',none:'无风格标注'}
const flexLabels={punch:'短促底鼓',tick:'短踩镲',backbeat:'短军鼓',clap:'短拍手',shake:'沙锤',click:'短打击乐',air:'噪声过渡',user:'手动标为通用'}
const recModes={smart:'智能搭配',strict:'严格同风格',flex:'只看通用',wide:'放宽风格和速度'}
const recKinds={loop:'循环',shot:'单次'}
const drumParts={kick:'Kick 底鼓',snare:'Snare 军鼓',hat:'Hi-hat 踩镲',shaker:'Shaker 沙锤',clap:'Clap 拍手',snap:'Snap 响指',rim:'Rim 边击',openhat:'Open hat 开镲',closedhat:'Closed hat 闭镲',tambourine:'Tambourine 铃鼓',ride:'Ride 叮叮镲',crash:'Crash 吊镲',cymbal:'Cymbal 镲片',tom:'Tom 通鼓',conga:'Conga 康加鼓',bongo:'Bongo 邦戈鼓',cowbell:'Cowbell 牛铃',perc:'Perc 打击乐',top:'Top 上层节奏',groove:'完整鼓组',fill:'Fill 加花'}
const atmosphereParts={ambient:'氛围铺底',texture:'声音纹理',foley:'环境拟音'}
const partNames={...drumParts,...atmosphereParts},onlyLoop=k=>['top','groove'].includes(k)
let recPart='',recIntent='',recIntentTimer=0,recSeen=[],pageNumber=1,recMode='smart',recKind='',recRole='',recSignature='',recTimer=0,recSeed=0,recDeferred=false
let recGen=0,recPageSignature=''
// Browsing keeps its own filters and page. Transport and rack updates must
// leave this list in place, even when the musical context changes.
const browseLimit=24
const emptyBrowser=()=>({group:'',category:'',part:'',kind:'',pack:'',packText:'',view:'all',offset:0,total:0,shuffle:0})
let browsing=false,browserState=emptyBrowser(),browseLoading=0,browseRefreshTimer=0
// Cards on screen can still describe an earlier filter during the debounce.
// Keep their IDs for exclusions, but only accept gestures on a committed page.
let cardsPending=false,cardMove=null,recGap=null,pendingSwap=false
function invalidateCards(){
 cardsPending=true;pendingSwap=false;cardMove=recGap=null;ghostId++
 if(localDrag){localDrag=null;hideOverlay()}
 const box=$('#suggestions');if(box)box.setAttribute('aria-busy','true')
}
function cardForRow(row){
 if(cardsPending||!row?.isConnected||view!=='studio')return
 const card=ghosts[+row.dataset.r]
 if(card&&String(card.id)===row.dataset.id)return card
}
function cardsReady(){
 cardsPending=pendingSwap=false;$('#suggestions')?.removeAttribute('aria-busy')
 const move=cardMove;cardMove=null
 if(move&&move.serial===stepSerial&&move.valid()&&ghosts.length)applyCardMove(move).catch(fail)
}
function browserGroup(){
 const {part,category,group}=browserState
 return part?(part in drumParts?'drums':'fx'):category?groupOf(category):group
}
function markMode(){
 const tabs=$('.ideaModes');if(!tabs)return
 $('[data-a=suggestMode]',tabs).setAttribute('aria-pressed',String(!browsing))
 $('[data-a=browseMode]',tabs).setAttribute('aria-pressed',String(browsing))
 $('#browsePager').hidden=true
 const change=$('[data-a=another]',$('.ideaTop'))
 change.title=browsing?(browserState.view==='recent'?'刷新最近试听':'随机换一批'):'换一批'
 change.setAttribute('aria-label',change.title)
 change.innerHTML=ic(browsing&&browserState.view!=='recent'?'shuffle':'refresh-cw',16)
 $('#groupTabs')?.classList?.toggle('browsing',!!browsing)
 $$('.group').forEach(el=>el.classList.toggle('highlight',el.dataset.g===(browsing?browserGroup():focusedGroup)))
}
function stopCards(){
 invalidateCards()
 clearTimeout(browseRefreshTimer)
 clearTimeout(recIntentTimer);recIntentTimer=0
 clearTimeout(recTimer);clearTimeout(ghostTimer);recDeferred=false;recSignature=recPageSignature='';recSeen=[];ghostId++
 mixAudition?.stop()
 if(ghosts.some(c=>c.id===current?.id)&&(isPlaying()||loadingAudio))stopPlayer()
 ghosts=[]
}
function endBrowsing(){
 if(!browsing)return
 stopCards();browsing=false;browserState=emptyBrowser();clearText();markMode()
}
function showRecommendations(){
 if(!browsing&&!searchDelay)return
 endBrowsing();return recommendations()
}
function startBrowsing(group=''){
 if(mini||view!=='studio')return
 clearText();browsing=true;browserState=emptyBrowser();browserState.group=groups[group]?group:''
 return browseSearch()
}
function browsePacks(anchor){
 const {pack,packText}=browserState
 const packs=Object.entries(stats.packs||{}).sort((a,b)=>b[1]-a[1])
 const rows=packs.map(([name,n])=>`<button class="item ${name===pack?'chosen':''}" data-a="browsePack" data-v="${E(name)}" title="${E(name)}"><span>${E(name)}</span><small>${n.toLocaleString('zh-CN')}</small></button>`).join('')
 pop(anchor,`<div class="packFinder"><h3>厂牌 / 采样包</h3><input id="findOpt" aria-label="搜索本地采样包" placeholder="按本地包名查找，如 KSHMR" autocomplete="off" value="${E(packText)}"><button class="item ${!pack&&!packText?'chosen':''}" data-a="browsePack" data-v="">不限厂牌和采样包<small>${packs.length} 个包</small></button><button class="item" data-a="browsePackText"><span></span><small>Enter</small></button><div class="opts">${rows}</div></div>`,354)
 const input=$('#findOpt'),apply=$('[data-a=browsePackText]'),options=$$('.packFinder .opts button')
 input.oninput=()=>{
  const term=input.value.trim(),needle=term.toLowerCase()
  let matches=0
  for(const b of options){b.hidden=!b.dataset.v.toLowerCase().includes(needle);if(!b.hidden)matches++}
  apply.dataset.v=term;apply.hidden=!term;apply.title=term
  $('span',apply).textContent=matches?`搜索全部 ${matches} 个匹配包 · ${term}`:'没有匹配的采样包'
  apply.disabled=!matches;apply.classList.toggle('chosen',!!matches)
  $('.packFinder .opts').scrollTop=0
 }
 input.onkeydown=e=>{
  if(e.key!=='Enter'||e.isComposing)return
  e.preventDefault();e.stopPropagation()
  if(!apply.hidden)apply.click()
  else $('[data-a=browsePack]',$('.packFinder')).click()
 }
 input.oninput();input.focus();input.select()
 if(pack)$('.packFinder .opts .chosen')?.scrollIntoView({block:'nearest'})
}
function browserMenu(){
 const s=browserState,g=s.group,choices=g?groups[g][3].split(' '):Object.keys(cats)
 markMode()
 $('#groupTabs').innerHTML='<button data-a="browseGroup" data-v="" title="全部分组" style="--cc:var(--accent)" class="'+(!g?'chosen':'')+'" aria-pressed="'+(!g)+'">全部</button>'+Object.entries(groups).map(([k,[title,id,tint]])=>
  `<button data-a="browseGroup" data-v="${k}" title="${title}" aria-label="${title}" aria-pressed="${g===k}" class="${g===k?'chosen':''}" style="--cc:${tint}">${ic(id,17)}</button>`).join('')
 const select=(id,name,options)=>`<select id="${id}" aria-label="${name}" title="${name}">${options}</select>`
 const optGroup=(name,options)=>`<optgroup label="${name}">${options}</optgroup>`
 const general=Object.fromEntries(choices.map(k=>['cat:'+k,cats[k]]))
 const category=selectOpts(general,'cat:'+s.category),all=g?'全部'+groups[g][0]:'全部乐器和声音'
 const choicesHTML='<option value="">'+all+'</option>'+(!g||g==='drums'?optGroup('独立鼓件与节奏',selectOpts(drumParts,s.part)):'')+
   (!g||g==='fx'?optGroup('氛围与环境',selectOpts(atmosphereParts,s.part)):'')+optGroup('采样分类',category)
 const scope=browserGroup(),shortcuts=!scope||scope==='drums'?{kick:'Kick',snare:'Snare',hat:'Hi-hat',shaker:'Shaker'}:scope==='fx'?{ambient:'氛围',texture:'纹理',foley:'拟音'}:{}
 const chips=Object.entries(shortcuts).map(([part,label])=>`<button data-a="browsePart" data-v="${part}" title="${partNames[part]}" aria-pressed="${s.part===part}">${label}</button>`).join('')
 const name=s.pack||s.packText,summary=s.pack?'采样包 · '+name:s.packText?'包名包含「'+name+'」':'按厂牌或采样包筛选'
 const source=`<button class="packScope" data-a="browsePacks" aria-label="${E(summary)}" title="${E(summary)}" aria-pressed="${!!name}"><span>${E(name||'厂牌')}</span>${ic('chevron-down',12)}</button>`
 $('#recType').innerHTML=`<div class="recFilters browseScope">${select('browseView','采样范围',selectOpts({all:'全部采样',fav:'我的收藏',recent:'最近试听'},s.view))}${select('browseKind','采样类型',selectOpts(recKinds,s.kind,'全部类型'))}${source}</div><div class="recFilters browseDetail">${select('browsePart','分类、鼓件或氛围音',choicesHTML)}${btn('browseAll','rotate-ccw','清除搜索和筛选','',15)}</div>${chips?'<div class="quickParts">'+chips+'</div>':''}`
 $('#browseKind').disabled=onlyLoop(s.part)
}
function browseChange(id,value){
 if(!browsing)return
 const s=browserState
 if(id==='browseView'){s.view=value;s.shuffle=0}
 else if(id==='browseKind')s.kind=value
 else if(id==='browsePack'){s.pack=value;s.packText=''}
 else if(id==='browsePackText'){s.packText=value.trim();s.pack=''}
 else if(id==='browseGroup'){s.group=value;s.part='';s.category=''}
 else if(id==='browseCategory'||id==='browsePart'&&value.startsWith('cat:')){s.category=value.replace(/^cat:/,'');s.part=''}
 else if(id==='browsePart'){s.part=value;s.category=''}
 else return
 if(onlyLoop(s.part))s.kind='loop'
 return browseSearch()
}
function browserPager(){
 const {offset,total}=browserState,page=1+Math.floor(offset/browseLimit),pages=Math.ceil(total/browseLimit),pager=$('#browsePager')
 $('#recCount').textContent=total.toLocaleString('zh-CN')+' 条'
 pager.hidden=pages<=1
 if(!pager.hidden)pager.innerHTML=btn('browsePrev','chevron-right','上一页','backPage',15,false,page===1?'disabled':'')+
  `<label><input id="browseNumber" type="number" min="1" max="${pages}" value="${page}" title="跳转到指定页" aria-label="页码"> / ${pages} 页</label>`+
  btn('browseNext','chevron-right','下一页','',15,false,page>=pages?'disabled':'')
}
function browsePage(dir){
 if(!browsing)return
 const next=browserState.offset+dir*browseLimit
 if(next<0||next>=browserState.total||next===browserState.offset)return
 return browseResults(next)
}
function browseSearch(){
 if(view!=='studio'||mini)return
 clearTimeout(searchDelay);searchDelay=0
 if(!browsing){browsing=true;browserState=emptyBrowser()}
 return browseResults(0)
}
function browseShuffle(){
 browserState.shuffle=browserState.view==='recent'?0:2+Math.floor(Math.random()*999900)
 return browseSearch()
}
// Let a press complete on its original control before replacing the cards.
async function waitForCardRelease(stale){
 while(!stale()&&$('#ideas')?.matches(':active'))await new Promise(resolve=>setTimeout(resolve,40))
}
// Capture at commit time. Users can scroll and tab while the bridge is busy.
function cardPosition(box,background){
 if(!background)return ()=>{box.scrollTop=0}
 const top=box.scrollTop,el=document.activeElement,row=el?.closest('.rec'),action=el?.dataset.a
 const target=row?'.rec[data-id="'+row.dataset.id+'"]':el?.closest('#browsePager')?'#browsePager':''
 // Reuse measured card heights while content-visibility skips offscreen rows.
 const sizes=top&&$$('.rec',box).map(c=>{
  const style=getComputedStyle(c)
  return c.clientHeight-parseFloat(style.paddingTop)-parseFloat(style.paddingBottom)
 })
 return ()=>{
  if(sizes)$$('.rec',box).forEach((c,i)=>{if(sizes[i])c.style.containIntrinsicBlockSize='auto '+sizes[i]+'px'})
  box.scrollTop=top
  if(target&&action) $(target+' button[data-a="'+action+'"]')?.focus({preventScroll:true})
 }
}
function browseBusy(){return document.activeElement?.id==='browseNumber'||cardsPending||(browseLoading!==0&&browseLoading===ghostId)||mixAudition?.state()||localDrag||isPlaying()||loadingAudio}
function refreshFavorites(){
 clearTimeout(browseRefreshTimer)
 if(!browsing||browserState.view!=='fav'||view!=='studio')return
 if(browseBusy()){browseRefreshTimer=setTimeout(refreshFavorites,250);return}
 return browseResults(browserState.offset,true)
}
async function browseResults(offset=0,background=false){
 const box=$('#suggestions'),s=browserState
 if(!browsing||!box||mini||view!=='studio')return
 if(background){if(browseBusy())return}
 else{
  stopCards();delete s.gap;s.offset=offset;browserMenu();$('#recCount').textContent='…'
  box.innerHTML='<div class="center"><div class="spin"></div>正在读取采样</div>'
 }
 const token=++ghostId,stale=()=>!browsing||token!==ghostId||view!=='studio'||!box.isConnected
 if(!background)browseLoading=token
 const q={text:keyword.trim(),kind:s.kind,view:s.view,sort:'rank',hideErrors:true,limit:browseLimit,offset,shuffle:s.shuffle}
 // Some packs file a shaker under percussion, others under FX. A specific
 // part is already a precise match and should not inherit a category gate.
 if(background)q.includeTotal=true
 if(s.pack)q.pack=s.pack
 else if(s.packText)q.packText=s.packText
 if(s.part)q.part=s.part
 else if(s.category)q.category=s.category
 else if(s.group)q.categories=groups[s.group][3].split(' ')
 try{
  const r=await rpc('query',q)
  if(background)await waitForCardRelease(stale)
  if(stale())return
  if(background&&browseBusy()){
   if(s.view==='fav')refreshFavorites()
   return
  }
  if(offset&&!r.items.length){
   const lastPage=r.total>0&&r.total<=offset?Math.floor((r.total-1)/browseLimit):0
   return browseResults(lastPage*browseLimit,background)
  }
  if(background&&s.view==='fav'){
   // Keep the former absolute slot, including when the last page disappeared.
   const i=ghosts.findIndex(c=>sameTune(current,c))
   if(i>=0&&!current.fav)s.gap={clip:current,index:s.offset+i}
   if(s.gap&&sameTune(s.gap.clip,current)){
    const earlier=ghosts.filter((c,j)=>!c.fav&&s.offset+j<s.gap.index)
    s.gap.index-=earlier.length
   }
  }
  const restore=cardPosition(box,background)
  if(r.total!=null)s.total=r.total
  s.offset=offset;ghosts=r.items;browserPager()
  const empty=!stats.roots.length?'添加文件夹即可浏览本地采样':s.view==='fav'?'没有符合条件的收藏':s.view==='recent'?'没有符合条件的试听记录':'没有符合条件的采样'
  box.innerHTML=ghosts.length?ghosts.map(recCard).join(''):`<div class="emptyRec">${ic('folder-search',22)}<b>${empty}</b>${!stats.roots.length?txtBtn('folders','folder-plus','添加文件夹'):txtBtn('browseAll','rotate-ccw','查看全部采样')}</div>`
  paintBatch($$('.rec',box).map((el,i)=>[$('.wave',el),ghosts[i].wave]))
  playIcons();drawAudition();restore()
  if(!background)cardsReady()
  return true
 }catch(error){
  if(stale()||background)return
  cardMove=null;cardsReady()
  ghosts=[];$('#recCount').textContent='';box.innerHTML=`<div class="emptyRec">${ic('circle-alert',22)}<p>${E(error.message||'读取采样失败')}</p>${txtBtn('browseRetry','refresh-cw','重试')}</div>`
 }finally{if(browseLoading===token)browseLoading=0}
}
async function stepCards(dir){
 if(searchDelay)browseSearch()
 else if(recIntentTimer)recommendations()
 if(cardsPending){
  if(!cardMove||cardMove.serial!==stepSerial||!cardMove.valid()){
   cardMove={index:null,dirs:[],serial:++stepSerial,valid:playbackGuard(),follow:false}
  }
  cardMove.dirs.push(dir);return
 }
 const follow=auditionState()
 const i=ghosts.findIndex(c=>follow?mixAudition.matches(c):sameTune(current,c))
 const gap=browsing?browserState.gap:recGap
 if(i<0&&!follow&&gap&&sameTune(gap.clip,current)){
  const index=clamp(gap.index-(dir<0?1:0),0,(browsing?browserState.total:ghosts.length)-1)
  return applyCardMove({index,dirs:[],follow:false})
 }
 return applyCardMove({index:i<0?null:i+(browsing?browserState.offset:0),dirs:[dir],follow:!!follow})
}
async function applyCardMove(move){
 const offset=browsing?browserState.offset:0,total=browsing?browserState.total:ghosts.length
 if(!total||view!=='studio')return
 const target=move.dirs.reduce((i,d)=>i==null?offset:clamp(i+d,0,total-1),move.index)
 if(target==null||move.dirs.length&&target===move.index&&!move.crossed)return
 const next=target-offset
 if(next<0||next>=ghosts.length){
  if(!browsing)return
  // Start only one page request. Further keys accumulate from the absolute
  // target, including reversals, while the bridge is returning this page.
  const page=browseResults(Math.floor(target/browseLimit)*browseLimit)
  cardMove={index:target,dirs:[],crossed:true,follow:move.follow,serial:++stepSerial,valid:playbackGuard()}
  return page
 }
 const c=ghosts[next];if(!c)return
 $('.rec[data-r="'+next+'"]')?.scrollIntoView({block:'nearest'})
 if(move.follow){
  if(mixAudition.matches(c))return
  selectClip(c);return auditionClip(c)
 }
 if(prefs.auto)return listen(c,-1,0)
 selectClip(c)
}
function addCard(c,g,{drag=false,place=null}={}){
 if(!c)return
 // The bottom player can reuse a library preview of this file. Prefer the
 // current card's tempo and role so A, the plus button and drag agree.
 const card=ghosts.find(item=>sameTune(c,item))
 const group=g||(card?(browsing?browserGroup():focusedGroup):null)
 return addClips([card||c],group,false,{followAdd:!drag,place})
}
const heavyBass='Heavy Bass'
const refStyle=s=>s?.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu,'')==='heavybass'?heavyBass:s
const hasHeavyBass=()=>Object.entries(stats.styles||{}).some(([s,n])=>refStyle(s)===heavyBass&&n>0)
const MORE_STYLES='__sonora_more_styles__'
function libraryStyles(){
 const list=typeof inferredStyles==='function'?inferredStyles(Infinity):Object.keys(stats.styles||{}).filter(k=>stats.styles[k]>0)
 return [...new Set(list.map(refStyle))]
}
function styleOptions(){
 const all=libraryStyles(),styles=all.slice(0,5),selected=refStyle(mix.style)
 if(selected&&!styles.includes(selected)&&(all.includes(selected)||mix.list.some(t=>refStyle(trackPackStyle(t))===selected)||!stats.total&&mix.list.length&&mix.styleAuto===false)){
  styles.unshift(selected);styles.length=Math.min(styles.length,5)
 }
 const options=Object.fromEntries(styles.map(s=>[s,s]))
 if(all.some(s=>!styles.includes(s)))options[MORE_STYLES]='更多曲风…'
 return options
}
function browseStyles(el){
 el.value=mix.styleAuto?AUTO_PACK_STYLE:refStyle(mix.style)
 pop(el,'<input id="findOpt" placeholder="搜索已导入的曲风" autocomplete="off"><div class="opts" id="options">'+libraryStyles().map(s=>'<button class="item" data-a="chooseReference" data-v="'+E(s)+'">'+E(s)+'</button>').join('')+'</div>')
 const f=$('#findOpt')
 f.oninput=()=>{$$('#options button').forEach(b=>b.hidden=!b.dataset.v.toLowerCase().includes(f.value.trim().toLowerCase()))}
 f.focus()
}
function recMenu(){
 const g=focusedGroup,atmo=g==='fx'&&!!recPart
 $('#groupTabs').innerHTML=Object.entries(groups).map(([k,[title,id,tint]])=>`<button class="${g===k&&!atmo?'chosen':''}" data-a="focus" data-g="${k}" title="${title}" aria-label="${title}" aria-pressed="${g===k&&!atmo}" style="--cc:${tint}">${ic(id,18)}</button>`).join('')+`<button data-a="focusAtmos" title="氛围铺底、声音纹理、环境拟音" class="${atmo?'chosen':''}" aria-pressed="${atmo}" style="--cc:${color('ambient')}">氛围</button>`
 const opts=(keys,labels)=>Object.fromEntries(keys.split(' ').map(k=>[k,labels[k]]))
 const select=(id,name,list,val,empty)=>`<select id="${id}" title="${name}" aria-label="${name}">${selectOpts(list,val,empty)}</select>`
 const types=groups[g][3],isDrum=g==='drums',available=isDrum?drumParts:g==='fx'?atmosphereParts:null
 const shortcuts=isDrum?{kick:'Kick',snare:'Snare',hat:'Hi-hat',shaker:'Shaker'}:g==='fx'?{ambient:'氛围',texture:'纹理',foley:'拟音'}:{}
 const chips=available?`<div class="quickParts" aria-label="${isDrum?'常用鼓件':'氛围声音'}">${Object.entries(shortcuts).map(([k,title])=>`<button data-a="recPart" data-v="${k}" aria-pressed="${recPart===k}" title="${partNames[k]}">${title}</button>`).join('')}</div>`:''
 const part=available?select('recPart','细分乐器或氛围音',available,recPart,isDrum?'全部鼓件':'全部音效'):''
 const category=types.includes(' ')?select('subType','乐器类别',opts(types,cats),subType,'类别'):''
 const purpose=g==='other'?'':select('recRole','编曲用途',opts(roleChoices[g],roleLabels),recRole,'用途')
 const kind=select('recKind','采样类型',recKinds,recKind,'类型')
 const intentBox=`<div class="recIntentWrap ${recIntent?'filled':''}">${ic('sparkles',14)}<input id="recIntent" autocomplete="off" spellcheck="false" maxlength="80" value="${E(recIntent)}" placeholder="输入需求，如：温暖钢琴、柔和氛围、水声、短底鼓…">${btn('clearIntent','x','清除需求','',13)}</div>`
 const title=`<div class="recLine"><b>${g==='fx'?'音效与氛围':groups[g][0]+'推荐'}</b>${select('recMode','曲风匹配范围',recModes,recMode)}</div>`
 const controls=`${chips}<div class="recFilters">${available?part+kind:category+purpose+kind}</div>${available&&!recPart?`<div class="recFilters">${category+purpose}</div>`:''}<div id="recHint" aria-live="polite"></div>`
 const box=$('#recType'),wrap=$('.recIntentWrap',box)
 if(wrap&&document.activeElement?.id==='recIntent'){
  // Keep the live input node, IME and selection while changing instrument tabs.
  for(const el of [...box.children])if(el!==wrap)el.remove()
  wrap.insertAdjacentHTML('beforebegin',title);wrap.insertAdjacentHTML('afterend',controls)
 }else box.innerHTML=title+intentBox+controls
 if(onlyLoop(recPart))$('#recKind').disabled=true
}
function recTrack(t){
 const {id,category,kind,path,role,key,key_mode,name,group}=t
 // Use the playback grid. All positions and repeat are beats, duration is
 // rendered seconds. A step is 1/4 beat. Zero repeat without steps plays once.
 const duration=t.render.duration||t.duration||0,beats=t.render.beats||duration/beatSecs()
 let startBeat,endBeat
 for(const [at] of trackEvents(t)){
  startBeat??=at
  endBeat=Math.min(mixLen(),at+duration/beatSecs())
 }
 return {id,category,kind,path,role,key,key_mode,name,group,pitch:t.pitch||0,
  ...manualPositions(t),gain:gainOf(t),pan:t.pan||0,offset:t.offset||0,repeat:t.steps?0:interval(t),steps:t.steps?[...t.steps]:null,
  source:t.source??null,tempo:mix.tempo,loop:kind==='loop',duration,beats,startBeat,endBeat}
}
function arrangement(){
 const active=mix.list.filter(t=>t.render&&!t.error&&!t.pending&&audible(t)).map(recTrack)
 const supplement=recMode==='smart'&&mix.style?{supplement:true}:{}
 return {group:focusedGroup,part:recPart,intent:recIntent.trim(),keyMode:mix.keyMode||'auto',limit:24,category:subType,role:recRole,kind:recKind,mode:recMode,style:refStyle(mix.style),...supplement,bpm:mix.tempo,bars:mix.bars,key:mix.key,exclude:mix.list.map(t=>t.id).filter(Boolean),paths:mix.list.map(t=>t.path),active}
}
function pauseSuggestions(){
 if(browsing||mini||view!=='studio')return
 clearTimeout(recTimer);ghostId++;recDeferred=false;recSignature=''
}
function refreshSuggestions(){
 if(browsing)return
 if(mini||view!=='studio'||!$('#suggestions'))return
 if(mix.list.some(t=>t.pending))return pauseSuggestions()
 const next=JSON.stringify(arrangement())
 if(next===recSignature)return
 pauseSuggestions();recSignature=next
 recTimer=setTimeout(refreshCards,260)
}
function refreshCards(){
 if(browsing)return
 if(mini||view!=='studio')return
 // Keep the active card and its cancel button until the audition ends.
 if(mixAudition?.state()||mixAudition?.transferTarget()){recDeferred=true;return}
 if(localDrag||(isPlaying()||loadingAudio)&&ghosts.some(c=>c.id===current?.id)){
  recTimer=setTimeout(refreshCards,250);return
 }
 // An arrangement edit should not replace a committed page with a spinner.
 if(!searchDelay)recommendations(false,!cardsPending&&!!recPageSignature,cardsPending)
}
function resetSuggestions(){clearTimeout(recTimer);clearTimeout(ghostTimer);clearTimeout(recIntentTimer);recIntentTimer=0;ghostId++;recDeferred=cardsPending=false;cardMove=null;recSignature=recPageSignature='';recSeen=[];ghosts=[];mixAudition?.stop()}
function recChange(id,value){
 if(id==='recMode')recMode=value
 else if(id==='recPart'){
  recPart=value;subType='';recRole=''
  if(onlyLoop(value))recKind='loop'
 }else if(id==='subType'){subType=value;recRole='';recPart=''}
 else if(id==='recRole')recRole=value
 else if(id==='recKind')recKind=value
 else return
 if(['recPart','subType','recRole'].includes(id))recIntent=''
 return recommendations()
}
function setRecIntent(value,immediate=false){
 invalidateCards();clearTimeout(recTimer)
 if(searchDelay)clearText()
 recIntent=value
 clearTimeout(recIntentTimer)
 const wrap=$('.recIntentWrap');if(wrap)wrap.classList.toggle('filled',!!value.trim())
 const inp=$('#recIntent');if(inp&&inp.value!==value)inp.value=value
 if(immediate)return recommendations()
 recIntentTimer=setTimeout(()=>recommendations(),260)
}
function focusGroup(g,part=''){
 if(!groups[g]||!browsing&&!searchDelay&&!recIntent&&g===focusedGroup&&recPart===part)return
 endBrowsing()
 recIntent=''
 focusedGroup=g;subType='';recRole='';recKind='';recPart=part;$$('.group').forEach(el=>el.classList.toggle('highlight',el.dataset.g===g));return recommendations()
}
function contextHint(r){
 if(recMode==='strict'&&!mix.style)return '先在上方选择参考曲风'
 if(refStyle(mix.style)===heavyBass&&['smart','strict'].includes(recMode)){
  const prefix=r.intent?'按「'+r.intent+'」筛选 · ':''
  if(!hasHeavyBass()&&!r.items.some(c=>c.match==='exact'))return prefix+(recMode==='strict'?'仅限明确标注 Heavy Bass 的采样':'Heavy Bass 仅作近邻参考 · 智能补位')
  if(recMode==='smart'&&r.relatedCount)return prefix+'Heavy Bass 优先 · 近邻曲风补位'
 }
 if(r.intent)return '按「'+r.intent+'」筛选'+(recMode==='wide'?' · 不限曲风':recMode==='flex'?' · 只看通用':mix.style?(recMode==='strict'?' · 仅选 '+mix.style:' · '+mix.style+' 优先'):'')
 if(recMode==='smart'&&mix.style&&r.compatibleCount&&!r.matched)return '本批暂无 '+mix.style+' 标注 · 可试听未标曲风素材'
 if(recPart&&recMode==='smart'&&mix.style)return partNames[recPart]+' · '+mix.style+' 优先'
 if(recMode==='wide')return '不限曲风 · 放宽速度和长度'
 if(recPart)return partNames[recPart]+(recKind?' · '+recKinds[recKind]:'')
 if(mix.keyMode!=='any'&&r.conflict&&['bass','melody','vocal'].includes(focusedGroup))return mix.key?'轨道调性不同，按参考调筛选':'轨道调性有冲突，请指定参考调'
 if(mix.keyMode!=='any'&&['bass','melody','vocal'].includes(focusedGroup)&&(mix.key||r.inferredKey))return (mix.key?'参考调 ':'跟随轨道 ')+(mix.key||r.inferredKey)+(mix.keyMode==='match'?' · 原调与关系调':' · 自动变调')
 if(!subType&&!recRole){
  if(focusedGroup==='drums'&&r.hasGroove)return '已有主鼓，优先补高频节奏与打击乐细节'
  if(focusedGroup==='drums'&&r.hasTop&&!r.hasKick&&recKind!=='loop')return '已有高频节奏，优先补底鼓'
  if(focusedGroup==='drums'&&r.hasKick&&r.hasBackbeat)return '已有底鼓和军鼓/拍手，优先补节奏细节'
  if(focusedGroup==='drums'&&r.hasKick)return '已有底鼓，优先补军鼓、拍手与高频节奏'
  if(focusedGroup==='bass'&&r.hasLow)return '已有低频，优先补中频贝斯'
  if(focusedGroup==='melody'&&r.hasChords)return '已有和弦，优先补旋律、琶音或叠层乐器'
 }
 if(recMode==='flex')return '只看通用采样 · 保留原曲风标签'
 if(r.inferredKey&&mix.keyMode!=='any')return '跟随可听轨道的调性 · '+r.inferredKey
 if(recMode==='strict')return '仅匹配明确标注的 '+mix.style
 if(!mix.style)return '可选参考曲风 · 跟拍试听不写入工程'
 return mix.style+' 优先 · 按编曲分工搭配'
}
function recEmpty(r){
 const noLibrary=!stats.roots.length
 const needsSmart=!noLibrary&&recMode==='strict'&&refStyle(mix.style)===heavyBass&&!hasHeavyBass()
 let reason=noLibrary?'添加采样目录后即可推荐。':recMode==='strict'&&!mix.style?'严格匹配需要先选择参考曲风。':mix.keyMode!=='any'&&r.conflict&&!mix.key&&['bass','melody','vocal'].includes(focusedGroup)?'当前可听轨道调性不同，请指定参考调。':recMode==='flex'?'这个组合下没有可确认的通用采样。':recMode==='strict'?'未找到同时满足风格标注、节拍和调性条件的素材。':'没有适合当前分工、速度和调性的可用采样。'
 if(needsSmart)reason='库中还没有 Heavy Bass 标签。切换到「智能搭配」可开启近邻补位。'
 return `<div class="emptyRec">${ic('folder-search',24)}<b>暂无匹配</b><p>${E(reason)}</p>${noLibrary?txtBtn('folders','folder-plus','添加文件夹'):needsSmart?txtBtn('recSmart','sparkles','切换到智能搭配'):recMode!=='wide'?txtBtn('recWide','search','放宽风格和速度'):recPart||recRole||recKind||subType||recMode!=='smart'?txtBtn('recReset','rotate-ccw','恢复智能搭配'):txtBtn('browseAll','library','浏览采样库')}</div>`
}
function pronouncedTail(c){
 // The thumbnail contains peaks, not PCM energy. Use it only for an audition hint.
 const m=c.measure,w=c.wave,d=c.duration
 if(c.kind!=='shot'||!['snare','clap'].includes(c.category)||!m||!(m.end-m.lead>=320)||!(d>.22&&d<=.6)||w?.length!==240)return false
 const start=Math.ceil(.22*w.length/d)
 let all=0,tail=0
 for(let i=0;i<w.length;i++){const power=w[i]*w[i];all+=power;if(i>=start)tail+=power}
 return all>0&&tail>=.15*all
}
function measureNote(c){
 const m=c.measure
 if(!m)return ''
 const short=c.kind==='shot'&&c.duration>0&&c.duration<=Math.min(16,1280000/(c.rate||44100))
 const span=short&&Number.isFinite(m.end)&&Number.isFinite(m.lead)&&m.end>m.lead?'有效声长约 '+fmt(m.end-m.lead)+' ms':''
 const band=(label,v)=>Number.isFinite(v)&&v>=0&&v<=100?label+' '+v+'%':''
 return [span,band('低频',m.low),band('高频',m.high)].filter(Boolean).join(' · ')
}
function recDuration(c){return Number.isFinite(c.duration)&&c.duration>0?secs(c.duration):''}
function recProof(c){
 const from=sourceLabels[c.style_source]||'来源待确认',style=c.matchStyle||''
 if(c.match==='compatible')return [c.reason||'可搭配（未标曲风）',['可搭配（未标曲风）',c.reason,measureNote(c)].filter(Boolean).join(' · ')]
 if(c.match==='flex'&&pronouncedTail(c))return ['跨风格 · 留意尾音',[c.flex==='user'?'手动标为通用':'通用候选',c.styles?.length?'原标签 '+c.styles.join('、'):'无风格标注',measureNote(c),'后段波形较强，跟拍听尾音会不会盖住下一击'].join(' · ')]
 if(c.match==='flex')return ['跨风格 · '+(flexLabels[c.flex]||'通用'),[flexLabels[c.flex],c.styles?.length?'原标签 '+c.styles.join('、'):'无风格标注',measureNote(c)].filter(Boolean).join(' · ')]
 const proof=c.match==='family'?'子风格':c.match==='related'?'近邻':c.match==='exact'?'同风格':''
 const name=[proof||(c.match==='open'&&mix.style&&recMode==='smart'?'拓展':''),style].filter(Boolean).join(' · ')||'未限定风格'
 const detail=c.reason?c.reason+' · '+(style?name+' · '+from:name):style?name+' · '+from:'没有可靠风格标注'
 return [name,detail]
}
function recCard(c,i){
 const [proof,help]=browsing?[c.pack||'查看详情',c.pack||c.path]:recProof(c),loop=c.kind==='loop',bar=c.beats/4
 const span=loop?(!(bar>0)?'循环':bar>mix.bars?'取前 '+mix.bars+' 小节':bar>=1&&Number.isInteger(bar)?bar+' 小节':fmt(c.beats)+' 拍'):'单次'
 const role=roleLabels[c.role],part=cats[c.category],lead=role&&role!==part&&c.role!=='hit'?role:part
 const key=c.pitch?'':c.key_source==='offset'?(c.key||'')+' +50¢':c.key?({pitch:'主音 ',relative:'关系调 ',tonic:'同调 '}[c.harmony]||'')+c.key:''
 const rate=c.bpm&&c.effectiveBpm?c.effectiveBpm/c.bpm:1,tempo=loop&&(c.effectiveBpm||c.bpm)?fmt(c.effectiveBpm||c.bpm)+' BPM'+(rate>1.5?' · '+fmt(c.bpm)+' 原速 ×2':rate<.75?' · '+fmt(c.bpm)+' 原速 ÷2':''):''
 const desc=(browsing?[partNames[browserState.part]?.split(' ').at(-1)||part,recKinds[c.kind],tempo,key,recDuration(c)]:[(!recIntent.trim()&&partNames[recPart]?.split(' ').at(-1))||lead,span,tempo||recDuration(c),key]).filter(Boolean).join(' · ')
 // Compatible cards already use the reason as their evidence button.
 const reason=c.match==='compatible'?'':c.reason
 const fit=browsing?'':[reason,c.fit!==c.reason?c.fit:''].filter(Boolean).join(' · ')
 return `<div class="rec" data-id="${c.id}" data-r="${i}" data-a="recListen" draggable="true" style="--cat:${color(c.category)}" title="${E(c.name)}&#10;${E(part)} · ${E(role)} · ${E(help)}&#10;拖入左侧分组"><div class="recHead">${btn('recListen','play','单独试听','roundPlay',12,true)}<b data-a="recListen">${E(c.name)}</b>${btn('recAdd','plus','加入工作台','',17)}</div>${waveform(c,'recSeek')}${c.pitch?`<div class="transposeNote" title="试听和加入工作台时均应用变调">${ic('music-2',12)}${E(pitchText(c))}${c.harmony==='relative'?' · 关系调':''}</div>`:''}<small title="${E(desc)}">${E(desc)}</small>${fit?`<div class="recFit">${E(fit)}</div>`:''}<div class="recFoot">${btn('recFav','heart',c.fav?'取消收藏':'收藏','recFav'+(c.fav?' liked':''),14,!!c.fav,'aria-pressed="'+!!c.fav+'"')}<button class="recEvidence${browsing?'':' labelled'}" data-a="recDetail" title="${E(help)} · 查看详情">${E(proof)}</button><button class="previewBeat" data-a="recAudition" title="跟随工作台节拍试听，再点一次取消" aria-pressed="false">${ic('activity',14)} 跟拍</button></div></div>`
}
function drawAudition(){
 if(mini||view!=='studio')return
 const state=auditionState()
 const counts=new Map()
 for(const t of mix.list)counts.set(t.path,(counts.get(t.path)||0)+1)
 if(!state&&recDeferred){recDeferred=false;recTimer=setTimeout(refreshCards,110)}
 for(const el of $$('.rec')){
  const clip=ghosts[+el.dataset.r],live=state&&mixAudition.matches(clip),b=$('.previewBeat',el)
  if(!b)continue
  const pattern=live&&auditionPattern(clip),carried=state&&mixAudition.carrying(clip)
  const marker=$('.carryLabel',el)
  if(carried&&!marker){
   const badge=document.createElement('span'),head=$('.recHead',el)
   badge.className='carryLabel';badge.textContent='在播'
   if(head)head.insertBefore(badge,$('[data-a=recAdd]',head))
  }else if(!carried&&marker)marker.remove()
  const label=!live?'跟拍':state.pending?'载入中':state.waiting?'等拍中':state.playing?'取消':'已暂停'
  const name=carried?'保留正在播放的循环，取消换样':!live?'跟随工程试听，不写入轨道':state.pending?'取消载入':state.waiting?'已就绪，将按节奏进入 · 再点取消':pattern?.repeat?'每 '+pattern.repeat+' 拍，偏移 '+pattern.offset+' 拍 · 再点取消':'再点取消跟拍'
  const stKey=live?(state.pending?'p':state.waiting?'w':state.playing?'y':'n'):'0'
  if(b.dataset.st!==stKey){b.dataset.st=stKey;b.innerHTML=ic(live?'square':'activity',live?11:14,!!live)+' '+label;b.setAttribute('aria-pressed',String(!!live))}
  if(b.title!==name)b.title=name
  el.classList.toggle('following',!!live)
  const add=$('.recHead [data-a=recAdd]',el)
  if(add&&clip){
   const used=counts.get(clip.path)||0,full=mix.list.length>=MAX_TRACKS
   if(add.disabled!==full)add.disabled=full
   add.classList.toggle('used',used>0)
   const title=full?'工作台已满 '+MAX_TRACKS+' 轨':pattern?'按刚听到的节奏加入工作台':used?'已加入 '+used+' 次 · 再加一轨':'加入工作台 · A'
   if(add.title!==title){add.title=title;add.setAttribute('aria-label',title)}
  }
 }
}
const matchTiers=['exact','related','compatible']
function recSections(items){
 // Keep one flat card index for auditioning, keyboard selection and dragging.
 const labels={exact:'同风格',related:'近邻曲风',compatible:'可搭配'}
 const tiers=matchTiers.filter(kind=>items.some(c=>c.match===kind))
 return tiers.map((kind,i)=>{
  const start=items.findIndex(c=>c.match===kind),next=tiers[(i+1)%tiers.length]
  const end=i===tiers.length-1?items.length:items.findIndex(c=>c.match===next)
  const id='rec-'+kind,title=kind==='compatible'?'可搭配（未标曲风）':labels[kind]
  const link=tiers.length>1?`<button class="recJump" data-rec-jump="${next}" title="跳至${labels[next]}">${labels[next]}${ic(end<items.length?'arrow-down':'arrow-up',12)}</button>`:''
  return `<section class="recSection" data-match="${kind}" aria-labelledby="${id}"><div class="recSectionTitle"><h4 id="${id}">${title}</h4><span>${end-start}</span>${link}</div>${items.slice(start,end).map((c,i)=>recCard(c,start+i)).join('')}</section>`
 }).join('')
}
async function recommendations(swap=false,background=false,retry=false){
 if(mini||view!=='studio'||!$('#suggestions'))return
 if(browsing)return swap?browseShuffle():browseResults(browserState.offset,background)
 // Let a musician finish listening while an index refresh runs in the background.
 const busy=()=>cardsPending||mixAudition?.state()||isPlaying()||loadingAudio||localDrag||recIntentTimer||$('#suggestions .spin')
 if(background&&busy())return
 if(!background&&searchDelay)clearText()
 clearTimeout(recIntentTimer);recIntentTimer=0
 clearTimeout(recTimer);recDeferred=false
 const query=arrangement(),signature=JSON.stringify(query),box=$('#suggestions')
 recSignature=signature
 if(!background&&!retry){
  // Preserve a requested batch and queued arrows across an arrangement rebuild.
  // A group or filter change invalidates the old page before its reply arrives.
  const advance=swap&&(!cardsPending||pendingSwap)
  invalidateCards();pendingSwap=advance
  mixAudition?.stop()
  if(ghosts.some(c=>c.id===current?.id)&&(isPlaying()||loadingAudio))stopPlayer()
 }
 // Exclude only cards committed for this query. A new filter can have a
 // pending request while the user clicks next, or the old page can still be visible.
 const prior=background?recSeen.slice():pendingSwap?[...new Set([...recSeen,...ghosts.map(c=>c.id)])]:[]
 const token=++ghostId,stale=()=>token!==ghostId||view!=='studio'||!box.isConnected||query.intent!==recIntent.trim()
 if(!background&&!retry){
  const keepFocus=document.activeElement?.id==='recIntent'
  markMode();if(!keepFocus)recMenu();box.innerHTML=`<div class="center"><div class="spin"></div>正在匹配采样</div>`
 }
 if(mix.list.some(t=>t.pending))return pauseSuggestions()
 if(swap)recSeed++
 try{
  // The generation identifies an RPC, not an arrangement. It must advance on
  // a wraparound request too, without invalidating the arrangement signature.
  const request=async exclude=>{
   const r=await rpc('recommend',{...query,seed:recSeed,exclude,recGen:++recGen})
   if(stale()||r.cancelled)return null
   if(query.mode==='strict')r.items=r.items.filter(c=>query.style&&c.match==='exact')
   else if(query.supplement)r.items=r.items.filter(c=>matchTiers.includes(c.match)).sort((a,b)=>matchTiers.indexOf(a.match)-matchTiers.indexOf(b.match))
   else r.items=r.items.filter(c=>c.match!=='compatible'&&c.match!=='related')
   return r
  }
  let r=await request(query.exclude.concat(prior))
  if(!r||stale())return
  if(prior.length&&!r.items.length){
   r=await request(query.exclude);if(!r||stale())return
   prior.length=0
   if(r.items.length&&!background)toast('已看完当前条件下的推荐，重新开始')
  }
  if(background){
   await waitForCardRelease(stale)
   if(stale())return
   if(busy()){
    if(signature!==recPageSignature)recTimer=setTimeout(refreshCards,250)
    return
   }
  }
  if(r.intentGroup&&groups[r.intentGroup]&&r.intentGroup!==focusedGroup){
   // An instrument named in the request can override the original tab. Keep
   // the rack, filters, and all implicit add destinations on the same group.
   focusedGroup=r.intentGroup;subType='';recPart='';recRole=''
   recSignature=JSON.stringify(arrangement())
   markMode();recMenu()
  }else if(!$('#recHint'))recMenu()
  recPageSignature=recSignature;recSeen=prior;pageNumber=!prior.length?1:background?pageNumber:pageNumber+1
  const hint=$('#recHint');hint.textContent=hint.title=contextHint(r);hint.classList.toggle('warning',!!r.conflict&&mix.keyMode!=='any'&&['bass','melody','vocal'].includes(focusedGroup))
  hint.classList.toggle('heavy',query.style===heavyBass&&['smart','strict'].includes(query.mode))
  const counter=$('#recCount');if(counter)counter.textContent=r.items.length+' 条'+(pageNumber>1?' · 第 '+pageNumber+' 批':'')
  const more=$('[data-a="another"]',$('.ideaTop'));if(more){more.title=r.hasMore?'换一批':'已到最后一批 · 重新开始';more.setAttribute('aria-label',more.title)}
  const restore=cardPosition(box,background)
  if(background){
   // Anchor a removed selection to its surviving neighbours. Earlier adds
   // can move the gap again, even after the selected card has disappeared.
   const i=ghosts.findIndex(c=>sameTune(c,current))
   const slot=i>=0?i:sameTune(recGap?.clip,current)?recGap.index:-1
   recGap=null
   if(slot>=0&&!r.items.some(c=>sameTune(c,current))){
    const index=c=>r.items.findIndex(item=>sameTune(c,item))
    const next=ghosts.slice(slot).map(index).find(n=>n>=0)
    const prev=ghosts.slice(0,slot).map(index).findLast(n=>n>=0)
    recGap={clip:current,index:next??(prev??-1)+1}
   }
  }
  ghosts=r.items
  const advice=typeof r.advice==='string'&&r.advice.trim()?`<div class="recAdvice">${ic('sparkles',15)}<span>${E(r.advice.trim())}</span></div>`:''
  box.innerHTML=advice+(ghosts.length?(query.supplement?recSections(ghosts):ghosts.map(recCard).join(''))+txtBtn('another','refresh-cw',r.hasMore?'换一批':'已看完 · 再听一轮','recNext'):recEmpty(r))
  for(const jump of $$('[data-rec-jump]',box))jump.onclick=()=>{
   const section=$('.recSection[data-match="'+jump.dataset.recJump+'"]',box)
   section?.scrollIntoView({block:'start'})
   $('.recJump',section)?.focus({preventScroll:true})
  }
  paintBatch($$('.rec',box).map((el,i)=>[$('.wave',el),ghosts[i].wave]));playIcons();drawAudition();restore()
  if(!background)cardsReady()
 }catch(error){
  if(stale()||background)return
  cardMove=null;cardsReady()
  ghosts=[];box.innerHTML=`<div class="emptyRec">${ic('circle-alert',22)}<p>${E(error.message||'暂时无法读取推荐')}</p>${txtBtn('another','refresh-cw','重试')}</div>`
 }
}
function recReset(){recPart='';recIntent='';recRole='';recMode='smart';recKind='';subType='';return recommendations()}
function clipGuidance(c){
 const m=c.measure,role=roleLabels[c.role]||'暂未判断',source=sourceLabels[c.style_source]||'未标注'
 const meta=[role,c.styles?.length?'风格来自'+source:'未标曲风',c.key_source==='offset'?'名称标有 +50 音分，已排除调性匹配':c.key&&!c.key_mode?'仅识别主音':''].filter(Boolean)
 const clipped=c.duration>Math.min(16,1280000/(c.rate||44100))
 const info=m&&[m.peak,m.lead,m.hits].every(Number.isFinite)?[recDuration(c),(clipped?'片段':'')+'峰值 '+m.peak+' dBFS','前置 '+fmt(m.lead)+' ms',m.hits+' 处起音'].filter(Boolean).join(' · '):'未获取波形测量数据'
 const tail=pronouncedTail(c)
 const note=c.duplicate_conflict?'同音频副本标有'+(c.category==='hat'?'开镲':'音名')+'，暂不自动推荐为通用音色。':tail?'后段波形较强，跟拍听听尾音会不会盖住下一击。':''
 const band=m&&m.end>m.lead?measureNote(c):''
 const reason=c.manual?.usage==='special'?'已排除通用推荐':c.flex==='user'?'手动标为通用':c.flex?(tail?'通用候选 · 留意尾音':'通用候选 · '+(flexLabels[c.flex]||c.flex)):'未标为通用'
 return `<div class="proof"><div><b>${E(reason)}</b><span>${E(meta.join(' · '))}</span></div><small>${E(info)}</small>${band?`<small title="按响度较高的声道估计能量占比。低频低于 165 Hz，高频高于 3500 Hz。长音频只测开头片段。">${E(band)}</small>`:''}${note?`<small class="warnNote">${E(note)}</small>`:''}</div>`
}
