'use strict'
// node tests/test_compact_layout.cjs web [optional evidence directory]
// Narrow CSS viewports model 125% and 150% page zoom at the two minimum
// content sizes. This exercises browser layout, not native window scaling.
const {chromium}=require(process.env.PLAYWRIGHT_CORE || 'playwright-core')
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path')
const web=path.resolve(process.argv[2]||'web'),out=process.argv[3],origin='https://unit.invalid/'
if(out)fs.mkdirSync(out,{recursive:true})

async function fixture(payload){
 const sample=id=>({id,name:'模拟鼓组 '+id,path:'X:/fixture-'+id+'.wav',category:'drums',match:'exact',beats:4,kind:'loop',wave:[10,25,55,114,79,254,161,220,70,129,80,37],bpm:120,duration:2,state:1})
 rpc=async(op,args={})=>{
  if(op==='recommend')return {items:[sample(3),sample(4)]}
  if(op==='audio'){
   const ctx=music(),b=ctx.createBuffer(2,ctx.sampleRate*2,ctx.sampleRate),path='fixture-'+args.path
   buffers.set(path,b);return {path,peak:0,duration:2,frames:b.length,beats:4}
  }
  return true
 }
 if(mini){await boot();acceptMix(payload);return}
 navigate('studio');await addClips([sample(1),sample(2)]);await recommendations();$('#toast').hidden=true
 return {mix,playing:false,previewUid:'',at:0,rendered:[],lastLabel:'',busyExport:false,canBack:true,canRedo:false}
}
function measure(mode){
 const problems=[],rects={},get=s=>document.querySelector(s)
 function hit(s,min=1){
  const el=get(s);if(!el){problems.push(s+' missing');return {}}
  const r=el.getBoundingClientRect(),target=document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)
  rects[s]=[r.x,r.y,r.width,r.height].map(Math.round)
  if(r.width<min||!r.height||!el.contains(target)||r.left<0||r.right>innerWidth+.5)problems.push(s+' missing, clipped or too narrow '+rects[s])
  return r
 }
 function fits(s){for(const x of document.querySelectorAll(s))if(x.clientWidth&&x.scrollWidth>x.clientWidth+1)problems.push((x.dataset.a||x.id||x.className||s)+' overflow '+x.scrollWidth+' > '+x.clientWidth)}
 if(mode==='cards'){
  for(const s of ['.recHead [data-a="recAdd"]','.recHead .roundPlay'])hit(s)
  fits('.rec,.recHead')
 }else if(mode==='steps'){
  for(const s of ['[data-step="0"]','[data-step="15"]'])hit(s,16)
  fits('#seqGrid,.seq-presets,.seq-bottom,.pitchRow,.bpmAdjust')
 }else if(mode==='settings'){
  for(const s of ['[data-a="m.single"]','[data-a="saveTrack"]','#modal .dialog-buttons [data-a="dismiss"]'])hit(s)
  fits('.dialog-buttons,.dialog-main')
 }else if(mode==='rendered'){
  for(const s of ['.processedDrop','[data-a="showOutput"]','.rawDrop','[data-a="exportMenu"]'])hit(s)
  fits('#bounce')
 }else{
  const tape=hit('.track .tape',80),ruler=hit('.ruler',80)
  if(Math.abs(tape.left-ruler.left)>1||Math.abs(tape.right-ruler.right)>1)problems.push('ruler and track are not aligned')
  hit('#mixBpm',28);hit('#bars',55);hit('#clipStretch',40);hit('.track [data-param="gain"]',28);hit('.groupTitle [data-param="gain"]',26)
  for(const s of ['.controls .close','.rackBar .playmain','[data-a="m.clear"]','.groupTitle .bounceGroup','.trackPlay','.trackName','.track [data-a="m.mute"]','.track [data-a="m.solo"]','.track [data-a="m.effects"]','.track button[data-a="m.params"]','.track [data-a="m.remove"]','.rawDrop','[data-a="m.tracks"]','[data-a="m.clips"]','[data-a="exportMenu"]'])hit(s)
  if(!mini){for(const s of ['#refGenre','#refKey','#keyMode','#search','.deckGrip','[data-a="suggestMode"]'])hit(s);hit('.masterWave',24);if(!get('#suggestions .rec')||get('#suggestions').clientHeight<65)problems.push('recommendations unavailable')}
  fits('.trackTop,.groupTitle,.rackBar,#bounce,.miniBar,.top,.studioTitle,#deck,#ideas')
 }
 // A full-width button can still ellipsize its primary label. Measure each label
 // separately, without including its smaller subtitle or the select arrow.
 if(mode==='studio'||mode==='rendered'){
  for(const sel of ['#bars','.rawDrop>span','.arrangedDrop>span','.prepareDrop:not(.arrangedDrop)>span','.processedDrop>div']){
   const el=get(sel);if(!el)continue
   const style=getComputedStyle(el),span=document.createElement('span');span.textContent=el.tagName==='SELECT'?el.selectedOptions[0].text:el.firstChild.textContent
   span.style.cssText='position:absolute;display:inline-block;white-space:pre;left:-1000px'
   for(const p of ['fontFamily','fontSize','fontWeight','fontStyle','fontVariantNumeric','letterSpacing','lineHeight'])span.style[p]=style[p]
   document.body.appendChild(span)
   const actual=span.getBoundingClientRect().width,allowed=el.getBoundingClientRect().width-['paddingLeft','paddingRight','borderLeftWidth','borderRightWidth'].reduce((n,k)=>n+parseFloat(style[k]),0);span.remove()
   rects[sel+' label']=[actual,allowed].map(n=>Math.round(n*100)/100)
   if(actual>allowed+.02)problems.push(sel+' label clipped '+Math.ceil(actual)+' > '+Math.floor(allowed))
  }
 }
 return {viewport:[innerWidth,innerHeight],rects,problems}
}
async function run(){
 const errors=[],views={},main=fs.readFileSync(path.join(web,'main.js'),'utf8')
 assert.ok(main.includes('boot().catch(fail)'))
 const browser=await chromium.launch({channel:'msedge',headless:true,args:['--mute-audio','--disable-background-networking','--autoplay-policy=no-user-gesture-required']})
 const result={browser:browser.version(),started:new Date().toISOString(),views,errors}
 try{
  const context=await browser.newContext({serviceWorkers:'block'})
  await context.route('**/*',route=>{
   const u=new URL(route.request().url()),file=u.pathname.slice(1)||'index.html'
   if(u.origin+'/'!==origin||!fs.existsSync(path.join(web,file)))return route.abort()
   if(file==='main.js')return route.fulfill({contentType:'text/javascript',body:main.replace('boot().catch(fail)',()=> 'if(!mini)mountLibrary()')})
   return route.fulfill({path:path.join(web,file)})
  })
  const page=await context.newPage();page.setDefaultTimeout(4500);page.on('pageerror',e=>errors.push(e.message))
  async function check(name,width,height,mode='studio'){
   await page.setViewportSize({width,height})
   await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))))
   const info=views[name]=await page.evaluate(measure,mode)
   console.log(name,info.viewport,info.rects['.ruler']?.[2]||mode,info.problems)
   if(out)await page.screenshot({path:path.join(out,name+'.png'),animations:'disabled'})
  }
  await page.goto(origin);const mix=await page.evaluate(fixture,null)
  for(const [w,h] of [[1440,900],[936,626],[749,501]])await check('main-'+w,w,h)
  await page.evaluate(()=>{mix.bars=16;studioDraw()})
  await check('main-624',624,417)
  await page.locator('.recHead [data-a="recAdd"]').first().evaluate(el=>el.scrollIntoView({block:'center'}))
  await check('cards-624',624,417,'cards')
  await page.goto(origin+'?mini=1');await page.evaluate(fixture,mix)
  for(const [w,h] of [[640,580],[456,486],[365,389]])await check('mini-'+w,w,h)
  await page.evaluate(()=>{mix.bars=16;studioDraw()})
  await check('mini-304',304,324)
  await page.locator('.track button[data-a="m.params"]').first().click();await page.locator('#seqEnabled').check()
  for(const [w,h] of [[304,324],[365,389],[456,486]])await check('settings-'+w,w,h,'settings')
  await page.setViewportSize({width:304,height:324});await page.locator('#seqGrid').evaluate(el=>el.scrollIntoView({block:'center'}))
  await check('steps-304',304,324,'steps')
  await page.keyboard.press('Escape');await page.evaluate(()=>{rendered=['X:/mix.wav'];lastLabel='2 轨编排版';updateBounceUI()})
  await check('rendered-304',304,324,'rendered')
  assert.equal(context.pages().length,1);await context.close()
  assert.deepEqual(errors,[]);assert.deepEqual(Object.entries(views).flatMap(([k,v])=>v.problems.map(p=>k+' '+p)),[])
 }finally{
  await browser.close();result.finished=new Date().toISOString()
  if(out)fs.writeFileSync(path.join(out,'compact-layout.json'),JSON.stringify(result,null,2))
 }
}
run().catch(e=>{console.error(e);process.exitCode=1})