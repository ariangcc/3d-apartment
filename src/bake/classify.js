// Which meshes / materials take part in the offline light bake (scripts/bake/). Shared by the exporter
// (src/bake/export-scene.js, dev only) and the runtime loader (src/bake/bake.js), so both sides agree on the keys.
//
// Mesh keys: `${layoutId}#${occurrence}/${meshIndex}` - the occurrence of that layout id in apt.items order (the
// LAYOUT order, desk first, then the page's extras) and the index among the meshes met by Object3D.traverse() inside
// the item's root. Assets are pure build(params) functions, so the same params give the same traversal. An entry with
// `occ` uses that occurrence instead (its index in the whole LAYOUT): the key stays the same when a page leaves out
// an earlier entry with the same id (e.g. a second copy of a piece of furniture).
//
// Material classes:
//   'lit'   standard/physical, opaque enough: gets the lightmap (and is a diffuse bouncer in Cycles)
//   'emit'  emits light (screens, lit lamp glass): stays realtime; an emitter in Cycles
//   'clear' see-through (glass, decals, additive glows, transmission): stays realtime; left out of Cycles
//   'flat'  unlit (Basic / Shader materials): stays as is; an occluder in Cycles
export function materialClass(m) {
  if (!m) return 'clear';
  if (m.isPointsMaterial || m.isLineBasicMaterial || m.isSpriteMaterial) return 'clear';
  if (m.transparent && (m.opacity < 0.5 || m.depthWrite === false || m.blending === 2 /* Additive */)) return 'clear';
  if ((m.transmission ?? 0) > 0.5) return 'clear';
  if (!(m.isMeshStandardMaterial || m.isMeshLambertMaterial || m.isMeshPhongMaterial)) return 'flat';
  if (m.emissive && m.emissiveIntensity > 0 && Math.max(m.emissive.r, m.emissive.g, m.emissive.b) * m.emissiveIntensity > 0.02) return 'emit';
  return 'lit';
}

// Meshes that ARE the light sources (screens, the lamp's lit globes, ceiling fixtures' diffusers): their emissive slots
// stay realtime and are emitters (screens) or replaced by lights (globes, fixtures) in Cycles. Other emissive slots
// (status LEDs, the vertical blind's faked translucency) are baked like any surface and keep their emissive on top.
const LIGHT_SOURCES = /^(screen|globe-.*|luz-cocina|foco-luz|difusor|pantalla)$/;
export function isLightSource(mesh) { return LIGHT_SOURCES.test(mesh.name || ''); }

// Meshes that move at runtime (e.g. props the page animates) set userData.noBake: the exporter
// leaves them out of Cycles (no lightmap, not an occluder, no baked shadow left behind) and the runtime never patches
// them, so they keep realtime shading in both modes. Their keys still count in meshKeys(), so nothing else shifts.
export function isDynamic(mesh) { return !!mesh.userData?.noBake; }

// slots of a mesh that get the lightmap
export function bakeSlots(mesh, classes) {
  const src = isLightSource(mesh);
  return classes.map((c, i) => (c === 'lit' || (c === 'emit' && !src) ? i : -1)).filter((i) => i >= 0);
}

// visible all the way up to `root` (inclusive)
export function visibleUnder(o, root) {
  for (let p = o; p; p = p.parent) { if (!p.visible) return false; if (p === root) break; }
  return true;
}

// [{ item, key, mesh }] for every mesh of every item, in a stable order
export function meshKeys(items) {
  const seen = new Map();
  const out = [];
  for (const it of items) {
    const id = it.entry.id;
    const n = seen.get(id) ?? 0;
    seen.set(id, n + 1);
    const occ = it.entry.occ ?? n;
    let k = 0;
    // meshes added or moved at runtime (userData.noBake: props the page animates) take no
    // key, so they never shift the keys of the baked meshes, whenever they are added
    it.object.traverse((o) => { if (o.isMesh && !isDynamic(o)) out.push({ item: it, key: `${id}#${occ}/${k++}`, mesh: o }); });
  }
  return out;
}

// key prefix for one item (for re-applying the bake after apt.rebuildItem)
export function itemPrefix(items, it) {
  if (it.entry.occ != null) return `${it.entry.id}#${it.entry.occ}/`;
  let occ = 0;
  for (const x of items) { if (x === it) break; if (x.entry.id === it.entry.id) occ++; }
  return `${it.entry.id}#${occ}/`;
}

// world-space centre of a mesh's own geometry bounds (instances ignored), mm-rounded: the staleness check between the
// exported scene and the runtime one (an item moved in LAYOUT since the bake)
export function meshCentre(mesh, THREE) {
  const g = mesh.geometry;
  if (!g.boundingBox) g.computeBoundingBox();
  const c = g.boundingBox.getCenter(new THREE.Vector3()).applyMatrix4(mesh.matrixWorld);
  return [c.x, c.y, c.z].map((v) => Math.round(v * 1000) / 1000);
}
