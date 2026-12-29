'use strict'
// node tests/test_panels.cjs [web]. One headless browser. Omit all native I/O.
// Separate delivery and response queues reproduce WebView's delivery-only ACK.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict')
const {chromium}=require(process.env.PLAYWRIGHT_CORE||'playwright-core')
const web=path.resolve(process.argv[2]||'web'),origin='https://unit.invalid/'
async function setup(packet){
 window.box={events:[],calls:[],saved:[],exports:[],errors:[],notices:[],waits:{},fail:{},
  gate(k){let release;const wait=new Promise(r=>release=r);this.waits[k]={wait,release,started:0}},
  async hold(k){const g=this.waits[k];if(g){g.started++;await g.wait}if(this.fail[k])throw Error('fixture '+k)},
  packet(){return structuredClone({op:'mix',mix,playing,previewUid,at:playhead(),rendered,lastLabel,busyExport,canBack:!!historyStack.length,canRedo:!!future.length})},
  receive(data){host.dispatchEvent(new MessageEvent('message',{data}))},
  start(p){p.catch(e=>this.errors.push(String(e)))},
  first(){return mix.list[0]},
  el(a){return document.querySelector('[data-fx-action="'+a+'"]')},
  act(a){this.el(a).click()},
  preset(i=1){document.querySelector('[data-fx-preset="'+i+'"]').click()},
  effect(){document.querySelector('.track [data-a="m.effects"]').click()},
  settings(){document.querySelector('.track button[data-a="m.params"]').click()},
  apply(){document.querySelector('#modal [data-a="saveTrack"]').click()},
  single(){return document.querySelector('#modal [data-a="m.single"]')},
  open(){return !document.querySelector('#shade').hidden},
  wet(){return monitorTrack(this.first()).render?.path!==this.first().render?.path}}
 window.addEventListener('unhandledrejection',e=>box.errors.push(String(e.reason)))
 const notice=toast;toast=(s,...rest)=>{box.notices.push(s);notice(s,...rest)}
 rpc=async(op,args={})=>{
  if(op==='$broadcast'){box.events.push(structuredClone(args.data));return true}
  if(op==='audio'){
   const k=args.fx?'fx':'track'
   box.calls.push(structuredClone(args));await box.hold(k)
   const path=JSON.stringify(args),audio=music().createBuffer(2,88200,44100)
   buffers.set(path,audio);return {path,peak:.02,duration:2,frames:audio.length,beats:4}
  }
  if(op==='save'&&args.k==='mix')box.saved.push(structuredClone(args.v))
  if(op==='export'){box.exports.push(structuredClone(args));return {path:'fixture.wav'}}
  if(op==='headroom')return {output_gain:1,peak:.02}
  return true
 }
 recommendations=refreshSuggestions=()=>{}
 if(mini){await boot();acceptMix(packet);box.events.length=0;return}
 navigate('studio');await addClips([{id:1,name:'合成测试',path:'X:/fixture.wav',category:'kick',kind:'loop',state:1,bpm:120,duration:2,wave:[5,32,240,65]}])
 music().resume=()=>box.hold('resume');await command('seek',{p:.25})
 box.calls.length=0;box.saved.length=0;box.events.length=0
}
async function run(){
 const checks=[],errors=[],browser=await chromium.launch({channel:'msedge',headless:true,args:['--mute-audio','--autoplay-policy=no-user-gesture-required','--disable-background-networking']})
 try{
  const c=await browser.newContext({viewport:{width:1100,height:740},serviceWorkers:'block'});c.setDefaultTimeout(2500)
  await c.addInitScript(()=>{window.chrome??={};window.chrome.webview=new EventTarget()})
  const main=fs.readFileSync(path.join(web,'main.js'),'utf8');assert(main.includes('boot().catch(fail)'))
  await c.route('**/*',r=>{
   const url=new URL(r.request().url()),f=url.pathname.slice(1)||'index.html',local=path.join(web,f)
   if(url.origin+'/'!==origin||!fs.existsSync(local))return r.abort()
   if(f==='main.js')return r.fulfill({contentType:'text/javascript',body:main.replace('boot().catch(fail)',()=> 'if(!mini)mountLibrary()')})
   return r.fulfill({path:local})
  })
  c.on('page',p=>p.on('pageerror',e=>errors.push(e.message)))
  const p=await c.newPage(),m=await c.newPage();await m.setViewportSize({width:515,height:560})
  const ev=(f,a)=>p.evaluate(f,a),mini=(f,a)=>m.evaluate(f,a)
  async function collectErrors(){
   for(const w of [p,m])errors.push(...await w.evaluate(()=>window.box?.errors?.splice(0)||[]))
  }
  async function reset(peer=false){
   await collectErrors()
   await p.goto(origin+'?case='+checks.length);await ev(setup,null)
   if(peer){
    await m.goto(origin+'?mini=1&case='+checks.length)
    await mini(setup,await ev(()=>{miniOpen=true;return box.packet()}))
   }
  }
  const eq=(name,actual,expected)=>{let ok=true;try{assert.deepEqual(actual,expected)}catch{ok=false}checks.push({name,ok,actual,expected})}
  const wait=fn=>p.waitForFunction(fn),ready=()=>wait(()=>box.wet()||box.errors.length>0)
  const send=async(from=mini,to=ev,includeMix=false)=>{
   const data=await from(()=>box.events.splice(0))
   await to(list=>{for(const data of list)box.receive({event:'peer',data})},data.filter(v=>includeMix||v.op!=='mix'))
  }
  const sync=async()=>mini(data=>box.receive({event:'peer',data}),await ev(()=>box.packet()))
  const closeMini=()=>ev(()=>box.receive({event:'miniClosed'}))
  const test=async(name,fn)=>{try{await fn()}catch(e){checks.push({name,ok:false,error:String(e)})}}
  await test('FX start during suspended audio',async()=>{
   await reset();await ev(()=>{box.effect();box.gate('resume');box.act('play')})
   await wait(()=>box.waits.resume.started>0);await p.keyboard.press('Escape')
   eq('cancel releases audio start immediately',await ev(()=>[box.open(),!!startingMix?.valid(),playing,pausedBeat]),[false,false,false,4])
   await ev(()=>box.waits.resume.release())
   eq('cancel prevents late playback',await ev(()=>[playing,pausedBeat,nodes.size,historyStack.length]),[false,4,0,1])
  })
  await test('FX completed playback then cancel',async()=>{
   await reset();await ev(()=>{box.effect();box.preset();box.act('play')});await wait(()=>playing)
   eq('preview never saves',await ev(()=>[box.wet(),historyStack.length,box.saved.length]),[true,1,0])
   await p.keyboard.press('Escape');eq('cancel stops own playback and rolls back',await ev(()=>[playing,pausedBeat,box.wet(),historyStack.length]),[false,4,false,1])
  })
  await test('FX cancel respects other transport controls',async()=>{
   await reset();await ev(()=>{box.effect();box.act('play')});await wait(()=>playing)
   await ev(async()=>{await command('stop');await command('seek',{p:.5});await command('play');dismiss()})
   eq('peer restart survives FX close',await ev(()=>[playing,pausedBeat]),[true,8])
   await reset();await ev(()=>{box.effect();box.act('play')});await wait(()=>playing)
   await ev(async()=>{await command('stop');dismiss()})
   eq('peer reset stays at zero',await ev(()=>[playing,pausedBeat]),[false,0])
  })
  await test('FX canceled before render',async()=>{
   await reset();await ev(()=>{box.effect();box.gate('fx');box.preset();box.act('play')});await wait(()=>box.waits.fx.started)
   await ev(()=>{dismiss();box.waits.fx.release()})
   eq('cancel during render suppresses preview and history',await ev(()=>[playing,box.wet(),historyStack.length,box.saved.length]),[false,false,1,0])
  })
  await test('FX apply shares preview',async()=>{
   await reset();await ev(()=>{box.effect();box.gate('fx');box.preset();box.act('play')});await wait(()=>box.waits.fx.started)
   await ev(()=>box.act('apply'));await p.keyboard.press('Escape')
   eq('applying locks dismiss',await ev(()=>box.open()),true)
   eq('applying reuses in-flight matching render',await ev(()=>box.waits.fx.started),1)
   await ev(()=>box.waits.fx.release());await wait(()=>!box.open())
   eq('one FX commit, no unwanted playback',await ev(()=>[playing,box.wet(),fxState(box.first()).hp,historyStack.length,box.saved.length]),[false,false,360,2,1])
   await ev(()=>command('undo'));eq('undo FX',await ev(()=>[fxState(box.first()).hp,historyStack.length,future.length]),[0,1,1])
   await ev(()=>command('redo'));eq('redo FX',await ev(()=>[fxState(box.first()).hp,historyStack.length,future.length]),[360,2,0])
  })
  await test('failed FX preview',async()=>{
   await reset();await ev(()=>{box.effect();box.fail.fx=true;box.preset();box.act('play')});await wait(()=>document.querySelector('.fx-note')?.textContent.includes('fixture'))
   eq('preview error allows retry',await ev(()=>[playing,box.open(),box.el('play').disabled,box.wet()]),[false,true,false,false])
   await ev(()=>{box.fail.fx=false;box.act('play')});await wait(()=>playing);await ev(()=>dismiss())
   eq('retry then cancel',await ev(()=>[playing,box.wet(),pausedBeat]),[false,false,4])
  })
  await test('FX draft survives tempo change',async()=>{
   await reset();await ev(()=>{box.effect();box.gate('track');box.start(command('tempo',{value:137}))});await wait(()=>box.first().pending)
   eq('pending tempo keeps draft editable',await ev(()=>[box.el('play').disabled,box.el('apply').disabled,document.querySelector('#fx-hp').disabled]),[true,true,false])
   await ev(()=>{box.preset(2);box.preset(1)})
   eq('no stale-tempo FX while pending',await ev(()=>box.calls.filter(q=>q.fx).length),0)
   await ev(()=>box.waits.track.release());await wait(()=>!box.first().pending&&(box.wet()||document.querySelector('#fx-hp').value==='0'||box.errors.length))
   eq('latest draft previews once at final tempo',await ev(()=>[document.querySelector('#fx-hp').value,box.calls.filter(q=>q.fx).map(q=>[q.bpm,q.fx.hp]),box.wet(),playing]),['360',[[137,360]],true,false])
   await ev(()=>dismiss());eq('draft cancel keeps tempo history only',await ev(()=>[mix.tempo,historyStack.length,box.wet(),box.saved.length]),[137,2,false,1])
  })
  await test('settings follow pending and ready',async()=>{
   await reset();await ev(()=>{box.gate('track');box.start(command('tempo',{value:127}));box.settings();document.querySelector('#seqEnabled').click();document.querySelector('[data-step="1"]').click()})
   eq('export waits for tempo',await ev(()=>box.single().disabled),true)
   await ev(()=>box.waits.track.release());await wait(()=>!box.first().pending)
   eq('open settings enable export when ready',await ev(()=>[box.single().disabled,document.querySelector('.seq-editor').getSteps()[1]]),[false,1])
   await ev(()=>box.single().click())
   eq('step export uses draft exactly once',await ev(()=>[box.exports.length,box.exports[0]?.tracks[0].steps?.[1],historyStack.length]),[1,1,3])
  })
  await test('settings update via peer',async()=>{
   await reset();await ev(()=>{box.settings();document.querySelector('#pan').value=.35;document.querySelector('#seqEnabled').click();document.querySelector('[data-step="3"]').click()})
   await ev(async()=>{await command('params',{uid:box.first().uid,params:{pan:.52}});box.apply()})
   eq('conflict retains draft, committed pan and history',await ev(()=>[box.open(),document.querySelector('.seq-editor')?.getSteps()?.[3]||0,box.first().pan,historyStack.length]),[true,1,.52,2])
   await reset();await ev(async()=>{box.settings();document.querySelector('#pan').value=.37;await command('params',{uid:box.first().uid,params:{offset:2}});box.apply()})
   eq('nonconflicting settings merge',await ev(()=>[box.open(),box.first().offset,box.first().pan,historyStack.length]),[false,2,.37,3])
  })
  await test('mini cancellation before state broadcast',async()=>{
   await reset(true);await mini(()=>{box.effect();box.act('play')});await send();await wait(()=>playing)
   await mini(()=>dismiss());await send()
   eq('mini cancel before state broadcast',await ev(()=>[playing,pausedBeat]),[false,4])
  })
  await test('mini window closes during playback',async()=>{
   await reset(true);await mini(()=>{box.effect();box.act('play')});await send();await wait(()=>playing);await closeMini()
   eq('native mini close releases FX playback',await ev(()=>[playing,pausedBeat]),[false,4])
  })
  await test('separate window ownership',async()=>{
   await reset(true);await ev(()=>{box.effect();box.preset()});await ready();await mini(()=>{box.effect();dismiss()});await send()
   eq('closing untouched mini preserves main preview',await ev(()=>[box.open(),box.wet()]),[true,true])
   await mini(()=>{box.effect();box.preset(2)});await send();await wait(()=>box.calls.some(q=>q.fx?.hp===80));await closeMini()
   eq('native mini close restores owned preview with main panel open',await ev(()=>[box.open(),box.wet()]),[true,false])
  })
  await test('mini commit result isolation',async()=>{
   await reset(true);await ev(()=>box.gate('fx'));await mini(()=>{box.effect();box.preset();box.act('apply')});await send();await wait(()=>box.waits.fx.started)
   await mini(()=>box.receive({event:'peer',data:{op:'toast',err:true,s:'unrelated error'}}))
   eq('unrelated error does not release apply lock',await mini(()=>box.el('apply').disabled),true)
   await ev(()=>box.waits.fx.release());await wait(()=>fxState(box.first()).hp===360);await send(ev,mini);await sync()
   eq('mini recognizes own commit',await mini(()=>[box.open(),fxState(box.first()).hp]),[false,360])
  })
  await test('stale mini commit',async()=>{
   await reset(true);await mini(()=>{box.effect();box.preset()});await ev(()=>setTrackFx(box.first().uid,{...fxDefaults(),hp:180}))
   await mini(()=>box.act('apply'));await send();await ev(()=>mixFX.flush());await send(ev,mini);await sync()
   eq('stale mini must not overwrite main commit',await ev(()=>[fxState(box.first()).hp,historyStack.length]),[180,2])
  })
  await test('FX bypass and retry after failed promotion',async()=>{
   await reset();await ev(()=>{box.effect();box.gate('fx');box.preset(2);box.preset();box.fail.fx=true})
   await wait(()=>box.waits.fx.started);await ev(()=>{box.act('apply');box.waits.fx.release()})
   await wait(()=>!box.el('apply')?.disabled)
   eq('failed promotion preserves draft, unlocks controls and makes no changes',await ev(()=>[box.open(),document.querySelector('#fx-hp')?.value,box.wet(),historyStack.length,box.saved.length,box.el('play').disabled]),[true,'360',false,1,0,false])
   await ev(()=>{box.fail.fx=false;box.act('bypass');box.act('apply')});await wait(()=>!box.open())
   eq('bypass keeps parameters and renders no extra audio on retry',await ev(()=>[fxState(box.first()).hp,fxState(box.first()).bypass,box.calls.length,historyStack.length,box.saved.length]),[360,true,1,2,1])
   await ev(()=>{box.effect();box.act('apply');box.el('apply')?.click()});await wait(()=>!box.open())
   eq('unchanged and repeated apply creates no history',await ev(()=>[historyStack.length,box.saved.length]),[2,1])
  })
  await test('pause resume owner and preexisting playback',async()=>{
   await reset();await ev(()=>{box.effect();box.act('play')});await wait(()=>playing&&!box.el('play').disabled)
   await ev(()=>box.act('play'));await wait(()=>!playing&&!box.el('play').disabled)
   await ev(()=>box.act('play'));await wait(()=>playing);await ev(()=>dismiss())
   eq('a resumed FX trial still rolls back to the initial beat',await ev(()=>[playing,pausedBeat]),[false,4])
   await ev(async()=>{await command('play');box.effect();box.preset()});await ready();await ev(()=>dismiss())
   eq('an already playing mix remains live on FX cancel',await ev(()=>[playing,box.wet(),historyStack.length]),[true,false,1])
  })
  await test('track retry retains settings',async()=>{
   await reset();await ev(()=>{box.fail.track=true;box.gate('track');box.start(command('tempo',{value:129}));box.settings();document.querySelector('#tPitch').value='3';document.querySelector('#seqEnabled').click();document.querySelector('[data-step="3"]').click();box.waits.track.release()})
   await wait(()=>!box.first().pending)
   eq('a failed pending render switches the open form to retry',await ev(()=>[!!document.querySelector('#modal [data-a="m.retry"]'),document.querySelector('#modal .warning')?.textContent||'']),[true,'fixture track'])
   await ev(()=>{box.fail.track=false;document.querySelector('#modal [data-a="m.retry"]')?.click()});await wait(()=>!box.first().pending)
   eq('retry keeps the step and pitch drafts then restores export',await ev(()=>[box.open(),!!box.first().render,document.querySelector('.seq-editor')?.getSteps()?.[3],document.querySelector('#tPitch')?.value,box.single()?.disabled,box.single()?.textContent.trim()]),[true,true,1,'3',false,'应用并导出步进单轨'])
  })
  await test('track removed while editing',async()=>{
   await reset();await ev(async()=>{box.settings();await command('remove',{uid:box.first().uid})})
   eq('removing an edited track releases the stale dialog',await ev(()=>[box.open(),document.querySelector('#app').inert,mix.list.length]),[false,false,0])
  })
  await test('step editor keyboard and validation',async()=>{
   await reset();await ev(()=>{box.settings();document.querySelector('#seqEnabled').click();document.querySelector('[data-seq-preset="4"]').click();box.apply()})
   eq('empty pattern cannot discard form or create an edit',await ev(()=>[box.open(),historyStack.length]),[true,1])
   await p.locator('[data-step="15"]').focus();await p.keyboard.press('ArrowRight');await p.keyboard.press('ArrowUp');await p.keyboard.press('ArrowUp')
   eq('keyboard wraps to the first pad and sets velocity',await ev(()=>[document.activeElement.dataset.step,document.querySelector('.seq-editor').getSteps()[0]]),['0',.65])
   await p.keyboard.press('Delete');await p.keyboard.press('ArrowLeft');await p.keyboard.press('ArrowUp');await ev(()=>box.apply())
   eq('one step edit commits once',await ev(()=>[box.first().steps?.[0],box.first().steps?.[15],historyStack.length,box.saved.length]),[0,.4,2,1])
   await ev(()=>command('undo'));eq('step undo restores unset pattern',await ev(()=>[box.first().steps||null,historyStack.length]),[null,1])
   await ev(()=>command('redo'));eq('step redo restores exact velocity',await ev(()=>[box.first().steps?.[15],historyStack.length]),[.4,2])
  })
  await test('mini track settings in transit',async()=>{
   await reset(true);await mini(()=>{box.settings();document.querySelector('#pan').value='.33';document.querySelector('#seqEnabled').click();document.querySelector('[data-step="3"]').click()})
   await ev(()=>command('params',{uid:box.first().uid,params:{pan:.42}}));await mini(()=>box.apply());await send()
   eq('delivery does not dismiss a pending settings draft',await mini(()=>[box.open(),!!document.querySelector('#modal [data-a="saveTrack"]')?.disabled]),[true,true])
   await send(ev,mini);await sync()
   eq('delayed conflict preserves draft and unlocks pending form',await mini(()=>[box.open(),document.querySelector('#pan')?.value,document.querySelector('.seq-editor')?.getSteps()?.[3],document.querySelector('#modal [data-a="saveTrack"]')?.disabled]),[true,'0.33',1,false])
   eq('conflict creates no extra edit',await ev(()=>[box.first().pan,historyStack.length,box.saved.length]),[.42,2,1])
   await mini(()=>{if(box.open())box.apply()});await send();await send(ev,mini);await sync()
   eq('explicit reapply commits the retained field and pattern',await ev(()=>[box.first().pan,box.first().steps?.[3],historyStack.length,box.saved.length]),[.33,1,3,2])
   eq('mini closes after matching reply',await mini(()=>box.open()),false)
  })
  await test('stale mini play intent',async()=>{
   await reset(true);await mini(()=>{box.effect();box.act('play')});await ev(()=>command('play'));await send()
   eq('a stale mini play click never pauses a newer transport',await ev(()=>playing),true)
   await send(ev,mini);await sync();await mini(()=>dismiss());await send()
   eq('mini rejection also preserves newer transport on close',await ev(()=>playing),true)
  })
  await test('in-flight mini audio closes before resume',async()=>{
   await reset(true);await ev(()=>box.gate('resume'));await mini(()=>{box.effect();box.act('play')});await send();await wait(()=>box.waits.resume.started)
   await closeMini();await ev(()=>box.waits.resume.release())
   eq('mini window close retires the pending audio start',await ev(()=>[playing,pausedBeat,!!startingMix?.valid(),nodes.size]),[false,4,false,0])
  })
  await test('peer commit while FX draft is dirty',async()=>{
   await reset(true);await mini(()=>{box.effect();box.preset()});await ev(()=>setTrackFx(box.first().uid,{...fxDefaults(),hp:180}));await sync()
   eq('a peer FX edit preserves the unsaved draft and warns before replacement',await mini(()=>[box.open(),document.querySelector('#fx-hp')?.value,document.querySelector('.fx-note')?.textContent.includes('另一窗口')]),[true,'360',true])
   await mini(()=>{if(box.open())box.act('apply')});await send();await ev(()=>mixFX.flush());await send(ev,mini);await sync()
   eq('first Apply cannot silently overwrite a peer effect',await ev(()=>[fxState(box.first()).hp,historyStack.length]),[180,2])
   await mini(()=>{if(box.open())box.act('apply')});await send();await ev(()=>mixFX.flush());await send(ev,mini);await sync()
   eq('second Apply knowingly replaces the conflicted peer effect',await ev(()=>[fxState(box.first()).hp,historyStack.length]),[360,3])
  })
  await test('sliders update only changed response geometry',async()=>{
   await reset();await ev(()=>{
    box.effect()
    const curve=document.querySelector('#fxLine'),transport=box.el('play')
    box.path=curve.getAttribute('d');box.icon=transport.firstChild
    box.observer=new MutationObserver(()=>{});box.observer.observe(curve,{attributes:true,attributeFilter:['d']})
    const slider=document.querySelector('#fx-verb')
    for(let i=1;i<=24;i++){slider.value=i;slider.dispatchEvent(new Event('input',{bubbles:true}))}
    box.sameCurve=[box.observer.takeRecords().length,box.path===curve.getAttribute('d'),box.icon===transport.firstChild]
    const hp=document.querySelector('#fx-hp');hp.value='180';hp.dispatchEvent(new Event('input',{bubbles:true}))
    box.changedCurve=[box.observer.takeRecords().length,box.path!==curve.getAttribute('d')];box.observer.disconnect()
   })
   await ready()
   eq('24 reverb inputs avoid redundant filter and transport redraws',await ev(()=>box.sameCurve),[0,true,true])
   eq('filter updates the graph immediately',await ev(()=>box.changedCurve),[1,true])
   eq('rapid sweep previews only the final combined state',await ev(()=>box.calls.map(q=>[q.fx?.hp,q.fx?.verb])),[[180,.24]])
  })
  await test('editing aborted by track removal',async()=>{
   await reset();await ev(()=>{box.effect();box.gate('fx');box.preset();box.act('apply')});await wait(()=>box.waits.fx.started)
   await ev(async()=>{await command('remove',{uid:box.first().uid});box.waits.fx.release();await mixFX.flush()})
   eq('late apply cannot attach to a removed track',await ev(()=>[box.open(),mix.list.length,mixFX.pending(),historyStack.length,box.saved.length]),[false,0,false,2,1])
   await ev(()=>command('undo'));eq('undo preserves removed track without the canceled commit',await ev(()=>[mix.list.length,fxState(box.first()).hp,historyStack.length]),[1,0,1])
  })
  await test('native mini close leaves main trial alone',async()=>{
   await reset(true);await ev(()=>{box.effect();box.preset();box.act('play')});await wait(()=>box.wet()&&playing)
   await closeMini();eq('mini close preserves the running main trial and preview',await ev(()=>[box.open(),box.wet(),playing]),[true,true,true])
  })
  await test('local play intent interrupted by another seek',async()=>{
   await reset();await ev(()=>{box.effect();box.gate('fx');box.preset();box.act('play')});await wait(()=>box.waits.fx.started)
   await ev(async()=>{await command('seek',{p:.75});box.waits.fx.release()});await wait(()=>box.wet()&&!box.el('play').disabled)
   eq('a pending local preview cannot start after another seek',await ev(()=>[playing,pausedBeat]),[false,12])
  })
  await test('mini play intent overtaken by another seek',async()=>{
   await reset(true);await mini(()=>{box.effect();box.act('play')});await ev(()=>command('seek',{p:.5}));await send()
   eq('stale mini play intent cannot start at a newer seek',await ev(()=>[playing,pausedBeat]),[false,8])
  })
  await test('conflict warning remains explicit after toast fades',async()=>{
   await reset();await ev(async()=>{box.settings();document.querySelector('#pan').value='.21';await command('params',{uid:box.first().uid,params:{pan:.13}});box.apply();document.querySelector('#toast').hidden=true})
   eq('confirm overwrite remains visible after conflict toast fades',await ev(()=>document.querySelector('#modal [data-a="saveTrack"]')?.textContent.trim()||''),'确认覆盖')
  })
  await test('peer settings acknowledgement order',async()=>{
   await reset(true);await ev(()=>{
    box.confirmed=[];const send=rpc
    rpc=(op,args)=>{if(op==='$broadcast'&&args.data.op==='trackReady'&&!args.data.error)box.confirmed.push([box.first().pan,historyStack.length,box.saved.length]);return send(op,args)}
   })
   await mini(()=>{box.settings();document.querySelector('#pan').value='.51';box.apply()});await send();await send(ev,mini)
   eq('acceptance is sent after state, history and save are updated',await ev(()=>box.confirmed),[[.51,2,1]])
  })
  await collectErrors();eq('no browser exceptions',errors,[])
  console.log(JSON.stringify({browser:browser.version(),checks},null,2));await c.close()
  if(!process.argv.includes('--measure'))assert.deepEqual(checks.filter(q=>!q.ok),[])
 }finally{await browser.close()}
}
run().catch(e=>{console.error(e);process.exitCode=1})
