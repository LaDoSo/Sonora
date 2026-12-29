'use strict'
// Run with node tests/test_paging.cjs [web-folder]. No real library or audio is used.
const assert=require('node:assert/strict'),path=require('node:path'),{pathToFileURL}=require('node:url')
const {chromium}=require('playwright-core')
const web=path.resolve(process.argv[2]||path.join(__dirname,'../web'))
const executablePath=process.env.CHROMIUM_PATH||path.join(process.env['ProgramFiles(x86)']||'', 'Microsoft/Edge/Application/msedge.exe')

function mockBridge(){
 const listeners=new Set(),held=[]
 window.queries=[]
 window.audioCalls=[]
 window.freezeBass=false
 window.releaseBass=()=>{
  window.freezeBass=false
  // A second request can complete before the old one, or be suppressed while loading.
  for(const reply of held.splice(0).reverse())reply()
 }
 const clip=(id,category='kick')=>({id,category,name:category+' '+id,path:'X:/Mock/'+id+'.wav',root:1,pack:'Test',state:1,styles:[],tags:[],wave:[2,8,5,2],duration:.1,kind:'shot',
  ...([1,2].includes(id)?{duration:2,kind:'loop',bpm:id===1?60:240,pitch:0}:{})})
 function response(q){
  if(q.op==='read')return q.k==='prefs'?{auto:false,art:'icon'}:null
  if(q.op==='stats')return {total:962,roots:[{id:1,count:962,path:'X:/Mock',online:true}],categories:{kick:481,bass:481},packs:{Test:962},styles:{},tags:{}}
  if(q.op==='query')return {items:[clip(1),clip(2)],total:2,offset:0}
  if(q.op==='audio'){
   audioCalls.push(structuredClone(q))
   const path=q.path+'-silent';buffers.set(path,music().createBuffer(1,88200,44100));return {path,duration:2,beats:4}
  }
  if(q.op!=='recommend')return null
  queries.push(structuredClone(q))
  const bass=q.group==='bass',base=bass?1000:0,excluded=new Set(q.exclude),items=[]
  for(let i=1;i<=481&&items.length<=q.limit;i++){
   if(excluded.has(base+i))continue
   const c=clip(base+i,bass?'bass':'kick')
   items.push({...c,match:'open',...(c.kind==='loop'?{effectiveBpm:120,beats:4}:{})})
  }
  return {items:items.slice(0,q.limit),hasMore:items.length>q.limit,matched:0,compatibleCount:0}
 }
 window.chrome=window.chrome||{}
 window.chrome.webview={addEventListener:(_,fn)=>listeners.add(fn),removeEventListener:(_,fn)=>listeners.delete(fn),postMessage(q){
  const result=response(q),reply=()=>listeners.forEach(fn=>fn({data:{id:q.id,ok:true,result}}))
  if(q.op==='recommend'&&q.group==='bass'&&window.freezeBass)held.push(reply)
  else setTimeout(reply,0)
 }}
}

async function run(){
 const browser=await chromium.launch({headless:true,executablePath,args:['--mute-audio','--disable-background-networking']})
 let failures=0
 const more='.ideaTop [data-a=another]'
 async function test(name,fn){
  const p=await browser.newPage({viewport:{width:1320,height:850}}),errors=[]
  p.on('pageerror',e=>errors.push(e.message));p.setDefaultTimeout(5000)
  const ev=f=>p.evaluate(f),click=selector=>p.locator(selector).first().click()
  const settled=()=>p.waitForFunction(()=>todo.size===0&&!$('#suggestions .spin')&&!!$('#suggestions .rec'))
  async function advance(selector=more){
   const before=await ev(()=>queries.length)
   await click(selector)
   await p.waitForFunction(before=>queries.length>before,before)
   await settled()
  }
  async function checkPage(page,first,count=24){
   const result=await ev(()=>({page:pageNumber,ids:ghosts.map(c=>c.id),cards:$$('#suggestions .rec').map(el=>+el.dataset.id),count:$('#recCount').textContent}))
   const ids=Array.from({length:count},(_,i)=>first+i)
   assert.equal(result.page,page,'wrong batch number')
   assert.deepEqual(result.ids,ids,'wrong recommendation IDs')
   assert.deepEqual(result.cards,ids,'rendered cards differ from the current batch')
   assert.equal(result.count,count+' 条'+(page===1?'':' · 第 '+page+' 批'))
  }
  try{
   await p.route(/^https?:/,r=>r.abort());await p.addInitScript(mockBridge)
   await p.goto(pathToFileURL(path.join(web,'index.html')).href);await p.waitForFunction(()=>ready)
   await click('[data-a=nav][data-v=studio]');await settled();await checkPage(1,1)
   await fn({p,ev,click,settled,advance,checkPage})
   const sequence=await ev(()=>queries.map(q=>q.recGen))
   assert.ok(sequence.every((g,i)=>Number.isInteger(g)&&g>(i?sequence[i-1]:0)),'RPC generation must strictly increase')
   assert.deepEqual(errors,[]);console.log('PASS',name)
  }catch(e){
   failures++;console.error('FAIL',name,e.message,errors,await ev(()=>({page:pageNumber,count:$('#recCount')?.textContent,queries:queries.slice(-3).map(q=>[q.group,q.exclude.length,q.recGen])})).catch(()=>null))
  }finally{await p.close()}
 }
 try{
  await test('481 results wrap to a full first batch after the last single card',async({advance,checkPage,ev})=>{
   for(let page=2;page<=21;page++){
    await advance();await checkPage(page,24*(page-1)+1,page===21?1:24)
   }
   assert.match(await ev(()=>$('.recNext').textContent),/已看完/)
   await advance('.recNext');await checkPage(1,1)
   await advance();await checkPage(2,25)
  })
  await test('changing group and immediately swapping cannot reuse the previous batch history',async({p,ev,click,settled,advance,checkPage})=>{
   await advance();await checkPage(2,25)
   await ev(()=>window.freezeBass=true)
   await click('#groupTabs [data-a=focus][data-g=bass]')
   await p.waitForFunction(()=>queries.at(-1).group==='bass'&&todo.size>0)
   // A native click respects disabled buttons without waiting for them to become enabled.
   await p.locator(more).evaluate(button=>button.click())
   await ev(()=>window.releaseBass());await settled()
   const exclusions=await ev(()=>queries.filter(q=>q.group==='bass').map(q=>q.exclude))
   assert.ok(exclusions.length>0&&exclusions.every(ids=>ids.length===0),'old drum IDs leaked into bass requests')
   await checkPage(1,1001)
   await advance();await checkPage(2,1025)
  })
  for(const [index,raw] of [60,240].entries())for(const action of ['plus','A']){
   await test(action+' uses the '+raw+' → 120 BPM recommendation when preview reuses the library player',async({p,ev,click})=>{
    const card='.rec[data-r="'+index+'"]'
    await p.evaluate(async index=>{
     // The library selection and the rendered recommendation share a file and pitch,
     // but only the recommendation knows the effective tempo and match context.
     const library=(await rpc('query')).items[index]
     selectClip(library);window.previousClip=current
     window.previousPlayer=player=new Audio()
     player.srcObject=music().createMediaStreamDestination().stream
    },index)
    assert.match(await p.locator(card+' small').textContent(),/120 BPM/)
    await click(card+' button[data-a=recListen]')
    await p.waitForFunction(()=>isPlaying()&&!loadingAudio)
    assert.deepEqual(await p.evaluate(i=>{
     const rec=ghosts[i]
     return [player===previousPlayer,current===previousClip,current!==rec,current.path===rec.path,current.pitch===rec.pitch,
      current.bpm,!current.match,current.effectiveBpm==null,rec.effectiveBpm,mix.tempo,mix.locked,mix.list.length]
    },index),[true,true,true,true,true,raw,true,true,120,120,false,0])
    if(action==='A')await p.keyboard.press('a')
    else await click(card+' [data-a=recAdd]')
    await p.waitForFunction(()=>mix.list.length===1&&!mix.list[0].pending)
    assert.deepEqual(await ev(()=>{
     const t=mix.list[0]
     return {id:t.id,pitch:t.pitch,group:t.group,error:t.error,source:t.source,tempo:mix.tempo,audio:audioCalls.map(q=>[q.source,q.bpm])}
    }),{id:index+1,pitch:0,group:'drums',error:'',source:120,tempo:120,audio:[[120,120]]})
   })
  }
 }finally{await browser.close()}
 if(failures)process.exitCode=1
}
run().catch(e=>{console.error(e);process.exitCode=1})
