const {chromium}=require(process.env.PLAYWRIGHT_CORE || 'playwright-core');const fs=require('node:fs');const path=require('node:path');const assert=require('node:assert/strict');const folder=path.resolve(process.argv[2]||'web')
const root='https://unit.invalid/';
;(async()=>{
  const browser=await chromium.launch({channel:'msedge',headless:true,args:['--mute-audio','--autoplay-policy=no-user-gesture-required','--disable-background-networking']});
  try {
    const failures=[],errors=[]
    function eq(label,actual,expected){try{assert.deepEqual(actual,expected);console.log('ok',label)}catch(e){failures.push(label);console.error('FAIL',label,{actual,expected})}}
    const context=await browser.newContext({viewport:{width:1440,height:900}})
    const page=await context.newPage(),miniPage=await context.newPage();await miniPage.setViewportSize({width:460,height:490})
    for(const p of [page,miniPage]){p.setDefaultTimeout(4800);p.on('pageerror',e=>errors.push(e.message))}
    await context.route('**/*',route=>{
     const u=new URL(route.request().url()),file=u.pathname.slice(1)||'index.html';if(u.origin+'/'!==root)return route.abort()
     if(file==='main.js')return route.fulfill({contentType:'text/javascript',body:fs.readFileSync(path.join(folder,file),'utf8').replace('boot().catch(fail)','if(!mini)mountLibrary()')})
     return route.fulfill({path:path.join(folder,file)})
    })
    await page.goto(root)
    const ev=(f,a)=>page.evaluate(f,a);const click=s=>page.locator(s).first().click();
    await ev(async()=>{
      window.audit=[];window.pausedClip=true; window.fakePeak=.25;window.mixSaved=[];
      rpc=async(op,args={})=>{
       audit.push({op,args:structuredClone(args)})
       if(op==='audio'){
         if(pausedClip)await new Promise(r=>window.releaseClip=r)
         const key=args.path+'-'+JSON.stringify(args.fx||'');const b=music().createBuffer(2,44100*3,44100);const mark=40+Number(args.path.match(/[0-9]+/)[0]);b.getChannelData(0)[mark]=fakePeak;b.getChannelData(1)[mark]=fakePeak;buffers.set(key,b);
         return {path:key,peak:fakePeak,duration:3,frames:b.length,beats:6}
       }
       if(op==='headroom')return {output_gain:1,peak:.75}
       if(op==='export')return {paths:args.tracks.map((t,i)=>'unit'+i+'.wav')}
       if(op==='save')mixSaved.push(structuredClone(args.v))
       return true
      }
      recommendations=refreshSuggestions=()=>{}
      $('#library').hidden=true;$('#studio').hidden=false;view='studio';enterStudio();
      window.sample=(id,ext={})=>({id,name:'test'+id,path:'X:/fixture-'+id+'.wav',wave:[0,10,20],state:1,category:'other',kind:'loop',duration:3,bpm:120,...ext})
      window.added=addClips([sample(1)],'other');
    })

    await page.waitForFunction(()=>!!window.releaseClip)

    const pending=()=>ev(()=>({pending:mix.list.at(-1).pending,label:$$('.trackName small').at(-1).textContent,export:!$('[data-a="m.tracks"]').disabled,play:!$('[data-a="m.play"]').disabled}))
    eq('first pending',await pending(),{pending:true,label:'对齐中…',export:false,play:false})
    await ev(async()=>{pausedClip=false;releaseClip();await added})
    eq('first ready',await pending(),{pending:false,label:'120 BPM',export:true,play:true})
    const state=(p=page)=>p.evaluate(()=>[playing,!!previewUid,$('.trackPlay').getAttribute('aria-pressed'),$('.track').classList.contains('previewing')])
    const preview=async()=>{await click('.trackPlay');await page.waitForFunction(()=>!!trackPreview?.source)}
    const play=async()=>{await click('[data-a="m.play"]');await page.waitForFunction(()=>playing)}
    const stop=async()=>{await click('[data-a="m.stop"]');await page.waitForFunction(()=>!playing)}
    const off=[false,false,'false',false],on=[true,false,'false',false],solo=[false,true,'true',true]
    await preview();eq('single preview',await state(),solo)
    await play();eq('preview to mix',await state(),on)
    await stop();eq('mix to stop',await state(),off)
    await preview();await click('.ruler');eq('preview to seek',await state(),off)
    await preview();await stop();eq('preview to stop',await state(),off)
    await page.locator('.track [data-param=gain]').first().press('ArrowRight')
    eq('keyboard prior and submitted gain',await ev(()=>[historyStack.at(-1).list[0].gain,mix.list[0].gain,mixSaved.at(-1).list[0].gain]),[.75,.76,.76])
    await click('[data-a="m.undo"]');eq('undo gain',await ev(()=>mix.list[0].gain),.75)
    await click('[data-a="m.redo"]');eq('redo gain',await ev(()=>mix.list[0].gain),.76)
    const range=page.locator('.track [data-param=gain]').first(),box=await range.boundingBox();const saves=await ev(()=>mixSaved.length)
    await page.mouse.move(box.x+box.width/2,box.y+box.height/2);await page.mouse.down();await page.mouse.move(box.x+box.width*.72,box.y+box.height/2,{steps:5})
    eq('no persistence while moving',await ev(()=>mixSaved.length),saves)
    await page.mouse.up();eq('save once per commit',await ev(()=>mixSaved.length),saves+1)
    await click('[data-a="m.undo"]');eq('pointer undo',await ev(()=>mix.list[0].gain),.76)
    await page.locator('.groupTitle [data-param=gain]').first().press('ArrowLeft')
    eq('group undo origin',await ev(()=>[historyStack.at(-1).faders.other?.gain??1,mix.faders.other.gain]),[1,.99])
    await click('[data-a="m.undo"]');eq('group undo',await ev(()=>mix.faders.other?.gain??1),1)
    await play();const clock=await ev(()=>beginTime)
    await ev(()=>{window.releaseClip=null;pausedClip=true;window.added=addClips([sample(2)],'other',false,{fromBrowser:true})})
    await page.waitForFunction(()=>!!window.releaseClip)
    eq('append pending keeps pause enabled',await pending(),{pending:true,label:'对齐中…',export:false,play:true})
    await ev(async()=>{pausedClip=false;releaseClip();await added})
    eq('append keeps current clock',await ev(()=>[playing,beginTime,faders.size]),[true,clock,2]);await stop()
    const level=await ev(async()=>{
      fakePeak=.75;await prepare(mix.list);await playMix();const previous=audit.filter(q=>q.op==='headroom').length
      dragLevelAt=-100
      await command('adjust',{uid:mix.list[0].uid,k:'gain',value:1,preview:true})
      const coarse=dryGain
      await command('adjust',{uid:mix.list[0].uid,k:'gain',value:1,orig:.76})
      leaveStudio();view='all';await new Promise(r=>setTimeout(r,450))
      const result={conservative:coarse<1,actual:dryGain,requests:audit.filter(q=>q.op==='headroom').length-previous,playing}
      view='studio';enterStudio();stopMix(true);return result
    })
    eq('leave studio during gain calibration',level,{conservative:true,actual:1,requests:1,playing:true})
    await miniPage.goto(root+'?mini=1')
    await miniPage.exposeFunction('postMain',data=>page.evaluate(data=>onEvent({event:'peer',data}),data))
    await page.exposeFunction('postMini',data=>miniPage.evaluate(data=>onEvent({event:'peer',data}),data))
    await ev(()=>{const old=rpc;rpc=(op,args)=>op==='$broadcast'?postMini(args.data):old(op,args)})
    await miniPage.evaluate(async()=>{rpc=(op,args)=>op==='$broadcast'?postMain(args.data):Promise.resolve(true);await boot()})
    await miniPage.waitForFunction(()=>mix.list.length===2)
    const miniClick=s=>miniPage.locator(s).first().click()
    await miniClick('.trackPlay');await miniPage.waitForFunction(()=>!!previewUid);eq('mini preview',await state(miniPage),solo)
    await miniClick('[data-a="m.play"]');await miniPage.waitForFunction(()=>playing);eq('mini play',await state(miniPage),on);eq('main follows mini play',await state(),on)
    await miniClick('.ruler');await page.waitForFunction(()=>playhead()>=7);await miniPage.waitForFunction(()=>pausedBeat>=7)
    const miniBeat=await miniPage.evaluate(()=>pausedBeat+(performance.now()-miniTime)/1000*mix.tempo/60),actual=await ev(()=>playhead())
    eq('playhead clock within 1/3 beat',Math.abs(miniBeat-actual)<1/3,true)
    await miniClick('[data-a="m.stop"]');await miniPage.waitForFunction(()=>!playing&&!pausedBeat)
    eq('main stop from mini',await state(),off)
    await miniPage.locator('.track [data-param=gain]').first().press('ArrowLeft');await miniPage.waitForFunction(()=>mix.list[0].gain===.99)
    eq('main gain from mini',await ev(()=>[mix.list[0].gain,historyStack.at(-1).list[0].gain]),[.99,1]);await miniClick('[data-a="m.undo"]')
    await miniPage.waitForFunction(()=>mix.list[0].gain!==.99);eq('mini gain undo',await ev(()=>mix.list[0].gain),1)
    await ev(async()=>{miniOpen=false;await command('clear');fakePeak=.02;await addClips(Array.from({length:32},(_,i)=>sample(i+11)),'other')})
    await play();eq('32 live tracks',await ev(()=>[mix.list.length,faders.size,nodes.size>=32]),[32,32,true]);await stop();eq('release all live tracks',await ev(()=>[faders.size,nodes.size]),[0,0])
    await click('.track [data-a="m.mute"]');await click('[data-a="m.tracks"]')
    eq('export only audible tracks',await ev(()=>{const a=audit.filter(q=>q.op==='export').at(-1).args;return [a.tracksMode,a.scope.length,a.tracks.length,rendered.length]}),[true,31,31,31])
    const drag=async sel=>{const b=await page.locator(sel).first().boundingBox();await page.mouse.move(b.x+20,b.y+12);await page.mouse.down();await page.mouse.move(b.x+34,b.y+11,{steps:3});await page.mouse.up()}
    await drag('[data-drag="output"]');await drag('[data-drag="sources"]')
    eq('drag payload exported versus original',await ev(()=>audit.filter(q=>q.op==='$drag').map(q=>q.args.paths.length)),[31,32])
    eq('browser runtime errors',errors,[])
    assert.deepEqual(failures,[])
   }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1})
