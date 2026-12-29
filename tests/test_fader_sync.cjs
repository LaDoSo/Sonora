'use strict'
// From the source root: node tests/test_fader_sync.cjs [web]
const {withStudio}=require('./studio_harness.cjs')
const track='.track [data-param="gain"]',group='.populated .groupTitle [data-param="gain"]'
async function drag(w,selector,index=0){
 const input=w.locator(selector).nth(index),box=await input.boundingBox()
 await input.evaluate(el=>window.held=el)
 const move=ratio=>w.mouse.move(box.x+box.width*ratio,box.y+box.height/2,{steps:4})
 await move(.52);await w.mouse.down();await move(.22)
 return {before:+await input.inputValue(),status:()=>input.evaluate(el=>[el===held,document.activeElement===el,+el.value]),
   async finish(){await move(.86);await w.mouse.up();return +await input.inputValue()}}
}
async function run({page:p,reset,miniPage,eq}){
 const hold=async()=>{await p.evaluate(()=>probe.hold(3));await p.waitForFunction(()=>probe.gates[3].started)}
 const release=()=>p.evaluate(async()=>{probe.gates[3].release();await probe.jobs[3].wait})
 const send=async(w,data)=>w.evaluate(data=>acceptMix(data),data||await p.evaluate(()=>probe.packet()))
 const persisted=()=>p.evaluate(()=>({gain:mix.list.at(-1).gain,saved:probe.saves.at(-1).list.at(-1).gain,previous:historyStack.at(-1).list.at(-1)?.gain}))
 for(const failed of [false,true]){
  const tag=failed?'failed render':'ready render'
  await reset();await hold();if(failed)await p.evaluate(()=>probe.failures[3]=true)
  const d=await drag(p,track,2);await release()
  eq(tag+' keeps dragged input',await d.status(),[true,true,d.before])
  const value=await d.finish();eq(tag+' pointer keeps moving',value>1.1,true)
  eq(tag+' commits once with real undo value',await persisted(),{gain:value,saved:value,previous:.75})
  eq(tag+' updates label and availability',await p.evaluate(()=>{const row=$$('.track').at(-1);return [$('.trackName small',row).textContent,$('.trackPlay',row).disabled,$('.fxSwitch',row).disabled]}),[failed?'同步失败 · 设置':'120 BPM',failed,failed])
 }
 await reset()
 const d=await drag(p,track,1)
 await p.evaluate(()=>command('params',{uid:mix.list[1].uid,params:{offset:1}}))
 eq('offset preserves control',await d.status(),[true,true,d.before])
 eq('offset commit does not persist transient gain',await p.evaluate(()=>[probe.saves.at(-1).list[1].gain,historyStack.at(-1).list[1].gain]),[.75,.75])
 const gain=await d.finish();eq('offset and fader independently persisted',await persisted(),{gain,saved:gain,previous:.75})
 await p.evaluate(()=>command('undo'));eq('undo gain keeps offset',await p.evaluate(()=>[mix.list[1].gain,mix.list[1].offset]),[.75,1])
 await p.evaluate(()=>command('undo'));eq('undo offset does not revive transient gain',await p.evaluate(()=>[mix.list.length,mix.list[1]?.gain,mix.list[1]?.offset]),[2,.75,0])
 await reset();const settings=p.locator('.track button[data-a="m.params"]').first()
 await settings.click();await p.locator('#tPitch').fill('3');await p.locator('[data-a="saveTrack"]').click()
 await p.waitForFunction(()=>!mix.list[0].pending)
 eq('applied pitch keeps focus on settings',await settings.evaluate(el=>document.activeElement===el),true)
 for(const kind of ['existing','new','group']){
  await reset();await hold();const w=await miniPage(),index=kind==='new'?2:0
  const stale=await p.evaluate(()=>probe.packet()),selector=kind==='group'?group:track
  const d=await drag(w,selector,index);await w.evaluate(()=>Promise.all(sent))
  await send(w,stale);eq(kind+' stale state cannot rewind mini drag',await d.status(),[true,true,d.before])
  await release();await send(w);eq(kind+' remote render preserves mini drag',await d.status(),[true,true,d.before])
  const value=await d.finish();await w.evaluate(()=>Promise.all(sent));await send(w)
  eq(kind+' remote drag can move to end',value>(kind==='group'?.75:1.1),true)
  eq(kind+' remote drag commits and undoes',await p.evaluate(({kind,index})=>{
   const gain=m=>kind==='group'?(m.faders.other?.gain??1):m.list[index]?.gain
   return [gain(mix),gain(probe.saves.at(-1)),gain(historyStack.at(-1))]
  },{kind,index}),[value,value,kind==='group'?1:.75])
  eq(kind+' latest mini value',+await w.locator(selector).nth(index).inputValue(),value)
  await w.close()
 }
 await reset();const w=await miniPage(),bpm=w.locator('#mixBpm');await bpm.fill('13')
 await p.evaluate(()=>addClips([probe.sample(3)]));await send(w)
 eq('in-progress tempo survives append',await bpm.evaluate(el=>[el.value,document.activeElement===el]),['13',true])
 await bpm.fill('132');await w.keyboard.press('Tab');await w.evaluate(()=>Promise.all(sent));await send(w)
 eq('tempo sync after editing',await w.evaluate(()=>[mix.tempo,$('#mixBpm').value]),[132,'132'])
 await w.close()
}
withStudio(run).catch(e=>{console.error(e);process.exitCode=1})
