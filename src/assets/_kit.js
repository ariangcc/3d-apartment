// Shared helpers for asset modules. Every asset is built from three.js primitives in metres.
//
// ASSET CONTRACT (one file per asset in src/assets/, default export an asset object or an array of them):
// {
//   id: 'lampara-simrishamn',            // kebab-case, unique, same as the file name
//   name: 'Lámpara IKEA SIMRISHAMN',      // label shown in the dark room
//   group: 'muebles' | 'electronica' | 'objetos' | 'habitacion',
//   dims: { w, h, d },                    // real bounding box in metres (x width, y height, z depth)
//   sources: ['https://…'],               // where the real measurements came from
//   notes: 'what was estimated vs. measured',
//   params: { key: value },               // numbers, booleans, '#rrggbb' colours: the dark room makes a control for each
//   paramMeta: { key: { min, max, step } },   // optional ranges for number params
//   build(params, ctx) → THREE.Object3D,  // see conventions below
//   update?(object, t, ctx),              // optional per-frame animation
// }
//
// CONVENTIONS
// - Units: metres. Origin: centre of the footprint, on the surface the object rests on (y = 0 is the floor or the desk top).
// - Front faces +z (towards the person at the desk). x is to the person's right.
// - Name meshes meaningfully. A screen mesh is named 'screen' and its material gets userData.screen = true, so the
//   scene can put a picture on it. Light-emitting parts get userData.emissive = true.
// - Lights inside an asset are allowed (e.g. the lamp's globes): add them to the returned group and set
//   light.userData.assetLight = true so the dark room can toggle them.
// - Textures: procedural canvas textures (canvasTexture / ctx.canvasTexture) and image files served by this app from
//   /textures/... (public/textures/, CC0 only, licences listed in an ATTRIBUTION.md next to the files). Load files ONLY
//   through texture() / pbr() below (also on ctx): they cache, so every image is fetched and decoded once and build()
//   stays synchronous and fast (< 50 ms). Never fetch textures from third-party URLs at runtime. Model files only for
//   generic CC0 props (public/models/, Poly Haven glTF, ATTRIBUTION.md there), loaded through _gltf.js (cached, waited
//   for by texturesReady()); branded products are modelled procedurally.
//   The texture appears when its image arrives (usually a frame or two after the first build); await texturesReady()
//   before anything that needs the pixels (e.g. the GLB exporter, which embeds them).
//   Repeat is in "tiles per UV unit": use tileRepeat(width, height, tileSize) for 0..1-UV geometry (boxes, planes);
//   ExtrudeGeometry UVs are already in metres (repeat = 1 / tileSize). tintFor(hex, mean) keeps colour params working
//   on top of a colour map. The viewers never dispose textures (only geometries/materials), so shared/cached textures
//   are safe; cache expensive canvas textures at module level too (keyed by the params they depend on).
// - build() must be pure and fast (< 50 ms): the dark room rebuilds the object on every parameter change.

import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { KTX2Loader } from 'three/addons/loaders/KTX2Loader.js';
import KTX2_MANIFEST from './_ktx2.json';

export { THREE };

export function roundedBox(w, h, d, r = 0.004, segments = 3) {
  const geo = new RoundedBoxGeometry(w, h, d, segments, Math.min(r, w / 2, h / 2, d / 2));
  return geo;
}

export function std(color, { roughness = 0.6, metalness = 0, ...rest } = {}) {
  return new THREE.MeshStandardMaterial({ color, roughness, metalness, ...rest });
}

export function phys(color, opts = {}) {
  return new THREE.MeshPhysicalMaterial({ color, ...opts });
}

export function mesh(geo, mat, name) {
  const m = new THREE.Mesh(geo, mat);
  if (name) m.name = name;
  m.castShadow = true;
  m.receiveShadow = true;
  return m;
}

// Draw on a 2D canvas and get a texture back. draw(ctx2d, w, h).
// scale: the canvas is w·scale × h·scale pixels but draw() still works in w × h units (the context is scaled; only for
// draw functions without getImageData / putImageData or shadowBlur, which ignore the transform): a smaller GPU texture
// for things never seen up close. Repaint later with paintCanvas(). mipmaps: false for textures only ever seen at about
// their own size (a third less GPU memory, no mip chain to rebuild on updates).
export function canvasTexture(w, h, draw, { srgb = true, scale = 1, mipmaps = true } = {}) {
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(w * scale));
  c.height = Math.max(1, Math.round(h * scale));
  const g = c.getContext('2d');
  if (scale !== 1) g.setTransform(c.width / w, 0, 0, c.height / h, 0, 0);
  draw(g, w, h);
  const t = new THREE.CanvasTexture(c);
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  if (!mipmaps) { t.generateMipmaps = false; t.minFilter = THREE.LinearFilter; }
  t.userData.canvasSize = [w, h]; // draw() units (see paintCanvas)
  return t;
}

// Draw again on a canvasTexture() texture, in the same units as when it was made (whatever its scale): draw(ctx2d, w, h).
export function paintCanvas(t, draw) {
  const c = t.image;
  const [w, h] = t.userData.canvasSize || [c.width, c.height];
  const g = c.getContext('2d');
  g.setTransform(c.width / w, 0, 0, c.height / h, 0, 0);
  draw(g, w, h);
  t.needsUpdate = true;
}

// ---- texture files (cached) ----
// KTX2 (Basis Universal, transcoded on a worker to the GPU's compressed format: 4-8× less GPU memory than RGBA8): when
// the renderer was handed over (setTextureRenderer) and scripts/textures/ktx2.mjs made a .ktx2 for the file (its
// manifest, _ktx2.json), texture() and loadTextureFile() load that instead; on any failure, the original file. The
// .ktx2 data is stored pre-flipped (flipY does nothing on compressed uploads), so UVs, repeat, offset, wrap and colour
// space behave exactly as with the JPG. textureImage() always decodes the original (canvas composites need pixels).
// ?ktx2=0 in the page URL turns it off (A/B checks); so does the session flag 'ktx2-off' (a page sets it after a lost
// GPU context).
const BASE = (import.meta.env?.BASE_URL ?? '/').replace(/\/$/, '');
const texLoader = new THREE.TextureLoader();
const texSources = new Map(); // url → { base, loaded, waiters: Set<Texture>, promise }
const texVariants = new Map(); // url + options → Texture (shared between builds with the same options)
const KTX2_FILES = { ...(KTX2_MANIFEST?.files || {}) };
// a project's own manifest (its public/ textures encoded with scripts/textures/ktx2.mjs --root <project>), merged in
// before its builds ask for those files
export function registerKtx2Manifest(manifest) {
  Object.assign(KTX2_FILES, manifest?.files || {});
}
let ktx2 = null; // KTX2Loader once a renderer is set
let ktx2Ok = null; // Promise<boolean>: the transcoder works (probe below)
const ktx2Load = (url) => ktx2Ok.then((ok) => (ok ? ktx2.loadAsync(url) : Promise.reject(new Error('KTX2 off'))));

// KTX2Loader whose transcoder worker is a static same-origin file (public/basis/ktx2-worker.js, written by
// scripts/textures/ktx2.mjs) instead of a blob: URL. A blob worker runs under the page's CSP, and the transcoder needs
// 'unsafe-eval' + 'wasm-unsafe-eval'; the static worker gets its own CSP (public/_headers, /basis/*).
class StaticWorkerKTX2Loader extends KTX2Loader {
  init() {
    if (!this.transcoderPending) {
      // the gzipped transcoder (scripts/textures/ktx2.mjs writes both), inflated here; the plain file if that fails
      const plain = () => new THREE.FileLoader(this.manager).setPath(this.transcoderPath).setResponseType('arraybuffer')
        .setWithCredentials(this.withCredentials).loadAsync('basis_transcoder.wasm');
      const bin = typeof DecompressionStream === 'undefined' ? plain() : fetch(this.transcoderPath + 'basis_transcoder.wasm.gz')
        .then((r) => { if (!r.ok) throw new Error(r.status); return r.arrayBuffer(); })
        .then((buf) => {
          const b = new Uint8Array(buf, 0, 2);
          if (b[0] !== 0x1f || b[1] !== 0x8b) return buf; // already inflated by the server (Content-Encoding)
          return new Response(new Blob([buf]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
        })
        .then((buf) => { if (!WebAssembly.validate(buf)) throw new Error('wasm'); return buf; })
        .catch(plain);
      this.transcoderPending = bin.then((binary) => {
        this.transcoderBinary = binary;
        this.workerPool.setWorkerCreator(() => {
          const worker = new Worker(this.transcoderPath + 'ktx2-worker.js');
          const transcoderBinary = this.transcoderBinary.slice(0);
          worker.postMessage({ type: 'init', config: this.workerConfig, transcoderBinary }, [transcoderBinary]);
          return worker;
        });
      });
    }
    return this.transcoderPending;
  }
}

// Hand the WebGL renderer to the texture loader (once, before the first build): enables the KTX2 path.
export function setTextureRenderer(renderer) {
  if (ktx2 || !renderer?.isWebGLRenderer) return;
  try {
    if (typeof location !== 'undefined' && /[?&]ktx2=0\b/.test(location.search)) return;
    // the page turned it off for this session (the GPU lost its context loading them)
    try { if (sessionStorage.getItem('ktx2-off')) return; } catch { /* storage blocked */ }
    ktx2 = new StaticWorkerKTX2Loader().setTranscoderPath(BASE + '/basis/').setWorkerLimit(2).detectSupport(renderer);
    // a broken worker never answers (its errors stay inside it): transcode the manifest's 4×4 probe first, and if that
    // fails or takes over 10 s, every KTX2 load falls back to the original file
    const bytes = KTX2_MANIFEST?.probe ? Uint8Array.from(atob(KTX2_MANIFEST.probe), (c) => c.charCodeAt(0)) : null;
    ktx2Ok = !bytes ? Promise.resolve(false) : Promise.race([
      new Promise((resolve) => ktx2.parse(bytes.buffer, () => resolve(true), () => resolve(false))),
      new Promise((resolve) => setTimeout(() => resolve(false), 10000)),
    ]).then((ok) => { if (!ok) console.warn('[texture] KTX2 transcoder unavailable: original files'); return ok; });
  } catch (err) {
    console.warn('[texture] KTX2 no disponible', err);
    ktx2 = null;
  }
}

// '/bake/night.jpg' (or with the base / an absolute same-origin URL) → 'bake/night.jpg', the manifest's key
function publicKey(url) {
  let p = url;
  if (typeof location !== 'undefined' && p.startsWith(location.origin)) p = p.slice(location.origin.length);
  if (BASE && p.startsWith(BASE + '/')) p = p.slice(BASE.length);
  return p.replace(/^\//, '');
}
const ktx2Url = (url) => {
  if (!ktx2) return null;
  const e = KTX2_FILES[publicKey(url)];
  return e ? BASE + '/' + e.ktx2 : null;
};

// turn a placeholder Texture into the compressed one (in place: materials keep their reference). `k` is the
// KTX2Loader result; its Source is shared, so every variant of a file is one GPU upload.
function adoptCompressed(t, k) {
  t.source = k.source;
  t.mipmaps = k.mipmaps;
  t.format = k.format;
  t.type = k.type;
  t.isCompressedTexture = true;
  t.generateMipmaps = false;
  t.flipY = false;
  t.premultiplyAlpha = false;
  t.unpackAlignment = k.unpackAlignment;
  t.minFilter = k.mipmaps.length > 1 ? THREE.LinearMipmapLinearFilter : THREE.LinearFilter;
  t.clone = cloneCompressed; // (isCompressedTexture is an instance flag that Texture.copy() does not carry)
  t.needsUpdate = true;
}
function cloneCompressed() {
  const c = THREE.Texture.prototype.clone.call(this);
  c.isCompressedTexture = true;
  c.clone = cloneCompressed;
  return c;
}

// a KTX2 source: { ktx: true, loaded, waiters (every variant, loaded or not), promise }; falls back to the original
function ktxSource(url, kurl) {
  const key = 'ktx2:' + url;
  let s = texSources.get(key);
  if (s) return s;
  s = deferrable({ ktx: true, base: null, loaded: false, waiters: new Set(), promise: null, result: null, url }, () => ktx2Load(kurl).then((k) => gate(() => {
    s.loaded = true;
    s.result = k;
    for (const t of s.waiters) adoptCompressed(t, k);
    return true;
  }, s.waiters)).catch((err) => {
    if (err?.message !== 'KTX2 off') console.warn('[texture] KTX2 falló, uso el original', kurl, err);
    const o = source(url);
    o.start();
    return o.promise.then((ok) => gate(() => {
      if (ok) for (const t of s.waiters) { t.source = o.base.source; t.needsUpdate = true; }
      s.fallback = o;
      s.loaded = true;
      return ok;
    }, s.waiters));
  }));
  texSources.set(key, s);
  return s;
}

// ---- loading order (progressive pages) ----
// By default every texture file starts loading as soon as a build asks for it. deferTextureLoads(true) before the
// builds holds them instead: nothing is fetched until loadTextures([...]) asks for those textures (what the first view
// shows, then what the next camera move will show), and loadRemainingTextures() fetches the rest in the background, a
// few at a time, so what a view needs never waits behind a long queue. Texture objects exist (and materials hold them)
// either way; an unloaded one has no image, so it is never shown on screen: the page only reveals what is loaded.
// setTextureGate(fn): after the first frame the arrivals go through fn(apply, textures), which runs apply() when it
// suits the renderer (one per frame, then uploading `textures`), so a burst of downloads does not become a burst of GPU
// uploads in one frame.
let deferring = false;
let gateFn = null;
export function deferTextureLoads(on = true) { deferring = !!on; }
export const texturesDeferred = () => deferring;
export function setTextureGate(fn) { gateFn = fn; }
function gate(apply, textures = []) {
  return gateFn ? new Promise((resolve) => gateFn(() => resolve(apply()), [...textures])) : apply();
}
// s.start() begins the load once; s.promise settles when the texture is in place (true) or failed (false)
function deferrable(s, run) {
  let resolve;
  s.started = false;
  s.promise = new Promise((r) => { resolve = r; });
  s.start = () => {
    if (!s.started) { s.started = true; Promise.resolve().then(run).then(resolve, () => resolve(false)); }
    return s.promise;
  };
  if (!deferring) s.start();
  return s;
}
const sourceOf = new WeakMap(); // Texture (every variant) → its source

// The textures' files, started now if they were held: a promise that settles when they are all in place.
export function loadTextures(textures) {
  const jobs = [];
  for (const t of textures) { const s = sourceOf.get(t); if (s) jobs.push(s.start()); }
  return Promise.all(jobs);
}
// Is this texture's file in place (or not one of these file textures at all)?
export function textureLoaded(t) {
  const s = sourceOf.get(t);
  return !s || s.loaded;
}
// Every held file not started yet, `concurrency` at a time (first the ones in `first`, in that order); a promise that
// settles when they have all arrived. Later loadTextures() calls start their files at once, ahead of this queue, and
// files asked for after this call are no longer held.
export function loadRemainingTextures({ concurrency = 4, first = [] } = {}) {
  deferring = false; // from here on a texture a rebuild asks for loads at once
  const order = [...new Set([...first.map((t) => sourceOf.get(t)).filter(Boolean), ...texSources.values()])];
  let i = 0;
  const next = () => {
    if (held) return held.then(next);
    while (i < order.length && order[i].started) i++;
    if (i >= order.length) return Promise.resolve();
    return order[i++].start().then(next);
  };
  return Promise.all(Array.from({ length: concurrency }, next));
}
// pauseRemainingTextures(true): the background queue starts nothing new (what is in flight finishes) until false, so a
// view the camera is waiting for gets the bandwidth
let held = null, release = null;
export function pauseRemainingTextures(on) {
  if (on && !held) held = new Promise((r) => { release = r; });
  else if (!on && held) { const r = release; held = release = null; r(); }
}

function resolveUrl(path) {
  if (/^(https?:|data:|blob:)/.test(path)) return path;
  return BASE + (path.startsWith('/') ? path : '/textures/' + path);
}

function source(url) {
  let s = texSources.get(url);
  if (s) return s;
  // the base Texture exists at once (texture() clones it); its image arrives when the load starts
  s = { base: new THREE.Texture(), loaded: false, waiters: new Set(), promise: null, url };
  deferrable(s, () => new Promise((resolve) => {
    texLoader.load(url, (tex) => {
      gate(() => {
        s.base.source = tex.source;
        s.loaded = true;
        for (const t of s.waiters) { t.source = tex.source; t.needsUpdate = true; } // clones share the image but upload on their own
        s.waiters.clear();
        resolve(true);
      }, s.waiters);
    }, undefined, () => { console.warn('[texture] no se pudo cargar', url); s.loaded = true; resolve(false); }); // (settled: nothing more will come)
  }));
  texSources.set(url, s);
  return s;
}

// One texture file, not cached and not shared (e.g. the baked lightmaps): a promise of the Texture (the KTX2 version
// when there is one, see above) or null on failure. The caller sets wrap / filters / colour space afterwards.
export function loadTextureFile(url) {
  const plain = () => new Promise((resolve) => texLoader.load(url, resolve, undefined, (err) => { console.warn('[texture] no se pudo cargar', url, err); resolve(null); }));
  const kurl = ktx2Url(url);
  if (!kurl) return plain();
  return ktx2Load(kurl).then((k) => {
    k.minFilter = k.mipmaps.length > 1 ? THREE.LinearMipmapLinearFilter : THREE.LinearFilter;
    return k;
  }).catch((err) => {
    if (err?.message !== 'KTX2 off') console.warn('[texture] KTX2 falló, uso el original', kurl, err);
    return plain();
  });
}

// A cached texture from /textures/... (or 'escritorio/x.jpg', relative to /textures/).
// opts: srgb (colour maps: true; normal/roughness: false), repeat [u, v] or number, offset [u, v], rotation (rad),
//       wrap (default RepeatWrapping), anisotropy.
export function texture(path, { srgb = false, repeat = 1, offset = 0, rotation = 0, wrap = THREE.RepeatWrapping, anisotropy = 8 } = {}) {
  const url = resolveUrl(path);
  const rp = Array.isArray(repeat) ? repeat : [repeat, repeat];
  const of = Array.isArray(offset) ? offset : [offset, offset];
  const r4 = (n) => Math.round(n * 1e4) / 1e4;
  const key = [url, srgb ? 's' : 'l', r4(rp[0]), r4(rp[1]), r4(of[0]), r4(of[1]), r4(rotation), wrap, anisotropy].join('|');
  const hit = texVariants.get(key);
  if (hit) return hit;
  const kurl = ktx2Url(url);
  const src = kurl ? ktxSource(url, kurl) : source(url);
  const t = kurl ? new THREE.Texture() : src.base.clone();
  sourceOf.set(t, src);
  t.name = path.split('/').pop();
  t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  t.wrapS = t.wrapT = wrap;
  t.repeat.set(rp[0], rp[1]);
  t.offset.set(of[0], of[1]);
  t.rotation = rotation;
  t.anisotropy = anisotropy;
  t.userData.mimeType = 'image/jpeg'; // GLTFExporter re-encodes embedded images: keep them JPEG (PNG is ~3× bigger)
  t.userData.shared = true; // cached: never disposed by disposeReplaced() (darkroom/registry.js)
  if (kurl) {
    src.waiters.add(t);
    if (src.result) adoptCompressed(t, src.result);
    else if (src.fallback?.loaded) { t.source = src.fallback.base.source; t.needsUpdate = true; }
  } else if (src.loaded) t.needsUpdate = true;
  else { t.version = 0; src.waiters.add(t); } // clone() marks it for upload; wait for the image instead
  texVariants.set(key, t);
  return t;
}

// A PBR set as material options: pbr({ map, normal, rough, ao }, { repeat, normalScale }) → { map, normalMap, … }.
// Only the given keys are returned, so it can be spread into std()/phys(): std('#fff', { ...pbr({ normal: 'x.jpg' }) }).
export function pbr(files, { repeat = 1, offset = 0, rotation = 0, normalScale = 1 } = {}) {
  const o = { repeat, offset, rotation };
  const out = {};
  if (files.map) out.map = texture(files.map, { ...o, srgb: true });
  if (files.normal) {
    out.normalMap = texture(files.normal, o);
    out.normalScale = new THREE.Vector2(normalScale, normalScale);
  }
  if (files.rough) out.roughnessMap = texture(files.rough, o);
  if (files.ao) out.aoMap = texture(files.ao, o);
  return out;
}

// Repeat for geometry whose UVs run 0..1 across a face (BoxGeometry, PlaneGeometry, RoundedBoxGeometry faces).
export function tileRepeat(w, h, tile) {
  return [Math.max(0.01, w / tile), Math.max(0.01, h / tile)];
}

// Material colour that makes a colour map whose average (linear RGB) is `meanLinear` average out at `hex`.
// Lets a texture keep a "colour" param: std(tintFor(p.color, MEAN), { map }) looks like p.color on average.
export function tintFor(hex, meanLinear) {
  const c = new THREE.Color(hex);
  return c.setRGB(c.r / meanLinear[0], c.g / meanLinear[1], c.b / meanLinear[2], THREE.LinearSRGBColorSpace);
}

// The decoded image of a texture file (same cache as texture()): a promise of the HTMLImageElement/ImageBitmap,
// or null if it failed. For canvas compositing (e.g. _materials.js tiles); texturesReady() also waits for it.
export function textureImage(path) {
  const s = source(resolveUrl(path));
  return s.start().then((ok) => (ok ? s.base.image : null));
}

// Canvas textures filled from texture files (the composites of _materials.js tiledSurface): run() draws them, and
// is started like a file (at once, or with deferTextureLoads when one of `textures` is asked for). A promise of run's
// result; texturesReady() waits for it once started. sameSource(copy, t): a clone of one of those textures.
let jobCount = 0;
export function textureJob(textures, run) {
  const s = { waiters: new Set(), loaded: false, url: null };
  deferrable(s, () => run().then(() => { s.loaded = true; return true; }, (e) => { console.warn('[texture] composite', e); s.loaded = true; return false; }));
  for (const t of textures) sourceOf.set(t, s);
  texSources.set('job:' + ++jobCount, s);
  return s;
}
export function sameSource(copy, t) {
  const s = sourceOf.get(t);
  if (s) sourceOf.set(copy, s);
  return copy;
}

// Work that fills textures after their source images arrive (other canvas composites): texturesReady() waits for it too.
const texJobs = new Set();
export function trackTextureJob(promise) {
  texJobs.add(promise);
  promise.finally(() => texJobs.delete(promise));
  return promise;
}

// Resolves when every texture file requested so far has loaded (or failed), and every tracked composite is done
// (with deferTextureLoads: every file started so far).
export async function texturesReady() {
  await Promise.all([...texSources.values()].filter((s) => s.started).map((s) => s.promise));
  while (texJobs.size) await Promise.all([...texJobs]);
  return true;
}

// Placeholder used by stubs until the real asset lands: a labelled grey box of the real size.
export function placeholder(dims, color = '#5a5f66') {
  const g = new THREE.Group();
  const b = mesh(new THREE.BoxGeometry(dims.w, dims.h, dims.d), std(color, { roughness: 0.9 }), 'placeholder');
  b.position.y = dims.h / 2;
  g.add(b);
  return g;
}

export const ctxDefaults = { THREE, canvasTexture, texture, pbr, tileRepeat, tintFor, texturesReady, night: true };
