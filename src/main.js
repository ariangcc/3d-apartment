import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { createOutside } from './outside.js';
import { createRoom, WINDOW } from './room.js';
import { sunAltitude, hourIn } from './sun.js';

const PLACE = { lat: 49.2827, lon: -123.1207, tz: 'America/Vancouver' }; // example location (sun, clock)
const params = new URLSearchParams(location.search);
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;

const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.1;
document.body.prepend(renderer.domElement);

const camera = new THREE.PerspectiveCamera(50, 1, 0.05, 6000);
const eye = new THREE.Vector3(0, 1.5, 2.1);
const lookAt = new THREE.Vector3(0, 1.45, -20);
camera.position.copy(eye);

const outside = createOutside();
const room = createRoom();
const main = new THREE.Scene();
main.background = new THREE.Color(0x000000);
main.add(room.group);

// The outside is rendered into this HDR target, with mipmaps so the glass can blur it cheaply.
const outsideRT = new THREE.WebGLRenderTarget(1, 1, {
  type: THREE.HalfFloatType,
  generateMipmaps: true,
  minFilter: THREE.LinearMipmapLinearFilter,
  magFilter: THREE.LinearFilter,
});
room.glass.material.uniforms.tOutside.value = outsideRT.texture;

const composer = new EffectComposer(renderer);
composer.addPass(new RenderPass(main, camera));
const bloom = new UnrealBloomPass(new THREE.Vector2(1, 1), 0.45, 0.5, 1.0);
composer.addPass(bloom);
composer.addPass(new OutputPass());

function resize() {
  const w = innerWidth, h = innerHeight;
  renderer.setSize(w, h);
  composer.setSize(w, h);
  camera.aspect = w / h;
  // keep the whole window in view on narrow screens
  camera.fov = camera.aspect < 1 ? 70 : 50;
  camera.updateProjectionMatrix();
  const buf = renderer.getDrawingBufferSize(new THREE.Vector2());
  outsideRT.setSize(buf.x, buf.y);
  room.glass.material.uniforms.uRes.value.copy(buf);
  outside.uniforms.uPx.value = buf.y / (2 * Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2));
}
addEventListener('resize', resize);
resize();

// Parallax: the eye drifts with the pointer, so the frame slides against the far city.
const pointer = new THREE.Vector2();
addEventListener('pointermove', (e) => {
  pointer.set((e.clientX / innerWidth) * 2 - 1, (e.clientY / innerHeight) * 2 - 1);
});

// HUD
const $ = (id) => document.getElementById(id);
const hourInput = $('hour'), rainInput = $('rain');
let hourOverride = params.has('hora') ? Number(params.get('hora')) : null;
if (params.has('lluvia')) rainInput.value = params.get('lluvia');
hourInput.addEventListener('input', () => { hourOverride = Number(hourInput.value); });
$('live').addEventListener('click', () => { hourOverride = null; });
const fmt = new Intl.DateTimeFormat('es', { timeZone: PLACE.tz, hour: '2-digit', minute: '2-digit' });

function sceneDate() {
  const now = new Date();
  if (hourOverride === null) return now;
  return new Date(now.getTime() + (hourOverride - hourIn(now, PLACE.tz)) * 3600e3);
}

const smooth = (a, b, x) => { const t = Math.min(Math.max((x - a) / (b - a), 0), 1); return t * t * (3 - 2 * t); };
const clock = new THREE.Clock();
let hudTick = 0;

renderer.setAnimationLoop(() => {
  const t = clock.getElapsedTime();
  const date = sceneDate();
  const alt = sunAltitude(date, PLACE.lat, PLACE.lon);
  const night = smooth(4, -8, alt);
  const rain = Number(rainInput.value);

  if (t - hudTick > 0.5 || hudTick === 0) {
    hudTick = t;
    $('clock').textContent = fmt.format(date);
    $('sun').textContent = `sol ${alt.toFixed(1)}° · ${night > 0.5 ? 'noche' : 'día'}`;
    if (document.activeElement !== hourInput) hourInput.value = hourIn(date, PLACE.tz).toFixed(2);
  }

  const k = reduceMotion ? 0 : 1;
  camera.position.x += (eye.x + pointer.x * 0.45 * k + Math.sin(t * 0.13) * 0.04 * k - camera.position.x) * 0.05;
  camera.position.y += (eye.y - pointer.y * 0.2 * k - camera.position.y) * 0.05;
  camera.lookAt(lookAt);

  outside.update(t, night, rain);
  room.update(t, night, rain);

  renderer.setRenderTarget(outsideRT);
  renderer.render(outside.scene, camera);
  renderer.setRenderTarget(null);
  composer.render();
});

// for the console while tuning
Object.assign(window, { THREE, camera, renderer, bloom, WINDOW });
