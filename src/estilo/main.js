import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { sunAltitude } from '../sun.js';
import { toonUniforms } from './toon.js';
import { createRoom } from './room.js';
import { createBird } from './bird.js';
import { createOutside, envUniforms } from './outside.js';
import { GradeShader } from './post.js';
import { smooth } from './anim.js';

// "Estilo": the window demo's city view, restyled like a modern Nintendo diorama.
// URL params: ?modo=dia|noche  ?lluvia=0  ?pajaro=ya (bird arrives at once)  ?planta=1 (plant jumps & blooms on load)

const PLACE = { lat: 49.2827, lon: -123.1207, tz: 'America/Vancouver' }; // example location (sun, clock)
const params = new URLSearchParams(location.search);
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;

const renderer = new THREE.WebGLRenderer({ antialias: false, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.toneMapping = THREE.NeutralToneMapping; // keeps hue and saturation, unlike ACES/AgX
renderer.toneMappingExposure = 1.0;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
document.body.prepend(renderer.domElement);

const scene = new THREE.Scene();
scene.fog = new THREE.Fog(0xbfeaff, 60, 700);
const camera = new THREE.PerspectiveCamera(40, 1, 0.05, 4000);
const eye = new THREE.Vector3(0.12, 1.7, 3.5);
const lookAt = new THREE.Vector3(0, 1.5, -1);

// ---- lights: hemisphere fill, a warm key with soft shadows, a cool back light from the window ----
const hemi = new THREE.HemisphereLight(0xcfe9ff, 0xffd7a8, 1.3);
const key = new THREE.DirectionalLight(0xfff0d8, 2.4);
key.position.set(-3.4, 3.6, 2.2);
key.target.position.set(0, 1, 0);
key.castShadow = true;
key.shadow.mapSize.set(2048, 2048);
Object.assign(key.shadow.camera, { left: -1.9, right: 1.9, top: 1.6, bottom: -0.8, near: 1, far: 12 });
key.shadow.bias = -0.0004;
key.shadow.normalBias = 0.015;
key.shadow.radius = 3;
const back = new THREE.DirectionalLight(0x9fd8ff, 1.0);
back.position.set(0.6, 2.2, -3);
scene.add(hemi, key, key.target, back);

const room = createRoom();
scene.add(room.group);
const bird = createBird();
scene.add(bird.group);
const outside = createOutside(scene);

// ---- post ----
const rt = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, samples: 4 });
const composer = new EffectComposer(renderer, rt);
composer.addPass(new RenderPass(scene, camera));
const bloom = new UnrealBloomPass(new THREE.Vector2(1, 1), 0.5, 0.55, 0.9);
composer.addPass(bloom);
composer.addPass(new OutputPass());
const grade = new ShaderPass(GradeShader);
composer.addPass(grade);

function resize() {
  const w = innerWidth, h = innerHeight;
  renderer.setSize(w, h);
  composer.setSize(w, h);
  camera.aspect = w / h;
  const portrait = camera.aspect < 1;
  camera.fov = portrait ? 64 : 40;
  eye.z = portrait ? 3.9 : 3.5;
  camera.updateProjectionMatrix();
  grade.uniforms.uRes.value.copy(renderer.getDrawingBufferSize(new THREE.Vector2()));
}
addEventListener('resize', resize);
resize();
camera.position.copy(eye);

// ---- day / night palettes ----
const DAY = {
  skyTop: 0x2f9bff, horizon: 0xc4ecff, hemiSky: 0xcfe9ff, hemiGround: 0xffd7a8, hemi: 1.35, key: 0xfff0d8, keyI: 2.4,
  back: 0x9fd8ff, backI: 1.0, shade: 0x6b5bd6, rim: 0xfff2d0, rimI: 0.45, bloom: 0.45,
};
const NIGHT = {
  skyTop: 0x0a1250, horizon: 0x4a3c96, hemiSky: 0x5866c9, hemiGround: 0x3a2a55, hemi: 0.8, key: 0x9fb0ff, keyI: 0.55,
  back: 0x7d8dff, backI: 1.1, shade: 0x2a2a80, rim: 0xa8c0ff, rimI: 0.65, bloom: 0.5,
};
const cA = new THREE.Color(), cB = new THREE.Color();
const mixC = (out, a, b, k) => out.copy(cA.set(a)).lerp(cB.set(b), k);

let mode = { dia: 'day', noche: 'night' }[params.get('modo')] ?? 'auto';
let rainOn = params.get('lluvia') !== '0';
let night = null;

// ---- HUD ----
const $ = (s) => document.querySelector(s);
const modeButtons = [...document.querySelectorAll('[data-mode]')];
const syncHud = () => {
  modeButtons.forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.mode === mode)));
  $('#rain').setAttribute('aria-pressed', String(rainOn));
};
modeButtons.forEach((b) => b.addEventListener('click', () => { mode = b.dataset.mode; syncHud(); }));
$('#rain').addEventListener('click', () => { rainOn = !rainOn; syncHud(); });
let linesOn = true;
$('#lines').addEventListener('click', () => {
  linesOn = !linesOn;
  scene.traverse((o) => { if (o.userData.isOutline) o.visible = linesOn; });
  $('#lines').setAttribute('aria-pressed', String(linesOn));
});
syncHud();
const fmt = new Intl.DateTimeFormat('es', { timeZone: PLACE.tz, hour: '2-digit', minute: '2-digit' });

// ---- picking ----
const pointer = new THREE.Vector2();
const ray = new THREE.Raycaster();
const pickables = [...room.pickables, { object: bird.hit, onPick: () => bird.poke() }];
function pick(e) {
  const p = new THREE.Vector2((e.clientX / innerWidth) * 2 - 1, -(e.clientY / innerHeight) * 2 + 1);
  ray.setFromCamera(p, camera);
  for (const hit of ray.intersectObjects(pickables.map((x) => x.object), true)) {
    let o = hit.object;
    while (o) {
      const found = pickables.find((x) => x.object === o);
      if (found) return found;
      o = o.parent;
    }
  }
  return null;
}
addEventListener('pointermove', (e) => {
  pointer.set((e.clientX / innerWidth) * 2 - 1, (e.clientY / innerHeight) * 2 - 1);
  renderer.domElement.style.cursor = pick(e) ? 'pointer' : 'default';
});
renderer.domElement.addEventListener('pointerdown', (e) => { const p = pick(e); if (p) p.onPick(); });
if (params.get('planta') === '1') setTimeout(() => room.pickables[1].onPick(), 900);

// ---- loop ----
const clock = new THREE.Clock();
let hudTick = -1;
renderer.setAnimationLoop(() => {
  const dt = Math.min(clock.getDelta(), 1 / 20);
  const t = clock.elapsedTime;
  const now = new Date();
  const target = mode === 'day' ? 0 : mode === 'night' ? 1 : smooth(4, -8, sunAltitude(now, PLACE.lat, PLACE.lon));
  night = night === null ? target : night + (target - night) * Math.min(1, dt * 1.6);
  envUniforms.uNight.value = night;
  envUniforms.uRain.value += ((rainOn ? 1 : 0) - envUniforms.uRain.value) * Math.min(1, dt * 3);

  if (t - hudTick > 1) { hudTick = t; $('#clock').textContent = fmt.format(now); }

  // palette blend
  mixC(envUniforms.uSkyTop.value, DAY.skyTop, NIGHT.skyTop, night);
  mixC(envUniforms.uSkyHorizon.value, DAY.horizon, NIGHT.horizon, night);
  scene.fog.color.copy(envUniforms.uSkyHorizon.value);
  mixC(hemi.color, DAY.hemiSky, NIGHT.hemiSky, night);
  mixC(hemi.groundColor, DAY.hemiGround, NIGHT.hemiGround, night);
  hemi.intensity = THREE.MathUtils.lerp(DAY.hemi, NIGHT.hemi, night);
  mixC(key.color, DAY.key, NIGHT.key, night);
  key.intensity = THREE.MathUtils.lerp(DAY.keyI, NIGHT.keyI, night);
  mixC(back.color, DAY.back, NIGHT.back, night);
  back.intensity = THREE.MathUtils.lerp(DAY.backI, NIGHT.backI, night);
  mixC(toonUniforms.uShadeColor.value, DAY.shade, NIGHT.shade, night);
  mixC(toonUniforms.uRimColor.value, DAY.rim, NIGHT.rim, night);
  toonUniforms.uRimStrength.value = THREE.MathUtils.lerp(DAY.rimI, NIGHT.rimI, night);
  bloom.strength = THREE.MathUtils.lerp(DAY.bloom, NIGHT.bloom, night);

  const k = reduceMotion ? 0 : 1;
  camera.position.x += (eye.x + pointer.x * 0.22 * k - camera.position.x) * 0.05;
  camera.position.y += (eye.y - pointer.y * 0.1 * k - camera.position.y) * 0.05;
  camera.position.z += (eye.z - camera.position.z) * 0.05;
  camera.lookAt(lookAt);
  bird.setLook(pointer.x);

  room.update(dt, t, { night });
  bird.update(dt, t);
  outside.update(dt, t);
  composer.render();
});

if (params.get('pajaro') === 'ya') bird.update(5, 0); // skip the initial wait

Object.assign(window, { THREE, scene, camera, renderer, room, bird, bloom, grade });
