'use strict'
// Run with node tests/test_query_cancel.cjs [web-folder]. No WebView or media needed.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm')
const src=fs.readFileSync(path.resolve(process.argv[2]||path.join(__dirname,'../web'),'library.js'),'utf8')
function makeWindow(){
 const requests=[],els={},timers=new Map()
 let n=0
 const context=vm.createContext({
  document:{addEventListener(){}},window:{addEventListener(){}},mini:false,crypto:require('node:crypto').webcrypto,
  $:key=>els[key]??={style:{},classList:{toggle(){}},value:''},num:String,
  sameIndexedClip:(a,b)=>a?.id===b.id,
  setTimeout:fn=>{timers.set(++n,fn);return n},clearTimeout:key=>timers.delete(key),
  rpc:(op,args)=>new Promise((resolve,reject)=>requests.push({op,args,resolve,reject}))
 })
 const run=code=>vm.runInContext(code,context)
 run(src)
 run('head=nav=renderRows=()=>{};height=()=>67;selectClip=(c,i)=>{current=c;focusIndex=i}')
 return {run,requests,els,fire:()=>{assert.equal(timers.size,1);const [fn]=timers.values();timers.clear();fn()}}
}
const page=(id,total=501)=>({total,items:[{id}]})
async function test(){
 const one=makeWindow(),two=makeWindow(),{run,requests:r}=one
 const old=run('loadList()'),other=two.run('loadList()')
 assert.equal(r[0].op,'query')
 assert.ok(r[0].args.querySession&&r[0].args.queryGen>0)
 assert.notEqual(r[0].args.querySession,two.requests[0].args.querySession)
 assert.equal(r[0].args.queryGen,two.requests[0].args.queryGen)
 two.requests[0].resolve(page(43));await other
 const fresh=run('filter("category","kick")')
 assert.equal(r[0].args.querySession,r[1].args.querySession)
 assert.ok(r[0].args.queryGen<r[1].args.queryGen)
 r[1].resolve(page(42));await fresh
 r[0].resolve(page(1,1));await old
 assert.equal(run('rows.get(0).id===42&&total===501&&!listPending'),true)
 assert.equal(two.run('rows.get(0).id'),43)
 const p1=run('fetchPage(1)'),p2=run('fetchPage(2)'),p1dup=run('fetchPage(1)')
 assert.equal(r.length,4)
 for(const {args} of r.slice(2)){
  assert.equal(args.querySession,r[1].args.querySession)
  assert.equal(args.queryGen,r[1].args.queryGen)
 }
 r[3].resolve(page(242));r[2].resolve(page(142));await Promise.all([p1,p2,p1dup])
 assert.equal(run('rows.get(100).id===142&&rows.get(200).id===242&&!fetching.size'),true)
 const late=run('fetchPage(3)'),failed=run('fetchPage(4)'),dupe=run('fetchPage(4)')
 const sorted=run('chooseSort("name")');r[6].resolve(page(52));await sorted
 const current=run('fetchPage(3)')
 r[4].resolve(page(342));r[5].reject(Error('old page failed'));await Promise.all([late,failed,dupe])
 assert.equal(run('fetching.has(3)&&!rows.has(300)&&rows.get(0).id===52'),true)
 r[7].resolve(page(352));await current
 assert.equal(run('rows.get(300).id===352&&!fetching.size'),true)
 const stale=run('loadList()')
 run('$("#search").value="rain";searchNow();$("#search").value="water";searchNow()')
 r[8].resolve({cancelled:true});await stale
 assert.equal(run('listPending&&$("#list").inert&&rows.get(0).id===52'),true)
 one.fire()
 assert.equal(r.length,10)
 assert.ok(r[9].args.queryGen>r[8].args.queryGen)
 assert.equal(r[9].args.text,'water')
 r[9].resolve(page(62));await new Promise(resolve=>setImmediate(resolve))
 assert.equal(run('rows.get(0).id===62&&!listPending&&!$("#list").inert'),true)
 const broken=run('fetchPage(1)');r[10].reject(Error('current page failed'))
 await assert.rejects(broken,/current page failed/)
 assert.equal(run('fetching.size'),0)
 console.log('PASS distinct documents, generation changes, concurrent pages, stale responses, debounce and current errors')
}
test().catch(err=>{console.error(err);process.exitCode=1})
