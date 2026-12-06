// LIGHTHOUSE · BIM tương tác (three.js r180)
// Mô hình: model/lh.json + arch.bin / interior.bin / plant.bin (meshopt). Mỗi vật thể có mã riêng (elid):
// trạng thái từng vật thể (ẩn, tô sáng, mô phỏng lắp ghép, tách lớp) nằm trong DataTexture, đọc trong vertex shader.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';

const $ = s => document.querySelector(s);
const V = a => new THREE.Vector3(a[0], a[1], a[2]);
const enc = u => encodeURI(u);
const fmtN = (x, d = 0) => (+x).toLocaleString(LOCALE, { maximumFractionDigits: d, minimumFractionDigits: d });
const LANG = (() => { const q = new URLSearchParams(location.search).get('lang'); let l = q; try { l = l || localStorage.getItem('lh_lang'); } catch (e) { } return l === 'ja' ? 'ja' : (l === 'vi' ? 'vi' : (/^ja/i.test(navigator.language) ? 'ja' : 'vi')); })();
const LOCALE = LANG === 'ja' ? 'ja-JP' : 'vi-VN', VOICEDIR = LANG === 'ja' ? 'audio/voice_ja' : 'audio/voice';
document.documentElement.lang = LANG;
// ---- dịch giao diện: thay cụm từ tiếng Việt bằng tiếng Nhật trên mọi chữ hiển thị (kể cả chữ sinh động)
let TR = null;
function makeTranslator(dict) {
  const keys = Object.keys(dict).sort((a, b) => b.length - a.length);
  const escRe = k => k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp('(?<![\\p{L}])(' + keys.map(escRe).join('|') + ')(?![\\p{L}])', 'gu');
  return t => t && /[A-Za-z\u00C0-\u1EF9]/.test(t) ? t.replace(re, m => dict[m]) : t;
}
function translateNode(root) {
  if (!TR) return;
  const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let n = w.nextNode(); n; n = w.nextNode()) { const v = TR(n.nodeValue); if (v !== n.nodeValue) n.nodeValue = v; }
  if (root.querySelectorAll) root.querySelectorAll('[title],[placeholder]').forEach(e => {
    if (e.title) e.title = TR(e.title); if (e.placeholder) e.placeholder = TR(e.placeholder);
  });
}
const tStr = t => (TR ? TR(t) : t);
const dayTxt = d => LANG === 'ja' ? `${d}日目` : `ngày ${d}`;
const MOBILE = matchMedia('(max-width:760px), (pointer:coarse) and (max-width:1024px)').matches;
const QP = new URLSearchParams(location.search);
const LITE = QP.get('lite') === '1' || (MOBILE && QP.get('full') !== '1');      // điện thoại: bản mô hình nhẹ
const MODEL = LITE ? 'model/lite/' : 'model/';
let dirty = 3;                                    // chỉ vẽ lại khi có thay đổi
const invalidate = (n = 2) => { dirty = Math.max(dirty, n); };
const S = { scenes: [], kb: null, B: null, voice: {}, cur: -1, night: false, walk: false, tour: null, renders: {}, cmp: false, ready: false,
  sel: -1, hov: -1, iso: null, mode: '', explored: new Set(), ms: new Set() };
const CENTER = new THREE.Vector3(10, 5, -8.5);
const HOME = { eye: new THREE.Vector3(46, 24, 36), target: new THREE.Vector3(10, 4.5, -8.5), fov: 45 };
const getJSON = async (u, d) => { try { const r = await fetch(u, { cache: 'no-cache' }); if (!r.ok) throw 0; return await r.json(); } catch (e) { return d; } };

// ================================================================== renderer / scene
const canvas = $('#cv');
const R = new THREE.WebGLRenderer({ canvas, antialias: !LITE, powerPreference: 'high-performance' });
R.setPixelRatio(Math.min(devicePixelRatio, LITE ? 1.25 : 2));
R.toneMapping = THREE.ACESFilmicToneMapping; R.toneMappingExposure = 1.0;
R.shadowMap.type = THREE.PCFSoftShadowMap; R.shadowMap.enabled = false;
const scene = new THREE.Scene();
const DAY_BG = new THREE.Color(0xc9d9e8), NIGHT_BG = new THREE.Color(0x0a1020);
scene.background = DAY_BG.clone();
const cam = new THREE.PerspectiveCamera(50, 1, 0.08, 4000); cam.position.copy(HOME.eye);
const ctl = new OrbitControls(cam, canvas);
ctl.enableDamping = true; ctl.dampingFactor = 0.08; ctl.screenSpacePanning = true; ctl.zoomToCursor = true;
ctl.minDistance = 0.15; ctl.maxDistance = 700; ctl.target.copy(HOME.target); ctl.update();
ctl.addEventListener('change', () => invalidate());
const pm = new THREE.PMREMGenerator(R);
scene.environment = pm.fromScene(new RoomEnvironment(), 0.04).texture; scene.environmentIntensity = 0.55;
const hemi = new THREE.HemisphereLight(0xeaf2ff, 0x6b5d4f, 1.1); scene.add(hemi);
const sun = new THREE.DirectionalLight(0xfff0da, 2.6);
sun.shadow.mapSize.set(4096, 4096); sun.shadow.bias = -0.0003; sun.shadow.normalBias = 0.03;
Object.assign(sun.shadow.camera, { left: -32, right: 32, top: 32, bottom: -32, near: 1, far: 220 });
scene.add(sun, sun.target); sun.target.position.copy(CENTER);
const nightLights = [];
const resize = () => { const w = innerWidth, h = innerHeight; R.setSize(w, h, false); cam.aspect = w / h; cam.updateProjectionMatrix(); invalidate(); };
addEventListener('resize', resize); resize();
const clipFloor = new THREE.Plane(new THREE.Vector3(0, -1, 0), 0);
const clipSec = new THREE.Plane(new THREE.Vector3(0, 0, -1), -9);
function setClip(kind, h) {
  if (kind === 'floor') { clipFloor.constant = h; R.clippingPlanes = [clipFloor]; }
  else if (kind === 'sec') R.clippingPlanes = [clipSec];
  else R.clippingPlanes = [];
  invalidate();
}

// ================================================================== trạng thái từng vật thể (shader)
const U = {
  uState: { value: null }, uInfo: { value: null }, uTexW: { value: 256 }, uDay: { value: 1e6 }, uAnim: { value: 4 },
  uDrop: { value: 7 }, uExplode: { value: 0 }, uLvGap: { value: 6 }, uCatMode: { value: 0 },
  uCatCols: { value: Array.from({ length: 16 }, () => new THREE.Color()) }
};
let stateArr, stateTex, infoArr;
function initStateTex(n, units) {
  const W = 256, H = Math.ceil(n / W);
  stateArr = new Float32Array(W * H * 4); infoArr = new Float32Array(W * H * 4);
  units.forEach((u, i) => {
    const lnd = S.B.cats[u.c].id === 'LND';
    infoArr[i * 4] = lnd ? -100 : u.d0; infoArr[i * 4 + 1] = lnd ? 0 : u.lv; infoArr[i * 4 + 2] = u.c; infoArr[i * 4 + 3] = 1;
  });
  stateTex = new THREE.DataTexture(stateArr, W, H, THREE.RGBAFormat, THREE.FloatType); stateTex.needsUpdate = true;
  const infoTex = new THREE.DataTexture(infoArr, W, H, THREE.RGBAFormat, THREE.FloatType); infoTex.needsUpdate = true;
  U.uState.value = stateTex; U.uInfo.value = infoTex; U.uTexW.value = W;
  S.B.cats.forEach((c, i) => U.uCatCols.value[i].set(c.col));
}
const setState = (i, ch, v) => { stateArr[i * 4 + ch] = v; };
const flushState = () => { stateTex.needsUpdate = true; invalidate(); };
const VERT_DECL = /* glsl */`
attribute float elid;
uniform sampler2D uState; uniform sampler2D uInfo;
uniform float uTexW, uDay, uAnim, uDrop, uExplode, uLvGap, uCatMode;
uniform vec3 uCatCols[16];
varying float vLhHi; varying vec3 vLhCol; varying float vLhNew;
`;
const VERT_PROJ = /* glsl */`
ivec2 lc = ivec2(int(mod(elid, uTexW)), int(floor(elid / uTexW)));
vec4 lhInf = texelFetch(uInfo, lc, 0); vec4 lhSt = texelFetch(uState, lc, 0);
float lhP = clamp((uDay - lhInf.x) / uAnim, 0.0, 1.0);
float lhE = 1.0 - pow(1.0 - lhP, 3.0);
vec3 lhOff = vec3(0.0, (1.0 - lhE) * uDrop + uExplode * lhInf.y * uLvGap, 0.0);
vec4 mvPosition = vec4(transformed, 1.0);
#ifdef USE_INSTANCING
  mvPosition = instanceMatrix * mvPosition;
#endif
mvPosition.xyz += lhOff;
mvPosition = modelViewMatrix * mvPosition;
gl_Position = projectionMatrix * mvPosition;
if (lhSt.y > 0.5 || lhP <= 0.0) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
vLhHi = lhSt.x; vLhCol = uCatCols[int(lhInf.z + 0.5)]; vLhNew = (lhP > 0.0 && lhP < 1.0) ? 1.0 - lhP : 0.0;
`;
function patchMaterial(m) {
  m.onBeforeCompile = sh => {
    Object.assign(sh.uniforms, U);
    sh.vertexShader = VERT_DECL + sh.vertexShader.replace('#include <project_vertex>', VERT_PROJ)
      .replace('#include <worldpos_vertex>', '#include <worldpos_vertex>\n#if defined( USE_ENVMAP ) || defined( DISTANCE ) || defined ( USE_SHADOWMAP ) || defined ( USE_TRANSMISSION ) || NUM_SPOT_LIGHT_COORDS > 0\n worldPosition.xyz += lhOff;\n#endif');
    sh.fragmentShader = 'uniform float uCatMode;\nvarying float vLhHi; varying vec3 vLhCol; varying float vLhNew;\n' + sh.fragmentShader
      .replace('#include <color_fragment>', '#include <color_fragment>\nif (uCatMode > 0.5) diffuseColor.rgb = mix(diffuseColor.rgb, vLhCol, 0.85);')
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
if (vLhHi > 1.5) totalEmissiveRadiance += vec3(1.0, 0.45, 0.1) * 0.6; else if (vLhHi > 0.5) totalEmissiveRadiance += vec3(0.15, 0.6, 1.0) * 0.4;
totalEmissiveRadiance += vec3(1.0, 0.7, 0.25) * vLhNew * 0.9;`);
  };
  m.customProgramCacheKey = () => 'lh' + (m.transparent ? 't' : 'o');
}
const pickMat = new THREE.ShaderMaterial({
  uniforms: U, side: THREE.DoubleSide, clipping: true,
  vertexShader: VERT_DECL + `varying float vId;
#include <clipping_planes_pars_vertex>
void main(){ vec3 transformed = position; vId = elid;
${VERT_PROJ}
#include <clipping_planes_vertex>
}`,
  fragmentShader: `varying float vId;
#include <clipping_planes_pars_fragment>
void main(){
#include <clipping_planes_fragment>
float v = vId + 1.0; gl_FragColor = vec4(floor(v / 65536.0) / 255.0, mod(floor(v / 256.0), 256.0) / 255.0, mod(v, 256.0) / 255.0, 1.0); }`
});
const pickRT = new THREE.WebGLRenderTarget(1, 1);
const pickBuf = new Uint8Array(4);
const modelRoot = new THREE.Group(); scene.add(modelRoot);
const roots = { arch: new THREE.Group(), interior: new THREE.Group(), plant: new THREE.Group() };
Object.values(roots).forEach(g => modelRoot.add(g));
const allMeshes = [], transparentMeshes = [], lightMats = [];
function pick(x, y) {
  if (!allMeshes.length) return -1;
  const dpr = R.getPixelRatio();
  cam.setViewOffset(innerWidth * dpr, innerHeight * dpr, Math.floor(x * dpr), Math.floor(y * dpr), 1, 1);
  const bg = scene.background; scene.background = null; scene.overrideMaterial = pickMat;
  transparentMeshes.forEach(m => m.visible = false); helpers.visible = false;
  R.setRenderTarget(pickRT); R.setClearColor(0x000000, 1); R.clear(); R.render(scene, cam);
  R.readRenderTargetPixels(pickRT, 0, 0, 1, 1, pickBuf); R.setRenderTarget(null);
  transparentMeshes.forEach(m => m.visible = true); helpers.visible = true;
  scene.overrideMaterial = null; scene.background = bg; cam.clearViewOffset();
  const id = pickBuf[0] * 65536 + pickBuf[1] * 256 + pickBuf[2] - 1;
  return id >= 0 && id < S.B.units.length ? id : -1;
}

// ================================================================== tải mô hình
const texCache = {};
async function loadModel(onp) {
  const L = await getJSON(MODEL + 'lh.json');
  await MeshoptDecoder.ready;
  const mats = {};
  const tl = new THREE.TextureLoader();
  const mat = mi => {
    if (mats[mi]) return mats[mi];
    const d = L.mats[mi] || { c: [0.8, 0.8, 0.8], a: 1, r: 0.85, mt: 0 };
    const m = new THREE.MeshStandardMaterial({ color: new THREE.Color(d.c[0], d.c[1], d.c[2]), roughness: d.r, metalness: d.mt, side: THREE.DoubleSide, vertexColors: !!d.vc });
    if (d.tex) {
      if (!texCache[d.tex]) { const t = tl.load(MODEL + d.tex, () => invalidate()); t.colorSpace = THREE.SRGBColorSpace; t.wrapS = t.wrapT = THREE.RepeatWrapping; t.anisotropy = Math.min(8, R.capabilities.getMaxAnisotropy()); texCache[d.tex] = t; }
      m.map = texCache[d.tex];
    }
    if (d.mask) { m.alphaTest = 0.5; }
    if (d.a < 0.98) { m.transparent = true; m.opacity = d.a; m.depthWrite = false; m.envMapIntensity = 1.4; }
    if (d.glow) lightMats.push(m);
    patchMaterial(m); mats[mi] = m; return m;
  };
  const order = ['arch', 'interior', 'plant'];
  let loaded = 0; const total = order.reduce((s, f) => s + L.files[f], 0);
  for (const f of order) {
    const buf = await fetchProgress(MODEL + f + '.bin', L.files[f], n => onp && onp(f, (loaded + n) / total));
    loaded += L.files[f];
    const u8 = new Uint8Array(buf);
    const dec = (r, count, stride) => { const out = new Uint8Array(count * stride); MeshoptDecoder.decodeVertexBuffer(out, count, stride, u8.subarray(r[0], r[0] + r[1])); return out; };
    for (const b of L.batches) {
      if (b.f !== f) continue;
      const vb = dec(b.v, b.vc, 12), n = b.vc;
      const pos = new Float32Array(n * 3), nor = new Float32Array(n * 3);
      const q = new Uint16Array(vb.buffer), s8 = new Int8Array(vb.buffer);
      for (let i = 0; i < n; i++) {
        for (let j = 0; j < 3; j++) { pos[i * 3 + j] = b.lo[j] + q[i * 6 + j] / 65535 * b.ext[j]; nor[i * 3 + j] = s8[i * 12 + 8 + j] / 127; }
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      g.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
      if (b.uv) g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(dec(b.uv, n, 8).buffer), 2));
      if (b.col) { const c4 = dec(b.col, n, 4), c3 = new Uint8Array(n * 3); for (let i = 0; i < n; i++) { c3[i * 3] = c4[i * 4]; c3[i * 3 + 1] = c4[i * 4 + 1]; c3[i * 3 + 2] = c4[i * 4 + 2]; } g.setAttribute('color', new THREE.BufferAttribute(c3, 3, true)); }
      const ib = new Uint32Array(b.ic); MeshoptDecoder.decodeIndexBuffer(new Uint8Array(ib.buffer), b.ic, 4, u8.subarray(b.i[0], b.i[0] + b.i[1]));
      g.setIndex(new THREE.BufferAttribute(ib, 1));
      let mesh;
      if (b.n) {
        const im = new Float32Array(dec(b.im, b.n, 48).buffer), ii = new Uint32Array(dec(b.ii, b.n, 4).buffer);
        g.setAttribute('elid', new THREE.InstancedBufferAttribute(Float32Array.from(ii), 1));
        mesh = new THREE.InstancedMesh(g, mat(b.m), b.n);
        const M = new THREE.Matrix4();
        for (let k = 0; k < b.n; k++) {
          const e = im.subarray(k * 12, k * 12 + 12);
          M.set(e[0], e[3], e[6], e[9], e[1], e[4], e[7], e[10], e[2], e[5], e[8], e[11], 0, 0, 0, 1);
          mesh.setMatrixAt(k, M);
        }
        mesh.userData.ids = ii;
        mesh.computeBoundingSphere();
      } else {
        g.setAttribute('elid', new THREE.BufferAttribute(Float32Array.from(new Uint32Array(dec(b.id, n, 4).buffer)), 1));
        mesh = new THREE.Mesh(g, mat(b.m));
        g.computeBoundingSphere();
      }
      mesh.castShadow = mesh.receiveShadow = true; mesh.matrixAutoUpdate = false;
      roots[f].add(mesh); allMeshes.push(mesh); invalidate();
      if (mesh.material.transparent) transparentMeshes.push(mesh);
    }
    onp && onp(f, loaded / total, true);
  }
}
async function fetchProgress(url, size, onp) {
  const r = await fetch(url); if (!r.ok) throw new Error(url);
  if (!r.body || !r.body.getReader) return await r.arrayBuffer();
  const rd = r.body.getReader(); const chunks = []; let got = 0;
  for (;;) { const { done, value } = await rd.read(); if (done) break; chunks.push(value); got += value.length; onp(got); }
  const out = new Uint8Array(got); let o = 0; for (const c of chunks) { out.set(c, o); o += c.length; }
  return out.buffer;
}

// ================================================================== âm thanh
const AUD = {
  musicOn: true, voiceOn: true, base: 0.30, duck: 0.07, vol: 0, cur: null, prio: 0, ctx: null, started: false, id: 0, timer: 0, ttsBusy: false,
  init() {
    const m = new Audio('audio/music.mp3'); m.loop = true; m.preload = 'auto'; m.volume = 0; this.music = m;
    try { this.ctx = new (window.AudioContext || window.webkitAudioContext)(); } catch (e) { }
    setInterval(() => this.mix(), 50);
    if (window.speechSynthesis) speechSynthesis.getVoices();
  },
  start() { this.started = true; if (this.ctx && this.ctx.state === 'suspended') this.ctx.resume(); if (this.musicOn) this.music.play().catch(() => { }); },
  speaking() { return (this.cur && !this.cur.paused) || this.ttsBusy; },
  mix() {
    if (!this.music) return;
    const goal = this.musicOn ? (this.speaking() ? this.duck : this.base) : 0;
    this.vol += (goal - this.vol) * (goal < this.vol ? 0.25 : 0.05); this.music.volume = Math.max(0, Math.min(1, this.vol));
    if (this.musicOn && this.started && this.music.paused && !S.paused) this.music.play().catch(() => { });
  },
  stop() { this.id++; clearTimeout(this.timer); if (this.cur) { this.cur.pause(); this.cur = null; } if (window.speechSynthesis) speechSynthesis.cancel(); this.ttsBusy = false; this.prio = 0; },
  // prio: 1 rê chuột / mẹo, 2 người dùng bấm, 3 tham quan / thi công
  say(key, prio = 2, onend = null) {
    const text = S.lines[key] || '';
    if (this.speaking() && prio < this.prio) return false;
    this.stop(); const id = this.id; this.prio = prio;
    const done = () => { if (id !== this.id) return; this.cur = null; this.ttsBusy = false; this.prio = 0; onend && onend(); };
    const silent = () => { this.timer = setTimeout(done, Math.max(2500, text.length * 62)); };
    if (!text) { this.timer = setTimeout(done, 300); return true; }
    if (!this.voiceOn) { silent(); return true; }
    if (S.voice[key]) {
      const a = new Audio(`${VOICEDIR}/${key}.mp3?v=${S.voice[key]}`); this.cur = a;
      a.addEventListener('ended', done);
      a.addEventListener('error', () => { if (id === this.id) this.tts(text, done, silent); });
      a.play().catch(() => { if (id === this.id) this.tts(text, done, silent); });
    } else this.tts(text, done, silent);
    return true;
  },
  tts(text, done, silent) {
    const vs = window.speechSynthesis ? speechSynthesis.getVoices().filter(v => (LANG === 'ja' ? /^ja/i : /^vi/i).test(v.lang)) : [];
    const v = vs.find(v => (LANG === 'ja' ? /Nanami|Ayumi|Haruka|Kyoko|Google/i : /HoaiMy/i).test(v.name)) || vs[0];
    if (!v) { silent(); return; }
    this.cur = null; this.ttsBusy = true;
    const parts = text.match(/[^.!?。！？]+[.!?。！？]*/g) || [text];
    parts.forEach((p, i) => { const u = new SpeechSynthesisUtterance(p.trim()); u.lang = LOCALE; u.voice = v; if (i === parts.length - 1) { u.onend = done; u.onerror = done; } speechSynthesis.speak(u); });
  },
  pause() { if (this.cur) this.cur.pause(); if (window.speechSynthesis) speechSynthesis.pause(); this.music.pause(); },
  resume() { if (this.cur) this.cur.play().catch(() => { }); if (window.speechSynthesis) speechSynthesis.resume(); if (this.musicOn) this.music.play().catch(() => { }); },
  blip(type = 'click') {
    const c = this.ctx; if (!c || !this.voiceOn) return; const t = c.currentTime; const g = c.createGain(); g.connect(c.destination);
    const tone = (f, d, v, w = 'sine', at = 0) => { const o = c.createOscillator(); o.type = w; o.frequency.setValueAtTime(f, t + at); const gg = c.createGain(); gg.gain.setValueAtTime(0, t + at); gg.gain.linearRampToValueAtTime(v, t + at + 0.012); gg.gain.exponentialRampToValueAtTime(0.0001, t + at + d); o.connect(gg).connect(g); o.start(t + at); o.stop(t + at + d + 0.05); };
    if (type === 'hover') tone(1320, 0.1, 0.02);
    else if (type === 'click') tone(880, 0.18, 0.04);
    else if (type === 'select') { tone(660, 0.35, 0.05); tone(990, 0.45, 0.04, 'sine', 0.07); tone(1320, 0.6, 0.03, 'sine', 0.14); }
    else if (type === 'go') { tone(523, 0.4, 0.05); tone(784, 0.5, 0.04, 'sine', 0.08); tone(1047, 0.6, 0.03, 'sine', 0.16); }
    else if (type === 'badge') [523, 659, 784, 1047].forEach((f, i) => tone(f, 0.5, 0.05, 'triangle', i * 0.09));
    else if (type === 'build') { tone(196, 0.25, 0.06, 'triangle'); tone(294, 0.3, 0.035, 'sine', 0.05); }
    else if (type === 'whoosh') { const n = c.createBufferSource(), len = c.sampleRate * 1.1, b = c.createBuffer(1, len, c.sampleRate), d = b.getChannelData(0); for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.sin(Math.PI * i / len) ** 2; n.buffer = b; const f = c.createBiquadFilter(); f.type = 'bandpass'; f.frequency.setValueAtTime(250, t); f.frequency.exponentialRampToValueAtTime(1800, t + 1.0); f.Q.value = 1.1; const gg = c.createGain(); gg.gain.value = 0.05; n.connect(f).connect(gg).connect(g); n.start(t); }
  }
};

// ================================================================== phụ đề / thông báo
let capT = 0, toastT = 0;
function caption(title, text, hold = 0) {
  $('#captitle').textContent = title || ''; $('#captext').textContent = text || '';
  $('#cap').classList.toggle('on', !!(title || text)); clearTimeout(capT);
  if (hold) capT = setTimeout(() => $('#cap').classList.remove('on'), hold);
}
function toast(html, ms = 3000) { const t = $('#toast'); t.innerHTML = html; t.classList.add('on'); clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('on'), ms); }

// ================================================================== bay camera
let fly = null;
function flyTo(eye, target, fov = cam.fov, dur = 2.2, cb = null) {
  const e0 = cam.position.clone(), d = e0.distanceTo(eye);
  let ctrl = null;
  if (d > 10) {
    const mid = e0.clone().add(eye).multiplyScalar(0.5);
    const out = new THREE.Vector3(mid.x - CENTER.x, 0, mid.z - CENTER.z); if (out.lengthSq() < 1) out.set(1, 0, 1);
    ctrl = mid.add(out.normalize().multiplyScalar(Math.min(30, 8 + d * 0.5))); ctrl.y += Math.min(14, 3 + d * 0.25);
  }
  fly = { t0w: performance.now(), dur: d < 0.5 ? 0.6 : dur, e0, e1: eye.clone(), c: ctrl, t0: ctl.target.clone(), t1: target.clone(), f0: cam.fov, f1: fov, cb };
  ctl.enabled = false; AUD.blip('whoosh');
}
function stepFly() {
  if (!fly) return;
  const k = Math.min(1, (performance.now() - fly.t0w) / 1000 / fly.dur);
  const s = k < .5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2;
  if (fly.c) { const a = 1 - s; cam.position.set(0, 0, 0).addScaledVector(fly.e0, a * a).addScaledVector(fly.c, 2 * a * s).addScaledVector(fly.e1, s * s); }
  else cam.position.lerpVectors(fly.e0, fly.e1, s);
  ctl.target.lerpVectors(fly.t0, fly.t1, s); cam.fov = fly.f0 + (fly.f1 - fly.f0) * s; cam.updateProjectionMatrix(); cam.lookAt(ctl.target);
  if (k >= 1) { const cb = fly.cb; fly = null; if (!S.cmp && !S.walk) ctl.enabled = true; cb && cb(); }
}
function unitOffset(i) {
  const u = S.B.units[i], lnd = S.B.cats[u.c].id === 'LND';
  return new THREE.Vector3(0, lnd ? 0 : U.uExplode.value * u.lv * U.uLvGap.value, 0);
}
function boxOf(ids) {
  const b = new THREE.Box3(), p = new THREE.Vector3();
  ids.forEach(i => {
    const u = S.B.units[i], o = V(u.o).add(unitOffset(i));
    for (let k = 0; k < 8; k++) {
      p.copy(o); u.ax.forEach((a, j) => p.addScaledVector(V(a), (k >> j) & 1 ? 1 : -1)); b.expandByPoint(p);
    }
  });
  return b;
}
function flyToIds(ids, dur = 1.6) {
  if (!ids.length) return; const b = boxOf(ids), c = b.getCenter(new THREE.Vector3()), r = Math.max(0.6, b.getSize(new THREE.Vector3()).length() / 2);
  const dir = cam.position.clone().sub(ctl.target).normalize(); if (dir.y < 0.25) { dir.y = 0.35; dir.normalize(); }
  const d = r / Math.sin(THREE.MathUtils.degToRad(cam.fov / 2)) * 1.15;
  flyTo(c.clone().addScaledVector(dir, d), c, cam.fov, dur);
}

// ================================================================== chọn vật thể · kích thước
const helpers = new THREE.Group(); scene.add(helpers);
const dimLabels = [];
const lineMat = new THREE.LineBasicMaterial({ color: 0xff7a1a, depthTest: false, transparent: true });
const boxMat = new THREE.LineBasicMaterial({ color: 0xffb36b, depthTest: false, transparent: true, opacity: 0.85 });
function clearDims() { invalidate(); while (helpers.children.length) { const c = helpers.children.pop(); c.geometry.dispose(); } dimLabels.length = 0; $('#dims').innerHTML = ''; }
function showDims(i) {
  clearDims(); if (i < 0) return;
  const u = S.B.units[i], o = V(u.o), ax = u.ax.map(V);
  // trục chiều cao = trục có thành phần Y lớn nhất
  let hI = 0; ax.forEach((a, j) => { if (Math.abs(a.y) / (a.length() || 1) > Math.abs(ax[hI].y) / (ax[hI].length() || 1)) hI = j; });
  const others = [0, 1, 2].filter(j => j !== hI);
  const corner = s => { const p = o.clone(); ax.forEach((a, j) => p.addScaledVector(a, s[j])); return p; };
  const pts = [];
  for (let k = 0; k < 8; k++) for (let j = 0; j < 3; j++) if (!((k >> j) & 1)) {
    const s1 = [0, 1, 2].map(t => (k >> t) & 1 ? 1 : -1), s2 = s1.slice(); s2[j] = 1;
    pts.push(corner(s1), corner(s2));
  }
  helpers.add(new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints(pts), boxMat));
  const size = Math.max(...ax.map(a => a.length())) * 2;
  const gap = Math.max(0.12, size * 0.12), tick = gap * 0.35;
  const sgn = [0, 0, 0]; sgn[hI] = -1;                     // đáy
  // hướng ra phía camera
  others.forEach(j => { sgn[j] = ax[j].dot(cam.position.clone().sub(o)) > 0 ? 1 : -1; });
  const mk = (j, offDir) => {
    const s1 = sgn.slice(), s2 = sgn.slice(); s1[j] = -1; s2[j] = 1;
    const a = corner(s1), b = corner(s2), off = offDir.clone().normalize().multiplyScalar(gap);
    const A = a.clone().add(off), Bp = b.clone().add(off), tk = offDir.clone().normalize().multiplyScalar(tick);
    const seg = [a, A.clone().add(tk), b, Bp.clone().add(tk), A, Bp];
    const dirAB = Bp.clone().sub(A).normalize(), perp = tk.clone();
    [A, Bp].forEach(P => { const q = P.clone().addScaledVector(dirAB, -tick * 0.5).add(perp.clone().multiplyScalar(-0.5)); seg.push(q, q.clone().addScaledVector(dirAB, tick).add(perp)); });
    helpers.add(new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints(seg), lineMat));
    const len = Math.round(ax[j].length() * 2000);
    const el = document.createElement('div'); el.className = 'dl'; el.textContent = fmtN(len); $('#dims').appendChild(el);
    dimLabels.push({ el, p: A.clone().add(Bp).multiplyScalar(0.5) });
  };
  const outA = ax[others[0]].clone().multiplyScalar(sgn[others[0]]);
  const outB = ax[others[1]].clone().multiplyScalar(sgn[others[1]]);
  mk(others[0], outB); mk(others[1], outA);
  // chiều cao: cạnh đứng ở góc gần camera
  const s1 = sgn.slice(); s1[hI] = -1; const s2 = sgn.slice(); s2[hI] = 1;
  const a = corner(s1), b = corner(s2), off = outA.clone().normalize().add(outB.clone().normalize()).normalize().multiplyScalar(gap);
  const A = a.clone().add(off), Bp = b.clone().add(off);
  helpers.add(new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints([a, A, b, Bp, A, Bp]), lineMat));
  const el = document.createElement('div'); el.className = 'dl h'; el.textContent = fmtN(Math.round(ax[hI].length() * 2000)); $('#dims').appendChild(el);
  dimLabels.push({ el, p: A.clone().add(Bp).multiplyScalar(0.5) });
  helpers.position.copy(unitOffset(i));
}
function updateDimLabels() {
  if (!dimLabels.length) return;
  const w = innerWidth, h = innerHeight, p = new THREE.Vector3();
  const vis = S.sel >= 0 && !(stateArr[S.sel * 4 + 1] > 0.5) && U.uDay.value >= infoArr[S.sel * 4];
  helpers.visible = vis;
  dimLabels.forEach(d => {
    p.copy(d.p).add(helpers.position).project(cam);
    const on = vis && p.z < 1 && Math.abs(p.x) < 1.2 && Math.abs(p.y) < 1.2;
    d.el.style.display = on ? 'block' : 'none';
    if (on) d.el.style.transform = `translate(${(p.x + 1) / 2 * w}px,${(1 - p.y) / 2 * h}px) translate(-50%,-50%)`;
  });
}
function setHover(i) {
  if (i === S.hov) return;
  if (S.hov >= 0 && S.hov !== S.sel) setState(S.hov, 0, 0);
  S.hov = i;
  if (i >= 0 && i !== S.sel) setState(i, 0, 1);
  flushState();
  clearTimeout(S.hovT);
  if (i < 0) { $('#tip').classList.remove('on'); return; }
  const u = S.B.units[i], c = S.B.cats[u.c];
  $('#tip').innerHTML = `<b style="color:${c.col}">●</b> <b>${u.sub}</b> · ${S.B.levels[u.lv].vi}<br><span>${u.code} · ${u.dm.map(x => fmtN(x)).join(' × ')} mm</span>`;
  $('#tip').classList.add('on'); AUD.blip('hover');
  S.hovT = setTimeout(() => { if (S.hov === i && !S.tour && !S.building) AUD.say(`h_${c.id}_${S.B.levels[u.lv].id}`, 1); }, 650);
}
function select(i, speak = true) {
  if (S.sel >= 0) setState(S.sel, 0, S.sel === S.hov ? 1 : 0);
  S.sel = i;
  document.body.classList.toggle('sel-open', i >= 0);
  if (i < 0) { flushState(); clearDims(); $('#info').classList.remove('on'); return; }
  setState(i, 0, 2); flushState(); showDims(i);
  const u = S.B.units[i], c = S.B.cats[u.c], t = S.B.types[u.t], ph = S.B.phases[u.ph];
  $('#i-code').textContent = u.code; $('#i-name').innerHTML = `<b style="color:${c.col}">●</b> ${u.sub} · ${S.B.levels[u.lv].vi}`;
  const area = u.ar ? fmtN(u.ar, 2) + ' m²' : '—', vol = u.vo ? fmtN(u.vo, 3) + ' m³' : '—';
  $('#i-tab').innerHTML = `<tr><td>Kích thước</td><td><b>${u.dm.map(x => fmtN(x)).join(' × ')}</b> mm</td></tr>
    <tr><td>Nhóm</td><td>${c.vi}</td></tr><tr><td>Vật liệu</td><td>${u.mat}</td></tr>
    <tr><td>Diện tích bề mặt</td><td>${area}</td></tr><tr><td>Thể tích</td><td>${vol}</td></tr>
    <tr><td>Thi công</td><td>${ph ? ph.vi + ' · ' + dayTxt(Math.round(u.d0) + 1) : '—'}</td></tr>
    <tr><td>Cùng loại</td><td>${t.n} cấu kiện · mã loại ${t.code}</td></tr>`;
  $('#info').classList.add('on');
  $('#i-draw').innerHTML = '<div class="dwait">Đang dựng bản vẽ…</div>';
  const sel = i; setTimeout(() => { if (S.sel === sel) { try { $('#i-draw').innerHTML = drawingPanel(sel); } catch (e) { console.warn(e); $('#i-draw').innerHTML = ''; } } }, 30);
  if (speak) { AUD.say('k_' + u.t, 2); AUD.blip('select'); }
  explore(u.t);
}
function explore(t) {
  if (S.explored.has(t)) return; S.explored.add(t);
  const n = S.B.types.length, p = S.explored.size / n * 100;
  $('#prog-ring').style.setProperty('--p', p.toFixed(1)); $('#prog b').textContent = `${S.explored.size}/${n}`;
  for (const m of [5, 25, 50, 75, 100]) if (p >= m && !S.ms.has(m)) { S.ms.add(m); setTimeout(() => { AUD.blip('badge'); toast(`🏆 Đã khám phá ${m}% loại cấu kiện`); AUD.say('ms' + m, 1); }, 2500); break; }
}
function isolate(ids) {
  S.iso = ids ? new Set(ids) : null;
  for (let i = 0; i < S.B.units.length; i++) setState(i, 1, S.iso && !S.iso.has(i) ? 1 : (S.hidden?.has(S.B.units[i].c) ? 1 : 0));
  flushState(); $('#b-showall').classList.toggle('on', !!S.iso);
}
function applyCatVisibility() { isolate(S.iso ? [...S.iso] : null); }

// ================================================================== bản vẽ chi tiết (bảng bên phải + khổ A3)
let triIndex = null;
function buildTriIndex() {          // một lần: vật thể -> các đoạn tam giác trong từng lô
  triIndex = new Map();
  const add = (id, v) => { let a = triIndex.get(id); if (!a) triIndex.set(id, a = []); a.push(v); };
  for (const m of allMeshes) {
    if (m.isInstancedMesh) { const ids = m.userData.ids; for (let k = 0; k < ids.length; k++) add(ids[k], [m, k]); continue; }
    const E = m.geometry.attributes.elid.array, I = m.geometry.index.array; let cur = -1, st = 0;
    for (let t = 0; t < I.length; t += 3) { const id = E[I[t]]; if (id !== cur) { if (cur >= 0) add(cur, [m, st, t]); cur = id; st = t; } }
    if (cur >= 0) add(cur, [m, st, I.length]);
  }
}
const triCache = new Map();
function unitTriangles(i, limit = 9000) {
  if (!triIndex) buildTriIndex();
  const key = i + ':' + limit; if (triCache.has(key)) return triCache.get(key);
  const tris = [], M = new THREE.Matrix4();
  for (const r of triIndex.get(i) || []) {
    const m = r[0], P = m.geometry.attributes.position.array, I = m.geometry.index.array;
    if (r.length === 2) { m.getMatrixAt(r[1], M); for (let t = 0; t < I.length; t += 3) tris.push([0, 1, 2].map(v => new THREE.Vector3().fromArray(P, I[t + v] * 3).applyMatrix4(M))); }
    else for (let t = r[1]; t < r[2]; t += 3) tris.push([0, 1, 2].map(v => new THREE.Vector3().fromArray(P, I[t + v] * 3)));
  }
  let out = tris;
  if (tris.length > limit) { const st = tris.length / limit; out = Array.from({ length: limit }, (_, k) => tris[Math.floor(k * st)]); }
  if (triCache.size > 40) triCache.clear(); triCache.set(key, out); return out;
}
const esc = t => String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
// 3 hình chiếu theo hệ trục riêng của cấu kiện: mặt bằng, mặt đứng, mặt bên
function unitViews(i, limit) {
  const u = S.B.units[i], o = V(u.o), ax = u.ax.map(V);
  let hI = 0; ax.forEach((a, j) => { if (Math.abs(a.y) / (a.length() || 1) > Math.abs(ax[hI].y) / (ax[hI].length() || 1)) hI = j; });
  const oth = [0, 1, 2].filter(j => j !== hI);
  if (ax[oth[0]].length() < ax[oth[1]].length()) oth.reverse();        // cạnh dài nằm ngang
  const dir = ax.map(a => a.clone().normalize()), L = ax.map(a => Math.max(a.length() * 2, 0.001));
  const tris = unitTriangles(i, limit);
  const defs = [{ t: 'MẶT BẰNG', j: [oth[0], oth[1]], flip: true }, { t: 'MẶT ĐỨNG', j: [oth[0], hI] }, { t: 'MẶT BÊN', j: [oth[1], hI] }];
  return defs.map(v => {
    const polys = [];
    for (const tri of tris) {
      const p = tri.map(q => { const d = q.clone().sub(o); return [d.dot(dir[v.j[0]]), d.dot(dir[v.j[1]]) * (v.flip ? -1 : 1)]; });
      const ar = (p[1][0] - p[0][0]) * (p[2][1] - p[0][1]) - (p[2][0] - p[0][0]) * (p[1][1] - p[0][1]);
      if (Math.abs(ar) > 1e-9) polys.push(p);
    }
    return { t: v.t, w: L[v.j[0]], h: L[v.j[1]], polys };
  });
}
// vẽ 1 hình chiếu vào khung (x,y,bw,bh), tỉ lệ k (đơn vị bản vẽ / mét)
function viewG(v, x, y, bw, bh, k, fs, title) {
  const cx = x + bw / 2, cy = y + bh / 2 - fs * 0.6, X = a => cx + a * k, Y = b => cy - b * k;
  let pg = '';
  for (const p of v.polys) pg += `<polygon points="${p.map(q => X(q[0]).toFixed(2) + ',' + Y(q[1]).toFixed(2)).join(' ')}"/>`;
  const x0 = X(-v.w / 2), x1 = X(v.w / 2), y0 = Y(-v.h / 2), y1 = Y(v.h / 2), g = fs * 1.6, tk = fs * 0.5;
  const sw = fs * 0.05;
  return `<g><g fill="#ebe7e1" stroke="#3d3d3d" stroke-width="${(fs * 0.025).toFixed(3)}" stroke-linejoin="round">${pg}</g>
    <rect x="${x0}" y="${y1}" width="${x1 - x0}" height="${y0 - y1}" fill="none" stroke="#e2402f" stroke-width="${sw}" stroke-dasharray="${fs * 0.4} ${fs * 0.25}"/>
    <g stroke="#222" stroke-width="${sw}" fill="none">
      <line x1="${x0}" y1="${y0 + g}" x2="${x1}" y2="${y0 + g}"/><line x1="${x0}" y1="${y0 + tk}" x2="${x0}" y2="${y0 + g + tk}"/><line x1="${x1}" y1="${y0 + tk}" x2="${x1}" y2="${y0 + g + tk}"/>
      <line x1="${x0 - tk}" y1="${y0 + g + tk}" x2="${x0 + tk}" y2="${y0 + g - tk}"/><line x1="${x1 - tk}" y1="${y0 + g + tk}" x2="${x1 + tk}" y2="${y0 + g - tk}"/>
      <line x1="${x1 + g}" y1="${y0}" x2="${x1 + g}" y2="${y1}"/><line x1="${x1 + tk}" y1="${y0}" x2="${x1 + g + tk}" y2="${y0}"/><line x1="${x1 + tk}" y1="${y1}" x2="${x1 + g + tk}" y2="${y1}"/>
      <line x1="${x1 + g - tk}" y1="${y0 + tk}" x2="${x1 + g + tk}" y2="${y0 - tk}"/><line x1="${x1 + g - tk}" y1="${y1 + tk}" x2="${x1 + g + tk}" y2="${y1 - tk}"/></g>
    <text x="${(x0 + x1) / 2}" y="${y0 + g + fs * 1.15}" font-size="${fs}" text-anchor="middle" fill="#111">${fmtN(Math.round(v.w * 1000))}</text>
    <text x="${x1 + g + fs * 1.1}" y="${(y0 + y1) / 2}" font-size="${fs}" text-anchor="middle" fill="#111" transform="rotate(-90 ${x1 + g + fs * 1.1} ${(y0 + y1) / 2})">${fmtN(Math.round(v.h * 1000))}</text>
    <text x="${x + fs * 0.6}" y="${y + bh - fs * 0.5}" font-size="${fs * 1.05}" font-weight="700" fill="#111">${title}</text></g>`;
}
const SCALES = [1, 2, 5, 10, 20, 25, 50, 75, 100, 200, 500, 1000];
// bản vẽ thu nhỏ trong bảng thông tin
function drawingPanel(i) {
  const vs = unitViews(i, 3500), W = 360, H = 330, fs = 7.2;
  const boxes = [[0, 0, W, 160], [0, 166, W / 2 - 3, 164], [W / 2 + 3, 166, W / 2 - 3, 164]];
  // cùng một tỉ lệ cho 3 hình chiếu
  let k = Infinity;
  vs.forEach((v, n) => { const b = boxes[n]; k = Math.min(k, (b[2] - fs * 5.5) / v.w, (b[3] - fs * 5.5) / v.h); });
  const sc = SCALES.find(s => 1000 / s * (360 / 120) <= k) || 1000;     // tỉ lệ tương đương nếu in rộng 120 mm
  let g = '';
  vs.forEach((v, n) => { const b = boxes[n]; g += `<rect x="${b[0] + .5}" y="${b[1] + .5}" width="${b[2] - 1}" height="${b[3] - 1}" rx="4" fill="#fff" stroke="#d9d4cc"/>` + viewG(v, b[0], b[1], b[2], b[3], k, fs, v.t); });
  return `<svg viewBox="0 0 ${W} ${H}" xmlns="http://www.w3.org/2000/svg" font-family="Segoe UI, Arial, sans-serif">${g}</svg><div class="dsub">SD-${esc(S.B.units[i].code)} · đơn vị mm · ~TL 1:${sc} (khi in A3)</div>`;
}
function drawingSVG(i) {
  const u = S.B.units[i], c = S.B.cats[u.c], vs = unitViews(i, 9000);
  const W = 420, H = 297, fs = 3.2, boxes = [[14, 22, 128, 170], [146, 22, 128, 170], [278, 22, 128, 170]];
  const maxW = Math.max(...vs.map(v => Math.max(v.w, v.h))) * 1000;
  const sc = SCALES.find(s => maxW / s <= 128 - 30) || 1000, k = 1000 / sc;
  let body = '';
  vs.forEach((v, n) => { const b = boxes[n]; body += `<rect x="${b[0]}" y="${b[1]}" width="${b[2]}" height="${b[3]}" fill="none" stroke="#bbb" stroke-width=".25"/>` + viewG(v, b[0], b[1], b[2], b[3], k, fs, `${v.t}  TL 1:${sc}`); });
  const date = new Date().toLocaleDateString(LOCALE);
  const row = (y, kk, v) => `<text x="16" y="${y}" font-size="3" fill="#666">${esc(kk)}</text><text x="62" y="${y}" font-size="3.4">${esc(v)}</text>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="420mm" height="297mm" viewBox="0 0 ${W} ${H}" font-family="Segoe UI, Arial, sans-serif">
  <rect width="${W}" height="${H}" fill="#fff"/><rect x="8" y="8" width="${W - 16}" height="${H - 16}" fill="none" stroke="#111" stroke-width=".6"/>
  <text x="14" y="17" font-size="5.5" font-weight="800" letter-spacing="1">${esc(S.kb.project)} · BẢN VẼ CHI TIẾT CẤU KIỆN</text>
  <text x="${W - 14}" y="17" font-size="4" text-anchor="end">SD-${esc(u.code)}</text>${body}
  <line x1="8" y1="206" x2="${W - 8}" y2="206" stroke="#111" stroke-width=".4"/>
  ${row(216, 'Mã cấu kiện', u.code)}${row(224, 'Tên', u.sub + ' · ' + S.B.levels[u.lv].vi)}${row(232, 'Nhóm', c.vi)}
  ${row(240, 'Kích thước', u.dm.map(x => fmtN(x)).join(' × ') + ' mm')}${row(248, 'Vật liệu', u.mat)}
  ${row(256, 'Diện tích / thể tích', (u.ar ? fmtN(u.ar, 2) + ' m²' : '—') + ' / ' + (u.vo ? fmtN(u.vo, 3) + ' m³' : '—'))}
  ${row(264, 'Cùng loại', S.B.types[u.t].n + ' cấu kiện · mã loại ' + S.B.types[u.t].code)}
  ${row(272, 'Giai đoạn thi công', (S.B.phases[u.ph]?.vi || '—') + ' · ' + dayTxt(Math.round(u.d0) + 1))}
  <rect x="${W - 150}" y="210" width="136" height="72" fill="none" stroke="#111" stroke-width=".3"/>
  <text x="${W - 144}" y="222" font-size="5" font-weight="800">${esc(S.kb.project)}</text>
  <text x="${W - 144}" y="230" font-size="3.2">${esc(S.kb.subtitle)}</text>
  <text x="${W - 144}" y="242" font-size="3.2">Khổ giấy: A3 · Đơn vị: mm · Tỉ lệ: 1:${sc}</text>
  <text x="${W - 144}" y="250" font-size="3.2">Ngày xuất: ${date}</text>
  <text x="${W - 144}" y="262" font-size="2.8" fill="#a33">Tự động sinh từ mô hình SketchUp.</text>
  <text x="${W - 144}" y="267" font-size="2.8" fill="#a33">Kiểm tra lại trước khi dùng cho thi công / hợp đồng.</text>
  </svg>`;
}
function showSheet() {
  if (S.sel < 0) return;
  $('#sheet-body').innerHTML = drawingSVG(S.sel).replace('width="420mm" height="297mm"', 'width="100%"');
  $('#sheet-t').textContent = 'SD-' + S.B.units[S.sel].code + ' · ' + S.B.units[S.sel].sub;
  $('#sheet').classList.add('on');
}
function printDrawing() {
  if (S.sel < 0) return; const svg = drawingSVG(S.sel);
  const w = open('', '_blank'); if (!w) { toast('Trình duyệt đã chặn cửa sổ in – hãy cho phép pop-up.'); return; }
  w.document.write(tStr(`<!doctype html><html><head><meta charset="utf-8"><title>SD-${S.B.units[S.sel].code}</title><style>@page{size:A3 landscape;margin:0}body{margin:0}</style></head><body>${svg}<script>setTimeout(()=>print(),400)<\/script></body></html>`));
  w.document.close();
}
function download(blob, name) { const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 3000); }

// ================================================================== BOQ
function rateOf(row) { const v = S.rates[row.code]; return v != null ? v : row.rate; }
function buildBOQ() {
  const B = S.B; let html = '', total = 0, no = 0;
  B.cats.forEach((c, ci) => {
    const rows = B.boq.filter(r => r.c === ci); if (!rows.length) return; no++;
    let sub = 0; let body = '';
    rows.forEach((r, k) => {
      const amt = r.q * rateOf(r); sub += amt;
      body += `<tr data-b="${B.boq.indexOf(r)}"><td>${no}.${k + 1}</td><td>${r.code}</td><td>${r.desc}<small>${r.meas}</small></td><td>${r.u}</td><td class="n">${fmtN(r.q, r.u === 'm²' || r.u === 'm' ? 2 : 0)}</td>
        <td class="n"><input class="rate" data-code="${r.code}" value="${fmtN(rateOf(r))}"></td><td class="n">${fmtN(amt)}</td></tr>`;
    });
    total += sub;
    html += `<tr class="grp"><td>${no}</td><td colspan="5"><b style="color:${c.col}">●</b> ${c.vi}</td><td class="n">${fmtN(sub)}</td></tr>` + body;
  });
  $('#boq-body').innerHTML = html; $('#boq-total').textContent = fmtN(total) + ' đ';
  $('#boq-body').querySelectorAll('tr[data-b]').forEach(tr => tr.addEventListener('click', e => {
    if (e.target.tagName === 'INPUT') return;
    const r = B.boq[+tr.dataset.b]; isolate(r.units); flyToIds(r.units); AUD.blip('click');
    $('#boq-body').querySelectorAll('tr.on').forEach(x => x.classList.remove('on')); tr.classList.add('on');
  }));
  $('#boq-body').querySelectorAll('input.rate').forEach(inp => inp.addEventListener('change', () => {
    const v = +inp.value.replace(/[^\d]/g, ''); S.rates[inp.dataset.code] = v;
    try { localStorage.setItem('lh_rates', JSON.stringify(S.rates)); } catch (e) { }
    buildBOQ();
  }));
}
function boqCSV() {
  const B = S.B, rows = [['STT', 'Mã', 'Mô tả', 'Cách đo', 'ĐVT', 'Khối lượng', 'Đơn giá (tham khảo)', 'Thành tiền']];
  let no = 0;
  B.cats.forEach((c, ci) => {
    const rs = B.boq.filter(r => r.c === ci); if (!rs.length) return; no++;
    rows.push([no, '', c.vi, '', '', '', '', '']);
    rs.forEach((r, k) => rows.push([`${no}.${k + 1}`, r.code, r.desc, r.meas, r.u, r.q, rateOf(r), Math.round(r.q * rateOf(r))]));
  });
  const csv = '﻿' + rows.map(r => r.map(x => tStr(String(x)))).map(r => r.map(x => `"${String(x).replace(/"/g, '""')}"`).join(',')).join('\r\n');
  download(new Blob([csv], { type: 'text/csv;charset=utf-8' }), LANG === 'ja' ? 'BOQ_LightHouse_JA.csv' : 'BOQ_LightHouse.csv');
}

// ================================================================== mô phỏng thi công
const BUILD = { day: 0, playing: false, speed: 6, phase: -1 };
function buildGantt() {
  const B = S.B, tot = B.days; let h = '';
  B.phases.forEach((p, i) => {
    if (p.d1 <= p.d0) return;
    h += `<div class="ph" data-i="${i}"><span>${p.vi}</span><div class="trk"><i style="left:${p.d0 / tot * 100}%;width:${(p.d1 - p.d0) / tot * 100}%"></i></div></div>`;
  });
  $('#gantt').innerHTML = h + '<div id="gov"><b id="gnow"></b></div>';
  $('#gantt').querySelectorAll('.ph').forEach(el => el.addEventListener('click', () => { const p = B.phases[+el.dataset.i]; setDay(p.d0 + 0.01); BUILD.phase = -1; }));
  $('#b-day').max = tot;
}
function setDay(d) {
  BUILD.day = Math.max(0, Math.min(S.B.days + 6, d)); U.uDay.value = BUILD.day; invalidate();
  const tot = S.B.days, i = S.B.phases.findIndex(p => BUILD.day >= p.d0 && BUILD.day < p.d1);
  $('#b-day').value = Math.min(tot, BUILD.day);
  const placed = S.B.units.reduce((s, u) => s + (u.d0 <= BUILD.day ? 1 : 0), 0);
  $('#b-lbl').innerHTML = `Ngày <b>${Math.min(tot, Math.floor(BUILD.day) + 1)}</b>/${tot} · ${i >= 0 ? S.B.phases[i].vi : (BUILD.day >= tot ? 'Hoàn thành' : '')} · ${Math.round(placed / S.B.units.length * 100)}% cấu kiện`;
  $('#gnow').style.left = Math.min(100, BUILD.day / tot * 100) + '%';
  $('#gantt').querySelectorAll('.ph').forEach(el => el.classList.toggle('on', +el.dataset.i === i));
  if (i !== BUILD.phase && i >= 0) {
    BUILD.phase = i;
    if (BUILD.playing) { AUD.say(S.B.phases[i].vk, 3); caption(`Giai đoạn ${i}`, S.lines[S.B.phases[i].vk] || S.B.phases[i].vi, 6000); AUD.blip('build'); }
  }
}
function toggleBuild(on = !S.building) {
  S.building = on; $('#b-build').classList.toggle('on', on); $('#buildp').classList.toggle('on', on);
  if (on) {
    stopTour(); hideRender(); closeCompare(); if (S.walk) toggleWalk(false); setExplode(0); setClip(null); setFloorUI('ALL');
    flyTo(new THREE.Vector3(42, 26, 34), new THREE.Vector3(10, 5, -8.5), 45, 2.2);
    BUILD.phase = -1; setDay(0); BUILD.playing = false; $('#b-play').textContent = '▶';
    caption('Mô phỏng thi công', S.lines.build); AUD.say('build', 3, () => { if (S.building && !BUILD.playing) playBuild(true); });
  } else { BUILD.playing = false; U.uDay.value = 1e6; invalidate(); caption('', '', 1); }
}
function playBuild(on = !BUILD.playing) {
  BUILD.playing = on; $('#b-play').textContent = on ? '⏸' : '▶';
  if (on && BUILD.day >= S.B.days) { setDay(0); BUILD.phase = -1; }
}
function stepBuild(dt) {
  if (!S.building || !BUILD.playing) return;
  const was = BUILD.day; setDay(BUILD.day + dt * BUILD.speed);
  if (was < S.B.days + 4 && BUILD.day >= S.B.days + 4) { BUILD.playing = false; $('#b-play').textContent = '▶'; caption('Hoàn thành', S.lines.build_done); AUD.say('build_done', 3); AUD.blip('badge'); }
}

// ================================================================== tách lớp / mặt cắt / tô màu / ngày đêm
let explodeGoal = 0;
function setExplode(v) { explodeGoal = v; $('#r-explode').value = v; $('#b-explode').classList.toggle('on', v > 0.01); $('#explbox').classList.toggle('on', v > 0.01); }
function stepExplode(dt) { const e = U.uExplode.value, g = explodeGoal; if (Math.abs(e - g) > 1e-4) { invalidate(); U.uExplode.value += (g - e) * Math.min(1, dt * 4); if (S.sel >= 0) helpers.position.copy(unitOffset(S.sel)); } }
function setSection(on, h) {
  S.section = on; $('#b-sec').classList.toggle('on', on); $('#secbox').classList.toggle('on', on);
  if (on) { const v = h ?? +$('#r-sec').value; $('#r-sec').value = v; setClip('floor', v); $('#secv').textContent = (v >= 0 ? '+' : '') + v.toFixed(2) + ' m'; }
  else setClip(null);
}
function setCatMode(on) { invalidate(4); U.uCatMode.value = on ? 1 : 0; $('#b-color').classList.toggle('on', on); document.body.classList.toggle('catmode', on); }
function setTime(t) {             // 0..1 ~ 6h..19h
  S.tod = t; invalidate(); const h = 6 + t * 13; $('#todv').textContent = `${Math.floor(h)}:${String(Math.round((h % 1) * 60)).padStart(2, '0')}`;
  const az = -2.0 + t * 2.4, el = Math.sin(Math.PI * t) * 1.05 + 0.08;
  sun.position.copy(CENTER).add(new THREE.Vector3(Math.cos(az) * Math.cos(el), Math.sin(el), Math.sin(az) * Math.cos(el)).multiplyScalar(90));
  if (!S.night) { sun.intensity = 0.8 + 2.0 * Math.sin(Math.PI * t); sun.color.setHSL(0.09, 0.6, 0.62 + 0.3 * Math.sin(Math.PI * t)); }
}
function setNight(on) {
  S.night = on; invalidate(4); $('#b-night').classList.toggle('on', on);
  scene.background.copy(on ? NIGHT_BG : DAY_BG);
  hemi.intensity = on ? 0.12 : 1.1; sun.intensity = on ? 0 : 2.6;
  scene.environmentIntensity = on ? 0.12 : 0.55; R.toneMappingExposure = on ? 1.25 : 1.0;
  nightLights.forEach(l => l.visible = on);
  lightMats.forEach(m => { if (on) { m.emissive.set(0xffcf8a); m.emissiveIntensity = 1.6; } else { m.emissive.set(0x000000); m.emissiveIntensity = 1; } });
  if (!on) setTime(S.tod ?? 0.55);
}
function buildNightLights() {
  S.kb.floors.forEach(f => {
    if (f.z == null) return;
    [[6, 5], [14, 11], [6, 12], [15, 5]].forEach(([x, y]) => { const l = new THREE.PointLight(0xffc98f, 18, 14, 1.6); l.position.set(x, f.z + 2.5, -y); l.visible = false; scene.add(l); nightLights.push(l); });
  });
}
function setShadows(on) { invalidate(4); R.shadowMap.enabled = on; sun.castShadow = on; $('#b-shadow').classList.toggle('on', on); allMeshes.forEach(m => m.material.needsUpdate = true); }

// ================================================================== không gian (Scene) · render · so sánh
function tourItem(i) { return S.kb.tour.find(t => t.scene === S.scenes[i].name); }
function sceneView(i) {
  const sc = S.scenes[i], it = tourItem(i) || {};
  const eye = V(sc.eye), tgt = V(sc.target), dir = tgt.clone().sub(eye).normalize();
  if (!sc.perspective) {
    const fov = 25, t = new THREE.Vector3(tgt.x, tgt.y, CENTER.z);
    const d = (sc.ortho_h || 30) / 2 / Math.tan(THREE.MathUtils.degToRad(fov / 2)) * 1.05;
    return { eye: t.clone().addScaledVector(dir, -d), target: t, fov, sec: true };
  }
  const exterior = it.floor === 'ALL';
  return { eye, target: eye.clone().addScaledVector(dir, exterior ? Math.min(eye.distanceTo(tgt), 60) : 2.5), fov: sc.fov, sec: false };
}
function rendersOf(i) { return (i >= 0 && S.renders[S.scenes[i].name]) || []; }
function imageOf(i, k = 0) { const r = rendersOf(i); if (r.length) return { url: enc(r[Math.min(k, r.length - 1)]), render: true }; return (tourItem(i) || {}).image ? { url: enc('scenes/' + S.scenes[i].file), render: false } : null; }
function thumbOf(i) { const r = rendersOf(i); return enc(r.length ? 'thumbs/r_' + r[0].split('/').pop() : 'thumbs/' + S.scenes[i].file); }
const RV = { on: false, i: -1, k: 0, front: 0, cycle: 0 };
function showRender(i, k = 0, auto = false) {
  const list = rendersOf(i); if (!list.length) return false;
  RV.i = i; RV.k = (k + list.length) % list.length; const url = enc(list[RV.k]);
  const imgs = [$('#rva'), $('#rvb')], next = imgs[1 - RV.front], prev = imgs[RV.front];
  next.onload = () => { prev.classList.remove('on'); void next.offsetWidth; next.classList.add('on'); $('#rvbg').style.backgroundImage = `url("${url}")`; };
  next.src = url; RV.front = 1 - RV.front;
  $('#rvt').textContent = (tourItem(i) || { title: S.scenes[i].name }).title; $('#rvn').textContent = list.length > 1 ? `${RV.k + 1}/${list.length}` : '';
  $('#rv-prev').style.display = $('#rv-next').style.display = list.length > 1 ? '' : 'none';
  $('#rv').classList.add('on'); $('#rvbar').classList.add('on'); $('#b-rv')?.classList.add('on');
  if (!RV.on && !auto) AUD.blip('click'); RV.on = true;
  clearInterval(RV.cycle); if (S.tour && list.length > 1) RV.cycle = setInterval(() => showRender(i, RV.k + 1, true), 6000);
  return true;
}
function hideRender() { clearInterval(RV.cycle); if (!RV.on) return; RV.on = false; $('#rv').classList.remove('on'); $('#rvbar').classList.remove('on'); $('#b-rv')?.classList.remove('on'); }
function toggleRender() { if (RV.on) hideRender(); else if (S.cur >= 0 && !showRender(S.cur, RV.i === S.cur ? RV.k : 0)) toast('Không gian này chưa có ảnh render.'); }
function goScene(i, prio = 2, onend = null, variant = 0) {
  if (S.walk) toggleWalk(false); if (S.building) toggleBuild(false);
  closeCompare(); hideRender(); setExplode(0); setSection(false);
  S.cur = i; const it = tourItem(i) || { title: S.scenes[i].name, key: '' };
  document.querySelectorAll('.it').forEach(e => e.classList.toggle('on', +e.dataset.i === i));
  document.querySelector(`.it[data-i="${i}"]`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  const v = sceneView(i); setFloorUI('ALL'); setClip(v.sec ? 'sec' : null);
  flyTo(v.eye, v.target, v.fov, 2.4, () => { if (rendersOf(i).length && S.cur === i) setTimeout(() => { if (S.cur === i && !S.walk && !fly) showRender(i, variant, true); }, 350); });
  caption(it.title, S.lines[it.key] || '');
  AUD.say(it.key, prio, () => { if (!S.tour) caption(it.title, S.lines[it.key] || '', 1800); onend && onend(); });
}
function openCompare() {
  if (S.cur < 0) { toast('Hãy chọn một không gian ở danh sách bên trái trước.'); return; }
  const img = imageOf(S.cur, RV.i === S.cur ? RV.k : 0); hideRender(); if (!img) return;
  const v = sceneView(S.cur); S.cmp = true; ctl.enabled = false; fly = null;
  cam.position.copy(v.eye); ctl.target.copy(v.target); cam.fov = v.fov; cam.updateProjectionMatrix(); cam.lookAt(v.target);
  $('#cmpimg').src = img.url; $('#cmplab').textContent = img.render ? 'Render' : 'Ảnh SketchUp';
  $('#cmp').classList.add('on'); $('#cmpui').classList.add('on'); $('#cmpline').style.display = 'block'; setCmp(+$('#cmpr').value);
}
function setCmp(p) { $('#cmp').style.clipPath = `inset(0 0 0 ${p}%)`; $('#cmpline').style.left = p + '%'; }
function closeCompare() { if (!S.cmp) return; S.cmp = false; $('#cmp').classList.remove('on'); $('#cmpui').classList.remove('on'); $('#cmpline').style.display = 'none'; if (!fly && !S.walk) ctl.enabled = true; }

// ================================================================== tầng
function floorById(id) { return S.kb.floors.find(f => f.id === id); }
function setFloorUI(id) { document.querySelectorAll('[data-floor]').forEach(b => b.classList.toggle('on', b.dataset.floor === id)); }
function setFloor(id) {
  stopTour(); closeCompare(); hideRender(); if (S.walk) toggleWalk(false);
  const f = floorById(id); setFloorUI(id);
  if (!f || f.z == null) { setSection(false); flyTo(HOME.eye, HOME.target, HOME.fov); }
  else { setSection(true, f.z + 1.7); const t = new THREE.Vector3(CENTER.x, f.z, CENTER.z); flyTo(t.clone().add(new THREE.Vector3(16, 27, 21)), t, 45); }
  caption(f ? f.label + ' · ' + f.sub : '', S.lines[f?.key] || ''); AUD.say(f?.key, 2, () => caption(f.label + ' · ' + f.sub, S.lines[f.key], 1500));
}

// ================================================================== tham quan
function startTour() {
  if (S.tour) { pauseTour(); return; }
  if (S.building) toggleBuild(false);
  closeCompare(); S.tour = { k: -1, paused: false }; $('#tourbar').classList.add('on'); $('#b-tour').classList.add('on');
  caption('Tham quan', S.lines.tour_start); AUD.say('tour_start', 3, () => tourStep(1));
}
function tourStep(d) {
  const T = S.tour; if (!T) return; clearTimeout(T.timer);
  T.k += d; const list = S.kb.tour; hideRender(); if (T.k < 0) T.k = 0;
  if (T.k >= list.length) { stopTour(); flyTo(HOME.eye, HOME.target, HOME.fov); caption('Kết thúc', S.lines.tour_end); AUD.say('tour_end', 3, () => caption('', '', 1)); return; }
  $('#tlabel').textContent = `${T.k + 1}/${list.length}`; $('#tprog i').style.width = ((T.k + 1) / list.length * 100) + '%';
  const i = S.scenes.findIndex(s => s.name === list[T.k].scene); if (i < 0) { tourStep(1); return; }
  goScene(i, 3, () => { if (S.tour === T && !T.paused) T.timer = setTimeout(() => tourStep(1), 1500); });
}
function pauseTour() { const T = S.tour; if (!T) return; T.paused = !T.paused; S.paused = T.paused; $('#t-pause').textContent = T.paused ? '▶' : '⏸'; if (T.paused) { clearTimeout(T.timer); AUD.pause(); } else { AUD.resume(); if (!AUD.speaking()) tourStep(1); } }
function stopTour() {
  const T = S.tour; if (!T) return; clearTimeout(T.timer); S.tour = null; S.paused = false;
  $('#tourbar').classList.remove('on'); $('#b-tour').classList.remove('on'); $('#t-pause').textContent = '⏸'; clearInterval(RV.cycle);
  AUD.stop(); if (AUD.musicOn) AUD.music.play().catch(() => { });
}

// ================================================================== đi bộ
const keys = new Set(); let yaw = 0, pitch = 0, drag = null;
function floorUnder(y) { let z = S.kb.floors[1].z; S.kb.floors.forEach(f => { if (f.z != null && y >= f.z + 0.4) z = f.z; }); return z; }
function toggleWalk(on = !S.walk) {
  if (on === S.walk) return;
  S.walk = on; $('#b-walk').classList.toggle('on', on); $('#walkhint').style.display = on ? 'block' : 'none';
  if (on) {
    stopTour(); closeCompare(); hideRender(); if (S.building) toggleBuild(false); setExplode(0); fly = null; ctl.enabled = false; setSection(false); setFloorUI('ALL');
    const p = cam.position, inside = p.x > -1 && p.x < 21 && p.z < 1 && p.z > -17 && p.y > -4 && p.y < 17;
    if (!inside) { const i = S.scenes.findIndex(s => s.name === '1F.01'); if (i >= 0) { const v = sceneView(i); cam.position.copy(v.eye); ctl.target.copy(v.target); } }
    cam.position.y = floorUnder(cam.position.y) + 1.6;
    const d = ctl.target.clone().sub(cam.position).normalize(); yaw = Math.atan2(-d.x, -d.z); pitch = 0; cam.fov = 70; cam.updateProjectionMatrix();
    caption('Đi bộ', S.lines.walk, 6000); AUD.say('walk', 2);
  } else { const d = new THREE.Vector3(0, 0, -1).applyEuler(cam.rotation); ctl.target.copy(cam.position).addScaledVector(d, 2.5); ctl.enabled = true; ctl.update(); }
}
function stepWalk(dt) {
  if (!S.walk) return;
  const sp = (keys.has('shift') ? 5 : 2.2) * dt, f = new THREE.Vector3(-Math.sin(yaw), 0, -Math.cos(yaw)), r = new THREE.Vector3(Math.cos(yaw), 0, -Math.sin(yaw));
  if (keys.has('w') || keys.has('arrowup')) cam.position.addScaledVector(f, sp);
  if (keys.has('s') || keys.has('arrowdown')) cam.position.addScaledVector(f, -sp);
  if (keys.has('a') || keys.has('arrowleft')) cam.position.addScaledVector(r, -sp);
  if (keys.has('d') || keys.has('arrowright')) cam.position.addScaledVector(r, sp);
  if (keys.has('e')) cam.position.y += 1.6 * dt; if (keys.has('q')) cam.position.y -= 1.6 * dt;
  cam.rotation.set(pitch, yaw, 0, 'YXZ');
}

// ================================================================== chuột: rê · bấm · bấm đúp
let down = null, mouse = null, needPick = false, lastPick = 0;
canvas.addEventListener('pointerdown', e => {
  down = { x: e.clientX, y: e.clientY, t: performance.now() };
  if (S.tour && !S.tour.paused) stopTour();
  if (S.walk) { drag = { x: e.clientX, y: e.clientY }; canvas.setPointerCapture(e.pointerId); }
  setHover(-1);
});
canvas.addEventListener('pointermove', e => {
  mouse = { x: e.clientX, y: e.clientY };
  if (S.walk && drag) { yaw -= (e.clientX - drag.x) * 0.0035; pitch = THREE.MathUtils.clamp(pitch - (e.clientY - drag.y) * 0.0035, -1.45, 1.45); drag = { x: e.clientX, y: e.clientY }; return; }
  if (!down) needPick = true;
  $('#tip').style.transform = `translate(${e.clientX + 16}px,${e.clientY + 14}px)`;
});
canvas.addEventListener('pointerleave', () => { mouse = null; setHover(-1); });
canvas.addEventListener('pointerup', e => {
  drag = null; if (!down) return;
  const moved = Math.hypot(e.clientX - down.x, e.clientY - down.y); down = null;
  if (moved > 5 || S.walk || !S.ready || e.button !== 0) return;
  const id = pick(e.clientX, e.clientY);
  select(id);
});
canvas.addEventListener('dblclick', e => { const id = pick(e.clientX, e.clientY); if (id >= 0) { select(id, false); flyToIds([id], 1.2); } });

// ================================================================== giao diện
function buildUI() {
  // danh sách không gian
  const L = $('#list'); L.innerHTML = ''; let grp = null;
  S.kb.tour.forEach(t => {
    const i = S.scenes.findIndex(s => s.name === t.scene); if (i < 0) return;
    if (t.floor !== grp) { grp = t.floor; const f = floorById(grp); const h = document.createElement('div'); h.className = 'grp'; h.textContent = grp === 'ALL' ? 'Tổng thể' : `${f.label} · ${f.sub}`; L.appendChild(h); }
    const d = document.createElement('div'); d.className = 'it'; d.dataset.i = i;
    d.innerHTML = `<img loading="lazy" src="${thumbOf(i)}" alt=""><div class="n">${t.title}<small>${S.scenes[i].name}${rendersOf(i).length ? ' · 📷 ' + rendersOf(i).length : ''}</small></div>`;
    d.onclick = () => { stopTour(); AUD.blip('click'); if (MOBILE) setMenu(false); goScene(i); };
    L.appendChild(d);
  });
  // nhóm cấu kiện
  const C = $('#cats'); C.innerHTML = '';
  S.B.cats.forEach((c, ci) => {
    if (!c.n) return;
    const row = document.createElement('div'); row.className = 'cat'; row.dataset.ci = ci;
    row.innerHTML = `<span class="dot" style="background:${c.col}"></span><span class="cn">${c.vi}</span><span class="cc">${c.n}</span><button class="eye" title="Ẩn/hiện">👁</button>`;
    row.querySelector('.cn').onclick = () => {
      const ids = []; S.B.units.forEach((u, i) => { if (u.c === ci) ids.push(i); });
      const same = S.isoCat === ci; S.isoCat = same ? null : ci;
      document.querySelectorAll('.cat').forEach(r => r.classList.toggle('on', !same && +r.dataset.ci === ci));
      if (MOBILE) setMenu(false);
      if (same) isolate(null); else { isolate(ids); flyToIds(ids); }
      caption(c.vi, S.lines[c.vk] || ''); AUD.say(c.vk, 2); AUD.blip('select');
    };
    row.querySelector('.eye').onclick = e => {
      e.stopPropagation(); S.hidden = S.hidden || new Set();
      if (S.hidden.has(ci)) S.hidden.delete(ci); else S.hidden.add(ci);
      row.classList.toggle('off', S.hidden.has(ci)); applyCatVisibility();
      if (c.id === 'PLT') roots.plant.visible = !S.hidden.has(ci);
      invalidate();
    };
    C.appendChild(row);
  });
  // tầng
  const Bt = $('#floors'); Bt.innerHTML = '';
  S.kb.floors.forEach((f, n) => { const b = document.createElement('button'); b.className = 'btn' + (f.id === 'ALL' ? ' on' : ''); b.dataset.floor = f.id; b.title = `${f.label} · ${f.sub} (phím ${n})`; b.textContent = f.label; b.onclick = () => { AUD.blip('click'); setFloor(f.id); }; Bt.appendChild(b); });
  // thư viện ảnh
  const G = $('#gal'); G.innerHTML = '';
  S.kb.tour.forEach(t => {
    const i = S.scenes.findIndex(s => s.name === t.scene); if (i < 0) return; const r = rendersOf(i);
    r.forEach((u, k) => { const d = document.createElement('div'); d.innerHTML = `<img loading="lazy" src="${enc('thumbs/r_' + u.split('/').pop())}" alt=""><span>${t.title}</span><em>${r.length > 1 ? `RENDER ${k + 1}/${r.length}` : 'RENDER'}</em>`; d.onclick = () => { $('#gallery').classList.remove('on'); stopTour(); goScene(i, 2, null, k); }; G.appendChild(d); });
  });
  $('#prog b').textContent = `0/${S.B.types.length}`;
  buildGantt(); buildBOQ();
}
function search(q) {
  const box = $('#sres'); q = q.trim().toLowerCase();
  if (q.length < 2) { box.innerHTML = ''; return; }
  const B = S.B, res = [];
  for (let i = 0; i < B.units.length && res.length < 40; i++) {
    const u = B.units[i]; const s = (u.code + ' ' + u.sub + ' ' + B.cats[u.c].vi + ' ' + B.levels[u.lv].vi + ' ' + u.mat).toLowerCase();
    if (s.includes(q)) res.push(i);
  }
  box.innerHTML = res.length ? res.map(i => { const u = B.units[i]; return `<div data-i="${i}"><b style="color:${B.cats[u.c].col}">●</b> ${u.sub} · ${B.levels[u.lv].vi}<small>${u.code}</small></div>`; }).join('') : '<div class="none">Không tìm thấy</div>';
  box.querySelectorAll('[data-i]').forEach(d => d.onclick = () => { const i = +d.dataset.i; if (MOBILE) setMenu(false); select(i); flyToIds([i]); });
}
const tg = (id, fn) => $(id).addEventListener('click', () => { AUD.blip('click'); fn(); });
function setMenu(on) { $('#left').classList.toggle('hide', !on); $('#scrim').classList.toggle('on', on && MOBILE); $('#b-menu').classList.toggle('on', on); }
tg('#b-menu', () => setMenu($('#left').classList.contains('hide')));
$('#scrim').addEventListener('click', () => setMenu(false));
if (MOBILE) setMenu(false);
tg('#b-home', () => { stopTour(); closeCompare(); hideRender(); if (S.walk) toggleWalk(false); if (S.building) toggleBuild(false); setExplode(0); setSection(false); setFloorUI('ALL'); isolate(null); select(-1); flyTo(HOME.eye, HOME.target, HOME.fov); caption('Toàn cảnh', S.lines.exterior, 4000); AUD.say('exterior', 2); });
tg('#b-explode', () => { const on = explodeGoal < 0.01; if (S.building) toggleBuild(false); setExplode(on ? 0.6 : 0); if (on) { flyTo(new THREE.Vector3(58, 40, 46), new THREE.Vector3(10, 18, -8.5), 45); caption('Tách lớp', S.lines.explode, 6000); AUD.say('explode', 2); } });
tg('#b-build', () => toggleBuild());
tg('#b-sec', () => { setSection(!S.section); if (S.section) { caption('Mặt cắt', S.lines.section, 5000); AUD.say('section', 2); } });
tg('#b-color', () => { setCatMode(U.uCatMode.value < 0.5); if (U.uCatMode.value > 0.5) { caption('Tô màu nhóm', S.lines.color, 5000); AUD.say('color', 2); } });
tg('#b-tour', startTour);
tg('#b-walk', () => toggleWalk());
tg('#b-boq', () => { $('#boq').classList.toggle('on'); $('#b-boq').classList.toggle('on', $('#boq').classList.contains('on')); if ($('#boq').classList.contains('on')) AUD.say('boq', 2); });
tg('#b-gal', () => $('#gallery').classList.add('on'));
tg('#b-night', () => { setNight(!S.night); AUD.say(S.night ? 'night' : 'day', 1); caption(S.night ? 'Ban đêm' : 'Ban ngày', S.lines[S.night ? 'night' : 'day'], 4000); });
tg('#b-shadow', () => setShadows(!R.shadowMap.enabled));
tg('#b-music', () => { AUD.musicOn = !AUD.musicOn; $('#b-music').classList.toggle('on', AUD.musicOn); if (AUD.musicOn) AUD.music.play().catch(() => { }); });
tg('#b-voice', () => { AUD.voiceOn = !AUD.voiceOn; $('#b-voice').classList.toggle('on', AUD.voiceOn); if (!AUD.voiceOn) AUD.stop(); });
tg('#b-full', () => document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen().catch(() => { }));
tg('#b-help', () => { $('#help').classList.add('on'); AUD.say('help', 2); });
tg('#b-showall', () => { S.isoCat = null; document.querySelectorAll('.cat').forEach(r => r.classList.remove('on')); isolate(null); });
tg('#b-rv', toggleRender); tg('#b-cmp', () => (S.cmp ? closeCompare() : openCompare()));
tg('#t-prev', () => { if (S.tour) { S.tour.paused = false; S.paused = false; $('#t-pause').textContent = '⏸'; tourStep(-1); } });
tg('#t-next', () => { if (S.tour) { S.tour.paused = false; S.paused = false; $('#t-pause').textContent = '⏸'; tourStep(1); } });
tg('#t-pause', pauseTour); tg('#t-stop', stopTour);
tg('#cmpx', closeCompare);
tg('#rv-3d', () => { stopTour(); hideRender(); }); tg('#rv-prev', () => showRender(RV.i, RV.k - 1)); tg('#rv-next', () => showRender(RV.i, RV.k + 1));
tg('#rv-cmp', () => { stopTour(); openCompare(); }); tg('#rv-fit', () => $('#rv').classList.toggle('fill'));
['#rva', '#rvb'].forEach(s => $(s).addEventListener('click', () => { stopTour(); hideRender(); }));
tg('#i-say', () => S.sel >= 0 && AUD.say('k_' + S.B.units[S.sel].t, 2));
tg('#i-iso', () => { if (S.sel >= 0) { isolate([S.sel]); AUD.say('isolate', 1); } });
tg('#i-zoom', () => S.sel >= 0 && flyToIds([S.sel], 1.2));
tg('#i-same', () => { if (S.sel < 0) return; const t = S.B.units[S.sel].t, ids = []; S.B.units.forEach((u, i) => { if (u.t === t) ids.push(i); }); isolate(ids); flyToIds(ids); toast(`${ids.length} cấu kiện cùng loại`); });
tg('#i-print', printDrawing);
tg('#i-big', showSheet); $('#i-draw').addEventListener('click', showSheet);
tg('#sheet-print', printDrawing);
tg('#sheet-svg', () => $('#i-svg').click());
tg('#i-svg', () => { if (S.sel >= 0) download(new Blob([tStr(drawingSVG(S.sel))], { type: 'image/svg+xml' }), 'SD-' + S.B.units[S.sel].code + '.svg'); });
tg('#i-x', () => select(-1));
tg('#boq-csv', boqCSV); tg('#boq-print', () => { const w = open('', '_blank'); if (!w) return; w.document.write(tStr(`<!doctype html><meta charset="utf-8"><title>BOQ LightHouse</title><style>body{font:12px Segoe UI,Arial}table{border-collapse:collapse;width:100%}td,th{border:1px solid #999;padding:3px 5px}td.n{text-align:right}input{border:0;width:100%;text-align:right;font:inherit}small{display:block;color:#777}.grp td{background:#eee;font-weight:700}</style><h2>BẢNG KHỐI LƯỢNG & DỰ TOÁN THAM KHẢO – LIGHTHOUSE</h2>${$('#boq table').outerHTML}<p>Tổng cộng: <b>${$('#boq-total').textContent}</b></p><script>setTimeout(()=>print(),300)<\/script>`)); w.document.close(); });
tg('#boq-x', () => { $('#boq').classList.remove('on'); $('#b-boq').classList.remove('on'); });
tg('#b-play', () => playBuild());
$('#b-speed').addEventListener('change', e => BUILD.speed = +e.target.value);
$('#b-day').addEventListener('input', e => { BUILD.playing = false; $('#b-play').textContent = '▶'; setDay(+e.target.value); });
$('#r-explode').addEventListener('input', e => { explodeGoal = +e.target.value; U.uExplode.value = explodeGoal; invalidate(); if (S.sel >= 0) helpers.position.copy(unitOffset(S.sel)); });
$('#r-sec').addEventListener('input', e => setSection(true, +e.target.value));
$('#r-tod').addEventListener('input', e => { if (S.night) setNight(false); setTime(+e.target.value); });
$('#cmpr').addEventListener('input', e => setCmp(+e.target.value));
$('#q').addEventListener('input', e => search(e.target.value));
document.querySelectorAll('.tabs button').forEach(b => b.addEventListener('click', () => { document.querySelectorAll('.tabs button').forEach(x => x.classList.toggle('on', x === b)); document.querySelectorAll('.tabp').forEach(p => p.classList.toggle('on', p.id === b.dataset.t)); }));
document.querySelectorAll('[data-close]').forEach(b => b.addEventListener('click', () => b.closest('.modal').classList.remove('on')));
document.querySelectorAll('.modal').forEach(m => m.addEventListener('click', e => { if (e.target === m) m.classList.remove('on'); }));
addEventListener('keydown', e => {
  if (!S.ready || e.target.tagName === 'INPUT') return;
  const k = e.key.toLowerCase(); keys.add(k);
  if (RV.on && (k === 'arrowleft' || k === 'arrowright')) { showRender(RV.i, RV.k + (k === 'arrowright' ? 1 : -1)); return; }
  if ((S.walk && 'wasdqe'.includes(k)) || k.startsWith('arrow')) { if (S.walk) e.preventDefault(); return; }
  if (k === 'escape') { document.querySelectorAll('.modal.on').forEach(m => m.classList.remove('on')); if (S.walk) toggleWalk(false); closeCompare(); hideRender(); select(-1); return; }
  const map = { ' ': () => { e.preventDefault(); startTour(); }, g: () => toggleWalk(), e: () => $('#b-explode').click(), b: () => $('#b-build').click(),
    x: () => $('#b-sec').click(), k: () => $('#b-color').click(), n: () => $('#b-night').click(), m: () => $('#b-music').click(), v: () => $('#b-voice').click(),
    f: () => $('#b-full').click(), l: () => $('#b-menu').click(), h: () => $('#b-help').click(), c: () => (S.cmp ? closeCompare() : openCompare()), r: toggleRender, q: () => $('#b-boq').click() };
  if (map[k]) map[k](); else if (/^[0-9]$/.test(k) && S.kb.floors[+k]) setFloor(S.kb.floors[+k].id);
});
addEventListener('keyup', e => keys.delete(e.key.toLowerCase())); addEventListener('blur', () => keys.clear());

// ================================================================== vòng lặp
const clock = new THREE.Clock();
let tipT = 0, tipI = 0, safety = 0;
R.setAnimationLoop(() => {
  const dt = Math.min(0.1, clock.getDelta());
  stepFly(); stepWalk(dt); stepBuild(dt); stepExplode(dt);
  if (!fly && !S.walk && ctl.enabled) ctl.update();
  if (needPick && mouse && S.ready && !S.walk && !fly && !RV.on && performance.now() - lastPick > 90) { needPick = false; lastPick = performance.now(); setHover(pick(mouse.x, mouse.y)); }
  if (S.ready && (tipT += dt) > 75 && !AUD.speaking() && !S.tour && !S.building) { tipT = 0; const k = S.kb.tips[tipI++ % S.kb.tips.length]; caption('Mẹo nhỏ', S.lines[k], 6000); AUD.say(k, 1); }
  if (RV.on && !fly) return;
  if (!S.ready) return;                       // màn hình chờ đang che: chưa cần vẽ
  const active = fly || S.walk || (S.building && BUILD.playing) || S.cmp;
  safety += dt;
  if (!active && dirty <= 0 && safety < 1) return;
  safety = 0; if (dirty > 0) dirty--;
  updateDimLabels();
  R.render(scene, cam);
});

// ================================================================== tiếng Nhật: chuyển dữ liệu BIM
function localizeBIM(B, I) {
  const sub = s => I.subs[s] || s, mat = m => I.mats[m] || m, un = u => I.units[u] || u;
  B.cats.forEach(c => { const t = I.cats[c.id]; if (t) { c.vi = t[0]; c.note = t[1]; } });
  B.levels.forEach(l => { l.vi = I.levels[l.id] || l.vi; });
  B.phases.forEach(p => { p.vi = I.phases[p.id] || p.vi; });
  B.units.forEach(u => { u.sub = sub(u.sub); u.mat = mat(u.mat); });
  B.types.forEach(t => { t.sub = sub(t.sub); t.mat = mat(t.mat); });
  B.boq.forEach(r => {
    const t = B.types[r.t], d = t.dm.slice().sort((a, b) => b - a);
    r.desc = `${t.sub} ${B.levels[t.lv].vi} – ${d[0]}×${d[1]}×${d[2]} mm、${t.mat}`;
    r.meas = `${r.units.length}個の部材から${r.u === 'm²' || r.u === 'm' ? '計測' : '集計'}`; r.u = un(r.u);
  });
}
tg('#b-hq', () => { const u = new URL(location.href); u.searchParams.delete('lite'); u.searchParams.delete('full'); u.searchParams.set(LITE ? 'full' : 'lite', '1'); location.href = u.toString(); });
tg('#b-lang', () => { const n = LANG === 'ja' ? 'vi' : 'ja'; try { localStorage.setItem('lh_lang', n); } catch (e) { } const u = new URL(location.href); u.searchParams.set('lang', n); location.href = u.toString(); });

// ================================================================== khởi động
(async function boot() {
  const bar = $('#bar i'), msg = $('#lmsg');
  const JA = LANG === 'ja';
  const [kb, voice, meta, B, renders, vl, I18] = await Promise.all([getJSON(JA ? 'data/kich_ban_ja.json' : 'data/kich_ban.json'), getJSON(VOICEDIR + '/_manifest.json', {}), getJSON('data/scenes.json'),
    getJSON('data/bim.json'), getJSON('data/renders.json', {}), getJSON(JA ? 'data/voice_lines_ja.json' : 'data/voice_lines.json', {}), JA ? getJSON('data/i18n_ja.json', null) : null]);
  if (JA && I18) localizeBIM(B, I18);
  S.kb = kb; S.voice = voice; S.scenes = meta.scenes; S.B = B; S.renders = renders; S.lines = Object.assign({}, vl, kb.lines);
  try { S.rates = JSON.parse(localStorage.getItem('lh_rates') || '{}'); } catch (e) { S.rates = {}; }
  $('#pname').textContent = $('#stitle').textContent = kb.project; $('#psub').textContent = `${kb.subtitle} · ${fmtN(B.units.length)} cấu kiện · ${B.types.length} loại`;
  const hero = renders[S.scenes[0]?.name]?.[0];
  if (hero) $('#splash').style.background = `linear-gradient(180deg,rgba(10,12,18,.55),rgba(10,12,18,.88)),url("${enc(hero)}") center/cover`;
  $('#scount').textContent = `${fmtN(B.units.length)} cấu kiện · ${B.types.length} loại · ${B.boq.length} hạng mục BOQ · ${S.scenes.length} không gian · ${Object.keys(voice).length} đoạn thuyết minh`;
  AUD.init(); buildNightLights(); initStateTex(B.units.length, B.units); buildUI(); setTime(0.55);
  if (JA && I18) {
    TR = makeTranslator(I18.ui); translateNode(document.body);
    new MutationObserver(ms => { for (const m of ms) { if (m.type === 'characterData') { const v = TR(m.target.nodeValue); if (v !== m.target.nodeValue) m.target.nodeValue = v; } else m.addedNodes.forEach(n => n.nodeType === 3 ? (n.nodeValue = TR(n.nodeValue)) : n.nodeType === 1 && translateNode(n)); } })
      .observe(document.body, { childList: true, subtree: true, characterData: true });
  }
  $('#b-lang').textContent = JA ? '🇻🇳 VI' : '🇯🇵 日本語';
  $('#b-hq').textContent = LITE ? 'HD' : 'Lite'; $('#b-hq').title = LITE ? 'Chuyển sang bản đầy đủ (máy mạnh)' : 'Chuyển sang bản nhẹ (máy yếu / điện thoại)';
  if (LITE) $('#b-shadow').style.display = 'none';
  if (JA) document.title = 'LIGHTHOUSE · インタラクティブBIM';
  try {
    await loadModel((f, p, done) => {
      bar.style.width = (p * 100).toFixed(1) + '%';
      msg.textContent = done ? `Đã tải ${f === 'arch' ? 'kiến trúc' : f === 'interior' ? 'nội thất' : 'cây xanh'}` : `Đang tải mô hình… ${Math.round(p * 100)}%`;
    });
  } catch (e) { console.error(e); msg.textContent = 'Không tải được mô hình. Hãy mở bằng CHAY_WEB.bat (máy chủ cục bộ), không mở trực tiếp file index.html.'; return; }
  msg.textContent = 'Sẵn sàng'; $('#load').style.display = 'none';
  if (MOBILE) {                                  // điện thoại: tắt lớp cây cho nhẹ, bật lại ở tab Cấu kiện
    const ci = S.B.cats.findIndex(c => c.id === 'PLT'); S.hidden = S.hidden || new Set(); S.hidden.add(ci); roots.plant.visible = false;
    document.querySelector(`.cat[data-ci="${ci}"]`)?.classList.add('off');
  }
  const go = $('#go'); go.disabled = false; go.textContent = '▶  Bắt đầu khám phá';
  go.onclick = () => {
    S.ready = true; $('#splash').classList.add('off'); AUD.start(); AUD.blip('go'); canvas.focus();
    flyTo(HOME.eye.clone().add(new THREE.Vector3(6, 4, 6)), HOME.target, HOME.fov, 0.1);
    setTimeout(() => { flyTo(HOME.eye, HOME.target, HOME.fov, 3); caption(kb.project, S.lines.welcome); AUD.say('welcome', 3, () => caption(kb.project, S.lines.welcome, 2500)); }, 400);
  };
  window.LH = { drawingPanel, showSheet, S, U, scene, cam, ctl, R, goScene, setFloor, setNight, startTour, openCompare, toggleWalk, showRender, hideRender, RV, select, pick, toggleBuild, setDay, playBuild, setExplode, setCatMode, setSection, isolate, drawingSVG, flyToIds, BUILD };
})();
