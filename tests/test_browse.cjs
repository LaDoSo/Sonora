'use strict'
// Run node tests/test_browse.cjs [web-folder]. All pages, bridge replies and audio are simulated.
const {chromium}=require(process.env.PLAYWRIGHT_CORE||'playwright-core')
const {isDeepStrictEqual:equal}=require('node:util'),path=require('node:path')
const folder=path.resolve(process.argv[2]||path.join(__dirname,'../web')),origin='https://unit.invalid/'
function install(count){
 const ids=Array.from({length:count},(_,i)=>i+1),fav=new Set(ids),recent=ids.slice(),listeners=new Set(),requests=[],held=[]
 const audit=window.audit={
  hold:'',held,failed:[],errors:[],played:[],calls:op=>requests.filter(q=>q.op===op),
  release(){this.hold='';held.splice(0).forEach(reply=>reply())},
  incoming(data){listeners.forEach(fn=>fn({data:{event:'peer',data}}))},
  clip(id){return {id,category:'kick',name:'Kick '+String(id).padStart(5,'0'),path:'X:/Mock/'+id+'.wav',pack:'Mock',root:1,kind:'shot',duration:.1,state:1,wave:[2,5,8],tags:[],styles:['House'],fav:Number(fav.has(id))}}
 }
 window.addEventListener('unhandledrejection',e=>{audit.errors.push(e.reason?.message||String(e.reason))})
 function result(q){
  if(q.op==='read'&&q.k==='prefs')return {auto:false,art:'icon',sync:false}
  if(q.op==='stats')return {total:count,roots:[{id:1,path:'X:/Mock',count,online:true}],categories:{kick:count},styles:{House:count},packs:{Mock:count},tags:{},fav:fav.size}
  if(q.op==='query'){
   const seq=(q.view==='recent'?recent:ids).filter(id=>(q.view!=='fav'||fav.has(id))&&(!q.text||audit.clip(id).name.includes(q.text)))
   if(q.sort==='nameDesc')seq.reverse()
   return {items:seq.slice(q.offset,q.offset+q.limit).map(audit.clip),total:q.includeTotal||!q.offset||q.view==='fav'?seq.length:null,offset:q.offset}
  }
  if(q.op==='favorite')q.value?fav.add(q.clip):fav.delete(q.clip)
  if(q.op==='played'){recent.splice(recent.indexOf(q.clip),1);recent.unshift(q.clip)}
  if(q.op==='recommend')return {items:[{...audit.clip(2),match:'exact',matchStyle:'House'}],hasMore:false}
  if(q.op==='audio'){
   const file=q.path+'-silent';buffers.set(file,music().createBuffer(1,4410,44100));return {path:file,duration:.1}
  }
  return null
 }
 window.Audio=class {
  paused=true;duration=.1;currentTime=0
  async play(){audit.played.push(this.src);this.paused=false;this.onloadedmetadata?.();this.onplay?.()}
  pause(){this.paused=true;this.onpause?.()}
  removeAttribute(k){delete this[k]}
  load(){}
 }
 window.chrome=window.chrome||{}
 window.chrome.webview={addEventListener:(_,fn)=>listeners.add(fn),removeEventListener:(_,fn)=>listeners.delete(fn),postMessage(q){
  requests.push(structuredClone(q))
  // Capture the host's snapshot now, then delay just its delivery.
  const fail=q.op==='query'&&audit.failed.includes(q.offset),r=fail?null:structuredClone(result(q))
  const reply=()=>listeners.forEach(fn=>fn({data:{id:q.id,ok:!fail,result:r,error:'simulated page error'}}))
  if(q.op===audit.hold||q.op==='query'&&audit.hold==='page'&&q.offset)held.push(reply)
  else setTimeout(reply,0)
 }}
}
async function run(){
 const browser=await chromium.launch({headless:true,channel:process.env.CHROMIUM_PATH?undefined:'msedge',executablePath:process.env.CHROMIUM_PATH,args:['--mute-audio','--disable-background-networking']})
 const checks=[],metrics={},errors=[]
 function check(name,actual,expected){checks.push({name,actual,expected,ok:equal(actual,expected)})}
 async function test(name,fn,count=340){
  const p=await browser.newPage({viewport:{width:1400,height:900}})
  p.on('pageerror',e=>errors.push([name,e.message]));p.setDefaultTimeout(5000)
  const ev=(fn,arg)=>p.evaluate(fn,arg),wait=(fn,arg)=>p.waitForFunction(fn,arg),key=k=>p.keyboard.press(k),click=css=>p.locator(css).first().click()
  const settle=()=>wait(()=>!todo.size&&!listPending&&!loadingAudio&&!fetching.size&&!mix.list.some(t=>t.pending))
  const nav=async v=>{await click('[data-a=nav][data-v='+v+']');await settle()}
  const select=async i=>{
   await ev(async i=>{await fetchPage(Math.floor(i/PAGE));$('#scroll').scrollTop=Math.max(0,i-3)*height();renderRows(true);selectClip(rows.get(i),i)},i)
   await settle();if(await ev(()=>current?.id)!==i+1)throw Error('incorrect fixture selection')
  }
  const expect=async (what,f,want)=>check(name+' / '+what,await ev(f),want)
  const selected=async (id,i)=>{
   await settle();await ev(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))))
   await expect('current, index and rendered selection',()=>[current.id,focusIndex,$$('.row.cur').map(el=>+el.dataset.id)],[id,i,[id]])
  }
  const release=async()=>{await ev(()=>audit.release());await settle()}
  try{
   await p.route('**/*',r=>{
    const url=new URL(r.request().url())
    if(url.origin+'/'!==origin){errors.push([name,url.href]);return r.abort()}
    return r.fulfill({path:path.join(folder,url.pathname.slice(1)||'index.html')})
   })
   await p.addInitScript(install,count);await p.goto(origin);await wait(()=>ready&&!!$('.row'));await settle()
   await fn({p,ev,wait,key,click,nav,select,settle,expect,selected,release})
   for(const error of await ev(()=>audit.errors))errors.push([name,error])
  }catch(e){errors.push([name,e.message]);console.error(name,e.stack)}finally{await p.close()}
 }
 try{
  for(const [i,k,id,idx] of [[6,'ArrowDown',8,6],[6,'ArrowUp',6,5],[218,'ArrowDown',220,218],[100,'ArrowUp',100,99],[99,'ArrowDown',101,99],[339,'ArrowDown',339,338],[0,'ArrowUp',2,0]]){
   await test('library remove '+(i+1)+' then '+k,async({ev,nav,select,key,settle,expect,selected})=>{
    await nav('fav');await select(i);await ev(()=>prefs.auto=true);await key('f');await settle()
    await expect('no automatic playback on removal',()=>[current.id,current.fav,total,audit.calls('played').length],[i+1,0,339,0])
    await key(k);await selected(id,idx);await expect('heard sample',()=>audit.calls('played').at(-1)?.clip,id)
   })
  }
  await test('library remove on last page',async({nav,select,key,settle,selected})=>{
   await nav('fav');await select(200);await key('f');await settle();await key('ArrowUp');await selected(200,199)
  },201)
  await test('library remove, queue Down twice',async({ev,nav,select,key,wait,release,selected,expect})=>{
   await nav('fav');await select(126);await ev(()=>audit.hold='query');await key('f');await wait(()=>audit.held.length===1)
   await key('ArrowDown');await key('ArrowDown');await expect('old deck unchanged until reply',()=>current.id,127)
   await release();await selected(129,127)
  })
  await test('library remove, select next before write returns',async({ev,nav,select,key,wait,release,selected})=>{
   await nav('fav');await select(9);await ev(()=>audit.hold='favorite');await key('f');await wait(()=>audit.held.length===1)
   await key('ArrowDown');await release();await selected(11,9)
  })
  await test('library two writes, delayed older snapshot',async({ev,nav,select,key,wait,release,expect})=>{
   await nav('fav');await select(14);await ev(()=>audit.hold='query');await key('f');await wait(()=>audit.held.length===1)
   await key('f');await wait(()=>audit.calls('favorite').length===2&&todo.size===audit.held.length)
   await release();await expect('fresh list and deck agree',()=>[total,current.fav,rows.get(14).id,focusIndex,stats.fav],[340,1,15,14,340])
  })
  await test('library removal, a different filter',async({nav,select,key,settle,selected,ev})=>{
   await nav('fav');await select(14);await key('f');await settle();await ev(()=>{ $('#search').value='Kick 0003';searchNow() });await key('ArrowDown');await selected(30,0)
  })
  await test('library removal, explicit selection supersedes previous index',async({nav,select,key,settle,selected,ev})=>{
   await nav('fav');await select(14);await key('f');await settle();await ev(()=>selectClip(rows.get(2),2));await key('ArrowDown');await selected(4,3)
  })
  await test('library removal, same filter reloaded',async({nav,select,key,settle,selected,ev})=>{
   await nav('fav');await select(14);await key('f');await settle();await ev(()=>loadList(true));await key('ArrowDown');await selected(16,14)
  })
  await test('library remove as next page is pending',async({ev,nav,wait,release,selected,expect})=>{
   await nav('fav');await ev(()=>{audit.hold='page';selectClip(rows.get(99),99);favorite(current);step(1)})
   await wait(()=>!listPending&&total===339);await expect('page requested before refresh',()=>audit.held.length>0,true);await release();await selected(101,99)
  })
  await test('library remove, delayed write at page boundary',async({ev,nav,select,key,wait,release,selected})=>{
   await nav('fav');await select(99);await ev(()=>audit.hold='favorite');await key('f');await wait(()=>audit.held.length===1)
   await key('ArrowDown');await release();await selected(101,99)
  })
  await test('library remove during a background refresh',async({ev,nav,select,wait,key,release,selected})=>{
   await nav('fav');await select(14);await ev(()=>{audit.hold='query';loadList(true)});await wait(()=>audit.held.length===1)
   await key('f');await wait(()=>audit.calls('favorite').length===1&&todo.size===audit.held.length)
   await release();await key('ArrowDown');await selected(16,14)
  })
  await test('library empty results with queued move',async({ev,key,wait,release,expect})=>{
   await ev(()=>{audit.hold='query';$('#search').value='no match';searchNow()});await key('ArrowDown');await wait(()=>audit.held.length===1)
   await release();await expect('no keyboard action remains pending',()=>[total,!!pendingStep],[0,false])
  })
  await test('remove last favorite',async({nav,key,settle,expect})=>{
   await nav('fav');await key('f');await settle();await key('ArrowDown');await expect('empty without autoplay',()=>[total,focusIndex,audit.calls('played').length],[0,-1,0])
  },1)
  for(const [i,k,id] of [[6,'ArrowDown',8],[6,'ArrowUp',6],[23,'ArrowDown',25],[24,'ArrowUp',24],[48,'ArrowDown',48]]){
   await test('studio remove '+(i+1)+' then '+k,async({nav,ev,key,settle,expect})=>{
    await nav('studio');await ev(async i=>{await startBrowsing();await browseChange('browseView','fav');if(i>=browseLimit)await browseResults(Math.floor(i/browseLimit)*browseLimit);selectClip(ghosts[i%browseLimit])},i)
    await key('f');await settle();await expect('updated rows',()=>[browserState.total,current.id,ghosts.some(c=>c.id===current.id)],[48,i+1,false])
    await key(k);await settle();await expect('new card',()=>[current.id,ghosts.some(c=>c.id===current.id)],[id,true])
    await key('a');await settle();await expect('A adds the new card',()=>mix.list.map(c=>c.id),[id])
   },49)
  }
  await test('studio remove then change filter',async({nav,ev,key,settle,expect})=>{
   await nav('studio');await ev(async()=>{await startBrowsing();await browseChange('browseView','fav');selectClip(ghosts[6])})
   await key('f');await settle();await ev(()=>{$('#search').value='Kick 0003';searchNow()});await key('ArrowDown');await settle()
   await expect('first matching card',()=>current.id,30)
  })
  await test('studio remove current then earlier card',async({nav,ev,key,settle,expect})=>{
   await nav('studio');await ev(async()=>{await startBrowsing();await browseChange('browseView','fav');selectClip(ghosts[6])})
   await key('f');await settle();await ev(()=>favorite(ghosts[1]));await key('ArrowDown');await settle()
   await expect('next surviving card',()=>current.id,8)
  })
  await test('studio to library',async({nav,ev,key,click,settle,expect,selected})=>{
   await nav('studio');await click('[data-a=browseMode]');await settle();await key('ArrowDown');await key('ArrowDown');await settle()
   await expect('selection before leaving',()=>current.id,3);await nav('all');await key('ArrowDown');await selected(4,3)
   await key('a');await settle();await expect('A adds selected sample',()=>mix.list.map(t=>t.id),[4])
   await key('f');await settle();await expect('F toggles selected sample',()=>audit.calls('favorite').map(q=>q.clip),[4])
  })
  await test('studio open and close with pending cards',async({nav,ev,wait,click,key,release,selected,expect})=>{
   await ev(()=>audit.hold='recommend');await click('[data-a=nav][data-v=studio]');await wait(()=>audit.held.length===1);await key('ArrowDown')
   await click('[data-a=nav][data-v=all]');await wait(()=>view==='all'&&!listPending);await key('ArrowDown');await release();await selected(2,1)
   await expect('late reply has no visible effect',()=>[view,ghosts.length,!!$('#suggestions')],['all',0,false])
  })
  await test('recent and order change',async({nav,ev,key,settle,expect,selected})=>{
   await nav('recent');await ev(()=>listen(rows.get(33),33));await settle();await ev(()=>loadList(true));await key('ArrowDown');await selected(1,1)
   await ev(async()=>{await navigate('all');await chooseSort('nameDesc')});await key('ArrowDown');await settle()
   await expect('new order starts at its own first row when selection falls outside first page',()=>current.id,340)
  })
  await test('peer opens target browse mode',async({ev,wait,key,settle,expect})=>{
   await ev(()=>audit.incoming({op:'full',group:'drums',browse:true}));await wait(()=>browsing&&!cardsPending&&ghosts.length);await settle()
   await expect('correct group',()=>[view,browsing,browserState.group],['studio',true,'drums'])
   metrics.peerBrowse=await ev(()=>[audit.calls('recommend').length,audit.calls('query').filter(q=>q.limit===24).length])
   await key('ArrowDown');await key('a');await settle();await expect('adds card to the requested group',()=>mix.list.map(t=>[t.id,t.group]),[[2,'drums']])
  })
  await test('peer roundtrip from a deep filtered library',async({nav,select,ev,wait,settle})=>{
   await nav('fav');await ev(async()=>{$('#search').value='Kick';searchNow();await filter('kind','shot');await chooseSort('nameDesc');await fetchPage(2);$('#scroll').scrollTop=height()*210;renderRows(true);selectClip(rows.get(213),213)})
   await settle();const before=await ev(()=>[view,filters.kind,keyword,sort,focusIndex,$('#scroll').scrollTop,current.id])
   await ev(()=>audit.incoming({op:'full',group:'drums',browse:true}));await wait(()=>browsing&&!cardsPending&&ghosts.length);await settle();await nav('fav')
   metrics.roundtrip={before,after:await ev(()=>[view,filters.kind??'',keyword,sort,focusIndex,$('#scroll').scrollTop,current.id])}
   if(!process.argv.includes('--no-resume'))check('peer returns to previous filters, sort, selection and scroll',metrics.roundtrip.after,before)
  })
  await test('explicit navigation from studio',async({nav,ev,expect,settle})=>{
   await ev(async()=>{await filter('kind','shot');await chooseSort('nameDesc')});await nav('studio');await ev(()=>navigate('all',{root:1}));await settle()
   await expect('folder takes precedence',()=>[filters,sort,$('#scroll').scrollTop],[{root:1},'rank',0])
  })
  await test('explicit reset from studio',async({nav,ev,expect,settle})=>{
   await ev(async()=>{await filter('kind','shot');await chooseSort('nameDesc')});await nav('studio');await ev(()=>navigate('all'));await settle()
   await expect('explicit reset takes precedence',()=>[filters,sort,keyword,$('#scroll').scrollTop],[{},'rank','',0])
  })
  await test('different view from studio',async({nav,ev,expect})=>{
   await nav('fav');await ev(async()=>{await filter('kind','shot');await chooseSort('nameDesc')});await nav('studio');await nav('recent')
   await expect('other library view takes precedence',()=>[view,filters,sort,keyword,$('#scroll').scrollTop],['recent',{},'rank','',0])
  })
  await test('studio pick takes precedence over old selection',async({nav,ev,key,settle,selected})=>{
   await ev(async()=>{await filter('kind','shot');await chooseSort('nameDesc');selectClip(rows.get(6),6)})
   await nav('studio');await key('ArrowDown');await settle();await nav('all');await key('ArrowDown');await selected(3,2)
  })
  await test('library pending move and action',async({ev,key,wait,settle,release,expect})=>{
   await ev(()=>{audit.hold='query';$('#search').value='003';searchNow()});await key('ArrowDown');await wait(()=>audit.held.length===1)
   await key('a');await key('f');await release();await settle()
   metrics.pendingAction=await ev(()=>({target:current.id,added:mix.list.map(t=>t.id),toggled:audit.calls('favorite').map(q=>q.clip)}))
  })
  await test('visible page rejection',async({ev,wait,settle,expect})=>{
   await ev(()=>{audit.failed=[200];$('#scroll').scrollTop=height()*208;renderRows(true)})
   await wait(()=>!todo.size&&!fetching.size&&!$('#toast').hidden);await ev(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))))
   const report=await ev(()=>({requests:audit.calls('query').filter(q=>q.offset===200).length,unhandled:audit.errors.splice(0).length,notice:$('#toast').textContent.trim()}))
   metrics.failure=report;check('one visible failed query and one notification without unhandled rejections',report,{requests:1,unhandled:0,notice:'simulated page error'})
   await ev(()=>{audit.failed=[];$('#scroll').scrollTop=0;renderRows();$('#scroll').scrollTop=height()*208;renderRows()});await settle();await expect('retry after error',()=>rows.get(208)?.id,209)
  })
  check('no unexpected network or browser exceptions',errors,[])
  console.log(JSON.stringify({browser:browser.version(),checks,metrics},null,2))
  if(errors.length||checks.some(c=>!c.ok)&&!process.argv.includes('--measure'))process.exitCode=1
 }finally{await browser.close()}
}
run().catch(e=>{console.error(e);process.exitCode=1})
