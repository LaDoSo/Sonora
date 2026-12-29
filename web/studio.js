'use strict'
const defaultMix=()=>({tempo:120,bars:4,style:'',styleAuto:true,key:'',keyMode:'auto',locked:false,list:[],faders:{}})
const AUTO_PACK_STYLE='__sonora_auto_pack_style__'
function trackPackStyle(t){
 const byPack=typeof stats==='undefined'?null:stats.packStyles
 const labels=t.pack&&byPack&&Object.hasOwn(byPack,t.pack)?byPack[t.pack]:null
 const valid=list=>Array.isArray(list)?list.find(s=>typeof s==='string'&&s.trim())||'':''
 return valid(t.styles)||valid(labels)
}
function automaticPackStyle(list=mix.list){
 const votes=new Map()
 for(const t of list){
  if(t.error)continue
  const label=trackPackStyle(t)
  if(label){
   // Majority wins; on a tie the last added matching track wins.
   const n=votes.get(label)||0
   votes.delete(label);votes.set(label,n+1)
  }
 }
 let answer='',count=0
 for(const [label,n] of votes)if(n>=count){answer=label;count=n}
 return answer
}
function latestIndexedPack(){
 const slots=typeof stats==='undefined'?null:stats.packDefaultSlots
 let pack='',ordinal=-1
 for(const [name,slot] of Object.entries(slots||{}))if(Number.isSafeInteger(slot)&&slot>ordinal){pack=name;ordinal=slot}
 return pack
}
function automaticReferenceValue(fallback=''){
 const source=mix.autoSourcePack,packs=typeof stats==='undefined'?null:stats.packs
 const pack=source&&packs&&Object.hasOwn(packs,source)?source:latestIndexedPack()
 const filter=mix.autoSourceStyle&&typeof stats!=='undefined'&&stats.styles?.[mix.autoSourceStyle]>0?mix.autoSourceStyle:''
 return automaticPackStyle()||(!mix.list.length?filter||fallback||trackPackStyle({pack})||(!pack&&typeof inferredStyles==='function'?inferredStyles(1)[0]:'')||'':'')
}
function syncAutomaticReference(fallback=''){
 if(mini||mix.styleAuto!==true)return false
 const next=automaticReferenceValue(fallback)
 if(next===mix.style)return false
 mix.style=next
 return true
}
let mix=defaultMix(),playing=false,busyExport=false,miniOpen=false,focusedGroup='drums',subType='',ghosts=[],ghostId=0,ghostTimer,hintTimer,hoverDrag,collapsed={},rendered=[],lastLabel='',lastExport='',exportKey='',pin=true
let context,output,master,beginTime=0,pausedBeat=0,plannedTo=0,clockId,buffers=new Map(),nodes=new Set(),faders=new Map(),saving,stamp=0,historyStack=[],future=[],groupEditToken=0
let mixAudition=null,mixFX=null,transportVersion=0,additionVersion=0,mixAudioGen=0,resumeAfterRender=null,startingMix=null
let importCancelledAt=0,openingMix=null
let miniSession='',mixSerial=0,auditionReady=false
const preparing=new WeakMap(),gainOrigins=new WeakMap()
const trackReads=new Map(),renderWaits=new Map()
// Always ask the engine for its current render first. Its path includes the
// file revision, speed, tuning and effects. Only the decoded PCM is shared.
const readRender=(()=>{
 const recent=new Map(),jobs=new Map(),limit=48*1024*1024
 let used=0
 function retain(path,data){
  const size=data.length*data.numberOfChannels*4
  if(!(size>0&&size<=limit))return
  while(used+size>limit||recent.size>=24){
   const first=recent.keys().next().value
   used-=recent.get(first).size;recent.delete(first)
  }
  recent.set(path,{size,data});used+=size
 }
 async function decode(path,job){
  const {signal}=job.controller
  try{
   const response=await fetch(media(path),{signal})
   if(!response.ok)throw Error('未能读取生成的试听缓存')
   const bytes=await response.arrayBuffer()
   if(signal.aborted)return
   const data=await music().decodeAudioData(bytes)
   if(!signal.aborted){retain(path,data);return data}
  }finally{if(jobs.get(path)===job)jobs.delete(path)}
 }
 return function(path,signal){
  if(signal?.aborted)return
  if(buffers.has(path))return buffers.get(path)
  const hit=recent.get(path)
  if(hit){recent.delete(path);recent.set(path,hit);return hit.data}
  let job=jobs.get(path)
  if(!job){
   job={controller:new AbortController(),users:0};jobs.set(path,job)
   job.ready=decode(path,job)
  }
  // A monitor and a permanent track can be waiting on the same fetch.
  // A cancelled consumer must not stop the other one or its replacement.
  job.users++
  return new Promise((resolve,reject)=>{
   const cancel=()=>{
    job.users--
    if(!job.users&&jobs.get(path)===job){jobs.delete(path);job.controller.abort()}
    resolve()
   }
   signal?.addEventListener('abort',cancel,{once:true})
   job.ready.then(resolve,reject).finally(()=>signal?.removeEventListener('abort',cancel))
  })
 }
})()
const tracksReady=()=>Promise.all(mix.list.map(t=>preparing.get(t)))
function playbackGuard(){
 const version=transportVersion,token=typeof playingToken==='undefined'?null:playingToken
 return ()=>version===transportVersion&&(token===null||token===playingToken)
}
const mixLen=()=>mix.bars*4,beatSecs=()=>60/mix.tempo,playhead=()=>playing&&context?Math.max(pausedBeat,mixPosition())%mixLen():pausedBeat
// The timeline stores elapsed beats, while bar and beat labels start at one.
function beatLabel(offset){
 const beat=Math.floor(offset),part=Math.round((offset-beat)*10000)/10000
 return '第 '+(Math.floor(beat/4)+1)+' 小节 · 第 '+(beat%4+1)+' 拍'+(part?' + '+part:'')
}
// Each pass lasts an integer number of frames, just like the exported WAV.
// Keep the original tempo within a pass, including while resuming a tail.
function mixPosition(time=context.currentTime){
 const rate=context.sampleRate,fpb=rate*60/mix.tempo,stop=mixLen(),period=sampleFrame(stop*fpb)
 const frame=sampleFrame(time*rate)-sampleFrame(beginTime*rate)
 return frame<0?frame/fpb:Math.floor(frame/period)*stop+(frame%period)/fpb
}
const mixerVisible=()=>mini||view==='studio'
function music(){
 if(!context){
  context=new AudioContext({sampleRate:44100});output=context.createGain();master=context.createWaveShaper()
  // The server measures the same gain used for export. A zero-latency safety
  // ceiling only catches transients during live control changes.
  master.curve=Float32Array.from({length:101},(_,i)=>Math.max(-.98,Math.min(.98,(i-50)/50)))
  output.connect(master).connect(context.destination)
 }
 return context
}
const savedTrack=({render,error,pending,token,...t})=>t
// A fader preview may overlap an unrelated edit or an asynchronous save.
// Only the final change belongs in the project and undo history.
function snapshot(){
 const committed=t=>gainOrigins.has(t)?{...t,gain:gainOrigins.get(t).gain}:t
 const faders=Object.fromEntries(Object.entries(mix.faders).map(([g,f])=>[g,committed(f)]))
 return structuredClone({...mix,faders,list:mix.list.map(t=>savedTrack(committed(t)))})
}
// Mute, gain and similar edits can capture a waiting shot before its frame
// count is known. Resolve only matching placeholders, keeping manual grids.
function resolveShotTiming(t,pattern){
 function apply(row){Object.assign(row,pattern);delete row.followShot}
 for(const state of [...historyStack,...future]){
  if(state.tempo!==mix.tempo||state.bars!==mix.bars)continue
  const row=state.list.find(r=>r.uid===t.uid)
  if(row?.followShot&&row.category===t.category&&sameTiming(row,t)&&sameAudio(row,t))apply(row)
 }
 apply(t)
}
function remember(){if(!mini){historyStack.push(snapshot());if(historyStack.length>40)historyStack.shift();future=[]}}
let broadcastTimer=0,bounceSig='',dragLevelAt=-Infinity,rackScrollRaf=0
function markChanged(mode='full',changed=null){
 const styleChanged=syncAutomaticReference()
 rendered=[];lastLabel='';exportKey='';stamp++;if(!mini)save('mix',snapshot());prune()
 if(styleChanged&&typeof document!=='undefined'){studioOptions();if(mixerVisible())updateArrangement()}
 if(mode==='state'&&mixerVisible()&&$('#rack'))updateMixStateUI()
 else if(mode!=='rows'||!reconcileRack(changed||[]))syncMix()
}
function prune(){
 mixFX?.prune()
 // A removed row can still have an audio RPC in flight. It no longer
 // belongs to this tempo change, even if its response never arrives.
 for(const [release,t] of renderWaits)if(!mix.list.includes(t)){renderWaits.delete(release);release()}
 for(const [t,read] of trackReads)if(!mix.list.includes(t)){read.abort();trackReads.delete(t)}
 const used=new Set(mix.list.map(t=>t.render?.path))
 for(const p of buffers.keys())if(!used.has(p))buffers.delete(p)
}
function broadcastMix(immediate=false){
 if(mini||!miniOpen)return
 clearTimeout(broadcastTimer)
 const send=()=>{broadcastTimer=0;if(!mini&&miniOpen)sendPeer({op:'mix',session:miniSession,serial:++mixSerial,auditionReady:!!mixAudition?.ready(),clipStretch:clipStretchMode(),mix,playing,previewUid,at:playhead(),rendered,lastLabel,busyExport,canBack:!!historyStack.length,canRedo:!!future.length})}
 if(immediate)send();else broadcastTimer=setTimeout(send,60)
}
function syncMix(draw=true){
 trackCount=mix.list.length;counter();if(draw&&mixerVisible())studioDraw()
 broadcastMix()
}
const active=t=>!t.mute&&(!mix.list.some(a=>a.solo)||t.solo)&&!(mix.faders[t.group]?.mute)&&(!Object.values(mix.faders).some(g=>g.solo)||mix.faders[t.group]?.solo)
const gainOf=t=>Math.min(1.5,t.gain*(mix.faders[t.group]?.gain??1))
const faderTime=.012
function updateNodes(drag=false){
 if(!context)return
 const target=mixAudition?.transferTarget()
 if(target&&!audible(target))mixAudition.stop(true)
 dragLevelAt=context.currentTime;refreshLevel(drag)
 for(const t of mix.list){
  const f=faders.get(t.uid);if(!f)continue
  f.gain.gain.setTargetAtTime(active(t)?gainOf(t):0,context.currentTime,faderTime)
  f.pan.pan.setTargetAtTime(t.pan,context.currentTime,faderTime)
 }
}
// A normalized source window belongs to a track, like its pitch or stretch.
const validClipTrim=v=>v==null||Array.isArray(v)&&v.length===2&&v.every(Number.isFinite)&&v[0]>=0&&v[1]<=1&&v[0]<v[1]
function canonicalClipTrim(v){
 if(v==null)return null
 const a=Math.round(v[0]*1e8)/1e8,b=Math.round(v[1]*1e8)/1e8
 return a===0&&b===1?null:[a,b]
}
const trimRange=t=>t.trim??[0,1]
const trimSpan=t=>{const [a,b]=trimRange(t);return b-a}
function fullClipBeats(t){
 if(t.stretchBeats)return t.stretchBeats
 const f=t.render
 if(f?.full_frames>0)return f.full_frames/(f.sample_rate||44100)/beatSecs()
 if(f?.beats>0&&typeof fxActive==='function'&&fxActive(t))return f.beats/(f.trim?f.trim[1]-f.trim[0]:1)
 // Audio duration and the repeat period need not match. A short sound in
 // a longer cycle must keep the empty portion of the cycle visible.
 const sec=f?.duration||t.duration||0
 return sec/beatSecs()/(f?.trim?f.trim[1]-f.trim[0]:1)
}
const clipBeats=t=>fullClipBeats(t)*trimSpan(t)
const clipAudioOpts=t=>({...t.stretchBeats&&{stretchBeats:t.stretchBeats},...t.trim&&{trim:t.trim}})
function clipWave(t){
 if(!t.trim||!t.wave?.length)return t.wave
 const [a,b]=t.trim,n=t.wave.length,first=Math.min(n-1,Math.floor(a*n)),end=Math.max(first+1,Math.ceil(b*n))
 return t.wave.slice(first,end)
}
const clipStretchMode=()=>typeof prefs!=='undefined'&&prefs.clipStretch===true
function clipModeMarkup(){return '<button id="clipStretch" type="button" class="clipMode" data-a="m.stretchMode" aria-label="切换拉伸模式" aria-pressed="false">拉伸 <small>关</small></button>'}
function updateClipModeUI(){
 if(typeof document==='undefined'||typeof document.createElement!=='function')return
 const on=clipStretchMode(),button=$('#clipStretch'),rack=$('#rack')
 if(button){button.classList.toggle('enabled',on);button.setAttribute('aria-pressed',on);button.title=on?'拉伸已开启：拖动片段边缘改变时长和速度；点击切换为无损裁剪':'拉伸已关闭：拖动边缘仅裁剪或恢复原采样；点击开启变速拉伸';const state=$('small',button);if(state)state.textContent=on?'开':'关'}
 if(rack&&rack.dataset.clipMode!==(on?'stretch':'trim')){rack.dataset.clipMode=on?'stretch':'trim';for(const edge of $$('.clipEdge',rack))edge.title=(on?'拉伸':'裁剪 / 恢复')+(edge.dataset.edge==='left'?'左边缘':'右边缘');for(const block of $$('.block',rack))block.title=block.dataset.copy?copyHint():blockHint()}
}
function interval(t){if(t.repeat!==null&&t.repeat!==undefined)return t.repeat;if(t.kind==='shot')return 0;let b=t.stretchBeats||(t.trim?(t.render?.full_beats||(!t.render?.trim&&t.render?.beats)||fullClipBeats(t)):t.render?.beats)||t.duration*mix.tempo/60;return b>=.25?b:0}
// All positions are absolute beats within one pass of the arrangement. An
// enabled grid repeats every four beats, regardless of the sample's length.
const MAX_COPIES=256
// The original clip can keep its automatic repeats. Manual copies share
// its buffer, fader and FX and have their own absolute, sorted beat positions.
function* trackEvents(t,end=mixLen(),originalOnly=false){
 const copies=!originalOnly&&!t.steps&&t.copies
 let j=0
 const span=t.steps ? .25 : interval(t)||mixLen()
 for(let i=0;span>0;i++){
  const at=t.offset+i*span
  if(copies){
   while(j<copies.length&&copies[j]<at-1e-7&&copies[j]<end)yield [copies[j++],1]
   if(Math.abs(copies[j]-at)<1e-7)j++
  }
  if(!(at<end))break
  const velocity=t.steps?t.steps[i%16]:1
  if(velocity>0)yield [at,velocity]
 }
}
function manualPositions(t){
 return t.copies?.length&&!t.steps?{positions:Array.from(trackEvents(t),e=>e[0])}:{}
}
const hasEvents=t=>!trackEvents(t).next().done
const audible=t=>active(t)&&gainOf(t)>0&&hasEvents(t)
const readyVoice=t=>!t.pending&&!!t.render&&audible(t)
const playable=t=>readyVoice(t)&&buffers.has(t.render.path)
const awaitingTracks=()=>!playing&&mix.list.some(t=>t.pending)&&!mix.list.some(readyVoice)
const mustWait=()=>awaitingTracks()&&!(mini?auditionReady:mixAudition?.ready())
function syncAuditionReady(){
 const ready=!!mixAudition?.ready()
 if(mini||ready===auditionReady)return
 auditionReady=ready
 // While all tracks are waiting, a paused monitor can be the only playable sound.
 if(!awaitingTracks())return
 if(mixerVisible()&&$('#rackBar'))updateRackBarMeta()
 broadcastMix()
}
const scopeFor=tracks=>tracks.map(t=>({...argsFor(t),group:t.group,name:t.name}))
// Python's round() uses ties to even. Trigger and end frames are computed
// in the arrangement's sample domain, independent of the device start time.
function sampleFrame(v){const n=Math.floor(v);return v-n===.5?n+(n&1):Math.round(v)}
const monitorTrack=t=>mixFX?.track(t)??t
const monitorBuffer=t=>t.fxBuffer||buffers.get(t.render?.path)
const overlapPeaks=new WeakMap()
function overlapBound(b,gap){
 const saved=overlapPeaks.get(b)??new Map()
 if(saved.has(gap))return saved.get(gap)
 // At any instant, read positions of overlapping voices are at least gap
 // frames apart. Each such window can supply at most one of those samples.
 const channels=Array.from({length:b.numberOfChannels},(_,i)=>b.getChannelData(i))
 let sum=0
 for(let from=0;from<b.length;from+=gap){
  const end=Math.min(from+gap,b.length);let peak=0
  for(const data of channels)for(let i=from;i<end;i++)peak=Math.max(peak,Math.abs(data[i]))
  sum+=peak
 }
 if(saved.size>=16)saved.delete(saved.keys().next().value)
 saved.set(gap,sum);overlapPeaks.set(b,saved);return sum
}
function peakBound(t,gain=gainOf(t),b=monitorBuffer(t),refine=false){
 const fpb=context.sampleRate*60/mix.tempo
 const length=b?.length||t.render.frames||Math.ceil((b?.duration||t.render.duration||120)*context.sampleRate)
 const queue=[];let first=0,sum=0,peak=0,previous=-Infinity,gap=Infinity,velocityPeak=0
 for(const [at,velocity] of trackEvents(t)){
  const frame=sampleFrame(at*fpb)
  gap=Math.min(gap,frame-previous);previous=frame;velocityPeak=Math.max(velocityPeak,velocity)
  while(first<queue.length&&queue[first][0]<=frame)sum-=queue[first++][1]
  queue.push([frame+length,velocity]);sum+=velocity;peak=Math.max(peak,sum)
 }
 let bound=peak*(t.render.peak??1)
 // Never scan long buffers on the playback thread. Their original bound
 // stays in effect until the server reports the exact peak.
 if(refine&&gap>0&&gap<length&&b?.numberOfChannels&&b.length<=context.sampleRate*8)
  bound=Math.min(bound,overlapBound(b,gap)*velocityPeak)
 return gain*bound*(1+Math.sin(Math.abs(t.pan)*Math.PI/2))
}
const mixCeiling=.8 // Same sample-peak headroom as stretch.headroom for mixes and stems.
// Fader moves change only the multiplier. Avoid replaying the event grid
// for every pointer event, but recheck timing, pan and rendered audio.
const levelBounds=new WeakMap()
function coarsePeak(t){
 const b=monitorBuffer(t),key=JSON.stringify([mix.tempo,mix.bars,t.offset,interval(t),t.steps,t.copies,t.pan,t.render.peak,b?.length])
 let saved=levelBounds.get(t.render)
 if(saved?.key!==key){saved={key,peak:peakBound(t,1,b)};levelBounds.set(t.render,saved)}
 return gainOf(t)*saved.peak
}
let levelKey='',levelTimer,levelActive='',levelNext=null,dryGain=1,dryPeak=0
function setMonitorGain(g,value,fresh=false,joinAt=0){
 const now=context.currentTime
 let release=now
 if(playing&&!fresh)for(const f of faders.values())if(f.fadeEnd>release)release=f.fadeEnd
 const prior=g.value
 g.cancelScheduledValues(now)
 // Reach the conservative bound before the earliest new voice. A longer
 // release curve could overload this bus when many hot layers arrive.
 if(joinAt>now&&value<prior&&typeof g.linearRampToValueAtTime==='function'){
  g.setValueAtTime(prior,now);g.linearRampToValueAtTime(value,joinAt);return
 }
 // Lower both buses within the 6 ms FX lead. Raise them only after
 // all outgoing voices have finished, even when edits overlap.
 if(release>now&&value<prior)g.setTargetAtTime(value,now,.001)
 else if(playing&&!fresh&&value>prior){
  // Hold until the old faders' exponential tail falls below prior/value.
  // The slower bus recovery can then follow even a large group mute.
  if(prior>0)release=Math.max(release,dragLevelAt+faderTime*Math.log(value/prior))
  if(release>now)g.setValueAtTime(prior,now)
  g.setTargetAtTime(value,release,.018)
 }else g.setValueAtTime(value,now)
}
function applyMonitorLevel(joinAt=0){
 if(!master)return
 const scale=mixAudition?.balance(dryPeak)??1
 setMonitorGain(output.gain,dryGain*scale,false,joinAt)
}
function resetLevel(){
 clearTimeout(levelTimer);levelTimer=0;levelNext=null;levelKey=''
}
// One server measurement at a time. Keep only the current mix, including
// its latest join deadline if the same request becomes relevant again.
async function measureLevel(){
 if(levelActive||levelTimer||!levelNext)return
 const {key,request}=levelNext
 levelActive=key
 try{
  const {output_gain:value,peak}=await rpc('headroom',request)
  if(levelNext?.key!==key)return
  if(!Number.isFinite(value)||value<=0||value>1||!Number.isFinite(peak)||peak<0||value*peak>mixCeiling+1e-6)levelKey=''
  else levelNext.setGain(value,peak)
 }catch{if(levelKey===key)levelKey=''}
 finally{
  if(levelNext?.key===key)levelNext=null
  levelActive='';measureLevel()
 }
}
function refreshLevel(drag=false,joinAt=0){
 if(mini||!master)return
 const tracks=mix.list.map(monitorTrack).filter(readyVoice)
 const request={tracks:scopeFor(tracks),bpm:mix.tempo,bars:mix.bars},key=JSON.stringify(request)
 // A committed fader move must run any deferred measurement for this key.
 if(key===levelKey&&(drag||!levelTimer))return
 resetLevel();levelKey=key
 const setGain=(value,peak)=>{
  dryGain=value;dryPeak=Math.min(mixCeiling,value*peak);applyMonitorLevel(joinAt)
 }
 const coarse=tracks.reduce((sum,t)=>sum+coarsePeak(t),0)
 const bound=!drag&&coarse>mixCeiling?tracks.reduce((sum,t)=>sum+peakBound(t,gainOf(t),monitorBuffer(t),true),0):coarse
 setGain(bound > mixCeiling ? mixCeiling / bound : 1,bound)
 if(coarse<=mixCeiling)return
 levelNext={key,request,setGain}
 if(key===levelActive)return
 if(drag)levelTimer=setTimeout(()=>{levelTimer=0;measureLevel()},260);else measureLevel()
}
function startVoice(data,pan,velocity,frame,offset,length,bank=nodes,fadeTail=false){
 const fade=fadeTail&&offset>0
 const source=context.createBufferSource(),level=velocity===1&&!fade?null:context.createGain()
 const rate=context.sampleRate
 source.buffer=data;source.mixInput=pan;source.mixEnd=(frame+length)/rate
 if(level){
  // A newly attached tail can start at any phase. Ramp this voice only,
  // leaving natural attacks and other voices on the same track untouched.
  if(fade&&typeof level.gain.linearRampToValueAtTime==='function'){
   level.gain.setValueAtTime(0,frame/rate);level.gain.linearRampToValueAtTime(velocity,frame/rate+.006)
  }else level.gain.value=velocity
  source.connect(level).connect(pan)
 }else source.connect(pan)
 bank.add(source)
 source.onended=()=>{bank.delete(source);source.disconnect();level?.disconnect();source.onended=null}
 try{source.start(frame/rate,offset/rate,length/rate);source.stop((frame+length)/rate)}catch(e){source.onended();throw e}
}
function scheduleTrack(t,data,pan,from,until,actual,resume,bank=nodes,fadeTail=false,lead=.002){
 const stop=mixLen()
 if(!data||!pan||t.offset>=stop&&!t.copies?.length)return
 const rate=context.sampleRate,fpb=rate*60/mix.tempo,origin=sampleFrame(beginTime*rate),period=sampleFrame(stop*fpb)
 const earliest=Math.max(actual+lead,from),cutoff=Math.floor(earliest/stop)*period+sampleFrame((earliest%stop)*fpb)
 const frames=data.length||sampleFrame(data.duration*rate)
 let first
 for(let cycle=Math.floor(from/stop)*stop;cycle<until;cycle+=stop){
  for(const [local,velocity] of trackEvents(t,stop)){
   const at=cycle+local
   if(at>=until)break
   if(at<from&&!resume)continue
   const base=cycle/stop*period,hit=base+sampleFrame(local*fpb),start=Math.max(hit,cutoff)
   const end=Math.min(hit+frames,base+period)
   if(end<=start)continue
   startVoice(data,pan,velocity,origin+start,start-hit,end-start,bank,fadeTail)
   first??=(origin+start)/rate
  }
 }
 return first
}
function scheduleBeats(beat){
 // Five seconds on 32 tracks of sixteenths at 400 BPM creates over 4200
 // sources in one turn. Bound dense batches while keeping at least two
 // seconds of audio queued. Background timers need the full lookahead.
 const normal=Math.max(4,5/beat)
 if(mix.list.length<4||typeof document!=='undefined'&&document.hidden)return normal
 let hits=0
 for(const t of mix.list){
  if(!t.render||t.pending)continue
  hits+=t.steps?t.steps.filter(Boolean).length/4:1/(interval(t)||mixLen())+(t.copies?.length||0)/mixLen()
 }
 return hits?Math.min(normal,Math.max(4,2/beat,512/hits)):normal
}
function schedule(fadeTails=false){
 if(!playing)return
 const beat=beatSecs(),actual=mixPosition(),until=Math.max(0,actual)+scheduleBeats(beat)
 if(plannedTo<until-1){
  const from=Math.max(0,plannedTo)
  for(const t of mix.list.map(monitorTrack))scheduleTrack(t,monitorBuffer(t),faders.get(t.uid)?.input,from,until,actual,from===pausedBeat,nodes,fadeTails)
  plannedTo=until
 }
 mixAudition?.schedule(actual,until)
}
function stopVoices(bank){
 for(const n of bank){try{n.stop()}catch{}n.onended?.()}bank.clear()
}
// Audition the rendered sound once, independently of mute, steps and the playhead.
let previewUid='',trackPreview=null
function previewButtons(){
 if(typeof document!=='undefined')for(const button of $$('#rack [data-a="m.preview"]')){
  const row=button.closest('[data-uid]'),active=row.dataset.uid===previewUid
  if(button.getAttribute('aria-pressed')===String(active)&&row.classList.contains('previewing')===active)continue
  row.classList.toggle('previewing',active)
  button.innerHTML=ic(active?'square':'play',11,true)
  button.title=active?'停止单轨试听':'单轨试听 · 对速、变调和效果已应用'
  button.setAttribute('aria-label',button.title);button.setAttribute('aria-pressed',active)
 }
 if(!mini&&miniOpen)broadcastMix()
}
function stopTrackPreview(){
 const old=trackPreview;if(!old)return
 trackPreview=null;previewUid=''
 if(old.source){old.source.onended=null;try{old.source.stop()}catch{}old.source.disconnect()}
 old.gain?.disconnect()
 previewButtons()
}
async function previewTrack(t,p){
 if(!t)return
 const toggle=previewUid===t.uid&&p==null
 stopTrackPreview();if(toggle)return
 const data=monitorBuffer(monitorTrack(t))
 if(t.pending||!data)throw Error(t.error||'轨道尚未就绪，请稍后再试')
 mixAudition?.stop()
 if(typeof loadingAudio!=='undefined'&&loadingAudio)stopPlayer();else if(player&&!player.paused)player.pause()
 if(playing)stopMix();else transportVersion++
 const ctx=music(),request=trackPreview={uid:t.uid}
 previewUid=t.uid;previewButtons()
 try{
  await ctx.resume()
  if(request!==trackPreview)return
  if(!mix.list.includes(t)||data!==monitorBuffer(monitorTrack(t))){stopTrackPreview();return}
  const source=request.source=ctx.createBufferSource(),gain=request.gain=ctx.createGain()
  const duration=data.duration||data.length/ctx.sampleRate
  const ratio=t.kind==='shot'&&duration<=1?0:clamp(p||0)
  const start=Math.min(ratio*duration,Math.max(0,duration-.02))
  source.buffer=data;gain.gain.value=typeof prefs==='undefined' ? .72 : (prefs.vol??.72)
  source.connect(gain).connect(master)
  source.onended=()=>{if(request===trackPreview)stopTrackPreview()}
  source.start(0,start)
  if(!gain.gain.value)report('试听已静音，请点击主窗口底部扬声器或调高音量')
 }catch(e){if(request===trackPreview){stopTrackPreview();throw e}}
}
function stopMix(reset=false,notify=true){
 resumeAfterRender=null;startingMix=null
 stopTrackPreview()
 pausedBeat=reset?0:playhead();playing=false;transportVersion++;clearInterval(clockId)
 mixAudition?.pause(reset);if(reset)mixFX?.clearPreviews();stopVoices(nodes);for(let f of faders.values()){f.input.disconnect();f.pan.disconnect();f.gain.disconnect()}faders.clear()
 applyMonitorLevel();if(notify)updateTransportUI()
}
function connectTrack(t){
 const gain=context.createGain(),pan=context.createStereoPanner(),input=context.createGain()
 input.connect(pan).connect(gain).connect(output);gain.gain.value=active(t)?gainOf(t):0;pan.pan.value=t.pan
 faders.set(t.uid,{pan,gain,input});return input
}
function disconnectTrack(t){
 const f=faders.get(t.uid);if(!f)return
 stopVoices(new Set([...nodes].filter(n=>n.mixInput===f.input)))
 f.input.disconnect();f.pan.disconnect();f.gain.disconnect();faders.delete(t.uid)
}
function joinTracks(list,transfers){
 // Existing faders and the audio clock stay live while the new layer loads.
 const actual=mixPosition(),from=Math.max(pausedBeat,actual)
 for(const t of list){
  if(!mix.list.includes(t)||!t.render||t.pending||faders.has(t.uid))continue
  const tr=monitorTrack(t),input=connectTrack(t)
  const h=transfers?.get(t),cue=h?.cue(),start=Math.max(from,cue?.from??from)
  // Preserve the attack and hand the old loop the exact scheduled cutoff.
  const first=start<plannedTo?scheduleTrack(tr,monitorBuffer(tr),input,start,plannedTo,actual,cue?.resume??true,nodes,!h,h?0:undefined):null
  if(h)mixAudition.finish(h,audible(t)?first:null)
 }
 schedule()
}
async function playMix(at=pausedBeat,guard=null){
 const overlay=mixAudition?.ready()
 if(!mix.list.length&&!overlay)throw Error('拖入采样或从右侧推荐添加声音')
 if(mustWait())throw Error('正在对齐采样，稍后即可播放')
 if(!overlay&&!mix.list.some(playable))throw Error('没有可播放的轨道，请检查静音、步进、偏移和同步状态')
 if(typeof loadingAudio!=='undefined'&&loadingAudio)stopPlayer();else if(player&&!player.paused)player.pause()
 stopMix(false,false);const ctx=music(),valid=playbackGuard()
 // Allow a second play press or a seek to supersede a suspended audio start.
 const start=startingMix={at,valid:()=>valid()&&(!guard||guard())}
 try{await ctx.resume()}
 catch(e){if(start.valid())throw e;return}
 finally{if(startingMix===start)startingMix=null}
 if(!start.valid()||(!mix.list.some(playable)&&!mixAudition?.ready()))return
 // A completed render may have arrived during AudioContext.resume(). Only
 // attach finished layers. joinTracks will fill the others on this clock.
 const broken=mix.list.filter(t=>t.error&&audible(t)).length
 if(broken)report(broken+' 轨同步失败，已跳过 · 打开轨道设置重试',true)
 refreshLevel()
 for(const t of mix.list)if(!t.pending&&t.render&&buffers.has(t.render.path))connectTrack(t)
 beginPass(start.at)
 clockId=setInterval(()=>{try{schedule()}catch(e){stopMix();fail(e)}},300);updateTransportUI();if(typeof ensureAnimLoop==='function')ensureAnimLoop()
}
function beginPass(at,cutFrame=null){
 pausedBeat=at%mixLen();plannedTo=pausedBeat
 const rate=context.sampleRate
 beginTime=((cutFrame??sampleFrame((context.currentTime+.06)*rate))-sampleFrame(pausedBeat*(rate*60/mix.tempo)))/rate;playing=true
 try{mixAudition?.resume();schedule(cutFrame!=null)}catch(e){stopMix();throw e}
}
function seekRack(at){
 // Switch both slices on one audio frame. Keep the queued sound and faders
 // live until the new slice starts. Fade tails without trimming attacks.
 const rate=context.sampleRate,frame=sampleFrame((context.currentTime+.035)*rate),cut=frame/rate
 const inputs=new Set()
 for(const f of faders.values()){
  inputs.add(f.input)
  const gain=f.input.gain
  if(!gain?.linearRampToValueAtTime||f.fadeEnd>cut-.004)continue
  gain.setValueAtTime(1,cut-.003)
  gain.linearRampToValueAtTime(0,(frame-1)/rate)
  gain.setValueAtTime(1,cut)
 }
 for(const voice of nodes)if(inputs.has(voice.mixInput)&&voice.mixEnd>cut){
  voice.stop(cut);voice.mixEnd=cut
 }
 transportVersion++
 beginPass(at,frame);mixTick();broadcastMix()
}
async function buildTrack(t,transfer,interactive=false){
 if(previewUid===t.uid)stopTrackPreview()
 mixFX?.discard(t)
 trackReads.get(t)?.abort();trackReads.delete(t)
 const id=crypto.randomUUID();t.token=id;t.pending=true;t.error='';t.render=null
 try{
  const reuse=transfer&&!t.trim&&!t.stretchBeats&&transfer.tempo===mix.tempo&&sameTune(transfer.clip,t)&&transfer.clip.kind===t.kind&&(transfer.clip.effectiveBpm??transfer.clip.bpm)===t.source
  const audio=reuse?await transfer.ready:null
  if(!mix.list.includes(t)||t.token!==id)return
  const gen=mixAudioGen
  const f=audio?.render||await rpc('audio',{path:t.path,bpm:mix.tempo,source:t.source,pitch:t.pitch||0,kind:t.kind,...clipAudioOpts(t),...mixFX?.params(t),...(gen?{mixGen:gen}:{}),...(interactive?{interactive:true}:{})})
  if(f?.cancelled||!mix.list.includes(t)||t.token!==id)return
  if(audio)buffers.set(f.path,audio.data)
  if(!buffers.has(f.path)){
   const read=new AbortController();trackReads.set(t,read)
   try{
    const b=await readRender(f.path,read.signal)
    if(!b||!mix.list.includes(t)||t.token!==id)return
    buffers.set(f.path,b)
   }finally{if(trackReads.get(t)===read)trackReads.delete(t)}
  }
  t.render=f
  if(t.followShot&&mixAudition){
   resolveShotTiming(t,mixAudition.shotPattern(t,buffers.get(f.path)));save('mix',snapshot())
  }
 }catch(e){if(t.token===id)t.error=e.message||'无法读取音频'}finally{if(t.token===id&&mix.list.includes(t)){t.pending=false;updateTrackRow(t)}}
}
async function prepare(list,resume=false,transfers=null,{skipDraw=false}={}){
 // A second tempo change inherits the original play intent. A transport
 // command or an independent preview invalidates it, a fader move does not.
 const ticket=resume?(resumeAfterRender=playbackGuard()):null
 const active=()=>ticket&&ticket===resumeAfterRender&&ticket()&&!playing
 // Render independently but combine completions close together, so a large
 // drop neither waits on its slowest file nor measures the whole mix per file.
 let timer=0
 const arrived=[]
 const flush=()=>{
  clearTimeout(timer);timer=0
  const ready=arrived.splice(0)
  if(playing&&ready.length){
   // Take over a monitor immediately. For regular joins, leave two frames
   // for rounding at a pass boundary within the scheduler's .002 beat lead.
   const immediate=ready.some(t=>transfers?.has(t))
   refreshLevel(false,immediate?0:context.currentTime+Math.min(.003,.002*beatSecs()-2/context.sampleRate))
   joinTracks(ready,transfers)
  }
 }
 const jobs=list.map(t=>{
  let release
  const removed=new Promise(resolve=>release=resolve)
  renderWaits.set(release,t)
  const job=Promise.race([buildTrack(t,transfers?.get(t),list.length===1),removed]).finally(()=>renderWaits.delete(release)).then(()=>{
   if(playing&&!t.pending&&t.render&&mix.list.includes(t)&&!faders.has(t.uid)){
    arrived.push(t)
    if(transfers?.has(t))flush()
    else if(!timer)timer=setTimeout(flush,12)
   }
  })
  preparing.set(t,job);return job
 })
 if(!skipDraw)syncMix()
 await Promise.all(jobs);flush();prune();refreshLevel()
 if(ticket){
  try{
   if(active()&&mix.list.some(t=>t.pending))await tracksReady()
   if(active()&&!mix.list.some(t=>t.pending)&&mix.list.some(playable))await playMix()
  }finally{if(resumeAfterRender===ticket)resumeAfterRender=null}
 }
}
const sameTiming=(a,b)=>a.offset===b.offset&&a.repeat===b.repeat&&sameParam(a.steps??null,b.steps??null)&&sameParam(a.copies??null,b.copies??null)
function sameAudio(a,b){
 return a.path===b.path&&(a.stretchBeats??null)===(b.stretchBeats??null)&&sameParam(a.trim??null,b.trim??null)&&a.kind===b.kind&&a.source===b.source&&(a.pitch||0)===(b.pitch||0)&&
  JSON.stringify(mixFX?.params(a))===JSON.stringify(mixFX?.params(b))
}
function reschedule(t){
 if(!playing||!t.render||t.pending)return
 if(mixFX?.reschedule)mixFX.reschedule(t)
 else {disconnectTrack(t);joinTracks([t])}
}
async function restoreMix(snapshot){
 cancelAdditions()
 snapshot??=defaultMix();snapshot.faders??={}
 const run=playing||!!resumeAfterRender?.(),retime=snapshot.tempo!==mix.tempo,resize=snapshot.bars!==mix.bars
 if(retime||resize||!snapshot.list.length){
  mixAudition?.stop();stopMix(!snapshot.list.length,false)
  if(retime||!snapshot.list.length)mixAudioGen++
 }
 // History stores project values, never audio handles. Keep a live track
 // only if the source and render settings still match that exact UID.
 const old=new Map(mix.list.map(t=>[t.uid,t])),dirty=[],rebuild=[],retimeRows=[]
 for(let i=0;i<snapshot.list.length;i++){
  const next=snapshot.list[i],t=old.get(next.uid)
  if(retime||!t||!sameAudio(t,next)||!t.pending&&(next.followShot||!t.render||!buffers.has(t.render.path))){
   next.pending=true;dirty.push(next);rebuild.push(next);continue
  }
  old.delete(t.uid)
  const timing=!sameTiming(t,next)
  if(timing)retimeRows.push(t)
  if(timing||t.group!==next.group||JSON.stringify(t.fx)!==JSON.stringify(next.fx))dirty.push(t)
  delete t.followShot;delete t.fx;delete t.copies
  Object.assign(t,next);snapshot.list[i]=t
 }
 for(const t of old.values())disconnectTrack(t)
 mix=snapshot;pausedBeat%=mixLen()
 updateNodes();for(const t of retimeRows)reschedule(t)
 markChanged(retime||resize?'full':'rows',dirty)
 if(typeof document!=='undefined')studioOptions()
 if(rebuild.length||run&&!playing&&mix.list.length)await prepare(rebuild,run&&!playing,null,{skipDraw:true})
}
function newTrack(c,g){return {uid:crypto.randomUUID(),id:c.id,name:c.name,path:c.path,group:g||groupOf(c.category),pack:c.pack,styles:Array.isArray(c.styles)?c.styles.filter(s=>typeof s==='string'&&s.trim()):[],wave:c.wave,duration:c.duration,source:c.effectiveBpm??c.bpm,kind:c.kind,pitch:c.pitch||0,key:c.key,key_mode:c.key_mode,key_source:c.key_source,role:c.role,category:c.category,gain:.75,pan:0,offset:0,repeat:null,steps:null,mute:false,solo:false}}
const importReads=new Set()
let insertionTail=Promise.resolve(),enqueue=insertionTail,cancelChecks
function cancelAdditions(){
 additionVersion++;cancelChecks?.();cancelChecks=null
 // Native file checks and pickers may finish in either window after an undo.
 if(typeof performance!=='undefined'&&Number.isFinite(performance.timeOrigin))importCancelledAt=performance.timeOrigin+performance.now()
 else importCancelledAt=Date.now()
 enqueue=insertionTail=Promise.resolve()
}
function addClips(clips,g,open=false,{picked=false,followAdd=false,place=null}={}){
 if(mini)return sendPeer({op:'add',clips,g,place})
 if(openingMix)return projectReady().then(()=>addClips(clips,g,open,{picked,followAdd,place}))
 stopTrackPreview()
 const handoffs=clips.map(c=>typeof c==='object'?mixAudition?.take?.(c):null)
 // A path string inherits String.prototype.match; only cards carry match metadata.
 const fromRec=handoffs.some(Boolean)||clips.some(c=>typeof c==='object'&&c?.match)
 const soloMonitor=mixAudition?.state()?.playing&&!mix.list.some(audible)
 const autoplay=handoffs.some(h=>h?.autoplay)||fromRec&&soloMonitor
 // Keep a live monitor's clock through the handoff, even on an empty rack.
 // Reset it if insertion fails or the new track cannot be heard.
 const keepClock=soloMonitor&&handoffs.some(Boolean)
 // Only a matching single-card add can carry a sounding loop to its cue.
 const h=playing&&!place&&followAdd&&clips.length===1?handoffs[0]:null
 const target=h?.clip.kind==='loop'?{group:g||groupOf(h.clip.category),gain:.75,offset:0}:null
 const bridge=target&&active(target)&&gainOf(target)>0?h:null
 if(bridge)bridge.target=target
 mixAudition?.stop(keepClock,bridge)
 if(typeof loadingAudio!=='undefined'&&loadingAudio)stopPlayer();else if(player&&!player.paused)player.pause()
 const valid=playbackGuard(),revision=additionVersion
 // Reserve slots, history and tempo in click order. Once those are committed
 // independent renders need not hold up a later addition. A picked batch may
 // still roll back failed slots and tempo, so it retains the reservation.
 const previous=insertionTail
 let release
 insertionTail=new Promise(resolve=>release=resolve)
 enqueue=previous.then(async()=>{
  if(revision!==additionVersion)return
  const max=MAX_TRACKS-mix.list.length;if(max<=0)throw Error('工作台最多同时使用 '+MAX_TRACKS+' 条轨道')
  if(open)await showMini()
  if(revision!==additionVersion)return []
  // Reserve a slot before each read. Failed reads return it, so no work is
  // started for the tail beyond capacity. Keep commit and errors in input order.
  const selected=[],taken=[],errors=[],checks=[]
  let examined=0,free=max
  const cancelled=new Promise(resolve=>cancelChecks=resolve)
  async function readNext(){
   while(revision===additionVersion&&free&&examined<clips.length){
    const i=examined++;free--
    let c=handoffs[i]?.input??clips[i]
    try{
     const file=typeof c==='string'
     if(file||c?.state!==1&&c?.id){
      // Cancelled batches can still have native reads in flight. Leave a
      // fourth slot for a fresh batch and the fifth for other library work.
      while(importReads.size>=4){
       await Promise.race([cancelled,...importReads])
       if(revision!==additionVersion)return
      }
      const request=file?rpc('file',{path:c}):rpc('inspect',{clip:c.id})
      const slot=request.catch(()=>{});importReads.add(slot)
      try{c=file?await request:{...c,...await request}}
      finally{importReads.delete(slot)}
     }
     if(!c?.path||c.state===-1)throw Error(c?.error||'文件不可用')
     checks[i]={c}
    }catch(e){free++;checks[i]={error:e.message||'无法读取采样'}}
   }
  }
  const readers=Array.from({length:Math.min(3,max,clips.length)},readNext)
  await Promise.race([Promise.all(readers),cancelled])
  if(revision!==additionVersion)return []
  cancelChecks=null
  for(const [i,{c,error}] of checks.entries()){
   if(error)errors.push(error)
   else {selected.push(c);taken.push(handoffs[i])}
  }
  if(!selected.length){if(errors.length)report(errors.length+' 条读取失败 · '+errors[0],true);return []}
  if(place&&(clips.length!==1||place.bars!==mix.bars||!Number.isFinite(place.offset)||place.offset<0||place.offset>=mixLen())){
   report('落点已失效，请在当前小节范围内重新拖放',true);return []
  }
  const resume=playing||(autoplay&&valid())
  const oldTempo=mix.tempo,canUndo=historyStack.slice(),canRedo=future
  const autoTempo=!fromRec&&!mix.locked&&!mix.list.some(t=>t.kind==='loop'&&t.source>=20&&t.source<=400&&!t.error)
  const first=selected.find(c=>c.kind==='loop'&&c.bpm>=20&&c.bpm<=400),change=autoTempo&&first&&mix.tempo!==first.bpm
  remember();if(change)stopMix(false,false)
  if(change)mix.tempo=first.bpm
  const transfers=new Map(),tracks=selected.map((c,i)=>{
   const t=newTrack(c,g),h=taken[i]
   if(bridge)bridge.target=t
   // A deliberate drop can reuse the monitor's sound, never its rhythm or cue.
   if(place){
    t.offset=place.offset;t.repeat=0
    if(h?.matches(c))transfers.set(t,{...h,cue:()=>({resume:false})})
   }else if(h?.matches(c)){transfers.set(t,h);if(h.pattern)Object.assign(t,h.pattern);else if(t.kind==='shot')t.followShot=true}
   return t
  })
  if(bridge&&(!transfers.size||!audible(bridge.target)))mixAudition.finish(bridge)
  const wasEmpty=!mix.list.length
  mix.list.push(...tracks);for(let t of tracks)collapsed[t.group]=false
  const toPrepare=change?mix.list:tracks
  for(const t of toPrepare)t.pending=true
  const canAppend=!change&&!wasEmpty&&typeof document!=='undefined'&&typeof document.createElement==='function'&&mixerVisible()&&!!$('#rack')
  markChanged(canAppend?'rows':'full',tracks);let insertion=stamp,canResume=playbackGuard()
  if(typeof document!=='undefined'&&mixerVisible())$('#rack [data-uid="'+tracks.at(-1).uid+'"]')?.scrollIntoView({block:'nearest'})
  const rendering=prepare(toPrepare,false,transfers,{skipDraw:true})
  if(!picked&&!change)release()
  await rendering
  if(revision!==additionVersion)return []
  const live=tracks.filter(t=>mix.list.includes(t)),failed=live.filter(t=>t.error)
  if(!live.length)return []
  // A failed batch item stays checked for retry. Do not leave a second,
  // unplayable copy on the rack or undo unrelated edits made while loading.
  while(picked&&failed.some(t=>mix.list.includes(t))&&stamp===insertion){
   mix.list=mix.list.filter(t=>!failed.includes(t));removeFaders()
   if(failed.length===live.length){historyStack=canUndo;future=canRedo}
   // If the first loop failed, only a surviving loop may set the tempo.
   const next=autoTempo?mix.list.find(t=>!t.error&&t.kind==='loop'&&t.source>=20&&t.source<=400)?.source??oldTempo:oldTempo
   const retime=next!==mix.tempo
   if(retime&&playing){const resumeAllowed=canResume();stopMix(false,false);if(resumeAllowed)canResume=playbackGuard()}
   mix.tempo=next;markChanged();insertion=stamp
   if(!retime)break
   await prepare(mix.list)
   if(revision!==additionVersion)return []
   failed.push(...live.filter(t=>mix.list.includes(t)&&t.error))
  }
  if(revision!==additionVersion)return []
  const added=live.filter(t=>mix.list.includes(t)&&!t.error)
  const notes=[]
  if(place&&added.length)notes.push('已放置 · '+beatLabel(added[0].offset))
  if(added.length&&(picked||clips.length>1)){
   const counts={}
   for(const t of added)counts[t.group]=(counts[t.group]||0)+1
   notes.push('已加入工作台 '+added.length+' 条',...Object.entries(counts).map(([k,n])=>groups[k][0]+' '+n))
  }
  const omitted=clips.length-examined
  if(errors.length)notes.push(errors.length+' 条读取失败 · '+errors[0])
  if(failed.length)notes.push(failed.length+' 轨同步失败 · '+(mix.list.includes(failed[0])?'打开轨道设置重试':failed[0].error))
  if(omitted)notes.push('已达 '+MAX_TRACKS+' 轨上限，'+omitted+' 条未加入')
  if(notes.length)report(notes.join(' · '),!!(errors.length||failed.length||omitted))
  if(resume&&canResume()&&!playing&&mix.list.some(playable)){
   try{await playMix()}catch(e){report('已添加，恢复播放失败 · '+e.message,true)}
  }
  return added
 }).finally(()=>{
  release()
  if(bridge)mixAudition.finish(bridge)
  if(keepClock&&valid()&&playing&&!mixAudition?.state()&&!mix.list.some(playable))stopMix(true)
 });return enqueue
}
async function showMini(){miniOpen=true;let ready=await win('mini');if(ready)syncMix(false)}
function report(s,err=false){toast(s,err);if(!mini&&miniOpen)sendPeer({op:'toast',s,err})}
function gState(g){return mix.faders[g]??={mute:false,solo:false,gain:1}}
function removeFaders(){for(let g in mix.faders)if(!mix.list.some(t=>t.group===g))delete mix.faders[g]}
function argsFor(t){return {...manualPositions(t),path:t.render.path,gain:gainOf(t),pan:t.pan,offset:t.offset,repeat:t.steps?0:interval(t),steps:t.steps??null}}
// File drops always include every track, independent of the audition mix.
function sourcePaths(tracks=mix.list){return [...new Map(tracks.map(t=>[indexedPath(t.path),t.path])).values()]}
async function prepareClips(){
 if(busyExport||!mix.list.length)return
 const state=stamp,bpm=mix.tempo,tracks=mix.list.map(t=>({path:t.path,name:t.name,source:t.source||null,kind:t.kind,pitch:t.pitch||0,...clipAudioOpts(t)}))
 busyExport=true;updateTransportUI()
 try{
  const {paths}=await rpc('clips',{bpm,tracks})
  if(state!==stamp)return report('工作台已改变，请按当前轨道重新准备',true)
  if(paths?.length!==tracks.length||new Set(paths).size!==tracks.length)throw Error('独立文件不齐，请重新准备')
  rendered=paths;exportKey='clips|'+stamp;lastLabel=paths.length+' 份独立 WAV'
  report('已准备 '+paths.length+' 份独立采样，拖动「对速版」到 FL 播放列表')
 }finally{busyExport=false;updateTransportUI()}
}
function dropTools(wait){
 const count=mix.list.length,originals=sourcePaths().length,duplicates=count!==originals,shifted=mix.list.filter(t=>t.pitch).length
 const off=busyExport||!count?'disabled':'',clips=lastLabel.endsWith('份独立 WAV'),arranged=lastLabel.endsWith('轨编排版')
 const rawHint='一次拖动全部原始音频文件，保持原速原调，不包含步进、偏移、重复、音量、声像或 FX。想让拖入 FL 的效果与工作台完全一致，请点右侧「准备编排逐轨」或「导出分组」。'
 const arrangedHint='按当前工作台小节数导出每条可听轨道的独立 WAV，完整保留步进节奏、起始偏移、重复、对速、变调、音量、声像与 FX；全部拖到 FL 第 1 小节并对齐工作台 BPM，听感与工作台完全一致。'
 const processed='每轨一份完整干声 WAV，仅按工作台 BPM 对齐已知速度的循环并应用变调，保留原长度与尾音，不写入步进、偏移、音量或 FX。'
 const raw=`<button class="dragResult rawDrop" data-drag="sources" data-a="rawHelp" title="${rawHint}" ${count?'':'disabled'}>${ic('grip-vertical',18)}<span>${count?'拖入 FL · '+originals+' 个原件':'拖入 FL Studio'}<small>${!count?'先添加采样':'仅原始素材<span class="dropDetail"> · 不含节奏偏移与效果</span>'}</small></span></button>`
 const ready=!busyExport&&rendered.length?`<div class="dragResult processedDrop" data-a="grip" data-drag="output" title="${E((arranged?arrangedHint:clips?processed:lastLabel)+'\n'+rendered.join('\n'))}">${ic('grip-vertical',17)}<div>${E(arranged?'拖入 FL · '+lastLabel:clips?'拖入 FL · 对速版':lastLabel)}<small>${arranged?'拖到第 1 小节 · 与工作台一致（'+fmt(mix.tempo)+' BPM）':clips?count+' 份 WAV · '+shifted+' 轨变调':'拖入宿主工程'}</small></div>${btn('showOutput','folder-open','定位 WAV','',17)}</div>`:''
 const arrangedBtn=`<button data-a="m.tracks" class="prepareDrop arrangedDrop" title="${arrangedHint}" ${off||wait?'disabled':''}>${ic('layers',17)}<span>${busyExport?'正在准备…':'准备编排逐轨'}<small><span class="dropDetail">与工作台一致 · </span>拖至第 1 小节</small></span></button>`
 const make=`<button data-a="m.clips" class="prepareDrop" title="${processed}" ${off}>${ic('audio-lines',17)}<span>${busyExport?'正在准备…':'准备对速版'}<small><span class="dropDetail">${shifted?shifted+' 轨变调 · ':''}</span>干声独立 WAV</small></span></button>`
 return raw+`<div class="spacer"></div>`+(ready||(arrangedBtn+make))+btn('exportMenu','ellipsis','更多导出选项','',19,false,off)
}
function exportMenu(el){
 const disable=mix.list.some(t=>t.pending)?'disabled':''
 pop(el,`<h3>导出到 FL Studio</h3><button class="item" data-a="m.tracks" ${disable}>导出编排逐轨（同工作台）<small>每轨独立 · 含节奏偏移效果</small></button><button class="item" data-a="m.clips">准备对速与变调版<small>每轨干声</small></button><button class="item" data-a="m.stems" ${disable}>导出分组<small>每组一份</small></button><button class="item" data-a="m.export" ${disable}>导出混音<small>合并 WAV</small></button>`,286)
}
async function exportMix(label='mix',one=null){
 mixAudition?.stop()
 if(busyExport)return
 if(mixFX){mixFX.clearPreviews();if(mixFX.pending())await mixFX.flush();if(busyExport)return}
 const live=mix.list.filter(audible)
 const use=one?mix.list.filter(t=>t.uid===one&&gainOf(t)>0&&(!t.steps&&!t.copies?.length||hasEvents(t))):live.filter(t=>label==='mix'||label==='stems'||label==='tracks'||t.group===label)
 if(!use.length)throw Error('当前没有可导出的声音，请检查步进、偏移、音量和独奏状态')
 if((one?use:live).some(t=>!t.render))throw Error('轨道还没有就绪，请检查同步状态或移除有问题的轨道')
 let key=[stamp,label,one].join('|');if(key===exportKey&&rendered.length){report('音频已准备好，直接拖动导出条即可');return}
 busyExport=true;updateTransportUI();let files=[],state=stamp,bpm=mix.tempo,bars=mix.bars
 try{
  const single=!!one&&!use[0].steps&&!use[0].copies?.length,args={bpm,bars,key:mix.key||'',label:label==='stems'||label==='tracks'?'mix':label,single,tracks:use.map(argsFor)}
  if(single)args.processClip=true
  if(!one)args.scope=scopeFor(live)
  if(label==='stems')args.stems=true
  if(label==='tracks')args.tracksMode=true
  const file=await rpc('export',args);files=file.paths||[file.path]
  if(state===stamp){rendered=files;exportKey=key;lastLabel=one?(use[0].steps?'步进单轨':single?'同步单轨':'编排单轨'):label==='tracks'?files.length+' 轨编排版':label==='stems'?files.length+' 个分组':label==='mix'?'成品 WAV':groups[label][0]+' 合并 WAV'}
  else {lastExport=files[0];report('已导出修改前的版本，当前组合已变化，请重新导出',true);return}
  report(label==='tracks'?'已导出 '+files.length+' 轨独立编排 WAV，拖到 FL 第 1 小节即可与工作台完全一致':'已导出 '+files.length+' 个 WAV，可直接拖入宿主')
 }finally{busyExport=false;updateTransportUI()}
}
function updateArrangement(){if(typeof browsing==='undefined'||!browsing)recommendations()}
// A settings dialog may outlive several broadcasts from the other window.
// Keep the values seen on open and send only the fields the user touched.
function trackParams(t){
 return {kind:t.kind,stretchBeats:t.stretchBeats??null,trim:t.trim?[...t.trim]:null,source:t.source??null,pitch:t.pitch||0,group:t.group,offset:t.offset??0,repeat:t.repeat??null,pan:t.pan??0,steps:t.steps?[...t.steps]:null}
}
const sameParam=(a,b)=>a===b||(Array.isArray(a)&&Array.isArray(b)&&a.length===b.length&&a.every((v,i)=>v===b[i]))
// Each native range input owns its preview until a new gesture takes over.
// Retire the old thumb without sending a second cancel or changing the audio.
function interruptGain(origin,value){
 if(!origin.gesture)return
 if(origin.remote){if(miniOpen)sendPeer({op:'gainInterrupted',gesture:origin.gesture,value}).catch(fail)}
 else interruptGainPress(origin.gesture,value)
}
function cancelGainPreviews(remoteOnly=false,refresh=true){
 let changed=false
 for(const a of [...mix.list,...Object.values(mix.faders)]){
  const origin=gainOrigins.get(a)
  if(!origin||remoteOnly&&!origin.remote)continue
  interruptGain(origin,origin.gain)
  a.gain=origin.gain;gainOrigins.delete(a);changed=true
 }
 if(changed&&refresh){updateNodes();updateMixStateUI()}
}
function checkTrackParams(t,v){
 if(!t)return {error:'这条轨道已被移除'}
 if(v.slideBars!=null&&(v.slideBars!==mix.bars||t.steps))return {error:'编排已改变，请重新移动采样'}
 const current=trackParams(t),params={},conflicts={}
 if(v.edgeEdit&&v.base&&['kind','source','pitch','stretchBeats','trim','offset'].some(k=>!sameParam(v.base[k],current[k])))return {error:'另一窗口修改了采样，请重新拖动边缘'}
 if(Object.hasOwn(v.params,'trim')){
  if(!validClipTrim(v.params.trim)||!validClipTrim(canonicalClipTrim(v.params.trim)))return {error:'无效的裁剪范围'}
  v={...v,params:{...v.params,trim:canonicalClipTrim(v.params.trim)}}
 }
 for(const [key,value] of Object.entries(v.params)){
  if(!Object.hasOwn(current,key)||sameParam(value,current[key]))continue
  if(v.base&&!sameParam(v.base[key],current[key]))conflicts[key]=current[key]
  params[key]=value
 }
 if(Object.keys(conflicts).length){
  const labels={kind:'类型',stretchBeats:'拉伸拍数',trim:'裁剪范围',source:'对齐速度',pitch:'变调',group:'分组',offset:'起始偏移',repeat:'重复间隔',pan:'声像',steps:'步进'}
  const fields=Object.keys(conflicts).map(k=>labels[k]).join('、')
  return {conflicts,error:'另一窗口已修改'+fields+'。草稿已保留，再次应用会覆盖这些设置。'}
 }
 const merged={...current,...params}
 if(merged.stretchBeats!=null&&(!Number.isFinite(merged.stretchBeats)||merged.stretchBeats<.01||merged.stretchBeats>Math.min(64,2*mix.tempo)))return {error:'拉伸拍数超出范围'}
 if(Object.hasOwn(params,'trim')&&Object.hasOwn(params,'offset')&&t.copies?.some(at=>Math.abs(at-merged.offset)<1e-7))return {error:'这里已有同轨片段，不能覆盖该位置'}
 if(!Number.isFinite(merged.offset)||merged.offset<0||merged.offset>=mixLen()||merged.steps&&!hasEvents(merged))return {error:'组合时长或步进已变，请重新核对起始偏移和步进'}
 return {params}
}
function editHit(t,v){
 if(!t||t.pending||t.error||t.steps||!t.render||v.bars!==mix.bars||v.anchor!==t.offset||
    !sameParam(v.copies??null,t.copies??null)||!Number.isFinite(v.from)||v.from<0||v.from>=mixLen())
  return report('轨道已更改，请重新操作',true)
 const copies=[...(t.copies||[])],index=copies.indexOf(v.from)
 const starts=Array.from(trackEvents(t),e=>e[0])
 const occupied=at=>starts.some(b=>Math.abs(b-at)<1e-7)
 if(!occupied(v.from))return report('片段位置已改变',true)
 let offset=t.offset
 if(v.mode==='remove'){
  if(index>=0)copies.splice(index,1)
  else if(v.from===offset&&!interval(t)&&copies.length)offset=copies.shift()
  else return
 }else{
  if(!['move','copy'].includes(v.mode))return
  if(!Number.isFinite(v.at)||v.at<0||v.at>=mixLen()||v.at===v.from)return
  if(occupied(v.at))return report('这里已有片段，请换一个位置')
  if(v.mode==='copy'){
   if(copies.length>=MAX_COPIES)return report('每条轨道最多可添加 '+MAX_COPIES+' 个副本',true)
   copies.push(v.at)
  }else if(index>=0)copies[index]=v.at
  else return
  copies.sort((a,b)=>a-b)
 }
 remember()
 t.offset=offset
 if(copies.length)t.copies=copies
 else delete t.copies
 delete t.followShot
 reschedule(t);updateNodes();markChanged('rows',[t])
}
// Fill uses the same absolute beat list as manual same-row copies. The
// grid is one sixteenth note (.25 beat); no audio render or extra track is made.
const HIT_GRID=4
function canFillHit(t){return !!(t&&t.kind==='shot'&&!t.steps&&!t.pending&&!t.error&&t.render)}
function autoFillEvery(t){
 const length=clipBeats(t)
 const steps=Math.max(1,Math.ceil(length*HIT_GRID-1e-7))
 return [2,4,8,16,32,64,128,256].find(n=>n>=steps)||256
}
function planHitFill(t,v){
 if(!canFillHit(t))return {error:'当前片段不支持填充，请使用已就绪的单次采样'}
 if(v.bars!==mix.bars||v.anchor!==t.offset||!sameParam(v.copies??null,t.copies??null)||!Number.isFinite(v.from)||v.from<0||v.from>=mixLen())
  return {error:'轨道已更改，请重新打开填充菜单'}
 const starts=Array.from(trackEvents(t),e=>e[0])
 if(!starts.some(at=>Math.abs(at-v.from)<1e-7))return {error:'片段位置已更改，请重新打开填充菜单'}
 const every=v.auto===true?autoFillEvery(t):v.every
 const start=v.start??v.from,end=v.end??mixLen()
 if(!Number.isInteger(every)||every<1||every>256||!Number.isFinite(start)||!Number.isFinite(end)||start<0||start>=end||end>mixLen())
  return {error:'请选择有效的步数和填充范围'}
 const lastCell=mixLen()*HIT_GRID-1
 const cell=at=>Math.min(lastCell,Math.round(at*HIT_GRID))
 // Treat existing hits in the same grid cell as occupied, including events
 // placed with fine adjustment and any automatic repeats already audible.
 const occupied=new Set(starts.map(cell)),copies=[...(t.copies||[])]
 let added=0,skipped=0
 for(let i=0;i<=mixLen()*HIT_GRID;i++){
  const at=start+i*every/HIT_GRID
  if(at>=end-1e-7)break
  const index=cell(at)
  if(occupied.has(index)||starts.some(x=>Math.abs(x-at)<1e-7)){skipped++;continue}
  occupied.add(index);copies.push(at);added++
 }
 if(copies.length>MAX_COPIES)return {error:'每条轨道最多可添加 '+MAX_COPIES+' 个副本，请缩小范围或增加间隔'}
 copies.sort((a,b)=>a-b)
 return {copies,added,skipped,every}
}
function fillHits(t,v){
 const plan=planHitFill(t,v)
 if(plan.error)return report(plan.error,true)
 if(!plan.added)return report('填充范围内没有空位，已保留原片段')
 if(mixAudition?.transferTarget()===t)mixAudition.stop(true)
 remember();t.copies=plan.copies;delete t.followShot
 reschedule(t);updateNodes();markChanged('rows',[t])
 report('已每 '+plan.every+' 步填充 '+plan.added+' 个片段'+(plan.skipped?' · 保留 '+plan.skipped+' 个已有位置':''))
}
async function command(op,v={},seen){
 if(mini){
  const packet={op:'cmd',act:op,v}
  if(['play','stop','preview','seek'].includes(op))packet.seen={session:miniSession,playing,previewing:previewUid===v.uid}
  return sendPeer(packet)
 }
 if(openingMix)await projectReady()
 if(op==='stretchMode'){
  const on=v.value===true
  if(on===clipStretchMode())return
  prefs.clipStretch=on;updateClipModeUI();broadcastMix(true)
  return save('prefs',prefs).catch(fail)
 }
 if(seen){
  if(!miniOpen||seen.session!==miniSession)return
  // A delayed pause or end-preview click must never turn into a new start.
  const changed=op==='preview'&&v.p==null&&seen.previewing!==(previewUid===v.uid)
  if(changed||op!=='stop'&&seen.playing!==playing)return broadcastMix(true)
 }
 if(op==='missingOutput'){
  if(rendered.length&&rendered.length===v.paths?.length&&rendered.every((path,i)=>path===v.paths[i])){
   rendered=[];exportKey='';lastLabel='';updateTransportUI()
  }
  return
 }
 const t=v.uid?mix.list.find(t=>t.uid===v.uid):null,g=v.group
 // A mini-window click can arrive after its group's last track was removed.
 // An orphaned solo would silence the whole rack with no visible way to undo it.
 if((op==='mute'||op==='solo')&&!v.uid&&!mix.list.some(row=>row.group===g))return
 const bridge=mixAudition?.transferTarget()
 if(bridge&&(op==='undo'||op==='redo'||t===bridge&&['remove','params','retry','fx','hit'].includes(op)))mixAudition.stop(true)
 if(op==='fx')return t&&mixFX?mixFX.edit(t,v):false
 if(op==='params'){
  const {params,error,conflicts}=checkTrackParams(t,v)
  if(error||!Object.keys(params).length){
   if(v.requestId)sendPeer({op:'trackReady',id:v.requestId,error,conflicts}).catch(fail)
   if(error)return report(error,true)
   return v.exportAfter?exportMix('mix',t.uid):undefined
  }
  v={...v,params}
 }
 if(v.uid&&!t)return
 if(op==='preview')return previewTrack(t,v.p)
 if(op==='play'){if(playing||startingMix?.valid()||resumeAfterRender?.())stopMix();else await playMix();return}
 if(op==='stop')return stopMix(true)
 if(op==='seek'){
  stopTrackPreview()
  const at=clamp(v.p)*mixLen()
  // A pending monitor is not a playable rack track. Reuse the live clock
  // and faders so seeking neither drops its loop nor cancels the new render.
  if(playing&&mixAudition?.state()?.pending){
   transportVersion++;stopVoices(nodes);beginPass(at);updateTransportUI();return
  }
  if(playing&&!mixAudition?.state()&&!mixAudition?.transferTarget())return seekRack(at)
  if(playing)return playMix(at)
  pausedBeat=at
  if(startingMix?.valid())startingMix.at=pausedBeat
  mixTick();broadcastMix();return
 }
 if(op==='clips')return prepareClips()
 if(op==='export')return exportMix(g||'mix',v.uid)
 if(op==='undo'||op==='redo'){
  let src=op==='undo'?historyStack:future,dst=op==='undo'?future:historyStack
  // History can reuse the same track objects. Drop previews before restoring them.
  cancelGainPreviews(false,!src.length)
  if(!src.length){if(op==='undo')cancelAdditions();return}
  stopTrackPreview();mixFX?.discardAll()
  dst.push(snapshot());if(dst.length>40)dst.shift();return restoreMix(src.pop())
 }
 if(op==='retry'){
  disconnectTrack(t);const job=prepare([t],false,null,{skipDraw:true});updateTrackRow(t);return job
 }
 if(op==='select'){
  if(!['key','keyMode','style'].includes(v.k))return
  if(v.k==='style'){
   const auto=v.value===AUTO_PACK_STYLE,value=auto?automaticReferenceValue():v.value
   if(mix.styleAuto===auto&&mix.style===value)return
   remember();mix.styleAuto=auto;mix.style=value
  }else{
   if(mix[v.k]===v.value)return
   remember();mix[v.k]=v.value
  }
  // The root key is embedded in exported WAVs. Other filters only affect recommendations.
  if(v.k==='key')markChanged('state')
  else {save('mix',snapshot());updateTransportUI()}
  studioOptions();updateArrangement();return
 }
 if(op==='adjust'){
  const valid=x=>Number.isFinite(x)&&x>=0&&x<=(t?1.5:1)
  if(v.k!=='gain'||!valid(v.value)||(!t&&!mix.list.some(row=>row.group===g)))return
  if(v.remote&&!miniOpen)return
  const a=t||gState(g),origin=gainOrigins.get(a)
  // In-flight input/change/cancel from an interrupted gesture must stay inert,
  // even when two windows happened to drag the same fader to the same value.
  if(v.gesture&&origin?.gesture!==v.gesture&&!(v.preview&&v.begin))return v.preview?undefined:broadcastMix()
  if(v.cancel){
   if(origin&&(v.gesture||!origin.gesture&&a.gain===v.value)){a.gain=origin.gain;gainOrigins.delete(a);updateNodes()}
   return updateMixStateUI()
  }
  if(origin&&origin.gesture!==v.gesture)interruptGain(origin,v.value)
  if(v.preview){
   if(!origin||origin.gesture!==v.gesture){
    gainOrigins.set(a,{gain:origin?.gain??a.gain,gesture:v.gesture,remote:v.remote})
    if(!origin&&typeof pauseSuggestions==='function')pauseSuggestions()
   }
   a.gain=v.value;updateNodes(true);return
  }
  a.gain=origin?.gain??(valid(v.orig)?v.orig:a.gain);gainOrigins.delete(a)
  remember();a[v.k]=v.value;updateNodes();return markChanged('state')
 }
 if(op==='hit')return editHit(t,v)
 if(op==='hitFill')return fillHits(t,v)
 if(op==='duplicate'){
  if(!t||t.pending||t.error||t.steps||!t.render||v.slideBars!=null&&(v.slideBars!==mix.bars||v.origin!==t.offset))return report('片段已更改，请重新复制',true)
  if(mix.list.length>=MAX_TRACKS)return report('工作台最多同时使用 '+MAX_TRACKS+' 条轨道',true)
  const at=v.offset??((Math.floor(t.offset)+1)%mixLen())
  if(!Number.isFinite(at)||at<0||at>=mixLen())return
  const copy={...structuredClone(savedTrack(t)),uid:crypto.randomUUID(),offset:at,repeat:0,render:t.render}
  delete copy.followShot;delete copy.copies
  remember();mix.list.splice(mix.list.indexOf(t)+1,0,copy);collapsed[t.group]=false
  markChanged('rows',[copy])
  if(playing){refreshLevel();joinTracks([copy])}
  $('#rack [data-uid="'+copy.uid+'"]')?.scrollIntoView({block:'nearest'})
  return
 }
 if(op==='tempo'||op==='bars'||op==='clear')mixAudition?.stop()
 remember();let run=playing||!!resumeAfterRender?.()
 if(op==='mute'||op==='solo'){
  let a=t||gState(g);a[op]=!a[op];updateNodes();return markChanged('state')
 }
 if(op==='remove'){
  if(previewUid===t.uid)stopTrackPreview()
  disconnectTrack(t);mix.list=mix.list.filter(x=>x!==t);removeFaders()
  if(!mix.list.length&&!mixAudition?.state())stopMix(true,false)
  updateNodes();return markChanged('rows')
 }
 if(op==='params'){
  const rebuild=['kind','source','pitch','stretchBeats','trim'].some(key=>Object.hasOwn(v.params,key))
  const timing=!sameTiming(t,{...t,...v.params})
  if(rebuild)disconnectTrack(t)
  if(timing||rebuild)delete t.followShot
  if(t.copies&&Object.hasOwn(v.params,'offset')){
   t.copies=t.copies.filter(at=>Math.abs(at-v.params.offset)>1e-7)
   if(!t.copies.length)delete t.copies
  }
  Object.assign(t,v.params);removeFaders()
  if(rebuild)t.pending=true
  else if(timing)reschedule(t)
  updateNodes();markChanged('rows',[t])
  if(v.requestId)sendPeer({op:'trackReady',id:v.requestId}).catch(fail)
  const version=stamp
  if(rebuild)await prepare([t],false,null,{skipDraw:true})
  else if(v.exportAfter&&t.pending)await preparing.get(t)
  if(v.exportAfter&&version===stamp)return exportMix('mix',t.uid)
  return
 }
 stopMix(op==='clear',false);resetLevel()
 if(op==='clear'){cancelAdditions();mixAudioGen++;mix=defaultMix();pausedBeat=0;markChanged();studioOptions();updateArrangement();return}
 if(op==='tempo'){mixAudioGen++;mix.tempo=v.value;mix.locked=true;markChanged();return prepare(mix.list,run)}
 if(op==='bars'){mix.bars=v.value;pausedBeat%=mixLen();markChanged();if(run&&mix.list.length)return prepare([],true,null,{skipDraw:true})}
}
let scrubBeat=null,playheadNodes=[],barNowEl=null,lastBarText='',rackResizeObs=null,rackScrollEl=null,rackScrollTop=0,rackViewH=9999,playheadMetricsRaf=0
let seqGridEl=null,seqEnabledEl=null,seqOffsetEl=null
function refreshPlayheadMetrics(){
 if(!mixerVisible()){playheadNodes=[];barNowEl=null;rackScrollEl=null;return}
 barNowEl=$('#barNow');lastBarText='';rackScrollEl=$('#rack')
 const nodes=[]
 const ruler=$('#rackBar .ruler>i')
 if(ruler)nodes.push({el:ruler,w:ruler.parentElement?.clientWidth||0,fixed:true,top:0,bot:0})
 if(rackScrollEl){
  const rRect=typeof rackScrollEl.getBoundingClientRect==='function'?rackScrollEl.getBoundingClientRect():{top:0}
  rackScrollTop=rackScrollEl.scrollTop||0;rackViewH=rackScrollEl.clientHeight||9999
  for(const el of $$('.tape>i',rackScrollEl)){
   const parent=el.parentElement
   const rect=typeof parent?.getBoundingClientRect==='function'?parent.getBoundingClientRect():null
   const top=rect?rect.top-rRect.top+rackScrollTop:0
   const view=parent?.closest?.('.group')?.localView
   nodes.push({el,w:parent?.clientWidth||0,zoom:view?.zoom||1,start:view?.start||0,fixed:false,top,bot:top+(rect?.height||36)})
  }
 }
 playheadNodes=nodes
 mixTick()
}
function mixTick(){
 if(!mixerVisible())return
 let at=scrubBeat??(mini&&playing?(pausedBeat+(performance.now()-miniTime)/1000*mix.tempo/60)%mixLen():playhead()),ratio=at/mixLen()
 const txt=String(1+Math.floor(at/4)).padStart(2,'0')+'.'+(1+Math.floor(at%4))
 if(barNowEl&&txt!==lastBarText){barNowEl.textContent=txt;lastBarText=txt}
 const st=rackScrollTop,vh=rackViewH,rulerW=playheadNodes[0]?.w||0
 for(let i=0;i<playheadNodes.length;i++){
  const p=playheadNodes[i]
  // Reset every cursor on stop, including tracks outside the viewport.
  if(at!==0&&!p.fixed&&(p.bot<st-40||p.top>st+vh+40))continue
  const w=p.w||(p.w=p.el.parentElement?.clientWidth||rulerW)
  if(w){const x=(w*(p.fixed?ratio:(ratio-p.start)*p.zoom)).toFixed(2);if(p.lastX!==x){p.lastX=x;p.el.style.transform='translate3d('+x+'px,0,0)'}}
 }
 if(seqGridEl?.isConnected===false)seqGridEl=seqEnabledEl=seqOffsetEl=null
 const grid=seqGridEl
 if(grid&&seqEnabledEl?.checked){
  const pos=at-Number(seqOffsetEl?.value||0),current=playing&&pos>=0?Math.floor(pos*4)%16:-1
  if(grid.dataset.now!==String(current)){
   $('.seq-current',grid)?.classList.remove('seq-current')
   if(current>=0)$('[data-step="'+current+'"]',grid)?.classList.add('seq-current')
   grid.dataset.now=current
  }
 }
}
function schedulePlayheadMetrics(){
 if(typeof requestAnimationFrame!=='function'){refreshPlayheadMetrics();return}
 if(playheadMetricsRaf)return
 playheadMetricsRaf=requestAnimationFrame(()=>{playheadMetricsRaf=0;refreshPlayheadMetrics()})
}
let miniTime=0,remoteBack=false,remoteRedo=false,workspaceResize=null
function bindResizeDrag(handle,cursor,begin){
 handle.onpointerdown=e=>{
  if(e.button!==0||workspaceResize)return
  const {read,paint,commit,cancel}=begin(e)
  let frame=0,next,releaseTimer=0
  const finish=event=>{
   if(event?.pointerId!=null&&event.pointerId!==e.pointerId)return
   if(frame)cancelAnimationFrame(frame)
   clearTimeout(releaseTimer)
   handle.onlostpointercapture=null
   document.removeEventListener('pointerdown',finish,true)
   document.removeEventListener('pointermove',move)
   document.removeEventListener('pointerup',finish)
   document.removeEventListener('pointercancel',finish)
   window.removeEventListener('blur',finish)
   document.body.classList.remove(cursor)
   workspaceResize=null
   if(event?.type==='pointerup'&&handle.isConnected)commit(read(event))
   else cancel()
   if(handle.hasPointerCapture(e.pointerId))handle.releasePointerCapture(e.pointerId)
  }
  handle.setPointerCapture(e.pointerId);e.preventDefault()
  document.body.classList.add(cursor)
  workspaceResize=finish
  // WebView2 may release capture early. Continue listening on the document
  // until the same pointer is released, or discard an abandoned resize.
  const lost=ev=>{
   if(ev.pointerId===e.pointerId&&!releaseTimer)releaseTimer=setTimeout(finish,2500)
  }
  const move=ev=>{
   if(ev.pointerId!==e.pointerId)return
   if(!(ev.buttons&1))return lost(ev)
   if(releaseTimer){
    clearTimeout(releaseTimer);releaseTimer=0
    try{handle.setPointerCapture(e.pointerId)}catch{lost(ev)}
   }
   next=read(ev)
   if(!frame)frame=requestAnimationFrame(()=>{frame=0;paint(next)})
  }
  handle.onlostpointercapture=lost
  document.addEventListener('pointerdown',finish,true)
  document.addEventListener('pointermove',move)
  document.addEventListener('pointerup',finish)
  document.addEventListener('pointercancel',finish)
  window.addEventListener('blur',finish)
 }
}
function setupWorkspaceResize(){
 const workspace=$('.workspace')
 if(!workspace)return
 // Capture geometry once. Save exactly one value per completed gesture.
 function bind(handle,{vertical=false,sign=1,prop,key,min,max,value,owner=workspace}){
  if(!handle)return
  const axis=vertical?'clientY':'clientX'
  const limit=()=>Math.max(min,max())
  const set=n=>{
   if(n==null)owner.style.removeProperty(prop)
   else owner.style.setProperty(prop,Math.round(n)+'px')
   schedulePlayheadMetrics()
  }
  const persist=n=>{
   set(n)
   if(mini){try{localStorage.setItem('sonora.mini.'+key,n??'')}catch{}}
   else {prefs[key]=n;save('prefs',prefs).catch(fail)}
  }
  let saved=prefs[key]
  if(mini)try{saved=parseFloat(localStorage.getItem('sonora.mini.'+key))}catch{}
  if(Number.isFinite(saved))set(clamp(saved,min,limit()))
  bindResizeDrag(handle,vertical?'lane-resizing':'studio-resizing',e=>{
   const initial=value(),origin=e[axis],bound=limit(),before=owner.style.getPropertyValue(prop)
   return {read:ev=>clamp(initial+(ev[axis]-origin)*sign,min,bound),paint:set,
    commit:n=>persist(Math.round(n)),cancel:()=>set(before?parseFloat(before):null)}
  })
  handle.ondblclick=()=>persist(null)
  handle.onkeydown=e=>{
   const step=vertical?{ArrowUp:-4,ArrowDown:4}:{ArrowLeft:-12*sign,ArrowRight:12*sign}
   if(step[e.key]){e.preventDefault();persist(clamp(value()+step[e.key],min,limit()))}
  }
 }
 bind($('#workspaceStart'),{prop:'--studio-side',key:'studioSide',min:148,max:()=>Math.min(360,innerWidth-690),
  owner:$('#app'),value:()=>$('.sidebar').getBoundingClientRect().width})
 bind($('#workspaceSplitter'),{prop:'--ideas-width',key:'ideasWidth',min:190,max:()=>Math.min(620,workspace.clientWidth-345),
  sign:-1,value:()=>$('#ideas').getBoundingClientRect().width})
 bind($('#laneSplitter'),{prop:'--lane-height',key:'laneHeight',min:24,max:()=>120,vertical:true,
  value:()=>parseFloat(workspace.style.getPropertyValue('--lane-height'))||36})
 bind($('#workspaceBottom'),{prop:'--board-height',key:'boardHeight',min:285,vertical:true,
  value:()=>workspace.clientHeight,max:()=>$('#studio').getBoundingClientRect().bottom-workspace.getBoundingClientRect().top-parseFloat(getComputedStyle($('#studio')).paddingBottom)})
}
// Preserve the controls, focus and cached waveform DOM on transport/fader messages.
function changedRow(t,old){
 return !old||old.group!==t.group||old.pending!==t.pending||old.error!==t.error||old.name!==t.name||
  old.render?.path!==t.render?.path||old.stretchBeats!==t.stretchBeats||!sameParam(old.trim??null,t.trim??null)||old.source!==t.source||old.kind!==t.kind||old.pitch!==t.pitch||
  old.key!==t.key||old.key_mode!==t.key_mode||old.key_source!==t.key_source||!sameTiming(t,old)||
  JSON.stringify(old.fx)!==JSON.stringify(t.fx)
}
function acceptMix(data){
 if(data.session!=null&&data.session!==miniSession||data.serial&&data.serial<=mixSerial)return
 if(data.serial)mixSerial=data.serial
 auditionReady=!!data.auditionReady
 if(typeof data.clipStretch==='boolean'&&prefs.clipStretch!==data.clipStretch){prefs.clipStretch=data.clipStretch;updateClipModeUI()}
 const prior=mix,previousPreview=previewUid
 if(rendered.join('\n')!==data.rendered.join('\n'))bounceSig=''
 mix=data.mix;playing=data.playing;previewUid=data.previewUid||'';pausedBeat=data.at;miniTime=performance.now()
 rendered=data.rendered;lastLabel=data.lastLabel;busyExport=data.busyExport;remoteBack=data.canBack;remoteRedo=data.canRedo
 if(prior.bars!==mix.bars||prior.tempo!==mix.tempo||!prior.list.length!==!mix.list.length)studioDraw()
 else{
  const previous=new Map(prior.list.map(t=>[t.uid,t]))
  const dirty=mix.list.filter(t=>changedRow(t,previous.get(t.uid)))
  const moved=mix.list.length!==prior.list.length||mix.list.some((t,i)=>prior.list[i]?.uid!==t.uid)
  if(dirty.length||moved){
   if(!reconcileRack(dirty))studioDraw()
   else $('#tPitch')?.oninput?.()
  }else updateMixStateUI()
  if(previousPreview!==previewUid)previewButtons()
  mixTick()
 }
 if(playing&&typeof ensureAnimLoop==='function')ensureAnimLoop()
}
function enterStudio(openIdeas=null){
 if(!mini){if(mix.styleAuto===true)syncAutomaticReference(filters.style||trackPackStyle({pack:filters.pack}));else if(mix.styleAuto===undefined&&filters.style&&!mix.style)mix.style=filters.style;if(typeof loadingAudio!=='undefined'&&loadingAudio)stopPlayer();else if(player)player.pause()}
 const holder=$('#studio');holder.innerHTML=`${mini?`<div class="miniBar">${logo}<span>组合小窗</span><div class="spacer"></div>${btn('pin','pin','切换置顶','lit',16)}${btn('full','external-link','展开工作台','',16)}${windowButtons()}</div>`:`<div class="studioTitle"><h1>工作台</h1><span class="hint" id="rackCount" title="4/4 拍 · 工作台最多 ${MAX_TRACKS} 轨"></span>${clipModeMarkup()}<div class="spacer"></div><div id="studioOptions"></div></div>`}<div class="workspace">${mini?'':'<button id="workspaceStart" class="workspaceSplitter" type="button" role="separator" aria-orientation="vertical" aria-label="拖动工作台左边缘" title="拖动工作台左边缘 · 双击恢复"></button><button id="workspaceBottom" type="button" role="separator" aria-orientation="horizontal" aria-label="拖动工作台底边" title="拖动工作台底边 · 双击恢复"></button>'}<div class="panel"><div id="rackBar"></div><div id="rack"></div><button id="laneSplitter" type="button" role="separator" aria-orientation="horizontal" aria-label="拖动调整轨道高度" title="上下拖动调整轨道高度 · 双击恢复"></button><div id="bounce"></div></div>${mini?'':`<button id="workspaceSplitter" class="workspaceSplitter" type="button" role="separator" aria-orientation="vertical" aria-label="拖动调整工作台与推荐区宽度" title="拖动调整工作台与推荐区宽度"></button><aside id="ideas"><div class="ideaTop"><div class="ideaModes"><button data-a="suggestMode" aria-pressed="true">推荐</button><button data-a="browseMode" aria-pressed="false">采样库</button></div><small id="recCount"></small>${btn('another','refresh-cw','换一批','',16)}</div><div id="groupTabs"></div><div id="recType"></div><div id="suggestions"></div><div id="browsePager" hidden></div></aside>`}</div>`
 if(!mini)$('#search').placeholder='搜索采样，直接加入工作台'
 setupWorkspaceResize()
 rackResizeObs?.disconnect()
 if(typeof ResizeObserver==='function'&&$('#rackBar')){
  rackResizeObs=new ResizeObserver(()=>schedulePlayheadMetrics())
  rackResizeObs.observe($('#rackBar'))
 }
 $('#rack')?.addEventListener('scroll',e=>{rackScrollTop=e.target.scrollTop;if(!playing&&pausedBeat>0&&!rackScrollRaf)rackScrollRaf=requestAnimationFrame(()=>{rackScrollRaf=0;mixTick()})},{passive:true})
 studioOptions();studioDraw()
 // A mini-window shortcut can target a specific group. Load just that panel.
 // focusGroup returns nothing for an unchanged group whose DOM was just rebuilt.
 return openIdeas?.()??recommendations()
}
function leaveStudio(){workspaceResize?.();rackResizeObs?.disconnect();rackResizeObs=null;if(rackScrollRaf){cancelAnimationFrame(rackScrollRaf);rackScrollRaf=0}if(playheadMetricsRaf){cancelAnimationFrame(playheadMetricsRaf);playheadMetricsRaf=0}rackScrollEl=null;playheadNodes=[];barNowEl=null;lastBarText='';seqGridEl=seqEnabledEl=seqOffsetEl=null;bounceSig='';resetSuggestions();stopTrackPreview();endBrowsing();$('#search').placeholder='搜索采样名称、风格、乐器或 BPM';$('#studio').replaceChildren()}
function studioOptions(){
 if(mini||!$('#studioOptions'))return
 // Show Auto when the current value has actual pack/track evidence; a saved
 // or programmatically supplied independent style remains visibly selected.
 const autoSelected=mix.styleAuto===true&&(!mix.style||refStyle(mix.style)===refStyle(automaticReferenceValue()))
 $('#studioOptions').innerHTML=`<label>参考曲风<select id="refGenre">${selectOpts({[AUTO_PACK_STYLE]:'自动 · '+(mix.style||'未识别'),...styleOptions()},autoSelected?AUTO_PACK_STYLE:refStyle(mix.style),'不限风格')}</select></label><label>参考调<select id="refKey">${selectOpts(keys,mix.key,'跟随')}</select></label><select id="keyMode" title="自动变调按参考调或可听轨道匹配新推荐，已加入的轨道保持原设置" aria-label="推荐变调方式">${selectOpts({auto:'自动变调',match:'原调匹配',any:'不限调性'},mix.keyMode||'auto')}</select>`
}
function fader(t,g=false){return `<div class="slider" title="${g?'分组':''}音量 ${Math.round(t.gain*100)}%">${ic('volume-2',14)}<input type="range" aria-label="音量" data-param="gain" min="0" max="${g?'1':'1.5'}" step=".01" value="${t.gain}"></div>`}
function toggles(t){return `<button class="tiny ${t.mute?'muted':''}" data-a="m.mute" title="静音" aria-label="静音" aria-pressed="${!!t.mute}">M</button><button class="tiny ${t.solo?'solo':''}" data-a="m.solo" title="独奏" aria-label="独奏" aria-pressed="${!!t.solo}">S</button>`}
// A long rack can contain 8192 attacks. Keep the actual timing in trackEvents,
// but paint a waveform once per row. Only the painted hit areas accept input.
let patternSerial=0
function repeatStrip(t,period,widthBeat,w){
 const step=period*widthBeat,span=Math.min(step,w),id='waveRepeat'+(++patternSerial)
 const cells=Math.ceil(mixLen()/period)
 const parts=[]
 for(let i=0;i<cells;i++)parts.push('M'+(i*step)+' 0h'+span+'v32H'+(i*step)+'Z')
 return `<div class="block repeatStrip" data-a="m.cue" data-period="${step}" data-span="${span}" title="${blockHint()}" style="left:${t.offset*widthBeat}%">
  <svg viewBox="0 0 100 32" preserveAspectRatio="none" aria-hidden="true">
   <defs><pattern id="${id}" patternUnits="userSpaceOnUse" width="${step}" height="32" viewBox="0 0 96 32" preserveAspectRatio="none">
    <rect width="96" height="32" fill="currentColor" opacity=".12"/>
    <rect width="3" height="32" fill="currentColor" opacity=".65"/>
    <g transform="scale(${span/step} 1) translate(4 3) scale(.92 .81)" opacity=".88">${waveSvgMarkup(clipWave(t))}</g>
   </pattern></defs>
   <path class="beatAreas" fill="url(#${id})" d="${parts.join('')}"/>
  </svg><span class="stripEdges" style="width:${span}%">${clipEdges()}</span></div>`
}
function stepMarks(t,widthBeat){
 const levels=new Map()
 for(const [i,v] of trackEvents(t)){
  if(!levels.has(v))levels.set(v,[])
  levels.get(v).push('M'+i*widthBeat+' 93h'+.21*widthBeat+'v-'+(16+v*69)+'h-'+.21*widthBeat+'Z')
 }
 return '<svg class="stepMarks" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">'+
  [...levels].map(([v,d])=>'<path class="beatAreas" data-a="m.cue" opacity="'+(.3+.7*v)+'" fill="currentColor" d="'+d.join('')+'"/>').join('')+'</svg>'
}
function tapeMarkup(t,widthBeat){
 const period=interval(t)||mixLen(),beatLen=clipBeats(t)
 const shotCue=t.kind==='shot'&&!t.steps&&t.render&&!t.pending&&!t.error
 const tapeAct=shotCue?'m.cue':'m.seek',tapeTitle=t.steps?'跳转到这里':tapeHint(shotCue)
 const compact=typeof document!=='undefined'&&typeof document.createElement==='function'
 if(t.steps){
  const hits=[]
  if(compact&&t.steps.filter(Boolean).length*mix.bars>24)hits.push(stepMarks(t,widthBeat))
  else for(const [i,v] of trackEvents(t))hits.push('<span class="seq-hit" data-a="m.cue" title="点击试听这条采样" style="left:'+i*widthBeat+'%;width:'+.21*widthBeat+'%;height:'+(16+v*69)+'%;opacity:'+(.3+.7*v)+'"></span>')
  return `<div class="tape" data-a="${tapeAct}" title="${tapeTitle}"><div class="tapeInner seq-lane" style="--seq-bars:${mix.bars}">${hits.join('')}</div><i></i></div>`
 }
 const blocks=[],blockTitle=blockHint(),w=Math.max(.9,Math.min(beatLen,period)*widthBeat)
 // Draw explicit hits as individually editable blocks. All copies on this row
 // reference one waveform path, including when the first attack is off-screen.
 let wave=waveform({...t,wave:clipWave(t)},'m.cue'),shared=wave
 if(compact&&t.copies?.length&&t.wave?.length){
  const id='hitWave_'+t.uid
  wave=wave.replace('<path ',`<path id="${id}" `)
  shared=wave.replace(/<path [^>]+\/>/,`<use href="#${id}"/>`)
 }
 const add=(at,copy)=>{
  const first=!copy&&at===t.offset,once=copy||!interval(t)
  blocks.push(`<div class="block${once?' singleHit':''}" data-a="m.cue" data-at="${at}"${copy?' data-copy="1"':''} title="${copy?copyHint():blockTitle}" style="left:${at*widthBeat}%;width:${w}%">${wave}${first?clipEdges(t.offset*widthBeat>95):''}</div>`)
  wave=shared
 }
 if(compact&&period>0&&(mixLen()-t.offset)/period>8)blocks.push(repeatStrip(t,period,widthBeat,w))
 else for(const [i] of trackEvents(t,mixLen(),true))add(i,false)
 if(t.copies?.length)for(const at of t.copies){
  if(at>=mixLen())break
  const distance=at-t.offset
  if(distance>=0&&Math.abs(distance-Math.round(distance/period)*period)<1e-7)continue
  add(at,true)
 }
 return `<div class="tape" data-a="${tapeAct}" title="${tapeTitle}"><div class="tapeInner">${blocks.join('')}</div><i></i></div>`
}
function clipEdges(tail=false){
 const mode=clipStretchMode()?'拉伸':'裁剪 / 恢复'
 return '<span class="clipEdge left'+(tail?' tail':'')+'" data-edge="left" title="'+mode+'左边缘"></span><span class="clipEdge right" data-edge="right" title="'+mode+'右边缘"></span>'
}
function blockHint(){return (playing?'单击跳转':'单击试听')+' · Shift 拖动同轨复制 · 拖动移位 · '+(clipStretchMode()?'拉两端变速':'拖动两端裁剪 / 恢复')+' · Alt 微调 · Ctrl 拖动复制到新轨'}
function copyHint(){return '同轨副本 · 拖动移位 · Shift 拖动继续复制 · Alt 微调 · 右键删除此片段'}
function tapeHint(shot){return (shot&&!playing?'单击试听单次采样':'单击跳转')+' · Alt + 单击移动起点 · 拖入新采样可叠加'}
function trackSubtitle(t){
 const count=t.copies?.length&&!t.steps?Array.from(trackEvents(t)).length:0
 const base=(count>1?count+' 个落点 · ':'')+trackTimingSubtitle(t)+(t.stretchBeats?' · 拉伸 '+fmt(t.stretchBeats)+' 拍':'')+(t.trim?' · 裁剪 '+fmt(clipBeats(t))+' 拍':''),style=trackPackStyle(t)
 return style?[base,style].filter(Boolean).join(' · '):base
}
function trackTimingSubtitle(t){
 if(!t.steps&&!t.error&&!t.pending&&(t.repeat===0||t.kind==='shot'&&!t.repeat)&&t.offset>0)return [beatLabel(t.offset),pitchText(t)].filter(Boolean).join(' · ')
 const why=t.pending?'对齐中…':t.error?'同步失败 · 设置':t.steps?'16 步 · '+t.steps.filter(Boolean).length+' 音':t.kind==='shot'?(t.repeat?'每 '+fmt(t.repeat)+' 拍'+(t.offset?' · 偏移 '+fmt(t.offset):''):'单次'):!t.source?'原速 · 未标 BPM':t.source===mix.tempo?t.source+' BPM':t.source+' → '+mix.tempo
 const tune=pitchText(t)
 return !t.error&&(t.pitch||t.key_source==='offset')?tune+' · '+why:[why,tune].filter(Boolean).join(' ')
}
function trackRow(t){
 const subtitle=trackSubtitle(t),widthBeat=100/mixLen()
 return `<div class="track ${!active(t)?'dim':''} ${t.error?'problem':''} ${previewUid===t.uid?'previewing':''}" data-uid="${t.uid}" style="--cat:${color(t.category)}"><div class="trackTop"><div class="trackLeft">${btn('m.preview',previewUid===t.uid?'square':'play',previewUid===t.uid?'停止单轨试听':'单轨试听 · 对速、变调和效果已应用','trackPlay',11,true,'aria-pressed="'+(previewUid===t.uid)+'" '+(t.pending||!t.render?'disabled':''))}<div class="trackName" data-a="m.params" data-drag="track" title="${E(t.error||t.name)}&#10;${E(subtitle)}&#10;单击设置变调 · 拖动原件"><b>${E(t.name)}</b><small>${E(subtitle)}</small></div></div>${tapeMarkup(t,widthBeat)}${toggles(t)}${fader(t)}<button class="tiny fxSwitch ${fxActive(t)?'enabled':fxState(t).bypass?'bypassed':''}" data-a="m.effects" title="轨道效果${fxActive(t)?' · 已启用':fxState(t).bypass?' · 旁通':''}" aria-label="轨道效果" ${t.pending||!t.render?'disabled':''}>FX</button>${btn('m.params','sliders-horizontal','轨道设置','',15)}${btn('m.remove','x','移除','',16)}</div></div>`
}
// Keep the name, buttons and slider in place while the worker finishes.
// Replacing a range input ends its native drag and may emit a premature change.
function patchTrack(row,t){
 const name=$('.trackName',row),subtitle=trackSubtitle(t),fx=$('.fxSwitch',row)
 row.classList.toggle('problem',!!t.error)
 name.title=(t.error||t.name)+'\n'+subtitle+'\n单击设置变调 · 拖动原件'
 if($('b',name).textContent!==t.name)$('b',name).textContent=t.name
 $('small',name).textContent=subtitle
 fx.classList.toggle('enabled',fxActive(t));fx.classList.toggle('bypassed',fxState(t).bypass)
 fx.title='轨道效果'+(fxActive(t)?' · 已启用':fxState(t).bypass?' · 旁通':'')
 $('.trackPlay',row).disabled=fx.disabled=!!t.pending||!t.render
 $('.tape',row).outerHTML=tapeMarkup(t,100/mixLen())
}
// Each group has a local view of the same transport. Resizing changes
// neither beat positions nor the render cache. start is a fraction of a pass.
function groupGrips(name){
 const handle=(kind,caption,axis,sign=1)=>`<button type="button" class="groupGrip ${kind}" data-dir="${sign}" role="separator" aria-orientation="${axis}" aria-label="${caption}" title="${caption} · 双击恢复"></button>`
 return handle('groupHeight','上下拖动调整'+name+'高度','horizontal')+
  handle('groupScale left','左右拖动缩放'+name+'时间轴','vertical',-1)+
  handle('groupScale right','左右拖动缩放'+name+'时间轴','vertical')+
  `<button type="button" class="groupGrip groupCorner" title="拖动放大${name}区域 · 双击恢复" aria-label="调整${name}大小"></button>
   <div class="groupZoomBar" hidden><b></b><div class="groupNavigator" role="scrollbar" aria-label="${name}可见时间范围" aria-orientation="horizontal" tabindex="0" title="拖动查看其他小节 · 双击恢复整段"><i></i></div></div>`
}
function setupGroupResize(group){
 const bar=$('.groupZoomBar',group)
 if(!bar||group.localView)return
 const key='rackView_'+group.dataset.g,nav=$('.groupNavigator',bar),label=$('b',bar),thumb=$('i',nav)
 const heightGrip=$('.groupHeight',group),scaleGrips=$$('.groupScale',group)
 const lane=()=>$('.tape',group)
 const normalize=view=>{
  const zoom=Number.isFinite(view?.zoom)?clamp(view.zoom,1,16):1
  return {zoom,start:clamp(Number.isFinite(view?.start)?view.start:0,0,1-1/zoom),
   height:Number.isFinite(view?.height)?clamp(view.height,26,320):null}
 }
 function paint(view){
  const {height,zoom,start}=group.localView=normalize(view)
  if(height==null)group.style.removeProperty('--group-lane')
  else group.style.setProperty('--group-lane',height+'px')
  group.style.setProperty('--view-width',zoom*100+'%')
  group.style.setProperty('--view-left',-start*zoom*100+'%')
  bar.hidden=zoom===1
  if(!bar.hidden){
   label.textContent=Number(zoom.toFixed(2))+'×'
   thumb.style.width=100/zoom+'%';thumb.style.left=start*100+'%'
   nav.setAttribute('aria-valuenow',Math.round(100*start/(1-1/zoom)))
  }
  for(const grip of scaleGrips)grip.setAttribute('aria-valuenow',Math.round((zoom-1)/15*100))
  heightGrip.setAttribute('aria-valuenow',height??'')
  schedulePlayheadMetrics()
 }
 let wheelTimer=0
 function persistView(){
  if(mini){try{localStorage.setItem('sonora.mini.'+key,JSON.stringify(group.localView))}catch{}}
  else {prefs[key]=group.localView;save('prefs',prefs).catch(fail)}
 }
 function commit(view){clearTimeout(wheelTimer);wheelTimer=0;paint(view);persistView()}
 group.zoomAt=(e,rect)=>{
  const before=group.localView;if(!rect?.width||!e.deltaY)return
  const q=clamp((e.clientX-rect.left)/rect.width)
  const anchor=before.start+q/before.zoom
  const delta=e.deltaY*(e.deltaMode===1?36:e.deltaMode===2?240:1)
  const zoom=clamp(before.zoom*2**(-delta/240),1,16)
  if(zoom===before.zoom)return
  paint({...before,zoom,start:anchor-q/zoom})
  if(!mini)prefs[key]=group.localView
  clearTimeout(wheelTimer);wheelTimer=setTimeout(()=>{wheelTimer=0;if(group.isConnected)persistView();else if(!mini)save('prefs',prefs).catch(fail)},130)
 }
 let saved=prefs[key]
 if(mini)try{saved=JSON.parse(localStorage.getItem('sonora.mini.'+key))}catch{}
 paint(saved)
 for(const grip of $$('.groupGrip',group)){
  const vertical=grip===heightGrip,corner=grip.classList.contains('groupCorner'),sign=Number(grip.dataset.dir)||1
  const reset=()=>commit(corner?{}:vertical?{...group.localView,height:null}:{height:group.localView.height})
  grip.ondblclick=reset
  const change=(before,initial,count,dx,dy)=>{
   const zoom=vertical?before.zoom:Math.round(before.zoom*2**(sign*dx/110)*100)/100
   return normalize({zoom,start:before.start,height:vertical||corner?Math.round(initial+dy/count):before.height})
  }
  bindResizeDrag(grip,corner?'group-resizing':vertical?'lane-resizing':'studio-resizing',e=>{
   const before=group.localView,initial=lane().getBoundingClientRect().height,count=$$('.track',group).length
   return {read:ev=>change(before,initial,count,ev.clientX-e.clientX,ev.clientY-e.clientY),paint,commit,cancel:()=>paint(before)}
  })
  grip.onkeydown=e=>{
   if(e.key==='Home'||e.key==='Enter'){e.preventDefault();return reset()}
   const d={ArrowUp:[0,-8],ArrowDown:[0,8],ArrowLeft:[-22,0],ArrowRight:[22,0]}[e.key]
   if(!d||!corner&&(vertical?!d[1]:!d[0]))return
   e.preventDefault();commit(change(group.localView,lane().getBoundingClientRect().height,1,...d))
  }
 }
 nav.ondblclick=()=>commit({height:group.localView.height})
 nav.onkeydown=e=>{
  const view=group.localView,delta={ArrowLeft:-1,ArrowRight:1,Home:-mix.bars,End:mix.bars}[e.key]
  if(!delta)return
  e.preventDefault();commit({...view,start:view.start+delta/mix.bars})
 }
 bindResizeDrag(nav,'studio-resizing',e=>{
  const before=group.localView,{left,width}=nav.getBoundingClientRect()
  const grab=e.target===thumb?(e.clientX-left)/width-before.start:.5/before.zoom
  const read=ev=>({...before,start:(ev.clientX-left)/width-grab})
  paint(read(e))
  return {read,paint,commit,cancel:()=>paint(before)}
 })
}
function groupMarkup(g,ts){
 if(mini&&!ts.length)return ''
 const [name,id,tint]=groups[g],ctrl=ts.length?gState(g):null,folded=collapsed[g]&&ts.length
 return `<div class="group ${!mini&&g===(browsing?browserGroup():focusedGroup)?'highlight':''} ${ts.length?'populated':''} ${folded?'folded':''}" style="--g:${tint}" data-g="${g}"><div class="groupTitle"><button class="gIcon" data-a="m.group" title="${mini?'展开工作台 · ':''}${name}推荐">${ic(id,17)}<b>${name}</b></button>${ts.length?`<button class="fold" data-a="m.fold">${ts.length} 轨 ${ic(folded?'chevron-right':'chevron-down',13)}</button>${mini?'':btn('m.browse','plus','继续添加'+name+'采样','groupPlus',15)}<div class="spacer"></div>${toggles(ctrl)}${fader(ctrl,true)}<button class="bounceGroup" data-a="groupMenu" data-drag="group" title="按住拖出本组原件 · 点击查看更多">${ic('grip-vertical',13)} 拖出</button>`:`<button class="emptyDrop" data-a="m.browse">${ic('plus',14)} 添加${name}采样</button>`}</div>${ts.length&&!folded?groupGrips(name)+ts.map(trackRow).join(''):''}</div>`
}
// Reconcile by UID. Replacing the entire rack drops range pointer capture,
// interrupts native drags and rebuilds every repeated waveform.
function reconcileRack(changed=[]){
 if(typeof document==='undefined'||!mixerVisible()||!mix.list.length)return false
 const rack=$('#rack'),tpl=document.createElement?.('template')
 if(!rack||!tpl?.content||rack.classList.contains('is-empty')||rack.classList.contains('mini-empty')||!$('.dropRow',rack))return false
 const dirty=new Set(changed.map(t=>t.uid)),previous=rack.scrollTop
 let before=$('.dropRow',rack)
 for(const g of Object.keys(groups).reverse()){
  const ts=mix.list.filter(t=>t.group===g)
  let group=$('.group[data-g="'+g+'"]',rack)
  if(mini&&!ts.length){group?.remove();continue}
  const folded=!!(ts.length&&collapsed[g])
  if(!group||group.classList.contains('populated')!==!!ts.length||group.classList.contains('folded')!==folded){
   tpl.innerHTML=groupMarkup(g,ts)
   const fresh=tpl.content.firstElementChild
   if(group)group.replaceWith(fresh);else rack.insertBefore(fresh,before)
   group=fresh;fillRanges(group);setupGroupResize(group)
  }else if(ts.length){
   const label=$('.fold',group)?.firstChild
   if(label&&label.nodeValue!==ts.length+' 轨 ')label.nodeValue=ts.length+' 轨 '
   if(!folded){
    const keep=new Set(ts.map(t=>t.uid)),rows=new Map()
    for(const row of $$('.track',group)){
     const uid=row.dataset.uid
     if(!keep.has(uid))row.remove()
     else rows.set(uid,row)
    }
    // Removing stale rows first avoids relocating a focused adjacent row.
    let next=null
    for(let i=ts.length-1;i>=0;i--){
     const t=ts[i];let row=rows.get(t.uid)
     if(!row){
      tpl.innerHTML=trackRow(t);row=tpl.content.firstElementChild
      group.insertBefore(row,next);fillRanges(row)
     }else{
      if(dirty.has(t.uid))patchTrack(row,t)
      if(row.nextElementSibling!==next)group.insertBefore(row,next)
     }
     next=row
    }
   }
  }
  before=group
 }
 rack.scrollTop=previous;schedulePlayheadMetrics();updateMixStateUI()
 if(!mini&&typeof drawAudition==='function')drawAudition()
 return true
}
function updateBounceUI(){
 const bounce=$('#bounce');if(!bounce)return
 const count=mix.list.length,originals=sourcePaths().length,shifted=mix.list.filter(t=>t.pitch).length,wait=mix.list.some(t=>t.pending)
 const sig=[count,originals,shifted,wait?1:0,busyExport?1:0,rendered.length,lastLabel,exportKey].join('|')
 if(sig===bounceSig&&bounce.childElementCount)return
 bounceSig=sig
 bounce.classList.toggle('has-processed',!busyExport&&rendered.length>0)
 bounce.innerHTML=dropTools(wait)
}
function updateRackBarMeta(){
 refreshTrackDialog()
 $('#studio')?.classList?.toggle('playing',!!playing)
 if($('#rackCount'))$('#rackCount').textContent=mix.list.length+' / '+MAX_TRACKS+' 轨'
 const bar=$('#rackBar');if(!bar)return
 const playBtn=$('[data-a="m.play"]',bar)
 if(playBtn){
  playBtn.disabled=mustWait()
  const pKey=playing?'1':'0'
  if(playBtn.dataset.p!==pKey){
   for(const block of $$('#rack .block'))block.title=block.dataset.copy?copyHint():blockHint()
   for(const tape of $$('#rack .tape[data-a="m.cue"]'))tape.title=tapeHint(true)
   playBtn.dataset.p=pKey
   playBtn.innerHTML=ic(playing?'pause':'play',16,true)
   playBtn.title=playing?'暂停组合':'播放组合 · 空格'
   playBtn.setAttribute('aria-label',playBtn.title)
  }
 }
 const canBack=mini?remoteBack:historyStack.length,canRedo=mini?remoteRedo:future.length
 const u=$('[data-a="m.undo"]',bar);if(u)u.disabled=!canBack
 const r=$('[data-a="m.redo"]',bar);if(r)r.disabled=!canRedo
 const cl=$('[data-a="m.clear"]',bar);if(cl)cl.disabled=!mix.list.length
}
function updateTransportUI(){
 trackCount=mix.list.length;counter()
 if(mixerVisible()&&$('#rackBar')){
  updateRackBarMeta();updateBounceUI();mixTick()
  if(typeof refreshFxPanel==='function')refreshFxPanel()
  if(!mini&&typeof drawAudition==='function')drawAudition()
 }
 broadcastMix()
}
function updateToggles(root,state){
 const set=(button,cls,on)=>{
  if(!button||button.classList.contains(cls)===on)return
  button.classList.toggle(cls,on);button.setAttribute('aria-pressed',on)
 }
 set($('[data-a="m.mute"]',root),'muted',!!state.mute)
 set($('[data-a="m.solo"]',root),'solo',!!state.solo)
}
function updateFader(root,gain,group=false){
 const input=$('[data-param="gain"]',root)
 if(!input||+input.value===gain||input.draggingGain)return
 input.value=gain;rangeFill(input)
 input.closest('.slider').title=(group?'分组':'')+'音量 '+Math.round(gain*100)+'%'
}
function updateMixStateUI(){
 trackCount=mix.list.length;counter()
 if(mixerVisible()&&$('#rack')){
  const rack=$('#rack')
  for(const gEl of $$('.group.populated[data-g]',rack)){
   const ctrl=gState(gEl.dataset.g),head=$('.groupTitle',gEl);if(!head)continue
   updateToggles(head,ctrl)
   updateFader(head,ctrl.gain,true)
  }
  const byUid=new Map(mix.list.map(t=>[t.uid,t]))
  for(const row of $$('.track[data-uid]',rack)){
   const t=byUid.get(row.dataset.uid);if(!t)continue
   row.classList.toggle('dim',!active(t))
   updateToggles(row,t)
   updateFader(row,t.gain)
  }
  updateRackBarMeta();updateBounceUI()
  if(typeof refreshSuggestions==='function')refreshSuggestions()
  if(typeof refreshFxPanel==='function')refreshFxPanel()
 }
 broadcastMix()
}
function updateTrackRow(t){
 trackCount=mix.list.length;counter()
 if(!mixerVisible()||!$('#rack')){broadcastMix();return}
 const row=$('#rack .track[data-uid="'+t.uid+'"]')
 if(row&&typeof document.createElement==='function'){patchTrack(row,t);schedulePlayheadMetrics()}
 updateRackBarMeta();updateBounceUI()
 if(typeof refreshSuggestions==='function')refreshSuggestions()
 if(typeof refreshFxPanel==='function')refreshFxPanel()
 if(!mini&&typeof drawAudition==='function')drawAudition()
 broadcastMix()
}
function studioDraw(){
 refreshTrackDialog()
 if(typeof refreshFxPanel==='function')refreshFxPanel()
 if(!mixerVisible()||!$('#rackBar'))return
 if(mini)$('#tPitch')?.oninput?.()
 if($('#rackCount'))$('#rackCount').textContent=mix.list.length+' / '+MAX_TRACKS+' 轨'
 if(typeof refreshSuggestions==='function')refreshSuggestions()
 const canBack=mini?remoteBack:historyStack.length,canRedo=mini?remoteRedo:future.length
 $('#rackBar').innerHTML=`<div class="rackBar">${btn('m.play',playing?'pause':'play',playing?'暂停组合':'播放组合 · 空格','playmain',16,true,mustWait()?'disabled':'')}${btn('m.stop','square','停止并回到开头','',14,true)}<div class="rTempo" title="目标速度 20–400 BPM"><input type="number" min="20" max="400" step="any" value="${mix.tempo}" id="mixBpm"> BPM</div><select id="bars" aria-label="组合小节数">${selectOpts(Object.fromEntries(Array.from({length:16},(_,i)=>[i+1,(i+1)+' 小节'])),mix.bars)}</select><b id="barNow">01.1</b>${mini?clipModeMarkup():''}<div class="spacer"></div><button class="pickAudio" data-a="chooseFiles" title="选择本地音频文件，可多选" aria-label="添加本地音频文件">${ic('file-audio',16)}<span>添加文件</span></button>${btn('m.undo','undo-2','撤销','',16,false,canBack?'':'disabled')}${btn('m.redo','redo-2','重做','',16,false,canRedo?'':'disabled')}${btn('m.clear','trash-2','清空工作台','',16,false,mix.list.length?'':'disabled')}</div><div class="ruler" data-a="m.seek" title="按住拖动播放头，松开定位 · Shift 微调 · 拖入采样放在此处" style="--ticks:${mix.bars}">${Array.from({length:mix.bars},(_,i)=>`<span>${i+1}</span>`).join('')}<i></i></div>`
 let rack=$('#rack'),prev=rack.scrollTop,html=''
 rack.style?.setProperty?.('--bars',mix.bars)
 rack.classList.toggle('is-empty',!mini&&!mix.list.length)
 rack.classList.toggle('mini-empty',mini&&!mix.list.length)
 for(const g of Object.keys(groups))html+=groupMarkup(g,mix.list.filter(t=>t.group===g))
 if(mini||mix.list.length)html+=`<button class="dropRow" data-a="${mini?'full':'browseAll'}">${ic('layers',18)}${mini?'拖入音频，或展开工作台选择推荐':'浏览采样库 · 拖到波形上指定落点'}</button>`
 rack.innerHTML=html
 updateClipModeUI()
 if(typeof document.createElement==='function')for(const group of $$('.group.populated:not(.folded)',rack))setupGroupResize(group)
 rack.scrollTop=prev;bounceSig=''
 $('#studio')?.classList?.toggle('playing',!!playing)
 if(typeof document.createElement!=='function'){
  const byUid=new Map(mix.list.map(t=>[t.uid,t])),toPaint=[]
  for(const div of $$('.track',rack)){
   const t=byUid.get(div.dataset.uid);if(!t||t.steps||!t.wave?.length)continue
   for(const w of $$('.block .wave',div)){w.title=w.parentElement.title;toPaint.push([w,clipWave(t)])}
  }
  if(toPaint.length)paintBatch(toPaint)
 }
 fillRanges(rack);updateBounceUI();schedulePlayheadMetrics()
 if(!mini&&typeof drawAudition==='function')drawAudition()
}
const seqPresets=[
 ['四踩',[1,0,0,0,1,0,0,0,1,0,0,0,1,0,0,0]],
 ['军鼓',[0,0,0,0,1,0,0,0,0,0,0,0,1,0,0,0]],
 ['八分镲',[1,0,.65,0,1,0,.65,0,1,0,.65,0,1,0,.65,0]],
 ['切分',[1,0,0,.4,0,0,.65,0,1,0,.65,0,0,.65,0,.4]],
 ['清空',Array(16).fill(0)]
]
const seqLevels=[.4,.65,1]
function stepEditorMarkup(){
 let pads=Array.from({length:4},(_,beat)=>`<div class="seq-beat">${Array.from({length:4},(_,pos)=>`<button type="button" class="seq-pad" data-step="${beat*4+pos}"><span>${1+beat*4+pos}</span></button>`).join('')}</div>`).join('')
 return `<div class="seq-editor">
  <label class="seq-top"><b>16 步音序器</b><small id="seqCount"></small><input type="checkbox" id="seqEnabled" aria-label="启用 16 步音序器" aria-controls="seqBody"></label>
  <div id="seqBody" hidden>
   <div class="seq-presets" role="group" aria-label="节奏预设">${seqPresets.map(([title],index)=>`<button type="button" data-seq-preset="${index}">${title}</button>`).join('')}</div>
   <div id="seqGrid" role="group" aria-label="16 步节奏，每组一拍">${pads}</div>
   <div class="seq-bottom"><div class="seq-levels" role="group" aria-label="写入力度">力度 ${seqLevels.map((value,i)=>`<button type="button" data-level="${value}" title="力度 ${Math.round(value*100)}%">${['轻','中','重'][i]}</button>`).join('')}</div><small>点击开关 · 右键清除</small></div>
  </div>
 </div>`
}
// Keep the same form and step nodes as renders complete or fail in either window.
function refreshTrackDialog(){
 if(!seqGridEl?.isConnected)return
 const root=$('#modal'),t=mix.list.find(x=>x.uid===root.dataset.uid)
 if(!t){dismiss();return toast('这条轨道已被移除',true)}
 const warning=$('#trackError'),single=$('[data-a="m.single"],[data-a="m.retry"]',root)
 const action=t.error?'m.retry':'m.single'
 if(single.dataset.a!==action){
  single.dataset.a=action;single.title=''
  single.innerHTML=t.error?ic('refresh-cw',16)+'重试':ic('file-audio',16)+'导出同步单轨'
  if(!t.error)seqEnabledEl.dispatchEvent(new Event('change'))
 }
 warning.textContent=t.error||'';warning.hidden=!t.error;warning.classList.toggle('warning',!!t.error)
 single.disabled=seqGridEl.submitting||t.pending||!t.error&&(busyExport||!t.render)
 seqOffsetEl.max=mixLen()-.01
 seqOffsetEl.oninput?.()
}
function initStepEditor(t){
 const root=$('.seq-editor'),toggle=$('#seqEnabled'),grid=$('#seqGrid'),pads=$$('.seq-pad',grid),single=$('[data-a="m.single"],[data-a="m.retry"]',$('#modal'))
 seqGridEl=grid;seqEnabledEl=toggle;seqOffsetEl=$('#offset')
 const readout=document.createElement('small')
 readout.id='beatRead';seqOffsetEl.after(readout)
 seqOffsetEl.oninput=()=>{
  const at=seqOffsetEl.value===''&&!seqOffsetEl.validity.badInput?0:seqOffsetEl.valueAsNumber
  readout.textContent=at>=0&&at<mixLen()?beatLabel(at):'超出组合范围'
 }
 const preset=({snare:1,clap:1,hat:2,perc:3})[t.category]??0
 let draft=[...(t.steps||seqPresets[preset][1])],level=1
 toggle.checked=!!t.steps
 function refresh(){
  const enabled=toggle.checked
  $('#seqBody').hidden=!enabled;$('#interval').disabled=enabled;$('#repeatHelp').hidden=enabled
  $('#seqCount').textContent=enabled?draft.filter(Boolean).length+' 音 · 每小节循环':'每拍 4 格 · 可设置力度'
  if(single?.dataset.a==='m.single'){
   single.lastChild.textContent=enabled?'应用并导出步进单轨':'导出同步单轨'
   single.title=enabled?'应用设置并导出整个组合时长的步进轨道':'应用速度、声像和音量，保留同步后素材的时长，不加入偏移和重复'
  }
  for(const b of $$('[data-level]',root))b.setAttribute('aria-pressed',Number(b.dataset.level)===level)
  for(const b of $$('[data-seq-preset]',root))b.setAttribute('aria-pressed',seqPresets[b.dataset.seqPreset][1].every((v,i)=>v===draft[i]))
  pads.forEach((b,i)=>{
   const velocity=draft[i],pct=Math.round(velocity*100)
   b.setAttribute('aria-pressed',!!velocity);b.style.setProperty('--seq-v',pct+'%')
   b.title='第 '+(i+1)+' 步 · '+(velocity?'力度 '+pct+'%':'关闭');b.setAttribute('aria-label',b.title)
  })
 }
 toggle.addEventListener('change',refresh)
 root.addEventListener('click',e=>{
  const b=e.target.closest('button');if(!b)return
  if(b.hasAttribute('data-seq-preset'))draft=[...seqPresets[b.dataset.seqPreset][1]]
  if(b.hasAttribute('data-level'))level=+b.dataset.level
  if(b.hasAttribute('data-step')){const i=+b.dataset.step;draft[i]=draft[i]===level?0:level}
  refresh()
 })
 grid.addEventListener('contextmenu',e=>{
  const b=e.target.closest('[data-step]');if(!b)return
  e.preventDefault();draft[b.dataset.step]=0;refresh()
 })
 grid.addEventListener('keydown',e=>{
  if(!['ArrowLeft','ArrowRight','ArrowUp','ArrowDown','Delete','Backspace'].includes(e.key))return
  e.preventDefault();const i=+e.target.dataset.step
  if(e.key==='ArrowLeft'||e.key==='ArrowRight')return pads[(i+(e.key==='ArrowLeft'?15:1))%16].focus()
  draft[i]=e.key==='ArrowUp'?seqLevels.find(v=>v>draft[i])??1:e.key==='ArrowDown'?seqLevels.findLast(v=>v<draft[i])??0:0
  refresh()
 })
 // Send one peer command, so mini-window edits are rendered before the export.
 single?.addEventListener('click',e=>{
  e.stopPropagation()
  if(single.dataset.a==='m.retry')return command('retry',{uid:t.uid}).catch(fail)
  Promise.resolve(saveTrack(true)).catch(fail)
 })
 root.getSteps=()=>toggle.checked?[...draft]:null
 refresh()
}
function configureTrack(t){
 const base=trackParams(t)
 const d=`<b class="filetitle">${E(t.name)}</b><p id="trackError" hidden></p><div class="pitchRow"><label for="tPitch">变调 <strong id="pitchRead"></strong></label><div class="pitchButtons"><button data-tune="-1" aria-label="降低半音">−</button><input type="number" id="tPitch" aria-label="变调半音数" min="-12" max="12" step="1" value="${t.pitch||0}"><button data-tune="1" aria-label="升高半音">+</button><button data-tune="0">原调</button></div></div>${stepEditorMarkup()}<div class="fields" id="trackForm"><label>类型<select id="tKind">${selectOpts({loop:'循环 · 跟随 BPM',shot:'单次 · 原速'},t.kind)}</select></label><label>分组<select id="tGroup">${selectOpts(Object.fromEntries(Object.entries(groups).map(([k,a])=>[k,a[0]])),t.group)}</select></label><label>对齐 BPM<input id="tBpm" type="number" min="20" max="400" step="any" value="${t.source??''}" placeholder="留空则原速"></label><div class="bpmAdjust">${txtBtn('half','','÷ 2')+txtBtn('double','','× 2')}</div><label>起始偏移 (拍)<input id="offset" type="number" min="0" step=".25" max="${mixLen()-.01}" value="${t.offset}"></label><label>重复间隔 (拍)<input id="interval" type="number" min="0" step=".25" value="${t.repeat??''}" placeholder="自动"></label><label class="full">声像　<span id="panText">${panName(t.pan)}</span><input type="range" id="pan" min="-1" max="1" step=".01" value="${t.pan}"></label></div><small id="repeatHelp">循环默认按同步后的长度重复，单次默认只播放一次。间隔为 0 只播放一次，设为 1 可每拍触发。</small>`
 modal('轨道设置',d,(t.error?txtBtn('m.retry','refresh-cw','重试'):txtBtn('m.single','file-audio','导出同步单轨','',busyExport||t.pending?'disabled':''))+txtBtn('dismiss','','取消')+txtBtn('saveTrack','check','应用','primary'),552);$('#modal').dataset.uid=t.uid;fillRanges($('#modal'));initStepEditor(t)
 $('#modal').trackBase=base;refreshTrackDialog()
 const field=$('#tPitch'),renderPitch=()=>{
  const n=field.valueAsNumber,track=mix.list.find(x=>x.uid===t.uid)||t
  $('#pitchRead').textContent=Number.isInteger(n)&&Math.abs(n)<=12?(pitchText(track,n)||'原调')+(n?'':' · 0 半音'):'请输入 −12 到 +12 的整数'
 }
 field.oninput=renderPitch;renderPitch()
 for(const b of $$('[data-tune]'))b.onclick=()=>{const inc=+b.dataset.tune;field.value=inc?clamp(Math.round(+field.value)+inc,-12,12):0;renderPitch()}
}
const panName=v=>v===0?'居中':(v>0?'右 ':'左 ')+Math.round(Math.abs(v)*100)
function trackConflict(grid,{error,conflicts}){
 // Keep the original baseline for unchanged fields. Only a second explicit
 // submission may replace the exact conflicting values the user was warned of.
 if(conflicts){
  grid.confirmed={...grid.confirmed,...conflicts}
  const apply=$('[data-a="saveTrack"]',$('#modal'))
  apply.lastChild.textContent='确认覆盖';apply.title=error
 }
 toast(error,true)
}
async function submitMiniTrack(grid,v){
 const root=$('#modal'),main=$('.dialog-main',root),apply=$('[data-a="saveTrack"]',root)
 const requestId=crypto.randomUUID()
 grid.submitting=main.inert=apply.disabled=true;refreshTrackDialog()
 let reply,timer
 try{
  const result=await new Promise((resolve,reject)=>{
   reply=({data:d})=>{if(d.event==='peer'&&d.data?.op==='trackReady'&&d.data.id===requestId)resolve(d.data)}
   timer=setTimeout(()=>reject(Error('主窗口尚未确认设置，请核对后重试。')),8000)
   host.addEventListener('message',reply)
   command('params',{...v,requestId}).catch(reject)
  })
  if(!grid.isConnected)return
  if(result.error)return trackConflict(grid,result)
  dismiss()
 }finally{
  clearTimeout(timer);host.removeEventListener('message',reply)
  if(grid.isConnected){grid.submitting=main.inert=apply.disabled=false;refreshTrackDialog()}
 }
}
function saveTrack(exportAfter=false){
 const uid=$('#modal').dataset.uid,t=mix.list.find(x=>x.uid===uid)
 if(!t){dismiss();return toast('这条轨道已被移除',true)}
 const steps=$('.seq-editor').getSteps(),bpm=$('#tBpm'),start=$('#offset'),period=$('#interval')
 const source=bpm.value!==''?+bpm.value:null,offset=start.value===''?0:+start.value
 const base=$('#modal').trackBase,repeat=steps?base.repeat:period.value!==''?+period.value:null
 const invalid=(el,message)=>{el.focus();toast(message,true)}
 // A partially typed number (e.g. "-" or "1e") also reads back as ''.
 if(bpm.validity.badInput||source!==null&&!(source>=20&&source<=400))return invalid(bpm,'原始速度需要在 20–400 BPM 之间')
 if(start.validity.badInput||!Number.isFinite(offset)||offset<0||offset>=mixLen())return invalid(start,'起始偏移需要为 0 至小于 '+mixLen()+' 拍的数值')
 if(!steps&&(period.validity.badInput||repeat!=null&&(!Number.isFinite(repeat)||(repeat!==0&&(repeat<.25||repeat>128)))))return invalid(period,'重复间隔可为 0 或 0.25–128 拍')
 if(steps&&!hasEvents({steps,offset}))return toast('请在组合时长内点亮至少一格，或关闭音序器',true)
 const pitch=$('#tPitch').valueAsNumber
 if(!Number.isInteger(pitch)||Math.abs(pitch)>12)return invalid($('#tPitch'),'变调范围为 −12 至 +12 个半音，请输入整数')
 const params={kind:$('#tKind').value,source,pitch,group:$('#tGroup').value,offset,repeat,pan:+$('#pan').value,steps}
 for(const key of Object.keys(params))if(sameParam(base[key],params[key]))delete params[key]
 const grid=seqGridEl
 if(grid.submitting)return
 const v={uid,params,base:{...base,...grid.confirmed},exportAfter}
 const checked=checkTrackParams(t,v)
 if(checked.error)return trackConflict(grid,checked)
 if(mini&&host&&Object.keys(params).length)return submitMiniTrack(grid,v)
 dismiss()
 if(!Object.keys(params).length)return exportAfter?command('export',{uid}):undefined
 return command('params',v)
}
