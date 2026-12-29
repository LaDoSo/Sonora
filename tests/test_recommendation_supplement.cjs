'use strict'
// Run with node tests/test_recommendation_supplement.cjs [web-folder].
// Uses a private headless context, a simulated WebView2 bridge and silent audio.
const assert=require('node:assert/strict'),path=require('node:path'),{pathToFileURL}=require('node:url')
const {chromium}=require('playwright-core')
const web=path.resolve(process.argv[2]||path.join(__dirname,'../web'))
const executablePath=process.env.CHROMIUM_PATH||path.join(process.env['ProgramFiles(x86)']||'', 'Microsoft/Edge/Application/msedge.exe')
function mockBridge(){
 window.queries=[];window.delays=[];window.injectExtra=false
 const clip=(id,category='kick')=>({id,category,name:category+' '+id,path:'X:/Mock/'+id+'.wav',root:1,pack:'Test',state:1,styles:[],tags:[],wave:[2,8,5,2],duration:.1,kind:'shot'})
 function response(q){
  if(q.op==='read')return q.k==='prefs'?{auto:false,art:'icon'}:null
  if(q.op==='stats')return {total:28,roots:[{id:1,count:28,path:'X:/Mock',online:true}],categories:{kick:28},packs:{Test:28},styles:{House:3,Techno:24,Electro:0},tags:{}}
  if(q.op==='query')return {items:[clip(1)],total:1,offset:0}
  if(q.op==='audio'){
   const path=q.path+'-silent';buffers.set(path,music().createBuffer(1,4410,44100));return {path,duration:.1}
  }
  if(q.op!=='recommend')return null
  queries.push(q)
  const group=q.intent==='温暖钢琴'?'melody':q.group
  const category={melody:'keys',bass:'bass',fx:'ambient'}[group]||'kick'
  const base={melody:100,bass:200,fx:300}[group]||0
  const count={House:3,Techno:24,Electro:0}[q.style]||0
  const open=!q.style||['flex','wide'].includes(q.mode)
  if(q.style==='Heavy Bass'){
   const pick=(id,match,style)=>({...clip(base+id,category),match,matchStyle:style,styles:style?[style]:[],style_source:style?'folder':'none',reason:'补底鼓低频',fit:'鼓贝斯重拍呼应'})
   // Include out-of-order tiers, even when disabled, to test the UI boundary.
   const items=[pick(11,'compatible',''),pick(12,'related','Dubstep'),pick(13,'related','Heavy Dubstep')]
   items[2].fit='鼓与贝斯起音呼应 · 低频同时占用较多'
   if(open)items.push(pick(15,q.mode==='flex'?'flex':'open','House'))
   else if(window.haveHeavy)items.push(pick(14,'exact','Heavy Bass'))
   return {items:items.filter(c=>!q.exclude.includes(c.id)),matched:window.haveHeavy?1:0,relatedCount:2,compatibleCount:1,
    advice:q.supplement?'同类声部已占用较多拍位，建议替换试听，或错开段落。':'',hasMore:false,intent:q.intent,intentGroup:q.intent?group:''}
  }
  const items=[]
  for(let i=1;i<=28;i++){
   const match=open?(q.mode==='flex'?'flex':'open'):i<=count?'exact':'compatible'
   if(q.exclude.includes(base+i)||(q.mode==='strict'&&!q.style))continue
   if(match==='compatible'&&!q.supplement&&!(injectExtra&&i===count+1))continue
   const exact=match==='exact'
   items.push({...clip(base+i,category),match,matchStyle:exact?q.style:'',styles:exact?[q.style]:[],style_source:exact?'folder':'none',reason:exact?'节奏骨架':i===5?'贴合 <节奏> & 拍点':'补高频节奏',pitch:group==='melody'?2:0})
  }
  const page=items.slice(0,q.limit)
  return {items:page,matched:page.filter(c=>c.match==='exact').length,compatibleCount:page.filter(c=>c.match==='compatible').length,hasMore:items.length>q.limit,intent:q.intent,intentGroup:q.intent?group:''}
 }
 window.chrome=window.chrome||{}
 const listeners=new Set()
 window.chrome.webview={addEventListener:(_,fn)=>listeners.add(fn),removeEventListener:(_,fn)=>listeners.delete(fn),postMessage(q){
  const result=response(q),delay=q.op==='recommend'?delays.shift()||0:q.op==='audio'?window.audioDelay||0:0
  setTimeout(()=>listeners.forEach(fn=>fn({data:{id:q.id,ok:true,result}})),delay)
 }}
}
async function run(){
 const browser=await chromium.launch({headless:true,executablePath,args:['--mute-audio','--disable-background-networking']})
 let failures=0
 async function test(name,fn,width=1320,height=850){
  const p=await browser.newPage({viewport:{width,height}})
  const errors=[];p.on('pageerror',e=>errors.push(e.message));p.setDefaultTimeout(4000)
  const ev=(f,arg)=>p.evaluate(f,arg),wait=(f,arg)=>p.waitForFunction(f,arg),click=css=>p.locator(css).first().click()
  const settled=()=>wait(()=>todo.size===0&&!$('#suggestions .spin'))
  const choose=async(selector,value)=>{await p.selectOption(selector,value);await settled()}
  const style=async(value='House')=>{
   if(value==='Electro'){
    assert.equal(await ev(()=>!!$('#refGenre option[value="Electro"]')),false)
    await ev(()=>command('select',{k:'style',value:'Electro'}));return settled()
   }
   return choose('#refGenre',value)
  }
  const shot=async file=>{if(process.env.SONORA_TEST_CAPTURES)await p.locator('#ideas').screenshot({path:path.join(process.env.SONORA_TEST_CAPTURES,file+'.png')})}
  try{
   await p.route(/^https?:/,r=>r.abort());await p.addInitScript(mockBridge)
   await p.goto(pathToFileURL(path.join(web,'index.html')).href);await wait(()=>ready)
   await click('[data-a=nav][data-v=studio]');await wait(()=>!!$('.rec'));await settled()
   await fn({p,ev,wait,click,choose,style,settled,shot})
   const sequence=await ev(()=>queries.map(q=>q.recGen))
   assert.ok(sequence.every((g,i)=>Number.isInteger(g)&&g>(i?sequence[i-1]:0)),'RPC generation must strictly increase')
   assert.deepEqual(errors,[]);console.log('PASS',name)
  }catch(e){failures++;console.error('FAIL',name,e.message,errors,await ev(()=>$('#toast')?.innerText).catch(()=>''))}
  finally{await p.close()}
 }
 try{
  await test('supplement is opt-in only with smart mode and a reference style',async({ev,choose,style})=>{
   assert.equal(await ev(()=>queries.at(-1).style),'Techno')
   await style('')
   assert.equal(await ev(()=>'supplement' in queries.at(-1)),false)
   await style();assert.equal(await ev(()=>queries.at(-1).supplement),true)
   for(const mode of ['wide','flex','strict']){
    await choose('#recMode',mode)
    assert.deepEqual(await ev(()=>[queries.at(-1).mode,'supplement' in queries.at(-1),$$('.recSection').length]),[mode,false,0])
   }
   await style('');assert.deepEqual(await ev(()=>[ghosts.length,$('#recHint').textContent]),[0,'先在上方选择参考曲风'])
  })
  await test('two labelled sections share one ordered 24-card index and show reasons',async({ev,style,shot})=>{
   await style();await shot('mixed')
   assert.deepEqual(await ev(()=>$$('.recSection').map(s=>[$('h4',s).textContent,$$('.rec',s).length,$('span',s).textContent])),[['同风格',3,'3'],['可搭配（未标曲风）',21,'21']])
   assert.ok(await ev(()=>$$('.rec').every((el,i)=>+el.dataset.r===i&&+el.dataset.id===ghosts[i].id)))
   assert.deepEqual(await ev(()=>[$('#recCount').textContent,$('.rec[data-r="3"] .recEvidence').textContent,$('.rec[data-r="4"] .recEvidence').textContent]),['24 条','补高频节奏','贴合 <节奏> & 拍点'])
   assert.ok(await ev(()=>$('.rec[data-r="4"] .recEvidence').title.includes('未标曲风')&&!$('#recHint').textContent.includes('仅推荐')))
  })
  await test('strict mode never displays compatible items or stale section headers',async({ev,choose,style})=>{
   await style();await ev(()=>window.injectExtra=true);await choose('#recMode','strict')
   assert.deepEqual(await ev(()=>[ghosts.map(c=>c.match),$$('.recSection').length,$('#recCount').textContent]),[['exact','exact','exact'],0,'3 条'])
   await style('Electro');assert.ok(await ev(()=>!ghosts.length&&!!$('.emptyRec')&&!$('.recSection')))
  })
  await test('exact-only and compatible-only batches have no empty section or jump button',async({ev,style,shot})=>{
   for(const [genre,match,count] of [['Techno','exact',24],['Electro','compatible',24]]){
    await style(genre);await shot(genre)
    assert.deepEqual(await ev(()=>[$$('.recSection').length,$('.recSection')?.dataset.match,$$('.rec').length,!!$('.recJump')]),[1,match,count,false])
   }
   assert.ok(await ev(()=>$('#recHint').textContent.includes('暂无 Electro 标注')))
  })
  await test('Heavy Bass near styles disclose their source, preserve intent and respect strict mode',async({p,ev,choose,style,shot,click,settled,wait})=>{
   assert.equal(await ev(()=>!!$('#refGenre option[value="Heavy Bass"]')),false)
   // Legacy projects may still ask for a nearby style. Keep testing the matcher.
   await ev(()=>command('select',{k:'style',value:'Heavy Bass'}));await settled();await shot('heavy-light')
   assert.deepEqual(await ev(()=>[$$('.recSection').map(s=>s.dataset.match),ghosts.map(c=>c.id),mix.list.length]),[['related','compatible'],[12,13,11],0])
   assert.deepEqual(await ev(()=>[$('.recAdvice span').textContent,$('.recFit').textContent,$('.recEvidence').textContent]),['同类声部已占用较多拍位，建议替换试听，或错开段落。','补底鼓低频 · 鼓贝斯重拍呼应','近邻 · Dubstep'])
   await p.setViewportSize({width:940,height:630})
   if(process.env.SONORA_TEST_CAPTURES)await p.screenshot({path:path.join(process.env.SONORA_TEST_CAPTURES,'heavy-studio-small.png')})
   await ev(()=>$('.rec[data-r="1"]').scrollIntoView({block:'start'}));await shot('heavy-small-near')
   assert.ok(await ev(()=>$$('.studioTitle,.recSectionTitle,.recAdvice,.recFit,.recEvidence').every(el=>el.scrollWidth<=el.clientWidth+1)))
   assert.ok(await ev(()=>$('.recEvidence').title.includes('采样包目录')&&$('#recHint').textContent.includes('近邻参考')))
   await p.fill('#recIntent','温暖钢琴');await wait(()=>focusedGroup==='melody'&&$('#recHint').innerText.includes('温暖钢琴'))
   await choose('#recMode','strict');await shot('heavy-strict')
   assert.ok(await ev(()=>!ghosts.length&&!$('.recAdvice')&&!$('.recFit')&&$('.emptyRec').innerText.includes('开启近邻补位')))
   await click('[data-a=recSmart]');await settled()
   assert.deepEqual(await ev(()=>[recMode,queries.at(-1).intent,queries.at(-1).group,queries.at(-1).supplement]),['smart','温暖钢琴','melody',true])
   await click('[data-a=browseMode]');await settled();assert.ok(await ev(()=>!$('.recAdvice')&&!$('.recFit')&&!$('.recSection')))
   await click('[data-a=suggestMode]');await settled()
   for(const mode of ['flex','wide']){
    await choose('#recMode',mode)
    assert.deepEqual(await ev(()=>[ghosts.map(c=>c.id),!!$('.recSection'),!!$('.recAdvice')]),[[115],false,false])
   }
  })
  await test('real Heavy Bass labels are unique and sorted above nearby and unlabelled choices',async({p,ev,choose,click,style,shot})=>{
   await ev(()=>{applyTheme('rose');window.haveHeavy=true;stats.styles[' heavy-bass ']=1;stats.genres=['Heavy Bass','HEAVY BASS','heavy_bass'];mix.style='heavy bass';studioOptions()})
   assert.deepEqual(await ev(()=>[$$('#refGenre option').filter(o=>o.value.toLowerCase().includes('heavy')).map(o=>o.text),$('#refGenre').value]),[['Heavy Bass'],'Heavy Bass'])
   await style('House');await style('Heavy Bass');await shot('heavy-dark')
   if(process.env.SONORA_TEST_CAPTURES)await p.screenshot({path:path.join(process.env.SONORA_TEST_CAPTURES,'heavy-studio-dark.png')})
   assert.deepEqual(await ev(()=>[$$('.recSection').map(s=>s.dataset.match),ghosts.map(c=>c.id)]),[['exact','related','compatible'],[14,12,13,11]])
   assert.ok(await ev(()=>$$('.rec').every((el,i)=>+el.dataset.r===i&&+el.dataset.id===ghosts[i].id)))
   await click('[data-rec-jump=related]');await shot('heavy-dark-near')
   assert.ok(await ev(()=>$$('.recSectionTitle,.recAdvice,.recFit,.recEvidence').every(el=>el.scrollWidth<=el.clientWidth+1)))
   await choose('#recMode','strict');assert.deepEqual(await ev(()=>ghosts.map(c=>c.id)),[14])
  },1024,740)
  await test('active mirrors the audible beat grid and all source paths stay excluded',async({ev})=>{
   const result=await ev(async()=>{
    const track=(id,props={})=>({...newTrack({...ghosts[0],id,path:'mock-'+id},'drums'),render:{path:'cache-'+id,duration:.25},...props})
    const steps=Array(16).fill(0);steps[1]=.5
    mix.bars=2;mix.tempo=120;mix.faders={drums:{gain:.5},fx:{gain:1,mute:true}}
    mix.list=[track(1,{offset:.5,pan:-.25,steps,repeat:1}),track(2,{group:'bass',kind:'loop',category:'bass',pitch:-2,source:135,offset:1.5,render:{path:'cache-2',duration:1.5,beats:3}}),
     track(3,{mute:true}),track(4,{gain:0}),track(5,{steps:Array(16).fill(0)}),track(6,{offset:8}),track(7,{render:null}),track(8,{error:'unavailable'}),track(9,{group:'fx'})]
    await recommendations()
    const {active,exclude,paths}=queries.at(-1)
    steps[1]=1;mix.list[1].solo=true
    const solo=arrangement().active.map(t=>t.id);mix.list[1].solo=false;mix.faders.drums.solo=true
    const groupSolo=arrangement().active.map(t=>t.id);mix.faders.drums.solo=false;mix.list[1].repeat=0
    return {active,exclude,paths,solo,groupSolo,once:arrangement().active[1]}
   })
   assert.deepEqual(result.exclude,[1,2,3,4,5,6,7,8,9]);assert.deepEqual(result.paths,result.exclude.map(id=>'mock-'+id))
   assert.deepEqual(result.active.map(t=>t.id),[1,2]);assert.deepEqual(result.solo,[2]);assert.deepEqual(result.groupSolo,[1])
   const [grid,loop]=result.active
   assert.deepEqual([grid.group,grid.gain,grid.pan,grid.offset,grid.repeat,grid.steps.length,grid.steps[1],grid.startBeat,grid.endBeat],['drums',.375,-.25,.5,0,16,.5,.75,5.25])
   assert.deepEqual([loop.path,loop.pitch,loop.source,loop.tempo,loop.loop,loop.duration,loop.beats,loop.repeat,loop.startBeat,loop.endBeat],['mock-2',-2,135,120,true,1.5,3,3,1.5,8])
   assert.deepEqual([result.once.repeat,result.once.endBeat],[0,4.5])
  })
  await test('a slider drag commits once and stale requests cannot land during tempo rendering',async({p,ev,wait,settled})=>{
   await ev(async()=>{await addClips([ghosts[0]],'drums')});await wait(()=>queries.at(-1).active.length===1);await settled()
   const n=await ev(()=>queries.length),slider=p.locator('.track [data-param=gain]').first(),rect=await slider.boundingBox()
   await p.mouse.move(rect.x+rect.width*.5,rect.y+rect.height*.5);await p.mouse.down()
   await p.mouse.move(rect.x+rect.width*.9,rect.y+rect.height*.5,{steps:18});await p.waitForTimeout(310)
   assert.equal(await ev(()=>queries.length),n);await p.mouse.up();await wait(n=>queries.length>n,n);await settled()
   assert.ok(await ev(n=>queries.length===n+1&&queries.at(-1).active[0].gain===mix.list[0].gain,n))
   await ev(()=>{window.delays=[140];window.audioDelay=450;recommendations();command('tempo',{value:90})})
   await p.waitForTimeout(290)
   assert.deepEqual(await ev(()=>[mix.list[0].pending,!!$('.rec'),queries.length]),[true,false,n+2])
   await wait(()=>queries.at(-1).bpm===90);await settled()
   assert.deepEqual(await ev(()=>[queries.length,queries.at(-1).active.map(t=>t.tempo),!!$('.rec')]),[n+3,[90],true])
  })
  await test('batch exclusion, compatible-only next batch and wraparound use fresh generations',async({ev,click,style,settled})=>{
   await style();await click('.ideaTop [data-a=another]');await settled()
   assert.deepEqual(await ev(()=>[queries.at(-1).exclude.length,ghosts.map(c=>c.id),$('.recSection').dataset.match,$('#recCount').textContent]),[24,[25,26,27,28],'compatible','4 条 · 第 2 批'])
   await click('.recNext');await settled()
   assert.deepEqual(await ev(()=>[queries.slice(-2).map(q=>q.exclude.length),ghosts[0].id,ghosts.length,pageNumber]),[[28,0],1,24,1])
  })
  await test('late smart result cannot overwrite strict mode or another group',async({p,ev,click,choose,style,settled})=>{
   await ev(()=>window.delays=[360,150,0]);await p.selectOption('#refGenre','House');await p.selectOption('#recMode','strict');await click('[data-a=focus][data-g=bass]');await settled()
   assert.deepEqual(await ev(()=>[ghosts[0].id,ghosts.length,focusedGroup,recMode,$$('.recSection').length]),[201,3,'bass','strict',0])
  })
  await test('IME ignores intermediate text and resolves intent without moving selection',async({p,ev,wait,style})=>{
   await style();await p.focus('#recIntent')
   const before=await ev(()=>{
    const el=$('#recIntent');el.dispatchEvent(new CompositionEvent('compositionstart',{bubbles:true}));el.value='wen';el.dispatchEvent(new InputEvent('input',{isComposing:true,bubbles:true}));return queries.length
   })
   await p.waitForTimeout(310);assert.equal(await ev(()=>queries.length),before)
   await ev(()=>{
    const el=$('#recIntent');el.value='温暖钢琴';el.setSelectionRange(1,3);el.dispatchEvent(new CompositionEvent('compositionend',{bubbles:true}));el.dispatchEvent(new InputEvent('input',{bubbles:true}))
   })
   await wait(()=>focusedGroup==='melody'&&!!$('.recSection'))
   assert.deepEqual(await ev(()=>[queries.length,queries.at(-1).intent,document.activeElement.id,$('#recIntent').selectionStart,$('#recIntent').selectionEnd,$('#groupTabs .chosen').dataset.g]),[before+1,'温暖钢琴','recIntent',1,3,'melody'])
   assert.ok(await ev(()=>!$('#recHint').textContent.includes('仅选')))
  })
  await test('compatible card follows, then A uses its own pitch and instrument',async({p,ev,click,style,wait})=>{
   await style();await p.fill('#recIntent','温暖钢琴');await wait(()=>focusedGroup==='melody'&&!!$('.recSection'))
   await click('.recSection[data-match=compatible] .previewBeat');await wait(()=>auditionState()?.playing)
   await p.keyboard.press('a');await wait(()=>mix.list.length===1&&!mix.list[0].pending)
   assert.deepEqual(await ev(()=>[mix.list[0].id,mix.list[0].group,mix.list[0].pitch,auditionState()]),[104,'melody',2,null])
  })
  await test('browse tab is independent and returning restores active smart grouping',async({ev,click,style,settled})=>{
   await style();await click('[data-a=browseMode]');await settled();assert.deepEqual(await ev(()=>[browsing,!!$('.recSection'),ghosts.length]),[true,false,1])
   await click('[data-a=suggestMode]');await settled();assert.deepEqual(await ev(()=>[browsing,$$('.recSection').length,ghosts.length]),[false,2,24])
  })
  for(const width of [1024,1440])await test('sticky section navigation at '+width+'px',async({ev,click,style,shot})=>{
   await style();await click('[data-rec-jump=compatible]');await shot('jump-'+width)
   assert.ok(await ev(()=>Math.abs($('.recSection[data-match=compatible] .recSectionTitle').getBoundingClientRect().top-$('#suggestions').getBoundingClientRect().top)<2))
   assert.ok(await ev(()=>$$('.recSectionTitle').every(el=>el.scrollWidth<=el.clientWidth+1&&el.clientHeight<=31)))
   await click('[data-rec-jump=exact]');assert.equal(await ev(()=>$('#suggestions').scrollTop),0)
  },width,740)
 }finally{await browser.close()}
 if(failures)process.exitCode=1
}
run().catch(e=>{console.error(e);process.exitCode=1})
