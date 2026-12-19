// Scanned CC0 models (Poly Haven glTF in public/models/<id>/, see public/models/ATTRIBUTION.md) for generic props.
// Not an asset: a helper for the wrapper assets (planta-singonio.js, jarron-ceramica.js, …).
//
// gltfModel(id, { fit }) returns a Group synchronously (build() stays fast) and fills it with a copy of the model when
// the file has loaded (fetched and parsed once per id, then shared). The copy is re-centred: footprint centre at the
// origin, bottom at y = 0, so wrapper assets follow the asset contract. texturesReady() waits for the load.
//
// Sharing: every instance shares the model's geometries, materials and textures (one GPU upload). The textures are
// flagged userData.shared, so disposeReplaced() never frees them; geometries/materials it might free when an instance
// is rebuilt are simply re-uploaded by three on next use (dispose() frees the GPU copy, the data stays).
import { THREE, trackTextureJob } from './_kit.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

const BASE = (import.meta.env?.BASE_URL ?? '/').replace(/\/$/, '');
const loader = new GLTFLoader();
const models = new Map(); // id → { promise, scene, box }

function load(id) {
  let m = models.get(id);
  if (m) return m;
  m = { scene: null, box: null, promise: null };
  m.promise = loader.loadAsync(`${BASE}/models/${id}/${id}.gltf`).then((gltf) => {
    const scene = gltf.scene;
    scene.traverse((o) => {
      if (!o.isMesh) return;
      o.castShadow = true;
      o.receiveShadow = true;
      for (const mat of [o.material].flat()) {
        for (const v of Object.values(mat)) if (v?.isTexture) { v.anisotropy = 8; v.userData.shared = true; }
        // alpha-tested leaves stay in the opaque pass (three casts their cut-out shadows from map + alphaTest)
        if (mat.alphaTest > 0) mat.transparent = false;
        // picture-frame glass: exported as an opaque copy of the frame texture (its alpha lived in Blender); make it
        // thin clear glass: almost invisible head-on, a faint reflection
        if (/glass/i.test(mat.name)) {
          mat.map = null;
          mat.color.set('#ffffff');
          mat.transparent = true;
          mat.opacity = 0.08;
          mat.roughness = 0.05;
          mat.metalness = 0;
          mat.roughnessMap = mat.metalnessMap = null;
          mat.depthWrite = false;
          o.castShadow = false;
        }
      }
    });
    scene.updateMatrixWorld(true);
    m.scene = scene;
    m.box = new THREE.Box3().setFromObject(scene);
    return m;
  }).catch((e) => { console.warn('[gltf] no se pudo cargar', id, e); return m; });
  trackTextureJob(m.promise);
  models.set(id, m);
  return m;
}

// The model's real size in metres once loaded (null before): for checks and dims.
export async function modelBox(id) {
  const m = await load(id).promise;
  return m.box;
}

// opts.scale: uniform scale; opts.name: group name; opts.onReady(group): called after the copy is added;
// opts.dims: { w, h, d } of the model, used for an invisible stand-in box until the file arrives (so bounding boxes
// taken at build time, e.g. the dark room's framing, are right on the first load).
export function gltfModel(id, { scale = 1, name = id, onReady, dims } = {}) {
  const g = new THREE.Group();
  g.name = name;
  const m = load(id);
  let proxy = null;
  if (!m.scene && dims) {
    proxy = new THREE.Mesh(new THREE.BoxGeometry(dims.w * scale, dims.h * scale, dims.d * scale), new THREE.MeshBasicMaterial());
    proxy.name = 'bbox-provisional';
    proxy.visible = false;
    proxy.position.y = (dims.h * scale) / 2;
    g.add(proxy);
  }
  const fill = () => {
    if (proxy) { g.remove(proxy); proxy.geometry.dispose(); proxy.material.dispose(); proxy = null; }
    if (!m.scene) return;
    const c = m.box.getCenter(new THREE.Vector3());
    const copy = m.scene.clone(true); // shares geometries and materials
    copy.position.set(-c.x, -m.box.min.y, -c.z);
    const holder = new THREE.Group();
    holder.name = 'modelo';
    holder.scale.setScalar(scale);
    holder.add(copy);
    g.add(holder);
    onReady?.(g);
  };
  if (m.scene) fill();
  else m.promise.then(fill);
  return g;
}

// A whole wrapper asset around one Poly Haven model. def: { id, model (Poly Haven id), name, dims (the model's real
// bbox, metres), notes, turn (radians about y so the model's front faces +z), params?, paramMeta? }.
// Every such asset has the param scale (uniform, 1 = the scanned size).
export function polyHavenAsset({ id, model, name, dims, notes, turn = 0, params = {}, paramMeta = {} }) {
  return {
    id,
    name,
    group: 'objetos',
    dims,
    sources: [`https://polyhaven.com/a/${model} (Poly Haven, CC0; modelo escaneado, public/models/${model}/)`],
    notes: notes + ' Modelo CC0 de Poly Haven (ver public/models/ATTRIBUTION.md); texturas recomprimidas.',
    params: { scale: 1, ...params },
    paramMeta: { scale: { min: 0.5, max: 1.5, step: 0.01 }, ...paramMeta },
    build(p) {
      // dims are along the asset's axes; the stand-in box is built before the turn, so swap w/d when turned 90°
      const q = Math.abs(Math.sin(turn)) > 0.7 ? { w: dims.d, h: dims.h, d: dims.w } : dims;
      const g = gltfModel(model, { scale: p.scale, name: id, dims: q });
      g.rotation.y = turn;
      if (!turn) return g;
      const root = new THREE.Group(); // keep the asset's own root unrotated (the scene sets its rotation)
      root.name = id;
      root.add(g);
      return root;
    },
  };
}
