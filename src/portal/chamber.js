import * as THREE from 'three';
import { bake, sampleAmbient } from './bake.js';
import { createTextures } from './textures.js';
import { lightmappedGeneric, vertexLitGeneric, shared } from './materials.js';

// A small test chamber: white panels, dark floor, two fluorescent strips, a warm observation window, three blocks.
// Units are metres. The room spans x -4..4, y 0..4.5, z -5..5.
export const ROOM = { min: [-4, 0, -5], max: [4, 4.5, 5] };

const WALL = [0.78, 0.78, 0.79], FLOOR = [0.15, 0.155, 0.16], CEIL = [0.38, 0.38, 0.39], METAL = [0.21, 0.212, 0.22];

// Static blocks that end up in the lightmaps (like brushes): a raised ledge, a pedestal, a low step.
const BOXES = [
  { min: [1.6, 0, 2.6], max: [4, 0.7, 5], mat: 'metal' },
  { min: [-2.2, 0, 1.0], max: [-1.4, 0.9, 1.8], mat: 'metal' },
  { min: [-4, 0, -5], max: [-2.6, 0.35, -3.4], mat: 'metal' },
];

// Area lights: two ceiling strips and the warm window high on the back wall.
const STRIP_LE = [26, 27.5, 30];
const LIGHTS = [
  { c: [-2, 4.46, 0], U: [0.15, 0, 0], V: [0, 0, 4], N: [0, -1, 0], Le: STRIP_LE, samples: [2, 24], local: true },
  { c: [2, 4.46, 0], U: [0.15, 0, 0], V: [0, 0, 4], N: [0, -1, 0], Le: STRIP_LE, samples: [2, 24], local: true },
  { c: [2.2, 3.45, -4.98], U: [1.2, 0, 0], V: [0, 0.5, 0], N: [0, 0, 1], Le: [7.5, 4.2, 1.6], samples: [6, 3], local: false },
];

function roomFaces() {
  const [x0, y0, z0] = ROOM.min, [x1, y1, z1] = ROOM.max;
  const W = x1 - x0, H = y1 - y0, D = z1 - z0;
  // U x V = N for every face, so tangent space matches the normal map.
  return [
    { key: 'room:y-', origin: [x0, y0, z1], U: [W, 0, 0], V: [0, 0, -D], N: [0, 1, 0], albedo: FLOOR, mat: 'floor' },
    { key: 'room:y+', origin: [x0, y1, z0], U: [W, 0, 0], V: [0, 0, D], N: [0, -1, 0], albedo: CEIL, mat: 'ceiling' },
    { key: 'room:x-', origin: [x0, y0, z1], U: [0, 0, -D], V: [0, H, 0], N: [1, 0, 0], albedo: WALL, mat: 'wall' },
    { key: 'room:x+', origin: [x1, y0, z0], U: [0, 0, D], V: [0, H, 0], N: [-1, 0, 0], albedo: WALL, mat: 'wall' },
    { key: 'room:z-', origin: [x0, y0, z0], U: [W, 0, 0], V: [0, H, 0], N: [0, 0, 1], albedo: WALL, mat: 'wall' },
    { key: 'room:z+', origin: [x1, y0, z1], U: [-W, 0, 0], V: [0, H, 0], N: [0, 0, -1], albedo: WALL, mat: 'wall' },
  ];
}

function boxFaces(b, i) {
  const [x0, y0, z0] = b.min, [x1, y1, z1] = b.max;
  const dx = x1 - x0, dy = y1 - y0, dz = z1 - z0;
  const f = (k, origin, U, V, N) => ({ key: `box${i}:${k}`, origin, U, V, N, albedo: METAL, mat: b.mat });
  return [
    f('x+', [x1, y0, z1], [0, 0, -dz], [0, dy, 0], [1, 0, 0]),
    f('x-', [x0, y0, z0], [0, 0, dz], [0, dy, 0], [-1, 0, 0]),
    f('z+', [x0, y0, z1], [dx, 0, 0], [0, dy, 0], [0, 0, 1]),
    f('z-', [x1, y0, z0], [-dx, 0, 0], [0, dy, 0], [0, 0, -1]),
    f('y+', [x0, y1, z1], [dx, 0, 0], [0, 0, -dz], [0, 1, 0]),
  ];
}

function quad(f) {
  const g = new THREE.BufferGeometry();
  const p = (u, v) => [0, 1, 2].map((k) => f.origin[k] + f.U[k] * u + f.V[k] * v);
  g.setAttribute('position', new THREE.Float32BufferAttribute([...p(0, 0), ...p(1, 0), ...p(1, 1), ...p(0, 1)], 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute([0, 0, 1, 0, 1, 1, 0, 1], 2));
  g.setAttribute('normal', new THREE.Float32BufferAttribute([...f.N, ...f.N, ...f.N, ...f.N], 3));
  g.setIndex([0, 1, 2, 0, 2, 3]);
  return g;
}

export function createChamber(renderer) {
  const scene = new THREE.Scene();
  const tex = createTextures();
  const faces = [...roomFaces(), ...BOXES.flatMap(boxFaces)];
  const result = bake({ room: ROOM, faces, boxes: BOXES, lights: LIGHTS.map((l) => ({ ...l })) });
  console.log(`[portal] lightmaps: ${result.texels} luxels x 3 basis + ${result.ambient.cubes.length / 18} ambient cubes in ${result.ms.toFixed(0)} ms`);

  const matStyle = {
    wall: { tex: tex.wall, envTint: 0.06, fresnel: 0.04, envLod: 4, bump: 1 },
    floor: { tex: tex.floor, envTint: 0.55, fresnel: 0.05, envLod: 2.5, bump: 1 },
    ceiling: { tex: tex.ceiling, envTint: 0.03, fresnel: 0.04, envLod: 5, bump: 1 },
    metal: { tex: tex.metal, envTint: 0.25, fresnel: 0.06, envLod: 3, bump: 1 },
  };
  for (const f of faces) {
    const m = new THREE.Mesh(quad(f), lightmappedGeneric({ face: f, ...matStyle[f.mat] }));
    m.name = f.key;
    scene.add(m);
  }

  // Light fixtures: dark housings with an emissive (HDR) diffuser. Emissive values are radiance, same units as the bake.
  const housing = new THREE.MeshBasicMaterial({ color: new THREE.Color(0.03, 0.03, 0.035) });
  for (const l of LIGHTS) {
    // The visible fixture is not the light: like Source's $selfillum textures it is only a few times brighter than
    // the walls, so auto exposure stays sane (the light entity itself is what the bake uses).
    const k = l.local ? 3.2 / l.Le[2] : 2.6 / l.Le[0];
    const emissive = new THREE.MeshBasicMaterial({ color: new THREE.Color(...l.Le.map((v) => v * k)) });
    const w = l.U[0] * 2 || 0.3, h = l.V[1] * 2 || l.V[2] * 2;
    if (l.local) {
      const box = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.08, 8.3), housing);
      box.position.set(l.c[0], 4.5 - 0.04, l.c[2]);
      const lens = new THREE.Mesh(new THREE.PlaneGeometry(0.3, 8), emissive);
      lens.rotation.x = Math.PI / 2;
      lens.position.set(l.c[0], 4.415, l.c[2]);
      scene.add(box, lens);
    } else {
      // observation window: glowing pane plus frame and mullions
      const pane = new THREE.Mesh(new THREE.PlaneGeometry(w, h), emissive);
      pane.position.set(l.c[0], l.c[1], ROOM.min[2] + 0.004);
      scene.add(pane);
      const frame = (sx, sy, x, y) => {
        const b = new THREE.Mesh(new THREE.BoxGeometry(sx, sy, 0.08), housing);
        b.position.set(x, y, ROOM.min[2] + 0.04);
        scene.add(b);
      };
      frame(w + 0.16, 0.08, l.c[0], l.c[1] + h / 2 + 0.04);
      frame(w + 0.16, 0.08, l.c[0], l.c[1] - h / 2 - 0.04);
      frame(0.08, h, l.c[0] - w / 2 - 0.04, l.c[1]);
      frame(0.08, h, l.c[0] + w / 2 + 0.04, l.c[1]);
      for (let i = 1; i < 4; i++) frame(0.04, h, l.c[0] - w / 2 + (w * i) / 4, l.c[1]);
    }
  }

  // --- dynamic objects: VertexLitGeneric with ambient cube + local strip lights -------------------------
  const lines = LIGHTS.filter((l) => l.local).map((l) => ({
    a: [l.c[0], l.c[1], l.c[2] - l.V[2]], b: [l.c[0], l.c[1], l.c[2] + l.V[2]], n: l.N,
    Lew: l.Le.map((v) => v * l.U[0] * 2),
  }));
  const dynamic = [];
  const cubeMat = vertexLitGeneric({ albedoMap: tex.cube.albedo, color: [1, 1, 1], envTint: 0.25, fresnelRanges: [0.05, 0.4, 1], phongExp: 24, phongBoost: 2, envLod: 2.5, selfIllum: [6, 3.2, 1.0], lines });
  const cube = new THREE.Mesh(new THREE.BoxGeometry(0.64, 0.64, 0.64), cubeMat);
  scene.add(cube);
  dynamic.push(cube);
  const sphereMat = vertexLitGeneric({ color: [0.05, 0.05, 0.055], envTint: 1.4, fresnelRanges: [0.35, 0.7, 1], phongExp: 300, phongBoost: 6, envLod: 0, lines });
  const sphere = new THREE.Mesh(new THREE.SphereGeometry(0.32, 64, 32), sphereMat);
  sphere.position.set(-1.8, 0.9 + 0.32, 1.4);
  scene.add(sphere);
  dynamic.push(sphere);

  // Blob shadow under the cube: the cheapest version of Source's render-to-texture shadows.
  const blob = new THREE.Mesh(
    new THREE.CircleGeometry(0.62, 32),
    new THREE.ShaderMaterial({
      transparent: true, depthWrite: false,
      vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }',
      fragmentShader: 'uniform float uK; varying vec2 vUv; void main(){ float r = length(vUv - .5) * 2.; gl_FragColor = vec4(0., 0., 0., uK * (1. - smoothstep(.2, 1., r))); }',
      uniforms: { uK: { value: 0.75 } },
    }),
  );
  blob.rotation.x = -Math.PI / 2;
  blob.position.y = 0.004;
  scene.add(blob);

  for (const o of scene.children) o.frustumCulled = false; // oblique projections confuse frustum culling

  // --- env_cubemap: one probe in the middle of the room, rendered once after the bake -------------------
  const cubeRT = new THREE.WebGLCubeRenderTarget(256, { type: THREE.HalfFloatType, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter });
  const cubeCam = new THREE.CubeCamera(0.05, 50, cubeRT);
  cubeCam.position.set(0, 1.7, 0);
  function buildCubemap() {
    for (const d of [...dynamic, blob]) d.visible = false;
    shared.tEnv.value = null;
    shared.uEnvOn.value = 0;
    for (const m of materials()) m.stencilWrite = false;
    cubeCam.update(renderer, scene);
    shared.tEnv.value = cubeRT.texture;
    shared.uEnvOn.value = 1;
    for (const d of [...dynamic, blob]) d.visible = true;
  }

  const amb = new Float32Array(18);
  function setAmbient(mesh) {
    sampleAmbient(result.ambient, mesh.position.toArray(), amb);
    mesh.material.uniforms.uAmb.value.forEach((v, i) => v.set(amb[i * 3], amb[i * 3 + 1], amb[i * 3 + 2]));
  }

  function materials() {
    const out = new Set();
    scene.traverse((o) => { if (o.material) out.add(o.material); });
    return [...out];
  }

  return {
    scene,
    near: 0.03,
    far: 80,
    materials: materials(),
    buildCubemap,
    bakeInfo: result,
    update(t) {
      // the cube drifts across the floor, passing the warm window light and the pedestal
      const x = Math.sin(t * 0.21) * 1.9 + 0.3, z = -1.6 + Math.sin(t * 0.13) * 1.2;
      cube.position.set(x, 0.33 + 0.02 * Math.sin(t * 1.3), z);
      cube.rotation.set(0, t * 0.25, 0);
      blob.position.x = x; blob.position.z = z;
      setAmbient(cube);
      setAmbient(sphere);
    },
  };
}
