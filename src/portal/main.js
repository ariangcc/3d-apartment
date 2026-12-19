import * as THREE from 'three';
import { createOutside } from '../outside.js';
import { sunAltitude, hourIn } from '../sun.js';
import { createChamber, ROOM } from './chamber.js';
import { Portal, PortalRenderer, frameMatrix } from './portals.js';
import { createPost } from './post.js';
import { shared } from './materials.js';

// URL params (for screenshots and tuning):
//   cam=x,y,z,yawDeg,pitchDeg   start pose (also disables the idle tour)
//   depth=N                     portal recursion limit (default 3)
//   hora=H                      hour at the example location for the city portal (default: now)
//   exp=E                       fixed exposure (disables auto exposure)
//   lm=1                        lightmaps only (grey albedo, no specular)
//   tour=0|1                    idle camera tour
const params = new URLSearchParams(location.search);
const VAN = { lat: 49.2827, lon: -123.1207, tz: 'America/Vancouver' }; // example location (sun, clock)

const renderer = new THREE.WebGLRenderer({ antialias: false, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.autoClear = false;
renderer.toneMapping = THREE.NoToneMapping;
document.body.prepend(renderer.domElement);
renderer.setSize(innerWidth, innerHeight);

const $ = (id) => document.getElementById(id);
const setStatus = (s) => { const el = $('status'); if (el) el.textContent = s; };

// --- worlds ---------------------------------------------------------------------------------------------
const chamber = createChamber(renderer);
chamber.buildCubemap();

const outside = createOutside();
outside.scene.traverse((o) => { o.frustumCulled = false; });
const city = { scene: outside.scene, near: 0.05, far: 6000, materials: [] };
outside.scene.traverse((o) => { if (o.material) city.materials.push(o.material); });

// --- portals --------------------------------------------------------------------------------------------
const pr = new PortalRenderer(renderer, { maxDepth: Number(params.get('depth') ?? 3) });
const blue = pr.add(new Portal({ name: 'azul', world: chamber, frame: frameMatrix([ROOM.min[0] + 0.005, 1.1, -1.0], Math.PI / 2), color: 'blue' }));
const orange = pr.add(new Portal({ name: 'naranja', world: chamber, frame: frameMatrix([ROOM.max[0] - 0.005, 1.1, -1.0], -Math.PI / 2), color: 'orange' }));
const toCity = pr.add(new Portal({ name: 'vancouver', world: chamber, frame: frameMatrix([0, 1.1, ROOM.min[2] + 0.005], 0), color: 'city' }));
blue.dest = { world: chamber, frame: orange.frame };
orange.dest = { world: chamber, frame: blue.frame };
// The exit hangs over the street, a few floors above the window of index.html (y = 0 there), looking at
// the city and the mountains (-z). The near blocks start at z = -40, so the view clears the rooftops.
toCity.dest = { world: city, frame: frameMatrix([-30, 16, -6], Math.PI) };

// --- camera ---------------------------------------------------------------------------------------------
const camera = new THREE.PerspectiveCamera(62, innerWidth / innerHeight, chamber.near, chamber.far);
const pose = { pos: new THREE.Vector3(0.4, 1.6, 3.6), yaw: 0.12, pitch: -0.02 };
let tour = params.get('tour') !== '0';
if (params.has('cam')) {
  const [x, y, z, yd, pd] = params.get('cam').split(',').map(Number);
  pose.pos.set(x, y, z); pose.yaw = THREE.MathUtils.degToRad(yd || 0); pose.pitch = THREE.MathUtils.degToRad(pd || 0);
  if (!params.has('tour')) tour = false;
}

const post = createPost(renderer);
if (params.has('exp')) { post.state.auto = false; post.state.exposure = Number(params.get('exp')); }
post.state.base = 1.25;
if (params.get('lm') === '1') shared.uLightmapOnly.value = 1;

function resize() {
  const w = innerWidth, h = innerHeight;
  renderer.setSize(w, h);
  const buf = renderer.getDrawingBufferSize(new THREE.Vector2());
  post.setSize(buf.x, buf.y);
  camera.aspect = w / h;
  camera.fov = camera.aspect < 1 ? 80 : 62;
  camera.updateProjectionMatrix();
  outside.uniforms.uPx.value = buf.y / (2 * Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2));
}
addEventListener('resize', resize);
resize();

// --- input: drag to look, WASD to walk ------------------------------------------------------------------
const keys = new Set();
let lastInput = -1e9;
addEventListener('keydown', (e) => {
  if (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT') return;
  keys.add(e.code); lastInput = performance.now();
  if (e.code === 'KeyL') { shared.uLightmapOnly.value = 1 - shared.uLightmapOnly.value; $('lm').checked = !!shared.uLightmapOnly.value; }
});
addEventListener('keyup', (e) => keys.delete(e.code));
let drag = null;
renderer.domElement.addEventListener('pointerdown', (e) => { drag = { x: e.clientX, y: e.clientY }; renderer.domElement.setPointerCapture(e.pointerId); lastInput = performance.now(); });
renderer.domElement.addEventListener('pointerup', () => { drag = null; });
renderer.domElement.addEventListener('pointermove', (e) => {
  if (!drag) return;
  pose.yaw -= (e.clientX - drag.x) * 0.004;
  pose.pitch = THREE.MathUtils.clamp(pose.pitch - (e.clientY - drag.y) * 0.004, -1.3, 1.3);
  drag = { x: e.clientX, y: e.clientY };
  lastInput = performance.now();
});

// HUD
$('depth').value = String(pr.maxDepth);
$('depth').addEventListener('change', (e) => { pr.maxDepth = Number(e.target.value); });
$('lm').checked = !!shared.uLightmapOnly.value;
$('lm').addEventListener('change', (e) => { shared.uLightmapOnly.value = e.target.checked ? 1 : 0; });
$('autoexp').checked = post.state.auto;
$('autoexp').addEventListener('change', (e) => { post.state.auto = e.target.checked; });
$('tour').checked = tour;
$('tour').addEventListener('change', (e) => { tour = e.target.checked; lastInput = -1e9; });

// Walking into the blue or orange oval moves you to the other one.
const ROT_Y_PI = new THREE.Matrix4().makeRotationY(Math.PI);
function tryTeleport(prev) {
  for (const p of [blue, orange]) {
    const local = pose.pos.clone().applyMatrix4(p.frameInv);
    const before = prev.clone().applyMatrix4(p.frameInv);
    const inside = (local.x / p.size[0]) ** 2 + ((local.y) / p.size[1]) ** 2 < 1;
    if (inside && local.z < 0.31 && local.z < before.z) {
      const M = p.dest.frame.clone().multiply(ROT_Y_PI).multiply(p.frameInv);
      local.z = -0.33;
      pose.pos.copy(local.applyMatrix4(p.frame)).applyMatrix4(M);
      const fwd = new THREE.Vector3(-Math.sin(pose.yaw), 0, -Math.cos(pose.yaw)).transformDirection(M);
      pose.yaw = Math.atan2(-fwd.x, -fwd.z);
      return p;
    }
  }
  return null;
}

// --- loop -----------------------------------------------------------------------------------------------
const clock = new THREE.Clock();
let hudTick = 0;
const hourOverride = params.has('hora') ? Number(params.get('hora')) : null;
const smooth = (a, b, x) => { const t = Math.min(Math.max((x - a) / (b - a), 0), 1); return t * t * (3 - 2 * t); };
const openAt = params.get('open') === '1' ? -10 : 0.4;
const fmt = new Intl.DateTimeFormat('es', { timeZone: VAN.tz, hour: '2-digit', minute: '2-digit' });

renderer.setAnimationLoop(() => {
  const dt = Math.min(clock.getDelta(), 0.1);
  const t = clock.elapsedTime;
  shared.uTime.value = t;

  // portals open one after another
  [blue, orange, toCity].forEach((p, i) => p.setOpen(Math.min(1, Math.max(0, (t - openAt - i * 0.35) / 1.1))));

  // movement
  const prev = pose.pos.clone();
  const idle = performance.now() - lastInput > 6000;
  if (tour && idle) {
    const k = Math.min(1, dt * 0.4);
    const tt = t * 0.06;
    pose.pos.lerp(new THREE.Vector3(Math.sin(tt * 1.3) * 1.4, 1.6, 2.4 + Math.sin(tt) * 1.2), k);
    pose.yaw += (Math.sin(tt * 1.7) * 0.85 - pose.yaw) * k;
    pose.pitch += (0.02 - pose.pitch) * k;
  } else {
    const f = new THREE.Vector3(-Math.sin(pose.yaw), 0, -Math.cos(pose.yaw));
    const r = new THREE.Vector3(-f.z, 0, f.x);
    const v = new THREE.Vector3();
    if (keys.has('KeyW') || keys.has('ArrowUp')) v.add(f);
    if (keys.has('KeyS') || keys.has('ArrowDown')) v.sub(f);
    if (keys.has('KeyD')) v.add(r);
    if (keys.has('KeyA')) v.sub(r);
    if (keys.has('ArrowLeft')) pose.yaw += dt * 1.6;
    if (keys.has('ArrowRight')) pose.yaw -= dt * 1.6;
    if (v.lengthSq() > 0) pose.pos.addScaledVector(v.normalize(), dt * 2.4);
  }
  const m = 0.3;
  pose.pos.x = THREE.MathUtils.clamp(pose.pos.x, ROOM.min[0] + m, ROOM.max[0] - m);
  pose.pos.z = THREE.MathUtils.clamp(pose.pos.z, ROOM.min[2] + m, ROOM.max[2] - m);
  const jumped = tryTeleport(prev);
  if (jumped) setStatus(`atravesaste el portal ${jumped.name}`);

  camera.position.copy(pose.pos);
  camera.rotation.set(pose.pitch, pose.yaw, 0, 'YXZ');

  // the example location, live (or at ?hora=)
  let date = new Date();
  if (hourOverride !== null) date = new Date(date.getTime() + (hourOverride - hourIn(date, VAN.tz)) * 3600e3);
  const night = smooth(4, -8, sunAltitude(date, VAN.lat, VAN.lon));
  outside.update(t, night, 0.6);
  chamber.update(t);

  post.begin();
  pr.render(chamber, camera, t);
  post.end(dt, t);

  if (t - hudTick > 0.5) {
    hudTick = t;
    $('stats').textContent = `vistas/cuadro ${pr.stats.views} · exposición ${post.state.exposure.toFixed(2)} · ciudad ${fmt.format(date)}`;
  }
});

Object.assign(window, { THREE, camera, pose, pr, post, chamber, shared });
