'use strict'
// From the source root: node tests/test_live_edits.cjs [web]
const {chromium}=require(process.env.PLAYWRIGHT_CORE || 'playwright-core')
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict')
const dir=path.resolve(process.argv[2]||'web'),origin='https://unit.invalid/'
const ids=(n,omit)=>Array.from({length:n},(_,i)=>i+1).filter(i=>i!==omit)
const track=(p,id)=>p.locator('#rack .track').filter({has:p.getByText('Loop '+id,{exact:true})})
const button=action=>'[data-a="m.'+action+'"]',gain='[data-param="gain"]'
const head=group=>'#rack [data-g="'+group+'"] .groupTitle'
const edit=(p,id,action)=>track(p,id).locator(button(action)).click()
const key=(p,k)=>p.keyboard.press('Control+'+k)

// Only the host and the media are fixtures. Each loop contributes .0075 per
// channel at the default gain. All are phase aligned, well below the limiter.
async function mount({count,bass}){
  const lab=window.lab={renders:[],sources:[],meters:[],jobs:[],gates:new Map(),
    sample(id){return {id,name:'Loop '+id,path:'X:/loop-'+id+'.wav',state:1,kind:'loop',
      category:id===bass?'bass':'drums',duration:4,bpm:120,wave:[8,31,13,20]}},
    add(id,picked=false){this.jobs.push(addClips([this.sample(id)],null,false,{picked}))},
    hold(id,picked=false){
      const gate={}
      gate.done=new Promise(resolve=>gate.release=resolve)
      this.gates.set(id,gate);this.current=gate;this.add(id,picked)
    }
  }
  const tags=new WeakMap(),start=AudioBufferSourceNode.prototype.start
  // Observe the browser's real source lifetimes, including future scheduled
  // voices. An old node reaching its natural end is not an interruption.
  AudioBufferSourceNode.prototype.start=function(when=0,offset=0,duration=this.buffer.duration-offset){
    const id=tags.get(this.buffer),result=start.apply(this,arguments)
    if(id){
      const source={id,end:when+duration,ended:false}
      this.addEventListener('ended',()=>source.ended=true,{once:true});lab.sources.push(source)
    }
    return result
  }
  rpc=async(op,args)=>{
    if(op==='audio'){
      const id=Number(args.path.match(/([0-9]+)[.]wav$/)[1]),gate=lab.gates.get(id)
      lab.renders.push(id)
      // Delay only the first render. Redo may legitimately request a new one
      // while the obsolete call for the same path is still outstanding.
      if(gate){lab.gates.delete(id);gate.waiting=true;await gate.done}
      const path='fixture-'+id+'-'+lab.renders.length+(gate?'-late':''),ctx=music()
      const b=ctx.createBuffer(2,4*ctx.sampleRate,ctx.sampleRate),left=b.getChannelData(0)
      for(let i=0;i<b.length;i++)left[i]=i%210<105 ? .01 : -.01
      b.copyToChannel(left,1);tags.set(b,id);buffers.set(path,b)
      return {path,peak:.01,duration:4,frames:b.length,beats:8}
    }
    if(op==='save'&&args.k==='mix')lab.saved=structuredClone(args.v)
    return true
  }
  recommendations=refreshSuggestions=()=>{}
  $('#library').hidden=true;$('#studio').hidden=false;view='studio';enterStudio()
  await addClips(Array.from({length:count},(_,i)=>lab.sample(i+1)))
  const split=music().createChannelSplitter(2);output.connect(split)
  for(const i of [0,1]){
    const meter=music().createAnalyser();meter.fftSize=1024
    split.connect(meter,i);lab.meters.push(meter)
  }
  lab.level=()=>lab.meters.map(m=>{
    const data=new Float32Array(m.fftSize);m.getFloatTimeDomainData(data)
    return Math.round(100*Math.max(...data.map(Math.abs))/.0075)/100
  })
}

// Wait on the audio clock for short ramps and the analyser window to settle.
async function settle(p){
  const until=await p.evaluate(()=>music().currentTime+.17)
  await p.waitForFunction(until=>music().currentTime>=until,until)
}
async function play(p,count){
  await p.locator(button('play')).click();await p.waitForFunction(()=>playing);await settle(p)
  assert.deepEqual(await p.evaluate(()=>lab.level()),[count,count],'initial stereo levels')
}
async function center(p,id){
  await track(p,id).evaluate(el=>el.scrollIntoView({block:'center'}))
}
async function watch(p,{changed,focus,render}={}){
  if(focus)await (focus==='group'?p.locator(head('drums')+' '+gain):track(p,focus).locator(gain)).focus()
  const ok=await p.evaluate(({changed,focus,render})=>{
    // A pending row is expected to change when its own render completes.
    const ready=new Set(mix.list.filter(t=>!t.pending&&t.id!==changed).map(t=>t.uid))
    const rows=$$('#rack .track').filter(el=>ready.has(el.dataset.uid))
    const sources=lab.sources.filter(s=>!s.ended&&s.id!==changed)
    lab.before={rows:rows.map(el=>[el,$('.tape',el),$('[data-param="gain"]',el)]),sources,
      focus:focus?document.activeElement:null,top:$('#rack').scrollTop,render,
      calls:lab.renders.length,beat:playhead(),time:music().currentTime}
    return rows.length>0&&sources.length>0&&playing&&(!focus||lab.before.focus.matches('[data-param="gain"]'))
  },{changed,focus,render})
  assert.ok(ok,'need existing tracks and live Web Audio sources')
}
async function hold(p,id,picked=false){
  await p.evaluate(([id,picked])=>lab.hold(id,picked),[id,picked])
  await p.waitForFunction(()=>lab.current.waiting)
  assert.ok(await track(p,id).locator('.trackPlay').isDisabled(),'new row is still loading')
}
async function release(p){
  await p.evaluate(async()=>{lab.current.release();await Promise.all(lab.jobs)})
}

// Keep each checkpoint independent so a failed undo still exercises redo.
async function check(p,problems,label,want,{bass,solo,levels,pending,field,stopped=false}={}){
  await settle(p)
  const observed=await p.evaluate(({want,bass,solo,levels,pending,field,stopped})=>{
    const errors=[],b=lab.before,rack=$('#rack'),current=music().currentTime
    function same(what,got,expected){
      if(JSON.stringify(got)!==JSON.stringify(expected))errors.push(what+' '+JSON.stringify(got)+' expected '+JSON.stringify(expected))
    }
    const order=ts=>ts.map(t=>t.id)
    same('tracks',order(mix.list),want);same('saved',order(lab.saved.list),want)
    same('counter',parseInt($('#rackCount').textContent),want.length)
    same('pending',order(mix.list.filter(t=>t.pending)),pending?[pending]:[])
    same('ready',order(mix.list.filter(t=>t.render&&!t.pending)),want.filter(id=>id!==pending))
    same('export enabled',!$('[data-a="m.tracks"]').disabled,!!want.length&&!pending)
    same('playing',playing,!stopped)
    same('pause enabled',!$('[data-a="m.play"]').disabled&&$('[data-a="m.play"]').getAttribute('aria-label').includes('暂停'),!stopped)
    if(!stopped){
      // The fixture runs at two beats/sec for 16 beats. Compare position on
      // the circular timeline, independently of how the clock is represented.
      const expected=b.beat+2*(current-b.time),drift=(playhead()-expected)%16
      if(Math.min(Math.abs(drift),16-Math.abs(drift))>.025)errors.push('playhead shifted')
      const cut=b.sources.filter(s=>s.end>current+.02&&s.ended).length
      if(cut)errors.push('interrupted '+cut+' unedited voices')
      const detached=b.rows.filter(row=>row.some(el=>!el?.isConnected)).length
      if(detached)errors.push('replaced '+detached+' unedited rows or controls')
      if(b.focus&&document.activeElement!==b.focus)errors.push('lost fader focus')
      const expectedTop=Math.min(b.top,rack.scrollHeight-rack.clientHeight)
      // Allow a few pixels for scrollbar rounding or a new group border.
      if(Math.abs(rack.scrollTop-expectedTop)>8)errors.push('rack scrolled '+b.top+' to '+rack.scrollTop)
      const renders=lab.renders.slice(b.calls).filter(id=>id!==b.render)
      if(renders.length)errors.push('unexpected renders '+renders.length+' (first track '+renders[0]+')')
    }else same('stop position',playhead(),0)
    const actual=lab.level(),target=levels??[want.length,want.length]
    if(actual.some((x,i)=>Math.abs(x-target[i])>.05))errors.push('stereo levels '+actual+' expected '+target)
    if($('#toast.err:not([hidden])'))errors.push('error toast '+$('#toast span').textContent)
    for(const g of ['drums','bass']){
      const el=$('.group[data-g="'+g+'"]'),rows=$$('.track',el)
      const expected=want.filter(id=>[].concat(bass).includes(id)===(g==='bass'))
      same(g+' rows',rows.map(row=>+$('.trackName b',row).textContent.slice(5)),expected)
      same(g+' count',parseInt($('.fold',el)?.textContent)||0,expected.length)
      same(g+' empty entry',!!$('.emptyDrop',el),!expected.length)
    }
    const lit=$$('#rack .track:not(.dim)').map(row=>+$('.trackName b',row).textContent.slice(5)).sort((a,b)=>a-b)
    same('lit tracks',lit,solo?[].concat(solo):want)
    {
      const selected=$$('#rack [data-a="m.solo"].solo').map(el=>el.closest('.track')?+$('.trackName b',el.closest('.track')).textContent.slice(5):el.closest('.group').dataset.g)
      same('solo buttons',selected,solo?[bass?'bass':solo]:[])
    }
    if(field){
      const {id,name,value}=field
      const get=m=>id?m.list.find(t=>t.id===id):m.faders.drums
      for(const [label,m] of [['live',mix],['saved',lab.saved]])same(label+' '+name,get(m)?.[name]??(id?undefined:1),value)
      if(name==='gain'){
        const area=id?$('.track[data-uid="'+get(mix)?.uid+'"]'):$('.group[data-g="drums"] .groupTitle')
        same('visible gain',+$('[data-param="gain"]',area).value,value)
      }
    }
    return errors
  },{want,bass,solo,levels,pending,field,stopped})
  for(const error of observed)problems.push(label+' '+error)
}

async function main(){
  const js=fs.readFileSync(path.join(dir,'main.js'),'utf8')
  assert.ok(js.includes('boot().catch(fail)'),'locate host bootstrap')
  const browser=await chromium.launch({channel:'msedge',headless:true,
    args:['--mute-audio','--autoplay-policy=no-user-gesture-required','--disable-background-networking']})
  console.log('Edge',browser.version())
  let failed=0,passed=0
  async function test(name,count,run,bass){
    const ctx=await browser.newContext({viewport:{width:1440,height:850}}),errors=[]
    try{
      ctx.setDefaultTimeout(5000)
      await ctx.route('**/*',route=>{
        const u=new URL(route.request().url()),file=u.pathname.slice(1)||'index.html'
        if(u.origin+'/'!==origin)return route.abort()
        if(file==='main.js')return route.fulfill({contentType:'text/javascript',body:js.replace('boot().catch(fail)','mountLibrary()')})
        return route.fulfill({path:path.join(dir,file)})
      })
      const p=await ctx.newPage()
      p.on('pageerror',e=>errors.push('page error '+e.message))
      await p.goto(origin);await p.evaluate(mount,{count,bass});await play(p,count)
      await run(p,(label,want,opts)=>check(p,errors,label,want,opts))
    }catch(e){errors.push(e.message)}finally{await ctx.close()}
    if(errors.length){console.log('FAIL',name,JSON.stringify(errors));failed++}
    else{console.log('PASS',name);passed++}
  }
  try{
    for(const [count,id] of [[23,12],[32,32]]){
      await test('remove-'+id+'-of-'+count,count,async(p,verify)=>{
        await center(p,id);await watch(p,{changed:id});await edit(p,id,'remove')
        await verify('remove',ids(count,id))
      })
      await test('remove-history-'+id+'-of-'+count,count,async(p,verify)=>{
        await center(p,id);await edit(p,id,'remove');await settle(p)
        await watch(p,{changed:id,focus:id-1,render:id})
        await key(p,'z');await verify('undo',ids(count))
        await key(p,'y');await verify('redo',ids(count,id))
      })
    }
    for(const group of [true,false])await test(group?'remove-last-of-solo-group':'remove-solo-track',24,async(p,verify)=>{
      const id=13,bass=group?id:undefined
      await center(p,id)
      if(group)await p.locator(head('bass')+' '+button('solo')).click()
      else await edit(p,id,'solo')
      await settle(p);assert.deepEqual(await p.evaluate(()=>lab.level()),[1,1],'only the soloed part is audible')
      await watch(p,{changed:id,render:id});await edit(p,id,'remove')
      await verify('remove',ids(24,id))
      await key(p,'z');await verify('undo',ids(24),{bass,solo:id,levels:[1,1]})
      await key(p,'y');await verify('redo',ids(24,id))
    },group?13:undefined)

    for(const group of [false,true])await test(group?'group-fader-history':'track-fader-history',25,async(p,verify)=>{
      const slider=group?p.locator(head('drums')+' '+gain):track(p,14).locator(gain)
      if(!group)await center(p,14)
      await watch(p,{focus:group?'group':14})
      // PageDown changes the level enough to measure even a single fader.
      const original=+await slider.inputValue();await p.keyboard.press('PageDown')
      const moved=+await slider.inputValue();assert.ok(moved<original)
      const state=value=>{
        const level=group?25*value:24+value/.75
        return {levels:[level,level],field:{id:group?null:14,name:'gain',value}}
      }
      await verify('commit',ids(25),state(moved))
      await key(p,'z');await verify('undo',ids(25),state(original))
      await key(p,'y');await verify('redo',ids(25),state(moved))
    })

    await test('remove-ready-during-append',23,async(p,verify)=>{
      await hold(p,24);await center(p,12);await watch(p,{changed:12});await edit(p,12,'remove')
      await verify('held',ids(24,12),{pending:24,levels:[22,22]})
      await release(p);await verify('ready',ids(24,12))
    })
    await test('remove-pending-and-ignore-late-audio',31,async(p,verify)=>{
      await hold(p,32);await watch(p,{changed:32});await edit(p,32,'remove')
      await verify('removed',ids(31));await release(p);await verify('late',ids(31))
    })
    await test('undo-append-during-load',23,async(p,verify)=>{
      await hold(p,24);await watch(p,{changed:24,focus:22,render:24})
      await key(p,'z');await verify('undo',ids(23))
      await release(p);await verify('late',ids(23))
      await key(p,'y');await verify('redo',ids(24))
    })
    await test('redo-append-before-obsolete-reply',23,async(p,verify)=>{
      await hold(p,24);await watch(p,{changed:24,focus:22,render:24})
      await key(p,'z');await verify('undo',ids(23))
      await key(p,'y');await release(p)
      await verify('late',ids(24))
    })
    await test('append-keeps-ready-rows',23,async(p,verify)=>{
      await hold(p,24);await watch(p,{focus:22});await release(p)
      await verify('ready',ids(24))
    })
    await test('cancel-queued-append-on-clear',23,async(p,verify)=>{
      // Use a transactional checked batch to exercise an actually queued job.
      // Plain additions now render concurrently (see test_progressive_mix).
      await hold(p,24,true);await p.evaluate(()=>lab.add(25))
      await p.locator(button('clear')).click();await p.locator('[data-a="confirm"]').click()
      await release(p);await verify('cleared',[],{stopped:true})
      assert.equal(await p.evaluate(()=>lab.renders.includes(25)),false,'queued import starts after clear')
    })
    await test('stop-before-late-append',23,async(p,verify)=>{
      await hold(p,24);await p.locator(button('stop')).click();await release(p)
      await verify('stopped',ids(24),{stopped:true,levels:[0,0]})
    })

    for(const field of ['unchanged','pan','group','offset','steps'])await test('form-'+field,26,async(p,verify)=>{
      const id=14
      await center(p,id);await watch(p,{changed:field==='unchanged'?undefined:id})
      await track(p,id).locator('.trackName').click()
      const opts={}
      if(field==='pan'){
        await p.locator('#pan').press('End')
        opts.field={id,name:'pan',value:1};opts.levels=[25,27]
      }else if(field==='group'){
        await p.locator('#tGroup').selectOption('bass');opts.bass=id
        opts.field={id,name:'group',value:'bass'}
      }else if(field==='offset'){
        await p.locator('#offset').fill('15');opts.levels=[25,25]
        opts.field={id,name:'offset',value:15}
      }else if(field==='steps'){
        await p.locator('#seqEnabled').check();await p.locator('[data-seq-preset="4"]').click()
        await p.locator('[data-step="15"]').click();await p.locator('#offset').fill('12')
        opts.levels=[25,25]
        opts.field={id,name:'steps',value:[...Array(15).fill(0),1]}
      }
      await p.locator('[data-a="saveTrack"]').click()
      await verify('apply',ids(26),opts)
    })
    await test('move-into-solo-group-and-undo',26,async(p,verify)=>{
      await p.locator(head('bass')+' '+button('solo')).click()
      await center(p,14);await watch(p,{changed:14})
      await track(p,14).locator('.trackName').click();await p.locator('#tGroup').selectOption('bass')
      await p.locator('[data-a="saveTrack"]').click()
      const joined={bass:[13,14],solo:[13,14],levels:[2,2],field:{id:14,name:'group',value:'bass'}}
      await verify('apply',ids(26),joined)
      await key(p,'z');await verify('undo',ids(26),{bass:13,solo:13,levels:[1,1]})
      await key(p,'y');await verify('redo',ids(26),joined)
    },13)
  }finally{await browser.close()}
  console.log('RESULT',passed,'passed',failed,'failed')
  if(failed)process.exitCode=1
}
main().catch(e=>{console.error(e);process.exitCode=1})
