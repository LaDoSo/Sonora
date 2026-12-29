'use strict'
// Run node tests/test_gain_owner.cjs [web]. Two isolated pages plus Web Audio.
const {withStudio}=require('./studio_harness.cjs')
const track='.track [data-param=gain]',group='.populated .groupTitle [data-param=gain]'
const input=(w,i)=>i===2?w.locator(group).first():w.locator(track).nth(i)
async function settle(w){
 await w.evaluate(()=>new Promise(r=>setTimeout(r,12)))
 await w.evaluate(()=>Promise.all(window.sent||[]))
}
async function drag(w,i=0,x=.01){
 const el=input(w,i),b=await el.boundingBox()
 const move=x=>w.mouse.move(b.x+b.width*x,b.y+b.height/2)
 await move(i===2?.98:.5);await w.mouse.down();await move(x);await settle(w)
 return move
}
async function release(w,blur=false){
 if(blur)await w.evaluate(()=>window.dispatchEvent(new Event('blur')))
 await w.mouse.up();await settle(w)
}
async function run({page:p,reset,miniPage,eq}){
 const base=[.75,.75,1],zero=[0,.75,1],pair=[0,0,1],groupZero=[.75,.75,0]
 const start=async(initial=false)=>{
  await reset();await p.evaluate(async initial=>{
   if(initial)await command('adjust',{uid:mix.list[0].uid,k:'gain',value:1.16})
   window.counts=[stamp,historyStack.length,probe.saves.length]
   await command('play')
  },initial)
  const w=await miniPage();await p.evaluate(()=>{broadcastMix(true);probe.events=[]});return w
 }
 // Deliver actual main-to-mini packets on demand, including delayed interruption.
 const inbox=()=>p.evaluate(()=>probe.events.splice(0))
 const deliver=(w,packets)=>w.evaluate(async packets=>{
  for(const data of packets)await onEvent({event:'peer',data})
 },packets)
 const sync=async w=>{await p.evaluate(()=>broadcastMix(true));await deliver(w,await inbox())}
 const ui=(w,i=0)=>input(w,i).evaluate(el=>[+el.value,!!el.draggingGain,el.gainAtPress??null])
 const check=async(label,live,saved=live,pending=[],writes=0,history=writes,redo=0)=>{
  // Read the actual node after ten smoothing time constants on the audio clock.
  const after=await p.evaluate(()=>context.currentTime+.12)
  await p.waitForFunction(after=>context.currentTime>=after,after,{polling:20})
  const actual=await p.evaluate(()=>{
   const levels=m=>[m.list[0]?.gain,m.list[1]?.gain,m.faders.other?.gain??1]
   return {live:levels(mix),snapshot:levels(snapshot()),saved:levels(probe.saves.at(-1)),
    pending:[...mix.list,mix.faders.other].flatMap((a,i)=>gainOrigins.has(a)?[i]:[]),
    counts:[stamp-counts[0],historyStack.length-counts[1],probe.saves.length-counts[2],future.length],
    audio:mix.list.map(t=>+faders.get(t.uid).gain.gain.value.toFixed(2))}
  })
  eq(label,actual,{live,snapshot:saved,saved,pending,counts:[writes,history,writes,redo],audio:live.slice(0,2).map(v=>v*live[2])})
 }
 for(const [firstMini,kind,i] of [[false,'blur',0],[true,'blur',0],[false,'release',0],[true,'release',0],[true,'blur',2]]){
  const w=await start(),a=firstMini?w:p,b=firstMini?p:w,levels=i===2?groupZero:zero
  const tag=(firstMini?'mini':'main')+' first '+kind+(i===2?' group':' track')
  const old=await drag(a,i);await drag(b,i)
  await check(tag+' same value still previewing',levels,base,[i])
  if(kind==='release')await old(1.1)
  await release(a,kind==='blur') // The old window has not received any interrupts yet.
  await check(tag+' old gesture cannot change active audio',levels,base,[i])
  await release(b);await sync(w)
  await check(tag+' one real commit',levels,levels,[],1)
  eq(tag+' both windows released',await Promise.all([ui(p,i),ui(w,i)]),[[0,false,null],[0,false,null]])
  eq(tag+' undo origin',await p.evaluate(i=>{const prior=historyStack.at(-1);return i===2?prior.faders.other?.gain??1:prior.list[0]?.gain},i),base[i])
  await w.close()
 }
 for(const [i,local] of [[0,null],[2,null],[0,1],[0,0]]){
  const w=await start(),tag='close mini '+i+' with main '+local
  await drag(w,i);if(local!=null)await drag(p,local)
  await w.close();await p.evaluate(()=>onEvent({event:'miniClosed'}))
  const levels=base.slice();if(local!=null)levels[local]=0
  await check(tag+' rolls back only the closing window',levels,base,local==null?[]:[local])
  if(local!=null){await release(p);await check(tag+' local thumb still commits',levels,levels,[],1)}
 }
 for(const miniHolds of [false,true]){
  const w=await start(true),a=miniHolds?w:p,b=miniHolds?p:w,tag=miniHolds?'main undo':'mini undo',edited=[1.16,.75,1]
  const move=await drag(a);await b.keyboard.press('Control+z');await settle(b)
  await check(tag+' atomically restores saved gain',base,base,[],1,-1,1)
  await move(1.1);await release(a);await sync(w)
  await check(tag+' late release preserves redo',base,base,[],1,-1,1)
  eq(tag+' thumbs after undo',await Promise.all([ui(p),ui(w)]),[[.75,false,null],[.75,false,null]])
  await b.keyboard.press('Control+y');await settle(b);await sync(w)
  await check(tag+' redo restores last commit',edited,edited,[],2,0)
  await w.close()
 }
 {
  const w=await start();await drag(p);await drag(w,1)
  await check('two separate thumbs can preview the same value',pair,base,[0,1])
  await release(p);await check('committing one keeps the other transient',pair,zero,[1],1)
  await release(w);await check('two independent gain commits',pair,pair,[],2)
  await p.keyboard.press('Control+z');await check('independent undo',zero,zero,[],3,1,1)
  await w.close()
 }
 {
  const w=await start();await drag(w);await drag(p,0,1.1);const old=await inbox()
  await release(w,true);await check('different values keep the latest owner',[1.5,.75,1],base,[0])
  await drag(w);await deliver(w,old)
  eq('late interruption cannot end the next drag',await ui(w),[0,true,.75])
  await release(p);await release(w,true);await sync(w)
  await check('cancel after two handoffs returns to the original gain',base)
  await w.close()
 }
 {
  const w=await start(true),move=await drag(w);await p.keyboard.press('Control+z');await sync(w)
  eq('delivered interrupt releases held mini thumb',await ui(w),[.75,false,null])
  await move(1.1);await release(w);await check('held mouse cannot restart after interrupt',base,base,[],1,-1,1)
  await input(w,0).press('ArrowRight');await settle(w);await sync(w)
  await check('fresh keyboard gesture still works',[.76,.75,1],[.76,.75,1],[],2,0)
  await w.close()
 }
 for(const hasRedo of [false,true]){
  const w=await start(hasRedo),tag=hasRedo?'redo during drag':'empty redo during drag'
  if(hasRedo){await p.keyboard.press('Control+z');await sync(w)}
  const move=await drag(w);await p.keyboard.press('Control+y')
  const levels=hasRedo?[1.16,.75,1]:base,writes=hasRedo?2:0
  await check(tag+' clears preview before any save',levels,levels,[],writes,0)
  await move(1.1);await release(w);await sync(w)
  await check(tag+' ignores late release',levels,levels,[],writes,0)
  await w.close()
 }
 {
  const w=await start();await drag(p);await drag(w,2)
  await check('track and its group retain separate previews',[0,.75,0],base,[0,2])
  await release(w,true);await check('group blur retains independent track preview',zero,base,[0])
  await release(p,true);await sync(w);await check('both windows cancel without saving',base)
  await w.close()
 }
 {
  const w=await start()
  await w.evaluate(()=>{
   const original=rpc;window.heldPackets=[]
   rpc=(op,v)=>{
    if(op==='$broadcast'&&v.data.act==='adjust'){heldPackets.push(v.data);return Promise.resolve(true)}
    return original(op,v)
   }
  })
  await drag(w);await release(w)
  const late=await w.evaluate(()=>heldPackets)
  eq('real input and change were queued before close',late.some(m=>m.v.preview)&&late.some(m=>!m.v.preview),true)
  await w.close();await p.evaluate(()=>onEvent({event:'miniClosed'}));await deliver(p,late)
  await check('closed window cannot send a late gain edit',base)
 }
}
withStudio(run).catch(e=>{console.error(e);process.exitCode=1})
