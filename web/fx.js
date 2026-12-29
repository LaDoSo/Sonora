'use strict'

function fxDefaults(){return {hp:0,lp:20000,delay:0,beat:.5,verb:0,bypass:false}}
function fxState(t){
 const f=t?.fx||{},n=(v,min,max,fallback)=>Number.isFinite(v)?Math.min(max,Math.max(min,v)):fallback
 const hp=n(f.hp,0,2000,0)
 return {hp:hp>0?Math.max(20,hp):0,lp:n(f.lp,2000,20000,20000),delay:n(f.delay,0,1,0),
  beat:[.25,.5,.75,1,1.5,2].includes(f.beat)?f.beat:.5,verb:n(f.verb,0,1,0),bypass:!!f.bypass}
}
function fxActive(t){const f=fxState(t);return !f.bypass&&(f.hp>0||f.lp<20000||f.delay>0||f.verb>0)}
function setTrackFx(uid,fx,options={}){return command('fx',{uid,fx,...options})}

mixFX=(()=>{
 // A track object belongs to a single arrangement revision. An undo can
 // restore the same UID on a different object. Never attach a late reply to it.
 const state=new Map()
 const params=t=>fxActive(t)?{fx:fxState(t)}:{}
 const sound=t=>JSON.stringify(params(t))
 function track(t){
  const wet=state.get(t)?.wet
  return wet?{...t,render:wet.render,fxBuffer:wet.data}:t
 }
 function replace(t,previous,force=false){
  const current=track(t)
  if(!force&&previous===current.render?.path)return
  const f=faders.get(t.uid)
  if(!playing||!f){refreshLevel();return}
  // Preserve every other track, the transport and already elapsed audio.
  // Recreate just this track's active tails and future hits at their exact
  // offsets. A short crossfade prevents clicks on sustained notes.
  const now=context.currentTime,actual=mixPosition(now)
  const old=f.input,input=context.createGain();input.connect(f.pan);f.input=input
  // Keep the first attack if it falls inside the scheduling lead. Finish
  // an active ramp before the next one. A still-queued switch can instead
  // take the same slot, so even a burst of edits adds at most one ramp.
  const lead=now+.006,ramp=lead>=beginTime&&typeof old.gain.linearRampToValueAtTime==='function'
  const queued=f.fadeStart>=lead,fade=ramp&&!queued
  const start=queued?f.fadeStart:Math.max(lead,f.fadeEnd||0),end=start+.009
  if(fade){
   old.gain.setValueAtTime(1,start);old.gain.linearRampToValueAtTime(0,end)
   setTimeout(()=>{try{old.disconnect()}catch{}},Math.max(25,Math.ceil((end-now)*1000)+40))
  }else old.disconnect()
  if(ramp){
   f.fadeStart=start;f.fadeEnd=end
   input.gain.setValueAtTime(0,now);input.gain.linearRampToValueAtTime(0,start);input.gain.linearRampToValueAtTime(1,end)
  }
  refreshLevel()
  for(const voice of nodes)if(voice.mixInput===old){
   if(fade){if(voice.mixEnd>end)voice.stop(end)}
   else{try{voice.stop()}catch{}voice.onended?.()}
  }
  const from=Math.max(pausedBeat,mixPosition(start))
  if(from<plannedTo)scheduleTrack(current,monitorBuffer(current),input,from,plannedTo,actual,true)
 }
 function abort(job){if(job)job.controller.abort()}
 function interrupted(t,s){if((s.preview||s.wet)&&typeof fxPanel!=='undefined')fxPanel.interrupt(t.uid,s.owner)}
 function discard(t){const s=state.get(t);if(s){state.delete(t);abort(s.preview);abort(s.commit);interrupted(t,s)}}
 function prune(){for(const t of state.keys())if(!mix.list.includes(t))discard(t)}
 function cleanup(t,s){if(state.get(t)===s&&!s.preview&&!s.commit&&!s.wet)state.delete(t)}
 function cancel(t){
  const s=state.get(t);if(!s)return
  abort(s.preview);s.preview=null
  const old=s.wet?.render.path;s.wet=null
  if(old)replace(t,old)
  cleanup(t,s)
 }
 function clearPreviews(remoteOnly=false){for(const [t,s] of state)if(!remoteOnly||s.remote){interrupted(t,s);cancel(t)}}
 function discardAll(){clearPreviews();for(const t of state.keys())discard(t)}
 const pending=()=>Array.from(state.values()).some(s=>s.commit)
 async function flush(){
  while(pending())await Promise.all(Array.from(state.values(),s=>s.commit?.done))
 }
 async function load(t,s,job){
  const {signal}=job.controller,key=sound(job)
  if(s.wet?.key===key)return s.wet
  if(sound(t)===key)return {key,render:t.render,data:buffers.get(t.render.path)}
  const render=await rpc('audio',{interactive:true,path:t.path,bpm:mix.tempo,source:t.source,pitch:t.pitch||0,kind:t.kind,...clipAudioOpts(t),...params(job)})
  if(signal.aborted)return
  const data=await readRender(render.path,signal)
  if(signal.aborted||!data)return
  return {key,render,data}
 }
 async function edit(t,v){
  const prior=state.get(t)
  if(v.cancel){if(!v.owner||v.owner===prior?.owner)cancel(t);return true}
  if(t.pending||!t.render||!buffers.has(t.render.path))throw Error('请等待轨道完成同步后再调整效果')
  if(v.original&&JSON.stringify(v.original)!==JSON.stringify(fxState(t)))throw Error('另一窗口已更新轨道效果，请重新打开核对')
  if(prior&&prior.owner!==v.owner){
   if(prior.commit)throw Error('另一窗口正在应用效果，请稍后重试')
   interrupted(t,prior);cancel(t)
  }
  const s=state.get(t)||{preview:null,commit:null,wet:null,owner:v.owner,remote:v.remote};state.set(t,s)
  const type=v.preview?'preview':'commit'
  // Promote a matching in-flight preview. A queued debounce has no audio to reuse.
  const reuse=!v.preview&&s.preview?.loading&&sound(s.preview)===sound(v)?s.preview:null
  if(!reuse)abort(s.preview)
  s.preview=null
  if(!v.preview)abort(s.commit)
  const job=s[type]={controller:reuse?.controller||new AbortController(),fx:fxState(v)},signal=job.controller.signal
  const valid=()=>!signal.aborted&&s[type]===job&&state.get(t)===s&&mix.list.includes(t)
  let timer
  // Superseding a job must also release an export waiting for that job,
  // including when a previous server response is still in flight.
  const cancelled=new Promise(resolve=>signal.addEventListener('abort',()=>{clearTimeout(timer);resolve(null)},{once:true}))
  const result=v.preview?new Promise((resolve,reject)=>{
   timer=setTimeout(()=>{job.loading=load(t,s,job);job.loading.then(resolve,reject)},105)
  }):reuse?.loading||load(t,s,job)
  job.done=Promise.race([result,cancelled]).then(ready=>{
   if(!ready||!valid())return false
   const before=track(t).render.path
   if(v.preview){s.wet=ready;replace(t,before);return true}
   const changed=JSON.stringify(fxState(t))!==JSON.stringify(job.fx)
   if(changed)remember()
   t.fx=job.fx;t.render=ready.render;buffers.set(t.render.path,ready.data)
   if(!s.preview&&s.wet===job.previous)s.wet=null
   replace(t,before)
   if(changed)markChanged('rows',[t])
   return true
  }).catch(error=>{
   if(!valid())return false
   if(!v.preview&&s.wet===job.previous&&!s.preview)cancel(t)
   throw error
  }).finally(()=>{if(s[type]===job)s[type]=null;cleanup(t,s)})
  job.previous=s.wet
  return job.done
 }
 return {params,track,edit,discard,discardAll,clearPreviews,prune,pending,flush,reschedule:t=>replace(t,null,true)}
})()
