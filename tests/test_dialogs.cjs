'use strict'
// One disposable page, host calls and audio fully simulated. Network blocked.
// From the source root: node tests/test_dialogs.cjs [web]
const {chromium}=require(process.env.PLAYWRIGHT_CORE||'playwright-core')
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict')
const web=path.resolve(process.argv[2]||'web'),origin='https://unit.invalid/'
async function setup(payload){
  window.taps=[]
  rpc=async(op,args={})=>{
    if(op==='audio'){
      const ctx=music(),b=ctx.createBuffer(2,ctx.sampleRate*2,ctx.sampleRate),path='fixture-'+args.path
      buffers.set(path,b);return {path,peak:0,duration:2,frames:b.length,beats:4}
    }
    if(op==='$drag'||op==='$dragCancel'||op==='$broadcast')taps.push({op,args:structuredClone(args)})
    if(op==='$drag')return new Promise(()=>{})
    return true
  }
  recommendations=refreshSuggestions=()=>{}
  if(mini){await boot();acceptMix(payload);return}
  navigate('studio')
  const sample=id=>({id,name:'模拟鼓组 '+id,path:'X:/mock-'+id+'.wav',category:'drums',wave:[10,25,55,114,79,254,161,220,70,129,80,37],kind:'loop',bpm:120,duration:2,state:1})
  await addClips([sample(1),sample(2)])
  $('#toast').hidden=true
  return {mix,playing:false,previewUid:'',at:0,rendered:[],lastLabel:'',busyExport:false,canBack:true,canRedo:false}
}
function focus(){const a=document.activeElement;return {tag:a?.tagName,action:a?.dataset.a||a?.id,inModal:!!a?.closest('#modal'),inPopup:!!a?.closest('#pop'),open:!$('#shade').hidden,rows:mix.list.length}}
async function main(){
  const errors=[],checks=[]
  const body=fs.readFileSync(path.join(web,'main.js'),'utf8');assert.ok(body.includes('boot().catch(fail)'))
  const browser=await chromium.launch({channel:'msedge',headless:true,args:['--mute-audio','--autoplay-policy=no-user-gesture-required','--disable-background-networking']})
  try{
    console.log(browser.version())
    const c=await browser.newContext({viewport:{width:936,height:626},serviceWorkers:'block'});c.setDefaultTimeout(3500)
    await c.route('**/*',route=>{
      const url=new URL(route.request().url()),file=url.pathname.slice(1)||'index.html'
      if(url.origin+'/'!==origin||!fs.existsSync(path.join(web,file)))return route.abort()
      if(file==='main.js')return route.fulfill({contentType:'text/javascript',body:body.replace('boot().catch(fail)',()=> 'if(!mini)mountLibrary()')})
      return route.fulfill({path:path.join(web,file)})
    })
    const p=await c.newPage();p.on('pageerror',e=>errors.push(e.message));const first=sel=>p.locator(sel).first(),key=k=>p.keyboard.press(k)
    const settings='.track button[data-a="m.params"]',exporter='[data-a="exportMenu"]',fx='.track [data-a="m.effects"]'
    const check=(name,ok,evidence)=>{
      checks.push({name,ok:!!ok})
      if(!ok)console.error('FAIL',name,JSON.stringify(evidence))
    }
    const state=()=>p.evaluate(focus)
    const edit=async()=>{await first(settings).focus();await key('Enter')}
    const cancel=async()=>{if((await state()).open)await key('Escape')}
    await p.goto(origin);const payload=await p.evaluate(setup,null)
    await first(exporter).focus();await key('Enter')
    const menu=await state();check('enter export',menu.inPopup,menu)
    await key('ArrowDown');const next=await state();check('arrow in menu',next.inPopup&&menu.action!==next.action,next)
    await key('Tab');const tab=await state();check('tab stays in popup',tab.inPopup,tab)
    await key('Escape');const afterMenu=await state();check('escape restores export',afterMenu.action==='exportMenu',afterMenu)
    await p.evaluate(()=>customFilter($('[data-a="exportMenu"]'),'bpm'))
    await first('#pop input').focus();await first('#pop input').fill('145');await key('ArrowUp')
    check('native number keys',(await first('#pop input').inputValue())==='146');await key('Escape')
    for(const area of ['.track','.group.populated .groupTitle'])for(const [act,name] of [['mute','静音'],['solo','独奏']]){
      const selector=area+' [data-a="m.'+act+'"]',b=first(selector)
      await b.focus();const label=await b.getAttribute('aria-label'),off=await b.getAttribute('aria-pressed')
      await key('Enter');const on=await b.getAttribute('aria-pressed');await key('Enter')
      check(selector,label?.includes(name)&&off==='false'&&on==='true'&&await b.getAttribute('aria-pressed')==='false',{label,off,on})
    }
    await edit();await first('#offset').fill('2');await first('#interval').fill('4');await first('[data-a="saveTrack"]').click()
    for(const id of ['offset','interval','tBpm','tPitch']){
      await edit();const field=first('#'+id);await field.focus();await key('Control+a');await key('Minus')
      const bad=await field.evaluate(el=>el.validity.badInput||el.value==='-')
      await first('[data-a="saveTrack"]').click()
      const result=await p.evaluate(()=>({id:document.activeElement.id,shown:!$('#shade').hidden,warning:!$('#toast').hidden,offset:mix.list[0].offset,repeat:mix.list[0].repeat}))
      check('reject incomplete '+id,bad&&result.id===id&&result.shown&&result.warning&&result.offset===2&&result.repeat===4,result)
      await cancel()
    }
    await edit();await first('#offset').fill('');await first('#interval').fill('');await first('[data-a="saveTrack"]').click()
    check('intentional blank',await p.evaluate(()=>$('#shade').hidden&&mix.list[0].offset===0&&mix.list[0].repeat==null))
    for(const moved of [false,true]){
      const a=await first('.trackName').boundingBox();await p.evaluate(()=>{taps.length=0})
      await p.mouse.move(a.x+10,a.y+12);await p.mouse.down();if(moved)await p.mouse.move(a.x+24,a.y+12)
      await key('Escape');await p.mouse.move(a.x+28,a.y+12)
      const before=await p.evaluate(()=>taps.filter(t=>t.op.startsWith('$drag')))
      await p.mouse.up();const after=await p.evaluate(()=>taps.filter(t=>t.op.startsWith('$drag')))
      check('cancel source drag '+moved,(moved?before.length===2&&before[0].op==='$drag'&&before[1].op==='$dragCancel'&&before[0].args.gesture===before[1].args.gesture:before.length===0)&&before.length===after.length&&!(await state()).open,{before,after})
      await cancel()
    }
    await first(fx).focus();await key('Enter');await key('Escape');const restored=await state()
    check('effects escape',restored.action==='m.effects'&&!restored.open&&await p.evaluate(()=>!$('#app').inert),restored)
    await first(fx).click();await first('[data-fx-action="apply"]').click();await p.waitForSelector('#shade',{state:'hidden'})
    check('effects apply releases background',await p.evaluate(()=>!$('#app').inert))
    await first(settings).focus();await p.evaluate(()=>{window.confirmations=0;confirmDo('删除测试','是否删除',()=>confirmations++)})
    await key('Enter');await cancel();check('confirm defaults safe',await p.evaluate(()=>!confirmations&&!$('#app').inert))
    await edit();await p.evaluate(()=>{modal('下一步','<input>');dismiss()})
    check('nested dialog', (await state()).action==='m.params')
    await edit();await p.evaluate(()=>{studioDraw();dismiss()})
    check('return after row replacement',(await state()).action==='m.params')
    for(const isMini of [false,true]){
      if(isMini){await p.goto(origin+'?mini=1');await p.setViewportSize({width:456,height:486});await p.evaluate(setup,payload)}
      const tag=isMini?'mini':'main';await edit();const active=await state()
      check(tag+' initial focus',active.inModal&&active.open,active)
      check(tag+' labelled inert',await p.evaluate(()=>$('#app').inert&&document.getElementById($('#modal').getAttribute('aria-labelledby'))?.textContent==='轨道设置'))
      await key('Tab');const f=await state();check(tag+' tab in modal',f.inModal,f)
      await key('Enter');const saved=await state();check(tag+' blocked delete',saved.rows===2,saved);await cancel()
      const back=await state();check(tag+' restore after escape',back.action==='m.params'&&await p.evaluate(()=>!$('#app').inert),back)
      await edit();await first('#modal [data-a="dismiss"]').focus();await key('Shift+Tab');const last=await state()
      await key('Tab');const start=await state();check(tag+' wrap focus',last.action==='saveTrack'&&start.action==='dismiss',{last,start})
      await p.mouse.click(3,40);const outside=await state();check(tag+' dismiss on shade',!outside.open&&await p.evaluate(()=>!$('#app').inert),outside)
      await cancel()
    }
    assert.equal(c.pages().length,1);await c.close()
    console.log('Dialogs:',checks.filter(x=>x.ok).length+'/'+checks.length)
    assert.deepEqual(errors,[]);assert.deepEqual(checks.filter(x=>!x.ok),[])
  }finally{await browser.close()}
}
main().catch(e=>{console.error(e);process.exitCode=1})
