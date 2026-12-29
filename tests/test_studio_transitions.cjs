'use strict'
// From the source root: node tests/test_studio_transitions.cjs [web]
const {chromium}=require(process.env.PLAYWRIGHT_CORE || 'playwright-core')
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict')
const folder=path.resolve(process.argv[2]||'web'),root='https://unit.invalid/'
const gain='.track [data-param="gain"]',apply='[data-a="saveTrack"]'
const click=(p,selector)=>p.locator(selector).first().click()

// Only the host and the audio files are simulated. Hold individual renders by
// tempo so we can release an obsolete request after the new one has finished.
async function mount({count,peak}){
  window.probe={gates:{},saved:[],
    sample:id=>({id,name:'test'+id,path:'X:/fixture-'+id+'.wav',wave:[0,10,20],
      state:1,category:'other',kind:'loop',duration:1,bpm:120}),
    hold(bpm,start){
      const gate=this.gates[bpm]={requests:0,done:false}
      gate.wait=new Promise(resolve=>gate.release=resolve)
      start().then(()=>gate.done=true,e=>{gate.error=String(e);gate.done=true})
    }
  }
  rpc=async(op,args={})=>{
    if(op==='audio'){
      const gate=probe.gates[args.bpm]
      if(gate){gate.requests++;await gate.wait}
      const key=JSON.stringify(args),b=music().createBuffer(2,44100,44100)
      // Identical, phase-aligned square waves make the exact sample peak known.
      const left=b.getChannelData(0)
      for(let i=0;i<left.length;i++)left[i]=i%210<105?peak:-peak
      b.copyToChannel(left,1);buffers.set(key,b)
      return {path:key,peak,duration:1,frames:b.length,beats:2}
    }
    if(op==='headroom'){
      const total=args.tracks.reduce((sum,t)=>sum+t.gain*peak,0)
      return {output_gain:Math.min(1,.8/total),peak:total}
    }
    if(op==='save'&&args.k==='mix')probe.saved.push(structuredClone(args.v))
    return true
  }
  recommendations=refreshSuggestions=()=>{}
  $('#library').hidden=true;$('#studio').hidden=false;view='studio';enterStudio()
  await addClips(Array.from({length:count},(_,i)=>probe.sample(i+1)),'other')
}

async function holdAppend(p){
  await p.evaluate(()=>probe.hold(120,()=>addClips([probe.sample(mix.list.length+1)],'other',false,{fromBrowser:true})))
  await p.waitForFunction(()=>probe.gates[120].requests>0&&mix.list.at(-1).pending)
}
async function holdTempo(p,bpm){
  await p.evaluate(bpm=>probe.hold(bpm,()=>command('tempo',{value:bpm})),bpm)
  await p.waitForFunction(bpm=>probe.gates[bpm].requests>0&&mix.list.some(t=>t.pending),bpm)
}
async function finish(p,bpm){
  await p.evaluate(bpm=>probe.gates[bpm].release(),bpm)
  await p.waitForFunction(bpm=>probe.gates[bpm].done,bpm)
  const error=await p.evaluate(bpm=>probe.gates[bpm].error,bpm)
  assert.ifError(error)
}
async function play(p){
  await click(p,'[data-a="m.play"]');await p.waitForFunction(()=>playing)
}
const transport=p=>p.evaluate(()=>({playing,tempo:mix.tempo,
  renders:mix.list.map(t=>t.pending||!t.render?null:JSON.parse(t.render.path).bpm),
  muted:mix.list.map(t=>t.mute)}))

// Measure the real Web Audio samples before the protective waveshaper. Wait
// on the audio clock for the gain ramps and the analyser's window to settle.
async function readPeak(p){
  const until=await p.evaluate(()=>{
    if(!probe.meter){
      probe.meter=music().createAnalyser();probe.meter.fftSize=1024
      output.connect(probe.meter)
    }
    return music().currentTime+.18
  })
  await p.waitForFunction(until=>music().currentTime>=until,until)
  return p.evaluate(()=>{
    const samples=new Float32Array(probe.meter.fftSize)
    probe.meter.getFloatTimeDomainData(samples)
    return Math.max(...samples.map(Math.abs))
  })
}
async function drag(p,selector=gain,release=true){
  const slider=p.locator(selector).first(),box=await slider.boundingBox()
  const initial=Number(await slider.inputValue())
  await p.mouse.move(box.x+box.width/2,box.y+box.height/2);await p.mouse.down()
  await p.mouse.move(box.x+box.width*.83,box.y+box.height/2,{steps:5})
  if(release)await p.mouse.up()
  const value=Number(await slider.inputValue())
  assert.notEqual(value,initial,'pointer moved the fader')
  return value
}

// Both windows use the real click handlers and peer protocol. A delayed mix
// notification models the mini window submitting before it sees the main edit.
async function editors(p,mini,{conflict,delayed}){
  await mini.setViewportSize({width:500,height:650});await mini.goto(root+'?mini=1')
  await mini.exposeFunction('postMain',data=>p.evaluate(data=>onEvent({event:'peer',data}),data))
  await p.exposeFunction('postMini',data=>mini.evaluate(data=>onEvent({event:'peer',data}),data))
  await p.evaluate(()=>{
    const orig=rpc
    rpc=(op,args)=>{
      if(op!=='$broadcast')return orig(op,args)
      if(probe.delay&&args.data.op==='mix'){probe.held=structuredClone(args.data);return Promise.resolve(true)}
      return postMini(args.data)
    }
  })
  await mini.evaluate(async()=>{
    window.sent=[]
    rpc=(op,args)=>{
      if(op!=='$broadcast')return Promise.resolve(true)
      const job=postMain(args.data);sent.push(job);return job
    }
    await boot()
  })
  await mini.waitForFunction(()=>mix.list.length===1)
  await click(p,'.trackName');await click(mini,'.trackName')
  if(conflict)await mini.locator('#tPitch').fill('-2')
  else await mini.locator('#tGroup').selectOption('drums')
  await p.evaluate(delay=>probe.delay=delay,delayed)
  await p.locator('#tPitch').fill('3');await click(p,apply)
  await p.waitForFunction(()=>mix.list[0].pitch===3&&!mix.list[0].pending&&probe.saved.at(-1).list[0].pitch===3)
  if(delayed)await p.waitForFunction(()=>probe.held?.mix.list[0].pitch===3)
  else await mini.waitForFunction(()=>mix.list[0].pitch===3&&!mix.list[0].pending)
  await click(mini,apply);await mini.evaluate(()=>Promise.all(sent))
  if(delayed)await p.evaluate(async()=>{probe.delay=false;await postMini(probe.held)})
  const actual=await p.evaluate(()=>{
    const values=t=>[t.pitch,t.group]
    return {live:values(mix.list[0]),saved:values(probe.saved.at(-1).list[0])}
  })
  if(conflict){
    // A conflict must be visible to the editor, even when rejected by the peer.
    const notice=mini.locator('#toast:not([hidden]) span, #modal .warning, #modal [role="alert"], #modal [data-a="confirm"]')
    if(actual.live[0]===3)await notice.first().waitFor({state:'visible'})
    actual.notice=(await notice.allTextContents()).join(' ').trim()
  }
  return actual
}

async function main(){
  const js=fs.readFileSync(path.join(folder,'main.js'),'utf8')
  assert.ok(js.includes('boot().catch(fail)'),'locate host bootstrap before mounting fixtures')
  const browser=await chromium.launch({channel:'msedge',headless:true,
    args:['--mute-audio','--autoplay-policy=no-user-gesture-required','--disable-background-networking']})
  const failures=[]
  async function test(name,run,{count=1,peak=.25}={}){
    const context=await browser.newContext({viewport:{width:1440,height:900}})
    const errors=[],observed={}
    try{
      context.setDefaultTimeout(4800)
      context.on('page',p=>p.on('pageerror',e=>errors.push(e.message)))
      await context.route('**/*',route=>{
        const u=new URL(route.request().url()),file=u.pathname.slice(1)||'index.html'
        if(u.origin+'/'!==root)return route.abort()
        if(file==='main.js')return route.fulfill({contentType:'text/javascript',body:js.replace('boot().catch(fail)','if(!mini)mountLibrary()')})
        return route.fulfill({path:path.join(folder,file)})
      })
      const p=await context.newPage();await p.goto(root);await p.evaluate(mount,{count,peak})
      await run(p,observed)
      assert.deepEqual(errors,[],'page errors')
      console.log('ok',name,JSON.stringify(observed))
    }catch(e){
      failures.push(name);console.error('FAIL',name,JSON.stringify({observed,errors,error:e.message}))
    }finally{await context.close()}
  }
  try{
    await test('pending-append-unsolo',async(p,r)=>{
      const solo='.track [data-a="m.solo"]'
      await click(p,solo);await play(p);r.before=await readPeak(p)
      await holdAppend(p);await click(p,solo);r.pending=await readPeak(p)
      r.playing=await p.evaluate(()=>playing&&mix.list.length===4&&mix.list.some(t=>t.pending))
      await finish(p,120);r.ready=await readPeak(p)
      assert.ok(Math.abs(r.before-.6)<.02,'one active track at 75%')
      assert.ok(r.playing&&r.pending>.6&&r.pending<=.81,'bound live tracks while another render is outstanding')
      assert.ok(Math.abs(r.ready-.8)<.02,'all four tracks are normalized')
    },{count:3,peak:.8})

    await test('pending-append-commit-gain',async(p,r)=>{
      await holdAppend(p);r.value=await drag(p,gain,false)
      await finish(p,120);await p.mouse.up()
      r.saved=await p.evaluate(()=>probe.saved.at(-1).list[0].gain)
      await click(p,'[data-a="m.undo"]');r.restored=await p.evaluate(()=>mix.list[0].gain)
      assert.equal(r.saved,r.value);assert.equal(r.restored,.75)
    })

    await test('tempo-mute-resumes',async(p,r)=>{
      await play(p);await holdTempo(p,128);await p.locator('.track [data-a="m.mute"]').nth(1).click()
      await finish(p,128);r.after=await transport(p)
      assert.deepEqual(r.after,{playing:true,tempo:128,renders:[128,128],muted:[false,true]})
    },{count:2})

    await test('tempo-latest-wins',async(p,r)=>{
      await play(p);await holdTempo(p,125);await holdTempo(p,130)
      await finish(p,130);r.latest=await transport(p)
      await finish(p,125);r.late=await transport(p)
      assert.deepEqual(r.latest,{playing:true,tempo:130,renders:[130],muted:[false]})
      assert.deepEqual(r.late,r.latest)
    })

    await test('tempo-stop-cancels-resume',async(p,r)=>{
      await play(p);await holdTempo(p,126);await click(p,'[data-a="m.stop"]')
      await finish(p,126);r.after=await transport(p);r.beat=await p.evaluate(()=>playhead())
      assert.deepEqual(r.after,{playing:false,tempo:126,renders:[126],muted:[false]});assert.equal(r.beat,0)
    })

    await test('fader-undo-redo',async(p,r)=>{
      r.dragged=await drag(p);await p.keyboard.press('Control+z')
      r.undo=await p.evaluate(()=>mix.list[0].gain)
      await p.locator(gain).first().press('Control+y');r.redo=await p.evaluate(()=>mix.list[0].gain)
      assert.equal(r.undo,.75);assert.equal(r.redo,r.dragged)
    })

    await test('fader-space-and-arrows',async(p,r)=>{
      const selector='.groupTitle [data-param="gain"]'
      r.dragged=await drag(p,selector);await p.keyboard.press('ArrowLeft')
      r.arrow=await p.evaluate(()=>mix.faders.other.gain);assert.ok(Math.abs(r.arrow-r.dragged+.01)<1e-6)
      await p.keyboard.press('Space');r.peak=await readPeak(p);r.play=await p.evaluate(()=>playing)
      await p.keyboard.press('Space');r.pause=await p.evaluate(()=>playing)
      assert.equal(r.play,true);assert.ok(r.peak>0);assert.equal(r.pause,false)
    })

    for(const delayed of [false,true])await test(delayed?'peer-merge-in-transit':'peer-merge-after-update',async(p,r)=>{
      Object.assign(r,await editors(p,await p.context().newPage(),{conflict:false,delayed}))
      assert.deepEqual(r.live,[3,'drums']);assert.deepEqual(r.saved,r.live)
    })

    for(const delayed of [false,true])await test(delayed?'peer-conflict-in-transit':'peer-conflict-after-update',async(p,r)=>{
      Object.assign(r,await editors(p,await p.context().newPage(),{conflict:true,delayed}))
      assert.deepEqual(r.live,[3,'other']);assert.deepEqual(r.saved,r.live);assert.ok(r.notice)
    })
  }finally{await browser.close()}
  if(failures.length)throw Error('Failed: '+failures.join(', '))
}
main().catch(e=>{console.error(e);process.exitCode=1})
