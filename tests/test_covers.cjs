'use strict'
// node tests/test_covers.cjs web. Browser canvas fixtures and a local WebView simulation only.
const path=require('node:path'),fs=require('node:fs'),assert=require('node:assert/strict')
const {chromium}=require(process.env.PLAYWRIGHT_CORE||'playwright-core')
const web=path.resolve(process.argv[2]||'web'),origin='https://unit.invalid/'
function init(){
 const canvas=document.createElement('canvas'),ctx=canvas.getContext('2d')
 function png(left,right=left){
  canvas.width=96;canvas.height=48;ctx.fillStyle=left;ctx.fillRect(0,0,48,48);ctx.fillStyle=right;ctx.fillRect(48,0,48,48)
  return canvas.toDataURL('image/png')
 }
 const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms))
 const lab=window.lab={red:png('red'),blue:png('blue'),green:png('lime'),split:png('red','blue'),store:new Map(),calls:[],gates:{},fail:new Set(),active:0,peak:0,errors:[],checks:[],delay,
  hold(key){let release;const wait=new Promise(r=>release=r);this.gates[key]={wait,release}},
  release(key){this.gates[key].release();delete this.gates[key]},
  async settle(){await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));await delay(50)},
  async until(check){const end=performance.now()+2200;while(!check()&&performance.now()<end)await delay(15);return !!check()},
  reads(){return this.calls.filter(q=>q.op==='read'&&/^(pack|genre)-cover:/.test(q.k)).map(q=>q.k)},
  writes(){return this.calls.filter(q=>q.op==='save')},
  check(name,actual,expected){this.checks.push({name,ok:JSON.stringify(actual)===JSON.stringify(expected),actual,expected})},
  src(sel){return document.querySelector(sel)?.getAttribute('src')},
  file(name='fixture.png',data=this.split){const bytes=Uint8Array.from(atob(data.split(',')[1]),s=>s.charCodeAt(0));return new File([bytes],name,{type:'image/png'})},
  choose(file=this.file()){
   const input=document.querySelector('#packCoverInput'),dt=new DataTransfer();dt.items.add(file);input.files=dt.files
   return handlePackCoverFile(input)
  },
  async hue(data){
   if(!data)return 'missing'
   const img=new Image();img.src=data;await img.decode();ctx.drawImage(img,0,0,1,1)
   const [r,g,b]=ctx.getImageData(0,0,1,1).data
   return (r>b+100?'red':b>r+100?'blue':'middle')+'/'+img.width+'x'+img.height
  }}
 window.addEventListener('unhandledrejection',e=>lab.errors.push(String(e.reason)))
 const target=new EventTarget();window.chrome=window.chrome||{};window.chrome.webview=target
 target.postMessage=async raw=>{
  const q=structuredClone(raw),{op,k,id}=q,key=k?op+':'+k:op,photo=op==='read'&&/^(pack|genre)-cover:/.test(k)
  lab.calls.push(q);if(photo)lab.peak=Math.max(lab.peak,++lab.active)
  const result=op==='read'?(k==='prefs'?{art:'icon',auto:false}:lab.store.get(k)??null):op==='stats'?{total:0,roots:[{id:1,count:0,path:'X:/Mock',online:true}],categories:{},packs:{},styles:{},tags:{},fav:0}:op==='query'?{items:[],total:0,offset:0}:op==='packpaths'?q.names.map(n=>'X:/Mock/'+n+'/clip.wav'):op==='$covers'?q.items.map(()=>lab.green):op==='relocate'?[]:true
  const gate=lab.gates[key]||(photo&&lab.gates.photos)
  if(gate)await gate.wait
  await delay(0)
  const ok=!lab.fail.delete(key)
  if(ok&&op==='save')lab.store.set(k,q.v)
  if(photo)lab.active--
  target.dispatchEvent(new MessageEvent('message',{data:{id,ok,result,error:'fixture '+key}}))
 }
}
async function main(){
 const browser=await chromium.launch({channel:'msedge',headless:true,args:['--mute-audio','--disable-background-networking']}),checks=[],errors=[],metrics={}
 const c=await browser.newContext({viewport:{width:1050,height:690},serviceWorkers:'block'});c.setDefaultTimeout(4500)
 try{
  await c.route('**/*',r=>{
   const url=new URL(r.request().url()),file=url.pathname.slice(1)||'index.html'
   if(url.origin+'/'!==origin||!fs.existsSync(path.join(web,file))){errors.push('external request '+url.origin);return r.abort()}
   return r.fulfill({path:path.join(web,file)})
  })
  await c.addInitScript(init)
  async function run(tag,action){
   const p=await c.newPage();p.on('pageerror',e=>errors.push(e.message))
   try{
    await p.goto(origin);await p.waitForFunction(()=>typeof ready!=='undefined'&&ready)
    const result=await p.evaluate(action)
    if(result)metrics[tag]=result
    const out=await p.evaluate(()=>({checks:lab.checks,errors:lab.errors}))
    checks.push(...out.checks);errors.push(...out.errors)
   }catch(e){errors.push(tag+' '+e.message.slice(0,500))}finally{await p.close()}
  }
  await run('shelf',async()=>{
   const names=Array.from({length:72},(_,i)=>'Fixture '+String(i+1).padStart(2,'0'))
   stats.packs=Object.fromEntries(names.map((n,i)=>[n,80-i]));initPackCoverIndex(names)
   for(const n of names)lab.store.set(packCoverKey(n),lab.red)
   lab.hold('photos');await navigate('packs');await lab.settle()
   const start=lab.reads().length,peak=lab.peak,tail=names.at(-1)
   lab.check('shelf limits active custom reads to three',start>0&&peak<=3,true)
   lab.check('offscreen shelf tail not requested initially',lab.reads().includes(packCoverKey(tail)),false)
   keyword=tail;renderPacks();await lab.settle();lab.release('photos')
   await lab.until(()=>lab.src('.packArt img')===lab.red);await lab.settle()
   lab.check('filter displays matching custom pack',[$('.packArt')?.dataset.coverPack,lab.src('.packArt img')===lab.red],[tail,true])
   lab.check('unmounted card reads discarded',lab.reads().length<=4,true)
   lab.check('shelf reads unique names',new Set(lab.reads()).size===lab.reads().length,true)
   return {initial:start,peak,afterFilter:lab.reads().length}
  })
  await run('switching',async()=>{
   const A='First album',B='Next album',gate='read:'+packCoverKey(A)
   initPackCoverIndex([A,B]);lab.store.set(packCoverKey(A),lab.red);lab.store.set(packCoverKey(B),lab.blue);lab.hold(gate)
   const show=async(pack,id)=>{await navigate('all',{pack});current={name:pack,id,pack,category:'kick',duration:.1,path:'X:/Mock/'+pack+'/clip.wav'};deck(true)}
   const seen=()=>['.packHeadArt','#deck .nowArt'].map(sel=>[$(sel)?.dataset.coverPack,lab.src(sel+' img')===lab.blue])
   await show(A,1);await lab.until(()=>lab.active===1);await show(B,2);await lab.until(()=>seen().every(e=>e[1]))
   lab.check('switching albums renders new header and deck before old reply',seen(),[[B,true],[B,true]])
   lab.release(gate);await lab.until(()=>lab.active===0);await lab.settle()
   lab.check('old cover never replaces selected album header or deck',seen(),[[B,true],[B,true]])
   lab.check('one read per pack across mounted copies',lab.reads(),[packCoverKey(A),packCoverKey(B)])
   await show(A,1);lab.check('return uses first pack cached picture',[lab.src('.packHeadArt img')===lab.red,lab.src('#deck .nowArt img')===lab.red,lab.reads().length],[true,true,2])
  })
  await run('genres',async()=>{
   const names=Array.from({length:35},(_,i)=>'Style '+(i+1));stats.styles=Object.fromEntries(names.map(n=>[n,9]));initGenreCoverIndex(names)
   for(const n of names)lab.store.set(genreCoverKey(n),lab.blue)
   lab.hold('photos');head();await lab.settle();const edit=$('.genreEdit');edit.focus()
   lab.check('horizontal strip defers offscreen artwork',lab.active>0&&lab.peak<=3&&!lab.reads().includes(genreCoverKey(names.at(-1))),true)
   lab.release('photos');await lab.until(()=>lab.src('.genre-card .customArt')===lab.blue);await lab.settle()
   lab.check('finishing artwork preserves keyboard focus',document.activeElement===edit,true)
   const track=$('#genresTrack');track.scrollLeft=track.scrollWidth;await lab.until(()=>lab.src('.genre-card:last-child .customArt')===lab.blue)
   lab.check('horizontal scroll resolves newly visible genre',lab.src('.genre-card:last-child .customArt')===lab.blue,true)
   lab.check('quick horizontal jump skips invisible middle cards',lab.reads().includes(genreCoverKey(names[18])),false)
   return {peak:lab.peak,afterJump:lab.reads().length}
  })
  await run('races',async()=>{
   const title='Set "A" & B',p=packCoverKey(title),g=genreCoverKey(title)
   initPackCoverIndex([title]);initGenreCoverIndex([title]);lab.store.set(p,lab.red);lab.store.set(g,lab.green)
   lab.hold('photos');const jobs=[loadPackCover(title),loadPackCover(title),loadGenreCover(title),loadGenreCover(title)]
   lab.check('duplicate reads coalesced separately by pack and genre',lab.reads(),[p,g])
   await savePackCover(title,lab.blue);await resetGenreCover(title);lab.release('photos');await Promise.all(jobs)
   lab.check('old pack reply cannot replace new image',[packCoverData.get(title)===lab.blue,lab.store.get(p)===lab.blue],[true,true])
   lab.check('old genre reply cannot resurrect cleared image',[genreCoverData.get(title)==null,lab.store.get(g),genreCoverIndex.has(title)],[true,null,false])
   $('#list').innerHTML=cover(title)+genreCard(title,1,42)
   lab.check('same label in different types stays isolated',[lab.src('.cover img')===lab.blue,!!$('.genre-card .customArt')],[true,false])
   lab.check('escaped display name survives replacement',$('.cover').dataset.coverPack,title)
   const fresh='retry';initPackCoverIndex([fresh]);lab.store.set(packCoverKey(fresh),lab.blue);lab.fail.add('read:'+packCoverKey(fresh))
   const one=await loadPackCover(fresh),two=await loadPackCover(fresh)
   lab.check('a temporary read failure can be retried without restart',[one,two===lab.blue],[null,true])
   initGenreCoverIndex(['invalid']);lab.store.set(genreCoverKey('invalid'),'not image data');await loadGenreCover('invalid')
   lab.check('invalid stored cover uses fallback without remote fetch',genreCard('invalid',0,1).includes('customArt'),false)
  })
  await run('opening',async()=>{
   const name='slow';initPackCoverIndex([name]);lab.store.set(packCoverKey(name),lab.green);lab.hold('photos')
   const start=editPackCover(name);await lab.settle()
   lab.check('slow image read leaves editor immediately cancellable',!!$('#packCoverPreview'),true)
   dismiss();lab.release('photos');await start;await lab.settle()
   lab.check('cancelled opening cannot reappear',[$('#shade').hidden,coverEditorPack],[true,''])
   dismiss();initGenreCoverIndex(['old']);lab.store.set(genreCoverKey('old'),lab.red);lab.hold('photos')
   const old=editGenreCover('old',1);await lab.settle();modal('Another dialog','<p>hold</p>');lab.release('photos');await old;await lab.settle()
   lab.check('superseded genre opening preserves newer dialog',[$('#dialogTitle').textContent,coverEditorPack],['Another dialog',''])
   lab.check('opening and cancelling writes nothing',lab.writes().length,0)
  })
  await run('crop',async()=>{
   await editPackCover('crop');const raw=window.createImageBitmap;lab.hold('bad')
   window.createImageBitmap=async file=>{if(file.name==='old.png'){await lab.gates.bad.wait;throw Error('delayed invalid file')}return raw.call(window,file)}
   const first=lab.choose(lab.file('old.png')).then(()=>false,()=>true)
   await lab.choose();lab.release('bad');const rejected=await first
   lab.check('obsolete decode failure stays silent',rejected,false)
   lab.check('obsolete decode failure keeps newer bitmap',[!!coverEditorBitmap,!$('#coverCropWrap').hidden,!$('[data-a=savePackCover]').disabled],[true,true,true])
   updateCoverCrop(0);updateCoverCrop(1);await commitPackCover()
   lab.check('save flushes latest horizontal crop',await lab.hue(lab.store.get(packCoverKey('crop'))),'blue/512x512')
   lab.check('editor cleanup releases bitmap and drafts',[!coverEditorBitmap,!pendingPackCover,$('#shade').hidden],[true,true,true])
   await editGenreCover('crop',1);await lab.choose();updateCoverCrop(0);await commitPackCover()
   lab.check('genre crop stores independently',await lab.hue(lab.store.get(genreCoverKey('crop'))),'red/512x512')
   lab.check('only local cover and index keys are saved',lab.writes().map(q=>q.k),['pack-cover:crop','packCoverIndex','genre-cover:crop','genreCoverIndex'])
   lab.check('uploaded filename and original not stored',lab.writes().some(q=>JSON.stringify(q).includes('fixture.png')||q.v===lab.split),false)
   lab.check('no cover included in mix, theme, peer messages or export',[JSON.stringify(snapshot()).includes('data:image'),JSON.stringify(prefs).includes('data:image'),lab.calls.some(q=>q.op!=='save'&&JSON.stringify(q).includes('data:image'))],[false,false,false])
   await editPackCover('crop');await lab.choose();const before=lab.writes().length;dismiss()
   lab.check('cancel discards unsaved crop',[lab.writes().length===before,!coverEditorBitmap,coverEditorPack],[true,true,''])
   await editPackCover('crop');await restorePackCover()
   lab.check('reset removes only that pack and restores fallback',[lab.store.get('pack-cover:crop'),lab.store.get('packCoverIndex'),genreCoverIndex.has('crop'),!!genreCoverData.get('crop')],[null,[],true,true])
  })
  await run('lateFile',async()=>{
   await editPackCover('A');const raw=window.createImageBitmap;lab.hold('oldFile')
   window.createImageBitmap=async file=>{const bmp=await raw.call(window,file);if(file.name==='hold.png'){lab.old=bmp;await lab.gates.oldFile.wait}return bmp}
   const old=lab.choose(lab.file('hold.png'));await lab.until(()=>!!lab.old);dismiss();await editPackCover('B');await lab.choose(lab.file('second.png',lab.blue))
   lab.release('oldFile');await old;lab.check('late successful decode closes only its old bitmap',[lab.old.width,coverEditorPack,await lab.hue(pendingPackCover)],[0,'B','blue/512x512'])
   let failed=false;try{await lab.choose(new File(['not valid'],'bad.png',{type:'image/png'}))}catch{failed=true}
   lab.check('new invalid file disables save and clears draft',[failed,!coverEditorBitmap,!pendingPackCover,$('[data-a=savePackCover]').disabled],[true,true,true,true])
   lab.check('invalid replacement removes misleading old draft preview',!!$('.coverPreviewImage'),false)
   await lab.choose();await commitPackCover();lab.check('only last open pack can be saved',[lab.store.has('pack-cover:A'),lab.store.has('pack-cover:B')],[false,true])
  })
  await run('pending',async()=>{
   await savePackCover('busy',lab.red);await editPackCover('busy');await lab.choose();updateCoverCrop(1)
   const gate='save:pack-cover:busy';lab.hold(gate);const job=commitPackCover();await lab.settle()
   lab.check('save disables conflicting reset and new file selection',[$('[data-a=resetPackCover]').disabled,$('button[data-a=pickPackCover]').disabled],[true,true])
   const dup=commitPackCover();await lab.settle();lab.release(gate);await Promise.all([job,dup])
   lab.check('double submit persists selected image only once',lab.writes().filter(q=>q.k==='pack-cover:busy').length,2)
   lab.check('saved photo matches confirmed crop',await lab.hue(lab.store.get('pack-cover:busy')),'blue/512x512')
   await editPackCover('failed');await lab.choose();lab.fail.add('save:packCoverIndex')
   let error=false;try{await commitPackCover()}catch{error=true}
   lab.check('failed index save keeps editable draft for retry',[error,coverEditorPack,!$('[data-a=savePackCover]').disabled,!!pendingPackCover],[true,'failed',true,true])
   lab.check('failed first index write leaves no orphan picture',lab.store.get('pack-cover:failed')==null,true)
   await commitPackCover();lab.check('retry keeps existing names and indexes once',lab.store.get('packCoverIndex'),['busy','failed'])
   lab.fail.add('save:packCoverIndex');try{await resetPackCover('failed')}catch{}
   lab.check('cleared picture not displayed after index write failure',[lab.store.get('pack-cover:failed'),!!packCoverData.get('failed')],[null,false])
   await resetPackCover('failed');lab.check('retrying index cleanup removes name',lab.store.get('packCoverIndex'),['busy'])
  })
  await run('reopen',async()=>{
   const name='again',open=()=>editGenreCover(name,0),key=genreCoverKey(name),gate='save:'+key
   const reset=()=>!!$('#modal [data-a=resetPackCover]')?.getClientRects().length
   await open();await lab.choose(lab.file('blue.png',lab.blue));lab.hold(gate)
   const first=commitPackCover();await lab.until(()=>lab.writes().length>0);dismiss();await open()
   lab.check('clean editor has no reset before first write acknowledgement',reset(),false)
   lab.release(gate);await first;await lab.settle()
   lab.check('completed save keeps reopened editor and shows reset',[coverEditorPack,reset()],[name,true])
   lab.check('completed save refreshes reopened genre preview',await lab.hue(lab.src('#packCoverPreview img')),'blue/512x512')
   dismiss();await open();lab.hold(gate);const remove=restorePackCover();await lab.until(()=>lab.writes().some(q=>q.k===key&&q.v===null));dismiss();await open()
   lab.release(gate);await remove;await lab.settle()
   lab.check('completed reset refreshes reopened genre editor',[coverEditorPack,reset(),!!$('#packCoverPreview img')],[name,false,false])
   dismiss();await open();await lab.choose(lab.file('red.png',lab.red));lab.hold(gate);const previous=commitPackCover();await lab.settle();dismiss();await open();await lab.choose(lab.file('draft.png',lab.blue))
   lab.release(gate);await previous;await lab.settle()
   lab.check('late save leaves a newer draft intact',[await lab.hue(lab.src('#packCoverPreview img')),await lab.hue(pendingPackCover),reset()],['blue/512x512','blue/512x512',true]);dismiss()
  })
  await run('clean',async()=>{
   const name='again';$('#list').innerHTML=cover(name)+genreCard(name,0,5);await lab.settle()
   lab.check('empty store starts without personal covers',[packCoverIndex.size,genreCoverIndex.size,packGallery.entries.size],[0,0,0])
   lab.check('same names in a fresh store have no personal art or writes',[$$('#list img').length,lab.reads().length,lab.writes().length],[0,0,0])
  })
  await run('writes',async()=>{
   await saveGenreCover('A',lab.red);lab.hold('save:genreCoverIndex')
   const reset=resetGenreCover('A');await lab.until(()=>lab.store.get('genre-cover:A')===null)
   const saveAgain=saveGenreCover('A',lab.blue);await lab.settle();lab.release('save:genreCoverIndex');await Promise.all([reset,saveAgain])
   lab.check('new save queued during reset restores genre index',[lab.store.get('genreCoverIndex'),genreCoverIndex.has('A'),lab.store.get('genre-cover:A')===lab.blue,genreCoverData.get('A')===lab.blue],[['A'],true,true,true])
   await Promise.all([savePackCover('P1',lab.red),savePackCover('P2',lab.blue)])
   lab.check('parallel saves retain both index entries',lab.store.get('packCoverIndex'),['P1','P2'])
  })
  await run('defaults',async()=>{
   prefs.art='anime';lab.check('legacy gallery mode falls back to icons',artMode(),'icon')
   prefs.art='mascot';lab.check('old mascot preference falls back to icons',artMode(),'icon')
   $('#list').innerHTML=cover('Foo')+genreCard('Style',0,3)
   lab.check('icons render without images',[$$('#list img').length,$$('#list svg').length>=2],[0,true])
   await savePackCover('Foo',lab.green);await saveGenreCover('Style',lab.green)
   lab.check('custom images take precedence',[lab.src('.cover img')===lab.green,lab.src('.genre-card img')===lab.green],[true,true])
   await resetPackCover('Foo');await resetGenreCover('Style')
   lab.check('reset restores icons',[$$('#list img').length,$$('#list svg').length>=2],[0,true])
   lab.check('icon mode skips original cover lookups',[lab.calls.some(q=>q.op==='$covers'),artCache.size],[false,0])
  })
  await run('originals',async()=>{
   prefs.art='pack';lab.hold('packpaths');$('#list').innerHTML=cover('old');await lab.until(()=>lab.calls.some(q=>q.op==='packpaths'))
   resetArtCache();$('#list').replaceChildren();lab.release('packpaths');await lab.until(()=>artJobs===0)
   lab.check('invalidated path lookup skips obsolete image RPC',lab.calls.filter(q=>q.op==='$covers').length,0)
   lab.check('discarded default results cannot reenter cache',artCache.size,0)
   lab.calls=[];const a={pack:'set',path:'X:/Mock/set/clip1.wav'},b={pack:'set',path:'X:/Mock/set/clip2.wav'}
   $('#list').innerHTML=cover(a)+cover(b);await lab.until(()=>$$('.cover img').length===2)
   lab.check('same folder and pack coalesce forward slash paths',lab.calls.filter(q=>q.op==='$covers').flatMap(q=>q.items).length,1)
   lab.check('both default images appear',$$('.cover img').map(v=>v.src===lab.green),[true,true])
   await savePackCover('set',lab.blue);lab.check('manual photo updates both mounted copies',$$('.cover img').map(v=>v.src===lab.blue),[true,true])
   await resetPackCover('set');lab.check('reset reuses untouched original cache',$$('.cover img').map(v=>v.src===lab.green),[true,true])
  })
  await run('moveRead',async()=>{
   initPackCoverIndex(['Old']);lab.store.set('pack-cover:Old',lab.red);lab.fail.add('read:pack-cover:Old')
   await migratePackCover('Old','New')
   lab.check('migration warns on transient source read failure and does not overwrite destination',[$('#toast').textContent.includes('封面'),lab.writes().length],[true,0])
   await migratePackCover('Old','New');lab.check('migration retries a transient read error',lab.store.get('pack-cover:New')===lab.red,true)
  })
  await run('relocation',async()=>{
   lab.store.set(packCoverKey('Old'),lab.red);initPackCoverIndex(['Old']);lab.hold('photos')
   const move=migratePackCover('Old','New');await lab.until(()=>lab.active>0);await savePackCover('New',lab.blue);lab.release('photos');await move
   lab.check('slow relocation cannot overwrite explicit target setting',[packCoverData.get('New')===lab.blue,lab.store.get('pack-cover:New')===lab.blue],[true,true])
   await migratePackCover('Old','Fresh');lab.check('relocation copies when destination has no override',lab.store.get('pack-cover:Fresh')===lab.red,true)
   lab.fail.add('save:pack-cover:Moved');detail={path:'X:/Old/clip.wav',pack:'Old'};let err=false
   try{await relocateSource({path:'X:/Old',id:1},'X:/Moved')}catch{err=true}
   lab.check('optional image failure cannot stop relocation of audio',[err,detail.path.replaceAll('\\','/'),detail.pack],[false,'X:/Moved/clip.wav','Moved'])
   lab.check('failed optional image migration reported to user',$('#toast').textContent.includes('封面'),true)
  })
  checks.push({name:'no unexpected network or browser exceptions',ok:errors.length===0,actual:errors,expected:[]})
  console.log(JSON.stringify({browser:browser.version(),metrics,checks},null,2))
  if(!process.argv.includes('--measure'))assert.deepEqual(checks.filter(q=>!q.ok).map(q=>q.name),[])
 }finally{await browser.close()}
}
main().catch(e=>{console.error(e);process.exitCode=1})
