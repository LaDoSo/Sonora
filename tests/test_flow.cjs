'use strict'
// node tests/test_flow.cjs [web-folder]. Requires playwright-core and Edge or CHROMIUM_PATH.
// Real pointer and key sequences over delayed, silent mock WebView replies. No live library.
const {isDeepStrictEqual}=require('node:util'),path=require('node:path'),{pathToFileURL}=require('node:url')
const {chromium}=require('playwright-core')
const web=path.resolve(process.argv[2]||path.join(__dirname,'../web'))
const executablePath=process.env.CHROMIUM_PATH||path.join(process.env['ProgramFiles(x86)']||'','Microsoft/Edge/Application/msedge.exe')

function mockBridge(){
 const listeners=new Set(),pending=[],calls=[]
 const clip=id=>({id,name:'Card '+id+(lab.revision?' v'+lab.revision:''),path:'X:/Mock/'+id+'.wav',root:1,pack:'Test',category:id>500?'keys':id>400?'ambient':id>300?'bass':'kick',state:1,styles:[],tags:[],wave:[1,5,2,8],duration:.12,kind:'shot'})
 const lab=window.lab={
  hold:'',revision:0,get waiting(){return pending.length},played:[],calls:op=>calls.filter(q=>q.op===op),
  release(){this.hold='';for(const reply of pending.splice(0).reverse())reply()}
 }
 function result(q){
  if(q.op==='read')return q.k==='prefs'?{auto:true,sync:false,art:'icon'}:null
  if(q.op==='stats')return {total:370,roots:[{id:1,path:'X:/Mock',count:370,online:true}],categories:{kick:148,bass:74,keys:74,ambient:74},packs:{Test:370},styles:{},tags:{}}
  if(q.op==='query'||q.op==='recommend'){
   const rec=q.op==='recommend',text=q.intent||q.text
   const base=text==='水声'?400:text==='钢琴'?500:q.group==='bass'||q.categories?.includes('bass')?300:rec?100:0
   const ids=Array.from({length:74},(_,i)=>base+i+1).filter(id=>!q.exclude?.includes(id))
   const offset=q.offset||0,items=ids.slice(offset,offset+q.limit).map(clip)
   if(rec)return {items:items.map(c=>({...c,match:'open'})),intent:q.intent,intentGroup:base===400?'fx':base===500?'melody':'',hasMore:ids.length>q.limit}
   return {items,offset,total:offset&&!q.includeTotal?null:ids.length}
  }
  if(q.op==='file')return clip(Number(q.path.match(/(\d+)\.wav$/)[1]))
  if(q.op==='audio'){
   const path=q.path+'.silent';buffers.set(path,music().createBuffer(1,5292,44100));return {path,duration:.12}
  }
  if(q.op==='headroom')return {output_gain:1,peak:.25}
  if(q.op==='claimListen')return {claimed:true}
  return null
 }
 window.chrome=window.chrome||{}
 window.chrome.webview={addEventListener:(_,fn)=>listeners.add(fn),removeEventListener:(_,fn)=>listeners.delete(fn),postMessage(q){
  calls.push(q)
  const reply=()=>{const data={id:q.id,ok:true,result:result(q)};listeners.forEach(fn=>fn({data}))}
  if(lab.hold===q.op)pending.push(reply);else setTimeout(reply,0)
 }}
 window.Audio=class {
  paused=true;ended=false;currentTime=0;duration=.12
  async play(){lab.played.push(current.id);this.paused=false;this.onloadedmetadata?.();this.onplay?.()}
  pause(){this.paused=true;this.onpause?.()}
  removeAttribute(key){delete this[key]}
  load(){}
 }
}

async function run(){
 const browser=await chromium.launch({headless:true,executablePath,args:['--mute-audio','--disable-background-networking','--disable-sync','--disable-extensions','--no-first-run','--disable-gpu-shader-disk-cache','--disk-cache-size=65536','--media-cache-size=65536','--disable-component-update','--disable-features=OptimizationHints,MediaRouter,Translate']})
 const observe=process.env.FLOW_OBSERVE==='1',shots=process.env.FLOW_SHOTS,checks=[],errors=[]
 let cases=0
 console.log('EDGE',browser.version())
 async function test(name,fn){
  cases++
  const p=await browser.newPage({viewport:{width:1320,height:850}})
  p.on('pageerror',e=>errors.push([name,e.message]));p.setDefaultTimeout(6000)
  const ev=(f,arg)=>p.evaluate(f,arg),wait=(f,arg)=>p.waitForFunction(f,arg),click=s=>p.locator(s).first().click(),key=k=>p.keyboard.press(k)
  const card=(id,a='recAdd')=>'.rec[data-id="'+id+'"] button[data-a="'+a+'"]'
  const frame=()=>ev(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r()))))
  const settle=async()=>{await wait(()=>!todo.size&&!loadingAudio&&!mix.list.some(t=>t.pending)&&!$('#suggestions .spin')&&!recIntentTimer&&!searchDelay);await frame()}
  const browse=async()=>{await click('[data-a=browseMode]');await wait(()=>browsing&&ghosts.length);await settle()}
  const hold=op=>ev(op=>lab.hold=op,op),release=()=>ev(()=>lab.release()),held=()=>wait(()=>lab.waiting>0)
  const progress=()=>ev(()=>onEvent({event:'progress',analyzed:1}))
  const shot=async label=>{if(shots)await p.locator('#ideas').screenshot({path:shots+'-'+label+'.png'})}
  const point=async s=>{const r=await p.locator(s).first().boundingBox();return [r.x+r.width/2,r.y+r.height/2]}
  const top=()=>ev(()=>$('#suggestions').scrollTop),tracks=()=>ev(()=>mix.list.map(t=>t.id))
  const focus=()=>ev(()=>[document.activeElement.closest('.rec')?.dataset.id,document.activeElement.dataset.a])
  const deep=async id=>{
   // Let content-visibility resolve the measured heights before choosing the anchor.
   for(let n=0;n<2;n++){
    await ev(id=>{const box=$('#suggestions'),el=$('.rec[data-id="'+id+'"]');box.scrollTop+=el.getBoundingClientRect().top-box.getBoundingClientRect().top-8},id)
    await frame()
   }
  }
  const render=async action=>{
   const n=await ev(()=>lab.calls('recommend').length);await action()
   await wait(n=>lab.calls('recommend').length>n,n);await settle()
  }
  const check=(label,actual,expected)=>{
   const ok=isDeepStrictEqual(actual,expected);checks.push({name:name+' / '+label,actual,expected,ok})
   console.log(ok?'PASS':'FAIL',name,'/',label,JSON.stringify(actual),ok?'':'expected '+JSON.stringify(expected))
  }
  try{
   await p.route(/^https?:/,r=>r.abort());await p.addInitScript(mockBridge)
   await p.goto(pathToFileURL(path.join(web,'index.html')).href);await wait(()=>ready)
   await click('[data-a=nav][data-v=studio]');await wait(()=>!!$('.rec[data-id="101"]'));await settle()
   await fn({p,ev,wait,click,key,card,frame,settle,browse,hold,held,release,progress,shot,point,top,tracks,focus,deep,render,check})
  }catch(e){errors.push([name,e.message]);console.error('ERROR',name,e.message)}finally{await p.close()}
 }
 try{
  await test('repeated add',async({ev,click,card,deep,render,top,tracks,shot,check})=>{
   await deep(110);const y=await top();await shot('before')
   for(const id of [110,111,112]){
    await render(()=>click(card(id)))
    check('slot '+id,[await top(),await ev(()=>ghosts[9]?.id)],[y,id+1])
    if(id===110)await shot('after')
   }
   check('order',await tracks(),[110,111,112])
  })
  await test('undo, redo and external drop',async({ev,key,click,card,deep,render,top,tracks,check})=>{
   await render(()=>click(card(102)))
   for(const [k,ids] of [['Control+z',[]],['Control+Shift+z',[102]],['drop',[102,901,902]]]){
    await deep(113);const y=await top()
    await render(()=>k==='drop'?ev(()=>onEvent({event:'drop',paths:['X:/Mock/901.wav','X:/Mock/902.wav'],group:'fx'})):key(k))
    check(k,[await top(),await tracks()],[y,ids])
   }
   check('target group',await ev(()=>mix.list.slice(1).map(t=>t.group)),['fx','fx'])
  })
  await test('second batch',async({ev,click,card,deep,render,top,settle,check})=>{
   await click('.ideaTop [data-a=another]');await settle();await deep(134);const y=await top()
   await render(()=>click(card(134)))
   check('prior exclusions',await ev(()=>[pageNumber,recSeen.length,ghosts[0].id,ghosts[9].id]),[2,24,125,135])
   check('scroll',await top(),y)
   await click('#groupTabs [data-a=focus][data-g=bass]');await settle()
   check('new group',await ev(()=>[focusedGroup,pageNumber,recSeen.length,ghosts[0].id,$('#suggestions').scrollTop]),['bass',1,0,301,0])
  })
  for(const [dir,expected] of [['ArrowDown',111],['ArrowUp',109]])await test('A then '+dir,async({ev,click,card,deep,render,key,settle,check})=>{
   await deep(110);await click(card(110,'recListen'));await settle();await render(()=>key('a'));await key(dir);await settle()
   check('adjacent selection',await ev(()=>[current.id,lab.played.at(-1)]),[expected,expected])
  })
  await test('five keyboard additions',async({ev,click,card,deep,hold,held,release,key,settle,render,tracks,check})=>{
   await ev(()=>prefs.auto=false);await deep(110);await click(card(110,'recListen'));await settle();await hold('audio')
   for(let i=0;i<5;i++){if(i)await key('ArrowDown');await key('a')}
   await held();await render(release);check('ordered once',await tracks(),[110,111,112,113,114]);await key('ArrowDown');await settle()
   check('next unadded clip',await ev(()=>current.id),115)
  })
  for(const mode of ['recommend','query'])await test('press through '+mode+' reply',async({p,ev,click,card,deep,browse,hold,held,release,progress,point,tracks,settle,check})=>{
   const rec=mode==='recommend',id=rec?111:34
   if(!rec){await browse();await click('[data-a=browseNext]');await settle()}
   await deep(id-1);const [x,y]=await point(card(id));await hold(mode)
   if(rec)await click(card(id-1));else await progress()
   await held();await p.mouse.move(x,y);await p.mouse.down()
   const active=()=>ev(([x,y])=>{const el=document.elementFromPoint(x,y);return [el?.closest('.rec')?.dataset.id,el?.closest('button')?.dataset.a]},[x,y])
   check('target during wait',await active(),[String(id),'recAdd'])
   await ev(()=>{lab.pressed=document.activeElement;lab.revision=1});await release();await p.waitForTimeout(135)
   check('same attached node',await ev(()=>lab.pressed?.isConnected&&lab.pressed===document.activeElement&&lab.pressed.dataset.a==='recAdd'),true)
   check('pointer target before up',await active(),[String(id),'recAdd']);await p.mouse.up();await settle()
   check('insertion once',await tracks(),rec?[110,111]:[34])
   if(!rec){await p.waitForTimeout(115);check('deferred refresh landed',await ev(()=>ghosts[0].name),'Card 25 v1')}
  })
  await test('browse scroll while loading',async({p,ev,deep,hold,held,release,progress,top,focus,browse,card,key,point,settle,shot,check})=>{
   await browse();await deep(9);await hold('query');await progress();await held();await deep(17)
   await p.focus(card(17));await key('Tab');const y=await top(),pos=await point(card(17,'recFav'))
   check('keyboard precondition',await focus(),['17','recFav']);await ev(()=>lab.revision=1);await release();await settle()
   check('latest scroll',await top(),y);check('same tab target',await focus(),['17','recFav'])
   check('same on-screen coordinates',await point(card(17,'recFav')),pos);check('fresh page',await ev(()=>ghosts[0].name),'Card 1 v1')
   await shot('deep')
  })
  await test('page entry during indexing',async({p,ev,browse,hold,held,release,progress,settle,key,check})=>{
   await browse();await hold('query');await progress();await held();await p.fill('#browseNumber','3');await release();await settle()
   check('no early commit',await ev(()=>[document.activeElement.id,$('#browseNumber').value,browserState.offset]),['browseNumber','3',0]);await key('Enter');await settle()
   check('explicit commit',await ev(()=>[browserState.offset,ghosts[0].id]),[48,49])
  })
  for(const group of ['bass','drums'])await test('latest group '+group,async({p,ev,point,settle,check})=>{
   const [x,y]=await point('#groupTabs [data-a=focus][data-g='+group+']')
   await ev(()=>document.addEventListener('pointerdown',()=>lab.pendingAtPress=!!searchDelay,{once:true,capture:true}))
   await p.focus('#search');await p.mouse.move(x,y);await p.keyboard.insertText('钢琴');await p.mouse.down();await p.mouse.up();await settle()
   check('press inside debounce',await ev(()=>lab.pendingAtPress),true)
   check('latest action wins',await ev(()=>[browsing,keyword,$('#search').value,focusedGroup,ghosts[0].id]),[false,'','',group,group==='bass'?301:101])
  })
  await test('filter, page and history',async({p,ev,click,card,browse,deep,key,top,settle,tracks,check})=>{
   await browse();await click('[data-a=browseGroup][data-v=bass]');await settle();await p.selectOption('#browseKind','shot');await settle()
   await click('[data-a=browseNext]');await settle();await deep(333);const y=await top()
   await click(card(333));await settle();await click(card(334));await settle();await key('Control+z');await settle()
   check('undo latest',await tracks(),[333]);await key('Control+y');await settle()
   check('redo group',await ev(()=>mix.list.map(t=>[t.id,t.group])),[[333,'bass'],[334,'bass']])
   const state=()=>ev(()=>[browserState.group,browserState.kind,browserState.offset,$('#suggestions').scrollTop,ghosts[0].id])
   check('same filter and page',await state(),['bass','shot',24,y,325]);await key('Control+k');await p.keyboard.insertText('new');await key('Enter');await settle()
   check('new search from top',await state(),['bass','shot',0,0,301])
  })
  for(const delay of ['before idle','during audio','during rerender'])await test('instant next '+delay,async({ev,click,card,settle,hold,held,release,check,deep})=>{
   await click('.ideaTop [data-a=another]');await settle();await deep(134)
   if(delay!=='before idle')await hold(delay==='during audio'?'audio':'recommend')
   await click(card(134));if(delay==='before idle')await settle();else await held()
   check('timing',await ev(()=>[!!mix.list[0].pending,lab.calls('recommend').length]),[delay==='during audio',delay==='during rerender'?3:2])
   await click('.ideaTop [data-a=another]');await release();await settle()
   check('next batch',await ev(()=>[pageNumber,ghosts[0]?.id,$('#suggestions').scrollTop]),[3,149,0])
  })
  for(const seq of ['drop first','reply delayed','another'])await test('queued keys '+seq,async({p,ev,click,settle,hold,held,release,check,wait,key})=>{
   const drop=()=>ev(()=>{void onEvent({event:'drop',paths:['X:/Mock/901.wav'],group:'fx'})})
   await hold(seq==='drop first'?'audio':'recommend')
   if(seq==='drop first'){await drop();await held()}
   if(seq==='another')await click('.ideaTop [data-a=another]');else{await p.fill('#recIntent','水声');await key('Enter')}
   await held();await key('ArrowDown');await key('ArrowDown');check('queued',await ev(()=>cardMove?.dirs),[1,1])
   if(seq!=='drop first'){await drop();await wait(()=>lab.waiting>1)}
   await release();await settle()
   check('queued arrows',await ev(()=>[current?.id,ghosts[0]?.id]),seq==='another'?[126,125]:[402,401])
  })
  for(const start of [120,124])await test('end-of-page '+start,async({ev,click,card,deep,hold,held,release,key,settle,render,tracks,check})=>{
   await ev(()=>prefs.auto=false);await deep(start);await click(card(start,'recListen'));await settle()
   if(start===120){
    await hold('audio');for(let i=0;i<5;i++){if(i)await key('ArrowDown');await key('a')}
    await held();await render(release)
   }else await render(()=>key('a'))
   check('added clips',await tracks(),start===120?[120,121,122,123,124]:[124]);await key('ArrowDown');await settle()
   check('first replacement',await ev(()=>current.id),125)
  })
  for(const dir of ['ArrowUp','ArrowDown'])await test('earlier removed '+dir,async({ev,click,card,deep,key,settle,render,tracks,check})=>{
   await ev(()=>prefs.auto=false);await deep(110);await click(card(110,'recListen'));await settle();await render(()=>key('a'));await render(()=>click(card(108)))
   check('added clips',await tracks(),[110,108]);await key(dir);await settle()
   check('first replacement',await ev(()=>current.id),dir==='ArrowDown'?111:109)
  })
  await test('pager tab',async({p,ev,browse,click,hold,held,release,progress,focus,settle,check})=>{
   await browse();await click('[data-a=browseNext]');await settle();await hold('query');await progress();await held();await p.focus('[data-a=browseNext]')
   check('initial pager focus',(await focus())[1],'browseNext');await ev(()=>lab.revision=1);await release();await settle()
   check('pager retained',(await focus())[1],'browseNext');check('fresh page',await ev(()=>ghosts[0].name),'Card 25 v1')
  })
  await test('late reply after leaving',async({ev,click,browse,hold,held,release,progress,settle,wait,check})=>{
   await browse();await hold('query');await progress();await held();await click('[data-a=nav][data-v=all]');await wait(()=>view==='all')
   await release();await settle();await click('[data-a=nav][data-v=studio]');await settle()
   check('current controls and cards agree',await ev(()=>[view,browsing,$('[data-a=suggestMode]').getAttribute('aria-pressed'),+$('.rec').dataset.id,ghosts[0].id]),['studio',false,'true',101,101])
  })
 }finally{await browser.close()}
 const failed=checks.filter(c=>!c.ok)
 console.log('RESULT',JSON.stringify({cases,count:checks.length,failed:failed.length,errors}))
 if(errors.length||failed.length&&!observe)process.exitCode=1
}
run().catch(e=>{console.error(e);process.exitCode=1})
