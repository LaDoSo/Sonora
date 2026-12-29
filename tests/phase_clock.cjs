'use strict'
// Silent VM with a frame clock, bounded fake audio and injected render gates.
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),assert=require('node:assert/strict')
const hz=44100,frames=s=>Math.round(s*hz),drain=()=>new Promise(r=>setImmediate(r))
function fixture(web){
 let now=0,sequence=0,timerId=0
 const gates=[],timers=new Map(),voices=[],requests=[],clips=new Map(),notices=[],meters=[],mediaBodies=new Map()
 function timer(fn,ms,repeat=false){
  const delay=Math.max(1,Math.ceil(ms*hz/1000)),id=++timerId
  timers.set(id,{id,fn,delay,repeat,due:now+delay});return id
 }
 function expire(){for(const s of voices)if(s.stopAt<=now)s.onended?.()}
 async function tickTo(frame){
  assert(Number.isSafeInteger(frame)&&frame>=now,'clock must advance monotonically')
  await drain()
  for(;;){
   const next=[...timers.values()].filter(t=>t.due<=frame).sort((a,b)=>a.due-b.due||a.id-b.id)[0]
   if(!next)break
   now=next.due;expire();if(next.repeat)next.due+=next.delay;else timers.delete(next.id)
   next.fn();await drain()
  }
  now=frame;expire();await drain()
 }
 class Param{
  constructor(value=1){this.v=value;this.ops=[]}
  at(f){
   let v=this.v,t=0,q=null
   const targetAt=frame=>q?q.value+(v-q.value)*Math.exp((t-frame)/q.tau):v
   for(const op of this.ops){
    if(op.f>f)return op.type==='linear'&&op.f>t?v+(op.value-v)*(f-t)/(op.f-t):targetAt(f)
    v=op.type==='target'?targetAt(op.f):op.value;t=op.f;q=op.type==='target'?op:null
   }
   return targetAt(f)
  }
  get value(){return this.at(now)}
  set value(v){this.v=v}
  cancelScheduledValues(t){this.ops=this.ops.filter(o=>o.f<frames(t));return this}
  write(type,value,t,tau){assert(Number.isFinite(t)&&Number.isFinite(value));this.ops.push({type,value,f:frames(t),...(tau?{tau:tau*hz}:{})});this.ops.sort((a,b)=>a.f-b.f);return this}
  setValueAtTime(v,t){return this.write('set',v,t)}
  linearRampToValueAtTime(v,t){return this.write('linear',v,t)}
  setTargetAtTime(v,t,tau){return this.write('target',v,t,tau)}
 }
 class Node{
  connect(other){this.to=other;return other}
  disconnect(){this.off=now}
 }
 class Source extends Node{
  start(at=0,offset=0,duration=this.buffer.duration-offset){
   this.when=frames(at);this.assignedAt=now;this.offset=frames(offset);this.length=frames(duration);this.stopAt=this.when+this.length
   this.id=this.buffer.id;this.bpm=this.buffer.bpm;voices.push(this)
   assert(this.offset>=0&&this.length>0&&this.length+this.offset<=this.buffer.length)
  }
  stop(t=0){this.stopAt=t?frames(t):now}
 }
 class AudioContext{
  constructor(){this.sampleRate=hz;this.destination=new Node()}
  get currentTime(){return now/hz}
  createGain(){return Object.assign(new Node(),{gain:new Param()})}
  createWaveShaper(){return new Node()}
  createStereoPanner(){return Object.assign(new Node(),{pan:new Param(0)})}
  createBufferSource(){return new Source()}
  async decodeAudioData(key){assert(mediaBodies.has(key));return mediaBodies.get(key)}
  async resume(){if(this.resumeWait)await this.resumeWait}
 }
 function clip(id,extras={}){
  const c={id,path:'virtual/'+id+'.wav',name:'fixture '+id,kind:'loop',bpm:120,duration:2,beats:4,peak:.05,state:1,category:'other',...extras}
  clips.set(c.path,c);return c
 }
 function hold(id,bpm=null){
  let release
  const wait=new Promise(r=>{release=r}),g={id,bpm,wait,release,waiting:false}
  gates.push(g);return g
 }
 async function rpc(op,args){
  if(op==='headroom'){
   meters.push(args);const peak=args.tracks.reduce((acc,t)=>acc+t.gain*JSON.parse(t.path).peak,0)
   return {output_gain:Math.min(1,.8/peak),peak}
  }
  if(op!=='audio')return true
  const c=clips.get(args.path);assert(c,'unknown synthetic sample')
  const {id,peak}=c,bpm=args.bpm,n=requests.length,g=gates.find(g=>!g.waiting&&g.id===id&&(!g.bpm||g.bpm===bpm))
  requests.push({id,bpm,f:now})
  if(g){g.waiting=true;await g.wait}
  const key=JSON.stringify({id,bpm,n,peak}),length=c.frames??(c.kind==='loop'?Math.round(c.beats*hz*60/bpm):frames(c.duration))
  const data={id,bpm,length,duration:length/hz,numberOfChannels:2,getChannelData:()=>new Float32Array(length).fill(peak)}
  mediaBodies.set(key,data)
  return {path:key,peak,duration:data.duration,frames:length,beats:c.kind==='loop'?c.beats:0}
 }
 const noop=()=>{},sandbox=vm.createContext({
  AbortController,structuredClone,AudioContext,rpc,crypto:{randomUUID:()=>String(++sequence)},
  media:key=>key,fetch:async(key,{signal})=>({ok:!signal.aborted&&mediaBodies.has(key),arrayBuffer:async()=>key}),
  setTimeout:(fn,ms)=>timer(fn,ms),setInterval:(fn,ms)=>timer(fn,ms,true),clearTimeout:id=>timers.delete(id),clearInterval:id=>timers.delete(id),
  performance:{now:()=>now*1000/hz},mini:false,view:'none',player:null,MAX_TRACKS:32,groupOf:()=> 'other',groups:{other:['other']},
  sameTune:(a,b)=>a.path===b.path&&(a.pitch||0)===(b.pitch||0),clamp:v=>Math.min(1,Math.max(0,v)),trackCount:0,counter:noop,save:noop,
  recommendations:noop,toast:m=>notices.push(m),fail:e=>{throw e},$:()=>null,$$:()=>[],console
 })
 const run=code=>vm.runInContext(code,sandbox)
 for(const fn of ['studio.js','audition.js','fx.js'])vm.runInContext(fs.readFileSync(path.join(web,fn),'utf8'),sandbox,{filename:fn})
 const add=(...list)=>sandbox.addClips(list),cmd=(op,v={})=>sandbox.command(op,v),track=id=>run('mix.list').find(t=>t.id===id)
 const state=()=>({frame:now,tempo:run('mix.tempo'),playing:run('playing'),resume:!!run('resumeAfterRender?.()'),position:run('playhead()'),origin:frames(run('beginTime')),
  ids:Array.from(run('mix.list'),t=>t.id),pending:Array.from(run('mix.list').filter(t=>t.pending),t=>t.id),connected:Array.from(run('mix.list').filter(t=>run('faders').has(t.uid)),t=>t.id),nodes:run('nodes.size')})
 const events=id=>voices.filter(s=>s.id===id),summary=v=>({id:v.id,bpm:v.bpm,assignedAt:v.assignedAt,when:v.when,offset:v.offset,length:v.length,stop:v.stopAt})
 return {run,cmd,add,clip,hold,state,track,tickTo,events,summary,requests,notices,meters,voices,sandbox,
  get now(){return now},get origin(){return frames(run('beginTime'))},get connected(){return run('faders')},get output(){return run('output').gain},
  tick:ms=>tickTo(now+Math.ceil(ms*hz/1000)),fader:id=>run('faders').get(track(id).uid)}
}
module.exports={fixture,hz,frames,drain}
