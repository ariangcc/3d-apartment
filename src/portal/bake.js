import * as THREE from 'three';

// A tiny VRAD. Runs once on load, on the CPU.
//
// For every luxel of every axis-aligned face it computes irradiance (divided by pi, so "outgoing radiance = albedo * value")
// not once but three times: once per vector of Source's radiosity-normal-mapping basis
// (sdk2013 src/materialsystem/stdshaders/common_fxc.h:35-45). That is what lets a normal map shade a baked lightmap:
// the pixel shader blends the three lightmaps by how much the bumped normal leans towards each basis vector.
// Direct light comes from rectangular area lights with box shadows; indirect light is gathered by casting hemisphere
// rays and reading the previous pass, twice (two bounces).
//
// It also bakes a grid of ambient cubes (6 directional irradiance values) for moving objects, like VRAD's per-leaf
// ambient samples (src/utils/vrad/leaf_ambient_lighting.cpp, ComputeAmbientFromSphericalSamples, :139).

const S3 = 1 / Math.sqrt(3), S6 = 1 / Math.sqrt(6), S2 = 1 / Math.sqrt(2);
// Tangent-space basis: same three directions as the SDK, written from the published values.
export const RNM_BASIS = [
  [Math.sqrt(2 / 3), 0, S3],
  [-S6, S2, S3],
  [-S6, -S2, S3],
];

function seeded(seed) {
  let s = seed >>> 0;
  return () => ((s = (Math.imul(s ^ (s >>> 15), s | 1) + 0x6d2b79f5) | 0), ((s ^ (s >>> 7)) >>> 0) / 4294967296);
}

const AX = ['x', 'y', 'z'];

export function bake({ room, faces, boxes, lights, texelsPerMeter = 10, rays = 48, grid = [6, 4, 7] }) {
  const t0 = performance.now();
  const rnd = seeded(1234);
  const faceByKey = new Map(faces.map((f) => [f.key, f]));

  // Precompute per-face frames and storage.
  for (const f of faces) {
    const lu = Math.hypot(...f.U), lv = Math.hypot(...f.V);
    f.lenU = lu; f.lenV = lv;
    f.t = f.U.map((c) => c / lu); f.b = f.V.map((c) => c / lv);
    f.nu = Math.max(2, Math.round(lu * texelsPerMeter));
    f.nv = Math.max(2, Math.round(lv * texelsPerMeter));
    const n = f.nu * f.nv;
    f.basisW = RNM_BASIS.map(([x, y, z]) => [0, 1, 2].map((k) => f.t[k] * x + f.b[k] * y + f.N[k] * z));
    f.direct = [0, 1, 2].map(() => new Float32Array(n * 3));
    f.directFlat = new Float32Array(n * 3);
    f.ind = [0, 1, 2].map(() => new Float32Array(n * 3));
    f.indFlat = new Float32Array(n * 3);
  }

  for (const l of lights) {
    l.area = 4 * Math.hypot(...l.U) * Math.hypot(...l.V);
    l.uh = l.U.map((c) => c / Math.hypot(...l.U)); l.vh = l.V.map((c) => c / Math.hypot(...l.V));
    l.hu = Math.hypot(...l.U); l.hv = Math.hypot(...l.V);
  }

  // --- ray queries -------------------------------------------------------------------------------
  // Shadow ray against the solid blocks (the room is convex, so only blocks can occlude).
  function occluded(ox, oy, oz, dx, dy, dz, maxT) {
    for (const b of boxes) {
      let tn = -Infinity, tf = Infinity;
      const o = [ox, oy, oz], d = [dx, dy, dz];
      let hit = true;
      for (let a = 0; a < 3; a++) {
        if (Math.abs(d[a]) < 1e-9) { if (o[a] < b.min[a] || o[a] > b.max[a]) { hit = false; break; } continue; }
        let t1 = (b.min[a] - o[a]) / d[a], t2 = (b.max[a] - o[a]) / d[a];
        if (t1 > t2) [t1, t2] = [t2, t1];
        if (t1 > tn) tn = t1; if (t2 < tf) tf = t2;
        if (tn > tf) { hit = false; break; }
      }
      if (hit && tf > 1e-4 && tn < maxT) return true;
    }
    return false;
  }

  // Nearest hit: returns [t, face|null, emitted rgb|null]. Ignores lights flagged `local` if skipLocal.
  function trace(o, d, skipLocal) {
    let best = Infinity, bestFace = null, emit = null;
    for (let a = 0; a < 3; a++) {
      if (Math.abs(d[a]) < 1e-9) continue;
      const pos = d[a] > 0;
      const t = ((pos ? room.max[a] : room.min[a]) - o[a]) / d[a];
      if (t < best) { best = t; bestFace = `room:${AX[a]}${pos ? '+' : '-'}`; }
    }
    boxes.forEach((b, bi) => {
      let tn = -Infinity, tf = Infinity, ax = -1;
      for (let a = 0; a < 3; a++) {
        if (Math.abs(d[a]) < 1e-9) { if (o[a] < b.min[a] || o[a] > b.max[a]) return; continue; }
        let t1 = (b.min[a] - o[a]) / d[a], t2 = (b.max[a] - o[a]) / d[a];
        if (t1 > t2) [t1, t2] = [t2, t1];
        if (t1 > tn) { tn = t1; ax = a; }
        if (t2 < tf) tf = t2;
      }
      if (tn <= tf && tn > 1e-4 && tn < best) {
        best = tn;
        bestFace = `box${bi}:${AX[ax]}${d[ax] > 0 ? '-' : '+'}`;
      }
    });
    let faceObj = faceByKey.get(bestFace) || null;
    for (const l of lights) {
      if (skipLocal && l.local) continue;
      const dn = d[0] * l.N[0] + d[1] * l.N[1] + d[2] * l.N[2];
      if (dn >= 0) continue;
      const t = ((l.c[0] - o[0]) * l.N[0] + (l.c[1] - o[1]) * l.N[1] + (l.c[2] - o[2]) * l.N[2]) / dn;
      if (t <= 1e-4 || t >= best) continue;
      const px = o[0] + d[0] * t - l.c[0], py = o[1] + d[1] * t - l.c[1], pz = o[2] + d[2] * t - l.c[2];
      if (Math.abs(px * l.uh[0] + py * l.uh[1] + pz * l.uh[2]) > l.hu) continue;
      if (Math.abs(px * l.vh[0] + py * l.vh[1] + pz * l.vh[2]) > l.hv) continue;
      best = t; faceObj = null; emit = l.Le;
    }
    return [best, faceObj, emit];
  }

  // Lighting stored on a face at a world point (nearest luxel), from the given flat array.
  function lookup(f, arr, p) {
    const rx = p[0] - f.origin[0], ry = p[1] - f.origin[1], rz = p[2] - f.origin[2];
    const u = (rx * f.U[0] + ry * f.U[1] + rz * f.U[2]) / (f.lenU * f.lenU);
    const v = (rx * f.V[0] + ry * f.V[1] + rz * f.V[2]) / (f.lenV * f.lenV);
    const ix = Math.min(f.nu - 1, Math.max(0, Math.floor(u * f.nu)));
    const iy = Math.min(f.nv - 1, Math.max(0, Math.floor(v * f.nv)));
    const i = (iy * f.nu + ix) * 3;
    return [arr[i] * f.albedo[0], arr[i + 1] * f.albedo[1], arr[i + 2] * f.albedo[2]];
  }

  const luxel = (f, ix, iy) => [0, 1, 2].map((k) => f.origin[k] + f.U[k] * (ix + 0.5) / f.nu + f.V[k] * (iy + 0.5) / f.nv + f.N[k] * 2e-3);

  // --- 1. direct light -------------------------------------------------------------------------------
  for (const f of faces) {
    for (let iy = 0; iy < f.nv; iy++) for (let ix = 0; ix < f.nu; ix++) {
      const p = luxel(f, ix, iy), i = (iy * f.nu + ix) * 3;
      for (const l of lights) {
        const [su, sv] = l.samples;
        const w = l.area / (su * sv) / Math.PI;
        for (let a = 0; a < su; a++) for (let c = 0; c < sv; c++) {
          const fu = ((a + rnd()) / su) * 2 - 1, fv = ((c + rnd()) / sv) * 2 - 1;
          const q = [0, 1, 2].map((k) => l.c[k] + l.U[k] * fu + l.V[k] * fv);
          let dx = q[0] - p[0], dy = q[1] - p[1], dz = q[2] - p[2];
          const r2 = dx * dx + dy * dy + dz * dz, r = Math.sqrt(r2);
          dx /= r; dy /= r; dz /= r;
          const cl = -(dx * l.N[0] + dy * l.N[1] + dz * l.N[2]);
          const cn = dx * f.N[0] + dy * f.N[1] + dz * f.N[2];
          if (cl <= 0 || cn <= 0) continue;
          if (occluded(p[0], p[1], p[2], dx, dy, dz, r - 1e-3)) continue;
          const g = (w * cl) / r2;
          for (let k = 0; k < 3; k++) f.directFlat[i + k] += l.Le[k] * g * cn;
          for (let b = 0; b < 3; b++) {
            const bw = f.basisW[b];
            const cb = Math.max(0, dx * bw[0] + dy * bw[1] + dz * bw[2]);
            for (let k = 0; k < 3; k++) f.direct[b][i + k] += l.Le[k] * g * cb;
          }
        }
      }
    }
  }

  // --- 2. two gathered bounces ---------------------------------------------------------------------------
  const sq = Math.round(Math.sqrt(rays));
  function gather(srcKey, dstFlat, dstBasis) {
    for (const f of faces) {
      for (let iy = 0; iy < f.nv; iy++) for (let ix = 0; ix < f.nu; ix++) {
        const p = luxel(f, ix, iy), i = (iy * f.nu + ix) * 3;
        const acc = [0, 0, 0], accB = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
        for (let a = 0; a < sq; a++) for (let c = 0; c < sq; c++) {
          // uniform hemisphere around N
          const z = (a + rnd()) / sq, phi = (2 * Math.PI * (c + rnd())) / sq, s = Math.sqrt(1 - z * z);
          const lx = s * Math.cos(phi), ly = s * Math.sin(phi);
          const d = [0, 1, 2].map((k) => f.t[k] * lx + f.b[k] * ly + f.N[k] * z);
          const [t, hf, emit] = trace(p, d, false);
          let L;
          if (emit) L = emit;
          else if (hf) L = lookup(hf, hf[srcKey], [p[0] + d[0] * t, p[1] + d[1] * t, p[2] + d[2] * t]);
          else continue;
          for (let k = 0; k < 3; k++) acc[k] += L[k] * z;
          for (let b = 0; b < 3; b++) {
            const bw = f.basisW[b];
            const cb = Math.max(0, d[0] * bw[0] + d[1] * bw[1] + d[2] * bw[2]);
            for (let k = 0; k < 3; k++) accB[b][k] += L[k] * cb;
          }
        }
        const w = 2 / (sq * sq);
        for (let k = 0; k < 3; k++) {
          dstFlat[f.key][i + k] += acc[k] * w;
          for (let b = 0; b < 3; b++) dstBasis[f.key][b][i + k] += accB[b][k] * w;
        }
      }
    }
  }
  // Emitters were already counted as direct light: bounce gathering must not see them again.
  const savedLights = lights.splice(0);
  const flat1 = {}, basis1 = {}, flat2 = {}, basis2 = {};
  for (const f of faces) {
    const n = f.nu * f.nv * 3;
    flat1[f.key] = new Float32Array(n); basis1[f.key] = [0, 1, 2].map(() => new Float32Array(n));
    flat2[f.key] = new Float32Array(n); basis2[f.key] = [0, 1, 2].map(() => new Float32Array(n));
  }
  gather('directFlat', flat1, basis1);
  for (const f of faces) f.bounce1 = flat1[f.key];
  gather('bounce1', flat2, basis2);
  lights.push(...savedLights);

  for (const f of faces) {
    const n = f.nu * f.nv * 3;
    for (let i = 0; i < n; i++) {
      f.indFlat[i] = flat1[f.key][i] + flat2[f.key][i];
      for (let b = 0; b < 3; b++) f.ind[b][i] = basis1[f.key][b][i] + basis2[f.key][b][i];
    }
    // Indirect light is noisy and low frequency: blur it a little before adding direct.
    for (const arr of [f.indFlat, ...f.ind]) blur(arr, f.nu, f.nv, 2);
    f.final = [0, 1, 2].map((b) => f.direct[b].map((v, i) => v + f.ind[b][i]));
    f.finalFlat = f.directFlat.map((v, i) => v + f.indFlat[i]);
    f.lightmaps = f.final.map((arr) => toTexture(arr, f.nu, f.nv));
    f.lightmapFlat = toTexture(f.finalFlat, f.nu, f.nv);
  }

  // --- 3. ambient cube grid for dynamic objects ---------------------------------------------------------
  const [gx, gy, gz] = grid;
  const cubes = new Float32Array(gx * gy * gz * 18);
  const DIRS = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];
  const gridMin = room.min.map((v, k) => v + 0.4), gridMax = room.max.map((v, k) => v - 0.4);
  const at = (i, n, k) => gridMin[k] + ((gridMax[k] - gridMin[k]) * i) / (n - 1);
  const aq = 10;
  for (let iz = 0; iz < gz; iz++) for (let iy = 0; iy < gy; iy++) for (let ix = 0; ix < gx; ix++) {
    const p = [at(ix, gx, 0), at(iy, gy, 1), at(iz, gz, 2)];
    const base = ((iz * gy + iy) * gx + ix) * 18;
    DIRS.forEach((n, di) => {
      const t = Math.abs(n[1]) > 0.9 ? [1, 0, 0] : [0, 1, 0];
      const bt = [n[1] * t[2] - n[2] * t[1], n[2] * t[0] - n[0] * t[2], n[0] * t[1] - n[1] * t[0]];
      const tt = [bt[1] * n[2] - bt[2] * n[1], bt[2] * n[0] - bt[0] * n[2], bt[0] * n[1] - bt[1] * n[0]];
      const acc = [0, 0, 0];
      for (let a = 0; a < aq; a++) for (let c = 0; c < aq; c++) {
        const z = (a + rnd()) / aq, phi = (2 * Math.PI * (c + rnd())) / aq, s = Math.sqrt(1 - z * z);
        const lx = s * Math.cos(phi), ly = s * Math.sin(phi);
        const d = [0, 1, 2].map((k) => tt[k] * lx + bt[k] * ly + n[k] * z);
        // Local lights (the ceiling strips) are evaluated per pixel on models, like Source's two local lights,
        // so they stay out of the cube; everything else (bounce, the warm window) goes in.
        const [tHit, hf, emit] = trace(p, d, true);
        let L;
        if (emit) L = emit;
        else if (hf) L = lookup(hf, hf.finalFlat, [p[0] + d[0] * tHit, p[1] + d[1] * tHit, p[2] + d[2] * tHit]);
        else continue;
        for (let k = 0; k < 3; k++) acc[k] += L[k] * z;
      }
      for (let k = 0; k < 3; k++) cubes[base + di * 3 + k] = (acc[k] * 2) / (aq * aq);
    });
  }

  const ms = performance.now() - t0;
  const texels = faces.reduce((s, f) => s + f.nu * f.nv, 0);
  return {
    ms, texels,
    ambient: { cubes, grid, gridMin, gridMax },
  };
}

// Trilinear lookup of the ambient cube grid (cf. Mod_LeafAmbientColorAtPos, leaf_ambient_lighting.cpp:404).
export function sampleAmbient(ambient, p, out) {
  const { cubes, grid, gridMin, gridMax } = ambient;
  const f = [0, 1, 2].map((k) => Math.min(grid[k] - 1.001, Math.max(0, ((p[k] - gridMin[k]) / (gridMax[k] - gridMin[k])) * (grid[k] - 1))));
  const i0 = f.map(Math.floor), w = f.map((v, k) => v - i0[k]);
  for (let j = 0; j < 18; j++) out[j] = 0;
  for (let c = 0; c < 8; c++) {
    const o = [c & 1, (c >> 1) & 1, (c >> 2) & 1];
    const wt = o.reduce((s, b, k) => s * (b ? w[k] : 1 - w[k]), 1);
    const idx = (((i0[2] + o[2]) * grid[1] + (i0[1] + o[1])) * grid[0] + (i0[0] + o[0])) * 18;
    for (let j = 0; j < 18; j++) out[j] += cubes[idx + j] * wt;
  }
  return out;
}

function blur(arr, nu, nv, iters) {
  const tmp = new Float32Array(arr.length);
  for (let it = 0; it < iters; it++) {
    for (let pass = 0; pass < 2; pass++) {
      const src = pass ? tmp : arr, dst = pass ? arr : tmp;
      for (let y = 0; y < nv; y++) for (let x = 0; x < nu; x++) {
        for (let k = 0; k < 3; k++) {
          let s = 0, c = 0;
          for (let o = -1; o <= 1; o++) {
            const xx = pass ? x : x + o, yy = pass ? y + o : y;
            if (xx < 0 || yy < 0 || xx >= nu || yy >= nv) continue;
            s += src[(yy * nu + xx) * 3 + k]; c++;
          }
          dst[(y * nu + x) * 3 + k] = s / c;
        }
      }
    }
  }
}

function toTexture(rgb, nu, nv) {
  const data = new Uint16Array(nu * nv * 4);
  for (let i = 0; i < nu * nv; i++) {
    data[i * 4] = THREE.DataUtils.toHalfFloat(rgb[i * 3]);
    data[i * 4 + 1] = THREE.DataUtils.toHalfFloat(rgb[i * 3 + 1]);
    data[i * 4 + 2] = THREE.DataUtils.toHalfFloat(rgb[i * 3 + 2]);
    data[i * 4 + 3] = THREE.DataUtils.toHalfFloat(1);
  }
  const t = new THREE.DataTexture(data, nu, nv, THREE.RGBAFormat, THREE.HalfFloatType);
  t.magFilter = t.minFilter = THREE.LinearFilter;
  t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping;
  t.needsUpdate = true;
  return t;
}
