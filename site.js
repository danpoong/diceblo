'use strict';
const one = s=>document.querySelector(s);
const all = s=>Array.from(document.querySelectorAll(s));
const player=one('#trailer'), theater=one('#theater'),box=one('#lightbox');
const reduce=matchMedia('(prefers-reduced-motion: reduce)');
if(!reduce.matches){
  for(let i=0;i<38;i++){
    const spark=document.createElement('i');
    spark.style.cssText='--x:'+Math.random()*100+'%;--r:'+(1+Math.random()*2.1)+'px;--dx:'+(Math.random()*130-65)+'px;--d:'+(5+Math.random()*6)+'s;--offset:-'+Math.random()*11+'s';
    one('.cinders').append(spark)
  }
}
function moveTo(sec){
 if(player.readyState)player.currentTime=sec;
 else {
   const onReady=()=>{if(theater.open)player.currentTime=sec};
   player.addEventListener('loadedmetadata',onReady,{once:true});
 }
}
function playFrom(sec,user=true){
 if(!theater.open)theater.showModal();
 moveTo(sec);
 if(user)player.play().catch(()=>{});
 else player.load();
}
for(const a of all('[data-seek]'))a.onclick=e=>{
 if(e.metaKey||e.ctrlKey||e.button>0||!theater.showModal)return;
 e.preventDefault();playFrom(+a.dataset.seek)
};
const chapters=all('[data-at]');
for(const c of chapters)c.onclick=()=>playFrom(+c.dataset.at);
player.addEventListener('timeupdate',()=>{
 const current=chapters.filter(b=>+b.dataset.at<=player.currentTime).pop();
 for(const c of chapters)c.setAttribute('aria-current',String(c===current))
});
theater.addEventListener('close',()=>{
 player.pause();
 if(location.hash==='#trailer')history.replaceState(null,'',location.href.split('#')[0])
});
for(const d of [box,theater]){
 d.querySelector('.close').onclick=()=>d.close();
 d.addEventListener('click',e=>{
   const b=d.getBoundingClientRect();
   if(e.target===d&&(e.clientX<b.left||e.clientX>b.right||e.clientY<b.top||e.clientY>b.bottom))d.close()
 })
}
for(const b of all('[data-img]')) b.onclick=()=>{
 const f=b.closest('figure'),img=f.querySelector('img');
 img.src='images/'+b.dataset.img+'.jpg';img.alt=b.dataset.alt;
 f.querySelector('a').href=img.src;
 img.classList.remove('fadeIn'); void img.offsetWidth;img.classList.add('fadeIn');
 for(const btn of f.querySelectorAll('button'))btn.setAttribute('aria-pressed',String(btn===b));
};
const gallery=all('main a[href^="images/"]');
let active=0;
function viewImage(i){
 active=(i+gallery.length)%gallery.length;
 const link=gallery[active],img=link.querySelector('img');
 one('#full').src=link.href;one('#full').alt=img?.alt||link.dataset.title;
 one('#caption').textContent=one('#full').alt;
 one('#position').textContent=(active+1)+' / '+gallery.length;
 if(!box.open)box.showModal()
}
gallery.forEach((a,i)=>a.addEventListener('click',e=>{
 if(e.metaKey||e.ctrlKey||e.button>0||!box.showModal)return;
 e.preventDefault();viewImage(i)
}));
one('#prev').onclick=()=>viewImage(active-1);
one('#next').onclick=()=>viewImage(active+1);
box.onkeydown=e=>{
 if(e.key==='ArrowLeft')viewImage(active-1);
 if(e.key==='ArrowRight')viewImage(active+1)
};
let startX;
one('#full').addEventListener('touchstart',e=>{startX=e.touches.length===1?e.touches[0].clientX:null},{passive:true});
one('#full').addEventListener('touchend',e=>{
 if(startX==null)return;
 let dx=e.changedTouches[0].clientX-startX;
 if(Math.abs(dx)>58)viewImage(active+(dx<0?1:-1));
 startX=null
},{passive:true});
const gear=one('#gear'),gearView=one('#gearView'),previews=all('.preview');
const visible=new Set(),stopped=new WeakSet();
const canAuto=()=>!reduce.matches&&!navigator.connection?.saveData;
function updatePreviews(){
 for(const v of previews){
   if(document.hidden||theater.open||box.open||!visible.has(v)){
     if(!v.paused){v.dataset.suspended='true';v.pause()}
   }else if(canAuto()&&!stopped.has(v)&&v.paused){
     v.play().catch(()=>{})
   }
 }
}
for(const v of previews){
 v.muted=true;
 v.onplay=()=>{stopped.delete(v);delete v.dataset.suspended};
 v.onpause=()=>{if(v.dataset.suspended)delete v.dataset.suspended;else stopped.add(v)}
}
if('IntersectionObserver' in window){
 const io=new IntersectionObserver(items=>{
  for(const i of items)i.intersectionRatio>=.35?visible.add(i.target):visible.delete(i.target);
  updatePreviews()
 },{threshold:[0,.35]});
 previews.forEach(v=>io.observe(v));
 const modalObserver=new MutationObserver(updatePreviews);
 [theater,box].forEach(d=>modalObserver.observe(d,{attributes:true,attributeFilter:['open']}));
 document.addEventListener('visibilitychange',updatePreviews)
}
const options=all('[data-set]');
for(const b of options)b.onclick=()=>{
 const label=b.textContent;
 options.forEach(s=>s.setAttribute('aria-pressed',String(s===b)));
 const heading=document.createElement('b');heading.textContent=label+' · 6/6';
 one('#bonus').replaceChildren(heading,document.createTextNode(' '+b.dataset.info));
 gear.poster=gearView.href='images/'+b.dataset.imgref+'.jpg';
 gearView.dataset.title=label+', all six runes equipped';
 gear.setAttribute('aria-label','Equipping and fighting with the '+label+' set');
 if(gear.getAttribute('src')!==b.dataset.clip)gear.src=b.dataset.clip;
 else if(gear.readyState)gear.currentTime=0;
 if(canAuto())gear.play().catch(()=>{});
};
if(location.hash==='#trailer'&&theater.showModal)playFrom(0,false);
