'use strict'
// node tests/test_deck.cjs [web-folder]
// Standalone variant of test_preview_timing.cjs's in-memory fixture.
// No user files, app process, remote requests or audio device are used.
const vm=require('node:vm'),fs=require('node:fs'),path=require('node:path')
const base=path.resolve(process.argv[2]||path.join(__dirname,'../web'))
const sources={}
for(const file of ['common','library','studio','audition','recommendations','main']){
  const name=file+'.js'
  sources[name]=fs.readFileSync(path.join(base,name),'utf8').replaceAll('\r\n','\n')
}
function fixture(){
  const files=sources,elements=new Map(),events=new Map(),calls=[],audio=[],voices=[],starts=[],errors=[],holds=new Map()
  function get(x){
    if(!elements.has(x))elements.set(x,{
      id:x.slice(1),hidden:true,isConnected:true,dataset:{},scrollTop:0,classList:{toggle(){},add(){},remove(){},contains(){return false}},attrs:{},
      style:{setProperty(k,v){this[k]=v}},querySelector:get,querySelectorAll(){return []},
      setAttribute(k,v){this.attrs[k]=v},hasAttribute(k){return k in this.attrs},removeAttribute(k){delete this.attrs[k]},
      replaceChildren(){},addEventListener(){},matches(){return false},closest(){return null},scrollIntoView(){},
    })
    return elements.get(x)
  }
  function hold(op){
    let release,reject
    const wait=new Promise((r,j)=>{release=r;reject=j}),gate={wait,release,reject,opened:false}
    if(!holds.has(op))holds.set(op,[])
    holds.get(op).push(gate);return gate
  }
  function waitFor(op,otherwise){
    const gate=holds.get(op)?.shift()
    if(!gate)return Promise.resolve(otherwise)
    gate.opened=true;return gate.wait
  }
  const rpc=async(op,args={})=>{
    calls.push({op,...args})
    const normal=op==='audio'?{path:args.path+'.v1',beats:16,duration:8,peak:.1}:op==='query'?{items:[],total:0}:true
    return waitFor(op,normal)
  }
  class Audio{
    paused=true;ended=false;position=0;duration=NaN
    get currentTime(){return this.position}
    set currentTime(t){this.position=t;if(t<this.duration)this.ended=false}
    constructor(){audio.push(this)}
    async play(){
      this.paused=false;this.ended=false;this.onplay?.()
      if(!Number.isFinite(this.duration)){
        this.duration=await waitFor('metadata',8);this.onloadedmetadata?.()
      }
      await waitFor('play',true)
    }
    pause(){this.paused=true;this.onpause?.()}
    removeAttribute(k){delete this[k]}
    load(){}
    finish(){this.currentTime=this.duration;this.ended=true;this.paused=true;this.onended?.()}
  }
  function node(){
    const param=()=>({value:1,setValueAtTime(v){this.value=v},setTargetAtTime(v){this.value=v},cancelScheduledValues(){}})
    return {gain:param(),pan:param(),connect(next){return next},disconnect(){this.disconnected=true}}
  }
  class AudioContext{
    sampleRate=44100;currentTime=5;destination=node()
    resume(){starts.push('resume');return waitFor('resume',true)}
    createGain(){return node()}
    createWaveShaper(){return node()}
    createStereoPanner(){return node()}
    createBufferSource(){
      const n={...node(),start(when,offset,length){voices.push({when,offset,length,buffer:this.buffer.name,node:this})},stop(when){this.stopTime=when??0}}
      return n
    }
    decodeAudioData(){calls.push({op:'decode'});return waitFor('decode',pcm('decoded'))}
  }
  const document=get('document');document.body=get('body');document.activeElement=document.body
  document.addEventListener=(key,fn)=>{if(!events.has(key))events.set(key,[]);events.get(key).push(fn)}
  const sandbox={document,location:{search:''},window:{addEventListener(){}},Audio,AudioContext,AbortController,
    fakeRPC:rpc,fakeFailure:e=>errors.push(String(e)),fakePCM:pcm,TextEncoder,btoa,
    setTimeout:()=>1,setInterval:()=>1,clearTimeout(){},clearInterval(){},
    fetch:async(url,{signal})=>{calls.push({op:'fetch',url,signal});return waitFor('fetch',{ok:true,arrayBuffer:async()=>new ArrayBuffer(0)})}
  }
  const ctx=vm.createContext(sandbox),run=(s,filename='scenario')=>vm.runInContext(s,ctx,{filename})
  for(const [name,src] of Object.entries(files)){
    const code=name==='main.js'?src.replace(/boot\(\)\.catch\(fail\)\s*$/,''):src
    run(code,name)
  }
  run([
    'ic=()=>"";rpc=fakeRPC;fail=fakeFailure;media=p=>p;toast=()=>{};overlayKey=()=>false',
    'deck=()=>syncPlay();head=nav=renderRows=studioOptions=studioDraw=recommendations=()=>{}',
    'drawAudition=updateTransportUI=mixTick=broadcastMix=()=>{}',
    'function sample(id,over={}){return {id,path:"mock/"+id,name:"clip "+id,state:1,kind:"loop",bpm:110,duration:8,...over}}',
    'function track(){const t={...sample(90),uid:"t",render:{path:"t-v1",beats:16,peak:.1},offset:0,gain:.5,pan:0,group:"drums"};mix.list=[t];buffers.set(t.render.path,fakePCM("t-v1"));return t}',
    'function enterCards(){navigate("studio");ghosts=[sample(1),sample(2),sample(3,{pitch:2})]}',
    'function card(index,a="recAudition"){const row={isConnected:true,dataset:{r:index,id:String(ghosts[index].id)}};return action({dataset:{a},closest(s){return s===".rec"?row:null},getBoundingClientRect(){return {left:0,width:100}}},{clientX:75})}',
    'function bare(a){return action({dataset:{a},closest(){return null}},{})}',
    'rows.set(0,sample(1));rows.set(1,sample(2));total=2'
  ].join('\n'))
  function key(key,repeat=false){
    const ev={key,repeat,target:document.body,preventDefault(){this.prevented=true}}
    for(const fn of events.get('keydown'))fn(ev)
    return !!ev.prevented
  }
  const read=expr=>JSON.parse(run('JSON.stringify('+expr+')'))
  const surface=()=>[get('#elapsed').textContent,get('.masterWave').style['--time'],get('.row.cur .wave').style['--time']]
  const played=()=>calls.filter(r=>r.op==='played').map(r=>r.clip)
  return {run,hold,key,read,surface,calls,audio,voices,starts,played,errors,get,
    count:op=>calls.filter(x=>x.op===op).length,
    state:()=>read('[current?.id,!!isPlaying(),loadingAudio,player instanceof DeckBuffer,player?.currentTime]')}
}
function pcm(name){return {name,length:44100*8,numberOfChannels:1,duration:8,sampleRate:44100}}

const assert=require('node:assert/strict')
function wavFixture(f){
  f.run(`
    prefs.sync=false;prefs.repeat=false;music().state='running'
    function wav(id,extra={}){return sample(id,{path:'mock/'+id+'.WAV',size:76,channels:1,...extra})}
    function raw(id,at=null,extra={}){return listen(wav(id,extra),-1,at)}
    function header(){
      const bytes=new ArrayBuffer(76),v=new DataView(bytes)
      v.setUint32(0,0x52494646);v.setUint32(4,68,true);v.setUint32(8,0x57415645)
      v.setUint32(12,0x666d7420);v.setUint32(16,16,true);v.setUint16(20,1,true)
      v.setUint16(22,1,true);v.setUint32(24,44100,true);v.setUint32(28,88200,true)
      v.setUint16(32,2,true);v.setUint16(34,16,true);v.setUint32(36,0x64617461);v.setUint32(40,32,true)
      return bytes
    }
    let makeData=header,version='v1',length=76,ok=true,reads=[],cancelBody=0
    const holdFetch=fetch
    fetch=async(url,opts)=>{
      reads.push(opts.method||'GET')
      const res=await holdFetch(url,opts)
      return res.headers?res:{ok,headers:{get:k=>k==='X-Sonora-Version'?version:k==='Content-Length'?String(length):null},
        body:{cancel:async()=>{cancelBody++}},arrayBuffer:async()=>makeData()}
    }
  `)
}

const cases=[],test=(name,fn)=>cases.push({name,fn}),eq=assert.deepEqual
const tick=()=>new Promise(resolve=>setImmediate(resolve))
async function pause(f,expr='raw(1,.25)'){
  await f.run(expr);await f.run('bare("toggle")');assert.ok(f.run('player instanceof DeckBuffer && player.paused'))
  f.run('music().state="suspended"')
}
async function failedWake(f,expr='bare("toggle")',err=Error('context cannot resume')){
  const gate=f.hold('resume'),p=f.run(expr);assert.ok(gate.opened);gate.reject(err);return p
}
for(const [kind,cmd] of [['WAV','raw(1)'],['HTML','listen(sample(1))']]){
  test(kind+' rapid mixed row, space and deck actions keep one active source',async f=>{
    for(let i=0;i<42;i++){
      if(i%3===0)await f.run(cmd)
      if(i%3===1)await f.run('bare("toggle")')
      if(i%3===2){assert.ok(f.key(' '));await tick()}
      const live=!(i%2)
      assert.ok(f.key(' ',true));await tick()
      eq(f.state(),[1,live,false,kind==='WAV',0]);eq(f.played().length,1+Math.floor(i/2))
      eq(f.audio.filter(a=>!a.paused).length+f.voices.filter(v=>!v.node.disconnected).length,Number(live))
    }
    eq(f.count('audio'),0);eq(f.count('decode'),kind==='WAV'?1:0)
  })
  test(kind+' natural finish, ArrowLeft while stopped and Space restart at the new point',async f=>{
    await f.run(cmd);if(kind==='WAV')f.voices[0].node.onended();else f.audio[0].finish()
    eq(f.state(),[1,false,false,kind==='WAV',8]);assert.ok(f.key('ArrowLeft'));eq(f.run('player.currentTime'),7.2)
    f.key(' ');await tick();eq(f.state(),[1,true,false,kind==='WAV',7.2]);eq(f.played(),[1,1])
  })
  test(kind+' Space cancels the first pending read; the next row starts normally',async f=>{
    const gate=f.hold(kind==='WAV'?'fetch':'metadata'),old=f.run(cmd);await tick();assert.ok(gate.opened)
    f.key(' ');await tick();eq(f.state(),[1,false,false,false,null]);await f.run('raw(2,.375)')
    gate.reject(Error('obsolete read'));await old;eq(f.state(),[2,true,false,true,3]);eq(f.played(),[2]);eq(f.count('audio'),0)
  })
}
test('cancel a replay HEAD and discard its stale success',async f=>{
  await f.run('raw(1)');f.voices[0].node.onended();const h=f.hold('fetch'),req=f.run('bare("toggle")');await tick()
  assert.ok(h.opened);await f.run('bare("toggle")');await f.run('raw(1,.375)');h.release({});await req
  eq(f.state(),[1,true,false,true,3]);eq(f.read('reads'),['GET','HEAD','HEAD']);eq(f.played(),[1,1]);eq(f.count('decode'),1)
})
test('suspended context resumes from the last keyboard seek, not stale pause time',async f=>{
  await pause(f);const h=f.hold('resume'),p=f.run('bare("toggle")');f.key('ArrowRight');f.key('ArrowRight');f.run('music().state="running"');h.release();await p
  eq(f.state().slice(0,4),[1,true,false,true]);eq(Math.round(f.run('player.currentTime')*100),360);eq(f.played(),[1,1]);eq(f.audio.length,0)
})
for(const fail of [false,true])for(const op of ['cancel','switch','follow'])test('stale '+(fail?'rejected':'resolved')+' resume after '+op,async f=>{
  await pause(f);const h=f.hold('resume'),old=f.run('bare("toggle")');assert.ok(h.opened)
  f.run('music().state="running"')
  if(op==='cancel')await f.run('bare("toggle")')
  if(op==='switch')await f.run('raw(2,.5)')
  if(op==='follow')await f.run('enterCards();ghosts[0]=wav(1);card(0)')
  if(fail)h.reject(Error('stale wake'));else h.release();await old
  eq(f.audio.length,0);eq(f.played(),op==='switch'?[1,2]:[1]);eq(f.run('loadingAudio'),false)
  eq(f.read('[!!isPlaying(),playing,auditionId()]'),[op==='switch',op==='follow',op==='follow'?1:null])
})
for(const how of ['global','row','space','drag','keyboard','AbortError'])test('resume failure transfers '+how+' intent to native once',async f=>{
  await pause(f);const old=f.run('player'),h=f.hold('resume')
  const p=how==='space'?(f.key(' '),null):f.run(how==='drag'?'raw(1,.375)':how==='row'?'raw(1)':'bare("toggle")')
  assert.ok(h.opened);if(how==='keyboard')f.key('ArrowRight')
  const err=Error('cannot resume');if(how==='AbortError')err.name='AbortError'
  h.reject(err);await p;await tick()
  eq(f.state(),[1,true,false,false,how==='drag'?3:how==='keyboard'?2.8:2]);eq(f.played(),[1,1]);eq(f.audio.length,1)
  eq([f.run('audioPath'),f.audio[0].src,old.level.disconnected,old.buffer],['mock/1.WAV','mock/1.WAV',true,null]);eq(f.count('audio'),0)
})
test('a short one-shot continues at its true pause point after fallback',async f=>{
  f.hold('decode').release({...pcm('shot'),duration:.5});await pause(f,'raw(1,.25,{kind:"shot",duration:.5}).then(()=>{music().currentTime+=.125})')
  eq(f.run('player.currentTime'),.125);f.hold('metadata').release(.5);await failedWake(f);eq(f.state(),[1,true,false,false,.125]);eq(f.played(),[1,1])
})
test('rendered pitch playback preserves path, loop and volume across fallback',async f=>{
  const path='tuned-v1.wav';f.hold('audio').release({path,frames:8*44100,duration:8});await pause(f,'prefs.vol=.31;prefs.repeat=true;raw(1,.5,{pitch:4})')
  await failedWake(f);eq(f.read('[audioPath,player.src,player.loop,player.volume]'),[path,path,true,.31]);eq(f.state(),[1,true,false,false,4]);eq(f.count('audio'),1)
})
for(const op of ['newSeek','cancel','switch','follow'])test('pending fallback metadata loses to '+op,async f=>{
  await pause(f);const h=f.hold('metadata'),p=failedWake(f).catch(e=>e);await tick();assert.ok(h.opened)
  f.run('music().state="running"')
  if(op==='newSeek')await f.run('raw(1,.75)')
  if(op==='cancel')await f.run('bare("toggle")')
  if(op==='switch')await f.run('raw(2,.125)')
  if(op==='follow')await f.run('enterCards();ghosts[0]=wav(1);card(0)')
  h.release(8);eq(await p,undefined);eq(f.played(),op==='switch'?[1,2]:op==='newSeek'?[1,1]:[1]);eq(f.run('loadingAudio'),false)
  if(op==='newSeek')eq(f.state(),[1,true,false,false,6]);else assert.ok(f.audio[0].paused)
  if(op==='switch')eq(f.state(),[2,true,false,true,1]);if(op==='follow')eq(f.read('[playing,auditionId()]'),[true,1])
})
test('failure of the native retry is reported once and adds no false history',async f=>{
  await pause(f);const gate=f.hold('play'),old=failedWake(f).catch(e=>e.message);await tick();assert.ok(gate.opened)
  f.audio[0].paused=true;gate.reject(Error('native failed'));eq(await old,'native failed');eq(f.played(),[1]);eq(f.run('loadingAudio'),false)
  await f.run('raw(2)');eq(f.played(),[1,2])
})
for(const op of ['cancel','switch','error','same'])test('follow monitor pending then '+op+' preserves selected card and history',async f=>{
  f.run('enterCards();ghosts=[wav(1),wav(2)]');await f.run('card(0,"recListen")')
  const gate=f.hold('audio'),p=f.run('card(0)').catch(e=>e.message);assert.ok(gate.opened);eq(f.run('isPlaying()'),false)
  if(op==='switch')await f.run('card(1,"recListen")')
  if(op==='same')await f.run('card(0,"recListen")')
  if(op==='cancel')await f.run('card(0)')
  if(op==='error')gate.reject(Error('monitor failed'));else gate.release({path:'old.wav'})
  eq(await p,op==='error'?'monitor failed':undefined);eq(f.run('auditionId()'),null)
  eq(f.run('current.id'),op==='switch'?2:1);eq(f.played(),op==='switch'?[1,2]:op==='same'?[1,1]:[1]);eq(f.count('cancelListen'),op==='error'?0:1)
})
async function main(){
  let passed=0
  for(const {name,fn} of cases){
    try{const f=fixture();wavFixture(f);await fn(f);await tick();eq(f.errors,[]);passed++;console.log('PASS',name)}
    catch(e){console.error('FAIL',name,e.stack);process.exitCode=1}
  }
  console.log('Deck',passed,'/',cases.length)
}
main().catch(e=>{console.error(e);process.exitCode=1})
