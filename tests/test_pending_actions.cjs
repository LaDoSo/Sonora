'use strict'
// Run node tests/test_pending_actions.cjs [web-folder] [--measure]. Mock audio and bridge.
const {chromium}=require(process.env.PLAYWRIGHT_CORE||'playwright-core'),path=require('node:path'),assert=require('node:assert/strict')
const folder=path.resolve(process.argv[2]||'web'),root='https://unit.invalid/'
async function run(){
 const browser=await chromium.launch({channel:'msedge',headless:true,args:['--mute-audio','--disable-background-networking']})
 try{
  const p=await browser.newPage();p.setDefaultTimeout(4000);p.on('pageerror',e=>console.error(e.message))
  await p.route('**/*',r=>{const u=new URL(r.request().url());return u.origin+'/'===root?r.fulfill({path:path.join(folder,u.pathname.slice(1)||'index.html')}):r.abort()})
  await p.addInitScript(()=>{
   window.chrome=window.chrome||{}
   const listeners=new Set();let deliver
   const clip=id=>({id,name:'Kick '+id,path:'X:/Mock/'+id+'.wav',root:1,category:'kick',kind:'shot',duration:.1,pack:'Mock',state:1,wave:[1,2],styles:[],tags:[]})
   window.log={added:[],toggled:[]};window.releaseTest=()=>deliver()
   window.chrome.webview={addEventListener:(_,fn)=>listeners.add(fn),postMessage(q){
    const first=q.text?3:1,count=q.text?1:200
    const result=q.op==='stats'?{total:200,fav:0,roots:[{id:1,path:'X:/Mock',online:true,count:200}],categories:{kick:200},styles:{},packs:{Mock:200},tags:{}}:
     q.op==='read'&&q.k==='prefs'?{auto:false,art:'icon'}:q.op==='query'?{total:count,offset:q.offset,items:Array.from({length:Math.min(q.limit,count)},(_,i)=>clip(q.offset+first+i))}:null
    if(q.op==='favorite')log.toggled.push(q.clip)
    const send=()=>listeners.forEach(fn=>fn({data:{id:q.id,ok:true,result}}))
    if(q.op==='query'&&(q.offset||q.text))deliver=send;else setTimeout(send,0)
   }}
  })
  for(const target of [3,101]){
   await p.goto(root);await p.waitForFunction(()=>ready&&!!$('.row'))
   await p.evaluate(id=>{addClips=async clips=>log.added.push(...clips.map(t=>t.id));if(id===101)selectClip(rows.get(99),99)},target)
   if(target===3){await p.fill('#search','3');await p.keyboard.press('Enter')}
   const keys=async sequence=>{for(const k of sequence)await p.keyboard.press(k)}
   await keys(['ArrowDown','a','f']);const before=await p.evaluate(()=>[current.id,log])
   await p.evaluate(()=>releaseTest());await p.waitForFunction(id=>current.id===id,target)
   await keys(['a','f']);const after=await p.evaluate(()=>[current.id,log])
   console.log(JSON.stringify({target,before,after}))
   if(!process.argv.includes('--measure')){
    assert.deepEqual(before,[target===3?1:100,{added:[],toggled:[]}]);assert.deepEqual(after,[target,{added:[target],toggled:[target]}])
   }
  }
 }finally{await browser.close()}
}
run().catch(e=>{console.error(e);process.exitCode=1})
