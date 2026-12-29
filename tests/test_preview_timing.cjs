'use strict'
// Deterministic audio start, selection and seek races in a fresh VM per case.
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
    paused=true;ended=false;currentTime=0;duration=NaN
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
  function key(key){
    const ev={key,target:document.body,preventDefault(){this.prevented=true}}
    for(const fn of events.get('keydown'))fn(ev)
    return !!ev.prevented
  }
  const read=expr=>JSON.parse(run('JSON.stringify('+expr+')'))
  const surface=()=>[get('#elapsed').textContent,get('.masterWave').style['--time'],get('.row.cur .wave').style['--time']]
  const played=()=>calls.filter(r=>r.op==='played').map(r=>r.clip)
  return {run,hold,key,read,surface,calls,audio,voices,starts,played,errors,get}
}
function pcm(name){return {name,length:44100*8,numberOfChannels:1,duration:8,sampleRate:44100}}

const assert=require('node:assert/strict')
const all=[],test=(name,fn,before)=>all.push({name,fn,before})
const tick=()=>new Promise(resolve=>setImmediate(resolve)),round=x=>Math.round(x*10000)/10000
const seen=(f,op)=>f.calls.filter(q=>q.op===op)
function state(f){return f.read('[view,current?.id,!!isPlaying(),playing,auditionId(),previewUid,loadingAudio]')}
function progress(f){const [s,...waves]=f.surface();return [s,...waves.map(w=>round(parseFloat(w)))]}
const eq=assert.deepEqual
const expectedDiff=(before,after)=>({before,after})

test('paused ArrowRight twice redraws elapsed time and both cursors',async f=>{
  await f.run('listen(sample(1),0,.25)');await f.run('bare("toggle")');f.run('animLoop()')
  eq(progress(f),['0:02',25,25]);const handled=[f.key('ArrowRight'),f.key('ArrowRight')]
  f.run('animLoop()');eq(round(f.run('player.currentTime')),3.6);eq(f.played(),[1]);eq(f.run('player.paused'),true)
  return [progress(f),handled]
},expectedDiff([['0:02',25,25],[false,false]],[['0:03',45,45],[true,true]]))

test('newer keyboard seek during play startup survives sync switch',async f=>{
  const start=f.hold('play'),first=f.run('listen(sample(1),0,.25)');await tick();assert.ok(start.opened)
  f.key('ArrowRight');eq(round(f.run('player.currentTime')),2.8)
  const render=f.hold('audio');await f.run('bare("sync")');assert.ok(render.opened)
  render.release({path:'tempo.v1'});await tick();start.release();await first
  eq(f.played(),[1]);eq(f.run('audioPath'),'tempo.v1');return round(f.run('player.currentTime'))
},expectedDiff(2,2.8))

for(const via of ['track','follow'])test('latest seek wins during AudioContext.resume for '+via,async f=>{
  const gate=f.hold('resume'),first=f.run(via==='track'?'enterCards();track();command("play")':'enterCards();card(0)')
  await tick();assert.ok(gate.opened);await f.run('command("seek",{p:.25})');await f.run('command("seek",{p:.625})')
  eq(f.run('pausedBeat'),10);gate.release();await first;eq(f.run('playing'),true);eq(f.played(),[])
  return [f.run('pausedBeat'),f.voices[0].offset,f.starts.length]
},expectedDiff([0,0,1],[10,5,1]))

for(const via of ['track','follow'])test('second play cancels pending AudioContext.resume for '+via,async f=>{
  const g=f.hold('resume'),first=f.run(via==='track'?'enterCards();track();command("play")':'enterCards();card(0)')
  await tick();assert.ok(g.opened);const second=f.run('command("play")');g.release();await Promise.all([first,second])
  const result=[f.run('playing'),f.starts.length,f.voices.length]
  await f.run('command("stop")');eq(f.run('playing'),false);return result
},expectedDiff([true,2,1],[false,1,0]))

test('stale wake failure after newer solo is silent',async f=>{
  const gate=f.hold('resume'),old=f.run('enterCards();track();command("play")');await f.run('card(0,"recListen")')
  gate.reject(Error('obsolete wake'));const [x]=await Promise.allSettled([old])
  eq(state(f),['studio',1,true,false,null,'',false]);eq(f.played(),[1]);return x.status
},expectedDiff('rejected','fulfilled'))

test('active wake failure remains visible and retry works',async f=>{
  const gate=f.hold('resume'),req=f.run('enterCards();track();command("play")');gate.reject(Error('wake failed'))
  await assert.rejects(req,/wake failed/);await f.run('command("play")');eq(f.starts.length,2);eq(f.run('playing'),true)
})

test('two seeks during sync share one render and keep last position',async f=>{
  const r=f.hold('audio'),first=f.run('prefs.sync=true;listen(sample(1),0,.25)');await f.run('listen(current,0,.7)');await f.run('listen(current,0,0)')
  r.release({path:'one.v1'});await first;eq([f.run('player.currentTime'),seen(f,'audio').length,seen(f,'cancelListen').length,f.played()],[0,1,0,[1]])
})

test('library inspect is cancelled on entry into studio',async f=>{
  const g=f.hold('inspect'),old=f.run('listen(sample(1,{state:0}))');f.run('enterCards()');g.release({state:1});await old
  eq(f.audio.length,0);eq(f.played(),[]);eq(seen(f,'cancelListen').map(q=>q.listenGen),[1]);eq(state(f),['studio',1,false,false,null,'',false])
})

test('same-card solo pending then beat audition discards late render',async f=>{
  const g=f.hold('audio'),old=f.run('enterCards();card(2,"recListen")');await f.run('card(2)')
  g.release({path:'stale.v1'});await old;eq(f.audio.length,0);eq(f.played(),[]);eq(seen(f,'cancelListen').map(q=>q.listenGen),[1])
  eq(state(f),['studio',3,false,true,3,'',false])
})

test('same-card twice during follow then stale reply is a no-op',async f=>{
  const g=f.hold('audio'),old=f.run('enterCards();card(2)');await f.run('card(2)');g.release({path:'stale.v1'});await old
  eq([f.voices.length,seen(f,'fetch').length,seen(f,'cancelListen').length,f.played()],[0,0,1,[]]);eq(state(f),['studio',3,false,false,null,'',false])
})

test('pending follow decode loses to same-card solo seek',async f=>{
  const g=f.hold('decode'),old=f.run('enterCards();card(0)');await tick();assert.ok(g.opened)
  await f.run('card(0,"recSeek")');g.release(pcm('late'));await old
  eq(state(f),['studio',1,true,false,null,'',false]);eq([f.voices.length,f.run('player.currentTime'),f.played(),seen(f,'fetch')[0].signal.aborted],[0,6,[1],true])
})

test('pending follow resume loses to new library solo',async f=>{
  const g=f.hold('resume'),old=f.run('enterCards();card(0)');await tick();assert.ok(g.opened)
  await f.run('navigate("all")');await f.run('listen(sample(2))');g.release();await old
  eq(state(f),['all',2,true,false,null,'',false]);eq(f.voices.length,0);eq(f.played(),[2])
})

test('pending track preview loses to solo and new track preview',async f=>{
  const g=f.hold('resume'),old=f.run('enterCards();track();command("preview",{uid:"t"})');assert.ok(g.opened)
  await f.run('card(1,"recListen")');await f.run('command("preview",{uid:"t",p:.25})');g.release();await old
  eq(state(f),['studio',2,false,false,null,'t',false]);eq(f.voices.map(v=>v.offset),[2]);eq(f.played(),[2])
})

test('stop cancels pending mix even when a newer wake completes first',async f=>{
  const a=f.hold('resume'),b=f.hold('resume'),first=f.run('enterCards();track();command("play")');await f.run('command("stop")')
  const next=f.run('command("play")');b.release();await next;a.release();await first
  eq([f.run('playing'),f.voices.length,f.starts.length],[true,1,2]);await f.run('command("stop")');eq(f.run('nodes.size'),0)
})

test('two rapid track clicks cancel while waking',async f=>{
  const a=f.hold('resume'),first=f.run('enterCards();track();command("preview",{uid:"t"})');await f.run('command("preview",{uid:"t"})');a.release();await first
  eq([f.voices.length,f.run('previewUid')],[0,''])
})

test('pending follow loses to card list replacement',async f=>{
  const g=f.hold('audio'),old=f.run('enterCards();card(1)');f.run('stopCards()');g.release({path:'late'});await old
  eq([f.run('ghosts.length'),seen(f,'cancelListen').length,seen(f,'fetch').length,f.voices.length],[0,1,0,0])
})

test('late rejected original cannot request fallback or history',async f=>{
  const h=f.hold('play'),first=f.run('listen(sample(1))');await tick();assert.ok(h.opened)
  await f.run('listen(sample(2))');h.reject(Error('replaced'));await first
  eq([seen(f,'audio').length,f.played(),f.run('current.id')],[0,[2],2])
})

test('history only after success, pause keeps position, replay restarts',async f=>{
  const g=f.hold('play'),first=f.run('listen(sample(1),0,.25)');await tick();eq(f.played(),[])
  g.release();await first;await f.run('bare("toggle")');eq(f.run('player.currentTime'),2)
  await f.run('bare("mute")');await f.run('bare("repeat")');eq(f.read('[player.volume,player.loop]'),[0,true]);await f.run('bare("mute")')
  await f.run('bare("repeat")');await f.run('bare("toggle")');eq(f.read('[player.currentTime,player.volume]'),[2,.72])
  f.audio[0].finish();await f.run('bare("toggle")');eq(f.read('[player.currentTime,player.loop]'),[0,false]);eq(f.played(),[1,1,1]);eq(f.audio.length,1)
})

test('only last of 30 rapid solo requests plays when released in reverse',async f=>{
  const gates=Array.from({length:30},()=>f.hold('audio'))
  const requests=gates.map((_,i)=>f.run('prefs.sync=true;listen(sample('+(i+1)+'))'))
  for(let i=gates.length-1;i>=0;--i){gates[i].release({path:'r'+(i+1)});await requests[i]}
  eq([f.run('audioPath'),f.audio.length,seen(f,'cancelListen').length,f.played()],['r30',1,29,[30]])
})

test('shared render retains other consumer on individual abort',async f=>{
  const fetch=f.hold('fetch');const one=f.run('const firstReader=new AbortController();readRender("v1",firstReader.signal)')
  const two=f.run('const secondReader=new AbortController();readRender("v1",secondReader.signal)')
  f.run('firstReader.abort()');eq(await one,undefined);eq(seen(f,'fetch')[0].signal.aborted,false)
  fetch.release({ok:true,arrayBuffer:async()=>new ArrayBuffer(0)})
  const data=await two;assert.equal(f.run('readRender("v1")'),data);eq([seen(f,'fetch').length,seen(f,'decode').length],[1,1])
})

// The real preview transport with controlled response, decoder and resume timing.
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

test('raw WAV first decode, pause, resume, seek and natural end',async f=>{
  wavFixture(f);await f.run('prefs.vol=.4;raw(1,.25)')
  eq(f.read('[player instanceof DeckBuffer,player.volume,player.loop,player.currentTime]'),[true,.4,false,2])
  f.run('music().currentTime+=1');await f.run('raw(1)');f.run('music().currentTime+=4')
  eq(f.read('[player.paused,player.currentTime]'),[true,3]);await f.run('raw(1)')
  const late=f.voices[1].node.onended
  await f.run('raw(1,.75)');late();eq(f.voices.map(x=>x.offset),[2,3,6]);eq(f.read('[player.currentTime,!!isPlaying()]'),[6,true])
  f.voices[2].node.onended();eq(f.read('[player.currentTime,player.paused,player.ended]'),[8,true,true])
  await f.run('raw(1)');eq(f.voices[3].offset,0);eq(f.played(),[1,1,1]);eq(f.read('reads'),['GET','HEAD'])
  eq([f.audio.length,seen(f,'decode').length],[0,1])
})

test('raw WAV loop toggles retain position, mute does not stop time',async f=>{
  wavFixture(f);await f.run('prefs.repeat=true;raw(1,.875)');f.run('music().currentTime+=2')
  eq(f.read('[player.loop,player.currentTime]'),[true,1]);f.run('prefs.vol=0;prefs.repeat=false;changePrefs();music().currentTime+=.25')
  eq(f.read('[player.volume,player.loop,player.currentTime,!!isPlaying()]'),[0,false,1.25,true]);eq(f.voices[0].node.loop,false)
  f.run('prefs.repeat=true;changePrefs();music().currentTime+=8');eq(f.run('player.currentTime'),1.25)
  const level=f.run('player.level');f.run('stopPlayer()');eq([level.disconnected,f.voices[0].node.disconnected],[true,true])
})

for(const mode of ['first','playing','paused','loading','waking','native'])test('right edge stays stopped until Play from '+mode,async f=>{
  wavFixture(f);let pending,gate;const call=mode==='native'?'listen(sample(1),-1,1)':'raw(1,1)'
  if(mode==='playing'||mode==='paused')await f.run('raw(1)')
  if(mode==='paused')await f.run('raw(1)')
  if(mode==='waking'||mode==='loading'){
    f.run('music().state="suspended"');gate=f.hold(mode==='waking'?'resume':'decode');pending=f.run('raw(1)');await tick();assert.ok(gate.opened)
  }
  await f.run(call);if(gate){gate.release(mode==='loading'?pcm('late'):true);await pending}
  eq(f.read('[!!isPlaying(),loadingAudio,player.currentTime]'),[false,false,8]);const already=mode==='playing'||mode==='paused'?1:0
  eq([f.voices.length,f.played().length],[already,already]);await f.run(mode==='native'?'listen(sample(1))':'raw(1)')
  eq(f.read('[!!isPlaying(),player.currentTime]'),[true,0]);eq(f.played().length,already+1)
})

test('right edge wraps a loop and still triggers a short attack',async f=>{
  wavFixture(f);await f.run('prefs.repeat=true;raw(1,1)');const gate=f.hold('decode');gate.release({...pcm('shot'),duration:.35})
  await f.run('prefs.repeat=false;raw(2,1,{kind:"shot",duration:.35})');eq(f.voices.map(v=>v.offset),[0,0]);eq(f.played(),[1,2])
})

for(const op of ['fetch','decode','resume'])test('late '+op+' cannot replace a newer raw WAV',async f=>{
  wavFixture(f);f.run('music().state="suspended"');const gate=f.hold(op),old=f.run('raw(1)');await tick();assert.ok(gate.opened)
  await f.run('music().state="running";raw(2,.375)');gate.release(op==='decode'?pcm('stale'):true);await old
  eq([f.voices.length,f.audio.length,f.voices[0].offset],[1,0,3]);eq(f.played(),[2]);eq(f.read('[current.id,!!isPlaying(),loadingAudio]'),[2,true,false]);if(op!=='resume')eq(seen(f,'fetch')[0].signal.aborted,true)
})

test('a second click cancels a pending read without falling through to audio',async f=>{
  wavFixture(f);const gate=f.hold('fetch'),old=f.run('raw(1)');await tick();await f.run('raw(1)');gate.reject(new Error('obsolete'));await old
  eq([f.voices.length,f.audio.length,seen(f,'audio').length,f.played()],[0,0,0,[]]);eq(f.read('[player,loadingAudio]'),[null,false])
})

test('a later seek during raw decode wins, including a seek to zero',async f=>{
  wavFixture(f);const gate=f.hold('decode'),first=f.run('raw(1,.375)');await tick();await f.run('raw(1,.625)');await f.run('raw(1,0)')
  gate.release(pcm('decoded'));await first;eq(f.voices.map(x=>x.offset),[0]);eq(f.played(),[1]);eq(f.run('loadingAudio'),false)
})

test('revalidate the original before a cache hit and replace it on version change',async f=>{
  wavFixture(f);await f.run('raw(1)');await f.run('stopPlayer();raw(1)');const g=f.hold('decode');g.release(pcm('replacement'))
  await f.run('stopPlayer();version="v2";raw(1)');await f.run('stopPlayer();raw(1)')
  eq(f.read('reads'),['GET','HEAD','HEAD','GET','HEAD']);eq(f.voices.map(v=>v.buffer),['decoded','decoded','replacement','replacement'])
  eq(seen(f,'decode').length,2);eq(f.played(),[1,1,1,1])
})

test('a HEAD response arriving after cancellation cannot overwrite a fresh version',async f=>{
  wavFixture(f);await f.run('raw(1)');const g=f.hold('fetch'),old=f.run('stopPlayer();raw(1)');await tick();assert.ok(g.opened)
  const decoded=f.hold('decode');decoded.release(pcm('replacement'));await f.run('stopPlayer();version="v2";raw(1)')
  g.release({ok:true,headers:{get:()=> 'v1'}});await old;await f.run('stopPlayer();raw(1)')
  eq(f.voices.map(v=>v.buffer),['decoded','replacement','replacement']);eq(f.read('reads'),['GET','HEAD','HEAD','GET','HEAD'])
})

test('no version means no PCM reuse, missing original cannot replay a cached one',async f=>{
  wavFixture(f);await f.run('version=null;raw(1)');await f.run('stopPlayer();raw(1)');await f.run('version="v1";raw(2)');await f.run('stopPlayer();ok=false;raw(2)')
  eq(f.read('reads'),['GET','GET','GET','HEAD']);eq([f.audio.length,f.voices.length],[1,3]);eq(f.run('player instanceof Audio'),true)
  await f.run('stopPlayer();ok=true;raw(2)');eq(f.read('reads.at(-1)'),'GET')
})

test('raw WAV cache retains at most 24 recently used entries',async f=>{
  wavFixture(f);for(let i=1;i<=24;i++){
    f.hold('decode').release({...pcm('short'),length:44100,duration:1});await f.run('raw('+i+')')
  }
  await f.run('raw(1)');await f.run('raw(25)');await f.run('raw(2)');await f.run('raw(1)')
  eq(f.read('reads.slice(-4)'),['HEAD','GET','GET','HEAD']);eq(seen(f,'decode').length,26)
})

test('raw WAV cache also evicts by the decoded PCM byte budget',async f=>{
  wavFixture(f);for(let i=1;i<=6;i++){
    f.hold('decode').release({...pcm('stereo'),numberOfChannels:2,length:1024*1024,duration:16,sampleRate:65536});await f.run('raw('+i+')')
  }
  await f.run('raw(3)');await f.run('raw(1)');eq(f.read('reads.slice(-2)'),['HEAD','GET']);eq(seen(f,'decode').length,7)
})

test('recheck RIFF boundaries and type even when the index says short WAV',async f=>{
  wavFixture(f)
  for(const [i,bad] of [
    'v.setUint32(0,0)','v.setUint32(4,50,true)','v.setUint32(8,0)','v.setUint16(20,7,true)',
    'v.setUint16(22,3,true)','v.setUint32(24,0,true)','v.setUint16(32,8,true)','v.setUint16(34,5,true)',
    'v.setUint32(40,113,true)','v.setUint32(40,0,true)','v.setUint32(40,31,true)',
    'v.setUint32(40,12,true);v.setUint32(56,0x64617461);v.setUint32(60,12,true)'
  ].entries()){
    await f.run('makeData=()=>{const b=header(),v=new DataView(b);'+bad+';return b};raw('+(i+1)+')')
  }
  await f.run('length=7*1024*1024;raw(15)');await f.run('length=170;raw(16)')
  eq([f.audio.length,f.voices.length,seen(f,'decode').length,f.run('cancelBody')],[14,0,0,1])
})

test('large, compressed, unindexed and multichannel sources stay on native playback',async f=>{
  wavFixture(f)
  for(const [i,mod] of [{size:4194305},{size:0},{path:'test.mp3'},{duration:16.01},{duration:0},{channels:3},{channels:0}].entries())await f.run('raw('+(i+1)+',null,'+JSON.stringify(mod)+')')
  eq([f.audio.length,seen(f,'fetch').length,f.voices.length],[7,0,0])
})

test('a decode failure, excessive duration or failed context resume falls back to native first',async f=>{
  wavFixture(f);const g=f.hold('decode'),a=f.run('raw(1)');await tick();g.reject(Error('unsupported'));await a
  f.hold('decode').release({...pcm('long'),duration:32});await f.run('raw(2)')
  const wake=f.hold('resume'),old=f.run('music().state="suspended";raw(3,.5)');await tick();wake.reject(Error('suspended'));await old
  eq([f.audio.length,seen(f,'audio').length,f.voices.length],[3,0,0]);eq(f.played(),[1,2,3]);eq(f.run('player.currentTime'),4)
})

test('converted and timed versions use the rendered audio cache, never the original',async f=>{
  wavFixture(f);f.hold('audio').release({path:'render.wav',frames:44100*8,duration:8})
  await f.run('raw(1,.5,{pitch:2})');eq(f.run('audioPath'),'render.wav');eq(f.voices[0].offset,4)
  f.hold('audio').release({path:'render.wav',frames:44100*8,duration:8})
  await f.run('stopPlayer();prefs.sync=true;raw(1,.125)');eq(f.voices[1].offset,1)
  eq(f.read('reads'),['GET']);eq([seen(f,'decode').length,seen(f,'audio').length,f.audio.length],[1,2,0]);eq(seen(f,'fetch')[0].url,'render.wav')
})

async function main(){
  let passed=0
  for(const {name,fn,before} of all){
    try{
      const f=fixture(),value=await fn(f);eq(f.errors,[])
      if(before)eq(value,before.after)
      passed++;console.log('PASS',name)
    }catch(e){console.error('FAIL',name,e.stack);process.exitCode=1}
  }
  console.log('Preview timing',passed,'/',all.length)
}
main().catch(error=>{console.error(error);process.exitCode=1})
