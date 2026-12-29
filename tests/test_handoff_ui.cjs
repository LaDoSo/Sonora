'use strict'
// The real card, replaceClip and addCard paths with muted Web Audio.
const {withStudio}=require('./studio_harness.cjs')
withStudio(async({page,reset,eq})=>{
 async function open(ext={}){
  await reset(0)
  await page.evaluate(ext=>{
   const card=probe.sample(37,{match:'exact',styles:[],tags:[],category:'kick',kind:'shot',duration:.08,...ext})
   ghosts=[card];$('#suggestions').innerHTML=recCard(card,0);drawAudition()
   const orig=rpc
   rpc=async(op,args)=>{
    if(op!=='audio')return orig(op,args)
    const f=await orig(op,args)
    if(args.kind==='shot'){
     const b=music().createBuffer(2,3528,44100);buffers.set(f.path,b)
     Object.assign(f,{frames:b.length,duration:b.duration,beats:0})
    }
    return f
   }
   probe.change=d=>{replaceClip({...ghosts[0],...d});drawAudition()}
  },ext)
 }
 const click=action=>page.locator('.rec[data-id="37"] [data-a="'+action+'"]').click()
 const follow=async()=>{await click('recAudition');await page.waitForFunction(()=>auditionState()?.playing===true)}
 const add=async()=>{await click('recAdd');await page.waitForFunction(()=>!!mix.list[0]?.render&&!mix.list[0].pending);await page.evaluate(()=>enqueue)}
 const inspect=()=>page.evaluate(()=>{
  const t=mix.list[0],r=JSON.parse(t.render.path)
  return [t.kind,t.source,t.repeat,t.offset,r.kind,r.source,probe.requests.length,!!buffers.get(t.render.path),auditionState()]
 })
 await open();await follow()
 eq('playing kick advertises the exact rhythm',await page.evaluate(()=>$('.recHead [data-a=recAdd]').title),'按刚听到的节奏加入工作台')
 await page.evaluate(()=>probe.change({kind:'loop',bpm:155,category:'other'}))
 eq('after metadata update the old kick rhythm is no longer offered',await page.evaluate(()=>$('.recHead [data-a=recAdd]').title),'加入工作台 · A')
 await add()
 eq('edited card joins with matching render and loop settings',await inspect(),['loop',155,null,0,'loop',155,2,true,null])
 await open({kind:'loop',category:'other',bpm:130});await follow();await page.evaluate(()=>probe.change({bpm:175}));await click('recAudition')
 await page.evaluate(()=>new Promise(r=>setTimeout(r,70)))
 eq('a new tempo for one card starts a fresh follow',await page.evaluate(()=>[probe.requests.map(a=>a.source),!!auditionState()?.playing]),[[130,175],true])
 await add()
 eq('new follow is reused once',await inspect(),['loop',175,null,0,'loop',175,2,true,null])
 await open();await follow();await page.waitForFunction(()=>playhead()>.25);await page.evaluate(()=>{probe.origin=beginTime;probe.at=playhead()})
 await add()
 eq('first permanent row retains the original Web Audio clock',await page.evaluate(()=>[playing,probe.origin===beginTime,playhead()>=probe.at,faders.size,probe.requests.length]),[true,true,true,1,1])
 await open();await follow();await page.waitForFunction(()=>playhead()>.25)
 await page.locator('[data-a="m.play"]').first().click();await page.waitForFunction(()=>!playing)
 await page.evaluate(()=>{probe.at=playhead()});await add()
 eq('paused card stays paused with its rhythm and cursor',await page.evaluate(()=>[playing,probe.at===playhead(),nodes.size,mix.list[0].repeat,auditionState()]),[false,true,0,1,null])
 await open();await page.evaluate(()=>probe.gate(37));await click('recAudition');await page.waitForFunction(()=>probe.gates[37].started===1)
 await click('recAdd');await page.waitForFunction(()=>mix.list[0]?.pending)
 await page.evaluate(async()=>{probe.change({bpm:151,kind:'loop'});probe.gates[37].release();await enqueue})
 eq('editing a queued card does not mutate the claimed track',await inspect(),['shot',120,1,0,'shot',120,1,true,null])
}).catch(e=>{console.error(e);process.exitCode=1})
