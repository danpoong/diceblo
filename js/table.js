/* DICEBLO: the die that lives on the page.
 *
 *   const table = Table.start({ canvas, handle, base, die, stops, packs, walls, gates, on })      // null without WebGL
 *
 *   gates: [{ el }]     walls right across the page with an opening in the middle, three dice wide: throws lead through
 *                       it, the visitor's shots bounce off the rest
 *   on.fail(error)      the first coat's pictures did not come, or the graphics card went away for good: too late for
 *                       null, so everything has been taken down
 *   Table.KINDS         the monsters; a page may add its own before it starts the table
 *
 * One classic script, raw WebGL1; only pictures are loaded. Outside, everything is in document pixels. Inside, one
 * unit is an edge of the die and the axes are the game's own: x right, y up, z up the page. On the floor we use
 * x and w, where w runs DOWN the page and is longer than the page shows, because the camera looks at it aslant.
 */
(function () {
'use strict';

// ---------------------------------------------------------------- the eye, and small maths

const PITCH = 57 * Math.PI / 180, S = Math.sin(PITCH), C = Math.cos(PITCH);   // the game's camera, without perspective
const PI = Math.PI, QUARTER = PI / 2;
const GRAVITY = 56;        // edges/s2, for hops and flying bodies
const TIP = 36;            // the same for a cube standing on its edge: its own inertia takes the rest
const RAD = .55;           // the die as the others feel it: a disc on the floor
const DEAD = 16;           // a pull shorter than this many px is a change of mind

const clamp = (v, a, b) => v < a ? a : v > b ? b : v;
const mix = (a, b, k) => a + (b - a) * k;
const ease = k => (k = clamp(k, 0, 1), k * k * (3 - 2 * k));
const rnd = (a, b) => a + Math.random() * (b - a);
const seeded = n => () => {      // the same numbers every time, for things that must not change between visits
  n = n + 0x6D2B79F5 | 0;
  let t = Math.imul(n ^ n >>> 15, 1 | n); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
  return ((t ^ t >>> 14) >>> 0) / 4294967296;
};

// 3x3 matrices, row after row
const mul = (a, b) => {
  const o = new Array(9);
  for (let r = 0; r < 9; r += 3) for (let c = 0; c < 3; c++) o[r + c] = a[r] * b[c] + a[r + 1] * b[c + 3] + a[r + 2] * b[c + 6];
  return o;
};
const flip = m => [m[0], m[3], m[6], m[1], m[4], m[7], m[2], m[5], m[8]];
const turn = (x, y, z, a) => {
  const c = Math.cos(a), s = Math.sin(a), t = 1 - c;
  return [t * x * x + c, t * x * y - s * z, t * x * z + s * y, t * x * y + s * z, t * y * y + c, t * y * z - s * x, t * x * z - s * y,
    t * y * z + s * x, t * z * z + c];
};
const inverse = m => {
  const a = m[4] * m[8] - m[5] * m[7], b = m[5] * m[6] - m[3] * m[8], c = m[3] * m[7] - m[4] * m[6], d = 1 / (m[0] * a + m[1] * b + m[2] * c);
  return [a * d, (m[2] * m[7] - m[1] * m[8]) * d, (m[1] * m[5] - m[2] * m[4]) * d, b * d, (m[0] * m[8] - m[2] * m[6]) * d, (m[2] * m[3] - m[0] * m[5]) * d,
    c * d, (m[1] * m[6] - m[0] * m[7]) * d, (m[0] * m[4] - m[1] * m[3]) * d];
};
const axisOf = m => {      // the turn a rotation stands for: x, y, z, angle
  const a = Math.acos(clamp((m[0] + m[4] + m[8] - 1) / 2, -1, 1));
  let x = m[7] - m[5], y = m[2] - m[6], z = m[3] - m[1], n = Math.hypot(x, y, z);
  if (n < 1e-5) {
    if (a < 1) return [0, 1, 0, 0];
    x = Math.sqrt(Math.max(0, m[0] + 1) / 2);
    if (x > .01) { y = m[1] / 2 / x; z = m[2] / 2 / x; } else { y = Math.sqrt(Math.max(0, m[4] + 1) / 2); z = y > .01 ? m[5] / 2 / y : 1; }
    n = Math.hypot(x, y, z);
  }
  return [x / n, y / n, z / n, a];
};
const stretch = (x, y, z, k) => {      // longer by k along x, y, z and thinner across, so it keeps its bulk
  const c = 1 / Math.sqrt(k), d = k - c;
  return [c + d * x * x, d * x * y, d * x * z, d * x * y, c + d * y * y, d * y * z, d * x * z, d * y * z, c + d * z * z];
};

/* A cube rolls over its edges. Its centre rises and falls, and that height is the lever: turning by way / lever keeps the
   edge on the floor from slipping at any speed, and makes every quarter turn carry the die equally far. r: corner radius. */
const lever = (t, r) => (.5 - r) * (Math.cos(t) + Math.sin(t)) + r;                // 0 <= t <= QUARTER
const reach = (t, r) => (.5 - r) * (Math.sin(t) - Math.cos(t) + 1) + r * t;        // the way covered since it lay flat
const stride = r => 1 - 2 * r + r * QUARTER;
const unroll = (s, r) => {
  const q = stride(r), n = Math.floor(s / q + 1e-9), left = Math.max(0, s - n * q);
  let t = left / q * QUARTER;
  for (let i = 0; i < 3; i++) t -= (reach(t, r) - left) / lever(t, r);
  return n * QUARTER + t;
};

const yaw = a => turn(0, 1, 0, a), pitch = t => turn(0, 0, -1, t);                 // heading a: towards (cos a, sin a) in x, w
const tall = (m, r) => (.5 - r) * (Math.abs(m[3]) + Math.abs(m[4]) + Math.abs(m[5])) + r * Math.hypot(m[3], m[4], m[5]);
const NORMAL = [null, [0, 1, 0], [0, 0, 1], [1, 0, 0], [-1, 0, 0], [0, 0, -1], [0, -1, 0]];
const skyward = (m, f) => NORMAL[f][0] * m[3] + NORMAL[f][1] * m[4] + NORMAL[f][2] * m[5];
const faceUp = m => [1, 2, 3, 4, 5, 6].reduce((f, i) => skyward(m, i) > skyward(m, f) ? i : f);
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const POSES = NORMAL.map(n => n && NORMAL.slice(1)      // the four ways to lie square to the page with face f up
  .filter(p => !(p[0] * n[0] + p[1] * n[1] + p[2] * n[2])).map(p => [...p, ...n, ...cross(p, n)]));
const FORTH = pitch(QUARTER).map(Math.round), BACK = flip(FORTH);

// ---------------------------------------------------------------- who is who

const SKINS = {
  wood: { r: .14, tint: '#ffb27a', voice: 'wood', plain: true, gloss: .74 },      // plain: no maps but its colours
  bone: { r: .08, tint: '#7d92cc', voice: 'bone' },
  iron: { r: .08, tint: '#ffc168', voice: 'iron' },
  obsidian: { r: .08, tint: '#ff9a50', voice: 'stone' },
  hellfire: { r: .08, tint: '#ff7a45', voice: 'stone' },
};
const PLAIN = { r: .08, tint: '#ffb27a', voice: 'stone' };

/* cell: px in the sheet, size: of the cell on the page in edges, feet and mid: height in the cell of the floor under the body and of
   the belly (measured: the lowest pixel is often a blade or a tail), r: radius on the floor, mass: how much it takes out of
   the die, hp: what the faces that hit it must add up to, hover: in edges, fps: of the walk, hits: frames of being hit.
   looks: [turned by, first frame at ease, first frame when hit]; the pictures look to the left. One look alone: it never turns.
   May be left out: frames at ease (8), ranks: they stand in rank and file, twin: the looks of every other company, eyes: where
   they glow in a helmet, from the left and from the top of the cell, sheet: whose picture it wears, if not its own (mobs/<kind>.webp),
   torch: [first of four frames, where in the cell it burns] of those who carry one. */
const KINDS = {
  imp: { cell: 224, cols: 12, rows: 4, size: 1.98, feet: .82, mid: .46, r: .36, mass: .5, hp: 1, hover: .07, fps: 9, hits: 3, looks: [[0, 0, 32], [50, 16, 35], [130, 24, 38]] },
  spitter: { cell: 224, cols: 12, rows: 4, size: 1.36, feet: .88, mid: .51, r: .34, mass: .7, hp: 1, hover: 0, fps: 8, hits: 3, looks: [[0, 0, 32], [50, 16, 35], [130, 24, 38]] },
  bloat: { cell: 160, cols: 12, rows: 3, size: 1.25, feet: .77, mid: .58, r: .33, mass: .7, hp: 1, hover: 0, fps: 7, hits: 3, looks: [[0, 0, 24], [50, 8, 27], [130, 16, 30]] },
  brute: { cell: 320, cols: 6, rows: 4, size: 3.12, feet: .67, mid: .45, r: .62, mass: 6, hp: 6, hover: 0, fps: 6, hits: 4, looks: [[0, 0, 16], [40, 8, 20]] },
  legion: { cell: 104, cols: 12, rows: 6, size: 1.08, feet: .80, mid: .58, r: .2, mass: .2, hp: 1, hover: 0, fps: 6, frames: 6, hits: 5,
    looks: [[0, 36, 56]], twin: [[0, 42, 61]], ranks: true, eyes: [.476, .618], torch: [[24, .34, .70], [32, .29, .67]] },
};

// ---------------------------------------------------------------- shaders

const f1 = v => v.toFixed(5);
const VERT = `
attribute vec2 a_pos, a_uv; attribute vec4 a_col, a_fx;
uniform vec2 u_view;
varying vec2 v_uv; varying vec4 v_col, v_fx;
void main() { v_uv = a_uv; v_col = a_col; v_fx = a_fx; gl_Position = vec4(a_pos * u_view + vec2(-1., 1.), 0., 1.); }`;

const HEAD = `
#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif
varying vec2 v_uv; varying vec4 v_col, v_fx;
float hash(vec2 p) { vec3 q = fract(vec3(p.xyx) * .1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
float noise(vec2 p) {
  vec2 i = floor(p), f = fract(p); f = f * f * (3. - 2. * f);
  return mix(mix(hash(i), hash(i + vec2(1., 0.)), f.x), mix(hash(i + vec2(0., 1.)), hash(i + vec2(1., 1.)), f.x), f.y);
}`;

const SPRITE = HEAD + `
uniform sampler2D u_tex;
void main() { gl_FragColor = texture2D(u_tex, v_uv) * v_col; }`;

// v_fx: place in the cell, how far gone, flash; v_col: light that falls on it, opacity
const MOB = HEAD + `
uniform sampler2D u_tex; uniform vec3 u_visor;      // where eyes glow in a helmet, if there is one: steel, which the lamp does not warm
void main() {
  vec4 t = texture2D(u_tex, v_uv);
  float cold = clamp(v_fx.x * .6 + v_fx.y * .8 - .25, 0., 1.);
  vec3 c = t.rgb * mix(mix(vec3(1.16, 1., .82), vec3(1.02, 1.08, 1.22), u_visor.z * .4), vec3(.6, .66, .84), cold) + t.rgb * v_col.rgb;
  vec2 e = v_fx.xy - u_visor.xy; e.x = abs(e.x) - .017;
  c += t.a * vec3(1., .40, .10) * v_col.a * exp(-dot(e * e, vec2(2600., 5200.)));
  c = mix(c, t.a * vec3(1., .93, .8), v_fx.w);
  float n = noise(v_fx.xy * 19.) * .62 + noise(v_fx.xy * 47.) * .38, gone = v_fx.z * 1.2 - .1;
  float keep = smoothstep(gone - .04, gone + .04, n), rim = keep * (1. - smoothstep(gone, gone + .16, n)) * step(.001, v_fx.z);
  c = mix(c, t.a * vec3(.62, .1, .06), rim);
  gl_FragColor = vec4(c, t.a) * keep;
}`;

// flat figures on the floor, each a signed distance: v_uv in edges, v_fx: kind and three measures
const SHAPE = HEAD + `
uniform float u_px;
void main() {
  vec2 p = v_uv; float d, worn = 1.;
  if (v_fx.x < .5) { d = abs(length(p) - v_fx.y) - v_fx.z; worn = .74 + .26 * noise(p * 9. + 7.); }
  else if (v_fx.x < 1.5) { vec2 q = abs(p) - v_fx.yz + v_fx.w; d = length(max(q, 0.)) + min(max(q.x, q.y), 0.) - v_fx.w; }
  else {      // an arrow: from nothing at the die to its shoulders, then the head
    float len = v_fx.y, wide = v_fx.z, neck = len - wide * 1.75;
    float shaft = max(abs(p.y) - mix(.02, wide * .42, clamp(p.x / neck, 0., 1.)), max(p.x - neck - .02, -p.x));
    float head = max((abs(p.y) * 1.75 + p.x - len) * .496, neck - p.x);
    d = min(shaft, head); worn = smoothstep(-.1, .9, p.x) * (.70 + .22 * smoothstep(0., .13, -d) + .16 * noise(p * 11.));
  }
  float a = clamp(.5 - d / u_px, 0., 1.);
  if (v_fx.x > 2.5) {      // the seal: gold dust rather than paint, thicker at its rim
    d = v_fx.x < 3.5 ? abs(length(p) - v_fx.y) - v_fx.z : length(p) - v_fx.y;
    float s = u_px + .035; a = smoothstep(s, -s, d);
    worn = (.50 + .30 * noise(p * 6. + v_fx.w) + .34 * noise(p * 27. + v_fx.w)) * (v_fx.x < 3.5 ? 1. : .80 + .38 * smoothstep(-.09, 0., d));
  }
  gl_FragColor = v_col * a * worn;
}`;

const BOX = `
uniform mat3 u_in;      // world -> die
uniform float u_r, u_high, u_px;      // corner radius, height of the centre over the floor, a pixel in edges
float box(vec3 p) { vec3 q = abs(p) - .5 + u_r; return length(max(q, 0.)) + min(max(q.x, max(q.y, q.z)), 0.) - u_r; }`;

/* The floor around the die: its light, and the three shadows that make it lie there: where it touches, what the lamp
   throws, and a long faint one. All of them are cast by the true shape, so a tumbling die has a tumbling shadow. */
const FLOOR = HEAD + BOX + `
uniform vec3 u_tint; uniform vec2 u_jolt, u_at; uniform float u_dark;
float shade(vec3 p, vec3 l, float hard) {
  float ahead = -dot(p, l), off = sqrt(max(dot(p, p) - ahead * ahead, 0.)) - .92;
  if (ahead < 0. || off * hard > ahead) return 1.;      // most of the floor never sees the die
  float s = 1., t = .03;
  for (int i = 0; i < 20; i++) { float d = box(u_in * (p + l * t)); s = min(s, hard * d / t); if (s < .004 || t > 5.) break; t += clamp(d, .035, .5); }
  return smoothstep(0., 1., clamp(s, 0., 1.));
}
void main() {
  vec3 p = vec3(v_uv.x, -u_high, v_uv.y);
  float touch = 0.;
  touch += .34 * clamp(1. - box(u_in * (p + vec3(0., .07, 0.))) / .07, 0., 1.);
  touch += .24 * clamp(1. - box(u_in * (p + vec3(0., .18, 0.))) / .18, 0., 1.);
  touch += .18 * clamp(1. - box(u_in * (p + vec3(0., .36, 0.))) / .36, 0., 1.);
  touch += .13 * clamp(1. - box(u_in * (p + vec3(0., .62, 0.))) / .62, 0., 1.);
  touch += .11 * clamp(1. - box(u_in * (p + vec3(0., 1., 0.))) / 1., 0., 1.);
  vec3 q = p + vec3(u_jolt.x, 0., u_jolt.y);
  float lamp = shade(q, normalize(vec3(-.62, .86, .40)), 7.), far = shade(q, normalize(vec3(-.86, .52, .58)), 2.1);
  float a = 1. - (1. - .86 * touch) * (1. - .62 * (1. - lamp)) * (1. - .30 * (1. - far));
  float d = max(box(u_in * p), 0.), rim = 1. - smoothstep(2.1, 3.1, length(v_uv));
  vec2 at = u_at + v_uv * 24.;      // the light finds the grain of the stone, and the grain stays where it is
  vec3 light = u_tint * (.17 * exp(-d * 2.6) + .08 * exp(-d * .95)) * (1. - touch) * rim
    * (.78 + .2 * noise(at * 2.3) + .14 * noise(at * .9) + .12 * noise(at * .27));
  a = clamp(a * u_dark * (1. - smoothstep(.72, .98, max(abs(v_fx.x), abs(v_fx.y)))), 0., 1.);
  gl_FragColor = vec4(light + vec3(.010, .008, .016) * a, a) + (hash(gl_FragCoord.xy) - .5) / 255.;      // the dark is steep: without grain it would show steps
}`;

// The die: a rounded box found by walking along the ray, four rays to a pixel, each lit on its own.
const DIE = HEAD + BOX + `
uniform mat3 u_out;     // die -> world, for normals
uniform sampler2D u_map, u_bump, u_gloss, u_glow;
uniform vec4 u_cover;   // dust, or a flat afterimage: colour and how much of it
uniform float u_alpha, u_flash, u_varnish;
uniform vec3 u_tint;
const vec3 AWAY = vec3(0., ${f1(-S)}, ${f1(C)}), UP = vec3(0., ${f1(C)}, ${f1(S)});

float pane(vec2 q, vec2 h, float k) { q = abs(q) - h; return 1. - smoothstep(-k, k, max(q.x, q.y)); }

// what the polish mirrors: lamps on a low ceiling, near enough to slide over a face; q is where the ray meets it
vec3 room(vec3 r, vec3 p, float k) {
  vec3 c = mix(vec3(.018, .012, .010) + u_tint * .025, vec3(.050, .064, .11), smoothstep(-.25, .45, r.y));
  if (r.y > .02) {
    vec2 q = (r.xz + p.xz * .24) / r.y; k = .11 + k * 1.1;
    c += vec3(.95, 1.55, 3.0) * pane(q - vec2(.10, 1.17), vec2(1.0, .34), k);        // the cold window behind the table: a gleam on the far edge of the upper face
    c += vec3(5.2, 3.3, 1.7) * pane(q - vec2(-1.15, .05), vec2(.34, .5), k);          // the warm lamp, upper left
    float side = 1. - .95 * p.x, thin = step(.1, u_varnish);      // and a long one in front, nearer on the left, which runs along the near edge
    c += side * (vec3(2.6, 1.85, 1.0) * (1. - .86 * thin) * pane(q - vec2(-.2, -1.5), vec2(1.6, 1.0), .5)
      + vec3(6., 5.1, 3.9) * (1. + 1.4 * thin) * pane(q - vec2(-.2, -.46), vec2(1.1, .05 - .02 * thin), .06 + k * (.28 - .12 * thin)));
    c *= smoothstep(.02, .16, r.y);
  }
  return c;
}

vec4 look(vec2 at) {
  vec3 eye = u_in * (vec3(at.x, at.y * UP.y, at.y * UP.z) - AWAY * 2.5), ray = u_in * AWAY;
  float scale = length(ray); ray /= scale;
  float t = 0., near = 1., tn = 0.;
  for (int i = 0; i < 32; i++) { float d = box(eye + ray * t); if (d < near) { near = d; tn = t; } if (d < .0007 || t > 5.) break; t += d; }
  float cover = near < .0008 ? 1. : clamp(1. - near / (u_px * .62), 0., 1.);
  if (cover <= 0.) return vec4(0.);

  vec3 p = eye + ray * tn, q = clamp(p, u_r - .5, .5 - u_r), n = normalize(p - q + p * 1e-5), m = abs(n), N, U;
  vec2 cell;      // the face, and where on it the corner was before it was rounded
  if (m.y >= m.x && m.y >= m.z) { N = vec3(0., sign(n.y), 0.); U = vec3(0., 0., 1.); cell = n.y > 0. ? vec2(0., 0.) : vec2(2., 1.); }
  else if (m.z >= m.x) { N = vec3(0., 0., sign(n.z)); U = vec3(0., 1., 0.); cell = n.z > 0. ? vec2(1., 0.) : vec2(1., 1.); }
  else { N = vec3(sign(n.x), 0., 0.); U = vec3(0., 1., 0.); cell = n.x > 0. ? vec2(2., 0.) : vec2(0., 1.); }
  vec3 V = cross(N, U), g = q + n * u_r / max(dot(n, N), .5);
  vec2 uv = (cell + .5 + .98 * vec2(dot(g, U), dot(g, V))) / vec2(3., 2.);

  vec3 base = pow(texture2D(u_map, uv).rgb, vec3(2.2)), glow = pow(texture2D(u_glow, uv).rgb, vec3(2.2));
  vec3 b = texture2D(u_bump, uv).xyz * 2. - 1.; vec2 polish = texture2D(u_gloss, uv).rg;
  float metal = polish.r, rough = 1. - polish.g;
  vec3 flatN = normalize(u_out * n), bn = normalize(u_out * normalize(U * b.x * 1.15 + V * b.y * 1.15 + n * max(b.z, .3)));
  vec3 sheen = normalize(u_out * normalize((U * b.x + V * b.y) * mix(1.6, 3.8, metal) + n));      // the polish exaggerates every dent
  vec3 w = vec3(at.x, at.y * UP.y, at.y * UP.z) + AWAY * (tn / scale - 2.5);
  float high = w.y + u_high, nv = clamp(-dot(bn, AWAY), .03, 1.), open = .5 + .5 * bn.y, near0 = smoothstep(-.05, .8, high);

  vec3 l = normalize(vec3(-2.3, 3.5, .9) - w), h = normalize(l - AWAY);
  vec3 key = vec3(3.0, 2.35, 1.62) * clamp(dot(bn, l) * 1.05, 0., 1.);
  vec3 fill = vec3(.88, .47, .27) * clamp(dot(bn, normalize(vec3(-.45, .35, -.82))), 0., 1.) * near0;
  vec3 air = mix(vec3(.070, .046, .036) * near0 + u_tint * .06, vec3(.17, .21, .32), open);
  vec3 f0 = mix(vec3(.052), base, metal), f = f0 + (max(vec3(polish.g), f0) - f0) * pow(1. - nv, 5.) * .8;
  float a = max(rough * rough, .035), nh = clamp(dot(sheen, h), 0., 1.), k = nh * nh * (a * a - 1.) + 1.;
  vec3 c = base * (1. - metal) * (key + fill + air) * .8;
  vec3 shine = f * room(reflect(AWAY, sheen), w, rough) * mix(near0, 1., open) * (1. - .55 * rough) * mix(1.5 + 3.2 * polish.g * polish.g, 1., metal);
  c += shine / (1. + u_varnish * dot(shine, vec3(.4, .4, .2)));      // painted pips have no light of their own: the gleam must not drown them
  c += f * key * min(a * a / (k * k * 3.2), 9.) * .3;
  c += vec3(.24, .36, .66) * pow(1. - nv, 3.) * clamp(dot(bn, normalize(vec3(.72, .30, .62))), 0., 1.) * (.25 + .75 * polish.g) * 1.7;      // the cool rim
  c += glow * 1.45;

  c = c * (1. + c * .09) / (1. + c * .62);
  c = pow(clamp(c, 0., 1.), vec3(.4545));
  c += u_flash * vec3(.5, .44, .34);
  c = mix(c, u_cover.rgb * (.55 + .5 * clamp(dot(flatN, l), 0., 1.)), u_cover.a);
  return vec4(clamp(c, 0., 1.), 1.) * cover;
}
void main() {
  if (u_cover.a > .999) {      // an afterimage: light, not paint
    vec4 c = look(v_uv + u_px * vec2(-.25, -.25)) + look(v_uv + u_px * vec2(.25, .25));
    gl_FragColor = vec4(c.rgb, c.a * .2) * .5 * u_alpha; return;
  }
  gl_FragColor = (look(v_uv + u_px * vec2(-.125, -.375)) + look(v_uv + u_px * vec2(.375, -.125))
    + look(v_uv + u_px * vec2(.125, .375)) + look(v_uv + u_px * vec2(-.375, .125))) * .25 * u_alpha;
}`;

// ---------------------------------------------------------------- pictures made here

// 4 x 4 cells of 128 px. White things take their colour when drawn.
const CELL = { puff: 0, puff2: 1, dot: 2, spark: 3, chip: 4, chip2: 5, scrap: 6, scrap2: 7, coin: 8, star: 9, band: 10 };
function paintAtlas() {
  const c = document.createElement('canvas'), g = c.getContext('2d'), r = seeded(7);
  c.width = c.height = 512;
  const grid = Array.from({ length: 4096 }, r), at = (x, y) => grid[(x & 63) + (y & 63) * 64];
  const smooth = (x, y) => {
    const i = Math.floor(x), j = Math.floor(y), u = ease(x - i), v = ease(y - j);
    return mix(mix(at(i, j), at(i + 1, j), u), mix(at(i, j + 1), at(i + 1, j + 1), u), v);
  };
  const cloud = (x, y) => smooth(x, y) * .5 + smooth(x * 2.1, y * 2.1) * .27 + smooth(x * 4.3, y * 4.3) * .15 + smooth(x * 8.7, y * 8.7) * .08;
  for (let k = 0; k < 2; k++) {
    const im = g.createImageData(128, 128), o = k * 23;
    for (let y = 0; y < 128; y++) for (let x = 0; x < 128; x++) {
      const u = x / 23 + o, v = y / 23 + o, n = cloud(u, v), d = Math.hypot(x - 63.5, y - 63.5) / 60, i = (x + y * 128) * 4;
      const lit = clamp(.74 + (cloud(u + .16, v + .2) - cloud(u - .16, v - .2)) * -1.9, .42, 1);      // lamp from the upper left
      im.data[i] = im.data[i + 1] = im.data[i + 2] = lit * 255;
      im.data[i + 3] = 255 * ease((1 - d) * 1.35 + (n - .5) * 1.5 * Math.min(1, d * 2)) * (1 - ease((d - .82) / .18));
    }
    g.putImageData(im, k * 128, 0);
  }
  const cell = (k, draw) => { g.save(); g.translate(k % 4 * 128 + 64, (k >> 2) * 128 + 64); draw(); g.restore(); };
  const glow = (stops, rx, ry) => {
    g.scale(rx, ry); const h = g.createRadialGradient(0, 0, 0, 0, 0, 1); stops.forEach(([p, a]) => h.addColorStop(p, `rgba(255,255,255,${a})`));
    g.fillStyle = h; g.beginPath(); g.arc(0, 0, 1, 0, 7); g.fill();
  };
  cell(CELL.dot, () => glow([[0, 1], [.25, .72], [.5, .32], [.75, .08], [1, 0]], 60, 60));
  cell(CELL.spark, () => { glow([[0, 1], [.3, .85], [1, 0]], 61, 7); });
  const poly = (pts, fill) => { g.beginPath(); pts.forEach(([x, y], i) => g[i ? 'lineTo' : 'moveTo'](x, y)); g.closePath(); g.fillStyle = fill; g.fill(); };
  const lump = (n, a, b) => Array.from({ length: n }, (_, i) => {
    const t = (i + r() * .6) / n * 2 * PI, d = mix(a, b, r()); return [Math.cos(t) * d, Math.sin(t) * d];
  });
  [CELL.chip, CELL.chip2].forEach(k => cell(k, () => {      // a bit of flagstone: lit top, dark flank
    const p = lump(6 + k % 2, 34, 50); poly(p.map(([x, y]) => [x + 4, y + 7]), '#777'); poly(p, '#ddd'); poly(p.map(([x, y]) => [x * .72 - 5, y * .66 - 6]), '#fff');
  }));
  [CELL.scrap, CELL.scrap2].forEach(k => cell(k, () => {      // a torn bit of demon
    const p = lump(9, 16, 54); poly(p, '#fff'); g.globalCompositeOperation = 'source-atop'; poly(p.map(([x, y]) => [x * .8 + 9, y * .8 + 11]), '#a9a9a9');
  }));
  cell(CELL.coin, () => {
    const disc = (d, a, b) => {
      const h = g.createLinearGradient(-d * .7, -d, d * .7, d); h.addColorStop(0, a); h.addColorStop(1, b); g.fillStyle = h; g.beginPath();
      g.arc(0, 0, d, 0, 7); g.fill();
    };
    disc(56, '#ffe9a6', '#8a5313'); disc(46, '#a86a1c', '#ffd873'); disc(42, '#ffd566', '#c98824');
    g.fillStyle = '#8f5a16'; [[-17, -17], [17, 17], [0, 0]].forEach(([x, y]) => { g.beginPath(); g.arc(x, y, 8, 0, 7); g.fill(); });
  });
  cell(CELL.star, () => {
    g.save(); glow([[0, .9], [.3, .25], [1, 0]], 26, 26); g.restore();
    for (let i = 0; i < 4; i++) { g.save(); g.rotate(i * PI / 4); glow([[0, 1], [.35, .5], [1, 0]], i % 2 ? 34 : 60, 3.2); g.restore(); }
  });
  cell(CELL.band, () => {
    const h = g.createLinearGradient(0, -60, 0, 60);
    [[0, 0], [.3, .35], [.5, 1], [.7, .35], [1, 0]].forEach(([p, a]) => h.addColorStop(p, `rgba(255,255,255,${a})`)); g.fillStyle = h;
    g.fillRect(-64, -60, 128, 120);
  });
  return c;
}

function paintCracks() {      // hairlines from under the die: stone breaks in straight runs and sharp kinks
  const c = document.createElement('canvas'), g = c.getContext('2d'), r = seeded(12), lines = [];
  c.width = c.height = 512;
  const run = (x, y, a, len, wide, deep) => {
    const p = [[x, y]], n = Math.max(2, Math.round(len / 38)); let bend = r() < .5 ? 1 : -1;
    for (let i = 0; i < n; i++) {
      const s = len / n * (.55 + r() * .9), b = a + bend * (.12 + r() * .5); bend = r() < .8 ? -bend : bend;
      x += Math.cos(b) * s; y += Math.sin(b) * s; p.push([x, y]);
      if (deep && i < n - 1 && r() < .5) run(x, y, a - bend * (.5 + r() * .5), len * (1 - (i + 1) / n) * (.4 + r() * .4), wide * (1 - i / n) * .7, deep - 1);
    }
    lines.push([p, wide]);
    return p;
  };
  const from = (a, d) => [256 + Math.cos(a) * d, 256 + Math.sin(a) * d], N = 10;
  const spokes = Array.from({ length: N }, (_, i) => {
    const a = (i + r() * .6) / N * 2 * PI; return run(...from(a, 5 + r() * 14), a, (i % 3 ? 125 : 190) + r() * 45, 3.6, 2);
  });
  spokes.forEach((p, i) => {      // plates come loose between them
    const q = spokes[(i + 1) % N];
    if (r() < .55) lines.push([[p[1], [(p[1][0] + q[1][0]) / 2 + r() * 14 - 7, (p[1][1] + q[1][1]) / 2 + r() * 14 - 7], q[1]], 1.8]);
  });
  const draw = (dx, style, wide, more) => lines.forEach(([p, w]) => {
    g.fillStyle = style; g.beginPath();      // each one a sliver, from its full width to a point
    const side = s => p.map(([x, y], i) => {
      const a = p[Math.max(0, i - 1)], b = p[Math.min(p.length - 1, i + 1)], d = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1,
        h = s * ((w * wide * (1 - i / p.length) + .5) / 2 + more);
      return [x + dx - (b[1] - a[1]) / d * h, y + dx + (b[0] - a[0]) / d * h];
    });
    [...side(1), ...side(-1).reverse()].forEach(([x, y], i) => g[i ? 'lineTo' : 'moveTo'](x, y)); g.closePath(); g.fill();
  });
  draw(1.5, 'rgba(255,226,190,.17)', .8, .1); draw(0, 'rgba(3,2,5,.13)', 1, 2.6); draw(0, 'rgba(3,2,5,.95)', 1, .1);      // the far lip catches a little of the lamp
  return c;
}

// ---------------------------------------------------------------- sound: nothing is loaded, everything is struck here

function ears() {
  let ac = null, out = null, hiss = null, live = false;
  const last = {};
  const open = () => {
    const A = window.AudioContext || window.webkitAudioContext;
    if (!A) return;
    ac = new A(); out = ac.createGain(); out.gain.value = .55;
    const lid = ac.createDynamicsCompressor(); lid.threshold.value = -16; lid.ratio.value = 5; lid.attack.value = .002; lid.release.value = .12;
    out.connect(lid); lid.connect(ac.destination);
    hiss = ac.createBuffer(1, ac.sampleRate >> 1, ac.sampleRate);
    const d = hiss.getChannelData(0); for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  };
  const may = (name, gap) => {
    const t = performance.now(); if (!live || !ac || document.hidden || t - (last[name] || -1e9) < gap) return false;
    last[name] = t; return true;
  };
  const send = (node, gain, len, side, rise) => {
    const g = ac.createGain(), t = ac.currentTime; node.connect(g);
    g.gain.setValueAtTime(rise ? .0001 : gain, t); if (rise) g.gain.exponentialRampToValueAtTime(gain, t + rise);
    g.gain.exponentialRampToValueAtTime(.0001, t + len);
    if (ac.createStereoPanner && side) { const p = ac.createStereoPanner(); p.pan.value = clamp(side, -.8, .8); g.connect(p); p.connect(out); } else g.connect(out);
  };
  const tone = (from, to, len, gain, side) => {
    const o = ac.createOscillator(), t = ac.currentTime; o.frequency.setValueAtTime(from, t);
    o.frequency.exponentialRampToValueAtTime(to, t + len * .8); send(o, gain, len, side); o.start(t); o.stop(t + len + .02);
  };
  const rush = (from, to, q, len, gain, side, rise) => {
    const s = ac.createBufferSource(), f = ac.createBiquadFilter(), t = ac.currentTime; s.buffer = hiss; s.loop = true; s.playbackRate.value = rnd(.85, 1.15);
    f.type = 'bandpass'; f.Q.value = q; f.frequency.setValueAtTime(from, t); f.frequency.exponentialRampToValueAtTime(to, t + len);
    s.connect(f); send(f, gain, len, side, rise); s.start(t, Math.random() * .3); s.stop(t + len + .02);
  };
  const VOICE = {      // what each stuff rings with: Hz, seconds, loudness; click: where the knock itself lies
    wood: { click: 1500, rings: [[640, .070, .5], [1130, .045, .34], [2050, .022, .2]] },
    bone: { click: 2700, rings: [[980, .048, .42], [1890, .030, .32], [3320, .016, .2]] },
    iron: { click: 3300, rings: [[720, .13, .3], [1610, .17, .2], [2970, .12, .13]] },
    stone: { click: 2300, rings: [[830, .036, .42], [1720, .026, .34], [3900, .014, .24]] },
  };
  return {
    get on() { return live; },
    set on(v) {
      live = !!v;
      if (live && !ac) open();
      if (ac) { const p = live ? ac.resume() : ac.suspend(); if (p && p.catch) p.catch(() => {}); }
    },
    clack(hard, voice, side) {      // a corner on the flagstones
      if (!may('clack', 46)) return;
      const k = clamp(hard, .06, 1), up = rnd(.93, 1.09), { click, rings } = VOICE[voice] || VOICE.stone;
      rings.forEach(([f, len, g]) => tone(f * up * 1.12, f * up, len * (1 + k), g * k * .62, side));
      rush(click * up, click * .4, .9, .018 + .018 * k, .6 * k, side); tone(210 * up, 120, .06, .36 * k, side);
    },
    thud(hard, side) {
      if (!may('thud', 90)) return; const k = clamp(hard, .1, 1); tone(118, 41, .2 + .16 * k, .95 * k, side); tone(74, 36, .3 * k + .1, .5 * k, side);
      rush(420, 90, .7, .13 + .1 * k, .8 * k, side);
    },
    squelch(big, side) {
      if (!may('squelch', 38)) return; const u = rnd(.8, 1.25) * (big ? .6 : 1); rush(1150 * u, 230 * u, 3.2, .13 + (big ? .1 : 0), .85, side, .012);
      rush(420 * u, 860 * u, 5, .09, .4, side, .03); tone(270 * u, 78 * u, .11, .42, side);
    },
    knock(side) { if (!may('knock', 80)) return; tone(196, 150, .16, .6, side); tone(523, 498, .22, .16, side); rush(900, 300, 1, .07, .7, side); },
    coin(side) { if (!may('coin', 70)) return; const u = rnd(.94, 1.1); tone(2793 * u, 2790 * u, .16, .05, side); tone(4186 * u, 4180 * u, .22, .035, side); },
    creak(k, side) { if (!may('creak', 85)) return; rush(300 + 420 * k, 260 + 380 * k, 14, .05, .25, side, .008); },
    close() { live = false; if (ac) { const p = ac.close(); if (p && p.catch) p.catch(() => {}); } ac = null; },
  };
}

// ---------------------------------------------------------------- the table

function start(o) {
  const { canvas, handle } = o, on = o.on || {}, base = o.base || '';
  const opts = { alpha: true, premultipliedAlpha: true, antialias: false, depth: false, stencil: false };
  let gl = null;
  try { gl = canvas.getContext('webgl', opts) || canvas.getContext('experimental-webgl', opts); } catch (e) { /* the same as none */ }
  if (!gl) return null;

  const sfx = ears(), tidy = [];      // tidy: what stop() has to undo
  const listen = (el, type, f, opt) => { el.addEventListener(type, f, opt); tidy.push(() => el.removeEventListener(type, f, opt)); };
  const tell = (name, ...a) => { if (on[name]) try { on[name](...a); } catch (e) { setTimeout(() => { throw e; }); } };      // the page's slip must not stop the die

  let dead = false, lost = false, ready = false, still = false;
  let vw = 1, vh = 1, dpr = 1, edge = 96, docW = 1, docH = 1, sx = 0, sy = 0, clock = 0;
  // the canvas: how much of a view it reaches beyond it on either side, how tall that makes it, and where on the page it lies
  const air = +o.air || 0; let ch = 1, oy = 0;
  let stops = [], packs = [], walls = [], gates = [], near = [];
  let goal = -1, killed = 0, combo = 0, lastRing = 0;
  const side = x => ((x - sx) / vw - .5) * 1.5;

  const die = {
    mode: 'none',                    // none, throw, shot, rock (the last wobble), rest
    x: 0, y: 0, z: 0, vz: 0,         // the floor under its centre in document px; the hop above it
    a: 0, v: 0, t: 0, s: POSES[1][0],      // heading, speed, angle rolled since it lay flat, and how it lay then
    fix: null, slip: null,           // a turn and a step left over from the last change of plan, hidden in the hop
    at: null, skin: null, power: 1, flicks: 0, over: [],      // over: the walls it may roll over just now
    up: 0, upV: 0, blow: 0, blowV: 0, bx: 1, bw: 0,      // two springs: squash from above, squash along a blow
    dust: 0, swap: null, puffed: true, flash: 0, jolt: 0, past: [],
  };
  const pull = { on: false, keys: false, id: -1, x0: 0, y0: 0, dx: 0, dy: 0, a: 0, k: 0, lean: 0, sit: 1 };

  // ------------------------------------------------ pictures

  const pictures = {};      // url -> promise of an image
  const fetchPicture = src => pictures[src] || (pictures[src] = new Promise((yes, no) => {
    const get = more => {      // on a train a request may drop: it gets two more chances
      const im = new Image(); im.decoding = 'async'; im.onload = () => yes(im);
      im.onerror = () => { if (more && !dead) setTimeout(get, 900 / more, more - 1); else no(new Error('no picture ' + src)); }; im.src = base + src;
    };
    get(2);
  }));
  const skins = {}, sheets = {};      // name -> { images, textures }

  // At the size it is drawn, once and well: then no mip chain is needed, and no seam appears between the faces.
  function resample(im, w, h) {
    let src = im, sw = im.naturalWidth || im.width, sh = im.naturalHeight || im.height;
    while (sw > w) {
      const tw = Math.max(w, Math.ceil(sw / 2)), th = Math.max(h, Math.ceil(sh / 2)), c = document.createElement('canvas'), g = c.getContext('2d');
      c.width = tw; c.height = th; g.imageSmoothingQuality = 'high'; g.drawImage(src, 0, 0, tw, th); src = c; sw = tw; sh = th;
    }
    return src;
  }
  function texture(src, upside, mips) {
    const t = gl.createTexture(), P = gl.TEXTURE_2D;
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(P, t); bound.name = null;
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, !!upside && !src.length); gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, !upside);
    gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
    if (src.length) gl.texImage2D(P, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(src));
    else gl.texImage2D(P, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, src);
    if (mips) gl.generateMipmap(P);
    gl.texParameteri(P, gl.TEXTURE_MIN_FILTER, mips ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR); gl.texParameteri(P, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(P, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(P, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return t;
  }
  const PARTS = ['map', 'nrm', 'gls', 'glow'];
  function upload(it) {      // to the card, at the present size of the die
    if (lost || dead) return;
    (it.tex || []).forEach(t => gl.deleteTexture(t));
    if (it.skin) {
      const f = Math.min(256, Math.ceil(edge * dpr * 1.12)), g = Math.round((it.skin.gloss || .6) * 255);
      it.tex = it.images.map((im, i) => im ? texture(resample(im, f * 3, f * 2), true) : texture(i === 1 ? [128, 128, 255, 255] : [0, g, 0, 255], true));
    } else {
      const k = it.kind, f = Math.min(k.cell, Math.ceil(edge * dpr * k.size * 1.05));
      it.tex = [texture(resample(it.images[0], f * k.cols, f * k.rows), false)];
    }
    it.scale = edge * dpr;
  }
  function getSkin(name) {
    if (skins[name]) return skins[name].wait;
    const skin = SKINS[name] || PLAIN, it = skins[name] = { skin, images: null, tex: null };
    return it.wait = Promise.all(PARTS.map(p => skin.plain && (p === 'nrm' || p === 'gls') ? null : fetchPicture(`die/${name}_${p}.webp`))).then(im => {
      if (dead) return; it.images = im; upload(it);
    });
  }
  function getSheet(name) {
    if (sheets[name]) return;
    const it = sheets[name] = { kind: KINDS[name], images: null, tex: null };
    fetchPicture(`mobs/${it.kind.sheet || name}.webp`).then(im => {      // a pack without a picture stays at home
      if (dead) return; it.images = [im]; upload(it); late(name); wake();
    }, () => { packs = packs.filter(p => p.name !== name); });
  }
  const wearing = name => skins[name] && skins[name].tex;

  // ------------------------------------------------ the card

  const QUADS = 1500, FLOATS = 12, data = new Float32Array(QUADS * 4 * FLOATS);
  let programs = null, buffer = null, atlas = null, cracks = null, nq = 0, painted = null;
  const bound = { name: null, tex: null };
  function build() {
    const make = frag => {
      const p = gl.createProgram();
      [[gl.VERTEX_SHADER, VERT], [gl.FRAGMENT_SHADER, frag]].forEach(([type, src]) => {
        const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s);
        gl.attachShader(p, s); gl.deleteShader(s);
      });
      ['a_pos', 'a_uv', 'a_col', 'a_fx'].forEach((n, i) => gl.bindAttribLocation(p, i, n));
      gl.linkProgram(p);
      return { program: p };
    };
    programs = { sprite: make(SPRITE), mob: make(MOB), shape: make(SHAPE), floor: make(FLOOR), die: make(DIE) };
    buffer = [gl.createBuffer(), gl.createBuffer()];
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer[0]); gl.bufferData(gl.ARRAY_BUFFER, data.byteLength, gl.DYNAMIC_DRAW);
    const ix = new Uint16Array(QUADS * 6);
    for (let i = 0, j = 0; i < QUADS * 4; i += 4) { ix[j++] = i; ix[j++] = i + 1; ix[j++] = i + 2; ix[j++] = i; ix[j++] = i + 2; ix[j++] = i + 3; }
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, buffer[1]); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, ix, gl.STATIC_DRAW);
    [[0, 2, 0], [1, 2, 2], [2, 4, 4], [3, 4, 8]].forEach(([i, n, at]) => {
      gl.enableVertexAttribArray(i); gl.vertexAttribPointer(i, n, gl.FLOAT, false, FLOATS * 4, at * 4);
    });
    gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA); gl.disable(gl.DEPTH_TEST); gl.disable(gl.CULL_FACE);
    painted = painted || [paintAtlas(), paintCracks()];
    atlas = texture(painted[0], false, true); cracks = texture(painted[1], false, true);
    [...Object.values(skins), ...Object.values(sheets)].forEach(it => { it.tex = null; if (it.images) upload(it); });
  }
  /* Asking a program anything before the card has made it stops the page for a second or more. So nobody asks: this looks in
     from time to time, and once they are all there it takes down where their numbers go. */
  const par = gl.getExtension('KHR_parallel_shader_compile'); let made = false;
  function linked(now) {
    if (made) return true; const all = Object.values(programs);
    if (!now && par && !gl.isContextLost() && !all.every(u => gl.getProgramParameter(u.program, par.COMPLETION_STATUS_KHR))) return false;
    all.forEach(u => {
      const p = u.program; if (!gl.getProgramParameter(p, gl.LINK_STATUS) && !gl.isContextLost()) throw new Error(gl.getProgramInfoLog(p));
      for (let i = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS) - 1; i >= 0; i--) { const n = gl.getActiveUniform(p, i).name; u[n] = gl.getUniformLocation(p, n); }
    });
    return made = true;
  }
  function flush() {
    if (!nq) return;
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, data.subarray(0, nq * 4 * FLOATS)); gl.drawElements(gl.TRIANGLES, nq * 6, gl.UNSIGNED_SHORT, 0); nq = 0;
  }
  function use(name, tex) {
    const u = programs[name]; if (bound.name === name && bound.tex === tex) return u;
    flush(); gl.useProgram(u.program); gl.uniform2f(u.u_view, 2 / vw, -2 / ch);
    if (u.u_px) gl.uniform1f(u.u_px, 1 / (edge * dpr));
    if (tex) { gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, tex); }
    bound.name = name; bound.tex = tex;
    return u;
  }
  function vertex(x, y, u, v, r, g, b, a, p, q, s, t) {
    const i = vertex.i; data[i] = x; data[i + 1] = y; data[i + 2] = u; data[i + 3] = v; data[i + 4] = r; data[i + 5] = g; data[i + 6] = b;
    data[i + 7] = a; data[i + 8] = p; data[i + 9] = q; data[i + 10] = s; data[i + 11] = t; vertex.i += FLOATS;
  }
  const CORNERS = [[-1, -1], [1, -1], [1, 1], [-1, 1]];      // of a quad, in the order in which it is wound
  const quad = () => { if (nq >= QUADS) flush(); vertex.i = nq++ * 4 * FLOATS; };
  // a picture from the atlas: centre, half sizes, turn; add: 0 paint, 1 light
  function sprite(k, x, y, hw, hh, rot, r, g, b, a, add) {
    use('sprite', atlas); quad();
    const c = Math.cos(rot), s = Math.sin(rot), u = (k % 4 + .02) / 4, v = ((k >> 2) + .02) / 4, d = .24, al = a * (1 - (add || 0));
    r *= a; g *= a; b *= a;
    vertex(x - c * hw + s * hh, y - s * hw - c * hh, u, v, r, g, b, al, 0, 0, 0, 0);
    vertex(x + c * hw + s * hh, y + s * hw - c * hh, u + d, v, r, g, b, al, 0, 0, 0, 0);
    vertex(x + c * hw - s * hh, y + s * hw + c * hh, u + d, v + d, r, g, b, al, 0, 0, 0, 0);
    vertex(x - c * hw - s * hh, y - s * hw + c * hh, u, v + d, r, g, b, al, 0, 0, 0, 0);
  }
  // a figure lying on the floor: x, y the page point it is measured from, a its heading, the rest in edges
  function figure(x, y, a, x0, x1, half, col, alpha, add, kind, p, q, s) {
    use('shape'); quad();
    const c = Math.cos(a) * edge, n = Math.sin(a) * edge, m = 2 / (edge * dpr), r = col[0] * alpha, g = col[1] * alpha, b = col[2] * alpha, al = alpha * (1 - add);
    x0 -= m; x1 += m; half += m;
    CORNERS.forEach(([i, j]) => {
      const l = i < 0 ? x0 : x1, w = j * half; vertex(x + l * c - w * n, y + (l * n + w * c) * S, l, w, r, g, b, al, kind, p, q, s || 0);
    });
  }
  const ring = (x, y, r, w, col, a, add) => figure(x, y, 0, -r - w, r + w, r + w, col, a, add, 0, r, w / 2);

  // ------------------------------------------------ where things are

  const pen = document.createElement('canvas').getContext('2d');
  function colour(c) {      // any CSS colour, or [r, g, b] of 0..1
    if (Array.isArray(c)) return c.slice(0, 3);
    pen.fillStyle = '#ffb27a'; if (c) pen.fillStyle = c;
    const s = String(pen.fillStyle),
      n = s[0] === '#' ? [1, 3, 5].map(i => parseInt(s.slice(i, i + 2), 16)) : (s.match(/[\d.]+/g) || [255, 178, 122]).slice(0, 3).map(Number);
    return n.map(v => v / 255);
  }
  function boxOf(el) {
    const r = el && el.getClientRects && el.getClientRects().length ? el.getBoundingClientRect() : null;
    return r && { l: r.left + sx, t: r.top + sy, r: r.right + sx, b: r.bottom + sy };
  }
  function homes(p) {      // loosely: each takes the emptiest of a dozen places, and always the same ones
    const r = seeded(p.seed), k = p.k, b = p.box, done = [];
    const mx = Math.min((b.r - b.l) / 2, k.r * edge), low = Math.min((b.b - b.t) * .6, (k.feet - k.mid) * k.size * edge);
    if (k.ranks) return ranks(p, r, mx, low);
    p.mobs.forEach((m, i) => {
      let best = -1;
      for (let j = 0; j < 14; j++) {
        const x = mix(b.l + mx, b.r - mx, p.mobs.length === 1 ? .5 : r()), y = mix(b.t + low, b.b, p.mobs.length === 1 ? .55 : r());
        const d = i ? Math.min(...done.map(q => Math.hypot(q[0] - x, (q[1] - y) / S))) : r();
        if (d > best) { best = d; m.hx = x; m.hy = y; }
      }
      done.push([m.hx, m.hy]);
      if (!m.state) { m.x = m.hx; m.y = m.hy; }
    });
  }
  function ranks(p, r, mx, low) {      // an army: companies a few files wide, with lanes between them
    const b = p.box, n = p.mobs.length, wide = b.r - b.l - 2 * mx, deep = b.b - b.t - low, ideal = Math.sqrt(n * deep / S / wide);
    const share = f => [4, 5, 3, 6].find(q => f > q && f % q === 0) || f; let rows = 1, best = 9;
    for (let q = 1; q <= n; q++) {      // full ranks and files that can be shared out are worth some elbow room
      const d = Math.abs(Math.log(q / ideal)) + (n % q ? .3 : 0) + (share(Math.ceil(n / q)) < Math.ceil(n / q) ? 0 : .3); if (d < best) { best = d; rows = q; }
    }
    const files = Math.ceil(n / rows), by = share(files), gap = wide / Math.max(1, files - 1 + (Math.ceil(files / by) - 1) * .9);
    p.mobs.forEach((m, i) => {
      const f = i % files, c = f / by | 0;
      m.hx = b.l + mx + (f + c * .9 + (r() - .5) * .22) * gap; m.hy = b.t + low + ((i / files | 0) + .5 + (r() - .5) * .22) / rows * deep;
      m.looks = c % 2 && p.k.twin || p.k.looks;
      const row = i / files | 0, lamps = p.k.torch;
      m.lamp = lamps && (row + c * 2) % 3 === 1 && f % by === (c * 7 + row * 5 >> 1) % by ? lamps[(c + row) % lamps.length] : null; if (m.lamp) m.looks = [[0, m.lamp[0], 56, 4]];
      if (!m.state) { m.x = m.hx; m.y = m.hy; }
    });
  }
  function survey() {      // what lies where on the page just now
    stops = (o.stops || []).map(s => {
      const b = boxOf(s.el), skin = s.skin || 'wood';
      return {
        ok: !!b, x: b ? (b.l + b.r) / 2 : 0, y: b ? (b.t + b.b) / 2 : 0, face: clamp(s.face | 0, 1, 6), skin, pips: s.pips && s.pips.map(colour),
        tint: colour(s.tint || (SKINS[skin] || PLAIN).tint)
      };
    });
    // walls, as the floor point of the die feels them; it is tall, so from below its head arrives first
    const R = RAD * edge, felt = (l, r, t, b, stone) => ({ l: l - R, r: r + R, t: t - R * S, b: b + C * edge + R * S, stone });
    walls = [].concat(o.walls || []).map(boxOf).filter(Boolean).map(b => felt(b.l, b.r, b.t, b.b)).concat([].concat(o.solid || []).map(boxOf).filter(Boolean).map(b => felt(b.l, b.r, b.t, b.b, true)));
    // a gate is a wall right across the page with an opening in its middle, as wide as in the picture; its lowest tenth is only rubble
    gates = (o.gates || []).map(g => boxOf(g.el)).filter(Boolean).map(b => ({ x: (b.l + b.r) / 2, o: (b.r - b.l) * .057, t: b.t, b: mix(b.t, b.b, .9) }));
    gates.forEach(g => walls.push(felt(-1e5, g.x - g.o, g.t, g.b, true), felt(g.x + g.o, 1e5, g.t, g.b, true)));
    packs.forEach(p => {
      const b = p.box = boxOf(p.el), as = b && [b.l, b.t, b.r, b.b, edge].join();
      if (b && p.as !== as) { p.as = as; homes(p); }
    });
  }
  function relayout() {
    if (dead) return;
    sx = window.scrollX; sy = window.scrollY;
    const root = document.documentElement, old = stops[goal], was = edge, oldW = docW;
    measure(); docW = root.clientWidth; docH = Math.max(root.scrollHeight, vh);
    edge = clamp(+(typeof o.die === 'function' ? o.die() : o.die) || 96, 16, 400); survey();
    // the handle: a little more than the die, and never too small for a thumb
    const w = Math.max(48, Math.round(edge * 1.16)), h = Math.max(48, Math.round(edge * (S + C) * 1.06));
    if (hand.w !== w || hand.h !== h) { handle.style.width = w + 'px'; handle.style.height = h + 'px'; hand.w = w; hand.h = h; }
    const b = handle.getBoundingClientRect(); hand.x = b.left + sx - hand.tx; hand.y = b.top + sy - hand.ty;
    if (ready) [...Object.values(skins), ...Object.values(sheets)].forEach(it => { if (it.images && Math.abs(edge * dpr / it.scale - 1) > .08) upload(it); });
    // the die stays where it lies on the page, whatever the page did
    const now = stops[goal];
    if (die.mode === 'rest' || die.mode === 'rock') {
      if (die.at !== null && now && now.ok) { die.x = now.x; die.y = now.y + C * edge / 2; }
      else if (old && now) { die.x = clamp(die.x * docW / oldW, RAD * edge, docW - RAD * edge); die.y += now.y - old.y + C * (edge - was) / 2; }
      die.ax = die.x; die.ay = die.y;
    } else if (die.mode === 'throw' && old && now && (Math.abs(now.x - old.x) > .5 || Math.abs(now.y - old.y) > .5 || was !== edge)) toss(goal);
    else if (die.mode === 'shot' && old && now) { die.x = clamp(die.x * docW / oldW, RAD * edge, docW - RAD * edge); die.y += now.y - old.y; }
    if ((docW !== oldW || was !== edge) && die.mode !== 'none' && die.mode !== 'throw' && now && now.ok && !inView(die.x, die.y, 0) && inView(now.x, now.y + C * edge / 2, 0)) place(goal);
    wake();
  }
  function measure() {
    const w = canvas.clientWidth || window.innerWidth, h = canvas.clientHeight || window.innerHeight, d = Math.min(2, window.devicePixelRatio || 1);
    vh = air ? window.innerHeight : h;
    if (w === vw && h === ch && d === dpr && canvas.width === Math.round(w * d)) return false;
    vw = w; ch = h; dpr = d; canvas.width = Math.round(w * d); canvas.height = Math.round(h * d); bound.name = null;
    return true;
  }
  /* A page is scrolled by the browser before any script hears of it, and a canvas nailed to the window would let the die slip
     over the floor for a frame or two. So the canvas lies on the page and is only carried after the reader. */
  function carry() {
    if (!air) { oy = sy; return; }
    const d = window.devicePixelRatio || 1, y = Math.round(clamp(sy - (ch - vh) / 2, 0, Math.max(0, docH - ch)) * d) / d;
    if (y !== oy) { oy = y; canvas.style.transform = `translateY(${y}px)`; }
  }
  const hand = { x: 0, y: 0, tx: 0, ty: 0, w: 0, h: 0, shown: null };
  function placeHandle(high) {
    const show = die.mode !== 'none';
    if (hand.shown !== show) { hand.shown = show; handle.style.visibility = show ? 'visible' : 'hidden'; }
    if (!show) return;
    // held inside the page, or a die off its edge would give the page a scrollbar
    const x = clamp(die.x - hand.w / 2, 0, Math.max(0, docW - hand.w)), y = clamp(die.y - high * C * edge - hand.h / 2, 0, Math.max(0, docH - hand.h));
    const tx = Math.round((x - hand.x) * 10) / 10, ty = Math.round((y - hand.y) * 10) / 10;
    if (tx !== hand.tx || ty !== hand.ty) { hand.tx = tx; hand.ty = ty; handle.style.transform = `translate(${tx}px,${ty}px)`; }
  }
  const inView = (x, y, m) => {
    m = (m === undefined ? .7 : m) * edge; const v = y - C * edge / 2 - sy; return x - sx > -m && x - sx < vw + m && v > -m && v < vh + m;
  };

  // ------------------------------------------------ bits that fly

  const bits = [], marks = [];
  // x, y: floor point in document px; z in edges; speeds in edges/s
  function bit(k, x, y, z, vx, vd, vz, size, life, col, more) {
    if (bits.length > 520) return;
    bits.push(Object.assign({
      k, x, y, z, vx, vw: vd, vz, size, life, col, t: 0, rot: rnd(0, 6.3), spin: rnd(-3, 3), a: 1, add: 0, g: 0, drag: 0, grow: 0
    }, more));
  }
  const DUST = [.50, .43, .36], GOLD = [1, .74, .30], BONE = [.96, .90, .78], EMBER = [1, .48, .16];
  function dust(x, y, n, wide, fast, size, a, dx, dw) {
    for (let i = 0; i < n; i++) {
      const t = (i + rnd(-.4, .4)) / n * 2 * PI, c = Math.cos(t), s = Math.sin(t), v = rnd(.6, 1.2) * fast;
      bit(CELL.puff + (i & 1), x + c * wide * edge, y + s * wide * edge * S, rnd(0, .12), c * v + (dx || 0), s * v + (dw || 0), rnd(.1, .7),
        size * rnd(.7, 1.3), rnd(.45, .85), DUST, { a: a * rnd(.6, 1), drag: 4.5, grow: 1.5, spin: rnd(-1.2, 1.2), soft: true });
    }
  }
  function sparks(x, y, z, n, dx, dw, fast, col) {
    for (let i = 0; i < n; i++) {
      const t = Math.atan2(dw, dx) + rnd(-1, 1) * (dx || dw ? .9 : PI), v = rnd(.35, 1) * fast;
      bit(CELL.spark, x, y, z, Math.cos(t) * v, Math.sin(t) * v, rnd(1, 7), rnd(.10, .24), rnd(.14, .34), col || BONE,
        { add: .85, g: 20, drag: 2.5, streak: true });
    }
  }
  function chips(x, y, n, fast) {
    for (let i = 0; i < n; i++) {
      const t = rnd(0, 2 * PI), v = rnd(.3, 1) * fast;
      bit(rnd(0, 1) < .5 ? CELL.chip : CELL.chip2, x + Math.cos(t) * edge * .4, y + Math.sin(t) * edge * .33, .05, Math.cos(t) * v, Math.sin(t) * v,
        rnd(3, 9), rnd(.035, .10), rnd(.6, 1.1), [.20, .17, .16], { g: GRAVITY * .8, drag: .6, spin: rnd(-14, 14), lies: true });
    }
  }
  function scraps(x, y, z, n, dx, dw, fast) {
    for (let i = 0; i < n; i++) {
      const t = rnd(0, 2 * PI), v = rnd(.2, 1) * fast, c = rnd(.6, 1.15);
      bit(rnd(0, 1) < .5 ? CELL.scrap : CELL.scrap2, x, y, z * rnd(.4, 1.3), Math.cos(t) * v + dx, Math.sin(t) * v + dw, rnd(1.5, 8), rnd(.045, .13),
        rnd(.55, 1.15), [.44 * c, .05 * c, .06 * c], { g: 34, drag: 1.6, spin: rnd(-9, 9), flap: rnd(8, 17), lies: true });
    }
  }
  function coins(x, y, z, n, dx, dw) {
    for (let i = 0; i < n; i++) bit(CELL.coin, x, y, z, rnd(-2.4, 2.4) + dx, rnd(-2.4, 2.4) + dw, rnd(8, 12), rnd(.085, .105), rnd(1, 1.35),
      [1, 1, 1], { g: GRAVITY * .75, drag: .8, spin: 0, rot: rnd(-.3, .3), flap: rnd(11, 19), lies: true, bounce: .46, coin: true });
  }
  function mark(kind, x, y, life, more) { marks.push(Object.assign({ kind, x, y, t: 0, life }, more)); }

  // ------------------------------------------------ monsters

  packs = (o.packs || []).filter(p => KINDS[p.kind]).map((p, i) => ({
    el: p.el, name: p.kind, k: KINDS[p.kind], stop: p.stop, seed: 101 + i * 977, box: null,
    mobs: Array.from({ length: clamp(p.n | 0 || 1, 1, 240) }, (_, j) => ({
      k: KINDS[p.kind], looks: KINDS[p.kind].looks, name: p.kind, state: 0, x: 0, y: 0, hx: 0, hy: 0, z: 0, vz: 0, vx: 0, vw: 0, rot: 0, spin: 0, t: 0, life: 1,
      hp: KINDS[p.kind].hp, phase: j * 2.399 + i, view: 0, left: true, spun: 1, fl: 0, fx: 0, fw: 0, flash: 0, fuse: 0, big: rndSize(j + i * 7)
    })),
  }));
  function rndSize(n) { return .92 + seeded(n + 5)() * .17; }

  function flinch(m, dx, dw, k) { if (m.state || m.fl > .4) return; const d = Math.hypot(dx, dw) || 1; m.fl = k || 1; m.fx = dx / d; m.fw = dw / d; }
  let only = null;      // the few whom the opening throw may fell
  // dx, dw: unit vector of the blow on the floor
  function fell(m, dx, dw, speed, power) {
    if (m.state) return; if (only && !only.includes(m)) { m.fuse = 0; flinch(m, dx, dw, 1); return; }
    const k = m.k, big = k.hp > 1, s = clamp(speed * (.46 + .15 * power), 4, 30) * rnd(.85, 1.12) / (big ? 1.9 : 1);
    const part = Math.min(1, k.r / .33);      // the small ones come in crowds: each bursts less
    Object.assign(m, {
      state: 1, t: 0, life: big ? 1.05 : rnd(.62, .84), vx: dx * s, vw: dw * s, vz: (3.4 + power * 1.15) * rnd(.85, 1.2) * (big ? .7 : 1),
      spin: (dx < 0 ? -1 : 1) * rnd(4, 9 + power) * (big ? .35 : 1), flash: 1, power, fuse: 0, fl: 0, part
    });
    const cz = (k.feet - k.mid) * k.size / C * .55, y = m.y;
    sparks(m.x, y, cz, Math.round((3 + power) * part), dx, dw, 13 + power * 2);
    scraps(m.x, y, cz, big ? 16 : Math.round((4 + (power >> 1)) * part), dx * s * .3, dw * s * .3, 5);
    coins(m.x, y, cz, big ? 5 : part < 1 ? +(rnd(0, 1) < part * part) : rnd(0, 1) < .45 ? 2 : 1, dx * s * .12, dw * s * .12);
    bit(CELL.star, m.x - dx * k.r * edge, y - dw * k.r * edge * S, cz, 0, 0, 0, (.34 + .07 * power) * part, .11, BONE, { add: 1, spin: 0, rot: rnd(0, 1) });
    if (power > 2 && clock - lastRing > .16) { lastRing = clock; mark('blow', m.x, y, .3, { size: k.r + .3 + .08 * power }); }      // one ring for a heap of them
    sfx.squelch(big, side(m.x));
    killed++; combo++;
    const px = m.x, py = y - (k.feet - k.mid) * k.size * edge;
    tell('hit', killed, px, py); if (combo > 1) tell('combo', combo, px, py);
    // those who stand close hear of it a moment later; for a high face it is the last they hear
    const wide = power > 3 ? .5 + (power - 3) * .42 : 0;
    near.forEach(n => {
      if (n.state || n === m) return;
      const ex = (n.x - m.x) / edge, ew = (n.y - m.y) / edge / S, d = Math.hypot(ex, ew);
      if (d < wide + n.k.r && n.k.hp === 1 && !n.fuse) {
        n.fuse = .03 + d * .05; n.fx = ex / d * .6 + dx * .5; n.fw = ew / d * .6 + dw * .5; n.hard = speed * .72; n.by = power - 1;
      }
      else if (d < 2.6) flinch(n, ex, ew, 1 - d * .2);
    });
  }
  function moveMob(m, dt) {      // true while it needs every frame
    if (m.flash > 0) m.flash = Math.max(0, m.flash - dt / .09);
    if (m.state === 1) {
      m.t += dt; m.vz -= 46 * dt; m.z += m.vz * dt; m.x += m.vx * dt * edge; m.y += m.vw * dt * edge * S; m.rot += m.spin * dt;
      if (m.z < 0) {
        m.z = 0; m.vx *= .6; m.vw *= .6; m.spin *= .45;
        if (m.vz < -4) { dust(m.x, m.y, Math.ceil(4 * m.part), .1, 1.6, .34, .3); m.vz *= -.36; } else m.vz = 0;
      }
      if (m.z < 1.1 && m.power > 1) near.forEach(n => {      // bodies are missiles too
        if (n.state || n === m) return;
        const ex = (n.x - m.x) / edge, ew = (n.y - m.y) / edge / S, d = Math.hypot(ex, ew) || 1, v = (m.vx * ex + m.vw * ew) / d;
        if (d < (n.k.r + m.k.r) * 1.12 && v > 3.4) {
          if (n.k.hp > 1) {
            flinch(n, ex, ew, .6); m.vx *= -.4; m.vw *= -.4;
          } else { fell(n, ex / d, ew / d, v * 1.1, Math.max(1, m.power - 1)); m.vx *= .62; m.vw *= .62; }
        }
      });
      const gone = (m.t / m.life - .5) * 2;
      if (gone > 0 && rnd(0, 1) < dt * (m.k.hp > 1 ? 60 : 26 * m.part)) scraps(m.x, m.y, m.z + .5, 1, m.vx * .3, m.vw * .3, 2.5);
      if (m.t > m.life) { m.state = 2; scraps(m.x, m.y, m.z + .35, m.k.hp > 1 ? 8 : Math.ceil(3 * m.part), m.vx * .2, m.vw * .2, 3); }
      return true;
    }
    if (m.state === 2) return false;
    let busy = false;
    if (m.going) {      // to its place, the last steps slower
      const x = m.hx - m.x, w = (m.hy - m.y) / S, far = Math.hypot(x, w), v = Math.min(1, dt * Math.min((m.k.hover ? 8 : 5) * edge, far * 4 + edge) / (far || 1));
      m.x += x * v; m.y += w * S * v; busy = true; if (far < 1.5) { m.x = m.hx; m.y = m.hy; m.going = false; }
    }
    if (m.fuse > 0) {
      m.fuse -= dt; busy = true; if (m.fuse <= 0) { const d = Math.hypot(m.fx, m.fw) || 1; fell(m, m.fx / d, m.fw / d, m.hard, m.by); return true; }
    }
    if (m.fl > 0) { m.fl = Math.max(0, m.fl - dt * 3.6); busy = true; }
    if (m.spun < 1) { m.spun = Math.min(1, m.spun + dt * 8); busy = true; }
    // it faces the die once that is near
    let look = 0, left = m.left; const dx = die.x - m.x, dw = (die.y - m.y) / S;
    if (die.mode !== 'none' && Math.hypot(dx, dw) < 5.5 * edge) {
      const a = Math.abs(Math.atan2(dx, dw)) * 180 / PI;
      look = Math.min(a < (m.view ? 24 : 32) ? 0 : a < (m.view === 2 ? 98 : 106) ? 1 : 2, m.looks.length - 1); if (look) left = dx < 0;
    }
    if (look !== m.view || left !== m.left) { m.view = look; m.left = left; m.spun = still ? 1 : 0; busy = true; }
    return busy;
  }

  // ------------------------------------------------ the die: pose and plans

  function pose() {      // as it stands now, before squash
    let m = mul(mul(yaw(die.a), pitch(die.t)), die.s);
    if (die.fix) m = mul(turn(die.fix[0], die.fix[1], die.fix[2], die.fix[3] * (1 - ease(die.fix[4] / die.fix[5]))), m);
    return m;
  }
  // Square up to heading a: the nearest pose that rolls over its edges that way. The difference goes into the hop.
  function align(a, hop) {
    const now = pose(), h = mul(yaw(-a), now);
    let k = 0; for (let i = 1; i < 3; i++) if (Math.abs(h[6 + i]) > Math.abs(h[6 + k])) k = i;
    const g = h[6 + k] < 0 ? -1 : 1, x = h[k] * g, y = h[3 + k] * g, n = Math.hypot(x, y);
    const m = n < 1e-6 ? h : mul(turn(y / n, -x / n, 0, Math.atan2(n, h[6 + k] * g)), h), j = (k + 1) % 3;
    let t = -Math.atan2(m[3 + j], m[j]) % QUARTER; if (t < 0) t += QUARTER; if (QUARTER - t < 1e-6) t = 0;
    die.a = a; die.t = t; die.s = mul(pitch(-t), m).map(Math.round);
    const left = axisOf(mul(now, flip(mul(mul(yaw(a), pitch(t)), die.s))));
    die.fix = left[3] > .002 ? [...left, 0, Math.max(.1, hop)] : null;
  }
  const hopFor = v => 2 * v / GRAVITY;
  const moving = () => die.mode === 'throw' || die.mode === 'shot' || die.mode === 'rock';

  // The way: one curve through the points, straight along the page at its end, so that the die can come to lie square.
  function wayOf(pts, a0, a1) {
    const n = pts.length - 1, out = [{ x: pts[0].x, w: pts[0].w, a: a0, s: 0 }];
    const dir = pts.map((p, i) => {
      const a = i === 0 ? a0 : i === n ? a1 : Math.atan2(pts[i + 1].w - pts[i - 1].w, pts[i + 1].x - pts[i - 1].x); return [Math.cos(a), Math.sin(a)];
    });
    for (let i = 0; i < n; i++) {
      const p = pts[i], q = pts[i + 1], c = Math.hypot(q.x - p.x, q.w - p.w) * .92, m = clamp(Math.ceil(c / edge * 9), 6, 260);
      for (let j = 1; j <= m; j++) {
        const t = j / m, t2 = t * t, t3 = t2 * t, h0 = 2 * t3 - 3 * t2 + 1, h1 = (t3 - 2 * t2 + t) * c, h2 = 3 * t2 - 2 * t3, h3 = (t3 - t2) * c,
          b = out[out.length - 1];
        const x = h0 * p.x + h1 * dir[i][0] + h2 * q.x + h3 * dir[i + 1][0], w = h0 * p.w + h1 * dir[i][1] + h2 * q.w + h3 * dir[i + 1][1];
        const d = Math.hypot(x - b.x, w - b.w); if (d < 1e-6) continue;
        let a = Math.atan2(w - b.w, x - b.x); a = b.a + Math.atan2(Math.sin(a - b.a), Math.cos(a - b.a));
        out.push({ x, w, a, s: b.s + d / edge });
      }
    }
    // A heavy thing takes its corners wide: every point goes towards the middle of its neighbours, only the two ends keep to theirs,
    // and between the posts of a gate there is no room to swing out.
    const L = out[out.length - 1].s, N = Math.round(L / .1);
    if (N > 24) {
      const P = Array.from({ length: N + 1 }, (_, i) => along(out, L * i / N)), hold = P.map((_, i) => .5 * ease((Math.min(i, N - i) * .1 - .3) / 1.2));
      const R = RAD * edge, posts = gates.map(g => ({ x: g.x, o: Math.max(2, g.o - R * 1.1), t: g.t / S - R, b: (g.b + C * edge * .8) / S + R }));
      for (let k = 0; k < 90; k++) for (let i = 1; i < N; i++) {
        const p = P[i], h = hold[i]; p.x += h * ((P[i - 1].x + P[i + 1].x) / 2 - p.x); p.w += h * ((P[i - 1].w + P[i + 1].w) / 2 - p.w);
        if (h > .1) for (const g of posts) if (p.w > g.t && p.w < g.b) p.x = clamp(p.x, g.x - g.o, g.x + g.o);
      }
      out.length = 1; delete out.i;
      for (let i = 1; i <= N; i++) {
        const b = out[out.length - 1], p = P[i], d = Math.hypot(p.x - b.x, p.w - b.w); if (d < 1e-6) continue;
        const a = Math.atan2(p.w - b.w, p.x - b.x); out.push({ x: p.x, w: p.w, a: b.a + Math.atan2(Math.sin(a - b.a), Math.cos(a - b.a)), s: b.s + d / edge });
      }
    }
    const e = out[out.length - 1], off = Math.atan2(Math.sin(a1 - e.a), Math.cos(a1 - e.a));
    out.forEach(p => { p.a += off * ease(1 - (e.s - p.s) / 1.5); });
    return out;
  }
  function along(way, s) {
    let i = clamp(way.i || 1, 1, way.length - 1);
    while (i > 1 && way[i - 1].s > s) i--; while (i < way.length - 1 && way[i].s < s) i++;
    way.i = i; const p = way[i - 1], q = way[i], k = clamp((s - p.s) / (q.s - p.s || 1), 0, 1);
    return { x: mix(p.x, q.x, k), w: mix(p.w, q.w, k), a: mix(p.a, q.a, k) };
  }
  /* How fast, with u edges still to go: an even drag, and on top the cube's own rise and fall, so that it slows on
     its last edge, makes up its mind, and drops. The drag is what we may choose to be there on time. */
  function pace(L, r, T) {
    const q = stride(r), crest = lever(QUARTER / 2, r), slow = 1.75, N = 220, us = [], hs = [], left = [0];
    const fallen = u => Math.max(0, crest - lever(unroll(u, r) % QUARTER, r));
    const speed = (u, h, drag) => Math.sqrt(slow * slow + 2 * TIP * h + drag * Math.max(0, u - q / 2));
    for (let i = 0; i <= N; i++) { us.push(L * (i / N) * (i / N)); hs.push(fallen(us[i])); }
    const time = drag => {
      for (let i = 1; i <= N; i++) left[i] = left[i - 1] + 2 * (us[i] - us[i - 1]) / (speed(us[i], hs[i], drag) + speed(us[i - 1], hs[i - 1], drag));
      return left[N];
    };
    let lo = 0, hi = 6000; if (time(0) > T) for (let i = 0; i < 26; i++) { const d = (lo + hi) / 2; if (time(d) > T) lo = d; else hi = d; }
    time(lo);
    return { at: u => speed(u, fallen(u), lo), left: u => left[Math.min(N, Math.ceil(Math.sqrt(u / L) * N))] };
  }

  function wear(name) {
    if (!wearing(name)) { if (!die.skin) die.skin = Object.keys(skins).find(wearing) || null; return false; }
    die.skin = name; return true;
  }
  const coat = () => SKINS[die.skin] || PLAIN, radius = () => coat().r;
  const clack = hard => sfx.clack(hard, coat().voice, side(die.x));
  function place(k) {      // set down, nothing rolls
    const s = stops[k]; goal = k; wear(s.skin);
    Object.assign(die, {
      mode: 'rest', at: k, x: s.x, y: s.y + C * edge / 2, z: 0, vz: 0, v: 0, a: 0, t: 0, s: POSES[s.face][k % 4], fix: null, slip: null, swap: null,
      dust: 0, flicks: 0, up: 0, upV: 0, blow: 0, blowV: 0, past: []
    });
    tell('land', k, s.face, s.x, s.y); tell('rest', s.face);
  }
  /* The die is thrown to stop k. The way is made first and rolled backwards from the wanted end; what then does not fit
     the die's present pose and place is hidden in the first hop. */
  function toss(k, drop) {
    only = null; show = 0; const s = stops[k], r = (SKINS[s.skin] || PLAIN).r, to = { x: s.x, w: (s.y + C * edge / 2) / S }, seen = !drop && inView(die.x, die.y);
    if (!drop && !seen && !inView(to.x, to.w * S)) return place(k);
    let from = { x: die.x, w: die.y / S }, now = pose(), head = null, vz = Math.max(die.vz, Math.sqrt(2 * GRAVITY * Math.max(0, .6 - die.z))), z = die.z, T0 = 0;      // no higher than one hop, however often it is called back
    if (drop) {      // out of the dark above the page
      const right = s.x - sx > vw / 2 ? -1 : 1; from = { x: to.x + right * 3.3 * edge, w: to.w - 2.6 * edge };
      const own = vw > 860 && packs.find(p => p.stop === k && p.box);
      if (own) {      // down behind the four who stand nearest to the words, and out through them; the others wait for the visitor
        const far = m => Math.hypot(m.x - to.x, m.y / S - to.w); only = own.mobs.filter(m => !m.state).sort((p, q) => far(p) - far(q)).slice(0, 4);
        const mx = only.reduce((v, m) => v + m.x, 0) / only.length - to.x, mw = only.reduce((v, m) => v + m.y / S, 0) / only.length - to.w,
          d = Math.hypot(mx, mw) || 1, run = 2.15 * (d + edge);
        from = { x: to.x + mx / d * run, w: to.w + mw / d * run - .8 * edge };
      }
      z = Math.max(4, (from.w * S - sy + 1.5 * edge) / (C * edge)); vz = -(z - GRAVITY * .5 * .5 * .5) / .5; T0 = .5; now = null;
    } else if (!seen) {      // it comes in over the edge of the view it would have crossed
      const m = .95 * edge, dx = to.x - die.x, dy = to.w * S - die.y; let t0 = 0;
      [[dx, die.x, sx - m, sx + vw + m], [dy, die.y - C * edge / 2, sy - m, sy + vh + m]].forEach(([d, p, a, b]) => {
        if (p < a && d > 0) t0 = Math.max(t0, (a - p) / d); if (p > b && d < 0) t0 = Math.max(t0, (b - p) / d);
      });
      from = { x: die.x + dx * t0, w: (die.y + dy * t0) / S }; z = .8; vz = 1; now = null;
    } else if (die.mode === 'throw' || die.mode === 'shot') { if (Math.abs(die.v) > 4) head = die.v < 0 ? die.a + PI : die.a; }

    if (!drop && !seen) gates.forEach(g => { if (from.w * S > g.t - 3 * edge && from.w * S < g.b + 3 * edge) from.x = g.x; });
    const dx = to.x - from.x, dw = to.w - from.w, L2 = dx * dx + dw * dw || 1, via = [];
    gates.forEach(g => [mix(g.t, g.b, .45), g.b].forEach(y => {      // straight through every gate on the way
      const w = y / S; if ((w - from.w) * (w - to.w) < 0) via.push({ x: g.x, w, t: ((g.x - from.x) * dx + (w - from.w) * dw) / L2 });
    }));
    packs.forEach(p => {
      const up = !p.box ? [] : drop ? (only && p.stop === k ? only : []) : p.mobs.filter(m => !m.state); if (!up.length) return;
      let x = up.reduce((a, m) => a + m.x, 0) / up.length; const w = up.reduce((a, m) => a + m.y / S, 0) / up.length;
      if (up[0].k.hp > 1) x += (to.x > x ? 1 : -1) * (up[0].k.r + RAD) * edge;      // past the big one's shoulder
      const t = ((x - from.x) * dx + (w - from.w) * dw) / L2, off = Math.abs((x - from.x) * dw - (w - from.w) * dx) / Math.sqrt(L2);
      if (t > .05 && t < .95 && off < Math.sqrt(L2) * (p.stop === k ? .9 : .3) + edge) via.push({ x, w, t });
    });
    via.sort((a, b) => a.t - b.t);
    const last = via[via.length - 1] || from, ex = to.x - last.x, ew = to.w - last.w,
      end = Math.abs(ex) > Math.abs(ew) ? (ex > 0 ? 0 : PI) : (ew > 0 ? QUARTER : -QUARTER);
    if (head === null) {
      const n = via[0] || to; head = Math.atan2(n.w - from.w, n.x - from.x);
      if (!via.length) head += (Math.cos(end) * dw - Math.sin(end) * dx > 0 ? 1 : -1) * .3;
    }
    let way = wayOf([from, ...via, to], head, end);
    const least = 3.05 * stride(r); let slip = null;
    if (way[way.length - 1].s < least) {      // too near to roll: it takes a run-up that the hop hides
      const back = { x: to.x - Math.cos(end) * least * edge, w: to.w - Math.sin(end) * least * edge };
      slip = [from.x - back.x, (from.w - back.w) * S]; way = wayOf([back, to], end, end);
    }
    const L = way[way.length - 1].s, T = drop ? 1.36 : clamp(.74 + .05 * L, .85, 1.38), whole = unroll(L, r),
      first = mul(yaw(way[0].a), pitch(-whole)), hop = drop ? T0 : (vz + Math.sqrt(vz * vz + 2 * GRAVITY * z)) / GRAVITY;
    let pick = POSES[s.face][Math.random() * 4 | 0], fix = null;
    if (now) {
      let best = 9;
      POSES[s.face].forEach(p => {
        const d = axisOf(mul(now, flip(mul(first, p)))); if (d[3] < best) { best = d[3]; pick = p; fix = [...d, 0, hop]; }
      });
    }
    goal = k; combo = 0;
    Object.assign(die, {
      mode: 'throw', way, L, u: L, r, pace: pace(L, r, T), at: k, s: pick, t: -whole, a: way[0].a, z, vz, fix, slip: slip && [...slip, 0, hop],
      power: Math.max(3, s.face), flicks: 0, swap: null, first: true
    });
    if (die.skin !== s.skin) { if (!seen) wear(s.skin); else die.swap = s.skin; }
    if (seen) { dust(die.x, die.y, 7, .35, 2.6, .42, .4); die.upV += 2.4; clack(.5); }
    follow(0);
  }
  function follow(dt) {      // one small step along the way
    const u0 = die.u, v = die.pace.at(Math.max(0, u0 - die.pace.at(u0) * dt / 2)); die.u = Math.max(0, u0 - v * dt); die.v = v;
    const p = along(die.way, die.L - die.u); die.a = p.a; die.t = -unroll(die.u, die.r); die.x = p.x; die.y = p.w * S;
    if (die.slip) { const k = 1 - ease(die.slip[2] / die.slip[3]); die.x += die.slip[0] * k; die.y += die.slip[1] * k; }
    const q = stride(die.r); if (die.z <= 0 && Math.floor(u0 / q) !== Math.floor(die.u / q) && die.u > 0) slap(v);
    if (die.u === 0) settle(v);
  }
  // The pull is where the hand went; the die goes the other way.
  const full = () => Math.min(vw, vh) < 600 ? 90 : 130;
  // Words it lies against do not hold it, or the first shot would come straight back; once past them they are solid again.
  const against = b => { const m = .5 * edge; return !b.stone && die.x > b.l - m && die.x < b.r + m && die.y > b.t - m * S && die.y < b.b + m * S; };
  function launch(dx, dy) {
    const len = Math.hypot(dx, dy), k = Math.min(1, len / full());
    if (dead || !ready || die.mode === 'none' || len < DEAD || (moving() && die.flicks >= 3)) return false;
    only = null; show = 0; die.power = faceUp(pose());
    if (die.mode === 'rest' || die.mode === 'throw') { die.flicks = 0; combo = 0; }
    if (die.mode !== 'shot') die.over = walls.filter(against);
    if (die.swap) { wear(die.swap); die.swap = null; }
    const vz = 2.4 + 3.6 * k; die.flicks++; align(Math.atan2(-dy / S, -dx), hopFor(vz));
    Object.assign(die, { mode: 'shot', at: null, v: 2.6 + 21.5 * k, vz: Math.max(die.vz, vz), slip: null, r: radius() });
    die.bx = Math.cos(die.a); die.bw = Math.sin(die.a); die.blowV += 3.4 * k;
    dust(die.x, die.y, 5 + 5 * k | 0, .3, 2.2, .4, .42 * k + .1, -die.bx * 3 * k, -die.bw * 3 * k);
    if (k > .6) { sparks(die.x, die.y, .1, 6, -die.bx, -die.bw, 9); mark('blow', die.x, die.y, .4, { size: 1.05, col: EMBER }); }
    clack(.35 + .5 * k);
    tell('shoot'); wake();
    return true;
  }
  function steer(ux, uw, vz) {      // a new direction on the run
    const v = Math.hypot(ux, uw); die.vz = Math.max(die.vz, vz); if (v > .05) { align(Math.atan2(uw, ux), hopFor(vz)); die.v = v; } else die.v = 0;
  }
  function bounce(nx, nw, keep, soft) {      // off something that does not give way
    let ux = Math.cos(die.a) * die.v, uw = Math.sin(die.a) * die.v; const vn = ux * nx + uw * nw; if (vn >= 0) return false;
    if (!soft && vn > (die.z > 0 ? -.6 : -3)) return true;      // no faster than it falls off its edge: it slides down there, or it would rock for ever
    ux -= (1 + keep) * vn * nx; uw -= (1 + keep) * vn * nw; const hard = clamp(-vn / 18, 0, 1);
    die.bx = nx; die.bw = nw; die.blowV -= 1.2 + 4.2 * hard; die.jolt = hard; steer(ux, uw, 1.4 + 3.6 * hard);
    const x = die.x - nx * RAD * edge, y = die.y - nw * RAD * edge * S;
    if (!soft) {
      dust(x, y, 3 + 5 * hard | 0, .1, 2, .32, .35 * hard + .1, nx * 2, nw * 2); if (hard > .3) sparks(x, y, .4, 5 * hard + 3 | 0, nx, nw, 11);
      clack(.3 + .7 * hard);
    }
    return true;
  }
  function slap(v) {      // a face meets the floor on the way
    const k = clamp(Math.abs(v) / 20, .08, 1); clack(k * .75);
    if (Math.abs(v) > 6) dust(die.x, die.y, 2, .35, 1.3, .27, .26 * k, -Math.cos(die.a) * 1.5, -Math.sin(die.a) * 1.5);
    if (Math.abs(v) > 14) sparks(die.x, die.y, .05, 3, -Math.cos(die.a) * v, -Math.sin(die.a) * v, 9, EMBER);
  }
  function roll(dt) {      // the visitor's own shot: a cube left to itself
    const r = die.r, h = lever(die.t, r), ground = die.z <= 0 && die.vz <= 0, px = die.x, py = die.y;
    if (ground) {      // on its edge it may hesitate, but never stay: neither the balance nor the drag can hold it there
      const tip = Math.cos(die.t) - Math.sin(die.t), v = Math.abs(die.v); die.v -= TIP * (.5 - r) * (tip < 0 ? -1 : 1) * Math.max(Math.abs(tip), .45) / h * dt;
      die.v -= Math.sign(die.v) * Math.min(Math.abs(die.v), (5.2 * Math.min(1, v / 1.5) + 1.05 * v) * dt);
    }
    const ds = die.v * dt; die.t += ds / h; die.x += Math.cos(die.a) * ds * edge; die.y += Math.sin(die.a) * ds * edge * S;
    let flat = 0;
    if (die.t >= QUARTER) { die.t -= QUARTER; die.s = mul(FORTH, die.s); flat = 1; } else if (die.t < 0) { die.t += QUARTER; die.s = mul(BACK, die.s); flat = -1; }
    if (flat && ground) {
      slap(die.v); die.v *= .5 + .46 * clamp(Math.abs(die.v) / 9, 0, 1);
      if (Math.abs(die.v) < 2.1 && !die.fix) { if (flat < 0) { die.t = 0; die.s = mul(FORTH, die.s); } return settle(die.v * 2); }
    }
    // the sides of the page, what is visible of it, and the walls; never what the reader has scrolled away from
    const R = RAD * edge, top = sy + C * edge + R * S, bottom = sy + vh - R * S, far = edge * 1.5;
    if (die.x < R && die.x > R - far && bounce(1, 0, .74)) die.x = R;
    if (die.x > docW - R && die.x < docW - R + far && bounce(-1, 0, .74)) die.x = docW - R;
    if (die.y < top && die.y > top - far && bounce(0, 1, .74)) die.y = Math.max(die.y, Math.min(top, py + 1));
    if (die.y > bottom && die.y < bottom + far && bounce(0, -1, .74)) die.y = Math.min(die.y, Math.max(bottom, py - 1));
    const within = (b, x, y) => x > b.l && x < b.r && y > b.t && y < b.b;
    for (const b of walls) {
      if (die.over.includes(b)) { if (!against(b)) die.over = die.over.filter(w => w !== b); continue; }
      if (!within(b, die.x, die.y)) continue;
      if (within(b, px, py)) {      // it leant against stone, or lay in it by a hair: it does not go in, but back out by the nearest side
        const [d, nx, nw] = [[die.x - b.l, -1, 0], [b.r - die.x, 1, 0], [(die.y - b.t) / S, 0, -1], [(b.b - die.y) / S, 0, 1]].reduce((p, q) => q[0] < p[0] ? q : p);
        if (b.stone && d < .4 * edge && bounce(nx, nw, .7)) { die.x += nx * d; die.y += nw * d * S; }
        continue;
      }
      if (px <= b.l) { if (bounce(-1, 0, .7)) die.x = b.l; }
      else if (px >= b.r) { if (bounce(1, 0, .7)) die.x = b.r; }
      else if (py <= b.t) { if (bounce(0, -1, .7)) die.y = b.t; }
      else if (bounce(0, 1, .7)) die.y = b.b;
    }
  }
  function touch() {      // the die among the monsters
    if (die.z > 1.2) return;
    const free = die.mode === 'shot';
    for (const m of near) {
      if (m.state) continue;
      let dx = (m.x - die.x) / edge, dw = (m.y - die.y) / S / edge; const d = Math.hypot(dx, dw) || .001, r = RAD + m.k.r + (free ? .07 : .2);
      if (d > r + 1.3) continue;
      dx /= d; dw /= d;
      const ux = Math.cos(die.a), uw = Math.sin(die.a), v = die.v, vn = (ux * dx + uw * dw) * v;
      if (d > r) { if (vn > 4 && !m.fuse) flinch(m, dx, dw, .8); continue; }
      if (free ? vn < .5 : vn < -2) continue;
      if (free && m.k.hp > 1 && (m.hp -= die.power * (Math.abs(v) > 5 ? 1 : .5)) > .01) {      // a brute: the low faces only knock
        const nx = -dx, nw = -dw; m.fl = 0; flinch(m, dx, dw, 1); m.flash = .7; bounce(nx, nw, .62, true); die.flash = 1;
        sparks(m.x - dx * m.k.r * edge, m.y - dw * m.k.r * edge * S, .6, 9, nx, nw, 13);
        bit(CELL.star, (m.x + die.x) / 2, (m.y + die.y) / 2, .6, 0, 0, 0, .5, .12, BONE, { add: 1, spin: 0 }); sfx.knock(side(m.x));
        die.x = m.x - dx * (r + .01) * edge; die.y = m.y - dw * (r + .01) * edge * S; continue;
      }
      if (!free && m.k.hp > 1) {
        if (m.fl < .3) {
          m.fl = 0; flinch(m, dx, dw, 1); m.flash = .7; die.flash = 1; die.blowV -= 3; die.jolt = 1;
          sparks(m.x - dx * m.k.r * edge, m.y - dw * m.k.r * edge * S, .6, 12, -dx, -dw, 13); mark('blow', (m.x + die.x) / 2, (m.y + die.y) / 2, .3, { size: .9 });
          bit(CELL.star, (m.x + die.x) / 2, (m.y + die.y) / 2, .6, 0, 0, 0, .6, .12, BONE, { add: 1, spin: 0 }); sfx.knock(side(m.x));
        }
        continue;
      }
      const push = free ? .7 : .85, bx = dx * push + ux * Math.sign(v || 1) * .62, bw = dw * push + uw * Math.sign(v || 1) * .62, n = Math.hypot(bx, bw) || 1;
      fell(m, bx / n, bw / n, Math.max(Math.abs(v), 6), die.power);
      die.flash = Math.max(die.flash, .6); die.bx = dx; die.bw = dw; die.blowV -= .9 + .1 * Math.abs(v); die.jolt = Math.max(die.jolt, .5);
      if (free) {
        const own = .9 + .55 * die.power, loss = 1.25 * m.k.mass / (own + m.k.mass) * (die.power === 1 ? 1.5 : 1);
        steer(ux * v - loss * vn * dx, uw * v - loss * vn * dw, die.z > 0 ? 0 : 1.6);
      } else if (die.z <= 0 && die.pace.left(die.u) > .5) die.vz = 1.9;
    }
  }
  function settle(v) {      // the last face is down
    const shot = die.mode === 'shot';
    if (die.mode === 'throw') { die.x = die.way[die.way.length - 1].x; die.y = die.way[die.way.length - 1].w * S; die.t = 0; die.fix = die.slip = null; }
    if (die.swap) { wear(die.swap); die.swap = null; }
    Object.assign(die, { mode: 'rock', ax: die.x, ay: die.y, w: clamp(Math.abs(v) * .32, .5, 1.5) * (Math.sign(v) || 1), rt: 0, z: 0, vz: 0, r: radius() });
    const f = faceUp(pose()), hard = shot ? .75 : 1; die.upV -= (1.5 + .38 * f) * hard; die.jolt = Math.max(die.jolt, .4 + .1 * f);
    landing(f);
    tell('land', shot ? null : goal, f, die.x, die.y - C * edge / 2);
  }
  function landing(f) {
    const x = die.x, y = die.y; sfx.thud(.35 + .11 * f, side(x)); clack(.5 + .08 * f);
    mark('land', x, y, .7, { f, a: rnd(-.12, .12), pips: goal >= 0 && stops[goal].pips });
    dust(x, y, 9 + 2 * f, .62, 2.1 + .55 * f, .42 + .03 * f, .24 + .05 * f);
    if (f > 2) chips(x, y, f * 2 - 2, 3 + f * .6);
    if (f > 4) { mark('crack', x, y, 4.6, { size: f === 6 ? 1.75 : 1.45, a: rnd(0, 6.3) }); sparks(x, y, .05, 8 + (f - 5) * 8, 0, 0, 12 + f); }
    if (f === 6) for (let i = 0; i < 22; i++) {
      const t = rnd(0, 6.3), v = rnd(.5, 2.6);
      bit(CELL.dot, x + Math.cos(t) * edge * .7, y + Math.sin(t) * edge * .6, rnd(0, .4), Math.cos(t) * v, Math.sin(t) * v, rnd(1.5, 5),
        rnd(.03, .065), rnd(.6, 1.2), GOLD, { add: .9, g: 3, drag: 1.4 });
    }
    // the landing blow of the high faces
    const wide = f > 3 ? 1.1 + (f - 4) * .55 : 0;
    near.forEach(m => {
      if (m.state) return; const dx = (m.x - x) / edge, dw = (m.y - y) / S / edge, d = Math.hypot(dx, dw) || 1;
      if (d < wide + m.k.r && (m.k.hp === 1 || f === 6)) {
        m.fuse = .02 + d * .05; m.fx = dx; m.fw = dw; m.hard = 9 + f; m.by = f - 1;
      } else if (d < 1.5 + f * .7) flinch(m, dx, dw, 1);
    });
  }
  function rock(dt) {      // it teeters on what is now its floor, less each time
    die.rt += dt; const r = die.r, h = lever(Math.abs(die.t), r), s = Math.sign(die.t) || Math.sign(die.w);
    die.w -= s * TIP * (.5 - r) * (Math.cos(die.t) - Math.abs(Math.sin(die.t))) / h * dt; const t = die.t + die.w * dt / h;
    if (t * die.t < 0) { die.w *= .42; } die.t = t;
    if ((Math.abs(die.w) < .3 && Math.abs(die.t) < .02) || die.rt > .3) {
      die.t = 0; Object.assign(die, { mode: 'rest', v: 0, x: die.ax, y: die.ay, flicks: 0, fix: null }); tell('rest', faceUp(pose())); return;
    }
    const d = reach(Math.abs(die.t), r) * Math.sign(die.t); die.x = die.ax + Math.cos(die.a) * d * edge; die.y = die.ay + Math.sin(die.a) * d * edge * S;
  }
  function moveDie(dt) {
    let left = dt;
    while (left > 1e-6 && moving()) {
      const h = Math.min(left, 1 / 240); left -= h;
      if (die.fix && (die.fix[4] += h) >= die.fix[5]) die.fix = null;
      if (die.slip && (die.slip[2] += h) >= die.slip[3]) die.slip = null;
      if (die.z > 0 || die.vz > 0) {
        die.vz -= GRAVITY * h; die.z += die.vz * h;
        if (die.z <= 0) touchDown();
      }
      if (die.mode === 'throw') {
        follow(h); if (die.mode === 'throw') touch();
      } else if (die.mode === 'shot') { roll(h); if (die.mode === 'shot') touch(); } else rock(h);
    }
  }
  function touchDown() {
    const hard = clamp(-die.vz / 20, 0, 1), first = die.first; die.z = 0; die.first = false;
    let up = first ? Math.min(9.5, -die.vz * .42) : -die.vz * .3; if (up < 1.6) up = 0;
    if (die.mode === 'throw' && die.pace.left(die.u) < .34 + hopFor(up)) up = 0;      // the last tumble belongs to the floor
    die.vz = up; die.upV -= 1 + 5 * hard; die.jolt = Math.max(die.jolt, hard); clack(.3 + .6 * hard); if (hard > .8) sfx.thud(.6, side(die.x));
    dust(die.x, die.y, 4 + 9 * hard | 0, .35, 1.6 + 2.2 * hard, .38, .22 + .3 * hard);
    if (hard > .8) { chips(die.x, die.y, 6, 5); mark('blow', die.x, die.y, .36, { size: 1.5 }); }
    if (die.swap) { die.dust = 1; die.puffed = false; }
  }
  function springs(dt) {      // stiff and quickly spent; they shape the die, never its way
    let busy = false;
    [['up', 'upV', 57, .30], ['blow', 'blowV', 66, .34]].forEach(([p, v, w, z]) => {
      if (Math.abs(die[p]) < .0015 && Math.abs(die[v]) < .06) { die[p] = die[v] = 0; return; }
      for (let i = 0, h = dt / 4; i < 4; i++) { die[v] += (-w * w * die[p] - 2 * z * w * die[v]) * h; die[p] = clamp(die[p] + die[v] * h, -.17, .15); }
      busy = true;
    });
    if (die.flash > 0) { die.flash = Math.max(0, die.flash - dt / .13); busy = true; }
    if (die.jolt > 0) { die.jolt = Math.max(0, die.jolt - dt / .2); busy = true; }
    if (die.dust > 0) {      // under the thickest dust the die changes its coat
      die.dust = Math.max(0, die.dust - dt / .22); busy = true;
      if (!die.puffed) {
        die.puffed = true; const c = Math.cos(die.a) * die.v, s = Math.sin(die.a) * die.v;
        for (let i = 0; i < 20; i++) {
          const t = i * 2.4, k = rnd(.25, 1);
          bit(CELL.puff + (i & 1), die.x + Math.cos(t) * k * .5 * edge, die.y + Math.sin(t) * k * .4 * edge, rnd(0, 1.1),
            c * .92 + Math.cos(t) * k * 6, s * .92 + Math.sin(t) * k * 6, rnd(0, 2.5), rnd(.30, .52), rnd(.28, .62), DUST,
            { a: rnd(.55, .95), drag: 5, grow: 1.3, soft: true });
        }
      }
      if (die.swap && die.dust < .68) { wear(die.swap); die.swap = null; }
    }
    return busy;
  }

  // ------------------------------------------------ the hand

  const canPull = () => ready && die.mode !== 'none' && !(moving() && die.flicks >= 3);
  function endPull(shoot) {
    if (!pull.on) return;
    const { dx, dy, id } = pull; pull.on = false; pull.id = -1; handle.style.cursor = 'grab';
    try { if (id >= 0 && handle.hasPointerCapture(id)) handle.releasePointerCapture(id); } catch (e) { /* it went with the pointer */ }
    if (shoot && Math.hypot(dx, dy) >= DEAD && inView(die.x, die.y, 1)) launch(dx, dy);
    else if (shoot && Math.hypot(dx, dy) < DEAD) { die.upV += 2.4; demo(); tell('tap'); }      // only a click: it shows what is meant
    else if (Math.hypot(dx, dy) > DEAD) { const d = Math.hypot(dx, dy); die.bx = -dx / d; die.bw = -dy / d; die.blowV += 1.1; }      // it shakes itself
    wake();
  }
  const grab = e => {
    if (pull.on || (e.pointerType === 'mouse' && e.button) || !canPull()) return;
    try { handle.setPointerCapture(e.pointerId); } catch (err) { /* a made-up pointer */ }
    Object.assign(pull, {
      on: true, keys: false, id: e.pointerId, x0: e.clientX, y0: e.clientY, dx: 0, dy: 0, k: 0, touch: e.pointerType !== 'mouse'
    });
    show = 0; handle.style.cursor = 'grabbing'; wake();
  };
  listen(handle, 'pointerdown', grab);
  if (o.floor) {      // as in the game, a mouse may pull from anywhere on the floor, as long as the die is in sight; words can still be marked
    const free = e => !e.button && e.target.closest && !e.target.closest(o.held || 'a, button, p, li') && e.clientX < document.documentElement.clientWidth;
    listen(o.floor, 'pointerdown', e => { if (e.pointerType === 'mouse' && free(e) && inView(die.x, die.y, 0)) grab(e); });
    listen(o.floor, 'mousedown', e => {      // no marking of words on the way; what was marked or chosen before is let go, as after any click beside it
      if (!pull.on || !free(e)) return; e.preventDefault(); getSelection().removeAllRanges(); if (document.activeElement !== document.body) document.activeElement.blur();
    });
  }
  listen(handle, 'pointermove', e => {
    if (!pull.on || e.pointerId !== pull.id) return;
    let dx = e.clientX - pull.x0, dy = e.clientY - pull.y0;
    if (pull.touch) {      // a finger cannot leave the glass: near its rim less of a pull is a full one
      const across = (dx > 0 ? vw - pull.x0 : pull.x0) / (Math.abs(dx) || 1e-9), down = (dy > 0 ? vh - pull.y0 : pull.y0) / (Math.abs(dy) || 1e-9);
      const g = full() / clamp(Math.min(across, down) * Math.hypot(dx, dy) - 14, 48, full()); dx *= g; dy *= g;
    }
    pull.dx = dx; pull.dy = dy; wake();
  });
  listen(handle, 'pointerup', e => { if (e.pointerId === pull.id) endPull(true); });
  listen(handle, 'pointercancel', e => { if (e.pointerId === pull.id) endPull(false); });
  listen(handle, 'lostpointercapture', e => { if (e.pointerId === pull.id) endPull(false); });
  listen(handle, 'mousedown', e => e.preventDefault());      // a click must not leave the focus here: the arrow keys belong to the page until Tab brings it
  listen(handle, 'contextmenu', e => { if (pull.on || e.pointerType === 'touch') e.preventDefault(); });
  listen(handle, 'dragstart', e => e.preventDefault());

  const keys = { focus: false, down: {}, a: -QUARTER, hold: 0, used: 0 };
  const ARROWS = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
  const byKeyboard = () => { try { return handle.matches(':focus-visible'); } catch (e) { return true; } };
  function nudge(t) {      // the aim turns the short way towards the arrows that are held
    let x = 0, y = 0; for (const k in ARROWS) if (keys.down[k]) { x += ARROWS[k][0]; y += ARROWS[k][1]; }
    if (!x && !y) return false;
    const d = Math.atan2(Math.sin(Math.atan2(y, x) - keys.a), Math.cos(Math.atan2(y, x) - keys.a)); keys.a += clamp(d, -t, t);
    return true;
  }
  listen(handle, 'focus', () => {
    keys.focus = byKeyboard(); if (!keys.focus) return;
    let best = 1e9;      // towards somebody, if anybody is there
    near.forEach(m => {
      const x = m.x - die.x, y = m.y - die.y, d = Math.hypot(x, y);
      if (!m.state && inView(m.x, m.y, 0) && d < best) { best = d; keys.a = Math.atan2(y, x); }
    });
    if (best === 1e9) keys.a = QUARTER * .6;
    wake();
  });
  listen(handle, 'blur', () => { keys.focus = false; keys.down = {}; if (pull.keys) { pull.keys = false; endPull(false); } wake(); });
  listen(handle, 'keydown', e => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (ARROWS[e.key]) { e.preventDefault(); keys.focus = true; if (!keys.down[e.key]) { keys.down[e.key] = true; nudge(.09); } wake(); }
    else if (e.key === ' ' || e.key === 'Enter') {
      e.preventDefault(); keys.focus = true; keys.used = performance.now();
      if (!e.repeat && !pull.on && canPull()) { Object.assign(pull, { on: true, keys: true, id: -1, dx: 0, dy: 0 }); keys.hold = 0; wake(); }
    } else if (e.key === 'Escape' && pull.on) { e.preventDefault(); pull.keys = false; endPull(false); }
  });
  listen(handle, 'keyup', e => {
    if (ARROWS[e.key]) { delete keys.down[e.key]; wake(); }
    else if (e.key === ' ' || e.key === 'Enter') {
      e.preventDefault(); keys.used = performance.now(); if (pull.on && pull.keys) { pull.keys = false; endPull(true); }
    }
  });
  listen(handle, 'click', e => {      // a screen reader's press is a flick too
    if (e.detail === 0 && performance.now() - keys.used > 400 && !pull.on) launch(-Math.cos(keys.a) * full() * .7, -Math.sin(keys.a) * full() * .7);
  });
  listen(window, 'keydown', e => { if (e.key === 'Escape' && pull.on && !pull.keys) endPull(false); });
  listen(window, 'blur', () => { if (pull.on && pull.keys) { pull.keys = false; endPull(false); } });

  let show = 0;
  function demo() { if (ready && !pull.on && !still && die.mode === 'rest' && show <= 0) { show = 1.7; wake(); } }      // a pull that nobody makes
  function aim(dt) {      // keeps the pull up to date; true while there is one to draw
    pull.sit = die.mode !== 'rest' ? 0 : pull.lean ? mix(pull.sit, 1, Math.min(1, dt * 13)) : 1;      // held while it still rolled: it leans back once it lies, and not at a blow
    if (show > 0 && !pull.on) {
      show -= dt; let best = 1e9;
      near.forEach(m => {      // the nearest one with nothing in between
        const x = m.x - die.x, y = (m.y - die.y) / S, a = Math.atan2(y, x), hit = !m.state && inView(m.x, m.y, 0) && ray(a, 99).what;
        const d = Math.hypot(x, y) + (hit && !hit.k ? 1e6 : 0); if (hit && d < best) { best = d; pull.a = a; }
      });
      pull.k = best < 1e9 && die.mode === 'rest' ? .6 * ease((1.7 - show) / .5) * ease(show / .22) : 0; pull.lean += (pull.k - pull.lean) * Math.min(1, dt * 24);
      if (show <= 0) { pull.k = 0; die.upV += 1.6; }
      return true;
    }
    if (pull.on && pull.keys) {
      keys.hold += dt; const k = ease(keys.hold / .85) * full() * 1.001; pull.dx = -Math.cos(keys.a) * k; pull.dy = -Math.sin(keys.a) * k;
    }
    const len = pull.on ? Math.hypot(pull.dx, pull.dy) : 0, was = pull.k; pull.k = Math.min(1, len / full());
    if (len > 1) pull.a = Math.atan2(-pull.dy / S, -pull.dx);
    if (pull.k > was + .004 && pull.k > .2) sfx.creak(pull.k, side(die.x));
    const want = pull.on && len >= DEAD ? pull.k : 0; pull.lean += (want - pull.lean) * Math.min(1, dt * (want > pull.lean ? 24 : 34));
    if (!want && pull.lean < .004) pull.lean = 0;
    return pull.on || pull.lean > 0;
  }
  // The first thing in the way, as a disc of the die's size sees it.
  function ray(a, far) {
    const ux = Math.cos(a), uw = Math.sin(a), R = RAD * edge, x = die.x, w = die.y / S; let best = far * edge, what = null;
    near.forEach(m => {
      if (m.state) return; const dx = m.x - x, dw = m.y / S - w, t = dx * ux + dw * uw, r = R + m.k.r * edge, off = dx * dx + dw * dw - t * t;
      if (t > 0 && off < r * r) { const d = t - Math.sqrt(r * r - off); if (d < best) { best = Math.max(0, d); what = m; } }
    });
    const slab = (l, r, t, b, inside, stone) => {
      const a1 = ((ux > 0 ? l : r) - x) / (ux || 1e-9), a2 = ((ux > 0 ? r : l) - x) / (ux || 1e-9), b1 = ((uw > 0 ? t : b) - w) / (uw || 1e-9),
        b2 = ((uw > 0 ? b : t) - w) / (uw || 1e-9);
      if (inside) {
        const d = Math.min(a2, b2); if (d < best) { best = Math.max(0, d); what = a2 < b2 ? 'x' : 'w'; }
      } else { const d = Math.max(a1, b1); if (d > (stone ? -.4 * edge : 0) && d < Math.min(a2, b2) && d < best) { best = Math.max(0, d); what = a1 > b1 ? 'x' : 'w'; } }
    };
    slab(R, docW - R, (sy + C * edge) / S + R, (sy + vh) / S - R, true);
    walls.forEach(b => { if (die.mode === 'shot' ? !die.over.includes(b) : !against(b)) slab(b.l, b.r, b.t / S, b.b / S, false, b.stone); });
    return { d: best / edge, what, x: x + ux * best, y: (w + uw * best) * S };
  }

  // ------------------------------------------------ one frame

  let raf = 0, timer = 0, last = 0, rush = 0, waited = 0, stale = false, frames = 0, spent = 0, worst = 0;
  const wake = () => { if (dead || lost || raf || document.hidden) return; clearTimeout(timer); timer = 0; raf = requestAnimationFrame(frame); };

  function reader() {      // the stop the reader has got to
    const line = sy + (docH > vh + 4 && sy >= docH - vh - 2 ? vh : vh * .78); let k = -1, first = -1;
    stops.forEach((s, i) => { if (!s.ok) return; if (first < 0) first = i; if (s.y <= line) k = i; });
    if (goal > k && stops[goal] && stops[goal].ok && stops[goal].y <= sy + vh * .84) k = goal;      // a hand resting on the wheel must not call it back and forth
    if (k < 0 && first >= 0 && (goal >= 0 || stops[first].y < sy + vh - edge * .4)) k = first;
    return k;
  }
  function step(dt) {
    let busy = 0; clock += dt;
    const k = ready ? reader() : -1;
    if (k >= 0 && k !== goal && !pull.on) {
      // while the page flies past, wait: the newest stop is the one that counts
      if (still || goal < 0 || rush < 3.2 * vh || (waited += dt) > .28) { waited = 0; go(k); } else busy = 2;
    }
    near = [];
    packs.forEach(p => {
      if (!p.box || !(sheets[p.name] && sheets[p.name].tex)) return;
      const m = edge * 2.2 + air * vh, seen = p.box.b + m > sy && p.box.t - m < sy + vh;
      // two stops on and behind the reader's back they stand there again
      if (!seen && goal >= 0 && Math.abs(goal - p.stop) >= 2) p.mobs.forEach(m => {
        if (m.state || m.hp < m.k.hp) Object.assign(m, { state: 0, going: false, x: m.hx, y: m.hy, z: 0, rot: 0, hp: m.k.hp, fl: 0, fuse: 0, view: 0, flash: 0 });
      });
      p.mobs.forEach(q => {
        if (q.state === 3) { busy = 2; if ((q.wait -= dt) < 0) q.state = 0; }
        if (q.state === 1 || (q.state === 0 && (seen || q.fuse > 0))) near.push(q);
      });
    });
    if (refill(dt)) busy = Math.max(busy, 1);
    if (moving()) { moveDie(dt); busy = 2; }
    const own = goal >= 0 && stops[goal] && stops[goal].skin;      // a coat that came late, whatever the die was doing then
    if (own && die.mode === 'rest' && !die.swap && die.skin !== own && wearing(own)) {
      if (still || !die.skin) wear(own); else { die.swap = own; die.dust = 1; die.puffed = false; } busy = 2;
    }
    if (springs(dt)) busy = 2;
    if (aim(dt)) busy = 2;
    if (keys.focus && nudge(dt * 2.9)) busy = 2;
    near.forEach(m => { if (moveMob(m, dt)) busy = 2; });
    if (!still && !busy && near.some(m => {      // somebody to watch
      const h = m.k.size * edge; return m.y + h * (1 - m.k.feet) > sy && m.y - h * m.k.feet < sy + vh;
    })) busy = 1;
    for (let i = bits.length - 1; i >= 0; i--) {
      const b = bits[i]; busy = 2; b.t += dt; if (b.t >= b.life) { bits[i] = bits[bits.length - 1]; bits.pop(); continue; }
      const d = Math.exp(-b.drag * dt); b.vx *= d; b.vw *= d; if (b.soft) b.vz *= d; b.vz -= b.g * dt; b.x += b.vx * dt * edge;
      b.y += b.vw * dt * edge * S; b.z += b.vz * dt; b.rot += b.spin * dt;
      if (b.z < 0) {
        const hard = b.vz < -4; b.z = 0;
        if (b.lies) { b.vx *= .5; b.vw *= .5; }
        if (b.lies && b.bounce && hard) { b.vz *= -b.bounce; if (b.coin) sfx.coin(side(b.x)); }
        else { b.vz = 0; if (b.lies) { b.g = b.spin = 0; b.flat = true; } }
      }
    }
    for (let i = marks.length - 1; i >= 0; i--) {
      const m = marks[i]; m.t += dt; if (m.t >= m.life) marks.splice(i, 1); else if (m.kind !== 'crack' || m.t < .2 || m.t > m.life - 1.5) busy = 2;
    }
    const past = die.past;
    if (moving() && Math.abs(die.v) > 12) for (let i = 0; i < 2; i++) {      // wind
      const c = Math.cos(die.a) * Math.sign(die.v), s = Math.sin(die.a) * Math.sign(die.v), q = rnd(-.55, .55);
      bit(CELL.spark, die.x - (c * .5 + s * q) * edge, die.y - (s * .5 - c * q) * edge * S, die.z + rnd(.05, .95), c * die.v * .3, s * die.v * .3, 0,
        rnd(.09, .16), rnd(.07, .15), BONE, { add: .9, a: .55, streak: true });
    }
    if (moving()) {
      past.unshift({ x: die.x, y: die.y, t: clock }); while (past.length && clock - past[past.length - 1].t > .2) past.pop();
    } else if (past.length) { while (past.length && clock - past[past.length - 1].t > .2) past.pop(); busy = 2; }
    return busy;
  }
  /* Whom the die has flattened is replaced once it lies still, or the visitor would have nobody to hit: after a throw of the
     page as soon as many are missing, after the visitor's own shots when the last of them is down. An army has enough men. */
  let quiet = 0;
  function refill(dt) {
    const p = die.mode === 'rest' && !pull.on && packs.find(p => p.stop === goal && p.box && p.mobs.length < 40), own = p && die.at === null;
    const up = p ? p.mobs.filter(m => m.state !== 2).length : 0;
    if (!p || up > (own ? 0 : p.mobs.length * .6)) { quiet = 0; return false; }
    if ((quiet += dt) < (own ? 1.5 : 1)) return true;
    quiet = 0; enter(p); return true;
  }
  function late(name) {      // their picture took its time: whoever should have been standing there comes in now
    if (clock > .6) packs.forEach(p => { if (p.name === name && p.stop === goal && p.box && p.mobs.length < 40 && p.box.b > sy && p.box.t < sy + vh) enter(p, true); });
  }
  function enter(p, all) {      // through the gate, one after the other
    const g = gates[p.stop] || { x: (p.box.l + p.box.r) / 2, b: p.box.t }; let i = 0;
    p.mobs.forEach(m => {
      if (!all && m.state !== 2) return;
      Object.assign(m, { state: 3, wait: i++ * .08, x: g.x + rnd(-.8, .8) * edge, y: g.b - .5 * edge, z: 0, rot: 0, hp: m.k.hp, fl: 0, fuse: 0, view: 0, flash: 0, going: true });
      if (still) Object.assign(m, { wait: 0, x: m.hx, y: m.hy, going: false });
    });
  }
  function go(k) {
    survey();      // something may have moved without a word
    if (still) return place(k);
    if (goal >= 0) return toss(k);
    goal = k; wear(stops[k].skin); if (inView(stops[k].x, stops[k].y + C * edge / 2)) toss(k, true); else place(k);
  }

  function frame(now) {
    raf = 0; if (dead || lost) return;
    const t0 = performance.now(), dt = last ? clamp((now - last) / 1000, .001, .1) : 1 / 60, x = window.scrollX, y = window.scrollY, moved = x !== sx || y !== sy;
    rush = mix(rush, Math.abs(y - sy) / dt, .5); sx = x; sy = y;
    if (stale) { stale = false; relayout(); }
    const busy = step(dt); draw(); last = now; frames++;
    const ms = performance.now() - t0; spent += ms; if (frames > 3 && ms > worst) worst = ms;
    if (busy === 2 || moved) wake();
    else if (busy === 1) timer = setTimeout(wake, 24);      // idle monsters: every other frame will do
    else {      // nothing moves until the cracks close
      last = 0; rush = 0; const c = marks.reduce((a, m) => Math.min(a, m.life - 1.5 - m.t), 1e9);
      if (c < 1e9) timer = setTimeout(() => { marks.forEach(m => { m.t += c; }); wake(); }, c * 1000);
    }
  }

  // ------------------------------------------------ drawing

  function draw() {
    if (!made) return;
    carry();
    gl.viewport(0, 0, canvas.width, canvas.height); gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT); bound.name = null; nq = 0;
    const lay = die.mode !== 'none' && die.skin && wearing(die.skin), tint = (stops[goal] || { tint: [1, .7, .4] }).tint;

    marks.forEach(m => { if (m.kind === 'crack') drawMark(m); });
    marks.forEach(m => { if (m.kind === 'blow') drawMark(m); });
    if (lay) drawTrail();
    near.forEach(m => {      // their shadows, under everybody
      const k = m.k, lift = 1 / (1 + m.z * .7), a = .62 * lift * (m.state ? 1 - ease((m.t / m.life - .5) * 2) : 1), w = k.r * edge * 1.75 / Math.sqrt(lift);
      sprite(CELL.dot, m.x - sx + w * .75 + m.z * 14, m.y - oy + w * .30 + m.z * 8, w * 1.55, w * .58, .38, 0, 0, 0, a * .9);
      sprite(CELL.dot, m.x - sx, m.y - oy, w * .75, w * .42, 0, 0, 0, 0, a * .8);
    });
    const taut = (pull.on || show > 0) && pull.k * full() >= DEAD; target = null;
    if (lay && (taut || (keys.focus && canPull()))) drawAim(taut);

    let view = null;
    if (lay) {
      view = shapeNow(); placeHandle(view.high); drawFloor(view, tint);
    } else placeHandle(.5);
    marks.forEach(m => { if (m.kind === 'land') drawMark(m); });

    const behind = b => b.y < die.y - .1 * edge, order = near.filter(m => sheets[m.name] && sheets[m.name].tex).sort((a, b) => a.y - b.y); let drawn = !lay;
    bits.forEach(b => { if (behind(b)) drawBit(b); });
    order.forEach(m => { if (!drawn && m.y > die.y) { drawDie(view); drawn = true; } drawMob(m, tint, lay); });
    if (!drawn) drawDie(view);
    order.forEach(m => {      // torches among them
      if (!m.lamp || m.state) return;
      const k = m.k.size * edge * m.big, x = m.x - sx + (m.lamp[1] - .5) * k, y = m.y - oy + (m.lamp[2] - m.k.feet) * k;
      const q = still ? 1 : .82 + .18 * Math.sin(clock * 13 + m.phase * 5) * Math.sin(clock * 7.3 + m.phase);
      sprite(CELL.dot, x, y + edge * .1, edge * 1.5, edge * 1.1, 0, 1, .42, .12, .16 * q, 1); sprite(CELL.dot, x, y, edge * .6, edge * .5, 0, 1, .46, .14, .30 * q, 1);
      sprite(CELL.dot, x, y - edge * .04, edge * .15, edge * .2 * q, 0, 1, .80, .40, 1, 1);
    });
    bits.forEach(b => { if (!behind(b)) drawBit(b); });
    flush();
  }
  function drawMark(m) {
    const x = m.x - sx, y = m.y - oy, k = m.t / m.life;
    if (m.kind === 'crack') {
      const h = m.size * edge, a = Math.min(1, m.t / .06) * ease((m.life - m.t) / 1.5) * .95, c = Math.cos(m.a) * h, s = Math.sin(m.a) * h;
      use('sprite', cracks); quad();
      CORNERS.forEach(([l, w]) => vertex(x + l * c - w * s, y + (l * s + w * c) * S, (l + 1) / 2, (w + 1) / 2, a, a, a, a, 0, 0, 0, 0));
      return;
    }
    if (m.kind === 'blow') {
      const e = 1 - Math.pow(1 - k, 3); ring(x, y, m.size * (.35 + .65 * e), .10 * (1 - e) + .015, m.col || [1, .88, .62], .75 * (1 - k), .55);
      return;
    }
    /* The game's own seal: two thin gold rings and a disc for every pip, painted on the floor by the landing. */
    const grow = 1 - Math.pow(1 - clamp(m.t / .42, 0, 1), 3), size = .62 + .38 * grow + .03 * k,
      a = Math.min(1, m.t / .05) * (1 - ease((m.t - .34) / .34)), gold = [1, .70, .30], heat = .22 + .5 * (1 - ease(m.t / .35));
    const seal = (r, w) => figure(x, y, 0, -r - .1, r + .1, r + .1, gold, .92 * a, heat, 3, r, w, r * 9);
    seal(1.46 * size, .040); seal(1.16 * size, .022);
    for (let i = 0; i < m.f; i++) {
      const t = m.a + QUARTER + (m.f === 1 ? 0 : (i + (m.f % 2 ? 0 : .5)) / m.f * 2 * PI), pop = clamp((m.t - .05 - i * .035) / .16, 0, 1),
        r = .15 * (pop < 1 ? pop * (2.6 - 1.6 * pop) : 1), d = .88 * size;
      if (pop > 0) figure(x + Math.cos(t) * d * edge, y + Math.sin(t) * d * edge * S, 0, -r - .1, r + .1, r + .1, m.pips && m.pips[i] || gold, .92 * a, heat, 4, r, 0, i * 7);
    }
  }
  function drawTrail() {      // the air behind a fast die
    const p = die.past, fast = clamp((Math.abs(die.v) - 6) / 12, 0, 1), c = (stops[goal] || { tint: [1, .7, .4] }).tint; if (p.length < 2 || !moving()) return;
    if (fast > 0) for (let i = 1; i < p.length; i++) {
      const a = p[i - 1], b = p[i], dx = a.x - b.x, dy = a.y - b.y, d = Math.hypot(dx, dy); if (d < .5) continue;
      const k0 = 1 - (clock - a.t) / .2, k1 = 1 - (clock - b.t) / .2, nx = -dy / d * edge * .46, ny = dx / d * edge * .46 * S,
        f = v => .42 * fast * v * v, u = (CELL.band % 4 + .5) / 4, v0 = ((CELL.band >> 2) + .03) / 4, v1 = v0 + .235;
      use('sprite', atlas); quad();
      const at = (q, k, g, v) => vertex(q.x - sx + nx * (.35 + .65 * k) * g, q.y - oy + ny * (.35 + .65 * k) * g, u, v, f(k) * (.35 + .65 * c[0]),
        f(k) * (.25 + .65 * c[1]), f(k) * (.12 + .65 * c[2]), 0, 0, 0, 0, 0);
      at(a, k0, -1, v0); at(b, k1, -1, v0); at(b, k1, 1, v1); at(a, k0, 1, v1);
    }
  }
  const BONE_LINE = [.95, .89, .76], HOT = [1, .47, .13], RED = [1, .24, .17];
  let target = null;      // the one it would hit first
  function drawAim(taut) {
    const k = taut ? pull.k : 0, a = taut ? pull.a : Math.atan2(Math.sin(keys.a) / S, Math.cos(keys.a)), x = die.x - sx, y = die.y - oy,
      c = Math.cos(a), s = Math.sin(a);
    const col = BONE_LINE.map((v, i) => mix(v, HOT[i], ease(k * 1.05))), hit = ray(a, taut ? 1.4 + 12.6 * k : 6), end = hit.d,
      len = Math.min(.75 + 1.5 * k, Math.max(.9, end + .1));
    const at = (d, half, f) => figure(x + c * d * edge, y + s * d * edge * S, a, -half, half, f[1], col, f[0], .12, 1, half, f[1], f[1] * .5);
    if (taut) figure(x + c * .42 * edge, y + s * .42 * edge * S, a, 0, len, .30 + .1 * k, col, .94, .1, 2, len, .30 + .1 * k);
    if (taut) {      // a red band from two pegs ahead of the die, round its back
      const spot = (d, q) => [c * d - s * q, s * d + c * q], back = -(.50 + .22 * k), f = .060 - .016 * k, on = Math.min(1, k * 6);
      const band = (P, B) => {
        const ex = B[0] - P[0], ew = B[1] - P[1], h = Math.hypot(ex, ew) / 2;
        figure(x + (P[0] + B[0]) / 2 * edge, y + (P[1] + B[1]) / 2 * edge * S, Math.atan2(ew, ex), -h, h, f, RED, .96 * on, .3, 1, h, f, f);
      };
      band(spot(back, -.42), spot(back, .42));
      [-1, 1].forEach(q => {
        const P = spot(.62, q * 1.38), px = x + P[0] * edge, py = y + P[1] * edge * S; band(P, spot(back, q * .42));
        sprite(CELL.dot, px, py, edge * .42, edge * .35, 0, 1, .30, .14, (.6 + .35 * k) * on, 1); sprite(CELL.dot, px, py, edge * .13, edge * .11, 0, 1, .88, .66, on, 1);
      });
    }
    // dashes run on from the arrow, thinner with every step
    const from = taut ? .42 + len + .12 : .75, slide = taut ? clock * (1.2 + 2.6 * k) % .36 : 0;
    for (let d = from + slide; d < end - .12; d += .36) {
      const f = (d - from) / Math.max(1, end - from), fade = Math.min(1, (d - from) / .3 + .15) * (hit.what ? 1 : 1 - f);
      at(d + .07, .085, [.85 * fade * (1 - .3 * f), .052 * (1 - .45 * f)]);
    }
    if (hit.what && typeof hit.what === 'object') {
      const m = target = hit.what; ring(m.x - sx, m.y - oy, m.k.r + .17, .055, [1, .98, .94], .95, .1);
      if (taut && !m.state && k > .3) { m.fl = Math.max(m.fl, .35 + .2 * Math.sin(clock * 55)); m.fx = c; m.fw = s; }      // it has seen where this is going
    } else if (hit.what) {
      const hx = hit.x - sx, hy = hit.y - oy, b = hit.what === 'x' ? PI - a : -a; ring(hx, hy, .3, .05, [1, .98, .94], .9, .1);
      for (let i = 0; i < 4; i++) {
        const d = .55 + i * .36;
        figure(hx + Math.cos(b) * d * edge, hy + Math.sin(b) * d * edge * S, b, -.085, .085, .045 - i * .006, col, .55 - i * .13, .12, 1, .085,
          .045 - i * .006, .02);
      }
    }
    if (taut) for (let i = 1; i < 5; i++) {      // where the hand is
      const d = .5 + i * .24 * (1 + k);
      figure(x - c * d * edge, y - s * d * edge * S, 0, -.05, .05, .05, col, .5 - i * .1, .2, 1, .05 - i * .006, .05 - i * .006, .05 - i * .006);
    }
  }
  function shapeNow() {      // pose plus everything soft: lean, squash, stretch
    let m = pose(); const c = Math.cos(die.a), s = Math.sin(die.a), k = pull.lean, r = radius(); let dx = 0, dy = 0;
    if (k > 0) {      // drawn: it leans back against the pull and is pressed that way
      const pc = Math.cos(pull.a), ps = Math.sin(pull.a), shake = k > .93 ? Math.sin(clock * 91) * .012 + Math.sin(clock * 137) * .008 : 0;
      if (pull.sit > .001) m = mul(turn(ps, 0, pc, (.30 * k + shake) * pull.sit), m);      // about the floor line across the pull
      m = mul(stretch(pc, 0, -ps, 1 - .15 * k + shake), m); dx = -pc * (.17 * k + shake) * edge; dy = -ps * (.17 * k + shake) * edge * S;
    }
    const fast = die.mode === 'throw' || die.mode === 'shot' ? clamp((Math.abs(die.v) - 9) / 18, 0, 1) * .09 : 0;
    if (fast) m = mul(stretch(c, 0, -s, 1 + fast), m);
    if (die.blow) m = mul(stretch(die.bx, 0, -die.bw, 1 + die.blow), m);
    if (die.up) m = mul(stretch(0, 1, 0, 1 + die.up), m);
    const h = tall(m, r);
    return { m, r, high: h + die.z, x: die.x - sx + dx, y: die.y - oy + dy };
  }
  const setBox = (u, v) => {
    const inv = inverse(v.m); gl.uniformMatrix3fv(u.u_in, false, flip(inv)); if (u.u_out) gl.uniformMatrix3fv(u.u_out, false, inv);
    gl.uniform1f(u.u_r, v.r); gl.uniform1f(u.u_high, v.high);
  };
  function plate(x, y, l, r, t, b, slant) {
    quad();
    CORNERS.forEach(([i, j]) => { const u = i < 0 ? l : r, v = j < 0 ? t : b; vertex(x + u * edge, y - v * edge, u, v / slant, 0, 0, 0, 0, i, -j, 0, 0); });
  }
  function drawFloor(v, tint) {
    const u = use('floor'), z = Math.min(v.high, 6), j = die.jolt * .10, q = (Math.sin(clock * 70) + 1) * .5; setBox(u, v);
    gl.uniform3f(u.u_tint, tint[0], tint[1], tint[2]); gl.uniform2f(u.u_jolt, j * (q - .3), j * (.6 - q));
    gl.uniform1f(u.u_dark, 1 / (1 + die.z * .16)); gl.uniform2f(u.u_at, (v.x + sx) / edge * 24 % 4096, -(v.y + oy) / edge / S * 24 % 4096);
    plate(v.x, v.y, -3.2, 3.2 + z, 3.2 * S, -(3.2 + z * .9) * S, S); flush();
  }
  function drawDie(v) {
    flush(); const u = use('die'), tex = skins[die.skin].tex;
    ['u_map', 'u_bump', 'u_gloss', 'u_glow'].forEach((n, i) => {
      gl.activeTexture(gl.TEXTURE0 + i); gl.bindTexture(gl.TEXTURE_2D, tex[i]); gl.uniform1i(u[n], i);
    });
    const put = (w, cover, alpha) => {
      const m = w.m, a = .5 - w.r, wide = a * (Math.abs(m[0]) + Math.abs(m[1]) + Math.abs(m[2])) + w.r * Math.hypot(m[0], m[1], m[2]) + .04,
        q = [0, 1, 2].map(i => m[3 + i] * C + m[6 + i] * S),
        high = a * (Math.abs(q[0]) + Math.abs(q[1]) + Math.abs(q[2])) + w.r * Math.hypot(q[0], q[1], q[2]) + .04;
      setBox(u, w); gl.uniform4f(u.u_cover, cover[0], cover[1], cover[2], cover[3]); gl.uniform1f(u.u_alpha, alpha);
      plate(w.x, w.y - w.high * C * edge, -wide, wide, high, -high, 1); flush();
    };
    const tint = (stops[goal] || { tint: [1, .7, .4] }).tint; gl.uniform3f(u.u_tint, tint[0], tint[1], tint[2]);
    // flat afterimages, as the game leaves them
    const fast = moving() ? clamp((Math.abs(die.v) - 9) / 9, 0, 1) : 0;
    gl.uniform1f(u.u_flash, 0); gl.uniform1f(u.u_varnish, coat().plain ? 3.2 : 0);
    if (fast > 0) [.098, .066, .034].forEach((ago, i) => {
      const p = die.past.find(q => q.w && clock - q.t >= ago - .004);
      if (p && Math.hypot(p.x - die.x, p.y - die.y) > edge * .3) put(Object.assign({}, p.w, { x: p.w.x + p.sx - sx, y: p.w.y + p.sy - oy }),
        [.5 + .5 * tint[0], .32 + .5 * tint[1], .14 + .5 * tint[2], 1], fast * [.09, .17, .30][i]);
    });
    if (moving() && die.past[0]) Object.assign(die.past[0], { w: v, sx, sy: oy });
    gl.uniform1f(u.u_flash, die.flash * .8);
    const d = die.dust > 0 ? Math.min(ease((1 - die.dust) / .3), ease(die.dust / .55)) : 0;
    put(v, [.60, .52, .44, Math.min(.96, d)], 1);
    gl.activeTexture(gl.TEXTURE0); bound.name = null;
  }
  function drawMob(m, tint, lay) {
    const k = m.k, size = k.size * edge * m.big, rest = !m.state, t = still && rest ? 0 : clock, look = m.looks[m.view];
    let f;
    if (m.state) f = look[2] + Math.min(k.hits - 1, m.t / .06 | 0);
    else if (m.fl > .45) f = look[2] + 1;
    else f = look[1] + Math.floor(t * k.fps * (m.view ? .8 : 1) + m.phase * 3) % (look[3] || k.frames || 8);
    const bob = rest && !still ? k.hover * Math.sin(t * 3.2 + m.phase) + Math.max(0, Math.sin(m.fl * PI)) * .22 : 0, back = rest ? m.fl * .16 : 0;
    const px = m.x - sx + m.fx * back * edge, py = m.y - oy + m.fw * back * edge * S - (m.z + bob) * C * edge,
      breath = rest && !still ? 1 + .012 * Math.sin(t * 2.6 + m.phase * 2) : 1;
    const wide = (.35 + .65 * ease(m.spun)) * (m.left ? 1 : -1), rot = rest ? m.fx * back * 1.1 : m.rot, pin = rest ? k.feet : k.mid,
      cy = py - (rest ? 0 : (k.feet - k.mid) * size), c = Math.cos(rot), s = Math.sin(rot);
    const d = lay ? Math.hypot(die.x - m.x, (die.y - m.y) / S) / edge : 9, glow = .55 * Math.exp(-d * d * .16),
      gone = m.state ? clamp((m.t / m.life - .42) / .58, 0, 1) : 0;
    const u = use('mob', sheets[m.name].tex[0]), eyes = k.eyes || [0, 0]; gl.uniform3f(u.u_visor, eyes[0], eyes[1], k.eyes ? 1 : 0); quad();
    [[0, 0], [1, 0], [1, 1], [0, 1]].forEach(([u, v]) => {
      const lx = (u - .5) * size * wide, ly = (v - pin) * size * breath;
      vertex(px + lx * c - ly * s, cy + lx * s + ly * c, (f % k.cols + u) / k.cols, ((f / k.cols | 0) + v) / k.rows, tint[0] * glow, tint[1] * glow,
        tint[2] * glow, k.eyes && rest && !m.lamp && m.fl < .45 ? .6 : 0, m.left ? u : 1 - u, v, gone, Math.max(m === target ? .2 : 0, Math.min(1, m.flash) * .8));
    });
  }
  function drawBit(b) {
    const k = b.t / b.life, x = b.x - sx, y = b.y - oy - b.z * C * edge; if (x < -60 || y < -90 || x > vw + 60 || y > ch + 60) return;
    let a = b.a * (b.lies ? 1 - ease((k - .72) / .28) : b.soft ? Math.min(1, b.t / .05) * (1 - k) * (1 - k * .4) : 1 - k * k),
      h = b.size * edge * (1 + b.grow * (1 - (1 - k) * (1 - k)));
    if (b.streak) {
      const vx = b.vx, vy = b.vw * S - b.vz * C, v = Math.hypot(vx, vy);
      sprite(b.k, x, y, h * (.35 + v * .11), Math.max(1.4, h * .32), Math.atan2(vy, vx), b.col[0], b.col[1], b.col[2], a, b.add); return;
    }
    let w = h; if (b.flap) { const c = b.flat ? 1 : Math.cos(b.t * b.flap); w = h * Math.max(.16, Math.abs(c)); if (b.flat) h *= S * .8; }
    const lit = b.coin && !b.flat ? .72 + .5 * Math.abs(Math.cos(b.t * b.flap + .5)) : 1;
    if (b.lies && !b.soft) sprite(CELL.dot, b.x - sx + b.z * 10, b.y - oy + b.z * 5 + 1, b.size * edge * 1.5, b.size * edge * .9, 0, 0, 0, 0, .4 * a / (1 + b.z));
    sprite(b.k, x, y, w, h, b.flat && b.coin ? 0 : b.rot, b.col[0] * lit, b.col[1] * lit, b.col[2] * lit, a, b.add);
    if (b.coin && Math.abs(Math.cos(b.t * b.flap)) > .96) sprite(CELL.star, x - w * .3, y - h * .3, h * 1.1, h * 1.1, 0, 1, .92, .7, .8 * a, 1);
  }

  // ------------------------------------------------ beginning and end

  const calm = window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : { matches: false };
  still = calm.matches;
  const later = () => { stale = true; wake(); };
  try { build(); } catch (e) { return null; }

  const style = handle.getAttribute('style'), cstyle = canvas.getAttribute('style');
  Object.assign(canvas.style, air ? { position: 'absolute', left: 0, top: 0, width: '100%', height: `${100 + 200 * air}vh` } : { width: '100%', height: '100%' });
  Object.assign(handle.style, {
    touchAction: 'none', cursor: 'grab', userSelect: 'none', webkitUserSelect: 'none', webkitTouchCallout: 'none',
    webkitTapHighlightColor: 'transparent', visibility: 'hidden'
  });
  tidy.push(() => {
    if (cstyle === null) canvas.removeAttribute('style'); else canvas.setAttribute('style', cstyle);
    if (style === null) handle.removeAttribute('style'); else handle.setAttribute('style', style);
    handle.style.visibility = 'hidden';      // without the die there is nothing to take hold of
  });

  listen(window, 'scroll', wake, { passive: true });
  listen(window, 'resize', later); listen(window, 'load', later);
  if (document.fonts) listen(document.fonts, 'loadingdone', later);      // letters of another width push along whatever stands beside them
  listen(document, 'visibilitychange', () => { if (document.hidden) { cancelAnimationFrame(raf); clearTimeout(timer); raf = timer = 0; last = 0; } else wake(); });
  if (calm.addEventListener) listen(calm, 'change', () => { still = calm.matches; wake(); });
  listen(canvas, 'webglcontextlost', e => {
    e.preventDefault(); lost = true; cancelAnimationFrame(raf); clearTimeout(timer); raf = timer = 0; let patience = 6;
    const wait = () => {
      if (!lost || dead) return;
      if (document.hidden || patience--) setTimeout(wait, 1000); else fail(new Error('the graphics card did not come back'));
    };
    wait();
  });
  listen(canvas, 'webglcontextrestored', () => { lost = false; try { made = false; build(); linked(true); } catch (e) { fail(e); return; } last = 0; wake(); });
  if (window.ResizeObserver) {
    // the size of the view changes after the frame's scripts have run: draw at once, or it would flash empty
    const eye = new ResizeObserver(() => { if (!dead && !lost && measure()) { draw(); later(); } }), body = new ResizeObserver(later);
    eye.observe(canvas); body.observe(document.body); tidy.push(() => { eye.disconnect(); body.disconnect(); });
  }

  function stop() {
    if (dead) return;
    dead = true; cancelAnimationFrame(raf); clearTimeout(timer); raf = timer = 0; pull.on = false; tidy.splice(0).reverse().forEach(f => f()); sfx.close();
    if (!lost) {
      gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT);
      [atlas, cracks, ...[...Object.values(skins), ...Object.values(sheets)].flatMap(i => i.tex || [])].forEach(t => gl.deleteTexture(t));
      buffer.forEach(b => gl.deleteBuffer(b)); Object.values(programs).forEach(p => gl.deleteProgram(p.program));
    }
  }
  function fail(e) { stop(); table.failed = true; tell('fail', e); }      // too late for start() to say null

  relayout();
  const first = stops[Math.max(0, reader())] || stops[0];
  new Set(packs.filter(p => p.stop === stops.indexOf(first)).map(p => p.name)).forEach(getSheet);
  const cards = () => new Promise((yes, no) => { const look = () => { try { if (dead || linked()) yes(); else setTimeout(look, 16); } catch (e) { no(e); } }; look(); });
  if (first) Promise.all([getSkin(first.skin), cards()]).then(() => {
    if (dead) return; ready = true; relayout(); tell('ready'); new Set(packs.map(p => p.name)).forEach(getSheet);
    // the other coats follow one by one; until one is there the die keeps what it wears
    [...new Set(stops.map(s => s.skin))].reduce((p, n) => p.then(() => getSkin(n)).then(() => {
      if (!dead) wake();
    }, () => {}), Promise.resolve());
  }, e => { if (!dead) fail(e); });
  wake();

  const table = {
    get sound() { return sfx.on; }, set sound(v) { sfx.on = v; },
    relayout, stop, demo, shoot: (dx, dy) => launch(+dx || 0, +dy || 0),
    get state() { return { x: die.x, y: die.y - C * edge / 2, face: faceUp(pose()), rolling: moving(), stop: goal < 0 ? null : goal, killed, flicks: die.flicks }; },
    // for the tests: what is really drawn, and what it costs
    probe: () => {
      const v = shapeNow();
      return {
        m: v.m, r: v.r, high: v.high, mode: die.mode, skin: die.skin, v: die.v, z: die.z, a: die.a, edge, frames, mean: spent / Math.max(1, frames),
        worst, awake: !!(raf || timer), pull: pull.k, lean: pull.lean, bits: bits.length, marks: marks.map(m => m.kind), still,
        mobs: packs.map(p => ({
          kind: p.name, stop: p.stop, standing: p.mobs.filter(m => !m.state).length,
          all: p.mobs.map(m => ({ x: m.x, y: m.y, state: m.state, view: m.view, hp: m.hp }))
        }))
      };
    },
  };
  return table;
}

window.Table = { start, KINDS };      // KINDS: a page may add monsters of its own
})();
