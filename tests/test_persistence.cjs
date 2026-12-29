'use strict'
// Real workbench, controlled settings bridge and silent Web Audio. Each reset
// loads a new document. Only JSON crosses the simulated storage boundary.
const {withStudio}=require('./studio_harness.cjs')
const sample=id=>({uid:'uid-'+id,path:'X:/sample-'+id+'.wav',name:'test '+id,kind:'loop',source:120,pitch:0,
 category:'other',group:'other',duration:2,gain:.75,pan:0,offset:0,repeat:null,steps:null,mute:false,solo:false})
const old={tempo:137,bars:4,key:'Dm',style:'House',locked:true,keyMode:'auto',list:[sample(1)],faders:{}}
const pattern=[0,.65,0,0,.4,0,0,0,1,0,0,0,.4,0,0,0]
withStudio(async({page,reset,eq})=>{
 const ev=(fn,arg)=>page.evaluate(fn,arg)
 const start=async(project=old,mode='')=>{
  await reset(0)
  await ev(({project,mode})=>{
   leaveStudio();view='all';const original=rpc,copy=x=>JSON.parse(JSON.stringify(x))
   Object.assign(probe,{storage:project,closed:[],writes:[],rejects:0})
   if(mode==='hold')probe.gate('read')
   rpc=async(op,args={})=>{
    if(op==='file')return probe.sample(2)
    if(op==='stats')return stats
    if(op==='query')return {total:0,items:[]}
    if(op==='read'){
     if(args.k!=='mix')return null
     const old=copy(probe.storage)
     if(mode==='badRead')throw Error('read failed')
     if(probe.gates.read)await probe.gates.read.wait
     return old
    }
    if(op==='save'&&args.k==='mix'){
     const v=copy(args.v);probe.writes.push(v)
     const gate=probe.gates['save'+probe.writes.length]
     if(gate)await gate.wait
     if(probe.rejects>0){probe.rejects--;throw Error('disk full')}
     probe.storage=v;return true
    }
    if(op==='$window'&&args.action==='close'){probe.closed.push(copy(probe.storage));return true}
    return original(op,args)
   }
   probe.start('boot',boot())
  },{project,mode})
  if(mode==='hold')return
  await ev(async()=>{await probe.jobs.boot.wait;await tracksReady();if(!probe.jobs.boot.error)navigate('studio')})
 }
 const state=()=>ev(()=>[mix.tempo,mix.bars,mix.key,mix.list.map(t=>t.name),probe.storage.tempo,probe.storage.bars,probe.storage.key,probe.storage.list.map(t=>t.name)])
 const close=()=>page.locator('[data-a="win.close"]').first().click()
 const select=(id,value)=>page.locator('#'+id).selectOption(value)
 const track=()=>ev(()=>{const t=mix.list[0];return [t.offset,t.repeat,t.steps,t.pan,t.pitch,t.gain,t.mute,t.solo,t.fx?.delay]})
 await start(old,'hold')
 await ev(()=>{navigate('studio');probe.start('add',onEvent({event:'drop',paths:['X:/sample-2.wav'],group:'other'}));probe.start('edit',command('bars',{value:7}))})
 await ev(()=>new Promise(r=>setTimeout(r,25)))
 eq('no premature save of the initial blank rack',await ev(()=>probe.writes.length),0)
 await ev(async()=>{probe.gates.read.release();await Promise.all(Object.values(probe.jobs).map(j=>j.wait));await tracksReady()})
 eq('the first edit waits for the saved list and tempo',await state(),[137,7,'Dm',['test 1','test 2'],137,7,'Dm',['test 1','test 2']])
 eq('the first undo still knows the prior project',await ev(()=>[historyStack.length,historyStack[0]?.tempo,historyStack[0]?.list[0]?.name]),[2,137,'test 1'])
 await start(old,'badRead')
 await ev(async()=>{try{await command('bars',{value:9})}catch{};try{await addClips([probe.sample(10)])}catch{}})
 eq('a failed read cannot overwrite the stored project',await ev(()=>[probe.writes.length,probe.storage.tempo,probe.storage.list[0]?.name]),[0,137,'test 1'])
 await start()
 eq('opening a healthy project never writes it',await ev(()=>[probe.writes.length,$('#mixBpm').value,$('#refKey').value]),[0,'137','Dm'])
 await ev(()=>exportMix());await select('refKey','A');await ev(()=>exportMix())
 eq('export after key change uses the new WAV root',await ev(()=>probe.events.filter(x=>x.op==='export').map(x=>x.args.key)),['Dm','A'])
 await select('keyMode','match');await select('refGenre','')
 eq('three option edits are independently undoable',await ev(()=>[historyStack.length,probe.storage.key,probe.storage.keyMode,probe.storage.style,$('[data-a="m.undo"]').disabled]),[3,'A','match','',false])
 eq('option undo and redo update controls and the stored project',await ev(async()=>{
  const result=[];for(const op of ['undo','undo','undo','redo','redo','redo']){
   await command(op);result.push([$('#refGenre').value,$('#refKey').value,$('#keyMode').value,probe.storage.key])
  }return result
 }),[['House','A','match','A'],['House','A','auto','A'],['House','Dm','auto','Dm'],['House','A','auto','A'],['House','A','match','A'],['','A','match','A']])
 await ev(async()=>{await command('undo');await command('select',{k:'key',value:'A'})})
 eq('reselecting the current value preserves redo',await ev(()=>future.length),1)
 await select('refKey','F#m');await ev(()=>command('redo'))
 eq('a different key starts a branch and retires redo',await ev(()=>[mix.key,mix.style,probe.storage.key,future.length,$('[data-a="m.redo"]').disabled]),['F#m','House','F#m',0,true])
 await start()
 await ev(()=>{probe.gate('save1');probe.gate('save2');return command('bars',{value:2})})
 await close();await close()
 eq('a close request waits for a pending acknowledgement',await ev(()=>probe.closed.length),0)
 await ev(async()=>{await command('bars',{value:9});probe.gates.save1.release()})
 eq('a newer commit during close is also awaited',await ev(()=>[probe.closed.length,probe.writes.length]),[0,2])
 await ev(()=>probe.gates.save2.release());await ev(()=>new Promise(r=>setTimeout(r,15)))
 eq('multiple close clicks dispatch one close after the latest save',await ev(()=>probe.closed.map(v=>v.bars)),[9])
 await start();await ev(()=>{probe.rejects=1;return command('bars',{value:6})});await close()
 eq('close retries a transient write error without losing the final edit',await ev(()=>[probe.writes.length,probe.closed.map(v=>v.bars)]),[2,[6]])
 await start();await ev(()=>{probe.rejects=2;return command('bars',{value:10})});await close()
 eq('a persistent failure keeps the project open and warns before discard',await ev(()=>[probe.closed.length,probe.storage.bars,mix.bars,!$('#shade').hidden,!!$('#modal [data-a=confirm]')]),[0,4,10,true,true])
 await ev(()=>{dismiss();probe.rejects=0});await close()
 eq('cancelling a failed close allows a later retry',await ev(()=>[probe.storage.bars,probe.closed.map(v=>v.bars)]),[10,[10]])
 await start();await ev(()=>{probe.rejects=2;return command('bars',{value:11})});await close()
 await ev(()=>$('#modal [data-a="win.close"]')?.click())
 eq('the explicit retry button closes with the recovered snapshot',await ev(()=>[probe.writes.length,probe.closed.map(v=>v.bars)]),[3,[11]])
 await start();await ev(()=>{probe.rejects=2;return command('bars',{value:10})});await close()
 await ev(()=>$('#modal [data-a=confirm]')?.click())
 eq('only explicit discard exits while the snapshot is unsaved',await ev(()=>[probe.writes.length,probe.closed.map(v=>v.bars)]),[2,[4]])
 await start();await ev(()=>{probe.rejects=2;return command('bars',{value:10})});await close()
 await ev(async()=>{probe.gate('save3');await command('bars',{value:6});$('#modal [data-a=confirm]')?.click()})
 eq('discard never covers a different pending edit',await ev(()=>probe.closed.length),0)
 await ev(()=>probe.gates.save3.release())
 eq('a newer pending edit must reach the disk before exit',await ev(()=>probe.closed.map(v=>v.bars)),[6])
 await start();await ev(()=>{
  const later=window.setTimeout;window.setTimeout=(fn,ms,...args)=>later(fn,ms===10000?5:ms,...args)
  probe.gate('save1');return command('bars',{value:12})
 });await close();await ev(()=>new Promise(r=>setTimeout(r,30)))
 eq('a stalled writer leaves the close decision to the user',await ev(()=>[probe.closed.length,probe.writes.length,!$('#shade').hidden,!!$('#modal [data-a=confirm]')]),[0,1,true,true])
 await ev(()=>{dismiss();probe.gates.save1.release()});await close()
 eq('a delayed successful commit is not sent again',await ev(()=>[probe.writes.length,probe.closed.map(v=>v.bars)]),[1,[12]])
 await start();await ev(async()=>{probe.rejects=1;await command('bars',{value:2});await command('bars',{value:7})});await close()
 eq('an older failed write is never replayed over a newer save',await ev(()=>[probe.writes.map(v=>v.bars),probe.closed.map(v=>v.bars)]),[[2,7],[7]])
 await start();await ev(async pat=>{
  const uid=mix.list[0].uid;await command('params',{uid,params:{steps:pat,offset:.5,pan:-.15}})
  await command('params',{uid,params:{pitch:3}});await command('fx',{uid,fx:{delay:.3}});await command('adjust',{uid,k:'gain',value:.55})
  await command('bars',{value:3});await command('mute',{uid});await command('solo',{uid})
 },pattern)
 const ready=[.5,null,pattern,-.15,3,.55,true,true,.3]
 eq('steps, gain, mute, solo, pan, pitch and delay are committed',await track(),ready)
 eq('row snapshots exclude render, cache and failure state',await ev(()=>Object.keys(probe.storage.list[0]).filter(k=>['render','token','pending','error'].includes(k))),[])
 const stored=await ev(()=>probe.storage)
 await ev(async()=>{for(let i=0;i<7;i++)await command('undo')});eq('seven undos restore the original',await track(),[0,null,null,0,0,.75,false,false,undefined])
 await ev(async()=>{for(let i=0;i<7;i++)await command('redo')});eq('seven redos recover the entire pattern',await track(),ready)
 await start(stored);eq('a fresh document recreates every step and track setting',await track(),ready)
 eq('the reopened editor and rack agree on velocities and bars',await ev(()=>{configureTrack(mix.list[0]);const x=[$('.seq-editor').getSteps(),$$('.seq-hit').length,$('#bars').value];dismiss();return x}),[pattern,12,'3'])
 await ev(async()=>{for(let i=0;i<47;i++)await command('mute',{uid:'uid-1'})})
 eq('history stays bounded after an edit burst',await ev(()=>historyStack.length),40)
 await ev(async()=>{for(let i=0;i<42;i++)await command('undo')});eq('only the latest 40 edits can be undone',await ev(()=>[historyStack.length,future.length,mix.list[0].mute]),[0,40,false])
 await ev(async()=>{for(let i=0;i<42;i++)await command('redo')});eq('40 redos end at the last saved state',await ev(()=>[historyStack.length,future.length,mix.list[0].mute,probe.storage.list[0].mute]),[40,0,false,false])
 await start()
 await ev(async()=>{
  probe.gate(1);probe.start('tempo',command('tempo',{value:148}));probe.start('bars',command('bars',{value:6}))
  probe.start('undo1',command('undo'));probe.start('undo2',command('undo'));probe.start('redo1',command('redo'));probe.start('redo2',command('redo'))
  probe.gates[1].release();await Promise.all(Object.values(probe.jobs).map(j=>j.wait));await tracksReady()
 })
 eq('queued tempo changes and history resolve to the latest settings',await ev(()=>[mix.tempo,mix.bars,JSON.parse(mix.list[0].render.path).bpm,probe.storage.tempo,probe.storage.bars]),[148,6,148,148,6])
 const holdShot=async()=>{
 await reset(0)
 await ev(()=>{
  const clip=probe.sample(8,{match:'exact',category:'hat',kind:'shot'}),orig=rpc;probe.gate(8)
  rpc=async(op,args)=>{const v=await orig(op,args);if(op==='audio')buffers.set(v.path,music().createBuffer(2,3528,44100));return v}
  probe.start('listen',auditionClip(clip));probe.start('track',addClips([clip]))
 })
 await page.waitForFunction(()=>mix.list[0]?.pending)
 }
 await holdShot()
 await ev(async()=>{await command('mute',{uid:mix.list[0].uid});probe.gates[8].release();await probe.jobs.track.wait;await probe.jobs.listen.wait})
 const beat=()=>ev(()=>{const t=mix.list[0];return [t.offset,t.repeat,!!t.followShot,t.mute,probe.saves.at(-1).list[0].repeat]})
 eq('the pending hi-hat receives the decoded pattern',await beat(),[.5,1,false,true,1])
 await ev(()=>command('undo'));eq('undoing mute retains the resolved hi-hat rhythm',await beat(),[.5,1,false,false,1])
 await ev(()=>command('redo'));eq('redo matches the saved hi-hat rhythm',await beat(),[.5,1,false,true,1])
 await holdShot()
 await ev(async steps=>{await command('params',{uid:mix.list[0].uid,params:{steps}});probe.gates[8].release();await probe.jobs.track.wait;await probe.jobs.listen.wait},pattern)
 eq('decoded timing never overrides a manual step grid',await ev(()=>[mix.list[0].steps,!!mix.list[0].followShot]),[pattern,false])
 await ev(()=>command('undo'));eq('undoing a manual step grid resolves the original waiting pattern',await beat(),[.5,1,false,false,1])
 await ev(()=>command('redo'));eq('redo restores the manual grid intact',await ev(()=>[mix.list[0].steps,!!mix.list[0].followShot]),[pattern,false])
}).catch(e=>{console.error(e);process.exitCode=1})
