'use strict'

// The monitor keeps its own buffer, voices and cursor. Nothing here enters
// the arrangement, its 32-track budget, history, saved settings or exports.
mixAudition=(()=>{
 let current=null,pending=null,outgoing=null
 const draw=()=>{
  if(typeof syncAuditionReady==='function')syncAuditionReady()
  if(typeof drawAudition==='function')drawAudition()
 }
 // Cards can be updated in place while the host is rendering. Match the
 // requested sound and shot pattern, not just the row that selected them.
 const same=(a,b)=>!!a?.path&&!!b&&sameTune(a,b)&&(a.id==null||b.id==null||a.id===b.id)&&
  a.kind===b.kind&&(a.effectiveBpm??a.bpm??null)===(b.effectiveBpm??b.bpm??null)&&(a.kind==='loop'||a.category===b.category)
 const nextPosition=()=>Math.max(pausedBeat,mixPosition(context.currentTime+.012))
 function rhythm(clip,data,from){
  // Use the same offset/interval fields as a normal track. Never retrigger
  // a sample before it ends, even at a fractional number of frames per beat.
  const part=clip.category
  const repeat=part==='kick'||part==='hat'?1:part==='snare'||part==='clap'?2:0
  const length=data.length??Math.ceil(data.duration*context.sampleRate)
  if(repeat&&length<=Math.floor(repeat*beatSecs()*context.sampleRate)){
   return {offset:part==='hat'?.5:repeat===2?1:0,repeat,steps:null}
  }
  return {offset:Math.ceil(from)%mixLen(),repeat:0,steps:null}
 }
 function pattern(clip){
  if(current?.track.kind!=='shot'||!same(clip,current.clip))return null
  const {offset,repeat}=current.track
  return {offset,repeat,steps:null}
 }
 // Transfer a render only to its own clip. A pending hit obtains its final
 // rhythm from the decoded frame count, never a duration hint from the list.
 function take(clip){
  if(!same(clip,(pending||current)?.clip))return null
  const request=pending||current.request
  // Hand ownership of an unfinished render to the arrangement before any
  // subsequent preview can supersede it. A completed render needs no handoff.
  if(!request.claimed&&request.rendering&&request.gen)rpc('claimListen',{listenGen:request.gen}).catch(()=>{})
  request.claimed=true
  const autoplay=request.autoplay&&(!current||!current.started&&!!startingMix?.valid())
  const first=current?.first,waiting=!current||current.waiting,version=transportVersion
  // A waiting shot must not acquire the tail of an earlier, unheard beat.
  // A seek or a fresh transport start supersedes this one-time cue.
  function cue(){
   if(!waiting||version!==transportVersion)return
   if(first!=null)return {from:mixPosition(first),resume:true}
   const from=nextPosition(),loop=request.clip.kind==='loop'
   return {from:loop?Math.ceil(from):from,resume:loop}
  }
  return {ready:request.ready,tempo:request.tempo,clip:request.clip,pattern:pattern(clip),autoplay,cue,
   input:{...clip},matches:c=>request.tempo===mix.tempo&&same(c,request.clip)}
 }
 const shotPattern=(clip,data)=>rhythm(clip,data,playing?nextPosition():pausedBeat)
 function quietPlayer(){
  // Invalidate a library load before awaiting the new render. A paused
  // HTMLAudioElement alone cannot stop an outstanding inspect/sync reply.
  if(typeof loadingAudio!=='undefined'&&loadingAudio)stopPlayer()
  else if(player&&!player.paused)player.pause()
 }
 const matches=c=>same(c,(pending||current)?.clip)
 // The audio clock can pass a cue before its cleanup timer runs.
 const waiting=()=>!!current?.waiting&&(current.first==null||context.currentTime<current.first)
 const carrying=c=>!!(playing&&outgoing?.gate&&!outgoing.handoff&&outgoing.first!=null&&
  outgoing.first<=context.currentTime&&(pending||waiting())&&same(c,outgoing.clip))
 function state(){
  const item=pending||current
  return item?{id:item.clip.id,name:item.clip.name,pending:!!pending,playing:!!(current||outgoing)&&playing,waiting:waiting()}:null
 }
 function release(a){
  if(!a)return
  clearTimeout(a.cueTimer);a.waiting=false
  stopVoices(a.bank)
  a.gain?.disconnect();a.gate?.disconnect();a.gain=a.gate=null
 }
 function disconnect(switching=false){
  if(!current?.gain&&!outgoing)return
  if(outgoing?.handoff)switching=false
  // Keep only the loop that has actually begun. A second click before the
  // cue discards the unheard choice and retracts the old loop's cutoff.
  const now=context.currentTime,entered=current?.first!=null&&current.first<=now
  // A scheduled shot may not have sounded yet. Resume its tail only after
  // the audio clock has reached its first attack, even if the UI timer lags.
  if(entered)current.started=true
  if(!switching||entered){release(outgoing);outgoing=null}
  if(switching&&entered&&current.gate){outgoing=current;current=null}
  else{
   release(current)
   outgoing?.gate.gain.cancelScheduledValues(now)
  }
  applyMonitorLevel()
 }
 function cancel(switching=false){
  if(pending&&!pending.claimed){
   pending.controller.abort()
   if(pending.rendering&&pending.gen)rpc('cancelListen',{listenGen:pending.gen}).catch(()=>{})
  }
  pending=null;disconnect(switching);current=null
 }
 function stop(keepClock=false,handoff=null){
  if(!pending&&!current&&!outgoing)return
  cancel(playing&&!!handoff)
  if(outgoing)outgoing.handoff=handoff
  if(!keepClock&&playing&&!mix.list.some(audible))stopMix(true)
  draw()
 }
 function pause(reset){
  if(!current&&!pending&&!outgoing)return
  if(reset)cancel()
  else{
   disconnect()
   if(pending)pending.autoplay=false
  }
  draw()
 }
 function balance(peak){
  if(!current?.gain&&!outgoing)return 1
  // The monitor branches never overlap. Reserve the larger peak until the
  // switch, without changing the arrangement's measured peak or offline gain.
  let level=peak+Math.max(current?.gain?current.peak:0,outgoing?.peak||0),relative=1
  const target=outgoing?.handoff?.target
  if(target&&readyVoice(target)){
   // The incoming track uses the dry bus. Include the other tracks once
   // and reserve only the louder side of the sample-accurate switch.
   const other=mix.list.reduce((sum,t)=>sum+(t!==target&&readyVoice(t)?coarsePeak(monitorTrack(t)):0),0)
   relative=dryGain;level=Math.max(peak,(other+outgoing.peak)*relative)
  }
  const scale=level > mixCeiling ? mixCeiling / level : 1
  for(const a of [outgoing,current])if(a?.gain){
   setMonitorGain(a.gain.gain,a.track.gain*scale*relative,a.fresh)
   a.fresh=false
  }
  return scale
 }
 function attach(join,from){
  if(!current)return
  const a=current
  // Join loops in phase at a whole beat. Shots enter at their next event,
  // including the offbeat. Only a resumed shot can start partway through.
  const loop=a.track.kind==='loop'
  a.gain=context.createGain();a.fresh=true
  // Keep the sample-accurate cutoff separate from fader gain automation.
  if(loop){a.gate=context.createGain();a.gain.connect(a.gate).connect(master)}
  else a.gain.connect(master)
  a.from=join?(loop?Math.ceil(from):from):pausedBeat
  a.resume=loop||(!join&&!!a.started);a.waiting=true;a.first=null
  applyMonitorLevel();draw()
 }
 function resume(){
  // Seeking during a pending swap keeps the outgoing loop on the new clock.
  if(pending&&outgoing){
   stopVoices(outgoing.bank)
   outgoing.from=pausedBeat;outgoing.resume=true
  }else attach(false)
 }
 function scheduleMonitor(actual,until){
  // A cold render may span several scheduling windows.
  for(const a of [outgoing,current]){
   if(!a?.gain||a.from>=until-1)continue
   const first=scheduleTrack(a.track,a.data,a.gain,a.from,until,actual,a.resume,a.bank)
   a.from=until;a.resume=false
   if(a!==current||!a.waiting||a.first!=null||first==null)continue
   a.first=first
   atCue(a,first,()=>{
    if(current!==a||!a.waiting)return
    if(outgoing){release(outgoing);outgoing=null;applyMonitorLevel()}
    a.waiting=false;draw()
   })
  }
 }
 function atCue(a,first,done){
  // Place the cutoff between samples to avoid floating-point roundoff
  // leaking one extra frame of the old loop (0.56 * 44100 > 24696).
  outgoing?.gate.gain.setValueAtTime(0,Math.max(0,first-.25/context.sampleRate))
  const cue=()=>{
   if(!a.gain)return
   const delay=(first-context.currentTime)*1000
   if(delay>0)a.cueTimer=setTimeout(cue,Math.max(12,delay))
   else done()
  }
  cue()
 }
 // The audio clock controls the cutoff. A delayed UI timer only frees nodes.
 function finish(h,first){
  const a=outgoing
  if(!a||a.handoff!==h||a.joined)return
  a.joined=true
  const end=()=>{if(outgoing===a){disconnect();draw()}}
  if(first>context.currentTime)atCue(a,first,end)
  else end()
 }
 async function load(request,kind){
  const {clip,tempo,controller,gen}=request
  const {signal}=controller
  request.rendering=true
  let render
  try{render=await rpc('audio',{path:clip.path,bpm:tempo,source:clip.effectiveBpm??clip.bpm??null,pitch:clip.pitch||0,kind,...(gen?{listenGen:gen}:{})})}
  finally{request.rendering=false}
  if(signal.aborted||render?.cancelled)return
  const data=await readRender(render.path,signal)
  if(signal.aborted||!data)return
  return {render,data}
 }
 async function listen(clip){
  if(mini||!clip)return
  if(typeof stepSerial!=='undefined')stepSerial++
  if(matches(clip)){stop();return}
  // Keep the live loop and retract the scheduled cutoff without a new render.
  if(carrying(clip)){
   cancel(true)
   if(outgoing){
    current=outgoing;outgoing=null
    clearTimeout(current.cueTimer);current.waiting=false
    applyMonitorLevel();draw();return
   }
  }
  if(!clip.path)throw Error('未找到推荐采样路径')
  clip={...clip}
  stopTrackPreview();cancel(true);quietPlayer()
  const request=pending={clip,controller:new AbortController(),autoplay:!playing,tempo:mix.tempo,gen:typeof nextListenGen==='function'?nextListenGen():0}
  draw()
  try{
   const kind=clip.kind==='loop'?'loop':'shot'
   request.ready=load(request,kind)
   const audio=await request.ready
   if(pending!==request)return
   if(!audio){stop();return}
   if(request.tempo!==mix.tempo){stop();return}
   const {render,data}=audio
   quietPlayer();music()
   const from=playing?nextPosition():pausedBeat
   const params=kind==='shot'?rhythm(clip,data,from):{offset:0,repeat:null,steps:null}
   const track={render,kind,...params,duration:data.duration,gain:.75,pan:0}
   const a=current={clip,track,data,request,bank:new Set(),peak:peakBound(track,track.gain,data)}
   pending=null
   if(playing){attach(true,from);schedule()}
   else if(request.autoplay)await playMix(pausedBeat,()=>current===a)
   draw()
  }catch(error){
   if(pending!==request&&current?.request!==request)return
   stop();throw error
  }
 }
 return {state,matches,carrying,pattern,take,shotPattern,listen,stop,pause,balance,finish,transferTarget:()=>outgoing?.handoff?.target,ready:()=>!!current,resume,schedule:scheduleMonitor}
})()

function auditionClip(c){return mixAudition.listen(c)}
function stopAudition(){mixAudition.stop()}
function auditionId(){return mixAudition.state()?.id??null}
function auditionState(){return mixAudition.state()}
function auditionPattern(c){return mixAudition.pattern(c)}
