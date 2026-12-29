'use strict'
// Real offline Web Audio. Each input is a different constant, not a sound file.
const {withStudio}=require('./studio_harness.cjs')
withStudio(async({page,reset,eq})=>{
 for(const mode of ['single','late','replace','cancel','pending-mode','ready-mode','stop']){
  await reset(0)
  const r=await page.evaluate(async mode=>{
   const hz=44100,ctx=context=new OfflineAudioContext(1,Math.round(1.28*hz),hz)
   output=ctx.createGain();master=ctx.createGain();output.connect(master).connect(ctx.destination)
   playing=true;beginTime=.06;plannedTo=0
   const clips=ghosts=[1,2,3].map(id=>probe.sample(id,{match:'exact',beats:4}))
   $('#suggestions').innerHTML=clips.map(recCard).join('')
   const labels=()=>Array.from($$('.previewBeat'),b=>b.textContent.trim())
   const base=rpc
   rpc=async(op,args)=>{
    const r=await base(op,args)
    if(op==='audio'){
     const b=buffers.get(r.path),id=clips.find(c=>c.path===args.path).id
     for(let i=0;i<b.numberOfChannels;i++)b.getChannelData(i).fill(id/8)
     r.peak=id/8
    }
    return r
   }
   const first=ctx.suspend(.155),later=ctx.suspend(.72)
   await auditionClip(clips[0]);const rendering=ctx.startRendering();await first
   const gated=mode==='late'||mode==='pending-mode',replace=mode==='replace'
   if(gated)probe.gate(2)
   const job=auditionClip(clips[1]);if(!gated)await job
   const ui=labels(),cut=Math.round(ctx.currentTime*hz)
   if(mode==='cancel')await auditionClip(clips[1])
   if(mode.endsWith('mode'))resetSuggestions()
   if(mode==='stop')await command('stop')
   let job3
   if(replace){probe.gate(3);job3=auditionClip(clips[2])}
   await ctx.resume();await later
   if(gated){probe.gates[2].release();await job}
   if(replace){probe.gates[3].release();await job3}
   applyMonitorLevel();await ctx.resume()
   const data=(await rendering).getChannelData(0),start=Math.round(beginTime*hz)
   const target=mode==='single'||mode==='late'?2:replace?3:0
   const cue=target?start+Math.round((mode==='single'?.5:1)*hz):cut
   let gaps=0,wrong=0,leaks=0
   for(let f=0;f<data.length;f++){
    const want=f<start?0:f<cue?1:target,got=data[f]*8/.75
    if(want&&!got)gaps++
    else if(!want&&got)leaks++
    else if(Math.abs(want-got)>1e-5)wrong++
   }
   return {ui,counts:[gaps,wrong,leaks],target:auditionId()}
  },mode)
  const pending=mode==='late'||mode==='pending-mode'
  eq(mode+' selected card reports current request',r.ui,['跟拍',pending?'载入中':'等拍中','跟拍'])
  eq(mode+' offline frames with gaps, wrong amplitude, or leaks',r.counts,[0,0,0])
  eq(mode+' final selection',r.target,mode==='replace'?3:['single','late'].includes(mode)?2:null)
 }
}).catch(e=>{console.error(e);process.exitCode=1})