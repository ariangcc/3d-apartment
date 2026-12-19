// Is any window glass on screen? The outside view (drawn into its own target and shown as the room's background,
// src/scene/lighting.js) can only be seen through glass: the room's window panes (meshes named 'vidrio*' in the
// room / window assets). When none of them is in the camera's frustum, the outside render (and its water reflection)
// is skipped for that frame and the last image stays in the target, unseen.
// Conservative: the panes' boxes grow by `margin` metres, hidden panes count too, and with no glass found the outside
// is always drawn.
import * as THREE from 'three';

export function createWindowVisibility(scene, camera, { margin = 0.25, refreshEvery = 120 } = {}) {
  let panes = [], calls = 0;
  const frustum = new THREE.Frustum(), m = new THREE.Matrix4(), box = new THREE.Box3();
  const collect = () => {
    panes = [];
    scene.traverse((o) => { if (o.isMesh && /^vidrio/.test(o.name)) panes.push(o); });
  };
  return function windowVisible() {
    if (calls++ % refreshEvery === 0 || !panes.length) collect();
    if (!panes.length) return true;
    camera.updateMatrixWorld();
    frustum.setFromProjectionMatrix(m.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
    let seen = false;
    for (const p of panes) {
      box.setFromObject(p).expandByScalar(margin);
      if (frustum.intersectsBox(box)) { seen = true; break; }
    }
    if (import.meta.env.DEV) globalThis.__windowVisible = { panes: panes.length, seen };
    return seen;
  };
}
