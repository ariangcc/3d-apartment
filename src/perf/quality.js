// Render quality presets + device detection + auto-downgrade on low FPS. A page hooks it in
// (src/scene/apartment.js keeps its own setQuality; this module is a superset of its QUALITY
// table: same names 'normal' / 'reducida' and keys dprMax, shadows, shadowMap, bloom, antialias).
//
//   import { detect, apply, resolve, createAutoDowngrade, trimShadowCasters, invalidateShadows, fitSunShadow } from '../perf/quality.js';
//   const { preset, reasons } = detect({ renderer, search: location.search });   // 'normal' | 'reducida'
//   const renderer = new THREE.WebGLRenderer({ antialias: PRESETS[preset].antialias, powerPreference: 'high-performance' });
//   apply(renderer, composer, [sun, city], preset, { scenes: [scene, outside.scene] }); // call again to switch
//   trimShadowCasters(scene);                                                    // once, after the scene is built
//   const auto = createAutoDowngrade({ onDowngrade: (p) => { apply(renderer, composer, lights, p, { scenes }); resize(); } });
//   // in the loop: auto.tick(dtMs)   ·   after moving/rebuilding anything that casts shadows: invalidateShadows(scene)
//
// Why these numbers (measured on a furnished desk scene built with src/scene):
//  - Shadows are re-rendered every frame although the scene is static for a controlled camera: 2669 draw calls/frame
//    by day, of which ~1810 are shadow passes. Freezing them (light.shadow.autoUpdate = false, re-render on change only)
//    leaves 858. → shadowAutoUpdate: false in every preset.
//  - The sun's 4096² shadow map costs ~128 MB of GPU memory (colour + depth, 8 B/texel). Over a large (~14 m)
//    scene 2048² visibly softens small objects' and the blinds' shadows on the desk; fitted to ±3.5 m around the viewpoint
//    (fitSunShadow) 2048² looks the same as 4096² over 14 m, for 32 MB. normal keeps 4096 until the page fits the
//    frustum per hotspot; then set shadowMap: 2048. Point-light shadows (lamp globes at night) cost 6 passes each.
//  - Meshes under ~15 cm (keys, cables, pens…) were 418 of 960 shadow casters: −750 draw calls/frame, invisible change.
import * as THREE from 'three';

// dprMax: cap on devicePixelRatio · shadows: shadow maps on/off · shadowMap: size of the first light's map (sun) ·
// shadowMap2: size for the other lights (the window spot: its blind stripes on the desk blur visibly below 2048) ·
// shadowType: 'pcfsoft' | 'pcf' · shadowAutoUpdate: re-render shadow maps every frame · shadowLights: how many of the
// msaa: samples on the composer's render targets (with a composer, the renderer's own antialias only smooths the
// final full-screen quad: the scene is drawn into the composer targets, so MSAA has to be there) ·
// lights passed to apply() may cast (in order: put the sun first; lights that are off or that the scene created
// with castShadow = false never take a slot; set light.userData.wantsShadow to change that intent later) · assetLightShadows: lights inside assets (lamp
// globes) cast shadows · bloom: UnrealBloom pass · antialias: MSAA, only read when the renderer is created ·
// anisotropy: cap for texture anisotropy · minCasterRadius: meshes smaller than this (bounding-sphere radius, m) do not
// cast shadows (trimShadowCasters).
export const PRESETS = {
  // dprMax 1.25 even on Retina (with the grade pass's grain and the room's soft light, 1.25 vs 1.5 is hard to tell
  // apart) and 2× MSAA: every composer target is half-float and multisampled, so pixels × samples is most of the
  // render-target memory (at 1.5 and 4× the targets took ~0.8 GB more than at 1.25 and 2×). The adaptive resolution
  // (setResolutionScale) goes below this when frames run long.
  normal: {
    dprMax: 1.25, shadows: true, shadowMap: 4096, shadowMap2: 2048, shadowType: 'pcfsoft', shadowAutoUpdate: false, shadowLights: 2,
    assetLightShadows: false, bloom: true, antialias: true, msaa: 2, anisotropy: 8, minCasterRadius: 0.04,
  },
  // first step down (createAutoDowngrade): fewer pixels and smaller shadow maps, but edges stay antialiased
  media: {
    dprMax: 1, shadows: true, shadowMap: 2048, shadowMap2: 2048, shadowType: 'pcfsoft', shadowAutoUpdate: false, shadowLights: 2,
    assetLightShadows: false, bloom: true, antialias: true, msaa: 2, anisotropy: 8, minCasterRadius: 0.06,
  },
  reducida: {
    dprMax: 1, shadows: true, shadowMap: 1024, shadowMap2: 1024, shadowType: 'pcf', shadowAutoUpdate: false, shadowLights: 2,
    assetLightShadows: false, bloom: false, antialias: false, msaa: 0, anisotropy: 4, minCasterRadius: 0.075,
    // on a touch screen (a phone's 3× display) DPR 1 reads as blurry: the frame there is small (402 × 874 css px at 2
    // is ~1.4 M px, less than a laptop's at 1.25), so a phone's GPU can afford its sharper pixels
    dprMaxTouch: 2,
  },
};
PRESETS.media.dprMaxTouch = 1.5; // a tablet: a larger frame (820 × 1180 css px at 1.5 is ~2.2 M px)

export const ALIASES = { reduced: 'reducida', low: 'reducida', baja: 'reducida', high: 'normal', alta: 'normal', medium: 'media' };

/** The preset's cap on devicePixelRatio here: dprMaxTouch on touch screens (no fine pointer), where the preset's own
 *  is too soft; globalThis.__dprMax (capture only) wins. */
export function dprCap(name) {
  const p = PRESETS[resolve(name)];
  const mm = (q) => !!globalThis.matchMedia?.(q)?.matches;
  const touch = mm('(pointer: coarse)') && !mm('(pointer: fine)');
  return globalThis.__dprMax ?? (touch && p.dprMaxTouch ? p.dprMaxTouch : p.dprMax);
}

/** Preset name from any alias; unknown → 'normal'. */
export function resolve(name) {
  const k = ALIASES[name] || name;
  return PRESETS[k] ? k : 'normal';
}

const SOFTWARE_GPU = /swiftshader|llvmpipe|softpipe|software|microsoft basic render/i;
// integrated / mobile GPUs that struggle with ~2–3 k draw calls and 4 M triangles at DPR 2
const WEAK_GPU = /intel\(r\) (hd|uhd) graphics|intel hd|mali-[gt]?[1-7]\d\b|adreno \(tm\) [1-5]\d\d|powervr|apple a(9|10|11|12)\b/i;

/**
 * Pick a preset from the device. Pure: everything comes from `env` (defaults to the browser globals).
 * env: { search, renderer|gl, navigator, matchMedia, screen, devicePixelRatio }
 * → { preset: 'normal' | 'media' | 'reducida', reasons: string[], gpu: string }
 */
export function detect(env = {}) {
  const nav = env.navigator ?? globalThis.navigator ?? {};
  const mm = env.matchMedia ?? globalThis.matchMedia?.bind(globalThis);
  const search = env.search ?? globalThis.location?.search ?? '';
  const reasons = [];
  const q = new URLSearchParams(search).get('calidad');
  if (q) return { preset: resolve(q), reasons: [`?calidad=${q}`], gpu: '' };

  let gpu = '';
  const gl = env.gl ?? env.renderer?.getContext?.();
  if (gl) {
    try {
      const ext = gl.getExtension('WEBGL_debug_renderer_info');
      gpu = String(gl.getParameter(ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER) || '');
    } catch { /* masked */ }
    try { if (gl.getParameter(gl.MAX_TEXTURE_SIZE) < 8192) reasons.push('MAX_TEXTURE_SIZE < 8192'); } catch { /* ignore */ }
  }
  if (SOFTWARE_GPU.test(gpu)) reasons.push(`software GPU (${gpu})`);
  else if (WEAK_GPU.test(gpu)) reasons.push(`weak GPU (${gpu})`);
  if (nav.connection?.saveData) reasons.push('Save-Data');
  if (typeof nav.deviceMemory === 'number' && nav.deviceMemory <= 4) reasons.push(`deviceMemory ${nav.deviceMemory} GB`);
  if (typeof nav.hardwareConcurrency === 'number' && nav.hardwareConcurrency <= 4) reasons.push(`${nav.hardwareConcurrency} cores`);
  const coarse = mm?.('(pointer: coarse)')?.matches;
  const scr = env.screen ?? globalThis.screen;
  const small = scr ? Math.min(scr.width, scr.height) < 500 : false;
  if (coarse && small) reasons.push('phone (coarse pointer, small screen)');
  // a tablet (an iPad reports itself as a Mac but has touch points; Android tablets a coarse pointer): enough GPU for
  // the room, not for normal's shadow maps and MSAA at its pixel density → 'media'
  const ipad = /Mac/.test(nav.platform || nav.userAgent || '') && (nav.maxTouchPoints ?? 0) > 1;
  const tablet = !small && (ipad || coarse);
  if (tablet) reasons.push(ipad ? 'tablet (iPad)' : 'tablet (coarse pointer)');
  // one soft signal (e.g. 4 cores on a good laptop) is not enough; a hard one is
  const hard = reasons.some((r) => /software|weak|Save-Data|MAX_TEXTURE|phone/.test(r));
  const soft = reasons.filter((r) => !/tablet/.test(r)).length;
  if (hard || soft >= 2) return { preset: 'reducida', reasons, gpu };
  return { preset: tablet ? 'media' : 'normal', reasons, gpu };
}

function bloomPasses(composer) {
  return (composer?.passes || []).filter((p) => p.isUnrealBloomPass || p.constructor?.name === 'UnrealBloomPass' || 'strength' in p && 'radius' in p && 'threshold' in p);
}

/**
 * Apply a preset. Idempotent; call again to switch. Returns the resolved preset name.
 * lights: shadow-casting candidates in priority order (sun first, then the window spot…); the first
 *   preset.shadowLights of them that want a shadow cast, the rest do not.
 * opts.scenes (or opts.scene): every scene rendered with this renderer (room + outside). Their shadow lights are
 *   frozen too (see invalidateShadows), asset lights (userData.assetLight) follow preset.assetLightShadows, and
 *   texture anisotropy is capped.
 * After apply(), call your resize() so the composer picks up the new pixel ratio.
 */
export function apply(renderer, composer, lights = [], presetName = 'normal', opts = {}) {
  const name = resolve(presetName);
  const p = PRESETS[name];
  // globalThis.__dprMax: a capture-only override (a capture script sets it before the page loads, to render 4K).
  // opts.scale: the adaptive resolution's factor (0.6..1) on top of the preset's cap
  const pr = Math.min(opts.devicePixelRatio ?? globalThis.devicePixelRatio ?? 1, dprCap(name)) * (opts.scale ?? 1);
  renderer.setPixelRatio(pr);
  composer?.setPixelRatio?.(pr);

  const sm = renderer.shadowMap;
  const type = p.shadowType === 'pcf' ? THREE.PCFShadowMap : THREE.PCFSoftShadowMap;
  const programsChange = sm.enabled !== p.shadows || sm.type !== type;
  sm.enabled = p.shadows;
  sm.type = type;
  // Freezing is done per light (light.shadow.autoUpdate), not with renderer.shadowMap.autoUpdate: the composer
  // renders the outside scene first, which would consume the renderer-wide needsUpdate flag before the room's lights
  // get re-rendered (their freshly resized maps would stay empty and the whole room would read as in shadow).
  sm.autoUpdate = true;

  const resize = (l, size) => {
    if (l.shadow.mapSize.x === size) return;
    l.shadow.mapSize.set(size, size);
    l.shadow.map?.dispose();
    l.shadow.map = null;
  };
  let slot = 0; // shadow slots go to the lights that want one now (at night the sun is off: the window spot gets it)
  lights.filter(Boolean).forEach((l, i) => {
    if (!l.shadow) return;
    if (l.userData.wantsShadow === undefined) l.userData.wantsShadow = l.castShadow; // remember the scene's intent
    const wants = l.userData.wantsShadow !== false && l.visible && l.intensity > 0;
    l.castShadow = p.shadows && wants && slot < p.shadowLights;
    if (wants) slot++;
    resize(l, Math.min(l.userData.maxShadowMap ?? Infinity, i === 0 ? p.shadowMap : p.shadowMap2));
  });

  const scenes = [opts.scenes ?? opts.scene ?? []].flat().filter(Boolean);
  const maxAniso = Math.min(p.anisotropy, renderer.capabilities?.getMaxAnisotropy?.() ?? p.anisotropy);
  for (const root of [...scenes, ...lights.filter(Boolean)]) {
    root.traverse((o) => {
      if (o.isLight && o.shadow) {
        if (o.userData.assetLight) {
          if (o.userData.wantsShadow === undefined) o.userData.wantsShadow = o.castShadow;
          o.castShadow = p.assetLightShadows && o.userData.wantsShadow;
        }
        o.shadow.autoUpdate = p.shadowAutoUpdate;
        o.shadow.needsUpdate = true;
      }
      if (!o.material) return;
      for (const m of [o.material].flat()) {
        if (programsChange) m.needsUpdate = true;
        for (const v of Object.values(m)) {
          if (!v?.isTexture || v.isRenderTargetTexture) continue;
          if (v.userData.maxAnisotropy === undefined) v.userData.maxAnisotropy = v.anisotropy;
          const a = Math.min(v.userData.maxAnisotropy, maxAniso);
          if (v.anisotropy === a) continue;
          v.anisotropy = a;
          // re-upload only what is already on the GPU; textures still loading pick the value up on first upload
          const img = v.image;
          if (v.version > 0 && img && (img.complete !== false) && (img.width || img.data)) v.needsUpdate = true;
        }
      }
    });
  }

  for (const b of bloomPasses(composer)) b.enabled = p.bloom;
  // MSAA on the composer targets (WebGL2): changing samples needs the targets re-created
  const caps = renderer.capabilities;
  const samples = caps?.isWebGL2 === false ? 0 : Math.min(p.msaa ?? 0, caps?.maxSamples ?? 4);
  for (const rt of [composer?.renderTarget1, composer?.renderTarget2]) {
    if (rt && rt.samples !== samples) { rt.samples = samples; rt.dispose(); }
  }
  return name;
}

/**
 * Re-render frozen shadow maps once, after moving, rebuilding or toggling anything that casts shadows (blinds tilt,
 * lamp on/off, an asset rebuilt). Pass the lights, or any objects/scenes containing them.
 */
export function invalidateShadows(...roots) {
  for (const r of roots.flat()) r?.traverse?.((o) => { if (o.isLight && o.shadow) o.shadow.needsUpdate = true; });
}

/**
 * Fit a directional light's shadow camera to a square of ±halfSize metres around `center` (a Vector3, e.g. the
 * point the current hotspot looks at), keeping the light's direction. Re-renders that shadow map once.
 * With frozen shadows this is cheap enough to call on every hotspot change.
 */
export function fitSunShadow(sun, center, halfSize = 3.5, distance = 14) {
  const dir = sun.position.clone().sub(sun.target.position).normalize();
  sun.target.position.copy(center);
  sun.position.copy(center).addScaledVector(dir, distance);
  sun.target.updateMatrixWorld();
  sun.updateMatrixWorld();
  Object.assign(sun.shadow.camera, { left: -halfSize, right: halfSize, top: halfSize, bottom: -halfSize, near: Math.max(0.1, distance - 12), far: distance + 12 });
  sun.shadow.camera.updateProjectionMatrix();
  sun.shadow.needsUpdate = true;
}

/**
 * Small meshes stop casting shadows (their shadows are sub-texel at our map sizes anyway). Returns how many changed.
 * Run once after the scene is built, and again after rebuilding an asset. Lights' own meshes are left alone.
 */
export function trimShadowCasters(root, minRadius = PRESETS.normal.minCasterRadius) {
  let n = 0;
  const s = new THREE.Vector3();
  root.updateMatrixWorld(true);
  root.traverse((o) => {
    if (!o.isMesh || !o.castShadow || o.userData.keepShadow) return;
    const g = o.geometry;
    if (!g.boundingSphere) g.computeBoundingSphere();
    o.getWorldScale(s);
    if (g.boundingSphere.radius * Math.max(Math.abs(s.x), Math.abs(s.y), Math.abs(s.z)) < minRadius) { o.castShadow = false; n++; }
  });
  return n;
}

/**
 * Watches frame times and asks for 'reducida' once when the scene is clearly too slow. Pure state machine: feed it
 * the frame delta in ms; it ignores the warm-up (shader compiles, texture uploads), hidden-tab gaps and short hitches.
 * opts: { targetFps = 45, warmupMs = 4000, windowMs = 3000, onDowngrade(presetName, stats) }
 */
// steps: the presets to fall back to, in order. After each step the warm-up starts again, so the next step is only
// taken if the frame time still misses the budget at the lower setting.
export function createAutoDowngrade({ targetFps = 45, warmupMs = 4000, windowMs = 3000, steps = ['media', 'reducida'], onDowngrade = () => {} } = {}) {
  const budget = 1000 / targetFps;
  let elapsed = 0, done = false, step = 0;
  let win = [];
  let winMs = 0;
  return {
    tick(dtMs) {
      if (done || !(dtMs > 0)) return false;
      if (dtMs > 250) { win = []; winMs = 0; return false; } // tab hidden / debugger / one-off stall
      elapsed += dtMs;
      if (elapsed < warmupMs) return false;
      win.push(dtMs);
      winMs += dtMs;
      if (winMs < windowMs) return false;
      const sorted = [...win].sort((a, b) => a - b);
      const median = sorted[sorted.length >> 1];
      const p90 = sorted[Math.floor(sorted.length * 0.9)];
      win = []; winMs = 0;
      if (median > budget) {
        const next = steps[step++];
        done = step >= steps.length;
        elapsed = 0; // a fresh warm-up at the new setting (shader/shadow rebuilds stall the first frames)
        onDowngrade(next, { median, p90, fps: 1000 / median });
        return true;
      }
      return false;
    },
    reset() { elapsed = 0; win = []; winMs = 0; done = false; step = 0; },
    get downgraded() { return done; },
  };
}
