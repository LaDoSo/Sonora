// Run against web in either the repository or a fresh portable build.
'use strict'
const assert=require('node:assert/strict')
const fs=require('node:fs')
const path=require('node:path')
const web=path.resolve(process.argv[2]||path.join(__dirname,'../web'))
const files=fs.readdirSync(web,{recursive:true,withFileTypes:true})
for(const entry of files){
  assert.ok(entry.isFile()&&/^[\w.-]+\.(js|css|html)$/.test(entry.name),'Unexpected bundled asset: '+entry.name)
  const source=fs.readFileSync(path.join(web,entry.name),'utf8')
  assert.doesNotMatch(source,/data:image\/[\w.+-]+;base64,[a-zA-Z0-9+/]{128,}/i,entry.name)
  // The select chevron and wave theme are inline CSS paths, never gallery items.
  if(!entry.name.endsWith('.css'))assert.doesNotMatch(source,/data:image\/svg\+xml,/i,entry.name)
  assert.doesNotMatch(source,/(?:avatars|pack-mascots)\.js|(?:^|["'(])(?:mascots|art)\//m,entry.name)
}
const html=fs.readFileSync(path.join(web,'index.html'),'utf8')
for(const [,src] of html.matchAll(/(?:src|href)="([^"]+)"/g)){
  if(src==='data:,')continue
  assert.match(src,/^[\w.-]+\.(css|js)$/)
  assert.ok(fs.existsSync(path.join(web,src)),src)
}
for(const name of ['LICENSE','Notices/Icons/Lucide-Feather.txt']){
  assert.ok(fs.statSync(path.join(web,'..',name)).size>0,name)
}
console.log('Verified local web resources, no bundled artwork and both license notices.')
