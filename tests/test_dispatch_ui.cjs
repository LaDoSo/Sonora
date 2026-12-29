'use strict'
const {withStudio}=require('./studio_harness.cjs')
withStudio(async({page:p,reset,eq})=>{
 const ev=(f,x)=>p.evaluate(f,x)
 await reset(0)
 await ev(async()=>{
  await addClips([probe.sample(7)])
  await addClips([probe.sample(8),probe.sample(9)])
  await prepare([mix.list[1]])
  await prepare(mix.list)
 })
 eq('one click bypasses a batch without elevating the entire mix',await ev(()=>probe.requests.map(q=>[q.id,q.interactive])),
   [[7,true],[8,undefined],[9,undefined],[8,true],[7,undefined],[8,undefined],[9,undefined]])
 await reset(0)
 await ev(async()=>{
  loadList=async()=>{}
  probe.panels=[]
  recommendations=async()=>{probe.panels.push(['recommend',focusedGroup])}
  browseResults=async()=>{probe.panels.push(['browse',browserState.group])}
  await navigate('all')
 })
 const open=async opts=>ev(async opts=>{
  probe.panels.length=0
  await onEvent({event:'peer',data:{op:'full',...opts}})
  return [view,!!$('#rack'),probe.panels]
 },opts)
 eq('expanding mini directly to the library loads only that group',await open({browse:true,group:'bass'}),['studio',true,[['browse','bass']]])
 eq('already open can move from browse to recommendations',await open({group:'drums'}),['studio',true,[['recommend','drums']]])
 eq('already focused group is preserved',await open({group:'drums'}),['studio',true,[]])
 await ev(()=>navigate('all'))
 eq('reopening remembered recommendations still loads once',await open({group:'drums'}),['studio',true,[['recommend','drums']]])
 await ev(()=>navigate('all'))
 eq('new group loads once on entry',await open({group:'fx'}),['studio',true,[['recommend','fx']]])
 await ev(()=>navigate('all'))
 eq('ordinary full entry still loads the default panel',await open({}),['studio',true,[['recommend','fx']]])
}).catch(e=>{console.error(e);process.exitCode=1})
