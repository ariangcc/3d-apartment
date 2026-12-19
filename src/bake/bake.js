// Baked lighting for the apartment (Blender Cycles, scripts/bake/): path-traced irradiance atlases replace the
// realtime lights, shadows, AO and the probe's diffuse fill on every static, opaque, non-emissive surface. The
// technique follows felixrieseberg.com/about-me: lightmaps sampled through a second UV set with a cubic B-spline
// filter (4 bilinear taps), gamma-encoded JPGs with a per-layer scale, a screens-only layer tinted live, materials
// keep albedo / normal / roughness maps and the environment reflections.
//
//   const bake = await loadBake({ base: '/bake/', quality })      // lightmap.json + uv bin (textures start loading)
//   bake.apply(items)                // every item (createApartmentScene items), before the first render
//   bake.applyItem(it, items)        // after apt.rebuildItem(it) (lamp on/off, MSAA variants)
//   bake.setMode('dia' | 'noche')    // which irradiance layer; the other one is fetched in the background
//   bake.setScreenTint(color, k)     // live colour × brightness of the screens' light (default white × 1)
//   bake.ready()                     // the current layer's textures are on the GPU-side images
//   bake.setEnabled(false)           // every baked mesh back to its realtime geometry / material (and true again)
//   bake.setBakedUnder(root, false)  // only the meshes under `root` back to realtime (a part that moves at runtime,
//                                    // e.g. a laptop lid closing: its texels hold the light of its rest pose); true again
//
// Layers (public/bake/lightmap.json): day (sun + sky + asset lights), night (floor lamp + city glow + asset lights),
// screens (monitors and laptops only, added in both modes × the live tint). Decode: D = scale · v^gamma, the
// Lambert factor of three.js (diffuse radiance = diffuseColor · D), so the bake sits in the same units as the realtime
// objects; LOOK below has per-mode gains for matching the realtime frame.
//
// Mesh keys and material classes: src/bake/classify.js. Instanced meshes are flattened into plain meshes (one draw call
// as before) so each instance gets its own lightmap texels.
import * as THREE from 'three';
import { meshKeys, itemPrefix, meshCentre, isDynamic } from './classify.js';
import { loadTextureFile } from '../assets/_kit.js';

// per-mode multipliers on the baked irradiance (1 = Cycles' physical result in three.js units)
// (day: the physical bake is darker than the realtime look, whose fills are brighter than physical; ×3 matches its
// mean frame brightness in the main view)
export const LOOK = {
  dia: { gain: 3.4, screens: 2.0 },
  // matched to the realtime night's frame brightness (AgX, exposure 0.22), then raised ×1.6
  // (the room read too dark next to the lamp; the lamp's realtime light rose with it, its globes did not)
  noche: { gain: 7.2, screens: 2.0 },
  // the lit lamp globes' emissive intensity: in the bake they are what lights the room at night
  globeGlow: 9,
};

const BEGIN = patchChunk(THREE.ShaderChunk.lights_fragment_begin, [
  // no direct lights (they are in the bake), no ambient / hemisphere / SH probe fill
  [/defined\( RE_Direct \)/g, '0'],
  [/defined\( RE_Direct_RectArea \)/g, '0'],
  ['vec3 irradiance = getAmbientLightIrradiance( ambientLightColor );', 'vec3 irradiance = vec3( 0.0 );'],
  ['#if defined( USE_LIGHT_PROBES )', '#if 0'],
  ['#if ( NUM_HEMI_LIGHTS > 0 )', '#if 0'],
]);
const MAPS = patchChunk(THREE.ShaderChunk.lights_fragment_maps, [
  [/vec4 lightMapTexel = texture2D\( lightMap, vLightMapUv \);\s*vec3 lightMapIrradiance = lightMapTexel\.rgb \* lightMapIntensity;/, 'vec3 lightMapIrradiance = bakeIrradiance( vLightMapUv );'],
  // the environment's diffuse part would count the room's light twice; its reflections stay
  ['iblIrradiance += getIBLIrradiance( geometryNormal );', ''],
]);
function patchChunk(src, edits) {
  let s = src;
  for (const [a, b] of edits) {
    const next = s.replace(a, b);
    if (next === s) console.warn('[bake] shader chunk patch did not apply:', String(a).slice(0, 60));
    s = next;
  }
  return s;
}
const PARS = /* glsl */ `
uniform sampler2D bakeMain;
uniform sampler2D bakeScreens;
uniform vec4 bakeMainDec;    // scale · gain · PI, gamma, resolution
uniform vec4 bakeScreensDec;
uniform vec3 bakeScreenTint;
// cubic B-spline through 4 bilinear taps (Sigg & Hadwiger): smooth across texels, never blocky
vec3 bakeSpline( sampler2D t, vec2 uv, float res ) {
  vec2 st = uv * res - 0.5;
  vec2 i = floor( st );
  vec2 f = st - i;
  vec2 f2 = f * f, f3 = f2 * f;
  vec2 w0 = ( 1.0 / 6.0 ) * ( - f3 + 3.0 * f2 - 3.0 * f + 1.0 );
  vec2 w1 = ( 1.0 / 6.0 ) * ( 3.0 * f3 - 6.0 * f2 + 4.0 );
  vec2 w2 = ( 1.0 / 6.0 ) * ( - 3.0 * f3 + 3.0 * f2 + 3.0 * f + 1.0 );
  vec2 w3 = ( 1.0 / 6.0 ) * f3;
  vec2 g0 = w0 + w1, g1 = w2 + w3;
  vec2 h0 = ( i - 0.5 + w1 / g0 ) / res;
  vec2 h1 = ( i + 1.5 + w3 / g1 ) / res;
  return g0.y * ( g0.x * texture2D( t, h0 ).rgb + g1.x * texture2D( t, vec2( h1.x, h0.y ) ).rgb )
       + g1.y * ( g0.x * texture2D( t, vec2( h0.x, h1.y ) ).rgb + g1.x * texture2D( t, h1 ).rgb );
}
#ifdef BAKE_BILINEAR
  // half-resolution atlases: the islands' padding is too thin for the B-spline's reach, plain bilinear instead
  #define bakeSample( t, uv, res ) texture2D( t, uv ).rgb
#else
  #define bakeSample( t, uv, res ) bakeSpline( t, uv, res )
#endif
vec3 bakeIrradiance( vec2 uv ) {
  vec3 m = bakeSample( bakeMain, uv, bakeMainDec.z );
  vec3 s = texture2D( bakeScreens, uv ).rgb; // half-res, soft: bilinear (one tap)
  return bakeMainDec.x * pow( max( m, 0.0 ), vec3( bakeMainDec.y ) )
       + bakeScreenTint * bakeScreensDec.x * pow( max( s, 0.0 ), vec3( bakeScreensDec.y ) );
}
`;

export async function loadBake({ base = '/bake/', quality = 'normal', mode = 'dia', preload = true } = {}) {
  const meta = await (await fetch(base + 'lightmap.json')).json();
  // the UV file and the current layer's atlases download together (show() below starts the atlases)
  const binP = fetch(base + 'lightmap-uv.bin.gz').then((r) => r.arrayBuffer()).then(inflate);
  const half = quality !== 'normal'; // 2048² atlases for the lighter presets (a quarter of the GPU memory)
  const black = new THREE.DataTexture(new Uint8Array([0, 0, 0, 255]), 1, 1);
  black.needsUpdate = true;
  const U = {
    bakeMain: { value: black },
    bakeScreens: { value: black },
    bakeMainDec: { value: new THREE.Vector4(0, 1, 1, 0) },
    bakeScreensDec: { value: new THREE.Vector4(0, 1, 1, 0) },
    bakeScreenTint: { value: new THREE.Color(1, 1, 1) },
  };
  const layerKey = (m) => (m === 'noche' ? 'night' : 'day');
  const textures = new Map(); // layer → Promise<{ tex, res, layer }>
  function loadLayer(name) {
    if (!textures.has(name)) {
      const L = meta.layers[name];
      if (!L) { textures.set(name, Promise.resolve(null)); return textures.get(name); }
      const file = half && L.half ? L.half : L.file;
      const res = half && L.half ? Math.min(L.res, 2048) : L.res;
      // (a .ktx2 version when scripts/textures/ktx2.mjs made one: UASTC, a quarter of the RGBA8 GPU memory)
      textures.set(name, loadTextureFile(base + file).then((tex) => {
        if (!tex) { console.warn('[bake] layer', name, 'not loaded'); return null; }
        tex.colorSpace = THREE.NoColorSpace;
        tex.generateMipmaps = false;
        tex.minFilter = THREE.LinearFilter;
        tex.magFilter = THREE.LinearFilter;
        tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
        tex.name = 'bake-' + name;
        return { tex, res, layer: L };
      }));
    }
    return textures.get(name);
  }
  let current = null;
  let wanted = mode;
  const setDec = (u, t, gain) => u.value.set(t.layer.scale * gain * Math.PI, t.layer.gamma ?? meta.gamma ?? 2.2, t.res, 0);
  async function show(m) {
    wanted = m;
    const [main, scr] = await Promise.all([loadLayer(layerKey(m)), loadLayer('screens')]);
    if (wanted !== m) return; // a newer setMode won
    const look = LOOK[m] || LOOK.dia;
    // the other mode's atlas leaves the GPU (64 MB at 4096²); its decoded image stays, so a switch back re-uploads it
    if (main && U.bakeMain.value !== main.tex && U.bakeMain.value !== black) U.bakeMain.value.dispose();
    if (main) { U.bakeMain.value = main.tex; setDec(U.bakeMainDec, main, look.gain); }
    if (scr) { U.bakeScreens.value = scr.tex; setDec(U.bakeScreensDec, scr, look.screens); }
    current = m;
  }
  let shown = show(mode);
  const bin = await binP;
  if (meta.uvCoding === 'delta') undelta(bin, meta.meshes);

  // ---- geometry: uv1 (+ the vertices split at UV seams), flattened instances ----
  const entries = meta.meshes;
  function bakedGeometry(mesh, e) {
    let g = mesh.geometry;
    if (mesh.isInstancedMesh) g = flattenInstances(mesh);
    else g = g.clone();
    for (const [name, a] of Object.entries(g.attributes)) if (a.isInterleavedBufferAttribute) g.setAttribute(name, a.clone());
    const dup = e.dup ? new Uint32Array(bin, e.dup[0], e.dup[1]) : null;
    const nv = g.attributes.position.count + (dup ? dup.length : 0);
    if (dup) {
      for (const [name, a] of Object.entries(g.attributes)) {
        const arr = new a.array.constructor(nv * a.itemSize);
        arr.set(a.array.subarray(0, a.count * a.itemSize));
        for (let j = 0; j < dup.length; j++) for (let c = 0; c < a.itemSize; c++) arr[(a.count + j) * a.itemSize + c] = a.array[dup[j] * a.itemSize + c];
        g.setAttribute(name, new THREE.BufferAttribute(arr, a.itemSize, a.normalized));
      }
      const rm = new Uint32Array(bin, e.remap[0], e.remap[1] * 2);
      const idx = g.index; // seams only exist on indexed geometry
      const out = nv > 65535 ? new Uint32Array(idx.array) : new Uint16Array(idx.array);
      for (let j = 0; j < rm.length; j += 2) out[rm[j]] = rm[j + 1];
      g.setIndex(new THREE.BufferAttribute(out, 1));
    }
    g.setAttribute('uv1', new THREE.BufferAttribute(new Uint16Array(bin, e.uv, nv * 2), 2, true));
    return g;
  }

  // ---- materials: one patched clone per original ----
  const clones = new Map();
  function bakedMaterial(m, vertexColors) {
    const k = vertexColors ? 'vc' : '';
    let byKind = clones.get(m);
    if (!byKind) clones.set(m, (byKind = {}));
    if (byKind[k]) return byKind[k];
    const c = m.clone();
    c.onBeforeCompile = m.onBeforeCompile;
    c.customProgramCacheKey = m.customProgramCacheKey;
    c.userData = { ...m.userData, baked: true };
    if (vertexColors) c.vertexColors = true;
    // activates three's lightmap path (vLightMapUv from uv1); the texture itself is never sampled
    c.lightMap = black;
    c.lightMap.channel = 1;
    c.lightMapIntensity = 1;
    const prev = c.onBeforeCompile, prevKey = c.customProgramCacheKey;
    c.onBeforeCompile = (shader, r) => {
      prev?.call(c, shader, r);
      Object.assign(shader.uniforms, U);
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', '#include <common>\n' + (half ? '#define BAKE_BILINEAR\n' : '') + PARS)
        .replace('#include <lights_fragment_begin>', BEGIN)
        .replace('#include <lights_fragment_maps>', MAPS);
    };
    c.customProgramCacheKey = () => (prevKey ? prevKey.call(c) : '') + (half ? '|bake1h' : '|bake1');
    c.needsUpdate = true;
    byKind[k] = c;
    return c;
  }

  const stats = { meshes: 0, skipped: 0, mismatched: [] };
  // every change made to the scene, so setEnabled() can swap between baked and realtime: { on(), off() }
  let swaps = [];
  let enabled = true;
  // (`mesh`: what setBakedUnder() looks for; `local`: held realtime by it, whatever setEnabled() says)
  const swapMesh = (mesh, rt, bk) => ({ mesh, on: () => Object.assign(mesh, bk), off: () => Object.assign(mesh, rt) });
  const swapChild = (parent, rt, bk) => {
    const put = (a, b) => { const at = parent.children.indexOf(a); if (at >= 0) { parent.children[at] = b; b.parent = parent; a.parent = null; } };
    return { mesh: rt, parent, on: () => put(rt, bk), off: () => put(bk, rt) };
  };
  const under = (o, root) => { for (let p = o; p; p = p.parent) if (p === root) return true; return false; };
  function applyMesh(mesh, key) {
    const e = entries[key];
    if (!e || mesh.userData.baked || isDynamic(mesh)) return mesh;
    const g0 = mesh.geometry;
    let moved = false;
    if (e.c) {
      const c = meshCentre(mesh, THREE);
      moved = Math.hypot(c[0] - e.c[0], c[1] - e.c[1], c[2] - e.c[2]) > 0.02;
    }
    if (moved || g0.attributes.position.count !== e.v || (g0.index ? g0.index.count : 0) !== e.i || (mesh.isInstancedMesh ? mesh.count : 0) !== e.inst) {
      stats.mismatched.push(key);
      return mesh;
    }
    const geo = bakedGeometry(mesh, e);
    const vc = !!geo.userData.instanceColors;
    const mats = Array.isArray(mesh.material) ? mesh.material.slice() : [mesh.material];
    for (const s of e.slots) if (mats[s]) mats[s] = bakedMaterial(mats[s], vc);
    let target = mesh;
    if (mesh.isInstancedMesh) {
      target = new THREE.Mesh(geo, null);
      target.name = mesh.name;
      target.matrix.copy(mesh.matrix);
      target.matrix.decompose(target.position, target.quaternion, target.scale);
      target.castShadow = mesh.castShadow;
      target.renderOrder = mesh.renderOrder;
      target.userData = { ...mesh.userData };
      const parent = mesh.parent;
      const at = parent.children.indexOf(mesh);
      parent.children[at] = target;
      target.parent = parent;
      mesh.parent = null;
      swaps.push(swapChild(parent, mesh, target));
    } else {
      swaps.push(swapMesh(mesh,
        { geometry: g0, material: mesh.material, receiveShadow: mesh.receiveShadow },
        { geometry: geo, material: Array.isArray(mesh.material) ? mats : mats[0], receiveShadow: false }));
      mesh.geometry = geo;
    }
    target.material = Array.isArray(mesh.material) ? mats : mats[0];
    target.receiveShadow = false;
    target.userData.baked = true;
    stats.meshes++;
    return target;
  }

  function applyKeys(list) {
    for (const { key, mesh } of list) {
      if (/^globe-/.test(mesh.name) && mesh.material?.emissiveIntensity > 0 && !mesh.userData.bakeGlow) {
        const m0 = mesh.material;
        mesh.material = m0.clone();
        mesh.material.onBeforeCompile = m0.onBeforeCompile; // (clone() drops the opal shader hook)
        mesh.material.customProgramCacheKey = m0.customProgramCacheKey;
        mesh.material.emissiveIntensity = LOOK.globeGlow;
        mesh.userData.bakeGlow = true;
        swaps.push(swapMesh(mesh, { material: m0 }, { material: mesh.material }));
      }
      applyMesh(mesh, key);
    }
  }

  return {
    meta, stats, uniforms: U, LOOK,
    apply(items) {
      for (const it of items) it.object.updateMatrixWorld(true);
      applyKeys(meshKeys(items));
      if (stats.mismatched.length) console.warn(`[bake] ${stats.mismatched.length} meshes changed or moved since the bake (left realtime; re-run scripts/bake):`, stats.mismatched.slice(0, 8));
    },
    applyItem(it, items) {
      it.object.updateMatrixWorld(true);
      const pre = itemPrefix(items, it);
      const from = swaps.length;
      applyKeys(meshKeys([it]).map((x) => ({ ...x, key: pre + x.key.split('/')[1] })));
      if (!enabled) for (let k = swaps.length - 1; k >= from; k--) swaps[k].off();
    },
    // baked ↔ realtime at runtime (e.g. a page that bakes the night only); pipe() is the matching pipeline change
    setEnabled(on) {
      if (on === enabled) return;
      enabled = on;
      if (on) swaps.forEach((x) => { if (!x.local) x.on(); }); else for (let k = swaps.length - 1; k >= 0; k--) swaps[k].off();
    },
    setBakedUnder(root, on) {
      for (const x of swaps) {
        if (!under(x.parent ?? x.mesh, root) || x.local === !on) continue;
        x.local = !on;
        if (enabled) (on ? x.on() : x.off());
      }
    },
    get enabled() { return enabled; },
    setMode(m) { if (m !== current || m !== wanted) shown = show(m); return shown; },
    settled: () => shown, // the layer of the last setMode is in place
    setScreenTint(color, k = 1) { U.bakeScreenTint.value.copy(color).multiplyScalar(k); },
    // live tuning: LOOK[mode] = { gain, screens } (re-applied at once when it is the current mode)
    setGain(m, gain, screens) {
      Object.assign(LOOK[m], gain != null ? { gain } : {}, screens != null ? { screens } : {});
      if (m === current) { current = null; shown = show(m); }
      return shown;
    },
    // the current layer, then the other mode's in the background
    ready: async () => {
      await shown;
      if (preload) loadLayer(layerKey(current === 'noche' ? 'dia' : 'noche'));
    },
    pipe(P) { return { ...P, overrides: { ...P.overrides, ao: 'none', contactShadows: false }, contact: false }; },
  };
}

// gzip → bytes (DecompressionStream); passes the bytes through when a server already inflated them
async function inflate(buf) {
  const b = new Uint8Array(buf, 0, 2);
  if (b[0] !== 0x1f || b[1] !== 0x8b) return buf;
  const stream = new Blob([buf]).stream().pipeThrough(new DecompressionStream('gzip'));
  return new Response(stream).arrayBuffer();
}

// scripts/bake/pack-uv.mjs stores every array of the UV file as differences between consecutive values (gzip packs
// those far better): add them back, in place (the typed arrays wrap like the packer's)
function undelta(bin, meshes) {
  const sum = (arr, stride) => { for (let i = stride; i < arr.length; i++) arr[i] += arr[i - stride]; };
  for (const e of Object.values(meshes)) {
    sum(new Uint16Array(bin, e.uv, (e.v * Math.max(1, e.inst || 0) + (e.dup ? e.dup[1] : 0)) * 2), 2);
    if (e.dup) {
      sum(new Uint32Array(bin, e.dup[0], e.dup[1]), 1);
      sum(new Uint32Array(bin, e.remap[0], e.remap[1] * 2), 2);
    }
  }
}

// InstancedMesh → one BufferGeometry with every instance's vertices (instance k at k × count), as the exporter dumps it
function flattenInstances(mesh) {
  const src = mesh.geometry;
  const n = src.attributes.position.count, k = mesh.count;
  const g = new THREE.BufferGeometry();
  const m = new THREE.Matrix4(), nm = new THREE.Matrix3(), v = new THREE.Vector3();
  const mats = [];
  for (let i = 0; i < k; i++) { mesh.getMatrixAt(i, m); mats.push(m.clone()); }
  for (const [name, a] of Object.entries(src.attributes)) {
    const out = new Float32Array(n * k * a.itemSize);
    for (let i = 0; i < k; i++) {
      nm.getNormalMatrix(mats[i]);
      for (let j = 0; j < n; j++) {
        const o = (i * n + j) * a.itemSize;
        if (name === 'position') { v.fromBufferAttribute(a, j).applyMatrix4(mats[i]); out[o] = v.x; out[o + 1] = v.y; out[o + 2] = v.z; }
        else if (name === 'normal') { v.fromBufferAttribute(a, j).applyMatrix3(nm).normalize(); out[o] = v.x; out[o + 1] = v.y; out[o + 2] = v.z; }
        else if (name === 'tangent') { v.set(a.getX(j), a.getY(j), a.getZ(j)).transformDirection(mats[i]); out[o] = v.x; out[o + 1] = v.y; out[o + 2] = v.z; out[o + 3] = a.getW(j); }
        else for (let c = 0; c < a.itemSize; c++) out[o + c] = a.getComponent(j, c);
      }
    }
    g.setAttribute(name, new THREE.BufferAttribute(out, a.itemSize, false));
  }
  if (mesh.instanceColor) {
    const col = new Float32Array(n * k * 3);
    for (let i = 0; i < k; i++) for (let j = 0; j < n; j++) col.set([mesh.instanceColor.getX(i), mesh.instanceColor.getY(i), mesh.instanceColor.getZ(i)], (i * n + j) * 3);
    g.setAttribute('color', new THREE.BufferAttribute(col, 3));
    g.userData.instanceColors = true;
  }
  if (src.index) {
    const ic = src.index.count;
    const out = n * k > 65535 ? new Uint32Array(ic * k) : new Uint16Array(ic * k);
    for (let i = 0; i < k; i++) for (let t = 0; t < ic; t++) out[i * ic + t] = src.index.getX(t) + i * n;
    g.setIndex(new THREE.BufferAttribute(out, 1));
  }
  for (const gr of src.groups) for (let i = 0; i < k; i++) g.addGroup(gr.start + i * (src.index ? src.index.count : n), gr.count, gr.materialIndex);
  return g;
}
