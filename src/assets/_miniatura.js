// Shared kit for collectible architectural miniatures (towers, landmarks, skylines…), so they read as one set: the
// same satin black plinth with a thin bevel, one palette of materials (created once and shared by every miniature: fewer programs, and the bake clones one
// patched copy per material, src/bake/bake.js), and a helper that merges a model's parts into one mesh per material
// (a miniature is a handful of draw calls, not one per window or brace).
//
//   const P = parts();                       P.add('concrete', geo) … any number of geometries per material key
//   root.add(...P.meshes('torre'))           one mesh per material key, names 'torre:concrete' …
//   plinth(w, d)                             the plinth's geometry (top at PLINTH.h), to add under 'plinth'
//
// Materials are looked up by key in MATS; a model can add a one-off material with P.add(key, geo, material).
import { THREE, mesh, std, phys, roundedBox } from './_kit.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

// the set's plinth: satin black, 8 mm thick, 1.5 mm bevel
export const PLINTH = { h: 0.008, r: 0.0015 };

const MATS = {};
const MAKE = {
  plinth: () => std('#151517', { roughness: 0.42 }),
  concrete: () => std('#cfcbc2', { roughness: 0.86 }),      // cast concrete (tower shafts)
  concreteWarm: () => std('#d9d1c3', { roughness: 0.86 }),
  white: () => std('#f2f0eb', { roughness: 0.55 }),
  glass: () => phys('#1b2530', { roughness: 0.2, metalness: 0.35, clearcoat: 0.5 }), // dark glazing bands
  glassLit: () => std('#3a3328', { roughness: 0.4, emissive: '#ffb45a', emissiveIntensity: 0.35 }), // a few warm panes
  steel: () => std('#b6b9bd', { roughness: 0.38, metalness: 0.75 }),
  red: () => std('#c8352d', { roughness: 0.6 }),
  copper: () => std('#6f9e86', { roughness: 0.55, metalness: 0.15 }),  // weathered copper (verdigris) roofs
  brick: () => std('#8a4b37', { roughness: 0.88 }),
  stone: () => std('#a59e90', { roughness: 0.82 }),
  yellow: () => std('#f2c94c', { roughness: 0.45, emissive: '#6a4e0c', emissiveIntensity: 0.4 }),
};

export function mat(key) {
  if (!MATS[key]) {
    if (!MAKE[key]) throw new Error(`[miniatura] material desconocido: ${key}`);
    MATS[key] = MAKE[key]();
    MATS[key].userData.shared = true; // never dispose per instance
  }
  return MATS[key];
}

export function plinth(w, d, h = PLINTH.h) {
  return roundedBox(w, h, d, PLINTH.r, 2).translate(0, h / 2, 0);
}

// collect geometries per material, then merge each group into one mesh (attributes normalised first: merged
// geometries must all be indexed or all not, and share the same attribute set)
export function parts() {
  const groups = new Map(); // key → { geos: [], material }
  return {
    add(key, geo, material = null) {
      if (!groups.has(key)) groups.set(key, { geos: [], material: material || mat(key) });
      groups.get(key).geos.push(geo);
      return geo;
    },
    meshes(name) {
      const out = [];
      for (const [key, { geos, material }] of groups) {
        const norm = geos.map((g) => {
          let x = g.index ? g.toNonIndexed() : g;
          for (const a of Object.keys(x.attributes)) if (!['position', 'normal', 'uv'].includes(a)) x.deleteAttribute(a);
          if (!x.attributes.normal) x.computeVertexNormals();
          if (!x.attributes.uv) x.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(x.attributes.position.count * 2), 2));
          return x;
        });
        const merged = norm.length === 1 ? norm[0] : mergeGeometries(norm, false);
        out.push(mesh(merged, material, `${name}:${key}`));
      }
      return out;
    },
  };
}
