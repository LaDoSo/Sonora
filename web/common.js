'use strict'
const MAX_TRACKS=32
const $=(s,base=document)=>base.querySelector(s), $$=(s,base=document)=>Array.from(base.querySelectorAll(s))
const E=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]))
const mini=location.search.includes('mini=1'),host=window.chrome?.webview
const cats={drums:'鼓组',kick:'底鼓',snare:'军鼓',clap:'拍手',hat:'踩镲',cymbal:'镲片',perc:'打击乐',bass:'贝斯',synth:'合成器',keys:'键盘',guitar:'吉他',strings:'弦乐',brass:'管乐',orchestra:'管弦合奏',vocal:'人声',ambient:'氛围',fx:'音效',other:'其他'}
const groups={drums:['鼓组','drum','#ff996d','drums kick snare clap hat cymbal perc'],bass:['贝斯','audio-lines','#69b6ff','bass'],melody:['旋律','piano','#ae93ff','synth keys guitar strings brass orchestra'],vocal:['人声','mic-vocal','#fc8eb8','vocal'],fx:['音效','sparkles','#5ed5d7','fx ambient'],other:['其他','shapes','#efc572','other']}
const groupOf=c=>Object.keys(groups).find(g=>groups[g][3].split(' ').includes(c))||'other'
const toned=c=>'color-mix(in srgb,'+c+',var(--catMix) var(--catShift))'
const baseTones=Object.fromEntries(Object.entries(groups).map(([id,g])=>[id,g[2]])),baseTone=id=>baseTones[id]
for(const group of Object.values(groups))group[2]=toned(group[2])
const color=c=>toned({kick:'#ff936c',snare:'#ffba64',hat:'#edce70',perc:'#f1a777',guitar:'#6dc9ed',keys:'#7b9dff',ambient:'#70d5ba',clap:'#f98892'}[c]||baseTone(groupOf(c)))
const icons={...Object.fromEntries(Object.values(groups).map(([name,id])=>[name,id])),合成器:'keyboard-music',吉他:'guitar',键盘:'piano',氛围:'cloud',打击乐:'disc-3',军鼓:'drum',底鼓:'circle-dot',弦乐:'music-2'}
const pitch=['C','C#','D','D#','E','F','F#','G','G#','A','A#','B'],keys=pitch.concat(pitch.map(x=>x+'m'))
const semis=n=>(n>0?'+':'')+n
const indexedPath=p=>p.replaceAll('/','\\').toLowerCase()
const sameIndexedClip=(a,b)=>!!a?.id&&a.id===b?.id&&!!a.path&&!!b.path&&indexedPath(a.path)===indexedPath(b.path)
function pitchText(c,n=c.pitch||0){
 const i=keys.indexOf(c.key),result=i<0?'':pitch[(i+12+n)%12]+(i>=12?'m':'')
 const label=note=>[note,c.key_source==='offset'?'+50¢':''].filter(Boolean).join(' ')
 if(!n)return label(c.key)
 return [result?label(c.key)+' → '+label(result):label(''),semis(n)+' 半音'].filter(Boolean).join('  ')
}
const sameTune=(a,b)=>!!a&&!!b&&a.path===b.path&&(a.pitch||0)===(b.pitch||0)
const num=n=>Number(n||0).toLocaleString('en-US'),fmt=n=>Number(Number(n||0).toFixed(2)),clamp=(v,lo=0,hi=1)=>Math.min(hi,Math.max(lo,v)),secs=t=>t<1?Math.max(0,Math.round(t*1000))+' ms':t<60?fmt(t)+' s':clock(t)
const clock=t=>Math.floor((t||0)/60)+':'+String(Math.floor((t||0)%60)).padStart(2,'0')
const leaf=p=>p.replaceAll('\\','/').split('/').filter(Boolean).pop()||p
function hash(s){let n=13;for(const a of s||'')n=(n*31+a.charCodeAt(0))>>>0;return n}

function ic(id,size=18,fill=false){return `<svg class="ico" viewBox="0 0 24 24" width="${size}" height="${size}" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" fill="${fill?'currentColor':'none'}" aria-hidden="true">${glyphs[id]||glyphs['circle']}</svg>`}
const logo=`<div class="logo"><svg width="33" height="33" viewBox="0 0 34 34"><defs><linearGradient id="purple" x1="0" y1="0" x2="1" y2="1"><stop stop-color="#bb97ff"/><stop offset="1" stop-color="#6940f7"/></linearGradient></defs><rect width="34" height="34" rx="10" fill="url(#purple)"/><path d="M6 19l1-4m3 8 3-14m2 18 5-20m1 18 4-12m1 6 1-4" fill="none" stroke="#fff" stroke-width="2.8" stroke-linecap="round"/></svg>Sonora</div>`
const btn=(act,id,title,cls='',size=18,fill=false,attrs='')=>`<button class="ib ${cls}" data-a="${act}" title="${E(title)}" aria-label="${E(title)}" ${attrs}>${ic(id,size,fill)}</button>`
const txtBtn=(act,id,title,cls='',attrs='')=>`<button class="btn ${cls}" data-a="${act}" ${attrs}>${id?ic(id,16):''}${E(title)}</button>`
const windowButtons=()=>`<div class="controls">${btn('win.min','minus','最小化','',16)}${btn('win.max','square','最大化或还原','',13)}${btn('win.close','x','关闭','close',17)}</div>`
const selectOpts=(items,sel,empty)=>[...(empty!==undefined?[["",empty]]:[]),...(Array.isArray(items)?items.map(x=>[x,x]):Object.entries(items))].map(([k,v])=>`<option value="${E(k)}" ${k==sel?'selected':''}>${E(v)}</option>`).join('')
const todo=new Map();let serial=0,fatal=''
function rpc(op,args={}){
 return new Promise((resolve,reject)=>{
  if(!host||fatal&&!op.startsWith('$'))return reject(Error(fatal||'请双击 Sonora.exe 启动'))
  let id=(mini?'m':'s')+Date.now()+'_'+(++serial)
  todo.set(id,{resolve,reject});host.postMessage({...args,id,op})
 })
}
const sendPeer=data=>rpc('$broadcast',{data}),showFile=path=>rpc('$show',{path}),read=k=>rpc('read',{k})
// The host persists requests in order. Send each edit immediately, and keep
// the latest immutable snapshot until the engine confirms the commit.
let mixWrite=null,closing=null
function save(k,v){
 const result=rpc('save',{k,v})
 if(k==='mix'&&!mini){
  const entry=mixWrite={value:v}
  entry.done=result.then(()=>{if(entry===mixWrite)mixWrite=null},e=>{
   entry.error=e
   if(entry===mixWrite&&!fatal)toast('工作台尚未保存 · '+e.message,true)
  })
 }
 return result
}
function win(action){
 if(action!=='close'||mini||fatal)return rpc('$window',{action})
 if(closing)return closing
 if(!mixWrite&&(typeof galleryNeedsSave==='undefined'||!galleryNeedsSave))return rpc('$window',{action})
 return closing=closeAfterSave().finally(()=>closing=null)
}
async function closeAfterSave(){
 let retry
 while(mixWrite){
  const entry=mixWrite
  let timer
  await Promise.race([entry.done,new Promise(r=>timer=setTimeout(r,10000))]);clearTimeout(timer)
  if(entry!==mixWrite)continue
  if(fatal)return
  if(entry.error&&entry!==retry){save('mix',entry.value);retry=mixWrite;continue}
  const reason=entry.error?.message||'保存仍未完成'
  onConfirm=()=>entry===mixWrite?rpc('$window',{action:'close'}):win('close')
  const unsavedGallery=typeof galleryNeedsSave!=='undefined'&&galleryNeedsSave?' 同时图库分配尚未保存。':''
  return modal('工作台尚未保存','<p>'+E(reason)+'。放弃并关闭可能丢失最近的更改。'+E(unsavedGallery)+'</p>',
   txtBtn('dismiss','','取消')+txtBtn('win.close','refresh-cw','重试保存','primary')+txtBtn('confirm','','放弃并关闭'),460)
 }
 if(typeof galleryNeedsSave!=='undefined'&&galleryNeedsSave){
  try{await galleryAction(async()=>{})}
  catch(e){
   onConfirm=()=>galleryNeedsSave?rpc('$window',{action:'close'}):win('close')
   return modal('图库尚未保存','<p>'+E(e?.message||String(e))+'。本次未保存的图片分配可能在重启后重新计算。</p>',
    txtBtn('dismiss','','取消')+txtBtn('win.close','refresh-cw','重试保存','primary')+txtBtn('confirm','','放弃并关闭'),460)
  }
 }
 return rpc('$window',{action:'close'})
}
function media(path){return 'https://media.sonora.invalid/'+btoa(String.fromCharCode(...new TextEncoder().encode(path))).replaceAll('+','-').replaceAll('/','_').replace(/=/g,'')}
host?.addEventListener('message',({data:d})=>{
 let task=todo.get(d.id)
 if(task){todo.delete(d.id);return d.ok?task.resolve(d.result):task.reject(Error(d.error))}
 if(!d.event)return
 if(d.event==='closeRequested'&&!mini){
  // Acknowledge immediately. The native fallback only covers a hung page.
  host.postMessage({op:'$window',action:'closeReceived',request:d.request})
  return win('close').catch(fail)
 }
 if(d.event==='fatal'){
  fatal=d.error;for(let t of todo.values())t.reject(Error(fatal));todo.clear()
  return modal('音频引擎已停止',`<p>${E(fatal)}</p>`,txtBtn('win.close','x','关闭程序','primary'))
 }
 if(d.event==='notice')return toast(d.message,true)
 Promise.resolve(onEvent(d)).catch(fail)
})
let toastTimer
function toast(s,err=false,wait=3000){let b=$('#toast');clearTimeout(toastTimer);b.innerHTML=ic(err?'circle-alert':'check-circle-2',17)+`<span>${E(s)}</span>`;b.classList.toggle('err',err);b.hidden=false;toastTimer=setTimeout(()=>b.hidden=true,err?Math.max(wait,5500):wait)}
function fail(e){if(e?.name==='AbortError')return;toast(e?.message||String(e),true)}
window.addEventListener('unhandledrejection',ev=>{fail(ev.reason);ev.preventDefault()})
let popupAnchor=null,dialogAnchor=null
function focusable(root){
 return $$('button:enabled,input:enabled,select:enabled,textarea:enabled,a[href],[tabindex]',root)
  .filter(el=>el.tabIndex>=0&&!el.disabled&&el.getClientRects().length)
}
function overlayKey(e){
 const popup=!$('#pop').hidden,root=popup?$('#pop'):!$('#shade').hidden?$('#modal'):null
 if(!root||e.defaultPrevented||e.ctrlKey||e.metaKey)return false
 const tab=e.key==='Tab',menu=popup&&['ArrowDown','ArrowUp','Home','End'].includes(e.key)&&e.target.matches('button')
 if(!tab&&!menu)return false
 const list=focusable(root),i=list.indexOf(e.target),last=list.length-1
 if(tab&&i!==-1&&i!==(e.shiftKey?0:last))return false
 e.preventDefault()
 const index=tab?(e.shiftKey?last:0):e.key==='Home'?0:e.key==='End'?last:(i+(e.key==='ArrowDown'?1:-1)+list.length)%list.length
 list[index]?.focus()
 return true
}
function closePop(restore=true){
 const p=$('#pop');if(!p||p.hidden)return
 const anchor=popupAnchor;popupAnchor=null
 p.hidden=true;p.replaceChildren()
 if(anchor?.isConnected){anchor.setAttribute('aria-expanded','false');if(restore)anchor.focus({preventScroll:true})}
}
function pop(anchor,html,w=260){
 closePop(false);popupAnchor=anchor;anchor.setAttribute('aria-expanded','true');anchor.setAttribute('aria-controls','pop')
 let p=$('#pop'),r=anchor.getBoundingClientRect();p.innerHTML=html;p.hidden=false;p.style.width=Math.min(innerWidth-24,w)+'px';p.style.left=clamp(r.left,12,innerWidth-p.offsetWidth-12)+'px';p.style.top=clamp(r.bottom+p.offsetHeight<innerHeight-8?r.bottom+7:r.top-p.offsetHeight-7,10,innerHeight-p.offsetHeight-10)+'px'
 focusable(p)[0]?.focus({preventScroll:true})
}
function modal(title,body,actions='',w=560){
 if(typeof closeFxPanel==='function')closeFxPanel()
 if(typeof cancelPackCoverEditor==='function'&&coverEditorPack)cancelPackCoverEditor()
 closePop()
 const el=$('#modal'),shade=$('#shade')
 if(!shade.hidden&&fatal&&el.querySelector('[data-a="win.close"]'))return
 if(shade.hidden){
  const trigger=document.activeElement
  dialogAnchor={trigger,uid:trigger?.closest?.('.track')?.dataset.uid,action:trigger?.dataset?.a}
  $('#app').inert=true
 }
 el.style.width=w+'px';el.setAttribute('aria-labelledby','dialogTitle')
 el.innerHTML=`<div class="dialog-title"><h2 tabindex="-1" id="dialogTitle">${E(title)}</h2>${fatal?'':btn('dismiss','x','关闭')}</div><div class="dialog-main">${body}</div>${actions?`<div class="dialog-buttons">${actions}</div>`:''}`
 shade.hidden=false;el.querySelector('.dialog-main').scrollTop=0
 // The title is a safe starting point even if Enter is still down.
 $('#dialogTitle').focus({preventScroll:true})
}
function hideModal(){
 const shade=$('#shade');if(shade.hidden)return
 const {trigger,uid,action}=dialogAnchor||{};dialogAnchor=null
 shade.hidden=true;$('#modal').replaceChildren();$('#app').inert=false
 let restore=trigger
 if(!restore?.isConnected&&uid&&action){
  const row=$$('.track[data-uid]').find(el=>el.dataset.uid===uid)
  restore=row&&$$('button[data-a]',row).find(el=>el.dataset.a===action)
 }
 if(restore?.isConnected&&!restore.disabled)restore.focus({preventScroll:true})
}
function dismiss(){
 if(fatal)return
 if(typeof closeFxPanel==='function')closeFxPanel()
 if(typeof cancelPackCoverEditor==='function'&&coverEditorPack)cancelPackCoverEditor()
 hideModal()
}
let onConfirm
function confirmDo(title,body,action,ok='确认'){onConfirm=action;modal(title,`<p>${E(body)}</p>`,txtBtn('dismiss','','取消')+txtBtn('confirm','check',ok,'primary'),420)}
function rangeFill(el){el.style.setProperty('--pct',(el.value-el.min)/(el.max-el.min)*100+'%')}
const waves=new WeakMap(),waveSvgCache=new WeakMap()
function waveSvgMarkup(data){
 if(!data?.length)return ''
 let cached=waveSvgCache.get(data)
 if(cached)return cached
 const n=Math.min(data.length,72),dx=96/n,wide=Math.max(.85,dx*.66)
 let d=''
 for(let i=0;i<n;i++){
  const start=Math.floor(i*data.length/n),end=Math.max(start+1,Math.floor((i+1)*data.length/n))
  let v=0;for(let j=start;j<end;j++)if(data[j]>v)v=data[j]
  const h=Math.max(1.8,30.5*Math.pow(v/255,.78)),y=(32-h)/2,x=i*dx
  d+=`M${x.toFixed(1)},${y.toFixed(1)}h${wide.toFixed(1)}v${h.toFixed(1)}h-${wide.toFixed(1)}Z`
 }
 cached=`<svg class="waveSvg" viewBox="0 0 96 32" preserveAspectRatio="none" aria-hidden="true"><path fill="currentColor" d="${d}"/></svg>`
 waveSvgCache.set(data,cached)
 return cached
}
function waveform(c,action='seek',cls='',attr=''){
 const canSvg=typeof document!=='undefined'&&typeof document.createElement==='function'&&c?.wave?.length
 const emptyCls=!c?.wave?.length?' empty':''
 const inner=canSvg?waveSvgMarkup(c.wave):'<canvas></canvas>'
 return `<div class="wave ${cls}${emptyCls}" data-a="${action}" ${attr} title="${['seek','deckSeek','detailSeek'].includes(action)?'点击或拖动波形定位试听':'点击波形定位试听'}" style="--c:${color(c.category)}">${inner}<span></span></div>`
}
function paintBatch(items){
 if(!items?.length)return
 const canSvg=typeof document!=='undefined'&&typeof document.createElement==='function'
 for(const [div,data] of items){
  if(!div)continue
  waves.set(div,data)
  if(!data?.length)continue
  if(canSvg){
   div.classList?.remove('empty')
   const existing=$('.waveSvg',div)
   if(existing&&div._wData===data)continue
   div._wData=data
   const markup=waveSvgMarkup(data)
   const target=existing||$('canvas',div)
   if(target){target.outerHTML=markup}
   else div.insertAdjacentHTML('afterbegin',markup)
  }else{
   const el=$('canvas',div);if(!el||!el.getContext)continue
   const rect=el.getBoundingClientRect(),w=rect.width,h=rect.height
   if(w<=0||h<=0)continue
   const dpr=window.devicePixelRatio||1
   el.width=Math.round(w*dpr);el.height=Math.round(h*dpr)
   const ctx=el.getContext('2d');ctx.scale(dpr,dpr);ctx.fillStyle=getComputedStyle(el).color
   const n=Math.min(data.length,Math.floor(w/2.65)),dx=w/n,wide=Math.max(1,dx*.68)
   ctx.beginPath()
   for(let i=0;i<n;i++){
    const start=Math.floor(i*data.length/n),end=Math.floor((i+1)*data.length/n)
    let value=0;for(let j=start;j<end;j++)value=Math.max(value,data[j])
    const y=Math.max(1.3,(h-1)*Math.pow(value/255,.78))
    ctx.roundRect(i*dx,(h-y)/2,wide,y,Math.min(1.15,wide/2))
   }
   ctx.fill()
  }
 }
}
function paint(div,data){if(div)paintBatch([[div,data]])}
function cursor(el,at){if(el)el.style.setProperty('--time',clamp(at)*100+'%')}
function pos(el,ev){let r=el.getBoundingClientRect();return clamp((ev.clientX-r.left)/r.width)}
let resized;window.addEventListener('resize',()=>{closePop();clearTimeout(resized);resized=setTimeout(()=>{if(typeof resetRowHeight==='function')resetRowHeight();if(typeof refreshPlayheadMetrics==='function')refreshPlayheadMetrics();if(!mini){renderRows?.(true);if(typeof updateGenreNav==='function')updateGenreNav()}},130)})
function dragPaths(paths,gesture){return rpc('$drag',{paths,gesture})}
function makeOpts(el,k,values,val,empty='全部'){return `<label>${el}<select data-field="${k}">${selectOpts(values,val,empty)}</select></label>`}
function fillRanges(root=document){$$('input[type=range]',root).forEach(rangeFill)}
