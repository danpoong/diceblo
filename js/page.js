/* The page around the die: it says where the die may lie, who stands in its way, and lights what it lands beside. */
(() => {
'use strict';
const $ = (s, el = document) => el.querySelector(s), $$ = (s, el = document) => [...el.querySelectorAll(s)];
const root = document.documentElement, calm = matchMedia('(prefers-reduced-motion: reduce)'), small = matchMedia('(max-width: 860px)');
const rooms = $$('.room');

// ------------------------------------------------ films behind the pips

const play = v => { if (!v.src) v.src = v.dataset.src; if (!calm.matches && !$('#trailer').open) v.play().catch(() => {}); };
const films = $$('video[data-src]'), shown = new Set();
const eye = new IntersectionObserver(list => list.forEach(e => {
  if (e.isIntersecting) { shown.add(e.target); play(e.target); } else { shown.delete(e.target); e.target.pause(); }
}), { rootMargin: '25% 0px' });
films.forEach(v => eye.observe(v));
document.addEventListener('visibilitychange', () => shown.forEach(v => document.hidden ? v.pause() : play(v)));
calm.addEventListener('change', () => shown.forEach(v => calm.matches ? v.pause() : play(v)));

// Where the pips are, in halves of a face: a line of the text points at its own.
const PIPS = {
  1: [[0, 0, .6]], 2: [[-.42, -.42, .4], [.42, .42, .4]], 3: [[-.52, -.52, .315], [0, 0, .315], [.52, .52, .315]],
  4: [[-.43, -.43, .365], [.43, -.43, .365], [-.43, .43, .365], [.43, .43, .365]],
  5: [[-.52, -.52, .3], [.52, -.52, .3], [0, 0, .3], [-.52, .52, .3], [.52, .52, .3]],
  6: [[-.43, -.585, .262], [.43, -.585, .262], [-.43, 0, .262], [.43, 0, .262], [-.43, .585, .262], [.43, .585, .262]],
};
const HALF = 620 / 1440 * 100;
$$('.slab').forEach(slab => {
  const text = $('.text', slab.parentNode), said = $$('[data-pip]', text);
  if (said.length < 2) return;
  const rings = PIPS[slab.dataset.n].map(([x, y, r]) => {
    const i = document.createElement('i'); i.className = 'ring';
    Object.assign(i.style, { left: 50 + (x - r) * HALF + '%', top: 50 + (y - r) * HALF + '%', width: 2 * r * HALF + '%', height: 2 * r * HALF + '%' });
    slab.append(i); return i;
  });
  const point = (n, on) => { rings[n].classList.toggle('on', on); said[n].classList.toggle('on', on); };
  said.forEach((el, n) => { el.addEventListener('pointerenter', () => point(n, true)); el.addEventListener('pointerleave', () => point(n, false)); });
  slab.addEventListener('pointermove', e => {
    const b = slab.getBoundingClientRect(), x = ((e.clientX - b.left) / b.width * 100 - 50) / HALF, y = ((e.clientY - b.top) / b.height * 100 - 50) / HALF;
    PIPS[slab.dataset.n].forEach((p, n) => point(n, Math.hypot(x - p[0], y - p[1]) < p[2]));
  });
  slab.addEventListener('pointerleave', () => rings.forEach((_, n) => point(n, false)));
});

// ------------------------------------------------ the trailer

const show = $('#trailer'), film = $('video', show);
$$('[data-trailer]').forEach(a => a.addEventListener('click', e => {
  if (e.metaKey || e.ctrlKey || e.shiftKey || !show.showModal) return;
  e.preventDefault(); film.poster = film.dataset.poster; show.showModal(); shown.forEach(v => v.pause()); if (table) table.sound = false; film.play().catch(() => {});
}));
show.addEventListener('close', () => { film.pause(); shown.forEach(play); if (table) table.sound = loud; });
show.addEventListener('click', e => { if (e.target === show) show.close(); });
film.addEventListener('ended', () => film.load());      // back to its first picture instead of the dark

// ------------------------------------------------ the die

const stops = $$('.stop'), light = room => room.classList.add('lit'), hint = $('.hint'), tally = $('.tally');
let table = null, loud = false, shots = 0, down = 0, before = -1;      // before: how many were down when the visitor let go

const say = t => { if (hint.textContent !== t) hint.textContent = t; };
const count = () => { tally.textContent = down && `You flattened ${down === 1 ? 'one demon' : down + ' demons'} ${shots ? 'on the way here.' : 'just by scrolling. Now pull it back and let go.'}` || ''; };
const flat = () => { root.classList.remove('table'); root.classList.add('flat'); $('#sound').hidden = true; };
const begin = () => {
if (window.Table) table = Table.start({
  canvas: $('#table'), handle: $('#die'), base: 'art/', air: .25, die: () => stops[0].offsetHeight,
  stops: stops.map(el => ({ el, face: +el.dataset.face, skin: el.dataset.skin, pips: el.dataset.pips && el.dataset.pips.split(' ') })),
  packs: $$('.pack').map(el => ({ el, kind: el.dataset.kind, n: +(small.matches ? el.dataset.small : el.dataset.n), stop: rooms.indexOf(el.closest('.room')) })),
  gates: rooms.map((el, i) => ({ el: $('.gate', el), stop: i })),
  walls: small.matches ? [] : $$('.say p:not(.lead), .text, .try, #four .text p, #four li, #four blockquote'),      // on a phone the words fill the room: there it rolls over them
  solid: $$('.plates, .notes, .porthole'), floor: $('main'), held: 'a, button, p, li, blockquote',
  on: {
    ready() { root.classList.add('table'); $('#sound').hidden = false; },
    fail: flat,
    land(stop) { if (stop !== null && rooms[stop]) light(rooms[stop]); if (before === down) say('Missed. It happens.'); before = -1; },
    shoot() { shots++; if (before < 0) before = down; count(); }, tap() { if (!shots) say('Hold it, pull back, let go.'); },
    hit(total) { down = total; count(); if (shots) say(shots > 1 ? 'See? Keep going down.' : 'There you go.'); },
  },
});
window.table = table; if (!table) flat();
};
requestAnimationFrame(() => setTimeout(begin));      // the first picture first
// Until somebody has pulled it, the die shows now and then what to do, in the first room and in the last.
const seen = {}; const teach = setInterval(() => {
  if (shots || root.classList.contains('flat')) return clearInterval(teach);
  if (!table || document.hidden || show.open || table.state.rolling) return;
  const at = table.state.stop;
  if ((at === 0 && scrollY < innerHeight * .4 || at === rooms.length - 1) && (seen[at] = (seen[at] || 0) + 1) < 5) table.demo();
}, 4200);
// Torches burn only where somebody can see them.
const near = new IntersectionObserver(list => list.forEach(e => {
  $$('i', e.target).forEach(i => { i.style.animationPlayState = e.isIntersecting ? 'running' : 'paused'; });
}), { rootMargin: '10% 0px' });
$$('.gate').forEach(g => near.observe(g));

// Nobody waits for a die that isn't coming: a room the reader has reached lights up on its own.
const late = new IntersectionObserver(list => list.forEach(e => { if (e.isIntersecting) { setTimeout(() => light(e.target), !window.Table || root.classList.contains('flat') ? 0 : 1800); late.unobserve(e.target); } }), { rootMargin: '0px 0px -45% 0px' });
rooms.forEach(r => late.observe(r));

$('#sound').addEventListener('click', e => {
  loud = !loud; table.sound = loud; e.currentTarget.setAttribute('aria-pressed', loud);
});
})();
