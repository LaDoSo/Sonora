'use strict'
const themes={sakura:['樱花粉','#fffbfd','#ffe4ef','#ca2e70'],wave:['海浪蓝','#f4fbff','#d9f2ff','#007eae'],rose:['莓果夜','#161018','#352132','#ee76a6'],carbon:['纯黑','#060606','#242424','#f5f5f5'],iris:['鸢尾紫','#101016','#2b263d','#ab8bff'],tide:['深海蓝','#0d1624','#213453','#60bfff']}
const validSkin=k=>Object.hasOwn(themes,k)?k:'sakura'
const activeTheme=()=>validSkin(document.documentElement.dataset.theme)
function initialTheme(){try{return validSkin(localStorage.getItem('sonora.skin'))}catch{return 'sakura'}}
document.documentElement.dataset.theme=initialTheme()
function applyTheme(k){
 k=validSkin(k);document.documentElement.dataset.theme=k;prefs.theme=k
 try{localStorage.setItem('sonora.skin',k)}catch{}
 if(typeof rpc==='function'&&typeof host!=='undefined'&&host)rpc('$window',{action:'bg',color:themes[k][1]}).catch(()=>{})
 for(const picker of $$('.themepicker'))picker.innerHTML=themeTiles()
 paintBatch($$('.wave').map(el=>[el,waves.get(el)]))
}
async function chooseTheme(k){
 applyTheme(k)
 if(!mini){if(miniOpen)sendPeer({op:'theme',theme:k});await save('prefs',prefs)}
}
function themeTiles(){return Object.entries(themes).map(([key,[label,bg,side,mark]])=>{
 const chosen=key===activeTheme()
 return `<button class="theme-choice" data-a="theme" data-v="${key}" aria-pressed="${chosen}" style="--b:${bg};--s:${side};--c:${mark};--i:${key==='carbon'?'#111':'white'}"><span class="swatch">${chosen?`<i>${ic('check',13)}</i>`:''}</span>${label}</button>`
}).join('')}
function skinPicker(){return `<div class="themepicker" role="group" aria-label="选择皮肤">${themeTiles()}</div>`}
function skinPop(el){pop(el,`<h3>切换皮肤</h3>${skinPicker()}<div class="skinFoot">${txtBtn('prefs','settings-2','偏好设置')}<small>主窗口与组合小窗同步</small></div>`,468)}
window.addEventListener('storage',e=>{if(e.key==='sonora.skin'&&mini&&e.newValue!==activeTheme())applyTheme(e.newValue)})
