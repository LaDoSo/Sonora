'use strict'
// Run from the source directory with node tests/test_monitor.cjs [web].
// The host returns a content-specific render key for every request. The
// browser uses real AudioBuffers, gain nodes and time, with silent fixtures.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path')
const {chromium}=require(process.env.PLAYWRIGHT_CORE||'playwright-core')
const web=path.resolve(process.argv[2]||'web'),origin='https://monitor.invalid/'
async function install(){
  window.m={fetches:0,decodes:0,queries:0,aborts:0,calls:[],revision:0,
    clip:(id=1,extra={})=>({name:'test '+id,id,path:'X:/samples/'+id+'.wav',wave:[8,12,8],
      kind:'loop',category:'other',state:1,match:'exact',bpm:120,duration:1,beats:2,...extra}),
    gate(kind){
      const gate=this[kind]={}
      gate.wait=new Promise(ok=>gate.release=ok)
      gate.start=new Promise(ok=>gate.started=ok)
      return gate
    },
    show(clips){ghosts=clips;$('#suggestions').innerHTML=clips.map(recCard).join('');drawAudition()},
    label(){return $('.previewBeat').textContent.trim()}
  }
  rpc=async(op,a={})=>{
    if(op==='audio'){
      m.queries++
      const {path,bpm,kind,source,pitch,fx}=a
      const key=JSON.stringify([path,bpm,kind,source,pitch,fx,m.revision])
      m.calls.push(key)
      if(m.rpcGate){const g=m.rpcGate;delete m.rpcGate;g.started();await g.wait}
      return {path:key,duration:1,frames:44100,peak:.2,beats:2}
    }
    if(op==='headroom')return {output_gain:.7,peak:1.1}
    return true
  }
  recommendations=refreshSuggestions=()=>{}
  $('#library').hidden=true;$('#studio').hidden=false;view='studio';enterStudio()
  const ctx=music();await ctx.resume()
  window.fetch=async(url,{signal})=>{
    m.fetches++;signal.addEventListener('abort',()=>m.aborts++,{once:true})
    if(m.fetchGate){const g=m.fetchGate;delete m.fetchGate;g.started();await g.wait}
    if(m.failFetch){m.failFetch=false;return {ok:false}}
    return {ok:true,arrayBuffer:async()=>new ArrayBuffer(4)}
  }
  ctx.decodeAudioData=async()=>{
    m.decodes++
    if(m.decodeGate){const g=m.decodeGate;delete m.decodeGate;g.started();await g.wait}
    if(m.failDecode){m.failDecode=false;throw Error('invalid PCM')}
    if(m.mockSize)return {length:m.mockSize,numberOfChannels:2}
    return ctx.createBuffer(2,44100,44100)
  }
}
async function main(){
  const source=fs.readFileSync(path.join(web,'main.js'),'utf8')
  assert.ok(source.includes('boot().catch(fail)'))
  const browser=await chromium.launch({channel:'msedge',headless:true,args:[
    '--mute-audio','--autoplay-policy=no-user-gesture-required','--disable-background-networking']})
  const errors=[],failed=[]
  const context=await browser.newContext({viewport:{width:1460,height:900}})
  context.setDefaultTimeout(5000)
  await context.route('**/*',r=>{
    const u=new URL(r.request().url()),file=u.pathname.slice(1)||'index.html'
    if(u.origin+'/'!==origin)return r.abort()
    if(file==='main.js')return r.fulfill({contentType:'text/javascript',body:source.replace('boot().catch(fail)','if(!mini)mountLibrary()')})
    return r.fulfill({path:path.join(web,file)})
  })
  async function test(name,run){
    const page=await context.newPage();errors.length=0
    page.on('pageerror',e=>errors.push(e.message))
    let timer
    try{
      await page.goto(origin);await page.evaluate(install)
      await Promise.race([run(page),new Promise((_,reject)=>timer=setTimeout(()=>reject(Error('operation timed out')),10000))])
      assert.deepEqual(errors,[]);console.log('PASS',name)
    }catch(e){failed.push(name);console.error('FAIL',name,e.message,errors)}
    finally{clearTimeout(timer);await page.close()}
  }
  try{
    await test('same render is revalidated on every click but decoded once',async p=>{
      const r=await p.evaluate(async()=>{
        const clip=m.clip()
        for(let i=0;i<5;i++){await auditionClip(clip);stopAudition()}
        return [m.queries,m.fetches,m.decodes,playing,mix.list.length,historyStack.length,buffers.size]
      })
      assert.deepEqual(r,[5,1,1,false,0,0,0])
    })
    await test('revision, tempo, effective speed, kind and tune invalidate audio',async p=>{
      const r=await p.evaluate(async()=>{
        const listen=async extra=>{await auditionClip(m.clip(1,extra));stopAudition()}
        await listen();m.revision++;await listen();mix.tempo=132;await listen()
        await listen({effectiveBpm:60});await listen({pitch:1});await listen({kind:'shot'})
        await listen()
        return [m.queries,m.fetches,m.decodes,new Set(m.calls).size]
      })
      assert.deepEqual(r,[7,6,6,6])
    })
    await test('only the last consumer may abort a shared fetch',async p=>{
      const r=await p.evaluate(async()=>{
        const a=new AbortController(),b=new AbortController(),g=m.gate('fetchGate')
        const x=readRender('a',a.signal),y=readRender('a',b.signal)
        await g.start;a.abort();const first=await x;g.release();const other=await y
        return [first==null,other===await readRender('a'),m.fetches,m.decodes,m.aborts]
      })
      assert.deepEqual(r,[true,true,1,1,0])
    })
    for(const kind of ['fetchGate','decodeGate'])await test('cancelled '+kind+' cannot replace a later retry',async p=>{
      const r=await p.evaluate(async kind=>{
        const a=new AbortController(),b=new AbortController(),g=m.gate(kind)
        const x=readRender('a',a.signal),y=readRender('a',b.signal)
        await g.start;a.abort();b.abort();const wasEmpty=(await x)==null&&(await y)==null
        const fresh=await readRender('a');g.release();await new Promise(ok=>setTimeout(ok,10))
        return [wasEmpty,fresh===await readRender('a'),m.fetches,m.decodes,m.aborts]
      },kind)
      assert.deepEqual(r,[true,true,2,kind==='fetchGate'?1:2,1])
    })
    await test('transient read and decode failures can be retried',async p=>{
      const r=await p.evaluate(async()=>{
        const messages=[]
        for(const name of ['failFetch','failDecode']){
          m[name]=true
          try{await auditionClip(m.clip())}catch(e){messages.push([e.message,auditionState()])}
        }
        await auditionClip(m.clip());return [messages,m.fetches,m.decodes,auditionState().id]
      })
      assert.deepEqual(r,[[['未能读取生成的试听缓存',null],['invalid PCM',null]],3,2,1])
    })
    await test('LRU promotes a recently used render and evicts the oldest',async p=>{
      const r=await p.evaluate(async()=>{
        for(let i=0;i<24;i++)await readRender(i)
        const zero=await readRender(0);await readRender(24)
        const kept=zero===await readRender(0),n=m.decodes;await readRender(1)
        return [kept,n,m.decodes]
      })
      assert.deepEqual(r,[true,25,26])
    })
    await test('48 MiB bound counts channels, rejects single oversized renders',async p=>{
      const r=await p.evaluate(async()=>{
        m.mockSize=3*1024*1024
        for(const key of ['a','b','a','c','b'])await readRender(key)
        const small=m.decodes;m.mockSize=6*1024*1024+1
        await readRender('large');await readRender('large');await readRender('c')
        return [small,m.decodes]
      })
      assert.deepEqual(r,[4,6])
    })
    await test('pending monitor claimed by a track survives replacing the audition',async p=>{
      const r=await p.evaluate(async()=>{
        const clip=m.clip(),g=m.gate('decodeGate'),request=auditionClip(clip);await g.start
        const add=addClips([clip],'other'),next=auditionClip(m.clip(2))
        // Autoplay waits for the claimed layer to join, just as it does
        // when a session is opened with an unfinished arrangement.
        g.release();await Promise.all([add,request,next]);const t=mix.list[0]
        return [m.queries,m.fetches,m.decodes,t.id,t.pending,!!buffers.get(t.render.path),auditionId(),historyStack.length]
      })
      assert.deepEqual(r,[2,2,2,1,false,true,2,1])
    })
    await test('track and FX keep their own PCM after preview eviction',async p=>{
      const r=await p.evaluate(async()=>{
        const clip=m.clip();await addClips([clip],'other');const t=mix.list[0]
        const dry=t.render.path;await auditionClip(clip);stopAudition()
        const fx={...fxDefaults(),hp:180};await setTrackFx(t.uid,fx,{preview:true});await setTrackFx(t.uid,fx)
        const wet=t.render.path,applied=buffers.get(wet),n=m.decodes
        for(let i=0;i<26;i++)await readRender('X'+i)
        return [dry!==wet,n,!!applied,applied===await readRender(wet),m.decodes,!!buffers.get(dry)]
      })
      assert.deepEqual(r,[true,2,true,true,28,false])
    })
    await test('pending, waiting, sounding, paused, replay and stop follow audio time',async p=>{
      const pending=await p.evaluate(async()=>{
        mix.tempo=80
        const clip=m.clip(1,{category:'snare',kind:'shot'});m.show([clip]);m.g=m.gate('rpcGate')
        m.request=auditionClip(clip);await m.g.start;return m.label()
      })
      assert.equal(pending,'载入中')
      assert.equal(await p.evaluate(async()=>{m.g.release();await m.request;return m.label()}),'等拍中')
      await p.waitForFunction(()=>m.label()==='取消')
      const r=await p.evaluate(async()=>{
        const at=playhead();stopMix(false);const paused=m.label();await playMix();const started=playing
        stopMix(true);return [at>0,paused,started,m.label(),auditionState(),playing]
      })
      assert.deepEqual(r,[true,'已暂停',true,'跟拍',null,false])
    })
    await test('stale reply cannot replace new monitor or stop the mix',async p=>{
      const r=await p.evaluate(async()=>{
        await addClips([m.clip(9)],'other');await playMix()
        const clock=beginTime,g=m.gate('rpcGate'),first=auditionClip(m.clip());await g.start
        await auditionClip(m.clip(2));g.release();await first
        const now=auditionId();stopAudition();return [now,playing,beginTime===clock,m.decodes,historyStack.length]
      })
      assert.deepEqual(r,[2,true,true,2,1])
    })
  }finally{await browser.close()}
  if(failed.length)throw Error('Failed: '+failed.join(', '))
}
main().catch(e=>{console.error(e);process.exitCode=1})
