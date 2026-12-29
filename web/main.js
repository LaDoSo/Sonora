'use strict'
let hoverTarget='',lastDrop=0,localDrag=null,arm=null,wasDragging=false,oldVol=.72,volumeDelay,refreshAfter,ready=false
let dragSerial=0,dragPending=null
// Placement uses the same beat origin as the scheduler, on both windows.
// Sixteenth-note snap. Alt fine-tunes clips, Shift fine-tunes ruler seeks and external drops.
function gridBeat(raw,free){
 const scale=free?100:4
 return Math.max(0,Math.min(mixLen()*scale-1,Math.round(raw*scale)))/scale
}
function timelineRect(lane){
 return (lane.querySelector('.tapeInner')||lane).getBoundingClientRect()
}
function dropPlace(e){
 const lane=e.target.closest('.tape,.ruler')
 if(!lane||!mixerVisible())return null
 const {left,width}=timelineRect(lane)
 if(!width)return null
 return {offset:gridBeat((e.clientX-left)/width*mixLen(),e.shiftKey),bars:mix.bars}
}
let guide=null,slide=null
function placementBounds(lane){
 const group=lane?.closest('.group')
 if(group?.localView?.zoom>1){
  const tape=timelineRect(lane),area=group.getBoundingClientRect(),viewport=lane.getBoundingClientRect(),rack=$('#rack').getBoundingClientRect()
  const bottom=Math.max(rack.top,$('.groupZoomBar',group).getBoundingClientRect().bottom)
  return {ruler:{left:tape.left,width:tape.width,bottom},height:Math.max(0,Math.min(area.bottom,rack.bottom)-bottom),viewport}
 }
 const ruler=$('#rackBar .ruler').getBoundingClientRect()
 return {ruler,height:Math.max(0,$('#rack').getBoundingClientRect().bottom-ruler.bottom)}
}
function showPlacement(place,free,geometry){
 if(!place){guide?.remove();guide=null;return}
 const {ruler,height}=geometry||placementBounds()
 const rawX=ruler.left+ruler.width*place.offset/mixLen()
 const x=geometry?.viewport?clamp(rawX,geometry.viewport.left,geometry.viewport.right):rawX
 if(!guide){
  guide=document.createElement('div');guide.className='placeGuide'
  guide.append(document.createElement('b'));document.body.append(guide)
 }
 const tag=guide.firstChild,label=place.label||beatLabel(place.offset)+(free?' · 自由':' · 1/16')
 if(tag.textContent!==label)tag.textContent=label
 tag.style.left=clamp(x,116,innerWidth-116)-x+'px'
 Object.assign(guide.style,{left:'0px',transform:'translate3d('+x+'px,0,0)',top:ruler.bottom+'px',height:height+'px'})
}
function blockBeat(t,block,e){
 if(!block)return t.offset
 if(block.dataset.period){
  const r=timelineRect(block.closest('.tape')),beat=(e.clientX-r.left)*mixLen()/r.width
  const period=interval(t)||mixLen()
  return t.offset+Math.max(0,Math.floor((beat-t.offset)/period))*period
 }
 return Number(block.dataset.at??t.offset)
}
function hitSource(t,from){
 return {uid:t.uid,anchor:t.offset,copies:t.copies?[...t.copies]:null,from,bars:mix.bars}
}
function startSlide(e,block,ruler){
 const tape=ruler||block.closest('.tape'),t=!ruler&&mix.list.find(t=>t.uid===target(tape).uid)
 if(!ruler&&(!t||t.steps||t.pending||t.error))return
 const rect=timelineRect(tape);if(!rect.width)return
 // Shift takes precedence even on an edge. A very short hit may be only a
 // few pixels wide. Alt is free movement, Shift on the ruler stays precise.
 const copy=!ruler&&(e.shiftKey?'hit':e.ctrlKey?'track':null)
 const edge=copy?null:e.target.closest('[data-edge]')?.dataset.edge
 const length=ruler?0:clipBeats(t),fullLength=ruler?0:fullClipBeats(t)
 const from=t?blockBeat(t,block,e):0,manual=!!block?.dataset.copy
 const s=slide={tape,block,blockStyle:block?.style.cssText,edge,length,fullLength,trim:t?[...trimRange(t)]:[0,1],stretch:clipStretchMode(),ruler,rect,geo:placementBounds(tape),inner:$('.tapeInner',tape),
  copy,manual,moveOne:manual||!!(t?.copies?.length&&!interval(t)),hit:t?hitSource(t,from):null,uid:t?.uid,offset:copy||manual?from:t?.offset,base:t?trackParams(t):null,bars:mix.bars,tempo:mix.tempo,
  x:e.clientX,at:e.clientX,free:ruler?e.shiftKey:e.altKey,pointer:e.pointerId}
 if(ruler||edge){
  e.preventDefault()
  return activateSlide(s)
 }
 s.hold=setTimeout(()=>{if(slide===s&&!s.moved&&s.tape.isConnected)activateSlide(s)},210)
}
function activateSlide(s){
 if(s.moved)return
 if(!s.tape.isConnected)return finishSlide()
 try{s.tape.setPointerCapture(s.pointer)}catch{return finishSlide()}
 s.moved=wasDragging=true;s.tape.classList.add('moving')
 if(s.copy)makeCopyGhost(s)
 paintSlide(s)
}
function makeCopyGhost(s){
 const ghost=s.ghost=s.block.cloneNode(true)
 ghost.className='block singleHit copyGhost'
 ghost.style.left=(s.hit.from*100/mixLen())+'%'
 if(s.block.dataset.period){
  const track=mix.list.find(t=>t.uid===s.uid)
  ghost.innerHTML=waveform({...track,wave:clipWave(track)},'m.cue')
  ghost.style.width=Math.max(.9,100*s.length/mixLen())+'%'
 }
 for(const node of ghost.querySelectorAll('[id]'))node.removeAttribute('id')
 for(const edge of ghost.querySelectorAll('.clipEdge'))edge.remove()
 s.inner.append(ghost)
}
function slidePosition(s,e){
 s.at=e.clientX;s.free=s.ruler?e.shiftKey:e.altKey
 if(!s.ruler&&!s.copy&&e.shiftKey){
  // Shift may be pressed after the mouse goes down. On a very short hit
  // the press often lands on a stretch handle, so restore its original
  // geometry before turning the in-flight stretch into a same-row copy.
  if(s.edge){
   s.block.style.cssText=s.blockStyle
   s.block.classList.remove('stretching','trimming')
   s.edge=null;delete s.start;delete s.lengthNext;delete s.trimNext
  }
  s.copy='hit';s.offset=s.hit.from
  if(s.moved){
   s.inner.style.removeProperty('transform');s.block.style.removeProperty('transform')
   makeCopyGhost(s)
  }
 }
}
function movingBlock(s){return s.ghost||(s.moveOne?s.block:s.inner)}
function paintSlide(s){
 s.frame=0
 const total=s.bars*4,delta=(s.at-s.x)*total/s.rect.width
 if(s.ruler){
  s.next=gridBeat((s.at-s.rect.left)*total/s.rect.width,s.free)
  scrubBeat=s.next;mixTick()
 }else if(s.edge){
  const left=s.edge==='left',span=s.trim[1]-s.trim[0],end=Math.min(total,s.offset+s.length)
  if(s.stretch){
   const max=Math.min(64,s.tempo*2)*span,min=Math.min(max,s.free?.01:.25)
   const raw=(left?s.offset:end)+delta,scale=s.free?100:4
   const snapped=Math.round(raw*scale)/scale
   s.next=left?clamp(snapped,Math.max(0,end-max),Math.max(0,end-min)):clamp(snapped,Math.min(total,s.offset+min),Math.min(total,s.offset+max))
   s.start=left?s.next:s.offset
   s.lengthNext=Math.max(.01*span,Math.round((left?end-s.next:s.next-s.offset)*10000)/10000)
   s.block.classList.add('stretching')
  }else{
   // The source window stays in the fully rendered clip. The opposite
   // boundary remains fixed; dragging outward restores source frames only.
   const full=s.fullLength,[a,b]=s.trim
   const min=Math.min(s.length,Math.max(.0001,1/(44100*beatSecs())))
   const scale=s.free?10000:1000
   const snap=n=>Math.round(n*scale)/scale
   if(left){
    const actualEnd=s.offset+s.length
    s.next=clamp(snap(s.offset+delta),Math.max(0,s.offset-a*full),Math.min(total-.0001,actualEnd-min))
    const first=clamp(a+(s.next-s.offset)/full,0,b-min/full)
    s.trimNext=canonicalClipTrim([first,b])
    s.start=s.offset+(first-a)*full
   }else{
    s.next=clamp(snap(end+delta),Math.min(total,s.offset+min),Math.min(total,s.offset+(1-a)*full))
    const last=clamp(a+(s.next-s.offset)/full,a+min/full,1)
    s.trimNext=canonicalClipTrim([a,last]);s.start=s.offset
   }
   const next=s.trimNext??[0,1]
   s.lengthNext=full*(next[1]-next[0])
   s.block.classList.add('trimming')
  }
  s.block.style.left=(s.start*100/total)+'%'
  s.block.style.width=(s.lengthNext*100/total)+'%'
 }else{
  s.next=gridBeat(s.offset+delta,s.free)
  const dx=(s.next-s.offset)*s.rect.width/total
  movingBlock(s).style.transform='translate3d('+dx+'px,0,0)'
 }
 const label=s.edge?(s.stretch?'拉伸至 ':'裁剪至 ')+Number(s.lengthNext.toFixed(4))+' 拍':s.copy?'复制 · '+beatLabel(s.next):''
 showPlacement({offset:s.next,label},s.free,s.geo)
}
// WebView2 can release capture before the matching pointerup (for example
// when a native hover arrives). Keep the document handlers alive for that
// release. A true cancel, blur, Escape or a new press still aborts at once.
function awaitSlideRelease(s){
 if(!s.tape.isConnected)return finishSlide()
 if(!s.releaseTimer)s.releaseTimer=setTimeout(()=>{if(slide===s)finishSlide()},2500)
}
function moveSlide(e){
 const s=slide
 if(!s.tape.isConnected||s.bars!==mix.bars||s.tempo!==mix.tempo)return finishSlide()
 if(!(e.buttons&1))return s.moved?awaitSlideRelease(s):finishSlide()
 if(s.releaseTimer){
  clearTimeout(s.releaseTimer);s.releaseTimer=0
  try{s.tape.setPointerCapture(s.pointer)}catch{awaitSlideRelease(s)}
 }
 slidePosition(s,e)
 if(!s.moved){
  if(Math.abs(s.at-s.x)<4)return
  return activateSlide(s)
 }
 if(!s.frame)s.frame=requestAnimationFrame(()=>{if(slide===s)paintSlide(s)})
}
function commitSlide(s,offset){
 if(offset!==s.offset)command('params',{uid:s.uid,params:{offset},base:{offset:s.offset},slideBars:s.bars}).catch(fail)
}
function finishSlide(e,commit=false){
 const s=slide
 if(!s||e&&s.pointer!==e.pointerId)return
 slide=null;clearTimeout(s.hold);clearTimeout(s.releaseTimer)
 if(s.frame)cancelAnimationFrame(s.frame)
 if(!s.moved)return
 const ok=commit&&s.tape.isConnected&&s.bars===mix.bars&&s.tempo===mix.tempo
 if(ok){slidePosition(s,e);paintSlide(s)}
 showPlacement(null);s.tape.classList.remove('moving')
 if(s.tape.hasPointerCapture(s.pointer))s.tape.releasePointerCapture(s.pointer)
 if(s.ruler){
  scrubBeat=null
  if(ok)command('seek',{p:s.next/mixLen()}).catch(fail)
  else mixTick()
  return
 }
 if(s.edge){s.block.style.cssText=s.blockStyle;s.block.classList.remove('stretching','trimming')}
 if(s.ghost)s.ghost.remove()
 else movingBlock(s).style.removeProperty('transform')
 if(!ok||s.at===s.x)return
 if(s.copy==='track')return command('duplicate',{uid:s.uid,slideBars:s.bars,origin:s.hit.anchor,offset:s.next}).catch(fail)
 if(s.copy==='hit'||s.manual)return command('hit',{...s.hit,mode:s.copy?'copy':'move',at:s.next}).catch(fail)
 if(s.edge){
  const span=s.trim[1]-s.trim[0],max=Math.min(64,s.tempo*2)
  const params=s.stretch?{offset:s.start,stretchBeats:clamp(Math.round(s.lengthNext/span*10000)/10000,.01,max)}:{offset:Math.max(0,Math.min(mixLen()-.0001,s.start)),trim:s.trimNext}
  return command('params',{uid:s.uid,slideBars:s.bars,edgeEdit:true,base:s.base,params}).catch(fail)
 }
 commitSlide(s,s.next)
}
function endSourceGesture(e){
 if(arm&&e.pointerId===arm.pointer)arm=null
 if(!dragPending||e.pointerId!==dragPending.pointer)return
 const {gesture}=dragPending;dragPending=null
 rpc('$dragCancel',{gesture}).catch(()=>{})
}
function cancelSourceGesture(){
 if(!arm&&!dragPending)return
 ++dragSerial;wasDragging=true;arm=null
 if(dragPending)endSourceGesture({pointerId:dragPending.pointer})
}
let gainPress=null
function interruptGainPress(gesture,value){
 if(gesture&&gainPress?.el.draggingGain===gesture)cancelGainPress(true,value)
}
function cancelGainPress(interrupt=false,replacement){
 const g=gainPress;if(!g)return
 gainPress=null
 const {el,where}=g,orig=el.gainAtPress,value=+el.value
 // Blur alone does not stop Chromium's native thumb while the mouse is held.
 // Transfer capture to the input until release if the pointer still exists.
 if(interrupt)try{el.setPointerCapture(g.pointer)}catch{}
 delete el.gainAtPress
 const gesture=el.draggingGain;if(!gesture)return
 delete el.draggingGain
 if((mini||replacement!=null)&&el.isConnected)updateFader(el.closest('.slider'),replacement??orig,!where.uid)
 if(replacement==null)command('adjust',{...where,k:'gain',gesture,value,cancel:true}).catch(fail)
}
function finishGainPress(e){
 const g=gainPress;if(!g||e.pointerId!==g.pointer)return
 // Chromium may fire change after lostpointercapture, or omit it entirely
 // when the thumb comes back to its starting value. Let change run first.
 setTimeout(()=>{if(gainPress===g)cancelGainPress()},0)
}
function beginWaveScrub(el,e){
 const action=el.dataset.a,idx=action==='seek'?+el.closest('.row').dataset.i:action==='deckSeek'?focusIndex:-1
 const clip=action==='seek'?rowClip(el.closest('.row')):action==='deckSeek'?current:detail
 if(!clip)return
 const from=view,serial=stepSerial,listVersion=ver,stillPlaying=playbackGuard()
 const valid=()=>el.isConnected&&view===from&&serial===stepSerial&&(action!=='seek'||listVersion===ver)&&stillPlaying()
 waveScrub={el,clip,idx,valid,pointer:e.pointerId,x:e.clientX,moved:false}
}
function finishWaveScrub(e,commit=false){
 const g=waveScrub
 if(!g||e&&g.pointer!==e.pointerId)return
 waveScrub=null
 if(g.el.hasPointerCapture(g.pointer))g.el.releasePointerCapture(g.pointer)
 // A different selection or stop during a press invalidates even its final click.
 const valid=g.valid()
 if(!g.moved&&valid&&commit)return
 wasDragging=true
 if(!sameTune(g.clip,current))cursor(g.el,0)
 if(commit&&valid&&g.moved)listen(g.clip,g.idx,pos(g.el,e)).catch(fail)
 else syncPlay()
}
function target(el){return {uid:el.closest('[data-uid]')?.dataset.uid,group:el.closest('[data-g]')?.dataset.g}}
// A source correction applies across undo/redo. It changes the label, never the
// track's semitone setting, the current audio buffer or an already prepared WAV.
function syncEditedKey(clip){
 const {key=null,key_source='',key_mode=key_source==='user'&&!!key}=clip
 function update(item){
  if(!sameIndexedClip(item,clip))return false
  const styleChanged=Array.isArray(clip.styles)&&JSON.stringify(item.styles)!==JSON.stringify(clip.styles)
  if(styleChanged)item.styles=[...clip.styles]
  if(item.key===key&&item.key_source===key_source&&item.key_mode===key_mode)return styleChanged
  Object.assign(item,{key,key_source,key_mode})
  delete item.targetKey;delete item.harmony
  return true
 }
 for(const item of [current,detail,localDrag,...ghosts])update(item)
 for(const item of rows.values())update(item)
 for(const state of [...historyStack,...future])state.list.forEach(update)
 let changed=false
 for(const track of mix.list)if(update(track))changed=true
 if(changed){syncMix();return save('mix',snapshot())}
}
async function relocateSource(root,dir){
 const cached=[...rows.values()]
 await scan([dir],root.id)
 clearPicks(root.id)
 const rootPack=p=>{const s=p.replaceAll('/','\\').replace(/\\+$/,'');return s.length<=2?s+'\\':leaf(p)}
 if(typeof migratePackCover==='function')await migratePackCover(rootPack(root.path),rootPack(dir))
 // A drive root already ends in a slash. Match whole folder components,
 // preserving the subdirectory of each clip even when names repeat.
 const base=p=>p.replaceAll('/','\\').replace(/\\+$/,'')+'\\',src=base(root.path),dst=base(dir),seen=new Set()
 function move(t){
  if(!t?.path||seen.has(t))return false
  seen.add(t)
  const path=t.path.replaceAll('/','\\')
  if(path.slice(0,src.length).toLowerCase()!==src.toLowerCase())return false
  const tail=path.slice(src.length).replace(/^\\+/,'')
  t.path=dst+tail
  if(t.pack&&!tail.includes('\\'))t.pack=dst.length===3?dst:leaf(dir)
  return true
 }
 for(const state of [...historyStack,...future])state.list.forEach(move)
 if(move(current)){stopPlayer();deck()}
 move(detail)
 cached.forEach(move)
 const moved=mix.list.filter(move)
 if(view==='studio'){resetSuggestions();recommendations()}
 if(moved.length){
  stopMix();markChanged()
  try{await prepare(moved)}
  catch(e){toast('目录已重新定位，但工作台试听准备尚未完成：'+(e?.message||String(e)),true)}
 }
}
// The advanced action is a draft until Apply. The main window validates
// the same captured hit again before making a single undoable mutation.
function openHitFillDialog(t,hit){
 if(!canFillHit(t))return
 const steps=mixLen()*HIT_GRID
 const first=Math.min(steps,Math.ceil(hit.from*HIT_GRID-1e-7)+1)
 modal('高级填充',`<b class="filetitle">${E(t.name)}</b><p class="hitFillHelp">每拍 4 步（1 步 = 1/16 音符）。只在空位添加同轨片段，不改变已有片段、采样长度或音频。</p><div class="fields hitFillFields"><label>填充间隔（步）<input id="hfEvery" type="number" min="1" max="256" step="1" value="4"></label><label>起始步（含）<input id="hfStart" type="number" min="1" max="${steps}" step="1" value="${first}"></label><label>结束步（含）<input id="hfEnd" type="number" min="1" max="${steps}" step="1" value="${steps}"></label><button class="primary" type="button" id="hfFull">全部 ${mix.bars} 小节</button></div><p id="hfPreview" aria-live="polite"></p>`,'<button type="button" data-a="dismiss">取消</button><button type="button" class="primary" id="hfApply">填充</button>',470)
 const every=$('#hfEvery'),start=$('#hfStart'),end=$('#hfEnd'),preview=$('#hfPreview'),apply=$('#hfApply')
 const payload=()=>{
  if(![every,start,end].every(el=>Number.isInteger(el.valueAsNumber)&&el.validity.valid&&el.value!=='')||start.valueAsNumber>end.valueAsNumber)return null
  return {...hit,every:every.valueAsNumber,start:(start.valueAsNumber-1)/HIT_GRID,end:end.valueAsNumber/HIT_GRID}
 }
 function refresh(){
  const v=payload(),row=mix.list.find(x=>x.uid===hit.uid)
  const plan=v?planHitFill(row,v):{error:'请选择有效的步数和范围'}
  preview.textContent=plan.error||('预计新增 '+plan.added+' 个片段'+(plan.skipped?'，保留 '+plan.skipped+' 个已有位置':''))
  preview.classList.toggle('warning',!!plan.error)
  apply.disabled=!!plan.error||!plan.added
  return plan
 }
 for(const el of [every,start,end]){el.required=true;el.addEventListener('input',refresh)}
 $('#hfFull').addEventListener('click',()=>{start.value=1;end.value=steps;refresh()})
 apply.addEventListener('click',()=>{const plan=refresh(),v=payload();if(plan.error||!plan.added||!v)return;dismiss();command('hitFill',v).catch(fail)})
 refresh()
}
async function action(el,e){
 const row=el.closest('.row'),idx=row?.dataset.i,c=rowClip(row)
 if(row&&!c)return
 const cardRow=el.closest('.rec'),rec=cardRow&&cardForRow(cardRow)
 if(cardRow&&!rec)return
 let a=el.dataset.a,v=el.dataset.v,root=+el.closest('[data-root]')?.dataset.root,r=stats.roots.find(x=>x.id===root),args=target(el),t=mix.list.find(t=>t.uid===args.uid)
 if(a.startsWith('win.'))return win(a.slice(4))
 if(a.startsWith('m.')){
  let f=a.slice(2)
  if(el.closest('#pop'))closePop()
  if(e.altKey&&t&&!t.steps&&!t.pending&&!t.error&&(f==='cue'||f==='seek')&&el.closest('.tape')){
   const place=dropPlace(e)
   if(place)return commitSlide({uid:t.uid,offset:t.offset,bars:place.bars},place.offset)
  }
  if(f==='fillPreset'||f==='fillAuto'||f==='fillAdvanced'){
   const hit=el.hitSource
   if(!hit||!t)return
   if(f==='fillAdvanced')return openHitFillDialog(t,hit)
   return command('hitFill',{...hit,...(f==='fillAuto'?{auto:true}:{every:Number(v)})})
  }
  if(f==='removeHit'||f==='copyHit'){
   const hit=el.hitSource
   if(!hit||!t)return
   const at=Math.floor(hit.from)+1
   if(f==='copyHit'&&at>=mixLen())return report('下一拍已超出当前小节范围',true)
   return command('hit',{...hit,at,mode:f==='copyHit'?'copy':'remove'})
  }
  if(f==='cue'&&!playing){
   const block=el.closest('.block')
   let p=block?pos(block,e):0
   if(block?.dataset.period)p=clamp((p*100%Number(block.dataset.period))/Number(block.dataset.span))
   return command('preview',{uid:args.uid,p})
  }
  if(f==='seek'||f==='cue')return command('seek',{p:pos(el.closest('.tape')?.querySelector('.tapeInner')||el,e)})
  if(f==='stretchMode')return command('stretchMode',{value:!clipStretchMode()})
  if(f==='resetLength'&&t)return command('params',{uid:t.uid,params:{stretchBeats:null}})
  if(f==='resetTrim'&&t&&t.trim)return command('params',{uid:t.uid,params:{trim:null,offset:Math.max(0,t.offset-t.trim[0]*fullClipBeats(t))}})
  if(f==='params')return t&&configureTrack(t)
  if(f==='effects')return t&&openFx(t)
  if(f==='group'||f==='browse'){
   if(!mini)return f==='browse'?startBrowsing(args.group):focusGroup(args.group)
   await sendPeer({op:'full',group:args.group,browse:f==='browse'});await win('main');return win('close')
  }
  if(f==='fold'){let g=args.group;collapsed[g]=!collapsed[g];if(!reconcileRack())studioDraw();return}
  if(f==='clear')return confirmDo('清空工作台','将移除当前组合的轨道和曲风设置，保留原始采样和已导出的 WAV。',()=>command('clear'),'清空')
  if(f==='single'||f==='retry'){let uid=$('#modal').dataset.uid;dismiss();return command(f==='single'?'export':'retry',{uid})}
  if(f==='stems')return command('export',{group:'stems'})
  if(f==='tracks')return command('export',{group:'tracks'})
  if(f==='groupExport')return command('export',args)
  return command(f,args)
 }
 switch(a){
 case 'dismiss':return dismiss()
 case 'confirm':dismiss();return onConfirm?.()
 case 'pin':pin=!pin;el.classList.toggle('lit',pin);return win(pin?'pin':'unpin')
 case 'full':await sendPeer({op:'full'});await win('main');return win('close')
 case 'mini':return showMini()
 case 'folders':return addFolder()
 case 'chooseFiles':{
  const startedAt=performance.timeOrigin+performance.now()
  const paths=await rpc('$files')
  if(!paths?.length)return
  if(mini)return sendPeer({op:'drop',paths,startedAt})
  if(importWasCancelled(startedAt))return
  return addClips(paths,null,false,{fromBrowser:true})
 }
 case 'sources':return sources()
 case 'prefs':return settings()
 case 'skins':return skinPop(el)
 case 'theme':return chooseTheme(v)
 case 'rescanAll':return scan()
 case 'rescan':return scan([r.path])
 case 'pause':return rpc('pause',{value:!(progress.paused??stats.paused)})
 case 'moveSource':{let dirs=await rpc('$folders');if(!dirs.length)return;if(dirs.length>1)throw Error('重新定位时请选择一个目标目录');return confirmDo('重新定位文件夹','将 '+r.path+' 的索引和工作台轨道指向 '+dirs[0]+'。请确认原目录的所有文件及相对目录结构都已保留。',()=>relocateSource(r,dirs[0]),'重新定位')}
 case 'delSource':return confirmDo('移除目录索引','将移除 '+r.path+' 的索引、收藏与分类修改。原始文件会原样保留。',async()=>{await rpc('remove',{root});clearPicks(root);if(typeof resetArtCache==='function')resetArtCache();if(current?.root===root){stopPlayer();current=null;deck()}await refresh();navigate('all')},'移除索引')
 case 'badList':dismiss();return navigate('errors')
 case 'flex':return navigate('all',{flex:true})
 case 'nav':return navigate(v,v==='studio'&&filters.style?{style:filters.style}:{})
 case 'goLibrary':return navigate('all',mix.style?{style:mix.style}:{})
 case 'backPacks':return navigate('packs')
 case 'root':return navigate('all',filters.root===+v?{}:{root:+v})
 case 'pack':return navigate('all',{pack:v})
 case 'editPackCover':return editPackCover(v)
 case 'editGenreCover':return editGenreCover(v)
 case 'pickPackCover':return pickPackCover()
 case 'chooseReference':closePop();return command('select',{k:'style',value:v})
 case 'randomGallery':return randomGalleryCover()
 case 'pickGalleryCover':return pickGalleryCover(v)
 case 'importGallery':return pickGalleryFile()
 case 'galleryPage':return changeGalleryPage(+v)
 case 'savePackCover':return commitPackCover()
 case 'resetPackCover':return restorePackCover()
 case 'cat':if(view==='studio'){clearText();browsing=true;browserState=emptyBrowser();browserState.group=groupOf(v);return browseChange('browseCategory',v)}if(view==='packs')return navigate('all',{category:v});return filter('category',v)
 case 'style':return filter('style',v)
 case 'slideGenre':return slideGenre(+v)
 case 'nextGenre':return slideGenre(1)
 case 'toggleGenres':prefs.genres=!prefs.genres;changePrefs();return renderRows(true)
 case 'kind':return filter('kind',v)
 case 'reset':{let keep={};for(let k of ['pack','root'])if(filters[k])keep[k]=filters[k];filters=keep;nav();return loadList()}
 case 'clearAll':return navigate('all')
 case 'clearHistory':return confirmDo('清空试听记录','所有最近试听记录都会移除，收藏和原始文件不受影响。',async()=>{await rpc('clearHistory');loadList()},'清空')
 case 'cancelSearch':clearText();$('#search').focus();return view==='studio'?browseSearch():loadList()
 case 'allcats':if(['studio','packs'].includes(view))navigate('all');return customFilter($('.filter[data-v="category"]')||el,'category')
 case 'filter':return customFilter(el,v)
 case 'pick':closePop();return filter(el.dataset.k,v)
 case 'resetRange':return rangeApply(el,true)
 case 'quickBpm':for(let el of $$('#pop input'))el.value=v;return rangeApply(el)
 case 'apply':return rangeApply(el)
 case 'shuffle':sort='rank';seed=2+Math.floor(Math.random()*999900);return loadList()
 case 'sort':return pop(el,Object.entries(sorts).map(([k,d])=>`<button class="item ${sort===k?'chosen':''}" data-a="sortBy" data-v="${k}">${d}</button>`).join(''),194)
 case 'sortBy':closePop();return chooseSort(v)
 case 'order':return chooseSort(sort===v?v+'Desc':v)
 case 'multi':selecting=!selecting;if(!selecting)picks.clear();return updatePicks()
 case 'pickRow':return togglePick(c)
 case 'emptyPicks':return clearPicks()
 case 'addPicks':return addPicked()
 case 'listen':if(e.ctrlKey&&c)return togglePick(c);return listen(c,+idx)
 case 'seek':return listen(c,+idx,pos(el,e))
 case 'add':return addClips([c],null,true)
 case 'fav':return favorite(c)
 case 'details':return details(c)
 case 'deckDetail':return details(current)
 case 'detailPlay':return listen(detail)
 case 'detailSeek':return listen(detail,-1,pos(el,e))
 case 'reveal':return showFile(detail.path)
 case 'resetEdits':return confirmDo('重新识别','将清除这一条的手动修改，重新读取原文件。',()=>saveDetails(true),'重新识别')
 case 'saveEdits':return saveDetails()
 case 'deckFav':return favorite(current)
 case 'toggle':return listen(current,focusIndex)
 case 'deckSeek':return listen(current,focusIndex,pos(el,e))
 case 'prev':return step(-1)
 case 'next':return step(1)
 case 'repeat':prefs.repeat=!prefs.repeat;return changePrefs()
 case 'sync':prefs.sync=!prefs.sync;return changeSync()
 case 'mute':if(prefs.vol){oldVol=prefs.vol;prefs.vol=0}else prefs.vol=oldVol||.72;return changePrefs()
 case 'focus':return focusGroup(args.group)
 case 'suggestMode':return showRecommendations()
 case 'browseMode':return browsing?undefined:startBrowsing()
 case 'browseAll':return startBrowsing()
 case 'browsePacks':return browsePacks(el)
 case 'browsePack':case 'browsePackText':closePop();return browseChange(a,v)
 case 'browseGroup':return browseChange('browseGroup',v)
 case 'browsePart':return browseChange('browsePart',v===browserState.part?'':v)
 case 'browsePrev':return browsePage(-1)
 case 'browseNext':return browsePage(1)
 case 'browseRetry':return browseResults(browserState.offset)
 case 'another':return recommendations(true)
 case 'recReset':return recReset()
 case 'recWide':return recChange('recMode','wide')
 case 'recSmart':return recChange('recMode','smart')
 case 'clearIntent':return setRecIntent('',true)
 case 'focusAtmos':return focusGroup('fx','ambient')
 case 'recPart':{
  const clear=v===recPart
  if(clear)recKind=''
  else if(onlyLoop(v))recKind='loop'
  return recChange('recPart',clear?'':v)
 }
 case 'rawHelp':return toast('按住此处拖到 FL Studio 播放列表，保留每个原件的速度和音高')
 case 'exportMenu':return exportMenu(el)
 case 'groupMenu':return pop(el,`<h3>按住「拖出」拖动本组原件</h3><button class="item" data-a="m.groupExport" data-g="${args.group}">导出${groups[args.group][0]}混音<small>合并 WAV</small></button>`,238)
 case 'recAudition':
  if(!rec?.path)return
  if(!mixAudition.matches(rec)){selectClip(rec);playIcons()}
  return auditionClip(rec)
 case 'recDetail':return details(rec)
 case 'recListen':return listen(rec)
 case 'recSeek':return listen(rec,-1,pos(el,e))
 case 'recAdd':return addCard(rec)
 case 'recFav':return favorite(rec)
 case 'half':case 'double':{let i=$('#tBpm');i.value=clamp((+i.value||mix.tempo)*(a==='double'?2:.5),20,400);return}
 case 'saveTrack':return saveTrack()
 case 'showOutput':{
  const paths=rendered
  try{return await showFile(paths[0])}catch(error){await command('missingOutput',{paths});throw error}
 }
 case 'grip':return toast('按住并拖到宿主工程')
 }
}
document.addEventListener('click',e=>{
 if(['packCoverInput','packGalleryInput'].includes(e.target?.id))return
 if(e.detail&&typeof genreDragEnd!=='undefined'&&Date.now()-genreDragEnd<180&&e.target?.closest?.('#genresTrack'))return
 // A file check may finish long before the user releases the mouse. Suppress
 // the release click until the next real press, without blocking keyboard use.
 if(wasDragging&&!(e.isTrusted&&e.detail===0)){wasDragging=false;return}
 if(e.target===$('#shade'))return dismiss()
 if(!$('#shade').hidden&&!e.target.closest('#modal'))return
 let el=e.target.closest('[data-a]');if(!el||el.disabled)return
 action(el,e).catch(fail)
})
// Ctrl+wheel is a DAW timeline gesture, never a page zoom. The native
// WebView zoom is also disabled, while regular wheel scrolling is untouched.
document.addEventListener('wheel',e=>{
 if(!e.ctrlKey)return
 e.preventDefault()
 if(slide||document.body.classList.contains('studio-resizing')||document.body.classList.contains('lane-resizing'))return
 const tape=e.target.closest?.('#rack .tape')
 if(tape){tape.closest('.group')?.zoomAt?.(e,tape.getBoundingClientRect());return}
 const ruler=e.target.closest?.('#rackBar .ruler')
 if(ruler){const r=ruler.getBoundingClientRect();for(const group of $$('#rack .group.populated:not(.folded)'))group.zoomAt?.(e,r)}
},{capture:true,passive:false})
document.addEventListener('contextmenu',e=>{
 e.preventDefault()
 const block=e.target.closest('.tape .block')
 if(block){
  const {uid}=target(block),t=mix.list.find(x=>x.uid===uid)
  if(!t||t.pending||t.error)return
  const hit=hitSource(t,blockBeat(t,block,e))
  const removable=block.dataset.copy||!interval(t)&&t.copies?.length
  const fillDisabled=canFillHit(t)?'':' disabled'
  const fillMenu='<div class="hitFillMenu">'+[2,4,8,16].map(n=>'<button class="item" data-a="m.fillPreset" data-v="'+n+'"'+fillDisabled+'>每 '+n+' 步进行填充</button>').join('')+
   '<button class="item" data-a="m.fillAdvanced"'+fillDisabled+'>高级填充…</button><button class="item" data-a="m.fillAuto"'+fillDisabled+' title="根据片段长度选择适合的步数，只执行一次">自动填充'+(canFillHit(t)?' · 每 '+autoFillEvery(t)+' 步':'')+'</button><small class="hitFillCaption">'+(canFillHit(t)?'从选中片段填到组合末尾 · 保留已有位置':'仅已就绪的单次采样可进行填充')+'</small></div>'
  pop(block,'<div data-uid="'+E(uid)+'"><button class="item" data-a="m.copyHit">同轨复制到下一拍　Shift + 拖动</button>'+fillMenu+
   (removable?'<button class="item" data-a="m.removeHit">删除此片段</button>':'')+
   '<button class="item" data-a="m.duplicate">复制到新轨　Ctrl + 拖动</button>'+(t.stretchBeats?'<button class="item" data-a="m.resetLength">恢复原始拉伸速度</button>':'')+(t.trim?'<button class="item" data-a="m.resetTrim">恢复裁剪范围</button>':'')+'<button class="item" data-a="m.params">轨道设置</button></div>',258)
  for(const btn of $$('#pop [data-a="m.copyHit"],#pop [data-a="m.removeHit"],#pop [data-a^="m.fill"]'))btn.hitSource=hit
  return
 }
 let row=e.target.closest('.row');if(row){const c=rowClip(row);if(c)return details(c).catch(fail);return}
 let card=e.target.closest('.pack-card');if(card){let b=$('.packEdit',card);if(b)return editPackCover(b.dataset.v).catch(fail)}
 let gc=e.target.closest('[data-genre-card]');if(gc)return editGenreCover(gc.dataset.genreCard,+gc.dataset.genreIdx||0).catch(fail)
})
document.addEventListener('pointerdown',e=>{
 if(!e.target.closest('#pop'))closePop(false)
 if(e.isPrimary===false)return
 if(slide)finishSlide()
 if(waveScrub)finishWaveScrub()
 if(gainPress)cancelGainPress()
 if(dragPending)endSourceGesture({pointerId:dragPending.pointer})
 ++dragSerial;wasDragging=false;arm=null;if(e.button!==0)return
 const block=e.target.closest('.tape .block'),ruler=e.target.closest('#rackBar .ruler')
 if(block||ruler)return startSlide(e,block,ruler)
 const wave=e.target.closest('.wave[data-a="seek"],.wave[data-a="deckSeek"],.wave[data-a="detailSeek"]')
 if(wave)return beginWaveScrub(wave,e)
 let el=e.target.closest('[data-drag]')
 if(el&&!el.disabled&&!e.target.closest('[data-a="showOutput"]')){
  const type=el.dataset.drag,{uid,group}=target(el),c=rowClip(el.closest('.row'))
  let paths=[]
  switch(type){
   case 'deck':paths=[current?.path];break
   case 'sources':paths=sourcePaths();break
   case 'group':paths=sourcePaths(mix.list.filter(t=>t.group===group));break
   case 'track':paths=[mix.list.find(t=>t.uid===uid)?.path];break
   case 'output':if(!busyExport)paths=rendered;break
   case 'selection':paths=sourcePaths([...picks.values()]);break
   case 'row':paths=picks.has(c?.id)?sourcePaths([...picks.values()]):[c?.path];break
  }
  paths=paths.filter(Boolean)
  if(paths.length)arm={paths,output:type==='output',listVersion:type==='row'?ver:null,x:e.clientX,y:e.clientY,pointer:e.pointerId}
 }
 if(e.target.dataset.param){
  e.target.gainAtPress=+e.target.value
  gainPress={el:e.target,where:target(e.target),pointer:e.pointerId}
 }
})
document.addEventListener('pointermove',e=>{
 if(slide&&slide.pointer===e.pointerId)return moveSlide(e)
 const g=waveScrub
 if(g&&g.pointer===e.pointerId){
  if(!(e.buttons&1)||!g.valid())return finishWaveScrub(e)
  if(!g.moved){
   if(Math.abs(e.clientX-g.x)<4)return
   g.moved=true;g.el.setPointerCapture(g.pointer)
  }
  g.at=pos(g.el,e)
  if(sameTune(g.clip,current))syncPlay();else cursor(g.el,g.at)
  return
 }
 if(!arm||e.pointerId!==arm.pointer)return
 if(!(e.buttons&1))return cancelSourceGesture()
 if(Math.hypot(e.clientX-arm.x,e.clientY-arm.y)<5)return
 const {paths,output,listVersion}=arm;arm=null;wasDragging=true
 if(listVersion!=null&&listVersion!==ver)return
 // A BPM field can commit on blur between pointerdown and the first move.
 if(output&&(busyExport||rendered.length!==paths.length||paths.some((p,i)=>p!==rendered[i])))return toast('工作台已更新，请等待新文件准备完成后再拖动',true)
 const id=dragSerial,gesture=String(id)
 dragPending={gesture,pointer:e.pointerId}
 dragPaths(paths,gesture).catch(async error=>{
  if(id!==dragSerial)return
  if(output)await command('missingOutput',{paths})
  if(paths.length>1&&error.message?.includes('分组文件'))return toast(output?'部分文件不可用，请重新准备后拖出':'部分原件不可用，请检查文件位置或磁盘连接。本次未拖出任何文件。',true)
  fail(error)
 }).catch(fail).finally(()=>{
  if(dragPending?.gesture===gesture)dragPending=null
 })
})
document.addEventListener('pointerup',endSourceGesture)
document.addEventListener('pointerup',e=>finishSlide(e,true))
document.addEventListener('pointercancel',e=>finishSlide(e))
document.addEventListener('lostpointercapture',e=>{
 const s=slide
 if(s&&s.pointer===e.pointerId&&(e.target===s.tape||!s.tape.isConnected))awaitSlideRelease(s)
})
document.addEventListener('pointercancel',endSourceGesture)
document.addEventListener('pointerup',e=>finishWaveScrub(e,true))
document.addEventListener('pointercancel',e=>finishWaveScrub(e))
document.addEventListener('lostpointercapture',e=>{if(waveScrub?.moved&&(e.target===waveScrub.el||!waveScrub.el.isConnected))finishWaveScrub(e)})
document.addEventListener('pointerup',finishGainPress)
document.addEventListener('lostpointercapture',finishGainPress)
document.addEventListener('pointercancel',e=>{if(gainPress?.pointer===e.pointerId)cancelGainPress()})
window.addEventListener('blur',()=>{finishSlide();showPlacement(null);finishWaveScrub();cancelSourceGesture();cancelGainPress(true)})
document.addEventListener('input',e=>{
 let el=e.target;if(el.type==='range')rangeFill(el)
 if(el.id==='recIntent'){if(!e.isComposing)setRecIntent(el.value);return}
 if(el.id==='coverCropPos'){updateCoverCrop(el.value);return}
 if(el.id==='vol'){prefs.vol=+el.value;if(trackPreview?.gain)trackPreview.gain.gain.value=prefs.vol;if(player)player.volume=prefs.vol;$('#deck [data-a="mute"]').innerHTML=ic(prefs.vol?'volume-2':'volume-x',19);clearTimeout(volumeDelay);volumeDelay=setTimeout(()=>save('prefs',prefs),200)}
 if(el.id==='pan')$('#panText').textContent=panName(+el.value)
 if(el.dataset.param){
  const begin=!el.draggingGain
  if(begin)el.draggingGain=crypto.randomUUID()
  el.closest('.slider').title=(el.closest('.groupTitle')?'分组':'')+'音量 '+Math.round(el.value*100)+'%'
  command('adjust',{...target(el),k:el.dataset.param,value:+el.value,preview:true,begin,gesture:el.draggingGain})
 }
})
document.addEventListener('compositionend',e=>{if(e.target?.id==='recIntent')setRecIntent(e.target.value)})
document.addEventListener('change',e=>{
 let el=e.target,x=el.value
 if(el.id==='packCoverInput'){handlePackCoverFile(el).catch(fail);return}
 if(el.id==='packGalleryInput'){handleGalleryFile(el).catch(fail);return}
 if(el.dataset.param){
  if(gainPress?.el===el)gainPress=null
  const orig=el.gainAtPress;delete el.gainAtPress
  const gesture=el.draggingGain;if(!gesture)return
  delete el.draggingGain
  return command('adjust',{...target(el),k:el.dataset.param,value:+x,orig,gesture})
 }
 if(el.dataset.pref){prefs[el.dataset.pref]=el.checked;return el.dataset.pref==='sync'?changeSync():changePrefs()}
 if(el.id==='tempo'||el.id==='mixBpm'){
  if(!(+x>=20&&+x<=400)){el.value=el.id==='tempo'?prefs.tempo:mix.tempo;return toast('BPM 范围是 20–400',true)}
  if(el.id==='tempo'){prefs.tempo=+x;prefs.sync=true;changeSync()}else command('tempo',{value:+x})
 }
 if(el.id==='artMode'){prefs.art=x;changePrefs();if(view==='packs')renderPacks();else renderRows(true);return}
 if(el.id==='bars')command('bars',{value:+x})
 if(el.id==='refGenre'&&x===MORE_STYLES)return browseStyles(el)
 if(['refGenre','refKey','keyMode'].includes(el.id))command('select',{k:{refGenre:'style',refKey:'key',keyMode:'keyMode'}[el.id],value:x})
 if(['recMode','recKind','recRole','subType','recPart'].includes(el.id))recChange(el.id,x)
 if(['browsePart','browseKind','browseView'].includes(el.id))browseChange(el.id,x)
 if(el.id==='browseNumber'&&browsing){
  const page=clamp(Math.round(+x||1),1,Math.ceil(browserState.total/browseLimit));el.value=page
  browsePage(page-1-Math.floor(browserState.offset/browseLimit))
 }
})
document.addEventListener('keydown',e=>{
 if(e.isComposing||e.altKey)return
 let k=e.key.toLowerCase(),el=e.target
 if(k==='escape'&&workspaceResize){e.preventDefault();return workspaceResize()}
 if(k==='escape'&&slide){e.preventDefault();return finishSlide()}
 if(k==='escape'&&waveScrub)return finishWaveScrub()
 if(k==='escape'&&(arm||dragPending)){
  cancelSourceGesture();e.preventDefault();return
 }
 if(overlayKey(e))return
 if(k==='escape'){if(!$('#pop').hidden)closePop();else if(!$('#shade').hidden)dismiss();else if(el.tagName==='INPUT'&&el.id!=='search')el.blur();else if(keyword){clearText();if(view==='studio')browseSearch();else loadList()}else el.blur();return}
 if(e.ctrlKey&&['k','f'].includes(k)&&!mini&&$('#shade').hidden){e.preventDefault();closePop(false);$('#search').focus();$('#search').select();return}
 // Leave native fader navigation and every text editor alone. Moving a
 // mixer fader should not make the transport and undo keys disappear.
 const historyKey=e.ctrlKey&&['z','y'].includes(k)
 const faderKey=(k===' '||historyKey)&&mixerVisible()&&el.matches('#rack input[type=range][data-param=gain]')
 if(!faderKey&&el.matches('input,textarea,select')){
  if(k==='enter'&&el.tagName==='INPUT'){
   if(el.matches('#pop [data-field]'))rangeApply(el)
   else{
    el.blur()
    if(el.id==='search'&&searchDelay)(view==='studio'?browseSearch():loadList())?.catch(fail)
    if(el.id==='recIntent'&&recIntentTimer)recommendations().catch(fail)
   }
  }
  return
 }
 if(!$('#shade').hidden||!$('#pop').hidden)return
 if(k==='m'&&e.ctrlKey&&!mini)return showMini()
 if(k===' '){e.preventDefault();if(e.repeat)return;if(mixerVisible())command('play').catch(fail);else listen(current,focusIndex).catch(fail);return}
 if(mixerVisible()&&historyKey){e.preventDefault();cancelGainPress(true);return command(k==='y'||e.shiftKey?'redo':'undo').catch(fail)}
 if(mini||e.ctrlKey)return
 if(k==='arrowdown'||k==='arrowup'){e.preventDefault();step(k==='arrowdown'?1:-1).catch(fail)}
 if(['arrowleft','arrowright'].includes(k)&&player&&Number.isFinite(player.duration)&&player.duration>0){
  e.preventDefault()
  const d=player.duration,at=clamp(player.currentTime+(k==='arrowleft'?-1:1)*Math.min(2,d/10),0,d)
  player.currentTime=at
  if(loadingAudio)pendingSeek=at/d
  syncPlay();return
 }
 // A page change keeps the previous clip visible until the requested row arrives.
 if(mixerVisible()?cardsPending:listPending&&!refreshingList||pendingStep?.id===stepSerial&&pendingStep.valid())return
 if(!e.repeat&&k==='f')favorite(current)
 if(!e.repeat&&k==='a'&&current?.path)(mixerVisible()?addCard(current):addClips([current],null,true)).catch(fail)
})
function hideOverlay(){showPlacement(null);$('#fileveil').hidden=true;$$('.dropHere').forEach(x=>x.classList.remove('dropHere'))}
document.addEventListener('dragstart',e=>{
 const source=e.target.closest('.rec,.row')
 const c=source?.classList.contains('rec')?cardForRow(source):source?rowClip(source):null
 if(!c?.path||source.classList.contains('rec')&&!ghosts.includes(c)){e.preventDefault();return}
 localDrag=c;e.dataTransfer.setData('application/x-sonora',String(localDrag.id));e.dataTransfer.effectAllowed='copy'
})
document.addEventListener('dragover',e=>{
 const files=e.dataTransfer.types.includes('Files')
 if(files||!e.dataTransfer.types.includes('application/x-sonora'))localDrag=null
 if(!localDrag&&!files)return
 e.preventDefault();e.dataTransfer.dropEffect='copy';let group=e.target.closest('.group');hoverTarget=group?.dataset.g||''
 const place=!files||e.dataTransfer.items.length===1?dropPlace(e):null
 showPlacement(place,e.shiftKey,place?placementBounds(e.target.closest('.tape,.ruler')):null)
 $$('.dropHere').forEach(x=>{if(x!==group)x.classList.remove('dropHere')});if(group)group.classList.add('dropHere')
 if(!mixerVisible()){let v=$('#fileveil');v.innerHTML=ic('folder-plus',28)+'拖入目录添加采样库 · 拖入音频打开组合小窗';v.hidden=false}
})
document.addEventListener('dragleave',e=>{if(!e.relatedTarget)hideOverlay()})
document.addEventListener('dragend',()=>{hideOverlay();localDrag=null})
// DropBridge stamps the native request in window capture, before this document
// handler. Match its timestamp to this event only, even if path checks finish late.
const filePlaces=[]
function filePlace(startedAt){
 const i=filePlaces.findIndex(p=>startedAt>=p.from&&startedAt<=p.to)
 if(i>=0)return filePlaces.splice(i,1)[0].place
}
document.addEventListener('drop',e=>{
 e.preventDefault();hideOverlay();lastDrop=Date.now();hoverTarget=e.target.closest('.group')?.dataset.g
 const card=localDrag;localDrag=null
 if(e.dataTransfer.types.includes('Files')){
  const place=e.dataTransfer.files.length===1&&dropPlace(e)
  if(place){
   filePlaces.push({from:performance.timeOrigin+e.timeStamp,to:performance.timeOrigin+performance.now(),place})
   if(filePlaces.length>MAX_TRACKS)filePlaces.shift()
  }
  return
 }
 if(card&&!cardsPending&&ghosts.includes(card)&&e.target.closest('.panel')&&
    e.dataTransfer.getData('application/x-sonora')===String(card.id))addCard(card,hoverTarget,{drag:true,place:dropPlace(e)}).catch(fail)
})
// Use a shared time origin across the two windows. Legacy hosts omit the timestamp.
function importWasCancelled(startedAt){
 return Number.isFinite(startedAt)&&typeof importCancelledAt!=='undefined'&&startedAt<importCancelledAt
}
async function dropped(paths,group,startedAt,place){
 if(typeof group!=='string'||!Object.hasOwn(groups,group))group=null
 if(mini)return sendPeer({op:'drop',paths,group,startedAt,place})
 let files=[],dirs=[]
 for(let p of paths)(/\.(wav|wave|aif|aiff|aifc|flac|mp3|ogg|oga|opus|caf|w64|au|rf64|bwf)$/i.test(p)?files:dirs).push(p)
 if(files.length&&!importWasCancelled(startedAt))await addClips(files,group,!group&&view!=='studio'&&!miniOpen,{place:paths.length===1?place:null})
 if(dirs.length)await scan(dirs)
 if(!paths.length)report('请拖入本地文件夹或支持的音频文件',true)
}
async function onEvent(d){
 if(d.event==='miniClosed'){miniOpen=false;miniSession='';cancelGainPreviews(true);return}
 if(d.event==='drop'){
  const group=Object.hasOwn(d,'group')?d.group:(Date.now()-lastDrop<2500?hoverTarget:null)
  return dropped(d.paths,group,d.startedAt,filePlace(d.startedAt))
 }
 if(d.event==='peer'){
  let p=d.data
  if(mini&&p.op==='gainInterrupted')return interruptGainPress(p.gesture,p.value)
  if(mini){if(p.op==='theme')applyTheme(p.theme);if(p.op==='mix')acceptMix(p);if(p.op==='toast')toast(p.s,p.err);return}
  try{
   if(p.op==='hello'){miniOpen=true;miniSession=p.session||'';sendPeer({op:'theme',theme:activeTheme()});syncMix(false)}
   if(p.op==='full'){
    const openIdeas=p.group?()=>p.browse?startBrowsing(p.group):focusGroup(p.group):null
    await navigate('studio',{},false,openIdeas)
   }
   if(p.op==='cmd')await command(p.act,p.act==='adjust'?{...p.v,remote:true}:p.v,p.seen)
   if(p.op==='add')await addClips(p.clips,p.g,false,{place:p.place})
   if(p.op==='drop')await dropped(p.paths,p.group,p.startedAt,p.place)
  }catch(e){report(e.message,true)}
  return
 }
 if(!mini&&d.event==='progress'){
  progress=d;updateStatus();if(!ready)return
  if(d.finished||d.analyzed){clearTimeout(refreshAfter);refreshAfter=setTimeout(async()=>{await refresh(false);if(view!=='studio')await loadList(true);else recommendations(false,true)},340)}
  else if((!stats.total||stats.pending)&&!refreshTimer){refreshTimer=setTimeout(()=>{refreshTimer=0;refresh(false).then(()=>{if(view!=='studio'&&!$('#scroll').scrollTop&&!isPlaying())loadList(true)})},4200)}
 }
}
let animFrameId=0
function animLoop(){
 animFrameId=0
 const libPlay=!mini&&typeof isPlaying==='function'&&isPlaying()
 const studioPlay=typeof playing!=='undefined'&&playing
 if(libPlay)syncPlay()
 if(studioPlay)mixTick()
 if(libPlay||studioPlay)animFrameId=requestAnimationFrame(animLoop)
}
function ensureAnimLoop(){if(!animFrameId&&typeof requestAnimationFrame==='function')animFrameId=requestAnimationFrame(animLoop)}
// Older settings may have numeric strings or missing defaults. Validate the
// grid before any event count, level estimate, drawing or audio request.
function restoreProject(old){
 if(!Array.isArray(old.list))throw Error('轨道列表格式无法识别')
 if(old.list.length>MAX_TRACKS)throw Error('工程含 '+old.list.length+' 轨，超过当前支持的 '+MAX_TRACKS+' 轨')
 const number=(v,fallback,lo,hi)=>{
  if(typeof v==='string'&&v.trim())v=Number(v)
  return Number.isFinite(v)?clamp(v,lo,hi):fallback
 }
 const flag=v=>v===true||v===1||v==='1'||v==='true'
 const bus=(a,track)=>({gain:number(a.gain,track ? .75 : 1,0,track?1.5:1),mute:flag(a.mute),solo:flag(a.solo)})
 const ids=new Set(),faders={}
 const list=old.list.map((data,i)=>{
  if(typeof data?.path!=='string'||!data.path.trim())throw Error('第 '+(i+1)+' 轨缺少文件路径')
  const t=savedTrack(data)
  if(typeof t.uid!=='string'||!/^[\w-]+$/.test(t.uid)||ids.has(t.uid))t.uid=crypto.randomUUID()
  ids.add(t.uid)
  if(typeof t.name!=='string'||!t.name)t.name=leaf(t.path)
  if(!Array.isArray(t.wave))delete t.wave
  if(typeof t.group!=='string'||!Object.hasOwn(groups,t.group))t.group=groupOf(t.category)
  const f=old.faders?.[t.group]
  if(f&&typeof f==='object')faders[t.group]={...f,...bus(f,false)}
  Object.assign(t,bus(t,true))
  const source=number(t.source===undefined?t.effectiveBpm??t.bpm:t.source,null,0,1e6)
  if(!Number.isFinite(t.stretchBeats)||t.stretchBeats<.01||t.stretchBeats>64)delete t.stretchBeats
  if(!validClipTrim(t.trim)||!validClipTrim(canonicalClipTrim(t.trim)))throw Error('第 '+(i+1)+' 轨的裁剪范围无效')
  if(t.trim)t.trim=canonicalClipTrim(t.trim)
  t.source=source>=20&&source<=400?source:null
  t.kind=t.kind==='shot'?'shot':'loop';t.pitch=Math.round(number(t.pitch,0,-12,12));t.pan=number(t.pan,0,-1,1)
  // A valid later attack may be outside the currently selected loop.
  t.offset=number(t.offset,0,0,1e6)
  if(t.copies!=null){
   if(!Array.isArray(t.copies)||t.copies.length>MAX_COPIES||t.copies.some(b=>!Number.isFinite(b)||b<0||b>=64))
    throw Error('第 '+(i+1)+' 轨的片段位置无法识别')
   t.copies=[...new Set(t.copies)].filter(b=>b!==t.offset).sort((a,b)=>a-b)
   if(!t.copies.length)delete t.copies
  }
  t.repeat=number(t.repeat,null,0,128);if(t.repeat)t.repeat=Math.max(.25,t.repeat)
  if(t.steps!=null&&(!Array.isArray(t.steps)||t.steps.length>16))throw Error('第 '+(i+1)+' 轨的步进数据无法识别')
  t.steps=t.steps==null?null:Array.from({length:16},(_,j)=>number(t.steps[j],0,0,1))
  if(t.fx)t.fx={...t.fx,...fxState(t)}
  return t
 })
 return {...old,list,faders,tempo:number(old.tempo,120,20,400),bars:Math.round(number(old.bars,4,1,16)),
  locked:flag(old.locked),key:keys.includes(old.key)?old.key:'',style:typeof old.style==='string'?old.style:'',styleAuto:typeof old.styleAuto==='boolean'?old.styleAuto:!old.style,
  keyMode:['auto','match','any'].includes(old.keyMode)?old.keyMode:'auto'}
}
async function openProject(){
 // Drag, peer and keyboard events can arrive as soon as the library mounts.
 // On a failed read keep edits blocked until a successful retry.
 openingMix=Promise.all([read('prefs'),read('mix'),read('packCoverIndex'),read('genreCoverIndex'),read(PACK_GALLERY_KEY)]).then(([pref,old,coverIndex,genreIndex,galleryIndex])=>{
  const restored=old==null?null:restoreProject(old)
  if(pref)Object.assign(prefs,pref)
  initPackCoverIndex(coverIndex);initGenreCoverIndex(genreIndex);initPackGallery(galleryIndex);applyTheme(prefs.theme||'sakura')
  if(restored){mix=restored;syncMix(false);prepare(mix.list);studioOptions()}
  openingMix=null
 })
 await projectReady()
 deck();await refresh(true);ready=true
}
function projectReady(){
 return openingMix.catch(e=>{
  if(!fatal&&$('#shade').hidden){
   onConfirm=openProject
   modal('工作台读取失败','<p>'+E(e.message)+'。原工程已保留，重试成功前无法编辑。</p>',
    txtBtn('win.close','','退出程序')+txtBtn('confirm','refresh-cw','重新读取','primary'),460)
  }
  throw e
 })
}
async function boot(){
 document.body.classList.toggle('mini',mini)
 if(mini){$('#app').innerHTML='<section id="studio"></section>';enterStudio();miniSession=crypto.randomUUID();await sendPeer({op:'hello',session:miniSession})}
 else{
  mountLibrary()
  await openProject()
 }
 ensureAnimLoop()
}
boot().catch(fail)
