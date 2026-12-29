'use strict'
// From the project root run node tests/test_selection.cjs [web-folder].
// Synthetic pages, held RPC replies and fake media only. No library or device required.
const {chromium}=require(process.env.PLAYWRIGHT_CORE||'playwright-core')
const assert=require('node:assert/strict'),path=require('node:path')
const folder=path.resolve(process.argv[2]||'web'),root='https://unit.invalid/'

function bridge(count){
 const listeners=new Set(),held=[],requests=[]
 const audit=window.audit={
  hold:'',held,played:[],calls:op=>requests.filter(q=>q.op===op),
  release(){this.hold='';held.splice(0).forEach(reply=>reply())}
 }
 const clip=id=>({id,name:(id>count/2?'Bass ':'Keys ')+id,category:id>count/2?'bass':'keys',
  path:'X:/Mock/'+id+'.wav',pack:'Mock',root:1,kind:'loop',duration:8,bpm:90,state:1,wave:[2,8,9,4],tags:[],styles:[]})
 function respond(q){
  if(q.op==='read'&&q.k==='prefs')return {auto:true,art:'icon',sync:false}
  if(q.op==='stats')return {total:count,roots:[{id:1,path:'X:/Mock',count,online:true}],categories:{keys:count/2,bass:count/2},styles:{},packs:{Mock:count},tags:{}}
  if(q.op==='query'){
   const start=q.text==='Bass'||q.category==='bass'?count/2:0,total=count-start,offset=q.offset||0
   const length=Math.max(0,Math.min(total-offset,q.limit))
   return {total,offset,items:Array.from({length},(_,i)=>clip(start+offset+i+1))}
  }
  return null
 }
 window.chrome=window.chrome||{}
 window.chrome.webview={addEventListener:(_,fn)=>listeners.add(fn),postMessage(q){
  requests.push(q)
  const reply=()=>listeners.forEach(fn=>fn({data:{id:q.id,ok:true,result:respond(q)}}))
  if(q.op==='query'&&(audit.hold==='first'&&!q.offset||audit.hold==='page'&&q.offset))held.push(reply)
  else setTimeout(reply,0)
 }}
 window.Audio=class {
  paused=true;duration=NaN;currentTime=0
  async play(){audit.played.push(this.src);this.duration=8;this.paused=false;this.onloadedmetadata?.();this.onplay?.()}
  pause(){this.paused=true;this.onpause?.()}
  removeAttribute(k){delete this[k]}
  load(){}
 }
}

async function run(){
 const browser=await chromium.launch({channel:'msedge',headless:true,args:['--mute-audio','--disable-background-networking']})
 let failures=0
 async function test(name,fn,count=12000){
  const page=await browser.newPage({viewport:{width:1440,height:900}}),errors=[]
  page.setDefaultTimeout(4800);page.on('pageerror',e=>errors.push(e.message))
  const ev=(f,arg)=>page.evaluate(f,arg),wait=(f,arg)=>page.waitForFunction(f,arg)
  const key=k=>page.keyboard.press(k),down=async n=>{for(let i=0;i<n;i++)await key('ArrowDown')}
  const settle=()=>wait(()=>!todo.size&&!loadingAudio)
  const release=async()=>{await ev(()=>audit.release());await settle()}
  async function select(i){
   await ev(i=>$('#scroll').scrollTop=i*height(),i)
   await page.locator('.row[data-i="'+i+'"] .naming').click()
   assert.equal(await ev(()=>current.id),i+1)
  }
  async function selected(id){
   await settle()
   assert.equal(await ev(()=>current?.id),id,'selected sample')
   assert.deepEqual(await ev(()=>$$('.row.cur').map(el=>+el.dataset.id)),[id],'highlighted row')
   assert.equal(await ev(()=>audit.calls('played').at(-1)?.clip),id,'last preview')
  }
  try{
   await page.route('**/*',route=>{
    const u=new URL(route.request().url())
    if(u.origin+'/'!==root)return route.abort()
    return route.fulfill({path:path.join(folder,u.pathname.slice(1)||'index.html')})
   })
   await page.addInitScript(bridge,count);await page.goto(root);await wait(()=>ready&&!!$('.row'))
   await fn({page,ev,wait,key,down,release,select,selected,settle})
   assert.deepEqual(errors,[]);assert.equal(await ev(()=>$('#toast.err:not([hidden])')?.textContent||''),'')
   console.log('PASS',name)
  }catch(e){failures++;console.error('FAIL',name,e.message,errors)}finally{await page.close()}
 }
 try{
  for(const delayed of [false,true]){
   await test('four Down presses across a '+(delayed?'pending':'loaded')+' page',async({ev,wait,down,release,select,selected})=>{
    if(delayed)await ev(()=>{audit.hold='page'})
    await select(99)
    if(delayed)await wait(()=>audit.held.length>0)
    else await wait(()=>rows.has(100))
    await down(4)
    if(delayed)await release()
    await selected(104)
   })
  }
  await test('refreshing a deep page preserves the keyboard anchor',async({ev,wait,down,select,selected})=>{
   await select(2123);await selected(2124)
   await ev(()=>loadList(true));await wait(()=>!!$('.row.cur[data-id="2124"]'))
   await down(1);await selected(2125)
  })
  for(const method of ['search','category']){
   await test(method+' queues Down for fresh results without playing stale rows',async({page,ev,wait,key,down,release,selected})=>{
    await ev(()=>{audit.hold='first'})
    if(method==='search'){await page.fill('#search','Bass');await key('Enter')}
    else await page.locator('#sideCats [data-v=bass]').click()
    await wait(()=>audit.held.length>0);await down(3)
    const before=await ev(()=>audit.played.length)
    await release()
    assert.equal(before,0,'previews started before the new list arrived')
    await selected(6003);await down(1);await selected(6004)
   })
  }
  await test('stale rows cannot play or start an external drag during a search',async({page,ev,wait,key,release,settle})=>{
   // Use the previous coordinates even if the loading UI removes the old rows.
   const box=await page.locator('.row[data-i="1"] .naming').boundingBox(),x=box.x+40,y=box.y+12
   await ev(()=>{audit.hold='first'});await page.fill('#search','Bass');await key('Enter');await wait(()=>audit.held.length>0)
   await page.mouse.click(x,y);await page.mouse.down();await page.mouse.move(x+18,y);await page.mouse.up()
   await page.mouse.move(x,y);await page.mouse.down();await release();await wait(()=>!!$('.row[data-id="6001"]'))
   await page.mouse.move(x+18,y);await page.mouse.up();await settle()
   assert.deepEqual(await ev(()=>[audit.calls('played').map(q=>q.clip),audit.calls('$drag').map(q=>q.paths)]),[[],[]])
  })
  for(const fraction of [1,.5]){
   await test('800k samples support '+(fraction===1?'last and first rows':'midpoint selection'),async({page,ev,wait,selected})=>{
    const move=async f=>{
     const previous=await ev(f=>{
      const sc=$('#scroll');sc.scrollTop=(sc.scrollHeight-sc.clientHeight)*f
      return +$('.row').dataset.id
     },f)
     await wait(id=>!todo.size&&!!$('.row')&&!$('.row[data-id="'+id+'"]'),previous)
    }
    const click=async id=>{
     const row=page.locator('.row[data-id="'+id+'"] .naming')
     assert.equal(await row.count(),1,'missing row '+id)
     await row.click();await selected(id)
    }
    await move(fraction)
    if(fraction===1){await click(800000);await move(0);await click(1)}
    else{
     const mid=await ev(()=>{
      const b=$('#scroll').getBoundingClientRect()
      return +document.elementFromPoint(b.x+b.width/2,b.y+b.height/2)?.closest('.row')?.dataset.id
     })
     assert.ok(Math.abs(mid-400000)<=2,'midpoint row was '+mid)
     await click(mid)
    }
   },800000)
  }
 }finally{await browser.close()}
 if(failures)process.exitCode=1
}
run().catch(e=>{console.error(e);process.exitCode=1})
