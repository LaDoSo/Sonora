'use strict'
// Run node tests/test_import.cjs [web-folder] from the project root.
// A synthetic WebView bridge schedules replies on a virtual timeline. DOM painting,
// the playback device, file I/O for media, and native pickers are held out.
const vm=require('node:vm'),fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict')
const base=path.resolve(process.argv[2]||'web')
const sources={}
for(const file of ['common','library','studio','audition','recommendations','main']){
  const name=file+'.js'
  sources[name]=fs.readFileSync(path.join(base,name),'utf8').replaceAll('\r\n','\n')
}
function fixture({mini=false,delays={},audio={},replies={},failures={},workers=5,picker=[],pickerMs=0}={}){
  const files=sources,elements=new Map(),calls=[],draws=[],toasts=[],voices=[],scans=[],tasks=[],errors=[],loads=Array(workers).fill(0)
  let serial=0,clock=0,active=0,peak=0,receive
  const trace=(key,value)=>({ms:clock,[key]:JSON.parse(JSON.stringify(value))})
  function item(id,extra={}){return {path:'mock/'+id+'.wav',id,name:'clip '+id,state:1,kind:'loop',category:id%2?'kick':'bass',bpm:90+id,duration:8,...extra}}
  const host={
    addEventListener(k,f){if(k==='message')receive=f},
    postMessage(q){
      const meta=q.op==='file'||q.op==='inspect',render=q.op==='audio'
      const id=q.clip??Number(/(\d+)\.wav$/i.exec(q.path||'')?.[1])
      const row={...JSON.parse(JSON.stringify(q)),key:id,start:clock,end:clock};calls.push(row)
      let cost=(meta?delays:audio)[id]||0
      if(meta){
        const slot=loads.indexOf(Math.min(...loads))
        row.end=loads[slot]=Math.max(clock,loads[slot])+cost
        peak=Math.max(peak,++active)
      }else if(render)row.end+=cost;else if(q.op==='$files')row.end+=pickerMs
      const finish=()=>{
        if(meta)active--
        const failure=failures[q.op+':'+id]
        const result=q.op==='$files'?picker:meta?item(id,replies[id]):render?{path:q.path+'@'+q.bpm,beats:16,duration:8,peak:.025}:true
        receive({data:{id:q.id,ok:!failure,result,error:failure}})
      }
      if(row.end>clock)tasks.push({at:row.end,finish});else queueMicrotask(finish)
    }
  }
  function get(x){
    if(!elements.has(x))elements.set(x,{
      id:x.slice(1),hidden:true,isConnected:true,dataset:{},scrollTop:0,classList:{toggle(){},add(){},remove(){},contains(){return false}},attrs:{},
      style:{setProperty(k,v){this[k]=v}},querySelector:get,querySelectorAll(){return []},
      setAttribute(k,v){this.attrs[k]=v},hasAttribute(k){return k in this.attrs},removeAttribute(k){delete this.attrs[k]},
      replaceChildren(){},addEventListener(){},matches(){return false},closest(){return null},scrollIntoView(){},
    })
    return elements.get(x)
  }
  function node(){
    const param=()=>({value:1,setValueAtTime(v){this.value=v},setTargetAtTime(v){this.value=v},cancelScheduledValues(){}})
    return {gain:param(),pan:param(),connect(next){return next},disconnect(){this.disconnected=true}}
  }
  class AudioContext{
    sampleRate=44100;currentTime=5;destination=node()
    resume(){return Promise.resolve()}
    createGain(){return node()}
    createWaveShaper(){return node()}
    createStereoPanner(){return node()}
    createBufferSource(){
      const n={...node(),start(when,offset,length){voices.push({when,offset,length,buffer:this.buffer.name,node:this})},stop(when){this.stopTime=when??0}}
      return n
    }
    decodeAudioData(){return Promise.resolve(pcm('decoded'))}
  }
  const document=get('document');document.body=get('body');document.activeElement=document.body
  class Audio{paused=true;pause(){this.paused=true}}
  const sandbox={document,location:{search:mini?'?mini=1':''},window:{chrome:{webview:host},addEventListener(){}},Audio,AudioContext,AbortController,
    performance:{timeOrigin:1000,now:()=>clock},crypto:{randomUUID:()=>String(++serial)},structuredClone,TextEncoder,btoa,
    fakeDraw:(name,list)=>draws.push(trace(name,list)),fakeToast:(s,err)=>toasts.push(trace('toast',{s,err})),fakeFail:e=>errors.push(String(e)),fakeScan:dirs=>scans.push([...dirs]),
    sample:item,fakePCM:pcm,
    setTimeout:()=>1,setInterval:()=>1,clearTimeout(){},clearInterval(){},
    fetch:async()=>({ok:true,arrayBuffer:async()=>new ArrayBuffer(0)})
  }
  const ctx=vm.createContext(sandbox),run=(s,filename='scenario')=>vm.runInContext(s,ctx,{filename})
  for(const [name,src] of Object.entries(files)){
    const code=name==='main.js'?src.replace(/boot\(\)\.catch\(fail\)\s*$/,''):src
    run(code,name)
  }
  run([
    'let sourceOpens=0;sources=()=>{sourceOpens++};fail=fakeFail;toast=fakeToast;scan=fakeScan;view="studio";ic=()=>""',
    'counter=head=nav=deck=renderRows=studioOptions=recommendations=drawAudition=updateTransportUI=mixTick=()=>{}',
    'const ids=()=>mix.list.map(t=>t.id),status=()=>mix.list.map(t=>[t.id,t.pending,!!t.error]),history=()=>[historyStack.length,future.length]',
    'studioDraw=()=>fakeDraw("draw",status());reconcileRack=()=>{studioDraw();return true};updateTrackRow=()=>fakeDraw("row",status())',
    'function seedTracks(n){for(let i=0;i<n;i++){let t=newTrack(sample(100+i));t.render={path:t.path+"#seed",beats:16,peak:.01};buffers.set(t.render.path,fakePCM(t.render.path));mix.list.push(t)}}',
    'function pickItems(...items){selecting=true;for(const c of items)picks.set(c.id,c)}'
  ].join('\n'))
  const flush=()=>new Promise(resolve=>setImmediate(resolve))
  async function advance(end=Infinity){
    await flush()
    while(tasks.length){
      tasks.sort((a,b)=>a.at-b.at)
      if(tasks[0].at>end)break
      const next=tasks.shift();clock=next.at;next.finish();await flush()
    }
    if(Number.isFinite(end))clock=end
    if(errors.length)throw Error(errors.join())
  }
  function launch(expr){
    const record={done:false}
    Promise.resolve(run(expr)).then(value=>Object.assign(record,{value,done:true,time:clock}),error=>Object.assign(record,{error:error.message,done:true,time:clock}))
    return record
  }
  const read=expr=>JSON.parse(run('JSON.stringify('+expr+')'))
  const ops=op=>calls.filter(c=>c.op===op)
  const meta=()=>calls.filter(c=>['file','inspect'].includes(c.op))
  async function done(expr){const job=launch(expr);await advance();if(!job.done||job.error)throw Error(expr+' '+(job.error||'not settled'));return job}
  return {run,launch,read,done,advance,flush,calls,ops,meta,toasts,draws,scans,voices,errors,peak:()=>peak,now:()=>clock}
}
function pcm(name){return {name,length:44100*8,numberOfChannels:1,duration:8,sampleRate:44100}}
const make=opts=>fixture(opts)
const list=h=>h.read('ids()'),keys=h=>h.meta().map(q=>q.key),tracks=h=>h.ops('audio').map(q=>[q.key,q.bpm])
const state=h=>h.read('[ids(),mix.tempo,...history()]')
const checked=h=>h.read('[[...picks.keys()],selecting,addingPicks]')
const tests=[]
function test(name,fn){tests.push({name,fn})}
const pending='[1,2,3,4].map(i=>sample(i,{state:0}))'

test('disk-first-tempo',async()=>{
 const h=make({delays:{1:70,2:10,3:60},replies:{1:{kind:'shot'},2:{bpm:147},3:{bpm:132}}})
 await h.done('onEvent({event:"drop",paths:["mock/1.wav","mock/2.wav","mock/3.wav"],group:"vocal",startedAt:990})')
 assert.deepEqual(list(h),[1,2,3]);assert.deepEqual(h.read('mix.list.map(t=>t.group)'),['vocal','vocal','vocal'])
 assert.deepEqual(tracks(h),[[1,147],[2,147],[3,147]]);assert.deepEqual(state(h),[[1,2,3],147,1,0])
 await h.done('command("undo")');assert.deepEqual(state(h),[[],120,0,1])
 await h.done('command("redo")');assert.deepEqual(state(h),[[1,2,3],147,1,0])
})
test('disk-invalid-before-tempo',async()=>{
 const h=make({delays:{1:70,2:10,3:60,4:15},failures:{'file:1':'unavailable'},replies:{2:{bpm:999},3:{bpm:147},4:{bpm:91}}})
 await h.done('addClips([1,2,3,4].map(i=>sample(i).path))');assert.deepEqual(state(h),[[2,3,4],147,1,0])
 assert.match(h.toasts.at(-1).toast.s,/1 条读取失败 · unavailable/)
})
test('disk-locked-and-existing-loop',async()=>{
 for(const expr of ['mix.locked=true','seedTracks(1)']){
   const h=make();h.run(expr+';mix.tempo=153')
   await h.done('dropped(["mock/1.wav","mock/2.wav"],"")');assert.equal(h.read('mix.tempo'),153)
   assert.deepEqual(tracks(h),[[1,153],[2,153]])
 }
})
test('manual-tempo-during-metadata',async()=>{
 const h=make({delays:{1:80,2:9}}),job=h.launch('addClips(["mock/1.wav","mock/2.wav"])')
 await h.advance(10);await h.run('command("tempo",{value:160})');await h.advance()
 assert.ok(job.done&&!job.error);assert.deepEqual(state(h),[[1,2],160,2,0]);assert.deepEqual(tracks(h),[[1,160],[2,160]])
 await h.done('command("undo")');assert.deepEqual(state(h),[[],160,1,1])
})
test('inspect-first-tempo-and-invalid-range',async()=>{
 const h=make({delays:{1:70,2:20,3:10,4:9},replies:{1:{bpm:18},2:{bpm:133},3:{bpm:92},4:{kind:'shot'}}})
 await h.done('addClips('+pending+')');assert.deepEqual(state(h),[[1,2,3,4],133,1,0]);assert.deepEqual(keys(h),[1,2,3,4]);assert.ok(h.meta().every(q=>!('listenGen' in q)))
 assert.deepEqual(h.read('mix.list.map(t=>t.group)'),['drums','bass','drums','bass'])
})
test('match-preserves-target-effective-source',async()=>{
 const h=make();h.run('mix.tempo=156;ghosts=[sample(3,{match:1,effectiveBpm:186,pitch:2})]')
 await h.done('addCard(ghosts[0])');assert.deepEqual(state(h),[[3],156,1,0]);assert.deepEqual(h.read('[mix.list[0].source,mix.list[0].pitch]'),[186,2])
})
test('order-and-independent-readers',async()=>{
 const h=make({delays:{1:160,2:8,3:23,4:14}}),job=h.launch('addClips('+pending+')')
 await h.advance(30);assert.deepEqual(state(h),[[],120,0,0]);assert.equal(h.draws.length,0)
 const starts=h.meta().map(q=>q.start);await h.advance();assert.ok(job.done&&!job.error)
 assert.deepEqual(state(h),[[1,2,3,4],91,1,0]);assert.equal(h.ops('save').length,1)
 assert.deepEqual(starts,[0,0,0,8]);assert.equal(h.peak(),3);assert.equal(h.draws[0].ms,160)
})
test('capacity-failure-and-refill',async()=>{
 const h=make({delays:{1:140,2:10,3:25,4:60,5:1},failures:{'inspect:2':'missing'},replies:{3:{state:-1,error:'unsupported'}}})
 h.run('seedTracks(30);pickItems(...[1,2,3,4,5,6].map(i=>sample(i,{state:0})))')
 await h.done('addPicked()');assert.deepEqual(keys(h),[1,2,3,4]);assert.equal(list(h).length,32);assert.deepEqual(list(h).slice(-2),[1,4])
 assert.ok(h.peak()<=2);assert.deepEqual(checked(h),[[2,3,5,6],true,false]);assert.match(h.toasts.at(-1).toast.s,/2 条读取失败 · missing.*2 条未加入/)
 await h.done('command("undo")');assert.equal(list(h).length,30);assert.deepEqual(h.read('history()'),[0,1])
})
test('single-free-slot-no-lookahead',async()=>{
 const h=make({delays:{1:50,2:1,3:10}});h.run('seedTracks(31);pickItems(...'+pending+')')
 await h.done('addPicked()');assert.deepEqual(keys(h),[1]);assert.equal(list(h).at(-1),1);assert.deepEqual(checked(h),[[2,3,4],true,false]);assert.equal(h.peak(),1)
})
test('full-no-request-or-history',async()=>{
 const h=make();h.run('seedTracks(32);pickItems(sample(2,{state:0}))')
 const job=h.launch('addPicked()');await h.advance();assert.match(job.error,/32/);assert.deepEqual(checked(h),[[2],true,false]);assert.deepEqual(keys(h),[]);assert.equal(h.ops('$window').length,0);assert.deepEqual(h.read('history()'),[0,0])
})
test('ready-no-inspect-repeats-retained',async()=>{
 const h=make();await h.done('addClips([sample(2),sample(1),sample(2)])');assert.deepEqual(keys(h),[]);assert.deepEqual(state(h),[[2,1,2],92,1,0]);assert.equal(h.read('new Set(mix.list.map(t=>t.uid)).size'),3)
})
test('first-error-by-input-and-no-history',async()=>{
 const h=make({delays:{1:140,2:10,3:8},failures:{'inspect:1':'A','file:2':'B'},replies:{3:{path:null}}})
 await h.done('addClips([sample(1,{state:0}),"mock/2.wav",sample(3,{state:-1})])');assert.deepEqual(state(h),[[],120,0,0]);assert.deepEqual(tracks(h),[]);assert.equal(h.ops('save').length,0);assert.equal(h.toasts.at(-1).toast.s,'3 条读取失败 · A')
})
test('retry-failed-inspect-without-readding-success',async()=>{
 const failures={'inspect:1':'offline'},h=make({delays:{1:140,2:10},failures})
 h.run('pickItems(sample(1,{state:0}),sample(2,{state:0}))');await h.done('addPicked()');assert.deepEqual(state(h),[[2],92,1,0]);assert.deepEqual(checked(h),[[1],true,false])
 delete failures['inspect:1'];await h.done('addPicked()');assert.deepEqual(state(h),[[2,1],92,2,0]);assert.deepEqual(checked(h),[[],false,false]);assert.deepEqual(keys(h),[1,2,1])
})
test('retry-disk-read-after-failure',async()=>{
 const failures={'file:2':'missing'},h=make({failures})
 await h.done('addClips(["mock/2.wav"])');assert.deepEqual(state(h),[[],120,0,0]);delete failures['file:2']
 await h.done('addClips(["mock/2.wav"])');assert.deepEqual(state(h),[[2],92,1,0]);assert.deepEqual(keys(h),[2,2])
})
test('picked-failed-audio-retimes-and-keeps-check',async()=>{
 const failures={'audio:1':'bad render'},h=make({delays:{1:60,2:8},audio:{1:25,2:3},failures})
 h.run('pickItems(sample(1,{state:0}),sample(2,{state:0}))');await h.done('addPicked()');assert.deepEqual(state(h),[[2],92,1,0]);assert.deepEqual(checked(h),[[1],true,false])
 assert.deepEqual(tracks(h),[[1,91],[2,91],[2,92]]);await h.done('command("undo")');assert.deepEqual(state(h),[[],120,0,1]);delete failures['audio:1']
 await h.done('addPicked()');assert.deepEqual(state(h),[[1],91,1,0]);assert.deepEqual(checked(h),[[],false,false])
})
test('picked-all-fail-preserves-redo',async()=>{
 const h=make({failures:{'audio:1':'A','audio:2':'B'}})
 await h.done('addClips([sample(5)])');await h.done('command("undo")');h.run('pickItems(sample(1,{state:0}),sample(2,{state:0}))');await h.done('addPicked()')
 assert.deepEqual(state(h),[[],120,0,1]);assert.deepEqual(checked(h),[[1,2],true,false]);await h.done('command("redo")');assert.deepEqual(state(h),[[5],95,1,0])
})
test('nonpicked-audio-failure-retries-in-place',async()=>{
 const failures={'audio:2':'bad render'},h=make({failures});h.run('mix.locked=true')
 await h.done('addClips(["mock/1.wav","mock/2.wav"])');assert.deepEqual(h.read('status()'),[[1,false,false],[2,false,true]])
 delete failures['audio:2'];await h.done('command("retry",{uid:mix.list[1].uid})');assert.deepEqual(h.read('status()'),[[1,false,false],[2,false,false]])
 assert.deepEqual(keys(h),[1,2]);assert.deepEqual(tracks(h),[[1,120],[2,120],[2,120]]);assert.deepEqual(h.read('history()'),[1,0])
})
test('reselect-and-double-click-while-pending',async()=>{
 const h=make({delays:{1:75,2:15}});h.run('pickItems(sample(1,{state:0}),sample(2,{state:0}))');const job=h.launch('addPicked()');await h.advance(10)
 h.run('togglePick(sample(1));togglePick(sample(1));togglePick(sample(4))');await h.run('addPicked()');await h.advance()
 assert.ok(job.done&&!job.error);assert.deepEqual(state(h),[[1,2],91,1,0]);assert.deepEqual(checked(h),[[1,4],true,false]);assert.deepEqual(keys(h),[1,2])
})
test('undo-pending-and-queued-metadata',async()=>{
 const h=make({delays:{1:100,2:100,3:100,4:100}}),a=h.launch('addClips('+pending+')'),b=h.launch('addClips([sample(5,{state:0})])')
 await h.advance(5);await h.run('command("undo")');await h.flush();const settled=[a.done,b.done]
 const newer=h.launch('addClips([sample(9)])');await h.advance(8);assert.ok(newer.done&&!newer.error)
 await h.advance();assert.deepEqual(state(h),[[9],99,1,0]);assert.ok(!keys(h).includes(4)&&!keys(h).includes(5));assert.deepEqual(tracks(h),[[9,99]])
 assert.deepEqual(settled,[true,true]);assert.ok(!a.error&&!b.error)
})
test('cancelled-pick-unlocks-before-stale-rpc',async()=>{
 const h=make({delays:{1:120,2:110,3:150,4:170}});h.run('pickItems(...'+pending+')');const job=h.launch('addPicked()');await h.advance(20);await h.run('command("clear")');await h.flush();const at20=checked(h)
 await h.advance();assert.ok(job.done&&!job.error);assert.deepEqual(list(h),[]);assert.deepEqual(tracks(h),[]);assert.deepEqual(at20,[[1,2,3,4],true,false]);assert.deepEqual(h.toasts,[])
})
test('clear-after-commit-late-audio-no-revival',async()=>{
 const h=make({audio:{1:120,2:160}}),job=h.launch('addClips([sample(1),sample(2)])');await h.advance(10);assert.deepEqual(list(h),[1,2])
 await h.run('command("clear")');await h.advance();assert.ok(job.done&&!job.error);assert.deepEqual(list(h),[]);assert.deepEqual(h.read('[buffers.size,renderWaits.size,trackReads.size,playing]'),[0,0,0,false])
})
test('cancellation-allows-fresh-rpc-under-old-load',async()=>{
 const h=make({delays:{1:500,2:500,3:500,4:500,9:6},failures:{'inspect:2':'stale'}}),a=h.launch('addClips('+pending+')')
 await h.advance(15);await h.run('command("undo")');const b=h.launch('addClips([sample(9,{state:0})])');await h.advance(30)
 assert.ok(b.done&&!b.error);assert.deepEqual(state(h),[[9],99,1,0]);await h.advance();assert.ok(a.done&&!a.error);assert.equal(h.toasts.length,0);assert.ok(h.peak()<=4)
})
test('nonretimed-batches-commit-in-order-render-independently',async()=>{
 const h=make({delays:{1:60,2:8,3:2},audio:{1:90,2:15,3:5}});h.run('mix.locked=true')
 const a=h.launch('addClips([sample(1,{state:0}),sample(2,{state:0})])'),b=h.launch('addClips([sample(3,{state:0})])');await h.advance()
 assert.ok(a.done&&b.done&&!a.error&&!b.error&&b.time<a.time);assert.deepEqual(state(h),[[1,2,3],120,2,0]);assert.deepEqual(h.ops('save').map(q=>q.v.list.map(t=>t.id)),[[1,2],[1,2,3]])
 await h.done('command("undo")');assert.deepEqual(state(h),[[1,2],120,1,1]);await h.done('command("undo")');assert.deepEqual(state(h),[[],120,0,2])
})
test('picked-reservation-blocks-queued-until-retime',async()=>{
 const h=make({delays:{1:65,2:8,3:1},audio:{1:35,2:15},failures:{'audio:1':'bad'}})
 const a=h.launch('addClips([sample(1,{state:0}),sample(2,{state:0})],null,false,{picked:true})'),b=h.launch('addClips([sample(3,{state:0})])');await h.advance()
 assert.ok(a.done&&b.done&&!a.error&&!b.error);assert.deepEqual(state(h),[[2,3],92,2,0]);assert.ok(h.meta().find(q=>q.key===3).start>=a.time);assert.deepEqual(tracks(h).at(-1),[3,92])
})
test('mini-forward-and-late-pre-undo-drop',async()=>{
 const mini=make({mini:true}),main=make()
 await mini.done('onEvent({event:"drop",paths:["mock/1.wav","mock/2.wav"],group:"fx",startedAt:1001})')
 const msg=mini.ops('$broadcast')[0].data;assert.deepEqual(msg,{op:'drop',paths:['mock/1.wav','mock/2.wav'],group:'fx',startedAt:1001});assert.deepEqual(keys(mini),[])
 await main.advance(10);await main.run('command("undo")')
 const send=()=>main.done('onEvent({event:"peer",data:'+JSON.stringify(msg)+'})')
 await send();assert.deepEqual(keys(main),[]);msg.startedAt=1011;await send();assert.deepEqual(keys(main),[1,2]);assert.deepEqual(main.read('mix.list.map(t=>t.group)'),['fx','fx']);assert.deepEqual(state(main),[[1,2],91,1,0])
})
test('legacy-window-and-folders',async()=>{
 const h=make();await h.advance(10);await h.run('command("undo")');await h.done('onEvent({event:"drop",paths:["mock/folder","mock/1.wav"],group:"bad"})')
 assert.deepEqual(list(h),[1]);assert.deepEqual(h.read('mix.list.map(t=>t.group)'),['drums']);assert.deepEqual(h.scans,[['mock/folder']])
})
test('mini-library-add-main-authority',async()=>{
 const mini=make({mini:true}),main=make({delays:{1:70,2:20}})
 await mini.done('addClips([sample(1,{state:0}),sample(2,{state:0})],"bass")');assert.deepEqual(keys(mini),[])
 const data=mini.ops('$broadcast')[0].data;assert.equal(data.op,'add');await main.done('onEvent({event:"peer",data:'+JSON.stringify(data)+'})')
 assert.deepEqual(keys(main),[1,2]);assert.deepEqual(state(main),[[1,2],91,1,0]);assert.deepEqual(main.read('mix.list.map(t=>t.group)'),['bass','bass'])
})
test('handoff-after-earlier-file-fails',async()=>{
 const h=make({delays:{1:120,2:8},audio:{3:60},failures:{'file:1':'ignored'}})
 h.run('const card3=sample(3,{match:1,effectiveBpm:186,pitch:2})');const listen=h.launch('auditionClip(card3)');await h.advance(2)
 const add=h.launch('addClips(["mock/1.wav",sample(2,{state:0}),card3])');await h.advance(3);await h.run('command("stop")');await h.advance()
 assert.ok(listen.done&&add.done&&!listen.error&&!add.error);assert.deepEqual(state(h),[[2,3],120,1,0]);assert.deepEqual(tracks(h),[[3,120],[2,120]])
 assert.equal(h.ops('claimListen').length,1);assert.equal(h.read('mix.list[1].source'),186);assert.equal(h.read('playing'),false);assert.equal(h.read('mix.list[1].render.path'),'mock/3.wav@120')
})
test('metadata-reservation-with-32-slots-queued-overflow',async()=>{
 const h=make({delays:{1:60,2:10,3:1},audio:{1:150,2:40}});h.run('seedTracks(30)')
 const a=h.launch('addClips([sample(1,{state:0}),sample(2,{state:0})])'),b=h.launch('addClips([sample(3,{state:0})])');await h.advance()
 assert.ok(a.done&&!a.error);assert.match(b.error,/32/);assert.equal(list(h).length,32);assert.deepEqual(keys(h),[1,2]);assert.deepEqual(h.read('history()'),[1,0])
})
test('picker-result-after-undo-is-ignored',async()=>{
 const h=make({picker:['mock/1.wav','mock/2.wav'],pickerMs:65});const choose='action({dataset:{a:"chooseFiles"},closest(){return null}},{})'
 const old=h.launch(choose);await h.advance(15);await h.run('command("undo")');await h.advance()
 assert.ok(old.done&&!old.error);assert.deepEqual(keys(h),[]);assert.equal(h.read('sourceOpens'),0);await h.done(choose);assert.deepEqual(keys(h),[1,2]);assert.deepEqual(state(h),[[1,2],91,1,0])
})
test('multiple-cancel-bounded-and-stale-rejection-isolated',async()=>{
 const delays=Object.fromEntries(Array.from({length:15},(_,i)=>[i+1,500]))
 const h=make({delays,failures:{'file:1':'old error'}}),jobs=[]
 for(let n=0;n<4;n++){
   const input=Array.from({length:3},(_,i)=>'mock/'+(3*n+1+i)+'.wav')
   jobs.push(h.launch('addClips('+JSON.stringify(input)+')'));await h.advance(n*10+10);await h.run('command("undo")');await h.flush()
 }
 const early=jobs.every(job=>job.done&&!job.error)
 await h.done('addClips(["mock/13.wav","mock/14.wav","mock/15.wav"])')
 assert.deepEqual(list(h),[13,14,15]);assert.ok(h.toasts.every(t=>!t.toast.err));assert.equal(h.read('todo.size'),0)
 assert.ok(early&&h.peak()<=4);assert.equal(h.read('importReads.size'),0)
})
test('preexisting-history-undo-while-import-pending',async()=>{
 const h=make({delays:{1:200,2:100,3:50,4:20}});await h.done('addClips([sample(5)])')
 const pendingAdd=h.launch('addClips('+pending+')');await h.advance(10);await h.run('command("undo")');await h.advance()
 assert.ok(pendingAdd.done&&!pendingAdd.error);assert.deepEqual(state(h),[[],120,0,1]);await h.done('command("redo")');assert.deepEqual(state(h),[[5],95,1,0]);assert.ok(!keys(h).includes(4))
})
async function main(){
 let passed=0;const failed=[]
 for(const {name,fn} of tests){
   try{await fn();passed++;console.log('PASS',name)}
   catch(e){failed.push(name);console.log('FAIL',name,e.stack)}
 }
 console.log(JSON.stringify({total:tests.length,passed,failed,failures:failed.length}))
 if(failed.length)process.exitCode=1
}
main().catch(e=>{console.error(e);process.exitCode=1})
