'use strict'
// Real OfflineAudioContext plus card buttons, keydown, drag/drop and a fake host.
const {withStudio}=require('./studio_harness.cjs')
withStudio(async({page,reset,eq})=>{
 await page.addInitScript(()=>document.addEventListener('DOMContentLoaded',()=>{window.actualRecommendations=recommendations}))
 for(const mode of ['auto','key-change','button','key','queue','late','rack','rack-late','stop','mode','drag','group-drag','hot','hot-queue']){
  await reset(0)
  const r=await page.evaluate(async mode=>{
   const hz=44100,ctx=context=new OfflineAudioContext(2,Math.round(1.33*hz),hz)
   output=ctx.createGain();master=ctx.createGain();output.connect(master).connect(ctx.destination)
   playing=true;beginTime=.06;plannedTo=0
   const rack=mode.startsWith('rack'),late=mode.endsWith('late'),queue=mode.endsWith('queue'),drag=mode.endsWith('drag'),hot=mode.startsWith('hot')
   const clips=ghosts=[1,2].map(id=>probe.sample(id,{match:'exact',styles:[],tags:[],beats:4}))
   $('#suggestions').innerHTML=clips.map(recCard).join('');drawAudition()
   const value=id=>id===9?.125:hot?.99:id/8,base=rpc,listen=auditionClip
   let audition,released
   auditionClip=c=>audition=listen(c)
   rpc=async(op,args)=>{
    const r=await base(op,args)
    if(op==='audio'){
     const b=buffers.get(r.path),id=Number(args.path.match(/\d+/)[0])
     b.getChannelData(id===9?1:0).fill(value(id));b.getChannelData(id===9?0:1).fill(0)
     r.peak=value(id)
    }
    return r
   }
   if(rack){
    const t=newTrack(probe.sample(9),'other');t.render=await rpc('audio',{path:t.path});mix.list=[t]
    refreshLevel();connectTrack(t);syncMix()
   }
   const enter=()=>document.body.dispatchEvent(new KeyboardEvent('keydown',{key:'a',bubbles:true,cancelable:true}))
   const row=id=>$('.rec[data-id="'+id+'"]')
   const follow=id=>{row(id).querySelector('[data-a=recAudition]').click();return audition}
   const first=ctx.suspend(.155),later=ctx.suspend(.72)
   await follow(1);const rendering=ctx.startRendering();await first
   const clip=queue?1:2,cut=Math.round(ctx.currentTime*hz)
   if(late)probe.gate(2)
   if(!queue){const job=follow(2);if(!late)await job}
   if(queue)insertionTail=new Promise(r=>released=r)
   if(drag){
    const dataTransfer=new DataTransfer(),target=mode==='group-drag'?$('.group[data-g=bass]'):$('#rackBar')
    const fire=(el,type)=>el.dispatchEvent(new DragEvent(type,{bubbles:true,cancelable:true,dataTransfer}))
    fire(row(2),'dragstart');fire(target,'dragover');fire(target,'drop');fire(row(2),'dragend')
   }else if(mode==='key'||mode==='rack-late'||mode==='hot-queue')enter()
   else row(clip).querySelector('[data-a=recAdd]').click()
   const added=enqueue
   if(!late&&!queue)await added
   if(mode==='stop')await command('stop')
   if(mode==='mode')resetSuggestions()
   let queryCount=0
   if(mode==='auto'||mode==='key-change'){
    recommendations=actualRecommendations
    const fake=rpc
    rpc=async(op,args)=>{if(op==='recommend'){queryCount++;return {items:[],hasMore:false}}return fake(op,args)}
    if(mode==='auto')refreshCards()
    else await command('select',{k:'key',value:'Dm'})
   }
   const refresh=[queryCount,recDeferred,mix.key]
   const state=auditionState(),prev=$$('.rec.following').length,origin=beginTime
   await ctx.resume();await later
   if(late){probe.gates[2].release();await audition;await added}
   if(queue){released();await added}
   applyMonitorLevel();await ctx.resume()
   const rendered=await rendering,data=rendered.getChannelData(0),bed=rendered.getChannelData(1),start=Math.round(origin*hz)
   const cue=start+Math.round((late?1:.5)*hz),end=drag||mode==='key-change'||mode==='mode'||mode==='stop'?cut:cue
   let gaps=0,wrong=0,leaks=0,back=0
   for(let f=0;f<data.length;f++){
    const want=f<start?0:f<end?1:mode==='stop'||f<cue?0:clip
    const desired=want?value(want)*.75:0,got=data[f]
    if(desired&&!got)gaps++
    else if(!desired&&got)leaks++
    else if(Math.abs(desired-got)>1e-5)wrong++
    if(Math.abs(bed[f]-(rack&&f>=start?value(9)*.75:0))>1e-5)back++
   }
   return {refresh,counts:[gaps,wrong,leaks,back],target:[state,prev,auditionId()],placement:[mix.list.map(t=>t.id),mix.list.at(-1)?.group,probe.requests.length,playing,beginTime===origin]}
  },mode)
  const queue=mode.endsWith('queue'),rack=mode.startsWith('rack'),id=queue?1:2
  if(mode==='auto')eq('automatic card refresh waits for the audio switch',r.refresh,[0,true,''])
  if(mode==='key-change')eq('intentional re-query keeps the new key and cancels the old monitor',r.refresh,[1,false,'Dm'])
  eq(mode+' exact old and permanent PCM, no gaps, wrong gain, leaks or backing changes',r.counts,[0,0,0,0])
  eq(mode+' no stale selection',r.target,[null,0,null])
  eq(mode+' correct rows, group, render count and clock',r.placement,[rack?[9,id]:[id],mode==='group-drag'?'bass':'drums',id+Number(rack),mode!=='stop',true])
 }
}).catch(e=>{console.error(e);process.exitCode=1})
