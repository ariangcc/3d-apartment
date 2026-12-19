// Per-instance culling of the outside city for a controlled camera A page wires it in.
//
// The city's InstancedMeshes are drawn whole (frustumCulled = false: one bounding sphere for hundreds of trees), so
// every frame pays for ~590 far mature trees = 3.44 M of the 3.79 M city triangles (measured on a furnished desk scene),
// although the camera only ever looks out of one window. With known viewpoints (MAIN_VIEW + hotspot cameras, and the
// tweens between them) the instances that no view can see are dropped once, at setup: the kept ones are packed at the
// front of instanceMatrix and mesh.count is lowered. Zero per-frame cost; restore() undoes it (free camera / debug).
//
//   import { cullCityToViews, simplifyFarInstances } from '../perf/city-cull.js';
//   const views = [MAIN_VIEW, ...HOTSPOTS.map((h) => h.camera)];          // { position, target, fov }
//   const cull = cullCityToViews(apt.outside.scene, views, { tweenFrom: MAIN_VIEW });
//   console.log(cull.stats);   // { meshes, instancesBefore, instancesAfter, trisBefore, trisAfter }
//   const lod = simplifyFarInstances(apt.outside.scene);                 // far tree trunks: largest 12 % of triangles
//   cull.restore(); lod.restore();  // e.g. when ?debug=1 frees the camera (restore lod first)
//
// Views are in the room frame, which is the frame the outside scene is rendered in (outCam copies the room camera).
// Frustums use aspect 2.4 (ultrawide: any landscape screen sees a subset; portrait sees less, three keeps the
// vertical fov), plus `margin` degrees on the fov for the wind sway and the tween arcs.
import * as THREE from 'three';

const _m = new THREE.Matrix4();
const _s = new THREE.Sphere();

function frustumFor(view, aspect, marginDeg, near, far) {
  const cam = new THREE.PerspectiveCamera((view.fov ?? 50) + marginDeg, aspect, near, far);
  cam.position.fromArray(view.position);
  cam.lookAt(new THREE.Vector3().fromArray(view.target));
  cam.updateMatrixWorld(true);
  cam.updateProjectionMatrix();
  return new THREE.Frustum().setFromProjectionMatrix(new THREE.Matrix4().multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse));
}

function lerpView(a, b, t) {
  const l = (x, y) => x.map((v, i) => v + (y[i] - v) * t);
  return { position: l(a.position, b.position), target: l(a.target, b.target), fov: (a.fov ?? 50) + ((b.fov ?? 50) - (a.fov ?? 50)) * t };
}

/**
 * views: [{ position:[x,y,z], target:[x,y,z], fov? }]
 * opts: { tweenFrom?: view (adds 3 in-between views from it to every other view), aspect = 2.4, margin = 8 (deg),
 *         minInstances = 8 (InstancedMeshes with fewer instances are left alone), near = 0.5, far = 150000 }
 */
export function cullCityToViews(root, views, { tweenFrom = null, aspect = 2.4, margin = 8, minInstances = 8, near = 0.5, far = 150000 } = {}) {
  const all = [...views];
  if (tweenFrom) for (const v of views) if (v !== tweenFrom) for (const t of [0.25, 0.5, 0.75]) all.push(lerpView(tweenFrom, v, t));
  const frustums = all.map((v) => frustumFor(v, aspect, margin, near, far));
  root.updateMatrixWorld(true);

  const undo = [];
  const stats = { meshes: 0, instancesBefore: 0, instancesAfter: 0, trisBefore: 0, trisAfter: 0 };
  root.traverse((o) => {
    if (!o.isInstancedMesh || o.count < minInstances) return;
    const g = o.geometry;
    if (!g.boundingSphere) g.computeBoundingSphere();
    const tris = (g.index ? g.index.count : g.attributes.position.count) / 3;
    const mats = o.instanceMatrix.array;
    const cols = o.instanceColor?.array;
    const keep = [];
    for (let i = 0; i < o.count; i++) {
      _m.fromArray(mats, i * 16).premultiply(o.matrixWorld);
      _s.copy(g.boundingSphere).applyMatrix4(_m);
      _s.radius *= 1.2; // wind sway
      if (frustums.some((f) => f.intersectsSphere(_s))) keep.push(i);
    }
    stats.meshes++;
    stats.instancesBefore += o.count;
    stats.instancesAfter += keep.length;
    stats.trisBefore += tris * o.count;
    stats.trisAfter += tris * keep.length;
    if (keep.length === o.count) return;
    const saved = { o, count: o.count, mats: mats.slice(0, o.count * 16), cols: cols?.slice(0, o.count * 3) };
    undo.push(saved);
    keep.forEach((src, dst) => {
      if (src === dst) return;
      mats.copyWithin(dst * 16, src * 16, src * 16 + 16);
      if (cols) cols.copyWithin(dst * 3, src * 3, src * 3 + 3);
    });
    o.count = keep.length;
    o.instanceMatrix.needsUpdate = true;
    if (o.instanceColor) o.instanceColor.needsUpdate = true;
    if (keep.length === 0) o.visible = false;
  });

  return {
    stats,
    restore() {
      for (const { o, count, mats, cols } of undo) {
        o.instanceMatrix.array.set(mats);
        if (cols) o.instanceColor.array.set(cols);
        o.count = count;
        o.visible = true;
        o.instanceMatrix.needsUpdate = true;
        if (o.instanceColor) o.instanceColor.needsUpdate = true;
      }
      undo.length = 0;
    },
  };
}

/**
 * Far LOD for instanced, indexed geometry (the street trees' trunks + branches: 4096 triangles each, ~2.4 M in total
 * through the window). Instances farther than `distance` metres from `from` move to a sibling InstancedMesh that
 * shares the material and the vertex buffers but draws only the largest triangles (by area: trunk and main limbs;
 * the thin twigs are sub-pixel at that range). Run after cullCityToViews. Returns { stats, restore }.
 * opts: { from = [0, 1.5, 3] (room frame, between the views and the window), distance = 100, keepFraction = 0.12,
 *         minTris = 1000 (only geometries at least this heavy) }
 */
export function simplifyFarInstances(root, { from = [0, 1.5, 3], distance = 100, keepFraction = 0.12, minTris = 1000 } = {}) {
  const origin = new THREE.Vector3().fromArray(from);
  const lods = new Map(); // geometry → reduced geometry (shared between meshes)
  const added = [], undo = [];
  const stats = { meshes: 0, farInstances: 0, trisBefore: 0, trisAfter: 0 };
  const p = new THREE.Vector3();
  const targets = [];
  root.updateMatrixWorld(true);
  root.traverse((o) => { if (o.isInstancedMesh && o.geometry.index && o.geometry.index.count / 3 >= minTris && o.count > 0) targets.push(o); });
  for (const o of targets) {
    const g = o.geometry, tris = g.index.count / 3;
    const mats = o.instanceMatrix.array;
    const near = [], far = [];
    for (let i = 0; i < o.count; i++) {
      p.set(mats[i * 16 + 12], mats[i * 16 + 13], mats[i * 16 + 14]).applyMatrix4(o.matrixWorld);
      (p.distanceTo(origin) > distance ? far : near).push(i);
    }
    if (!far.length) continue;
    let lod = lods.get(g);
    if (!lod) {
      const idx = g.index.array, pos = g.attributes.position;
      const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
      const areas = [];
      for (let t = 0; t < tris; t++) {
        a.fromBufferAttribute(pos, idx[t * 3]); b.fromBufferAttribute(pos, idx[t * 3 + 1]); c.fromBufferAttribute(pos, idx[t * 3 + 2]);
        areas.push([b.sub(a).cross(c.sub(a)).length(), t]);
      }
      areas.sort((x, y) => y[0] - x[0]);
      const keep = areas.slice(0, Math.max(1, Math.round(tris * keepFraction))).map(([, t]) => t).sort((x, y) => x - y);
      const ni = new (idx.constructor)(keep.length * 3);
      keep.forEach((t, k) => { ni[k * 3] = idx[t * 3]; ni[k * 3 + 1] = idx[t * 3 + 1]; ni[k * 3 + 2] = idx[t * 3 + 2]; });
      lod = new THREE.BufferGeometry();
      for (const [k, v] of Object.entries(g.attributes)) lod.setAttribute(k, v); // shared buffers
      lod.setIndex(new THREE.BufferAttribute(ni, 1));
      lod.boundingSphere = g.boundingSphere?.clone() ?? null;
      lods.set(g, lod);
    }
    const farMesh = new THREE.InstancedMesh(lod, o.material, far.length);
    far.forEach((src, dst) => farMesh.instanceMatrix.array.set(mats.subarray(src * 16, src * 16 + 16), dst * 16));
    Object.assign(farMesh, { castShadow: false, receiveShadow: o.receiveShadow, frustumCulled: false, customDepthMaterial: o.customDepthMaterial });
    farMesh.matrixAutoUpdate = o.matrixAutoUpdate;
    farMesh.matrix.copy(o.matrix); farMesh.position.copy(o.position); farMesh.quaternion.copy(o.quaternion); farMesh.scale.copy(o.scale);
    o.parent.add(farMesh);
    added.push(farMesh);
    undo.push({ o, count: o.count, mats: mats.slice(0, o.count * 16) });
    near.forEach((src, dst) => { if (src !== dst) mats.copyWithin(dst * 16, src * 16, src * 16 + 16); });
    o.count = near.length;
    o.instanceMatrix.needsUpdate = true;
    stats.meshes++;
    stats.farInstances += far.length;
    stats.trisBefore += tris * (near.length + far.length);
    stats.trisAfter += tris * near.length + (lod.index.count / 3) * far.length;
  }
  return {
    stats,
    restore() {
      for (const m of added) { m.removeFromParent(); m.dispose(); }
      for (const { o, count, mats } of undo) { o.instanceMatrix.array.set(mats); o.count = count; o.instanceMatrix.needsUpdate = true; }
      added.length = 0; undo.length = 0;
    },
  };
}
