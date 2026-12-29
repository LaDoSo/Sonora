'use strict'

const fxPanel=(()=>{
 const presets=[
  ['清亮人声',{hp:100,lp:16200,delay:.08,beat:.5,verb:.18}],
  ['收音机',{hp:360,lp:3400}],
  ['弹跳回声',{hp:80,lp:11200,delay:.55,beat:.75,verb:.09}],
  ['小房间',{hp:60,lp:15000,verb:.39}]
 ].map(([name,values])=>[name,{...fxDefaults(),...values}])
 const beats=[.25,.5,.75,1,1.5,2]
 const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b)
 const button=(action,label,icon='',cls='')=>`<button type="button" class="btn ${cls}" data-fx-action="${action}">${icon?ic(icon,15):''}${label}</button>`
 const slider=(key,name,min,max,step)=>`<label class="fx-control"><span>${name}<output for="fx-${key}"></output></span><input type="range" id="fx-${key}" data-fx-param="${key}" min="${min}" max="${max}" step="${step}" aria-label="${name}"></label>`
 const body=t=>`<div id="fxPanel">
  <div class="fx-clip">${ic('audio-lines',16)}<b title="${E(t.name)}">${E(t.name)}</b><span id="fxTempo"></span></div>
  <div class="fx-presets" role="group" aria-label="效果预设">${presets.map(([name],i)=>`<button type="button" data-fx-preset="${i}">${name}</button>`).join('')}</div>
  <div class="fx-response" aria-hidden="true">
   <svg viewBox="0 0 480 64" preserveAspectRatio="none">
    <defs><linearGradient id="fxWash" x1="0" y1="0" x2="0" y2="1"><stop stop-color="currentColor" stop-opacity=".26"/><stop offset="1" stop-color="currentColor" stop-opacity=".02"/></linearGradient></defs>
    <path class="fx-grid" d="M0 9H480M0 27H480M0 45H480M160 0V64M320 0V64"/>
    <path id="fxArea" fill="url(#fxWash)"/><path id="fxLine" stroke="currentColor" stroke-width="2" vector-effect="non-scaling-stroke" fill="none"/>
   </svg>
   <div><span>20 Hz</span><span>200 Hz</span><span>2 kHz</span><span>20 kHz</span></div>
  </div>
  <div class="fx-pair">${slider('hp','高通',0,2000,20)}${slider('lp','低通',2000,20000,100)}</div>
  <div class="fx-pair">${slider('delay','延时量',0,100,1)}${slider('verb','混响量',0,100,1)}</div>
  <div class="fx-time"><div>延时间隔<small id="fxMs"></small></div><div class="fx-beats" role="group" aria-label="延时间隔（拍）">${beats.map(n=>`<button type="button" data-fx-beat="${n}" aria-label="${n} 拍" title="${n} 拍">${n}</button>`).join('')}</div><span>拍</span></div>
  <div class="fx-note" role="status" aria-live="polite"></div>
 </div>`
 let session=null,trial=null
 const current=s=>mix.list.find(t=>t.uid===s.uid)
 function curve(f){
  // Magnitude of the same bilinear second-order Butterworth sections as the
  // renderer. The horizontal axis spans three decades, the vertical 36 dB.
  const warp=hz=>Math.tan(Math.PI*hz/44100),hi=warp(f.hp),lo=warp(f.lp)
  let d=''
  for(let x=0;x<=480;x+=2){
   const hz=warp(20*10**(x/160)),loss=f.bypass?0:10*Math.log10((1+(hi/hz)**4)*(f.lp===20000?1:1+(hz/lo)**4))
   d+=(x?'L':'M')+x+' '+Math.min(64,9+loss*55/36).toFixed(2)
  }
  $('#fxLine').setAttribute('d',d);$('#fxArea').setAttribute('d',d+'L480 64H0Z')
 }
 function draw(s){
  const f=s.fx
  s.panel.dataset.bypass=String(f.bypass)
  const bypass=$('[data-fx-action="bypass"]',s.root)
  bypass.setAttribute('aria-pressed',f.bypass)
  bypass.title=f.bypass?'恢复当前效果':'暂时关闭所有效果，保留参数'
  for(const el of $$('[data-fx-param]',s.root)){
   const key=el.dataset.fxParam,v=f[key],freq=key==='hp'||key==='lp'
   const display=freq?(key==='hp'?v===0:v===20000)?'关闭':v>=1000?fmt(v/1000)+' kHz':v+' Hz':Math.round(v*100)+'%'
   el.value=freq?v:Math.round(v*100);rangeFill(el)
   el.setAttribute('aria-valuetext',display);$('output',el.parentElement).textContent=display
  }
  for(const el of $$('[data-fx-beat]',s.root))el.setAttribute('aria-pressed',+el.dataset.fxBeat===f.beat)
  for(const el of $$('[data-fx-preset]',s.root))el.setAttribute('aria-pressed',same(f,presets[+el.dataset.fxPreset][1]))
  const response=[f.hp,f.lp,f.bypass].join('/')
  if(s.response!==response){s.response=response;curve(f)}
  refresh()
 }
 function refresh(){
  const s=session;if(!s)return
  const t=current(s)
  if(!s.panel.isConnected||!t){close();if(!t)toast('这条轨道已被移除',true);return}
  const committed=fxState(t)
  if(!s.applying&&!same(committed,s.original)){
   const clean=same(s.fx,s.original)||same(s.fx,committed)
   s.original=committed;s.version++;s.loading=false;s.queued=false;s.error=''
   s.interrupted=!clean;s.conflict=clean?0:1
   if(clean){s.fx=committed;return draw(s)}
  }
  $('#fxTempo').textContent=fmt(mix.tempo)+' BPM'
  $('#fxMs').textContent=fmt(60000*s.fx.beat/mix.tempo)+' ms'
  const transport=$('[data-fx-action="play"]',s.root)
  if(s.playing!==playing){
   s.playing=playing;transport.innerHTML=ic(playing?'pause':'play',14,true)+(playing?'暂停组合':'播放组合')
  }
  const pending=t.pending||!t.render
  if(s.queued&&!pending&&!s.applying)return preview(s,s.fx)
  if(s.locked!==!!s.applying){
   s.locked=!!s.applying
   for(const el of $$('[data-fx-action],[data-fx-preset],[data-fx-beat],[data-fx-param]',s.root))el.disabled=s.locked
  }
  const apply=$('[data-fx-action="apply"]',s.root)
  apply.disabled=s.applying||pending
  apply.lastChild.textContent=s.conflict===2?'确认覆盖':'应用'
  for(const el of $$('[data-a="dismiss"]',s.root))el.disabled=s.applying
  transport.disabled=s.applying||s.starting||(!playing&&pending)
  const conflict=s.conflict===2?'点击「确认覆盖」会替换另一窗口保存的效果。':s.conflict?'另一窗口已更新效果，当前草稿已保留。':''
  const feedback=$('.fx-note',s.root),error=s.error||t.error||(!s.applying&&conflict)
  const text=error||(pending?'正在同步轨道…':s.applying?'正在应用效果…':s.loading?'正在准备试听…':
   s.interrupted?'试听已结束，调整参数或再次播放可继续试听。':
   !audible(t)?'当前组合中听不到此轨，请检查静音、独奏和音量。':s.fx.bypass?'已旁通，播放原声并保留参数。':
   playing?'正在随组合试听，应用后保存。':'播放组合可试听效果，应用后保存。')
  feedback.classList.toggle('fx-error',!!error)
  if(feedback.textContent!==text)feedback.textContent=text
 }
 function interrupt(uid,owner){
  if(!mini&&miniOpen)sendPeer({op:'fxInterrupted',uid,owner}).catch(fail)
  const s=session
  if(!s||s.applying||s.uid!==uid||owner&&owner!==s.owner||same(s.fx,s.original))return
  s.interrupted=true;s.loading=false;refresh()
 }
 // Only the window that initiated a new transport run may roll it back. A
 // later seek, pause, stop, audition or restart supersedes that run.
 function owns(owner){
  return trial&&trial.owner===owner&&trial.valid()&&(playing?pausedBeat===trial.start:
   startingMix?.valid()?startingMix.at===trial.start:pausedBeat===trial.paused)
 }
 function release(owner,accepted=false){
  if(!trial||trial.owner!==owner)return
  const original=trial.at,rollback=!accepted&&owns(owner);trial=null
  if(rollback){stopMix(false,false);pausedBeat=original%mixLen();updateTransportUI()}
 }
 async function perform({action,owner,uid,fx,original,pause,position,wasPlaying},remote=false){
  if(action==='close'){
   release(owner);return setTrackFx(uid,null,{cancel:true,owner})
  }
  if(action==='play'){
   if(pause!==playing||(!pause&&position!==pausedBeat)||startingMix?.valid()||resumeAfterRender?.()){
    if(remote)broadcastMix(true)
    return false
   }
   const own=owns(owner)
   if(playing){
    stopMix()
    if(own&&trial){trial.valid=playbackGuard();trial.paused=pausedBeat}
    return true
   }
   const t=mix.list.find(t=>t.uid===uid)
   if(!t||t.pending||!t.render||!same(fxState(t),original))return false
   const at=own?trial.at:pausedBeat,start=pausedBeat,ready=playMix()
   // playMix invalidates the previous run synchronously, before resume() settles.
   if(!wasPlaying&&startingMix)trial={owner,remote,at,start,valid:playbackGuard()}
   await ready
   return playing
  }
  if(action!=='preview'&&action!=='apply')return false
  const ok=await setTrackFx(uid,fx,{preview:action==='preview',owner,original,remote})
  if(ok&&action==='apply')release(owner,true)
  return ok
 }
 function request(s,action){
  const p={op:'fxRequest',id:crypto.randomUUID(),action,owner:s.owner,uid:s.uid,fx:s.fx,original:s.original,pause:playing,position:pausedBeat,wasPlaying:s.wasPlaying}
  if(!mini)return perform(p)
  if(action==='close')return sendPeer(p)
  // WebView acknowledges delivery before the main window finishes the operation.
  return new Promise((resolve,reject)=>{
   const signal=s.controller.signal
   const end=({error,ok})=>{
    clearTimeout(timer);host.removeEventListener('message',reply);signal.removeEventListener('abort',abort)
    error?reject(Error(error)):resolve(ok)
   }
   const abort=()=>end({ok:false})
   const reply=({data:d})=>{if(d.event==='peer'&&d.data?.op==='fxReady'&&d.data.id===p.id)end(d.data)}
   const timer=setTimeout(()=>end({error:'主窗口未能确认操作，请重试。'}),20000)
   host.addEventListener('message',reply);signal.addEventListener('abort',abort,{once:true})
   sendPeer(p).catch(e=>end({error:e.message}))
  })
 }
 function preview(s,fx){
  if(s.applying)return
  const t=current(s)
  s.fx=fxState({fx});s.error='';s.queued=t?.pending||!t?.render;s.loading=!s.queued;s.interrupted=false
  const version=++s.version;draw(s)
  if(session!==s||s.queued||s.version!==version)return
  s.ready=request(s,'preview').then(ok=>{
   if(ok===false&&session===s&&s.version===version)s.interrupted=true
  }).catch(e=>{
   if(session===s&&s.version===version)s.error=e.message||'无法试听效果'
  }).finally(()=>{if(session===s&&s.version===version){s.loading=false;refresh()}})
 }
 async function play(s){
  if(s.starting)return
  s.starting=true;refresh()
  try{
   const before=playing,at=pausedBeat,valid=playbackGuard()
   if(!before&&(s.interrupted||s.error))preview(s,s.fx)
   while(!playing&&session===s&&s.loading){
    const ready=s.ready;await ready
    if(ready===s.ready)break
   }
   if(session!==s||s.applying||before!==playing||(!before&&(s.error||s.interrupted)))return
   if(!before&&(s.queued||!valid()||at!==pausedBeat))return
   await request(s,'play')
  }finally{if(session===s){s.starting=false;refresh()}}
 }
 function finish(s){
  if(session!==s)return
  s.accepted=true;close();toast('已应用轨道效果')
 }
 async function apply(s){
  if(s.applying)return
  if(s.conflict===1){s.conflict=2;s.error='';refresh();return}
  s.applying=true;s.error='';s.loading=false;s.version++;refresh()
  try{
   const ok=await request(s,'apply')
   if(session!==s)return
   if(ok===false)throw Error('此轨道已更新，请重新应用')
   finish(s)
  }catch(e){
   if(session!==s)throw e
   s.applying=false;s.error=e.message||'无法应用效果';refresh()
  }
 }
 function close(){
  const s=session;if(!s)return
  session=null;s.controller.abort()
  if(!s.accepted)request(s,'close').catch(fail)
  if(s.panel.isConnected)hideModal()
 }
 function open(t){
  if(!t||!t.render||t.pending){toast(t?.error||'请等待轨道完成同步后再调整效果',true);return}
  close()
  modal('轨道效果',body(t),button('play','播放组合','play')+button('reset','重置','rotate-ccw')+
   '<div class="spacer"></div>'+txtBtn('dismiss','','取消')+button('apply','应用','check','primary'),554)
  const root=$('#modal'),panel=$('#fxPanel'),controller=new AbortController(),opts={signal:controller.signal}
  const s=session={owner:crypto.randomUUID(),uid:t.uid,original:fxState(t),fx:fxState(t),root,panel,controller,wasPlaying:playing,version:0}
  $('.dialog-title button',root).insertAdjacentHTML('beforebegin',button('bypass','旁通'))
  // Commit starts only on Apply. While its result is in flight, prevent a
  // second gesture from being presented as cancellation of that commit.
  const lockDismiss=e=>{
   if(s.applying&&(e.key==='Escape'||e.target===$('#shade'))){e.preventDefault();e.stopImmediatePropagation()}
  }
  for(const event of ['keydown','click'])document.addEventListener(event,lockDismiss,{...opts,capture:true})
  root.addEventListener('input',e=>{
   const k=e.target.dataset.fxParam
   if(k)preview(s,{...s.fx,[k]:+e.target.value/(k==='delay'||k==='verb'?100:1)})
  },opts)
  root.addEventListener('click',e=>{
   const el=e.target.closest('button');if(!el||el.disabled)return
   const d=el.dataset
   if(d.fxPreset!=null)return preview(s,{...presets[+d.fxPreset][1]})
   if(d.fxBeat!=null)return preview(s,{...s.fx,beat:+d.fxBeat})
   if(d.fxAction==='play')play(s).catch(fail)
   if(d.fxAction==='bypass')preview(s,{...s.fx,bypass:!s.fx.bypass})
   if(d.fxAction==='reset')preview(s,fxDefaults())
   if(d.fxAction==='apply')apply(s).catch(fail)
  },opts)
  draw(s);$('[data-fx-action="play"]',root).focus({preventScroll:true})
 }
 window.addEventListener('pagehide',close)
 host?.addEventListener('message',({data:d})=>{
  const p=d.event==='peer'?d.data:null
  if(mini&&p?.op==='fxInterrupted')interrupt(p.uid,p.owner)
  if(!mini&&p?.op==='fxRequest'){
   if(p.action==='close')perform(p,true).catch(fail)
   else perform(p,true).then(
    ok=>sendPeer({op:'fxReady',id:p.id,ok}),e=>sendPeer({op:'fxReady',id:p.id,error:e.message})
   ).catch(fail)
  }
  if(!mini&&d.event==='miniClosed'){
   if(trial?.remote)release(trial.owner)
   mixFX.clearPreviews(true)
  }
 })
 return {open,close,refresh,interrupt}
})()

function openFx(t){fxPanel.open(t)}
function closeFxPanel(){fxPanel.close()}
function refreshFxPanel(){fxPanel.refresh()}
