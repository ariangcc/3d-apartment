// "Cuarto oscuro": every asset alone on a turntable, with its params live-editable, or all of them on the floor.
// Two rooms (?sala=): objects (furniture, electronics, props) and buildings (whole rooms and apartments, architectural models).
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js';
import { CSS2DRenderer, CSS2DObject } from 'three/addons/renderers/CSS2DRenderer.js';
import GUI from 'lil-gui';
import {
  loadRegistry, mergeParams, defaultParams, buildSafe, safeUpdate, stats, disposeObject, hasLights, setLightsOn, problems, buildCtx,
} from './registry.js';
import { humanFigure, ruler } from './scale.js';
import { texturesReady } from '../assets/_kit.js';

const $ = (id) => document.getElementById(id);
const app = $('app');
const url = new URL(location.href);
// a project's own assets are registered before this module runs (registerAssets, src/darkroom/registry.js)
const assets = await loadRegistry();
const byId = Object.fromEntries(assets.map((a) => [a.id, a]));

// ---------- renderer / scene ----------
const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.0;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
app.appendChild(renderer.domElement);
const labels = new CSS2DRenderer();
labels.domElement.style.cssText = 'position:absolute;inset:0;pointer-events:none';
app.appendChild(labels.domElement);

const scene = new THREE.Scene();
scene.background = new THREE.Color('#08090b');
const pmrem = new THREE.PMREMGenerator(renderer);
scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
scene.environmentIntensity = 0.32;

const camera = new THREE.PerspectiveCamera(35, 1, 0.01, 200);
const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;

const floor = new THREE.Mesh(new THREE.CircleGeometry(60, 64), new THREE.MeshStandardMaterial({ color: '#0e0f12', roughness: 0.92 }));
floor.rotation.x = -Math.PI / 2;
floor.position.y = -0.003;
floor.receiveShadow = true;
scene.add(floor);
const grid = new THREE.GridHelper(40, 160, 0x2a2c31, 0x17181c);
grid.position.y = -0.0015;
grid.material.transparent = true;
grid.material.opacity = 0.55;
scene.add(grid);

// three-point studio lighting, scaled to the subject in frame()
const rig = new THREE.Group();
scene.add(rig);
const key = new THREE.DirectionalLight('#fff1e0', 2.4);
key.position.set(3, 5, 4);
key.castShadow = true;
key.shadow.mapSize.set(2048, 2048);
key.shadow.bias = -0.0004;
key.shadow.normalBias = 0.02;
const fill = new THREE.DirectionalLight('#cfe0ff', 0.55);
fill.position.set(-5, 2.5, 3);
const rim = new THREE.DirectionalLight('#ffffff', 1.6);
rim.position.set(-1, 4, -5);
rig.add(key, key.target, fill, rim);
scene.add(new THREE.HemisphereLight('#3a3f48', '#0b0a09', 0.25));

const pivot = new THREE.Group();
scene.add(pivot);
const helpers = new THREE.Group();
scene.add(helpers);

// ---------- state ----------
const state = { id: null, all: false, spin: true, wire: false, lights: true, scale: 'none', sala: 'objetos', q: '' };
// which room an asset belongs to: buildings are group 'edificios' plus the whole apartments (group 'habitacion' and
// wider than 3 m, as in showAll); the room's own parts (window, blinds, wall decor) stay with the objects
const salaOf = (a) => (a.group === 'edificios' || (a.group === 'habitacion' && (a.dims?.w ?? 0) > 3) ? 'edificios' : 'objetos');
const SALAS = { objetos: 'Objetos', edificios: 'Edificios' };
const inSala = () => assets.filter((a) => salaOf(a) === state.sala);
// the search box: every word must appear in the name, id or group (accents and case ignored), in both rooms
const fold = (t) => String(t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
const matches = () => {
  const words = fold(state.q).split(/\s+/).filter(Boolean);
  return assets.filter((a) => { const hay = fold(`${a.name} ${a.id} ${a.group} ${GROUP_NAMES[a.group] || ''}`); return words.every((w) => hay.includes(w)); });
};
let current = null; // { asset, object, params }
let allItems = []; // [{ asset, object }]
let gui = null;

const LS = (id) => `darkroom:params:${id}`;
function loadOverrides(id) {
  try { return JSON.parse(localStorage.getItem(LS(id)) || '{}'); } catch { return {}; }
}
function saveOverrides(id, params) {
  const def = defaultParams(byId[id]);
  const diff = {};
  for (const [k, v] of Object.entries(params)) if (JSON.stringify(v) !== JSON.stringify(def[k])) diff[k] = v;
  try {
    if (Object.keys(diff).length) localStorage.setItem(LS(id), JSON.stringify(diff));
    else localStorage.removeItem(LS(id));
  } catch { /* storage unavailable: params just won't persist */ }
}

function toast(msg) {
  const t = $('toast');
  t.textContent = msg;
  t.classList.add('on');
  clearTimeout(toast.h);
  toast.h = setTimeout(() => t.classList.remove('on'), 1800);
}

// ---------- sidebar ----------
const GROUP_NAMES = { muebles: 'Muebles', electronica: 'Electrónica', objetos: 'Objetos', habitacion: 'Habitación', edificios: 'Edificios', exterior: 'Exterior', roto: 'Con errores' };
function setSala(sala) {
  if (sala === state.sala || !SALAS[sala]) return;
  state.sala = sala;
  url.searchParams.set('sala', sala);
  if (state.all) showAll();
  else select(inSala()[0]?.id);
}
const search = document.createElement('input');
search.type = 'search';
search.className = 'buscar';
search.placeholder = 'Buscar…  ( / )';
search.setAttribute('aria-label', 'Buscar assets');
search.addEventListener('input', () => { state.q = search.value; renderSidebar(); });
search.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') { const first = matches()[0]; if (first) select(first.id); }
  if (e.key === 'Escape') { search.value = state.q = ''; renderSidebar(); search.blur(); }
});
addEventListener('keydown', (e) => {
  if (e.key === '/' && document.activeElement !== search && !/^(INPUT|SELECT|TEXTAREA)$/.test(document.activeElement?.tagName)) { e.preventDefault(); search.focus(); search.select(); }
});
function renderSidebar() {
  const side = $('side');
  side.querySelectorAll('h2, button, .list, .salas, .vacio').forEach((n) => n.remove());
  if (!search.isConnected) side.appendChild(search);
  const tabs = document.createElement('div');
  tabs.className = 'salas';
  tabs.setAttribute('role', 'group');
  tabs.setAttribute('aria-label', 'Sala');
  for (const [k, label] of Object.entries(SALAS)) {
    const t = document.createElement('button');
    t.type = 'button';
    t.textContent = label;
    t.setAttribute('aria-pressed', String(state.sala === k));
    t.onclick = () => setSala(k);
    tabs.appendChild(t);
  }
  side.appendChild(tabs);
  const all = document.createElement('button');
  all.className = 'all';
  all.type = 'button';
  all.textContent = 'Ver todos';
  all.setAttribute('aria-current', String(state.all));
  all.onclick = () => showAll();
  side.appendChild(all);
  const groups = {};
  const searching = state.q.trim() !== '';
  for (const a of searching ? matches() : inSala()) (groups[a.group || 'otros'] ||= []).push(a);
  if (searching && !Object.keys(groups).length) {
    const none = document.createElement('p');
    none.className = 'vacio';
    none.textContent = 'Nada coincide.';
    side.appendChild(none);
  }
  for (const [g, list] of Object.entries(groups)) {
    const h = document.createElement('h2');
    h.textContent = (searching ? salaOf(list[0]) === 'edificios' : state.sala === 'edificios') && g === 'habitacion' ? 'Departamentos' : GROUP_NAMES[g] || g;
    side.appendChild(h);
    for (const a of list) {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = a.name || a.id;
      b.title = a.id;
      if (problems.has(a.id)) {
        const w = document.createElement('span');
        w.className = 'warn';
        w.textContent = '⚠';
        w.title = problems.get(a.id);
        b.appendChild(w);
      }
      b.setAttribute('aria-current', String(!state.all && state.id === a.id));
      b.onclick = () => select(a.id);
      side.appendChild(b);
    }
  }
}

// ---------- building ----------
function clearPivot() {
  pivot.position.set(0, 0, 0);
  for (const c of [...pivot.children]) { pivot.remove(c); disposeObject(c); }
  for (const c of [...helpers.children]) helpers.remove(c);
  allItems.forEach((it) => it.label?.removeFromParent());
  allItems = [];
}

function applyLook(object) {
  object.traverse((o) => {
    if (o.isMesh) {
      o.castShadow = o.castShadow !== false;
      for (const m of [o.material].flat()) if (m && 'wireframe' in m) m.wireframe = state.wire;
    }
    if (o.isLight && o.castShadow && o.shadow) o.shadow.mapSize.set(512, 512);
  });
  setLightsOn(object, state.lights);
}

function bounds(object) {
  object.updateMatrixWorld(true);
  return new THREE.Box3().setFromObject(object, true);
}

function rebuild() {
  if (!current) return;
  const { asset, params } = current;
  if (current.object) { pivot.remove(current.wrap); disposeObject(current.object); }
  const r = buildSafe(asset, params, buildCtx);
  const wrap = new THREE.Group();
  wrap.add(r.object);
  // centre the footprint on the turntable axis
  const b0 = bounds(r.object);
  const c = b0.getCenter(new THREE.Vector3());
  r.object.position.x -= c.x;
  r.object.position.z -= c.z;
  pivot.add(wrap);
  applyLook(r.object);
  Object.assign(current, { object: r.object, wrap, build: r });
  updateScaleHelper();
  renderInfo();
  renderSidebar();
}

function select(id, { reframe = true } = {}) {
  const asset = byId[id] || inSala()[0] || assets[0];
  if (!asset) return;
  state.all = false;
  state.sala = salaOf(asset); // a link to a building opens the buildings room
  url.searchParams.set('sala', state.sala);
  state.id = asset.id;
  url.searchParams.set('asset', asset.id);
  url.searchParams.delete('all');
  history.replaceState(null, '', url);
  clearPivot();
  pivot.rotation.y = 0;
  current = { asset, params: mergeParams(asset, loadOverrides(asset.id)), object: null };
  rebuild();
  buildGui();
  if (reframe) frame(bounds(pivot));
  $('tools').style.display = '';
  $('b-lights').disabled = !hasLights(current.object);
}

function frame(box) {
  if (box.isEmpty()) return;
  const sphere = box.getBoundingSphere(new THREE.Sphere());
  const r = Math.max(sphere.radius, 0.05);
  const fov = THREE.MathUtils.degToRad(camera.fov);
  const dist = (r / Math.sin(Math.min(fov, fov * camera.aspect) / 2)) * 1.08;
  const dir = new THREE.Vector3(0.55, 0.42, 1).normalize();
  controls.target.copy(sphere.center);
  camera.position.copy(sphere.center).addScaledVector(dir, dist);
  camera.near = Math.max(0.002, dist / 200);
  camera.far = dist * 60;
  camera.updateProjectionMatrix();
  controls.update();
  // lights and shadow frustum follow the subject's size
  const s = Math.max(r * 2.2, 0.6);
  rig.position.copy(sphere.center);
  rig.scale.setScalar(s / 4);
  key.target.position.set(0, 0, 0);
  const sc = key.shadow.camera;
  sc.left = sc.bottom = -r * 1.6; sc.right = sc.top = r * 1.6;
  sc.near = 0.01; sc.far = s * 4;
  sc.updateProjectionMatrix();
  grid.scale.setScalar(r < 0.4 ? 0.25 : 1);
}

// ---------- info overlay ----------
const cm = (m) => (m * 100).toFixed(m < 0.1 ? 1 : 0);
function esc(s) { return String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }
function renderInfo() {
  const el = $('info');
  if (state.all) {
    const bad = assets.filter((a) => problems.has(a.id));
    el.innerHTML = `<h3>${SALAS[state.sala]}: todos</h3><div class="meta">${inSala().length} assets · clic en una etiqueta para abrirlo</div>` +
      (bad.length ? `<div class="err">Con errores (placeholder): ${bad.map((a) => esc(a.id)).join(', ')}</div>` : '');
    return;
  }
  if (!current) return;
  const { asset, object, build } = current;
  const d = asset.dims || {};
  const b = bounds(object).getSize(new THREE.Vector3());
  const st = stats(object);
  el.innerHTML = `
    <h3>${esc(asset.name)}</h3>
    <div class="id">${esc(asset.id)} · ${esc(asset.group)}</div>
    <div class="dims">Real: ${cm(d.w || 0)} × ${cm(d.h || 0)} × ${cm(d.d || 0)} cm <span class="meta">(An × Al × Pr)</span></div>
    <div class="meta">Modelo: ${cm(b.x)} × ${cm(b.y)} × ${cm(b.z)} cm · ${st.tris.toLocaleString('es')} triángulos · ${st.meshes} mallas · ${st.lights} luces · build ${build.ms.toFixed(1)} ms</div>
    ${build.error ? `<div class="err">build() falló, se muestra el placeholder:\n${esc(build.error.message)}</div>` : ''}
    ${problems.has(asset.id) && !build.error ? `<div class="err">${esc(problems.get(asset.id))}</div>` : ''}
    <details ${asset.notes && asset.notes.length < 400 ? 'open' : ''}><summary>Notas</summary><p>${esc(asset.notes || '—')}</p></details>
    <details><summary>Fuentes (${(asset.sources || []).length})</summary><ul>${(asset.sources || [])
      .map((s) => { const u = String(s).match(/https?:\/\/\S+/)?.[0]; return `<li>${u ? `<a href="${esc(u)}" target="_blank" rel="noopener">${esc(s)}</a>` : esc(s)}</li>`; })
      .join('') || '<li>—</li>'}</ul></details>`;
}

// ---------- GUI ----------
function buildGui() {
  gui?.destroy();
  gui = new GUI({ title: current ? `Params · ${current.asset.id}` : 'Params' });
  if (!current) return;
  const p = current.params;
  let pending = false;
  const changed = () => {
    saveOverrides(current.asset.id, p);
    if (pending) return;
    pending = true;
    requestAnimationFrame(() => { pending = false; rebuild(); });
  };
  const meta = current.asset.paramMeta || {};
  for (const [k, v] of Object.entries(p)) {
    let c;
    if (typeof v === 'boolean') c = gui.add(p, k);
    else if (typeof v === 'number') {
      const m = meta[k] || {};
      const max = m.max ?? (v === 0 ? 1 : Math.abs(v) * 3);
      const min = m.min ?? (v < 0 ? -max : 0);
      const step = m.step ?? (Number.isInteger(v) && Math.abs(v) >= 1 ? 1 : Math.max(Math.abs(v) / 100, 0.0005));
      c = gui.add(p, k, min, max, step);
    } else if (typeof v === 'string' && Array.isArray(meta[k]?.options)) c = gui.add(p, k, meta[k].options);
    else if (typeof v === 'string' && meta[k]?.options && typeof meta[k].options === 'object') c = gui.add(p, k, meta[k].options);
    else if (typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v)) c = gui.addColor(p, k);
    else if (typeof v === 'string' || typeof v === 'number') c = gui.add(p, k);
    else continue;
    c.onChange(changed);
  }
  if (!Object.keys(p).length) gui.add({ nota: 'sin params' }, 'nota').disable();
}

// ---------- ver todos ----------
function showAll() {
  state.all = true;
  current = null;
  gui?.destroy(); gui = null;
  url.searchParams.set('all', '1');
  url.searchParams.delete('asset');
  history.replaceState(null, '', url);
  clearPivot();
  pivot.rotation.y = 0;
  // rows sorted by group, packed left to right
  const order = ['habitacion', 'muebles', 'electronica', 'objetos'];
  const list = inSala().sort((a, b) => (order.indexOf(a.group) - order.indexOf(b.group)) || 0);
  const built = list.map((asset) => {
    const r = buildSafe(asset, mergeParams(asset, loadOverrides(asset.id)), buildCtx);
    applyLook(r.object);
    const box = bounds(r.object);
    return { asset, object: r.object, box, size: box.getSize(new THREE.Vector3()), centre: box.getCenter(new THREE.Vector3()) };
  });
  // whole apartments (group 'habitacion', wider than 3 m) first, side by side in their own row
  const isRoom = (it) => it.asset.group === 'habitacion' && it.size.x > 3;
  built.sort((a, b) => isRoom(b) - isRoom(a));
  const maxRow = 6, gap = 0.35;
  let x = 0, z = 0, rowDepth = 0;
  let prevRoom = true;
  for (const it of built) {
    const w = Math.max(it.size.x, 0.12), d = Math.max(it.size.z, 0.12);
    // the apartments share the first row with a 1.5 m gap; the rest start below
    const room = isRoom(it);
    const g = room ? 1.5 : gap;
    if (prevRoom && !room && x > 0) { x = 0; z += rowDepth + 1.5; rowDepth = 0; }
    else if (!room && x > 0 && x + w > maxRow) { x = 0; z += rowDepth + gap * 2; rowDepth = 0; }
    prevRoom = room;
    it.object.position.set(x + w / 2 - it.centre.x, -it.box.min.y, z + d / 2 - it.centre.z);
    pivot.add(it.object);
    const div = document.createElement('div');
    div.className = 'lbl' + (problems.has(it.asset.id) ? ' bad' : '');
    div.textContent = it.asset.name || it.asset.id;
    div.title = it.asset.id;
    div.addEventListener('click', () => select(it.asset.id));
    const label = new CSS2DObject(div);
    label.position.set(x + w / 2, it.size.y + 0.08, z + d / 2);
    pivot.add(label);
    it.label = label;
    x += w + g;
    rowDepth = Math.max(rowDepth, d);
  }
  allItems = built;
  const box = bounds(pivot);
  const c = box.getCenter(new THREE.Vector3());
  pivot.position.set(-c.x, 0, -c.z);
  frame(bounds(pivot));
  renderInfo();
  renderSidebar();
  $('b-lights').disabled = false;
}

// ---------- scale helpers ----------
function updateScaleHelper() {
  for (const c of [...helpers.children]) helpers.remove(c);
  if (!current || state.scale === 'none') return;
  const b = bounds(current.wrap);
  const halfW = Math.max(Math.abs(b.min.x), Math.abs(b.max.x), Math.abs(b.min.z), Math.abs(b.max.z));
  const h = state.scale === 'human' ? humanFigure(1.63) : ruler(Math.max(0.3, Math.ceil(b.max.y * 10) / 10));
  h.position.set(halfW + (state.scale === 'human' ? 0.35 : 0.08), 0, 0);
  helpers.add(h);
}

// ---------- tools ----------
async function copyText(text) {
  try { await navigator.clipboard.writeText(text); return true; } catch { /* fall through */ }
  try {
    const ta = Object.assign(document.createElement('textarea'), { value: text });
    ta.style.cssText = 'position:fixed;opacity:0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    if (ok) return true;
  } catch { /* fall through */ }
  window.prompt('Copia los params:', text);
  return false;
}
$('b-copy').onclick = async () => {
  if (!current) return toast('Elige un asset');
  if (await copyText(JSON.stringify({ id: current.asset.id, params: current.params }, null, 2))) toast('Params copiados');
};
$('b-reset').onclick = () => {
  if (!current) return;
  try { localStorage.removeItem(LS(current.asset.id)); } catch { /* ignore */ }
  current.params = defaultParams(current.asset);
  rebuild();
  buildGui();
  toast('Params restaurados');
};
$('b-glb').onclick = async () => {
  await texturesReady(); // texture files load async; the exporter embeds their pixels
  const target = current ? current.object : pivot;
  const name = current ? current.asset.id : 'todos';
  new GLTFExporter().parse(target, (glb) => {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([glb], { type: 'model/gltf-binary' }));
    a.download = `${name}.glb`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
    toast(`${name}.glb exportado`);
  }, (err) => toast('Error exportando: ' + err.message), { binary: true, onlyVisible: true });
};
const toggle = (id, key, fn) => {
  const b = $(id);
  b.onclick = () => { state[key] = !state[key]; b.setAttribute('aria-pressed', String(state[key])); fn?.(); };
};
toggle('b-wire', 'wire', () => { if (current) applyLook(current.object); allItems.forEach((it) => applyLook(it.object)); });
toggle('b-lights', 'lights', () => { if (current) setLightsOn(current.object, state.lights); allItems.forEach((it) => setLightsOn(it.object, state.lights)); });
toggle('b-spin', 'spin');
$('s-scale').onchange = (e) => { state.scale = e.target.value; updateScaleHelper(); };
addEventListener('keydown', (e) => {
  if (e.target.closest?.('input, textarea, select')) return;
  if (e.key === 'f') frame(bounds(pivot));
});

// ---------- loop ----------
function resize() {
  const w = app.clientWidth, h = app.clientHeight;
  renderer.setSize(w, h);
  labels.setSize(w, h);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
}
addEventListener('resize', resize);
resize();

if (SALAS[url.searchParams.get('sala')]) state.sala = url.searchParams.get('sala');
if (url.searchParams.has('all')) showAll();
else select(url.searchParams.get('asset') || inSala()[0]?.id);

const clock = new THREE.Clock();
renderer.setAnimationLoop(() => {
  const dt = Math.min(clock.getDelta(), 0.1);
  const t = clock.elapsedTime;
  if (state.spin && !state.all) pivot.rotation.y += dt * 0.25;
  if (current?.object) safeUpdate(current.asset, current.object, t);
  for (const it of allItems) safeUpdate(it.asset, it.object, t);
  controls.update();
  renderer.render(scene, camera);
  labels.render(scene, camera);
});

Object.assign(window, { THREE, scene, camera, renderer, assets, problems });
