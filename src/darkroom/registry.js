// Robust access to the asset registry for the viewers (dark room, the composed scene).
// - The registry is a list of sources: the engine's own examples (src/assets/index.js) and whatever a consuming project
//   adds with registerAssets(list | loader, files?) before the first loadRegistry(). Later sources win on equal ids.
// - loadRegistry(): every source's list; if one fails (an asset with a syntax error, say), that source's files are
//   imported one by one (its `files` glob) so one broken file never blanks the page.
// - buildSafe(): builds an asset with merged params; on exception falls back to a labelled placeholder.
import * as THREE from 'three';
import { placeholder, ctxDefaults, canvasTexture } from '../assets/_kit.js';

const sources = [{
  name: 'engine',
  load: () => import('../assets/index.js').then((m) => m.assets),
  files: import.meta.glob(['../assets/*.js', '!../assets/_*.js', '!../assets/index.js']),
}];

// list: an array of assets, or a () => Promise<array>. files: optional import.meta.glob of the same modules (fallback).
// { replace: true } drops the sources registered so far (the engine's examples included).
export function registerAssets(list, files = null, { name = 'project', replace = false } = {}) {
  if (replace) sources.length = 0;
  sources.push({ name, load: typeof list === 'function' ? list : async () => list, files });
}

export const problems = new Map(); // id → message

function note(id, msg) {
  if (!problems.has(id)) console.warn(`[asset ${id}]`, msg);
  problems.set(id, msg);
}

function fallbackAsset(id, err) {
  return {
    id, name: `${id} (no carga)`, group: 'roto', dims: { w: 0.2, h: 0.2, d: 0.2 }, sources: [],
    notes: `El módulo no se pudo importar: ${err}`, params: {}, broken: true,
    build() { return placeholder(this.dims, '#a33'); },
  };
}

async function loadSource(src) {
  try {
    return [await src.load()].flat(2).filter(Boolean);
  } catch (err) {
    console.warn(`registro ${src.name} falló, cargando asset por asset`, err);
    const out = [];
    for (const [path, load] of Object.entries(src.files || {})) {
      const id = path.split('/').pop().replace('.js', '');
      try {
        const m = await load();
        out.push(...[m.default].flat().filter(Boolean));
      } catch (e) {
        note(id, `import: ${e.message}`);
        out.push(fallbackAsset(id, e.message));
      }
    }
    return out;
  }
}

export async function loadRegistry() {
  const lists = await Promise.all(sources.map(loadSource));
  const byId = new Map();
  for (const a of lists.flat()) byId.set(a.id, a); // later sources win
  return [...byId.values()];
}

export function defaultParams(asset) {
  return JSON.parse(JSON.stringify(asset.params || {}));
}

export function mergeParams(asset, overrides) {
  const p = defaultParams(asset);
  for (const [k, v] of Object.entries(overrides || {})) if (k in p && typeof v === typeof p[k]) p[k] = v;
  return p;
}

export const buildCtx = { ...ctxDefaults, THREE, canvasTexture };

// → { object, ms, error }
export function buildSafe(asset, params, ctx = buildCtx) {
  const t0 = performance.now();
  try {
    const obj = asset.build(params, ctx);
    if (!obj || !obj.isObject3D) throw new Error('build() no devolvió un Object3D');
    problems.delete(asset.id);
    return { object: obj, ms: performance.now() - t0, error: null };
  } catch (err) {
    note(asset.id, `build: ${err.message}`);
    const obj = placeholder(asset.dims || { w: 0.2, h: 0.2, d: 0.2 }, '#a33');
    return { object: obj, ms: performance.now() - t0, error: err };
  }
}

export function safeUpdate(asset, object, t, ctx = buildCtx) {
  if (!asset.update || object.userData.updateFailed) return;
  try {
    asset.update(object, t, ctx);
  } catch (err) {
    object.userData.updateFailed = true;
    note(asset.id, `update: ${err.message}`);
  }
}

export function stats(object) {
  let tris = 0, meshes = 0, lights = 0;
  object.traverse((o) => {
    if (o.isLight) lights++;
    if (!o.isMesh || !o.geometry) return;
    meshes++;
    const g = o.geometry;
    const n = g.index ? g.index.count / 3 : (g.attributes.position?.count || 0) / 3;
    tris += n * (o.isInstancedMesh ? o.count : 1);
  });
  return { tris: Math.round(tris), meshes, lights };
}

export function disposeObject(object) {
  // geometries and materials only: textures may be cached by the asset modules
  object.traverse((o) => {
    if (o.geometry) o.geometry.dispose();
    if (o.material) [o.material].flat().forEach((m) => m.dispose());
  });
}

const isCanvas = (img) => (typeof HTMLCanvasElement !== 'undefined' && img instanceof HTMLCanvasElement)
  || (typeof OffscreenCanvas !== 'undefined' && img instanceof OffscreenCanvas);
const materialsOf = (o) => [o.material, o.customDepthMaterial, o.customDistanceMaterial].flat().filter(Boolean);
const texturesOf = (m) => Object.values(m).filter((v) => v?.isTexture);

/**
 * Free the GPU resources of an object that was just taken out of the scene (an asset rebuilt with new params),
 * without touching anything that is still in use: geometries and materials still referenced under `live` (the scene
 * after the swap, the fresh object included) are kept. Textures are left alone (asset modules cache them) except
 * canvas textures that are uniquely owned: not flagged userData.shared (the _kit/_materials caches), not cube
 * textures, not referenced under `live` and not sharing their image with a live texture. If a module-level cache
 * hands such a texture out again later, three re-uploads it (dispose() frees the GPU copy, not the canvas).
 * Returns counts of what was disposed.
 */
export function disposeReplaced(removed, live = []) {
  const used = { g: new Set(), m: new Set(), t: new Set(), src: new Set() };
  for (const root of [live].flat().filter(Boolean)) {
    for (const v of [root.environment, root.background]) if (v?.isTexture) { used.t.add(v); used.src.add(v.source); }
    root.traverse((o) => {
      if (o.geometry) used.g.add(o.geometry);
      for (const m of materialsOf(o)) {
        used.m.add(m);
        for (const t of texturesOf(m)) { used.t.add(t); used.src.add(t.source); }
      }
    });
  }
  const geos = new Set(), mats = new Set(), texs = new Set();
  removed.traverse((o) => {
    if (o.geometry && !used.g.has(o.geometry)) geos.add(o.geometry);
    for (const m of materialsOf(o)) {
      if (!used.m.has(m)) mats.add(m);
      for (const t of texturesOf(m)) {
        if (used.t.has(t) || used.src.has(t.source) || t.userData?.shared || t.isCubeTexture || t.isRenderTargetTexture) continue;
        if (isCanvas(t.image)) texs.add(t);
      }
    }
  });
  removed.traverse((o) => { if (o.isLight) o.shadow?.dispose(); }); // shadow map targets of the old asset lights
  geos.forEach((g) => g.dispose());
  mats.forEach((m) => m.dispose());
  texs.forEach((t) => t.dispose());
  return { geometries: geos.size, materials: mats.size, textures: texs.size };
}

export function hasLights(object) {
  let yes = false;
  object.traverse((o) => { if (o.isLight && o.userData.assetLight) yes = true; });
  return yes;
}

// Lights on/off: asset lights and emissive parts.
export function setLightsOn(object, on) {
  object.traverse((o) => {
    if (o.isLight && o.userData.assetLight) o.visible = on;
    const mats = o.material ? [o.material].flat() : [];
    for (const m of mats) {
      if (!(m.userData?.emissive || o.userData.emissive) || !m.emissive) continue;
      if (m.userData._emi === undefined) m.userData._emi = m.emissiveIntensity;
      m.emissiveIntensity = on ? m.userData._emi : 0;
    }
  });
}
