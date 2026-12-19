// DEV ONLY (never imported by a page): dumps the composed apartment for the Blender light bake (scripts/bake/).
// Run by a headless-browser script inside a page that built the scene (through the DevTools protocol):
//   const m = await import('/src/bake/export-scene.js'); m.exportBakeScene(apt)
// → { json, bin } where bin is one ArrayBuffer and json describes, per mesh (classify.js keys):
//   role 'bake' (gets a lightmap), 'occluder' (casts / bounces light in Cycles only), 'emitter' (has emissive slots)
//   positions / normals in WORLD space (room frame, metres), triangle list, per-triangle material id (-1 = not drawn)
// plus the material table (linear albedo incl. the mean of its colour map, roughness, metalness, alpha, emission
// radiance) and every light in the scene (world position, colour, intensity in three's physical units).
import * as THREE from 'three';
import { materialClass, meshKeys, visibleUnder, bakeSlots, meshCentre, isDynamic } from './classify.js';

const lin = (c) => (c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4));

// mean linear RGBA of a texture's image (null if it cannot be read)
const meanCache = new Map();
function textureMean(tex) {
  if (!tex) return null;
  if (meanCache.has(tex)) return meanCache.get(tex);
  let out = null;
  try {
    const img = tex.image;
    const srgb = tex.colorSpace === THREE.SRGBColorSpace;
    let data = null, n = 0;
    if (img && img.data && img.width) { // DataTexture
      data = img.data; n = img.width * img.height;
      const ch = data.length / n;
      const s = [0, 0, 0, 0];
      const scale = data instanceof Uint8Array || data instanceof Uint8ClampedArray ? 1 / 255 : 1;
      for (let i = 0; i < n; i++) for (let c = 0; c < 4; c++) {
        const v = c < ch ? data[i * ch + c] * scale : 1;
        s[c] += c < 3 && srgb ? lin(v) : v;
      }
      out = s.map((v) => v / n);
    } else if (img && (img.width || img.naturalWidth)) {
      const S = 32;
      const cv = document.createElement('canvas');
      cv.width = cv.height = S;
      const cx = cv.getContext('2d', { willReadFrequently: true });
      cx.drawImage(img, 0, 0, S, S);
      const d = cx.getImageData(0, 0, S, S).data;
      const s = [0, 0, 0, 0];
      for (let i = 0; i < S * S; i++) for (let c = 0; c < 4; c++) {
        const v = d[i * 4 + c] / 255;
        s[c] += c < 3 && srgb ? lin(v) : v;
      }
      out = s.map((v) => v / (S * S));
    }
  } catch (err) { console.warn('[bake export] texture mean', err); }
  meanCache.set(tex, out);
  return out;
}

function describeMaterial(m) {
  const cls = materialClass(m);
  const map = textureMean(m.map);
  const c = m.color ? [m.color.r, m.color.g, m.color.b] : [0.5, 0.5, 0.5];
  const albedo = map ? c.map((v, i) => v * map[i]) : c;
  let alpha = m.opacity ?? 1;
  if (m.alphaMap) alpha *= textureMean(m.alphaMap)?.[1] ?? 1;
  else if (map && (m.transparent || m.alphaTest > 0 || m.alphaHash || m.alphaToCoverage)) alpha *= map[3];
  let emission = [0, 0, 0];
  if (m.emissive && m.emissiveIntensity > 0) {
    const em = textureMean(m.emissiveMap);
    emission = [m.emissive.r, m.emissive.g, m.emissive.b].map((v, i) => v * m.emissiveIntensity * (em ? em[i] : 1));
  }
  return {
    name: m.name || m.type, type: m.type, cls, albedo, alpha,
    roughness: m.roughness ?? 0.8, metalness: m.metalness ?? 0, transmission: m.transmission ?? 0, emission,
    side: m.side,
  };
}

export async function exportBakeScene(apt) {
  const { scene } = apt;
  scene.updateMatrixWorld(true);
  const chunks = [];
  let offset = 0;
  const push = (arr) => {
    const pad = (4 - (offset % 4)) % 4;
    if (pad) { chunks.push(new Uint8Array(pad)); offset += pad; }
    const at = offset;
    chunks.push(new Uint8Array(arr.buffer, arr.byteOffset, arr.byteLength));
    offset += arr.byteLength;
    return at;
  };
  const matIds = new Map();
  const materials = [];
  const matId = (m) => {
    if (!matIds.has(m)) { matIds.set(m, materials.length); materials.push(describeMaterial(m)); }
    return matIds.get(m);
  };

  const meshes = [];
  const nm = new THREE.Matrix3();
  const mw = new THREE.Matrix4();
  const v = new THREE.Vector3();
  for (const { item, key, mesh } of meshKeys(apt.items)) {
    const g = mesh.geometry;
    const pos = g.attributes.position;
    const nor = g.attributes.normal;
    const index = g.index;
    const base = { key, name: mesh.name, item: item.entry.id, vertexCount: pos.count, indexCount: index ? index.count : 0, centre: meshCentre(mesh, THREE) };
    if (!visibleUnder(mesh, item.object) || !pos || isDynamic(mesh)) { meshes.push({ ...base, role: 'skip' }); continue; }
    const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    const ids = mats.map(matId);
    const classes = mats.map((m) => materialClass(m));
    // per-triangle slot
    const triCount = (index ? index.count : pos.count) / 3 | 0;
    const triSlot = new Int16Array(triCount).fill(Array.isArray(mesh.material) ? -1 : 0);
    if (Array.isArray(mesh.material)) {
      for (const gr of g.groups) {
        const t0 = Math.floor(gr.start / 3), t1 = Math.min(triCount, Math.floor((gr.start + Math.min(gr.count, 3 * triCount)) / 3));
        for (let t = t0; t < t1; t++) triSlot[t] = gr.materialIndex;
      }
    }
    const triMat = new Int16Array(triCount);
    for (let t = 0; t < triCount; t++) triMat[t] = triSlot[t] >= 0 && triSlot[t] < ids.length ? ids[triSlot[t]] : -1;
    const lit = bakeSlots(mesh, classes);
    // instanced meshes are baked too: the runtime flattens them into one plain mesh with the instances' vertices in
    // this same order (instance k's vertices at k × count)
    let role = 'occluder';
    if (lit.length) role = 'bake';
    else if (classes.includes('emit')) role = 'emitter';
    else if (classes.every((c) => c === 'clear')) role = 'skip';
    if (role === 'skip') { meshes.push({ ...base, role }); continue; }

    const instances = mesh.isInstancedMesh ? mesh.count : 1;
    const P = new Float32Array(pos.count * 3 * instances);
    const N = new Float32Array(pos.count * 3 * instances);
    const I = new Uint32Array(triCount * 3 * instances);
    const M = new Int16Array(triCount * instances);
    const im = new THREE.Matrix4();
    for (let k = 0; k < instances; k++) {
      mw.copy(mesh.matrixWorld);
      if (mesh.isInstancedMesh) { mesh.getMatrixAt(k, im); mw.multiply(im); }
      nm.getNormalMatrix(mw);
      const vo = k * pos.count;
      for (let i = 0; i < pos.count; i++) {
        v.fromBufferAttribute(pos, i).applyMatrix4(mw);
        P.set([v.x, v.y, v.z], (vo + i) * 3);
        if (nor) v.fromBufferAttribute(nor, i).applyMatrix3(nm).normalize(); else v.set(0, 1, 0);
        N.set([v.x, v.y, v.z], (vo + i) * 3);
      }
      for (let t = 0; t < triCount * 3; t++) I[k * triCount * 3 + t] = vo + (index ? index.getX(t) : t);
      M.set(triMat, k * triCount);
    }
    meshes.push({
      ...base, role, instanced: mesh.isInstancedMesh ? instances : 0,
      slots: ids, classes, litSlots: lit,
      positions: push(P), normals: push(N), indices: push(I), triMat: push(M),
      verts: pos.count * instances, tris: triCount * instances,
      hasNormals: !!nor,
    });
  }

  // lights (three's physical units: candela for point/spot, lux for directional)
  const lights = [];
  scene.traverse((o) => {
    if (!o.isLight) return;
    const owner = apt.items.find((it) => { let p = o; while (p && p !== it.object) p = p.parent; return !!p; });
    const p = o.getWorldPosition(new THREE.Vector3());
    const t = o.target ? o.target.getWorldPosition(new THREE.Vector3()) : null;
    lights.push({
      name: o.name, type: o.type, item: owner?.entry.id ?? null, assetLight: !!o.userData.assetLight,
      position: p.toArray(), target: t?.toArray() ?? null, color: [o.color.r, o.color.g, o.color.b],
      intensity: o.intensity, distance: o.distance ?? 0, decay: o.decay ?? 2, angle: o.angle ?? 0, penumbra: o.penumbra ?? 0,
      groundColor: o.groundColor ? [o.groundColor.r, o.groundColor.g, o.groundColor.b] : null,
    });
  });

  const bin = new Uint8Array(offset);
  let at = 0;
  for (const c of chunks) { bin.set(c, at); at += c.byteLength; }
  const json = { version: 1, mode: apt.mode, createdFrom: 'export-scene.js', meshes, materials, lights };
  return { json, bin: bin.buffer };
}
