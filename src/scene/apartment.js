// A composed apartment as a reusable scene: assets placed from a LAYOUT, a view outside the windows, day / night
// lighting and the post chain from src/scene/lighting.js:
//   city → its own HDR target → the room scene's background (scene.backgroundIntensity dims it)
//   room RenderPass (MSAA targets) → GTAO (reads the beauty depth) → [outline] → bloom → OutputPass (tone mapping)
// Day: Neutral tone mapping, exposure 1.3, captured room probe as SH light probe (GI) + box-projected reflections.
// Night (the default): AgX, low exposure, lit by the floor lamp (real point lights + emissive globes), the
// screens and the city; the probe captured under those lights is a faint warm bounce. All in LIGHTING + syncLamp, so
// a baked lightmap can replace it later.
//
//   const apt = await createApartmentScene({ renderer, layout, mode: 'dia' | 'noche', quality: 'normal', onProgress })
//   layout: [{ id, pos: [x, y, z], rotY (deg), params, frame: 'room' | 'desk', backGap }]
//   registry: the assets (an array or an async loader); default: loadRegistry() (src/darkroom/registry.js)
//   roles: which layout ids play which part in the lighting (ROLES below); the defaults only know the engine's examples
//   createOutside({ renderer }): the view through the windows (async, → { scene, update(t, night), kind, … } or null);
//     default: the procedural one (src/outside.js)
//   hide: { layoutId: [mesh index, …] }: meshes a page never shows, built but not drawn
//   await apt.ready()   // textures, shader compile, room capture (probe/reflections)
//   → { renderer, scene, camera, outCam, outside, composer, items, outline, update(t), render(), resize(w, h),
//       setMode(mode), setQuality(name), rebuildItem(item, paramsPatch), itemsById(id), lights, L }
import * as THREE from 'three';
import { OutlinePass } from 'three/addons/postprocessing/OutlinePass.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { loadRegistry, mergeParams, buildSafe, safeUpdate, buildCtx, disposeReplaced } from '../darkroom/registry.js';
import { PRESETS, resolveQuality, apply as applyPreset, dprCap, invalidateShadows, trimShadowCasters, fitSunShadow } from './quality.js';
import { createPipeline, captureRoomProbe, applyBoxProjection, configureToneMapping, createContactShadows } from './lighting.js';
import { createWindowVisibility } from './window-visibility.js';
import { setTextureRenderer, deferTextureLoads, loadTextures, textureLoaded, loadRemainingTextures, pauseRemainingTextures, setTextureGate } from '../assets/_kit.js';

const DEG = Math.PI / 180;

// ---------- lighting presets ----------
// Light rig (night tuned by eye, day = sunny afternoon with cumulus) plus the
// looks in src/scene/lighting.js (LOOK): tone/exposure, gi = SH probe from the room capture (the flat
// hemisphere/ambient fill drops to 25 % while it is on), envCap = intensity of the captured reflections,
// bloomThreshold = scene-linear level where bloom starts (before exposure).
export const LIGHTING = {
  // Night: a dark room lit by its practicals (the floor lamp's three opal globes, the screens, the city through the
  // blinds), AgX with a low exposure so the globes and screens roll off instead of clipping. The lamp is real light
  // (three point lights, one shadowed, see syncLamp) and the probe captured with it gives a faint warm bounce; the
  // flat fills are almost gone. lamp*: the SIMRISHAMN asset's params (per globe, cd), lampRange: light cut-off (m);
  // capEnv: the procedural env's strength while the room is captured (night: none, the capture only sees real lights).
  noche: {
    tone: 'agx', exposure: 0.22, gi: true, giIntensity: 0.08, envCap: 0.5, capEnv: 0,
    bloom: 0.2, bloomThreshold: 2.2, env: 0.0, outside: 1.5, ambient: 0.004, warm: 0.012, back: 0.35, city: 3, cityColor: '#8fa8e8',
    screenGlow: 1.2, sun: 0, clouds: 0, hemiSky: '#ffcf98', hemiGround: '#2b1a10',
    lamp: true, lampIntensity: 7.2, lampGlow: 11, // lampIntensity ×1.6 with the bake's night gain (src/bake/bake.js LOOK)
    lampGlowWhite: 0.15, lampTemp: 2800, lampRange: 7, lampShadow: true,
  },
  dia: {
    tone: 'neutral', exposure: 1.3, gi: true, giIntensity: 0.8, envCap: 0.6, capEnv: 0.45,
    bloom: 0.08, bloomThreshold: 0.92, env: 0.45, outside: 0.85, ambient: 0.12, warm: 0.6, back: 0, city: 60, cityColor: '#dbe8ff',
    screenGlow: 0.05, sun: 3.2, clouds: 0.55, hemiSky: '#e4edff', hemiGround: '#8a6a4c', lamp: false, lampShadow: false,
  },
};
export const SUN_DIR = new THREE.Vector3(0.35, 0.62, -0.7).normalize(); // towards the sun, room frame
// where the room is captured from (probe + reflections), room frame: the middle of the living room at eye-ish height
const PROBE_AT = new THREE.Vector3(-0.4, 1.3, 1.9);
// the parts some layout items play (layout ids; null / [] when the layout has none):
//   desk: { id, depth, height, at: { x, z } }: items with frame 'desk' sit on its top (at: where it is when the
//     layout has no desk entry)
//   screens: ids whose mesh named 'screen' gets a glow spot light (the first two)
//   pictureScreen: id whose 'screen' shows screenPicture
//   room: { id, floor }: the room shell; the reflections are box-projected over its mesh named `floor`, up to its
//     params.ceiling
//   lamp: { id, key }: the floor lamp the night preset drives (LIGHTING lamp*); its point light named `key` may cast
//     shadows
//   msaaRebuild: ids rebuilt when the MSAA setting changes (ctx.msaa: alpha-to-coverage materials)
export const ROLES = {
  desk: null,
  screens: [],
  pictureScreen: null,
  room: null,
  lamp: { id: 'lampara-simrishamn', key: 'globe-top-light' },
  msaaRebuild: [],
};
// page quality preset → lighting pipeline (src/scene/lighting.js QUALITY + overrides)
const PIPE = {
  normal: { quality: 'normal', overrides: { outsideMsaa: 0 }, contact: true },
  media: { quality: 'normal', overrides: { outsideMsaa: 0, aoScale: 0.5, aoSamples: 8 }, contact: true },
  reducida: { quality: 'reduced', overrides: { ao: 'none', msaa: 0, bloom: false, contactShadows: false }, contact: false },
};

export async function createApartmentScene({
  renderer, layout, mode = 'dia', quality = 'normal', onProgress = () => {}, extras = [], fov = 50,
  views = null, sunFit = null, bake = false, hide = null,
  registry = null, roles = {}, createOutside = null, probeAt = PROBE_AT,
  // a picture (URL) for roles.pictureScreen's screen; null: the screen keeps its own material
  screenPicture = null,
  // progressive: texture files are held at build (src/assets/_kit.js deferTextureLoads); the page asks for what each
  // view shows (loadTexturesFor) and the rest in the background (loadRemaining). Off: everything loads at once.
  progressive = false,
  // onBuilt({ scene, camera, texturesSeenBy, loadTextures }): every item is built and placed, before the outside, the
  // bake and the pipeline are waited for (a page asks for the first view's texture files there, so they download
  // alongside those)
  onBuilt = null,
}) {
  const progress = (k, v) => { try { onProgress(k, v); } catch { /* UI only */ } };
  const R = { ...ROLES, ...roles };
  const isRole = (it, role) => !!role && it.entry.id === (role.id ?? role);
  setTextureRenderer(renderer); // KTX2 textures (src/assets/_kit.js), before anything is built
  deferTextureLoads(progressive);
  let resScale = 1; // adaptive resolution factor (setResolutionScale)
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(fov, 16 / 9, 0.03, 60);
  const outCam = new THREE.PerspectiveCamera(fov, 16 / 9, 0.5, 150000);
  const frustum = new THREE.Frustum(), fm = new THREE.Matrix4(), sph = new THREE.Sphere(); // texturesSeenBy

  // ---------- downloads ----------
  let outside = null;
  // the downloads start together: the outside's data, the bake's UVs and atlases, the saved room capture (each awaited
  // where it is needed; the furniture is built meanwhile)
  const outsideP = createOutside
    ? Promise.resolve().then(() => createOutside({ renderer })).catch((err) => { console.warn('[apartment] outside', err); return null; })
    : null;
  const bakeP = bake ? import('../bake/bake.js')
    .then((m) => m.loadBake({ base: import.meta.env.BASE_URL + 'bake/', quality: resolveQuality(quality), mode: Array.isArray(bake) && !bake.includes(mode) ? bake[0] : mode, preload: !Array.isArray(bake) }))
    .catch((err) => { console.warn('[apartment] bake', err); return null; }) : null;
  // the night's room capture, saved by a capture script (public/bake/probe-noche.*): the reflections' PMREM atlas
  // and the SH fill, so the night skips the capture (three cube renders of the whole flat, two PMREMs, two GPU
  // readbacks) at load. ?probe=live captures anyway (the capture script itself, and comparisons). The lighter presets load the
  // 128 px capture (probe-noche-128.*: their own capture size, a quarter of the download).
  const probeQ = resolveQuality(quality);
  const probeP = (bake === true || (Array.isArray(bake) && bake.includes('noche'))) && !/[?&]probe=live\b/.test(globalThis.location?.search ?? '')
    ? loadProbeFile(import.meta.env.BASE_URL + 'bake/', probeQ === 'normal' ? '' : '-128').then((p) => p ?? (probeQ === 'normal' ? null : loadProbeFile(import.meta.env.BASE_URL + 'bake/', '')))
    : null;

  // ---------- assets ----------
  const assets = registry ? [await (typeof registry === 'function' ? registry() : registry)].flat() : await loadRegistry();
  progress('registro', 1);
  const byId = Object.fromEntries(assets.map((a) => [a.id, a]));
  const items = [];
  const deskEntry = R.desk ? layout.find((e) => e.id === R.desk.id) : null;
  let deskHeight = R.desk?.height ?? 0.75;

  function place(it) {
    const { entry, object, asset } = it;
    const [x, y, z] = entry.pos;
    if (entry.frame === 'desk') {
      let lz = z;
      if (entry.backGap !== undefined && asset?.dims?.d) lz = -(R.desk?.depth ?? 0.7) / 2 + entry.backGap + asset.dims.d / 2;
      const dr = (deskEntry?.rotY || 0) * DEG;
      const dx = deskEntry ? deskEntry.pos[0] : (R.desk?.at?.x ?? 0), dz = deskEntry ? deskEntry.pos[2] : (R.desk?.at?.z ?? 0);
      object.position.set(dx + x * Math.cos(dr) + lz * Math.sin(dr), deskHeight + y, dz - x * Math.sin(dr) + lz * Math.cos(dr));
      object.rotation.set(0, dr + (entry.rotY || 0) * DEG, 0);
    } else {
      object.position.set(x, y, z);
      object.rotation.set(0, (entry.rotY || 0) * DEG, 0);
    }
  }

  let screenTex = null;
  function dress(it) {
    it.object.traverse((o) => {
      if (o.isMesh) { o.castShadow = o.castShadow !== false; o.receiveShadow = true; }
      if (o.isLight && o.shadow && o.castShadow) { o.shadow.mapSize.set(512, 512); o.shadow.bias = -0.002; }
    });
    if (!isRole(it, R.pictureScreen) || !screenTex) return;
    const scr = it.object.getObjectByName('screen');
    if (!scr) return;
    const m = scr.material;
    m.map = screenTex;
    m.emissiveMap = screenTex;
    m.color?.set('#000000');
    m.emissive?.set('#ffffff');
    m.emissiveIntensity = 3.2 * (it.params.screenBrightness ?? 1) * (it.params.screenOn === false ? 0 : 1);
    m.needsUpdate = true;
  }

  function buildItem(entry) {
    const asset = byId[entry.id];
    if (!asset) { console.warn(`Falta el asset ${entry.id}`); return null; }
    const p = mergeParams(asset, entry.params || {});
    // ctx.msaa tells assets the render targets are multisampled (e.g. a knit mesh uses alpha-to-coverage then)
    const r = buildSafe(asset, p, { ...buildCtx, msaa: PRESETS[qName].msaa });
    r.object.traverse((o) => {
      const m = o.material;
      if (o.isMesh && m && !Array.isArray(m) && m.transparent && m.opacity < 0.5) o.castShadow = false;
    });
    if (R.desk && asset.id === R.desk.id) deskHeight = p.height ?? deskHeight;
    return { entry, asset, object: r.object, params: p };
  }

  let qName = resolveQuality(quality);
  // the desk first: what sits on it needs its height
  const isDesk = (e) => !!R.desk && e.id === R.desk.id;
  const sorted = [...layout].sort((a, b) => isDesk(b) - isDesk(a));
  sorted.forEach((entry, i) => {
    const it = buildItem(entry);
    if (it) items.push(it);
    progress('objetos', (i + 1) / sorted.length);
  });
  for (const it of items) { place(it); scene.add(it.object); }
  // page-only objects (simple placeholders), already positioned in the room frame
  for (const ex of extras) {
    const object = ex.build(THREE);
    object.traverse((o) => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } });
    const it = { entry: { id: ex.id, frame: 'room', pos: ex.pos, rotY: ex.rotY || 0 }, asset: { id: ex.id }, object, params: {} };
    place(it); scene.add(object); items.push(it);
  }
  items.forEach(dress);
  // hide: meshes (Object3D.traverse order inside the item, as the bake's keys) that this page never shows: still built
  // (the lightmap's mesh keys stay put) and still seen by the room capture (probe and reflections keep their look),
  // only never drawn on screen
  const unseen = new Set();
  function hideUnseen(it) {
    const want = hide?.[it.entry.id];
    if (!want) return;
    const ks = new Set(want);
    let k = 0;
    it.object.traverse((o) => { if (o.isMesh && ks.has(k++)) { o.visible = false; unseen.add(o); } });
  }
  items.forEach(hideUnseen);
  try { onBuilt?.({ scene, camera, texturesSeenBy, loadTextures }); } catch (err) { console.warn('[apartment] onBuilt', err); }

  // ---------- outside ----------
  if (outsideP) outside = await outsideP;
  if (!outside) try {
    const { createOutside } = await import('../outside.js');
    outside = createOutside();
    outside.kind = 'outside';
  } catch (e2) { console.warn('Sin vista exterior', e2); }
  // known viewpoints (main view + the page's other cameras, and the tweens between them): drop the city instances no view can
  // see, and draw far street trees with a reduced index (src/perf/city-cull.js). Skipped for a free camera.
  if (outside && outside.kind !== 'vista' && views?.length) {
    try {
      const { cullCityToViews, simplifyFarInstances } = await import('../perf/city-cull.js');
      const cull = cullCityToViews(outside.scene, views, { tweenFrom: views[0] });
      const lod = simplifyFarInstances(outside.scene);
      outside.culling = { cull: cull.stats, lod: lod.stats };
    } catch (err) { console.warn('[apartment] city cull', err); }
  }
  progress('ciudad', 1);

  // offline-baked lighting (src/bake/bake.js, scripts/bake/): lightmaps on every static surface instead of the realtime
  // lights, shadows, AO and probe fill there (the realtime rig still lights what is not baked: screens, glass)
  const baker = bakeP ? await bakeP : null;
  baker?.apply(items);
  // bake: true (every mode) or a list of the modes that use it (e.g. ['noche']; the day stays realtime)
  const bakeOn = (m) => !!baker && (bake === true || (Array.isArray(bake) && bake.includes(m)));
  // the saved night capture (probeP above), when the night is baked
  const probeFile = bakeOn('noche') ? probeP : null;
  const screenLoaded = !screenPicture || !R.pictureScreen ? Promise.resolve() : new Promise((resolve) => {
    new THREE.TextureLoader().load(screenPicture, (t) => {
      t.colorSpace = THREE.SRGBColorSpace;
      t.anisotropy = 8;
      screenTex = t;
      items.filter((it) => isRole(it, R.pictureScreen)).forEach(dress);
      resolve();
    }, undefined, () => resolve());
  });

  // small meshes (keys, cables, pens…) stop casting shadows: sub-texel at our map sizes
  trimShadowCasters(scene, PRESETS[resolveQuality(quality)].minCasterRadius);

  // ---------- lights ----------
  const L = { ...LIGHTING[mode === 'noche' ? 'noche' : 'dia'] };
  const pmrem = new THREE.PMREMGenerator(renderer);
  // procedural fill env: lights the first room capture (and the room until it exists). Made at the room probe's size
  // (relight below: 256 on normal, 128 otherwise): the env map's size is part of every lit program's key, so a fill env
  // of another size would have every shader compiled twice on first load (r169's fromScene always uses 256)
  const probeSize = qName === 'normal' ? 256 : 128;
  const setSize = pmrem._setSize;
  pmrem._setSize = function () { return setSize.call(this, probeSize); };
  const baseEnv = pmrem.fromScene(new RoomEnvironment(), 0.04);
  pmrem.dispose();
  scene.environment = baseEnv.texture;
  const hemi = new THREE.HemisphereLight(L.hemiSky, L.hemiGround, L.warm);
  const amb = new THREE.AmbientLight('#a08c74', L.ambient);
  const back = new THREE.PointLight('#ffc98e', L.back, 0, 2);
  back.position.set(-1.4, 2.2, 2.9);
  scene.add(hemi, amb, back);
  const city = new THREE.SpotLight(L.cityColor, L.city, 0, 0.75, 0.7, 2);
  city.position.set(0.3, 2.4, -2.6);
  city.target.position.set(0.1, 0.8, 1.3);
  city.castShadow = true;
  city.shadow.mapSize.set(2048, 2048);
  city.shadow.bias = -0.0003;
  city.shadow.normalBias = 0.01;
  city.shadow.camera.near = 1;
  city.shadow.camera.far = 9;
  scene.add(city, city.target);
  const sun = new THREE.DirectionalLight('#fff1dc', L.sun);
  sun.castShadow = true;
  sun.target.position.set(-1, 0, 4);
  sun.position.copy(sun.target.position).addScaledVector(SUN_DIR, 14);
  sun.shadow.mapSize.set(4096, 4096);
  Object.assign(sun.shadow.camera, { left: -7, right: 7, top: 7, bottom: -7, near: 1, far: 30 });
  sun.shadow.bias = -0.0004;
  sun.shadow.normalBias = 0.02;
  scene.add(sun, sun.target);
  // sunFit { center, halfSize, mapSize }: a tighter shadow frustum around the sunlit part of the room keeps the same
  // texel density with a smaller map (measured: 2048² over ±3.5 m ≈ 4096² over ±7 m, a quarter of the memory)
  if (sunFit) {
    fitSunShadow(sun, new THREE.Vector3(...sunFit.center), sunFit.halfSize ?? 3.5, 14);
    sun.userData.maxShadowMap = sunFit.mapSize ?? 2048;
  }
  if (outside?.uniforms && outside.kind !== 'vista') outside.uniforms.uSunDir.value.copy(SUN_DIR);
  const glowMain = new THREE.SpotLight('#cfd8ff', L.screenGlow, 2.5, 1.0, 1, 2);
  const glowSecond = new THREE.SpotLight('#d8e2ff', L.screenGlow * 0.5, 1.5, 1.0, 1, 2);
  scene.add(glowMain, glowSecond, glowMain.target, glowSecond.target);
  // SH light probe from the room capture. Always in the scene (intensity 0 at night): adding/removing a probe changes
  // every shader (numLightProbes), i.e. a full recompile on each day/night switch.
  const probe = new THREE.LightProbe();
  probe.intensity = 0;
  scene.add(probe);
  scene.updateMatrixWorld(true);
  {
    const v = new THREE.Vector3();
    const [s1, s2] = [0, 1].map((k) => items.find((i) => isRole(i, R.screens[k]))?.object.getObjectByName('screen'));
    if (s1) { s1.getWorldPosition(v); glowMain.position.copy(v).add(new THREE.Vector3(0, 0, 0.04)); glowMain.target.position.set(v.x, deskHeight, v.z + 0.6); }
    if (s2) { s2.getWorldPosition(v); glowSecond.position.copy(v).add(new THREE.Vector3(0, 0, 0.04)); glowSecond.target.position.set(v.x, deskHeight, v.z + 0.4); }
  }

  // box-projected reflections: the living room's floor footprint, floor to ceiling
  const roomBox = new THREE.Box3();
  {
    const living = R.room ? items.find((i) => isRole(i, R.room))?.object.getObjectByName(R.room.floor) : null;
    if (living) {
      roomBox.setFromObject(living);
      roomBox.min.y = 0;
      roomBox.max.y = layout.find((e) => e.id === R.room.id)?.params?.ceiling ?? 2.3;
    }
  }
  const boxProject = (root) => { if (!roomBox.isEmpty()) applyBoxProjection(root, { min: roomBox.min, max: roomBox.max, position: probeAt }); };
  boxProject(scene);

  // ---------- post (src/scene/lighting.js createPipeline) ----------
  let currentMode = mode === 'noche' ? 'noche' : 'dia';
  // hover/focus highlight: a thin, glow-less edge (only costs anything while selectedObjects is non-empty)
  const outline = new OutlinePass(new THREE.Vector2(1, 1), scene, camera);
  Object.assign(outline, { edgeStrength: 2.2, edgeGlow: 0, edgeThickness: 1, pulsePeriod: 0 });
  outline.visibleEdgeColor.set('#f4e6cf');
  outline.hiddenEdgeColor.set('#3a3226');
  if (!outside) scene.background = new THREE.Color('#05060a');

  let pipe = null;
  // the outside is only drawn while a window pane is in the camera's frustum
  const windowVisible = createWindowVisibility(scene, camera);
  async function buildPipeline() {
    const P = bakeOn(currentMode) ? baker.pipe(PIPE[qName]) : PIPE[qName];
    // an outside of kind 'vista' (a panorama with alpha-to-coverage foliage) needs a multisampled outside target for
    // its leaf edges (no shimmer when the camera moves); a city doesn't
    const overrides = outside?.kind === 'vista' && qName !== 'reducida' ? { ...P.overrides, outsideMsaa: 2 } : P.overrides;
    const next = await createPipeline({
      renderer, scene, camera, quality: P.quality, overrides, bloom: { strength: L.bloom },
      outside: outside ? { scene: outside.scene, camera: outCam, brightness: L.outside, visible: windowVisible } : null,
    });
    outside?.setSoftEdges?.((next.outsideRT?.samples ?? 0) > 0);
    const passes = next.composer.passes;
    next.composer.insertPass(outline, passes.indexOf(next.passes.bloomPass ?? next.passes.outputPass));
    const old = pipe;
    pipe = next;
    if (old) {
      old.composer.removePass(outline);
      old.dispose();
      old.composer.dispose();
    }
    return next;
  }
  await buildPipeline();

  // ---------- lighting state ----------
  function applyLights() {
    scene.environmentIntensity = L.env;
    hemi.color.set(L.hemiSky); hemi.groundColor.set(L.hemiGround);
    hemi.intensity = L.warm * (L.gi ? 0.25 : 1);
    amb.intensity = L.ambient * (L.gi ? 0.25 : 1);
    back.intensity = L.back;
    city.color.set(L.cityColor); city.intensity = L.city;
    sun.intensity = L.sun;
    glowMain.intensity = L.screenGlow; glowSecond.intensity = L.screenGlow * 0.5;
    if (pipe.passes.bloomPass) { pipe.passes.bloomPass.strength = L.bloom; pipe.passes.bloomPass.threshold = L.bloomThreshold ?? 0.92; }
    if (outside) scene.backgroundIntensity = L.outside;
    if (outside?.uniforms?.uClouds) outside.uniforms.uClouds.value = L.clouds;
    configureToneMapping(renderer, L.tone, L.exposure);
    if (bakeOn(currentMode)) baker.setMode(currentMode);
    refreshQuality();
    if (contact) contact.group.visible = PIPE[qName].contact && !bakeOn(currentMode);
  }
  // preset → renderer: shadow slots (sun by day, window spot), asset-light shadows off, frozen shadow maps (re-rendered
  // once now), MSAA samples, bloom on/off, anisotropy, pixel ratio
  function refreshQuality() {
    applyPreset(renderer, pipe.composer, [sun, city, lampKey], qName, { scenes: [scene], scale: resScale });
  }
  // adaptive resolution (the page decides): a factor on the preset's pixel ratio, re-sizing the composer
  function setResolutionScale(s) {
    s = Math.max(0.5, Math.min(1, s));
    if (Math.abs(s - resScale) < 0.01) return resScale;
    resScale = s;
    renderer.setPixelRatio(Math.min(globalThis.devicePixelRatio || 1, dprCap(qName)) * resScale);
    resize(size.w, size.h);
    return resScale;
  }

  // Room capture (src/scene/lighting.js captureRoomProbe): two bounces by day as in applyLighting() - capture lit by
  // the flat fill + RoomEnvironment, then lit by that probe with the fill dimmed, and keep the second.
  let capture = null; // { envRT }
  let relighting = Promise.resolve();
  let contact = null;
  let ready = false;
  async function captureRoom() {
    await baker?.settled(); // the capture sees the current mode's lightmaps
    const saved = currentMode === 'noche' && bakeOn('noche') ? await probeFile : null;
    if (saved) {
      const prevEnv = capture;
      capture = { envRT: saved.envRT };
      probe.sh.fromArray(saved.sh);
      probe.intensity = L.gi ? L.giIntensity : 0;
      scene.environment = saved.envRT.texture;
      applyLights();
      scene.environmentIntensity = L.envCap;
      if (prevEnv && prevEnv.envRT !== saved.envRT) prevEnv.envRT.dispose();
      return;
    }
    const outsideCfg = outside ? { scene: outside.scene, camera: outCam, brightness: L.outside } : null;
    try { outside?.update(0, currentMode === 'dia' ? 0 : 1, 0); } catch { /* keep going */ }
    const size = qName === 'normal' ? 256 : 128;
    const prevEnv = capture;
    // first bounce: flat fill at full strength, procedural env, no probe
    scene.environment = baseEnv.texture;
    scene.environmentIntensity = L.capEnv ?? 0.45;
    probe.intensity = 0;
    hemi.intensity = L.warm; amb.intensity = L.ambient;
    // the capture sees the whole flat, `hide` or not (frames drawn meanwhile show them too, harmlessly: off screen)
    unseen.forEach((o) => { o.visible = true; });
    let cap, cityCube;
    try {
      cap = await captureRoomProbe(renderer, scene, { position: probeAt, size, outside: outsideCfg, keepOutside: true });
      cityCube = cap.outsideRT;
      if (L.gi) {
        probe.copy(cap.lightProbe);
        probe.intensity = 1;
        hemi.intensity = L.warm * 0.25; amb.intensity = L.ambient * 0.25;
        const cap2 = await captureRoomProbe(renderer, scene, { position: probeAt, size, outside: outsideCfg, outsideCube: cap.outsideCube });
        cap.cubeRT.dispose(); cap.envRT.dispose();
        cap = cap2;
        probe.copy(cap.lightProbe);
      }
    } finally { unseen.forEach((o) => { o.visible = false; }); }
    cityCube?.dispose();
    probe.intensity = L.gi ? L.giIntensity : 0;
    cap.cubeRT.dispose(); // the PMREM copy and the SH coefficients are all that is kept
    capture = cap;
    scene.environment = cap.envRT.texture;
    applyLights();
    scene.environmentIntensity = L.envCap;
    if (prevEnv && !prevEnv.envRT.saved) prevEnv.envRT.dispose();
  }
  // for a capture script: the current capture as data (PMREM atlas as half floats, SH coefficients)
  function exportProbe() {
    const t = capture?.envRT;
    if (!t?.isWebGLRenderTarget) return null;
    const { width: w, height: h } = t;
    const half = new Uint16Array(w * h * 4); // read in the target's own type (half float)
    renderer.readRenderTargetPixels(t, 0, 0, w, h, half);
    if (!half.some((v) => v !== 0)) return null; // the read was refused (unreadable type): nothing to save
    const bytes = new Uint8Array(half.buffer);
    let bin = '';
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return { w, h, sh: probe.sh.toArray(), data: btoa(bin) };
  }
  function relight() {
    relighting = relighting.then(() => (ready ? captureRoom() : null)).catch((err) => console.warn('[apartment] captura', err));
    return relighting;
  }

  // ---------- mode / quality ----------
  function rebuild(it, patch) {
    if (!it) return;
    it.entry = { ...it.entry, params: { ...(it.entry.params || {}), ...patch } };
    const fresh = buildItem(it.entry);
    const old = it.object;
    scene.remove(old);
    Object.assign(it, { object: fresh.object, params: fresh.params });
    place(it); dress(it); hideUnseen(it);
    baker?.applyItem(it, items);
    scene.add(it.object);
    disposeReplaced(old, scene); // GPU leak fix: free what only the old object used (cached textures stay)
    boxProject(it.object);
    trimShadowCasters(it.object, PRESETS[qName].minCasterRadius);
    refreshQuality(); // asset lights of the new object + frozen shadows re-rendered once
    invalidateShadows(scene);
    contact?.update();
  }

  // The floor lamp by mode: on at night with the preset's strength (per-globe candela, glass glow, colour), off by day.
  // Its top globe's light is promoted from an asset light (never shadowed by the quality presets) to a shadow
  // candidate after the sun and the window spot: at night the sun is off, so it takes the second slot. 512² per cube
  // face, rendered once (frozen shadows), so the per-frame cost is one more shadow lookup in the room's shaders.
  let lampKey = null;
  function syncLamp() {
    const lampItem = R.lamp ? items.find((it) => isRole(it, R.lamp)) : null;
    if (!lampItem) return;
    const want = L.lamp ? { on: true, intensity: L.lampIntensity, glow: L.lampGlow, glowWhite: L.lampGlowWhite, colorTemp: L.lampTemp } : { on: false };
    lampKey = null;
    if (Object.entries(want).some(([k, v]) => v !== undefined && lampItem.params[k] !== v)) rebuild(lampItem, want);
    lampItem.object.traverse((o) => {
      if (!o.isPointLight) return;
      o.distance = L.lampRange ?? 0;
      if (o.name !== R.lamp.key) return;
      lampKey = o;
      o.userData.assetLight = false;
      o.userData.wantsShadow = !!L.lampShadow;
      o.userData.maxShadowMap = 512;
      o.shadow.bias = -0.003;
      o.shadow.normalBias = 0.02;
      o.shadow.radius = 3;
    });
  }

  function setMode(m) {
    const wasBaked = bakeOn(currentMode);
    currentMode = m === 'noche' ? 'noche' : 'dia';
    baker?.setEnabled(bakeOn(currentMode));
    if (wasBaked !== bakeOn(currentMode) && pipe) buildPipeline().then(() => resize(size.w, size.h)); // AO / contact on or off
    Object.assign(L, LIGHTING[currentMode]);
    syncLamp();
    applyLights();
    if (ready) { scene.environmentIntensity = L.envCap; probe.intensity = L.gi ? L.giIntensity : 0; relight(); }
    return currentMode;
  }

  let size = { w: 1, h: 1 };
  async function setQuality(name) {
    const next = resolveQuality(name);
    const changed = next !== qName;
    qName = next;
    if (changed) {
      await buildPipeline();
      // assets that depend on MSAA (e.g. a knit: alpha-to-coverage ↔ alphaHash) are rebuilt for the new targets
      items.filter((it) => R.msaaRebuild.includes(it.entry.id)).forEach((it) => rebuild(it, {}));
    }
    refreshQuality();
    if (contact) contact.group.visible = PIPE[qName].contact && !bakeOn(currentMode);
    resize(size.w, size.h);
    if (changed && ready) await relight();
    return qName;
  }

  function resize(w, h) {
    size = { w, h };
    renderer.setSize(w, h, false);
    pipe.composer.setPixelRatio(renderer.getPixelRatio());
    pipe.setSize(w, h);
    camera.aspect = outCam.aspect = w / h;
    camera.updateProjectionMatrix();
    if (outside?.uniforms?.uPx) {
      const buf = renderer.getDrawingBufferSize(new THREE.Vector2());
      outside.uniforms.uPx.value = buf.y / (2 * Math.tan((camera.fov * DEG) / 2));
    }
  }

  function update(t) {
    outCam.position.copy(camera.position);
    outCam.quaternion.copy(camera.quaternion);
    outCam.fov = camera.fov;
    outCam.aspect = camera.aspect;
    if (camera.view?.enabled) {
      const v = camera.view;
      outCam.setViewOffset(v.fullWidth, v.fullHeight, v.offsetX, v.offsetY, v.width, v.height);
    } else outCam.clearViewOffset();
    outCam.updateProjectionMatrix();
    if (outside) {
      try { outside.update(t, currentMode === 'dia' ? 0 : 1, 0); } catch { /* keep rendering the room */ }
    }
    for (const it of items) if (it.asset.build) safeUpdate(it.asset, it.object, t);
  }

  setMode(currentMode);
  refreshQuality();

  // Every texture the scenes use, uploaded to the GPU a few at a time across frames (renderer.initTexture) instead of
  // all inside the first render: that one frame used to block for seconds on a slow GPU, with the bar at its end.
  // Budget per slice ~12 ms, then a yield (the page stays responsive, the bar moves).
  async function uploadTextures(onStep) {
    const seen = new Set();
    for (const root of [scene, outside?.scene].filter(Boolean)) {
      root.traverse((o) => {
        for (const m of [o.material].flat()) {
          if (!m) continue;
          for (const v of Object.values(m)) if (v?.isTexture && !v.isRenderTargetTexture && v.image && !seen.has(v)) seen.add(v);
        }
      });
    }
    const list = [...seen];
    let i = 0;
    while (i < list.length) {
      const t0 = performance.now();
      while (i < list.length && performance.now() - t0 < 12) { try { renderer.initTexture(list[i]); } catch { /* the first frame uploads it */ } i++; }
      onStep(i / list.length);
      await new Promise((r) => setTimeout(r, 0));
    }
  }

  // textures → GPU upload → shader compile (parallel where KHR_parallel_shader_compile exists) → room capture →
  // contact shadows
  let readyP = null;
  function whenReady() {
    readyP ??= (async () => {
      // compiled against a render target, like every real frame (the composer and the outside view draw into one):
      // three keys programs by the target (linear output, no tone mapping) vs the canvas (sRGB, tone mapped), so a
      // compile against the canvas built ~50 programs no frame ever used and left the real ones to the first frame
      const compileAll = async () => {
        const prevRT = renderer.getRenderTarget();
        renderer.setRenderTarget(pipe?.composer?.readBuffer ?? null);
        try {
          const jobs = [renderer.compileAsync(scene, camera), outside ? renderer.compileAsync(outside.scene, outCam) : null];
          renderer.setRenderTarget(prevRT);
          await Promise.all(jobs);
        } catch { /* optional */ } finally { renderer.setRenderTarget(prevRT); }
      };
      await Promise.all([screenLoaded, buildCtx.texturesReady?.() ?? Promise.resolve(), baker?.ready()]);
      progress('texturas', 1);
      performance.mark('apt:textures');
      // the GPU half of the loading, reported as 'gpu' (it used to sit silently at the end of the bar): texture
      // uploads, shader compile, room capture
      await uploadTextures((f) => progress('gpu', 0.5 * f));
      performance.mark('apt:uploaded');
      await compileAll();
      progress('gpu', 0.75);
      performance.mark('apt:compiled');
      ready = true;
      await relight();
      progress('gpu', 0.9);
      // again once the room's probe is in: its environment map can change the programs' keys (its size differs per
      // quality), and those would otherwise compile one by one on the first frames / the first trip to each view
      await compileAll();
      progress('gpu', 1);
      performance.mark('apt:captured');
      if (PIPE.normal.contact && !(bake === true && baker)) {
        const desk = R.desk ? items.find((i) => isRole(i, R.desk))?.object : null;
        if (desk) {
          const c = new THREE.Box3().setFromObject(desk).getCenter(new THREE.Vector3());
          contact = createContactShadows(renderer, scene, { center: new THREE.Vector3(c.x + 0.2, 0, c.z + 0.6), width: 4, depth: 3, height: 0.6, opacity: 0.8, darkness: 1.6 });
          contact.group.visible = PIPE[qName].contact && !bakeOn(currentMode);
        }
      }
    })();
    return readyP;
  }

  // ---------- VR (a WebXR session the page starts) ----------
  // In a headset the room is drawn straight to both eyes (render() below: the composer's passes are mono), and the city
  // outside, all of it far away, becomes a 360° cube captured once around the eye point (the flat picture the window
  // shows on a screen would sit on the eyes in stereo)
  let xrCube = null;
  function setXR(on, eye) {
    if (on) {
      if (!xrCube && outside) {
        const rt = new THREE.WebGLCubeRenderTarget(1024, { type: THREE.HalfFloatType });
        rt.texture.colorSpace = THREE.LinearSRGBColorSpace;
        const cc = new THREE.CubeCamera(0.5, 150000, rt);
        cc.position.copy(eye);
        try { outside.update(0, currentMode === 'dia' ? 0 : 1, 0); } catch { /* keep going */ }
        outside.scene.add(cc);
        cc.update(renderer, outside.scene);
        outside.scene.remove(cc);
        xrCube = rt;
      }
      if (xrCube) { scene.background = xrCube.texture; scene.backgroundIntensity = L.outside; }
    } else if (pipe.outsideRT) {
      scene.background = pipe.outsideRT.texture;
      scene.backgroundIntensity = L.outside;
    }
  }

  // ---------- progressive textures ----------
  // the file textures (src/assets/_kit.js texture()) of every drawn mesh whose bounds are in any of the cameras'
  // frustums (no occlusion test: what a wall hides still counts, which only loads a little early)
  function frustumsOf(cams) {
    return cams.map((c) => {
      c.updateMatrixWorld();
      return new THREE.Frustum().copy(frustum.setFromProjectionMatrix(fm.multiplyMatrices(c.projectionMatrix, c.matrixWorldInverse)));
    });
  }
  function inView(o, frs) {
    const bs = o.isInstancedMesh ? (o.boundingSphere ?? (o.computeBoundingSphere(), o.boundingSphere)) : (o.geometry.boundingSphere ?? (o.geometry.computeBoundingSphere(), o.geometry.boundingSphere));
    if (!bs) return true;
    sph.copy(bs).applyMatrix4(o.matrixWorld);
    return frs.some((f) => f.intersectsSphere(sph));
  }
  function texturesSeenBy(cams) {
    const frs = frustumsOf(cams);
    const out = new Set();
    scene.updateMatrixWorld();
    scene.traverseVisible((o) => {
      if (!o.isMesh || !inView(o, frs)) return;
      for (const m of [o.material].flat()) {
        if (!m) continue;
        for (const v of Object.values(m)) if (v?.isTexture) out.add(v);
      }
    });
    return [...out];
  }
  // is any mesh under `root` in the cameras' view?
  function seenBy(root, cams) {
    const frs = frustumsOf(cams);
    let hit = false;
    root.updateMatrixWorld();
    root.traverseVisible((o) => { if (!hit && o.isMesh && inView(o, frs)) hit = true; });
    return hit;
  }
  // After the first frame: late files reach the GPU one per animation frame, on their own clock (the page's render
  // loop sleeps while nothing moves), uploaded there and then (initTexture) rather than all inside the next render;
  // once the background queue is done the frozen shadow maps are drawn again (an alpha-tested leaf's cut-out needs its
  // texture).
  const arrivals = [];
  let pumping = false;
  const tick = (fn) => (document.hidden ? setTimeout(fn, 16) : requestAnimationFrame(fn));
  function pump() {
    const a = arrivals.shift();
    if (!a) { pumping = false; return; }
    a.apply();
    for (const t of a.textures) { try { renderer.initTexture(t); } catch { /* the next render uploads it */ } }
    tick(pump);
  }
  function loadRemaining(opts) {
    setTextureGate((apply, textures) => {
      arrivals.push({ apply, textures });
      if (!pumping) { pumping = true; tick(pump); }
    });
    return loadRemainingTextures(opts).then(() => { invalidateShadows(scene); });
  }

  return {
    renderer, scene, camera, outCam, outside, items, outline, L, bake: baker,
    texturesSeenBy, seenBy, loadTextures, textureLoaded, loadRemaining, pauseRemaining: pauseRemainingTextures,
    lights: { hemi, amb, back, city, sun, glowMain, glowSecond, probe, get lampKey() { return lampKey; } },
    get composer() { return pipe.composer; },
    get pipeline() { return pipe; },
    update, resize, setMode, setQuality, rebuildItem: rebuild, setResolutionScale,
    get resolutionScale() { return resScale; },
    exportProbe,
    // tuning hook (console / lil-gui): patch the current mode's LIGHTING preset and re-apply it (re-captures the room)
    tuneLighting: (patch) => { Object.assign(LIGHTING[currentMode], patch); return setMode(currentMode); },
    render: () => (renderer.xr.isPresenting ? renderer.render(scene, camera) : pipe.render()),
    setXR,
    get mode() { return currentMode; },
    get quality() { return qName; },
    itemsById: (id) => items.filter((it) => it.entry.id === id),
    ready: whenReady,
  };
}

// public/bake/probe-noche[suffix].json + .bin.gz (written by a capture script, see exportProbe) → { envRT: { texture, dispose }, sh } or null. The atlas
// goes in as a DataTexture with the PMREM's own mapping (CubeUVReflectionMapping): materials sample it exactly like the
// render target the capture made (same size, so the same shader defines).
async function loadProbeFile(base, suffix = '') {
  try {
    const m = await fetch(base + `probe-noche${suffix}.json`);
    if (!m.ok) return null;
    const meta = await m.json();
    const r = await fetch(base + `probe-noche${suffix}.bin.gz`);
    if (!r.ok) return null;
    let buf = await r.arrayBuffer();
    const b = new Uint8Array(buf, 0, 2);
    if (b[0] === 0x1f && b[1] === 0x8b) buf = await new Response(new Blob([buf]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
    // layout 'planes': every half float's high byte first, then every low byte (as the capture script writes it)
    const bytes = new Uint8Array(buf), n = meta.w * meta.h * 4;
    if (bytes.length !== n * 2) return null;
    const data = new Uint16Array(n);
    if (meta.layout === 'planes') for (let i = 0; i < n; i++) data[i] = (bytes[i] << 8) | bytes[n + i];
    else data.set(new Uint16Array(buf));
    const tex = new THREE.DataTexture(data, meta.w, meta.h, THREE.RGBAFormat, THREE.HalfFloatType);
    tex.mapping = THREE.CubeUVReflectionMapping;
    tex.colorSpace = THREE.LinearSRGBColorSpace;
    tex.minFilter = tex.magFilter = THREE.LinearFilter;
    tex.generateMipmaps = false;
    tex.needsUpdate = true;
    return { envRT: { texture: tex, saved: true, dispose: () => tex.dispose() }, sh: meta.sh };
  } catch (err) {
    console.warn('[apartment] probe file', err);
    return null;
  }
}
