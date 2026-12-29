'use strict'
const {withStudio}=require('./studio_harness.cjs')
const row=(id,extra={})=>({uid:'id-'+id,name:'test '+id,path:'X:/sample-'+id+'.wav',kind:'loop',group:'other',category:'other',
 duration:2,source:120,pitch:0,offset:0,repeat:null,steps:null,gain:.75,pan:0,mute:false,solo:false,...extra})
const project=(list=[row(1)],fields={})=>({tempo:137,bars:4,key:'Dm',style:'House',locked:true,keyMode:'auto',list,faders:{},...fields})
withStudio(async({page,reset,eq})=>{
 const ev=(fn,arg)=>page.evaluate(fn,arg)
 async function start(data,fail=false){
  await reset(0)
  await ev(async({data,fail})=>{
   leaveStudio();view='all';const original=rpc
   probe.saved=data;probe.fail=fail
   rpc=async(op,args={})=>{
    if(op==='read'){
     if(args.k!=='mix')return null
     if(probe.fail)throw Error('disk temporarily unavailable')
     return structuredClone(probe.saved)
    }
    if(op==='save'&&args.k==='mix')probe.saved=JSON.parse(JSON.stringify(args.v))
    if(op==='stats')return stats
    if(op==='query')return {total:0,items:[]}
    if(op==='$window')probe.closed=args.action
    return original(op,args)
   }
   try{await boot();await tracksReady()}catch(e){probe.error=e.message}
  },{data,fail})
 }
 const edit=()=>ev(async()=>{try{await command('bars',{value:8})}catch{}})
 const failure=()=>ev(()=>[!$('#shade').hidden,!!$('#modal [data-a=confirm]'),!!$('#modal [data-a="win.close"]'),probe.saves.length])
 await start(project(),true)
 eq('read failure offers retry and a way to exit',await failure(),[true,true,true,0])
 await ev(()=>dismiss());await edit()
 eq('retry stays accessible after dismissing the read error',await failure(),[true,true,true,0])
 await ev(async()=>{probe.fail=false;$('#modal [data-a=confirm]')?.click();await new Promise(r=>setTimeout(r,30));await tracksReady()})
 await edit();eq('retry restores instead of replacing the old list',await ev(()=>[mix.tempo,mix.bars,probe.saved.list[0]?.name,historyStack[0]?.bars,$('#shade').hidden]),[137,8,'test 1',4,true])
 await start(project(),true);await ev(()=>$('#modal [data-a="win.close"]')?.click())
 eq('exit on read failure leaves the stored data untouched',await ev(()=>[probe.closed,probe.saved.list[0]?.name,probe.saves.length]),['close','test 1',0])
 await start({list:[{path:'X:/sample-1.wav',category:'hat',bpm:'120',kind:'loop',extra:'kept'}],marker:'keep'})
 eq('legacy projects get safe defaults before decoding',await ev(()=>[mix.tempo,mix.bars,mix.key,mix.style,mix.locked,mix.keyMode,mix.list[0]?.group,probe.requests[0]?.bpm,probe.requests[0]?.source,probe.saves.length]),[120,4,'','',false,'auto','drums',120,120,0])
 eq('a legacy row can play at beat zero',await ev(()=>{const t=mix.list[0];return [!!t.uid,t.name,t.gain,t.pan,t.offset,t.repeat,t.steps,t.pitch,audible(t)]}),[true,'sample-1.wav',.75,0,0,null,null,0,true])
 await edit();eq('the next user edit preserves old track and project metadata',await ev(()=>[probe.saved.marker,probe.saved.list[0]?.extra,probe.saved.bars]),['keep','kept',8])
 await start(project([row(1,{source:null,bpm:104,steps:['.8',-1,'2',null,.25],offset:'0.5',repeat:'0',gain:'1.42',pan:'-.3',pitch:'2',mute:'false'}),row(2,{uid:'id-1',group:'missing',category:'bass',solo:'0'}),row(3,{uid:null})],{tempo:'108.5',bars:'4',locked:'0',faders:{other:{gain:'.7',solo:'false'},missing:{gain:1,solo:true},vocal:{solo:true}}}))
 eq('numeric strings use arithmetic and distinct row ids',await ev(()=>[mix.tempo,mix.bars,mix.locked,mix.list.map(t=>t.group),mix.list.every(t=>!!t.uid),new Set(mix.list.map(t=>t.uid)).size]),[108.5,4,false,['other','bass','other'],true,3])
 eq('an explicit unsynced source stays unsynced',await ev(()=>{const t=mix.list[0];return [t.source,t.offset,t.repeat,t.gain,t.pan,t.pitch,t.mute]}),[null,.5,0,1.42,-.3,2,false])
 eq('legacy velocities form one bounded 16-step grid',await ev(()=>mix.list[0].steps),[.8,0,1,0,.25,...Array(11).fill(0)])
 eq('a stale solo cannot silence all restored tracks',await ev(()=>[Object.keys(mix.faders),mix.faders.other.gain,mix.list.map(active)]),[['other'],.7,[true,true,true]])
 eq('numeric offsets produce the intended attacks',await ev(()=>Array.from(trackEvents(mix.list[0])).slice(0,4)),[[.5,.8],[1,1],[1.5,.25],[4.5,.8]])
 // Inspect damaged settings without drawing or playing them on the old build.
 await start(project([row(4,{offset:-9,repeat:.02,source:801,pitch:45,gain:42,pan:-17,group:'bad',category:'fx',fx:{delay:15}})],{tempo:820,bars:19,key:'bad',style:9,keyMode:'bad',faders:{fx:{gain:-8}}}))
 eq('limits are applied before scheduling or calling the audio worker',await ev(()=>[mix.tempo,mix.bars,probe.requests[0]?.bpm,probe.requests[0]?.source,probe.requests[0]?.pitch,mix.key,mix.style,mix.keyMode]),[400,16,400,null,12,'','','auto'])
 eq('invalid timing and mix levels recover safely',await ev(()=>{const t=mix.list[0];return [t.repeat,t.offset,t.gain,t.pan,t.group,mix.faders.fx?.gain,t.fx.delay,probe.saves.length]}),[.25,0,1.5,-1,'fx',0,1,0])
 const late=project([row(5,{offset:47.375,repeat:0,steps:[0,1,...Array(14).fill(0)]}),row(6,{gain:0,steps:Array(16).fill(0),pan:1,pitch:-12})],{bars:1,tempo:20})
 await start(late)
 eq('a shorter loop may temporarily hide a later step without erasing it',await ev(()=>[mix.list[0].offset,mix.list[0].repeat,mix.list[1].steps,mix.list[1].gain,hasEvents(mix.list[0])]),[47.375,0,Array(16).fill(0),0,false])
 await ev(()=>command('bars',{value:16}));eq('expanding the loop restores the exact delayed hit',await ev(()=>Array.from(trackEvents(mix.list[0]))),[[47.625,1],[51.625,1],[55.625,1],[59.625,1],[63.625,1]])
 for(const [name,data] of [['capacity exceeded',project(Array.from({length:33},(_,i)=>row(i+1)))],['missing track path',project([row(1),{name:'missing'}])],['malformed track list',{marker:'not a project',tempo:110}],['oversized sequencer',project([row(1,{steps:Array(17).fill(1)})])]]){
  await start(data);await edit()
  eq(name+' cannot be silently truncated or overwritten',await failure(),[true,true,true,0])
  eq(name+' retains the original data',await ev(()=>probe.saved),data)
 }
 await start(project(Array.from({length:32},(_,i)=>row(i+1))))
 eq('all 32 supported tracks can still load',await ev(()=>[mix.list.length,mix.list.filter(playable).length,probe.requests.length,probe.saves.length]),[32,32,32,0])
}).catch(e=>{console.error(e);process.exitCode=1})