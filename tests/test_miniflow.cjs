'use strict'
// node tests/test_miniflow.cjs [web]. Silent Web Audio, WebView packets delivered on demand.
const {withStudio}=require('./studio_harness.cjs')
withStudio(async({page:p,reset,eq,miniPage})=>{
 const play='[data-a="m.play"]',stop='[data-a="m.stop"]',track='.trackPlay'
 const ev=(fn,arg)=>p.evaluate(fn,arg)
 const main=()=>ev(()=>[playing,auditionId(),mix.list.findIndex(t=>t.uid===previewUid)])
 const send=(page,packet)=>page.evaluate(data=>onEvent({event:'peer',data}),packet)
 const status=page=>page.evaluate(()=>[playing,!!previewUid,$('[data-a="m.play"]').disabled])
 const packet=()=>ev(()=>{broadcastMix(true);return probe.events.splice(0).filter(e=>e.op==='mix').at(-1)})
 const sync=async w=>send(w,await packet())
 const close=async w=>{await w.close();await ev(()=>onEvent({event:'miniClosed'}))}
 const open=async()=>{const w=await miniPage();await sync(w);return w}
 const click=async(w,s,i=0)=>{
  await w.locator(s).nth(i).evaluate(el=>el.click())
  await w.evaluate(()=>Promise.all(sent.splice(0)))
 }
 const press=async w=>{await w.keyboard.press('Space');await w.evaluate(()=>Promise.all(sent.splice(0)))}
 const follow=id=>ev(id=>auditionClip(probe.sample(id)),id)
 const hold=async id=>{
  await ev(id=>{probe.gate(id);probe.start(id,auditionClip(probe.sample(id)))},id)
  await p.waitForFunction(id=>!!probe.gates[id].started,id)
 }
 const release=id=>ev(async id=>{probe.gates[id].release();await probe.jobs[id].wait},id)
 const halt=()=>ev(()=>command('stop'))
 const off=[false,null,-1]
 await reset(2);let w=await open()
 await follow(10);await sync(w);eq('mini sees active monitor',await status(w),[true,false,false])
 await halt();await click(w,play);eq('stale mini pause cannot restart the rack',await main(),off)
 await halt();await sync(w);await follow(11);await click(w,play)
 eq('stale mini play cannot pause newly selected monitor',await main(),[true,11,-1])
 await halt();await sync(w);await click(w,track);await sync(w)
 eq('mini sees track preview',await status(w),[false,true,false])
 await follow(12);await click(w,track)
 eq('stale end-preview cannot undo a switch to a monitor',await main(),[true,12,-1])
 await halt();await sync(w);await click(w,track);await sync(w)
 await ev(()=>command('preview',{uid:mix.list[1].uid}));await click(w,track)
 eq('stale end-preview cannot restart the old track over the new one',await main(),[false,null,1])
 await halt();await sync(w);await ev(()=>command('preview',{uid:mix.list[0].uid}));await click(w,track)
 eq('stale preview start cannot stop a current preview of that track',await main(),[false,null,0])
 await halt();await sync(w);await click(w,track);await click(w,track,1)
 eq('fast selection of another track is intentional',await main(),[false,null,1])
 await sync(w);await click(w,track,1);eq('current end-preview stops only the active track',await main(),off)
 await halt();await sync(w);await click(w,track);await click(w,play)
 eq('fast preview to mix still starts the rack',await main(),[true,null,-1])
 await halt();await sync(w);await follow(13);await hold(14);await click(w,stop);await release(14)
 eq('explicit stop wins even before the next snapshot',await main(),off)
 await follow(15);await sync(w);await hold(16);await press(w);await release(16)
 eq('Space pauses the arriving choice without autoplay',await main(),[false,16,-1])
 await sync(w);await press(w);eq('Space resumes the new choice',await main(),[true,16,-1])
 const stale=await packet();await halt();await sync(w);await send(w,stale)
 eq('delayed mix packet cannot roll back the mini',await status(w),[false,false,false])
 await sync(w)
 // Hold genuine button packets while the native mini view is closed or replaced.
 const late=await w.evaluate(()=>{
  const list=[];rpc=(op,args)=>{if(op==='$broadcast')list.push(args.data);return Promise.resolve(true)}
  for(const s of ['.trackPlay','[data-a="m.play"]','[data-a="m.stop"]'])$(s).click()
  return list
 })
 eq('actual packets captured',late.map(d=>d.act),['preview','play','stop'])
 await close(w);await send(p,late[0]);eq('closed mini cannot restart a track',await main(),off)
 await halt();await send(p,late[1]);eq('closed mini cannot restart the rack',await main(),off)
 await halt();w=await open();await send(w,stale)
 eq('reopened mini rejects the old view',await status(w),[false,false,false])
 await send(p,late[0]);eq('reopening cannot revive queued preview',await main(),off)
 await halt();await send(p,late[1]);eq('reopening cannot revive queued play',await main(),off)
 await halt();await follow(17);await sync(w);await send(p,late[2])
 eq('prior mini cannot stop the new monitor',await main(),[true,17,-1])
 await halt();await follow(18);await close(w);eq('closing a mirror preserves main transport',await main(),[true,18,-1])
 w=await open();eq('reopened mirror reflects current playback',await status(w),[true,false,false])
 await click(w,stop);eq('current session can stop it',await main(),off);await close(w)
 await reset(0);await ev(()=>probe.hold(1));await p.waitForFunction(()=>probe.gates[1].started)
 await follow(20);await ev(()=>command('play'));w=await open()
 eq('ready monitor enables resume while tracks align',await Promise.all([status(p),status(w)]),[[false,false,false],[false,false,false]])
 await click(w,play);eq('mini resumes a paused monitor while a layer aligns',await main(),[true,20,-1])
 await halt();await sync(w);eq('no ready monitor leaves play disabled',await status(w),[false,false,true])
 await follow(21);await sync(w);await hold(22);await click(w,play);await sync(w)
 eq('paused load disables resume on both windows',await Promise.all([status(p),status(w)]),[[false,false,true],[false,false,true]])
 // The load completing while paused changes readiness without starting the clock.
 const deliver=async()=>{
  const latest=await ev(async()=>{await new Promise(resolve=>setTimeout(resolve,110));return probe.events.splice(0).filter(e=>e.op==='mix').at(-1)})
  if(latest)await send(w,latest)
 }
 await release(22);await deliver()
 eq('paused load completion enables both buttons without autoplay',await Promise.all([status(p),status(w)]),[[false,false,false],[false,false,false]])
 await ev(()=>stopAudition());await deliver()
 eq('cancel the paused monitor to disable both buttons',await Promise.all([status(p),status(w)]),[[false,false,true],[false,false,true]])
 await release(1);await sync(w);eq('layer completion keeps manual stop',await main(),off)
 eq('layer completion enables both buttons',await Promise.all([status(p),status(w)]),[[false,false,false],[false,false,false]])
 await close(w)
}).catch(e=>{console.error(e);process.exitCode=1})
