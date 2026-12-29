'use strict'
// Headless integration harness. No external network or project files. Use the
// actual UI and Web Audio clock, with silent buffers and controllable replies.
const {chromium}=require(process.env.PLAYWRIGHT_CORE||'playwright-core')
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict')
const origin='https://unit.invalid/',web=path.resolve(process.argv[2]||'web')
async function mount(n){
  window.probe={events:[],saves:[],gates:{},jobs:{},failures:{},requests:[],notices:[],
    sample:(id,ext)=>({name:'test '+id,path:'X:/sample-'+id+'.wav',category:'other',id,wave:[1,80,12,127,66],state:1,kind:'loop',bpm:120,duration:2,...ext}),
    gate(id){const g=this.gates[id]={started:0};g.wait=new Promise(r=>g.release=r)},
    start(key,job){const j=this.jobs[key]={};j.wait=job.then(value=>j.value=value,e=>j.error=e?.message||String(e)).finally(()=>j.done=true)},
    hold(id){this.gate(id);this.start(id,addClips([this.sample(id)]))},
    packet(){return structuredClone({op:'mix',mix,playing,previewUid,at:playhead(),rendered,lastLabel,busyExport,canBack:!!historyStack.length,canRedo:!!future.length})}
  }
  rpc=async(op,args={})=>{
    if(op==='audio'){
      const id=Number(args.path.match(/\d+/)[0]),gate=probe.gates[id]
      probe.requests.push({...args,id})
      if(gate){gate.started++;await gate.wait}
      if(probe.failures[id])throw Error('render error '+id)
      const key=JSON.stringify(args),b=music().createBuffer(2,args.stretchBeats?Math.round(44100*60*args.stretchBeats/args.bpm):88200,44100)
      b.getChannelData(0).fill(.01);b.getChannelData(1).fill(.01);buffers.set(key,b)
      return {path:key,peak:.01,duration:b.duration,frames:b.length,beats:args.stretchBeats||4}
    }
    if(op==='headroom')return {output_gain:1,peak:.32}
    if(op==='save'&&args.k==='mix')probe.saves.push(structuredClone(args.v))
    if(op==='$broadcast')probe.events.push(structuredClone(args.data))
    if(op==='export'||op==='clips'){probe.events.push({op,args});return {paths:['test-1.wav']}}
    return true
  }
  recommendations=refreshSuggestions=()=>{}
  const toastOrig=toast;toast=(s,...rest)=>{probe.notices.push(s);toastOrig(s,...rest)}
  navigate('studio');if(n)await addClips(Array.from({length:n},(_,i)=>probe.sample(i+1)))
}
async function withStudio(suite){
 const browser=await chromium.launch({channel:'msedge',headless:true,args:['--mute-audio','--autoplay-policy=no-user-gesture-required','--disable-background-networking']})
 const checks=[],errors=[]
 try{
  const c=await browser.newContext({viewport:{width:1414,height:882},serviceWorkers:'block'});c.setDefaultTimeout(4200)
  await c.route('**/*',route=>{
   const url=new URL(route.request().url()),file=url.pathname.slice(1)||'index.html'
   if(url.origin+'/'!==origin||!fs.existsSync(path.join(web,file)))return route.abort()
   if(file==='main.js')return route.fulfill({contentType:'text/javascript',body:fs.readFileSync(path.join(web,file),'utf8').replace('boot().catch(fail)',()=> 'if(!mini)mountLibrary()')})
   return route.fulfill({path:path.join(web,file)})
  })
  c.on('page',p=>p.on('pageerror',e=>errors.push(e.message)))
  const page=await c.newPage(),reset=async(n=2)=>{await page.goto(origin+'?suite='+checks.length);await page.evaluate(mount,n)}
  async function miniPage(){
   const w=await c.newPage();await w.setViewportSize({width:605,height:700});await w.goto(origin+'?mini=1')
   await w.exposeFunction('postPeer',data=>page.evaluate(data=>onEvent({event:'peer',data}),data))
   await w.evaluate(async data=>{
    window.sent=[];rpc=(op,args)=>{
     if(op!=='$broadcast')return Promise.resolve(true)
     const job=postPeer(args.data);sent.push(job);return job
    }
    await boot();acceptMix(data)
   },await page.evaluate(()=>probe.packet()))
   return w
  }
  function eq(name,actual,expected){
   let ok=true;try{assert.deepEqual(actual,expected)}catch{ok=false}
   checks.push({name,ok});if(ok)console.log('PASS',name);else console.error('FAIL',name,JSON.stringify({actual,expected}))
  }
  await suite({page,reset,eq,miniPage})
  await c.close();assert.deepEqual(errors,[])
  console.log('RESULT',checks.filter(t=>t.ok).length,'passed',checks.filter(t=>!t.ok).length,'failed')
  assert.deepEqual(checks.filter(t=>!t.ok),[])
 }finally{await browser.close()}
}
module.exports={withStudio}
