'use strict'
// Requires Node, playwright-core and Edge (or set CHROMIUM_PATH). All data and audio are simulated.
const assert=require('node:assert/strict'),path=require('node:path'),{pathToFileURL}=require('node:url')
const {chromium}=require('playwright-core')
const web=path.resolve(process.argv[2]||path.join(__dirname,'../web'))
const executablePath=process.env.CHROMIUM_PATH||path.join(process.env['ProgramFiles(x86)']||'', 'Microsoft/Edge/Application/msedge.exe')
function mockBridge(){
  const fav=new Set(Array.from({length:49},(_,i)=>i+1)),catalog=Array.from({length:2220},(_,i)=>i+1)
  window.requests=[];window.delayMs=0;window.audioDelayMs=0
  const clip=(id,category=id%2?'kick':'keys')=>({id,category,name:category+' '+id,path:'X:/Mock/'+id+'.wav',root:1,pack:id%2?'A':'B',state:1,styles:['House'],tags:[],wave:[2,5,8],duration:.1,kind:'shot',fav:Number(fav.has(id))})
  function response(q){
    switch(q.op){
      case 'read':return q.k==='prefs'?{auto:false,art:'icon'}:null
      case 'stats':return {total:catalog.length,roots:[{id:1,count:catalog.length,path:'X:/Mock',online:true}],categories:{kick:1110,keys:1110},packs:{A:1110,B:1110},styles:{House:2220},tags:{},fav:fav.size}
      case 'query':{
        const off=q.offset||0
        let ids=catalog.filter(id=>(q.view!=='fav'||fav.has(id))&&(!q.pack||q.pack===(id%2?'A':'B'))&&(!q.text||String(id)===q.text))
        return {items:ids.slice(off,off+q.limit).map(id=>clip(id)),total:off&&q.view!=='fav'&&!q.includeTotal?null:ids.length,offset:off}
      }
      case 'favorite':q.value?fav.add(q.clip):fav.delete(q.clip);return null
      case 'recommend':{
        const group=q.intent==='温暖钢琴'?'melody':q.intent==='水声'?'fx':q.group
        const category=group==='melody'?'keys':group==='fx'?'ambient':'kick'
        const id=group==='melody'?2:group==='fx'?3:1
        const items=q.exclude.includes(id)?[]:[{...clip(id,category),match:'exact',matchStyle:'House',pitch:group==='melody'?2:0}]
        return {items,hasMore:false,intent:q.intent,intentGroup:q.intent?group:''}
      }
      case 'audio':{
        const file=q.path+'-silent'
        buffers.set(file,music().createBuffer(1,4410,44100))
        return {path:file,duration:.1}
      }
      default:return null
    }
  }
  const replies=new Set()
  window.chrome=window.chrome||{}
  window.chrome.webview={addEventListener:(_,cb)=>{replies.add(cb)},removeEventListener:(_,cb)=>{replies.delete(cb)},postMessage(q){
    window.requests.push(q)
    const result=response(q)
    setTimeout(()=>replies.forEach(cb=>cb({data:{id:q.id,ok:true,result}})),['recommend','query'].includes(q.op)?window.delayMs:q.op==='audio'?window.audioDelayMs:0)
  }}
}
async function run(){
  const browser=await chromium.launch({headless:true,executablePath,args:['--mute-audio','--disable-background-networking']})
  let failures=0
  async function test(name,fn){
    const p=await browser.newPage({viewport:{width:1320,height:850}})
    const errors=[];p.on('pageerror',e=>errors.push(e.message));p.setDefaultTimeout(3500)
    try{
      await p.route(/^https?:/,r=>r.abort())
      await p.addInitScript(mockBridge)
      await p.goto(pathToFileURL(path.join(web,'index.html')).href)
      const wait=(f,arg)=>p.waitForFunction(f,arg),ev=(f,arg)=>p.evaluate(f,arg),click=css=>p.locator(css).first().click()
      const studio=async()=>{await click('[data-a=nav][data-v=studio]');await wait(()=>!!$('.rec'))}
      const intent=async(value='温暖钢琴')=>{await p.fill('#recIntent',value);await wait(value=>!!$('.rec')&&$('#recHint').textContent.includes(value),value)}
      const track=()=>wait(()=>mix.list.length&&mix.list.every(t=>!t.pending))
      await wait(()=>ready)
      await fn({p,wait,ev,click,studio,intent,track})
      assert.deepEqual(errors,[]);console.log('PASS',name)
    }catch(e){
      failures++;console.error('FAIL',name,e.message,errors,await p.evaluate(()=>document.querySelector('#toast')?.innerText).catch(()=>''))
    }finally{await p.close()}
  }
  try{
    await test('previously focused first row does not mask evicted page',async({ev})=>{
      const count=await ev(async()=>{
        for(let page=1;page<=15;page++){
          $('#scroll').scrollTop=height()*(page*PAGE+10)
          await fetchPage(page)
        }
        $('#scroll').scrollTop=0;renderRows(true)
        await new Promise(resolve=>setTimeout(resolve,120))
        return $$('.row').length
      })
      assert.ok(count>=10,'Only '+count+' rows rendered after returning to page 1')
    })
    await test('Ctrl selection, search, add picked clips by category',async({p,ev,click,wait})=>{
      await p.locator('.row[data-i="0"] .naming').click({modifiers:['Control']})
      await p.fill('#search','2');await wait(()=>total===1)
      await click('.pickBox');assert.equal(await ev(()=>picks.size),2)
      await click('[data-a=addPicks]');await wait(()=>!addingPicks)
      assert.deepEqual(await ev(()=>[mix.list.map(t=>t.group),picks.size,selecting]),[['drums','melody'],0,false])
    })
    await test('metadata change during add keeps the successful batch clear',async({ev})=>{
      const result=await ev(async()=>{
        togglePick(rows.get(0));const adding=addPicked();await favorite(rows.get(0));await adding
        return [mix.list.length,picks.size,selecting]
      })
      assert.deepEqual(result,[1,0,false])
    })
    await test('new pick of the same clip during add stays selected',async({ev})=>{
      const result=await ev(async()=>{
        togglePick(rows.get(0));const adding=addPicked();togglePick(rows.get(0));togglePick(rows.get(0));await adding
        return [mix.list.length,picks.size,selecting]
      })
      assert.deepEqual(result,[1,1,true])
    })
    await test('intent result add button routes to detected group',async({studio,intent,click,ev,track})=>{
      await studio();await intent();await click('.rec [data-a=recAdd]');await track()
      assert.deepEqual(await ev(()=>mix.list.map(t=>[t.group,t.pitch,t.error])),[['melody',2,'']])
    })
    await test('intent result keyboard A routes to detected group',async({studio,intent,ev,track,p})=>{
      await studio();await intent();await p.keyboard.press('Enter');await p.keyboard.press('ArrowDown');await p.keyboard.press('a');await track()
      assert.deepEqual(await ev(()=>mix.list.map(t=>[t.group,t.pitch])),[['melody',2]])
    })
    await test('intent follow audition handoff, no duplicate render',async({studio,intent,click,ev,wait,track})=>{
      await studio();await intent('水声');await click('.rec [data-a=recAudition]');await wait(()=>auditionState()?.playing)
      assert.equal(await ev(()=>mix.list.length),0)
      await click('.rec [data-a=recAdd]');await track()
      assert.deepEqual(await ev(()=>[mix.list[0].group,mix.list[0].error,auditionState(),requests.filter(q=>q.op==='audio').length]),['fx','',null,1])
    })
    await test('A uses the followed card and transfers the existing render',async({studio,intent,p,click,ev,wait,track})=>{
      await studio();await intent();await click('[data-a=recAudition]');await wait(()=>auditionState()?.playing)
      await p.keyboard.press('a');await track()
      assert.deepEqual(await ev(()=>[mix.list[0].id,mix.list[0].group,mix.list[0].pitch,requests.filter(q=>q.op==='audio').length,auditionState()]),[2,'melody',2,1,null])
    })
    await test('A while follow is pending transfers that request once',async({studio,intent,p,click,ev,wait,track})=>{
      await studio();await intent();await ev(()=>window.audioDelayMs=280);await click('[data-a=recAudition]');await wait(()=>auditionState()?.pending)
      await p.keyboard.press('a');await track()
      assert.deepEqual(await ev(()=>[mix.list[0].id,mix.list[0].pitch,requests.filter(q=>q.op==='audio').length,auditionState()]),[2,2,1,null])
    })
    await test('follow toggle, tab switch and navigation cancel playback',async({studio,intent,click,ev,wait})=>{
      await studio();await intent();await click('[data-a=recAudition]');await wait(()=>auditionState()?.playing)
      await click('[data-a=recAudition]');await wait(()=>!auditionState()&&!playing)
      await click('[data-a=recAudition]');await wait(()=>auditionState()?.playing)
      await click('[data-a=browseMode]');await wait(()=>browsing&&!!$('.rec')&&!auditionState()&&!playing)
      await click('[data-a=recAudition]');await wait(()=>auditionState()?.playing)
      await click('[data-a=suggestMode]');await wait(()=>!browsing&&!!$('.rec')&&!auditionState()&&!playing)
      await click('[data-a=recAudition]');await wait(()=>auditionState()?.playing)
      await click('[data-a=nav][data-v=all]');await wait(()=>view==='all'&&!auditionState()&&!playing)
      assert.deepEqual(await ev(()=>[mix.list.length,ghosts.length]),[0,0])
    })
    await test('drag to ungrouped area uses detected group',async({studio,intent,p,ev,track})=>{
      await studio();await intent();await p.locator('.rec').first().dragTo(p.locator('#rackBar'))
      await track();assert.deepEqual(await ev(()=>mix.list.map(t=>[t.group,t.pitch])),[['melody',2]])
    })
    await test('intent drag to explicit target overrides detected group',async({studio,intent,p,ev,track})=>{
      await studio();await intent();await p.locator('.rec').first().dragTo(p.locator('#rack .group[data-g=vocal]'))
      await track();assert.deepEqual(await ev(()=>mix.list.map(t=>[t.group,t.pitch])),[['vocal',2]])
    })
    await test('changing group after intent selects requested group',async({studio,intent,click,wait,ev})=>{
      await studio();await intent();await click('#groupTabs [data-g=drums]')
      await wait(()=>!!$('.rec')&&todo.size===0)
      assert.deepEqual(await ev(()=>[ghosts[0].category,recIntent]),['kick',''])
    })
    await test('group tabs, rack and focused input stay in sync',async({studio,ev,wait,p})=>{
      await studio();await p.fill('#recIntent','温暖钢琴');await ev(()=>$('#recIntent').setSelectionRange(1,3))
      await wait(()=>$('#recHint').textContent.includes('温暖钢琴'))
      assert.deepEqual(await ev(()=>[document.activeElement.id,$('#recIntent').selectionStart,$('#recIntent').selectionEnd,$('#groupTabs .chosen').dataset.g,$('#rack .highlight').dataset.g]),['recIntent',1,3,'melody','melody'])
    })
    await test('wide mode with intent respects the relaxed style filter',async({studio,ev,wait,p,intent})=>{
      await studio();await ev(()=>mix.style='House');await intent();await p.selectOption('#recMode','wide');await wait(()=>!!$('.rec')&&todo.size===0)
      assert.ok(await ev(()=>!$('#recHint').innerText.includes('仅选 House')))
    })
    await test('switching to browse cancels a pending intent query',async({studio,ev})=>{
      await studio()
      const queries=await ev(async()=>{
        setRecIntent('温暖钢琴');await startBrowsing();const count=requests.length
        await new Promise(resolve=>setTimeout(resolve,370))
        return requests.slice(count).filter(q=>q.op==='query').length
      })
      assert.equal(queries,0)
    })
    await test('favorite removal on last page preserves nearest valid page',async({studio,click,p,wait,ev})=>{
      await studio();await click('[data-a=browseMode]');await p.selectOption('#browseView','fav');await wait(()=>browserState.total===49)
      await p.fill('#browseNumber','3');await p.keyboard.press('Enter');await wait(()=>browserState.offset===48&&ghosts.length===1)
      await click('.recFav');await wait(()=>browserState.total===48&&ghosts.length>0)
      assert.deepEqual(await ev(()=>[browserState.offset,ghosts[0].id,$('#browseNumber').value]),[24,25,'2'])
    })
  }finally{await browser.close()}
  if(failures)process.exitCode=1
}
run().catch(e=>{console.error(e);process.exitCode=1})
