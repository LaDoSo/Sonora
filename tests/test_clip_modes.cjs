'use strict'
const {withStudio}=require('./studio_harness.cjs')
withStudio(async({page:p,eq,reset,miniPage})=>{
 await reset(0)
 await p.evaluate(async()=>{
  const original=rpc
  rpc=async(op,args)=>{
   const f=await original(op,args)
   if(op==='audio'&&args.kind==='shot'){
    const full=args.stretchBeats?Math.round(44100*60*args.stretchBeats/args.bpm):44100
    const [a,b]=args.trim??[0,1],n=Math.max(1,Math.round(full*b)-Math.round(full*a))
    const data=music().createBuffer(2,n,44100)
    buffers.set(f.path,data);Object.assign(f,{frames:n,duration:n/44100,beats:n/44100*args.bpm/60,full_frames:full,clip_frames:n,sample_rate:44100})
   }
   return f
  }
  await addClips([probe.sample(1,{kind:'shot',name:'With silence',category:'kick',duration:1,wave:[0,0,0,60,100,80,60,0,0,0]})],'drums')
  await addClips([probe.sample(2,{name:'Bass',category:'bass'})],'bass')
 })
 const group='.group[data-g="drums"]',lane=group+' .tape',clip=group+' .block[data-at="0"]',mode='#clipStretch'
 const edges=dir=>p.locator(group+' .block:not([data-copy]) .clipEdge[data-edge="'+dir+'"]').first()
 const px=async()=>((await p.locator(lane+' .tapeInner').boundingBox()).width/16)
 const shape=()=>p.evaluate(()=>{const t=mix.list[0];return {trim:t.trim??null,offset:t.offset,stretch:t.stretchBeats??null,frames:t.render.frames,full:t.render.full_frames,clip:clipBeats(t),wave:clipWave(t),copies:t.copies??null}})
 const near=(a,b,tol=.003)=>Math.abs(a-b)<=tol
 async function drag(target,dx,{shift=false,late=false,cancel=false}={}){
  const rect=await target.boundingBox(),x=rect.x+rect.width/2,y=rect.y+rect.height/2
  await p.mouse.move(x,y)
  if(shift)await p.keyboard.down('Shift')
  await p.mouse.down()
  if(late){await p.mouse.move(x+dx*.1,y,{steps:3});await p.waitForFunction(()=>slide?.block?.classList.contains('trimming'));await p.keyboard.down('Shift')}
  await p.mouse.move(x+dx,y,{steps:8})
  if(cancel)await p.keyboard.press('Escape')
  await p.mouse.up()
  if(shift||late)await p.keyboard.up('Shift')
  await p.waitForFunction(()=>mix.list.every(t=>!t.pending))
 }
 eq('default trim mode, explicit stretch switch is off',await p.locator(mode).getAttribute('aria-pressed'),'false')
 const full=await shape()
 await drag(edges('right'),-.5*await px())
 let x=await shape()
 eq('right trim removes tail, keeps original tempo and separate source length',[near(x.trim?.[0],0),near(x.trim?.[1],.75),near(x.clip,1.5),x.stretch,x.offset,x.full],[true,true,true,null,0,44100])
 eq('render cache and wave both represent the shorter source window',[Math.abs(x.frames-33075)<100,x.wave.length<full.wave.length],[true,true])
 await drag(edges('left'),.5*await px())
 x=await shape()
 eq('left trim keeps the right time endpoint and does not stretch',[near(x.trim?.[0],.25),near(x.trim?.[1],.75),near(x.offset,.5),near(x.clip,1),x.stretch,Math.abs(x.frames-22050)<110],[true,true,true,true,null,true])
 await p.keyboard.press('Control+z');await p.waitForFunction(()=>!mix.list[0].pending)
 let u=await shape();eq('undo trim restores previous window',[near(u.offset,0),near(u.trim?.[1],.75),near(u.trim?.[0],0)],[true,true,true])
 await p.keyboard.press('Control+y');await p.waitForFunction(()=>!mix.list[0].pending)
 eq('redo trim restores previous exact cropped geometry',await shape(),x)
 await drag(edges('left'),-.5*await px())
 x=await shape();eq('outward left edge restores head without speeding it up',[near(x.offset,0),near(x.trim?.[0],0),x.stretch],[true,true,null])
 await drag(edges('right'),.8*await px())
 x=await shape();eq('outward right edge never exceeds available source and restores original',[x.trim,x.stretch,near(x.clip,2),x.frames],[null,null,true,44100])
 await p.locator(mode).click()
 eq('stretch mode visibly enabled and persisted in preferences',await p.evaluate(()=>[prefs.clipStretch,$('#clipStretch').getAttribute('aria-pressed')]),[true,'true'])
 await drag(edges('right'),1*await px())
 x=await shape()
 eq('stretch on performs original real length change, no crop',[x.stretch,x.trim,x.frames],[3,null,66150])
 await p.locator(mode).click()
 await drag(edges('right'),-.75*await px())
 x=await shape()
 eq('trimming an already stretched clip preserves algorithm/rate',[x.stretch,near(x.trim?.[1],.75),near(x.clip,2.25),x.full],[3,true,true,66150])
 await drag(edges('right'),.4*await px(),{cancel:true})
 eq('Escape cancels trim preview with no mutation',await shape(),x)
 await drag(edges('right'),4*await px(),{late:true})
 const y=await shape()
 eq('late Shift from trim edge creates only same-track copy and leaves window intact',[y.trim,y.stretch,y.offset,y.copies],[x.trim,x.stretch,x.offset,[4]])
 await p.locator(group+' .block:not([data-copy])').first().click({button:'right',position:{x:1,y:12}})
 await p.locator('[data-a="m.resetTrim"]').click();await p.waitForFunction(()=>!mix.list[0].pending)
 x=await shape();eq('reset trim leaves the stretch and all copies untouched',[x.trim,x.stretch,x.frames,x.copies],[null,3,66150,[4]])
 const lr=await p.locator(lane).boundingBox(),mx=lr.x+lr.width*.65,my=lr.y+lr.height/2
 const snapshot=()=>p.evaluate(({mx})=>{
  const tape=$( '.group[data-g="drums"] .tape'),r=timelineRect(tape),rect=n=>{const b=$(n).getBoundingClientRect();return [b.width,b.height]}
  return {anchor:(mx-r.left)*mixLen()/r.width,view:tape.closest('.group').localView,inner:r.width,lane:rect('.group[data-g="drums"] .tape'),side:rect('.sidebar'),ideas:rect('#ideas'),other:rect('.group[data-g="bass"] .tapeInner'),dpr:devicePixelRatio,vscale:visualViewport.scale,iw:innerWidth,font:getComputedStyle($('.sidebar')).fontSize,calls:probe.requests.length,history:historyStack.length}
 },{mx})
 const before=await snapshot()
 await p.mouse.move(mx,my);await p.keyboard.down('Control');await p.mouse.wheel(0,-120);await p.keyboard.up('Control')
 await p.waitForFunction(()=>$('.group[data-g="drums"]').localView.zoom>1)
 const after=await snapshot()
 eq('Ctrl wheel increases only hovered timeline and preserves cursor beat',[after.inner>before.inner,near(after.anchor,before.anchor,.025),after.view.zoom>1],[true,true,true])
 eq('sidebars and other group and page/device zoom remain unchanged',[after.side,after.ideas,after.other,after.lane,after.dpr,after.vscale,after.iw,after.font,after.calls,after.history],[before.side,before.ideas,before.other,before.lane,before.dpr,before.vscale,before.iw,before.font,before.calls,before.history])
 const side=await p.locator('.sidebar').boundingBox()
 await p.mouse.move(side.x+12,side.y+80);await p.keyboard.down('Control');await p.mouse.wheel(0,-250);await p.keyboard.up('Control')
 let stable=await snapshot()
 eq('Ctrl wheel over sidebar never globally zooms',[stable.inner,stable.side,stable.dpr,stable.iw],[after.inner,after.side,after.dpr,after.iw])
 await p.mouse.move(mx,my);await p.keyboard.down('Control');await p.mouse.wheel(0,500);await p.keyboard.up('Control')
 await p.waitForFunction(()=>$('.group[data-g="drums"]').localView.zoom===1)
 stable=await snapshot()
 eq('zoom out restores full timeline and zero pan',[stable.view.zoom,stable.view.start,stable.inner],[1,0,before.inner])
 const w=await miniPage()
 eq('mini also has the stretch mode switch',await w.locator(mode).getAttribute('aria-pressed'),'false')
 await w.close()
 console.log('CLIP_MODES_BROWSER_OK')
})
