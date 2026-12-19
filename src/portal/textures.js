import * as THREE from 'three';

// Procedural stand-ins for the chamber's VTFs: an albedo map and a tangent-space normal map per surface type.
// One texture = one 1 m panel; the material tiles it by the face's size in metres.

function seeded(seed) {
  let s = seed >>> 0;
  return () => ((s = (Math.imul(s ^ (s >>> 15), s | 1) + 0x6d2b79f5) | 0), ((s ^ (s >>> 7)) >>> 0) / 4294967296);
}

// Tileable value noise on an integer lattice of `period` cells.
function makeNoise(seed, period) {
  const r = seeded(seed);
  const g = new Float32Array(period * period).map(() => r());
  const at = (x, y) => g[((y % period + period) % period) * period + ((x % period + period) % period)];
  return (x, y) => {
    const xi = Math.floor(x), yi = Math.floor(y), xf = x - xi, yf = y - yi;
    const u = xf * xf * (3 - 2 * xf), v = yf * yf * (3 - 2 * yf);
    const a = at(xi, yi), b = at(xi + 1, yi), c = at(xi, yi + 1), d = at(xi + 1, yi + 1);
    return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
  };
}

// Builds an albedo (sRGB) and normal map (linear) from a per-pixel function returning {h, r, g, b}.
function build(size, fn, bumpStrength) {
  const albedo = new Uint8Array(size * size * 4);
  const height = new Float32Array(size * size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const o = fn(x / size, y / size);
      const i = y * size + x;
      height[i] = o.h;
      albedo.set([o.r * 255, o.g * 255, o.b * 255, (o.a ?? 1) * 255], i * 4);
    }
  }
  const normal = new Uint8Array(size * size * 4);
  const H = (x, y) => height[((y + size) % size) * size + ((x + size) % size)];
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const dx = (H(x + 1, y) - H(x - 1, y)) * bumpStrength;
      const dy = (H(x, y + 1) - H(x, y - 1)) * bumpStrength;
      const l = Math.hypot(dx, dy, 1);
      normal.set([(-dx / l * 0.5 + 0.5) * 255, (-dy / l * 0.5 + 0.5) * 255, (1 / l * 0.5 + 0.5) * 255, 255], (y * size + x) * 4);
    }
  }
  const tex = (data, srgb) => {
    const t = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.magFilter = THREE.LinearFilter;
    t.minFilter = THREE.LinearMipmapLinearFilter;
    t.generateMipmaps = true;
    t.anisotropy = 8;
    t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
    t.needsUpdate = true;
    return t;
  };
  return { albedo: tex(albedo, true), normal: tex(normal, false) };
}

// Distance (in tile units) to the nearest edge of a grid of `n` panels per tile.
const seam = (u, v, n) => {
  const fu = (u * n) % 1, fv = (v * n) % 1;
  return Math.min(fu, 1 - fu, fv, 1 - fv) / n;
};

export function createTextures() {
  const S = 256;
  const nA = makeNoise(7, 16), nB = makeNoise(11, 64);

  // White "portalable" concrete panels, one per metre, with a recessed seam and a slight bevel.
  const wall = build(S, (u, v) => {
    const d = seam(u, v, 1);
    const groove = Math.min(1, Math.max(0, (d - 0.004) / 0.008));
    const grain = 0.035 * (nA(u * 16, v * 16) - 0.5) + 0.03 * (nB(u * 64, v * 64) - 0.5);
    const panel = 0.012 * (nA(u * 3, v * 3) - 0.5);
    const c = (0.80 + grain + panel * 2.5) * (0.72 + 0.28 * groove);
    return { h: groove * 0.9 + grain * 0.8, r: c * 0.985, g: c, b: c * 1.01 };
  }, 6);

  // Dark metal floor: 1 m tiles split into four, with fine brushed grain.
  const floor = build(S, (u, v) => {
    const d = seam(u, v, 2);
    const groove = Math.min(1, Math.max(0, (d - 0.004) / 0.01));
    const brushed = 0.03 * (nB(u * 64, v * 8) - 0.5);
    const tile = 0.025 * (makeHash(Math.floor(u * 2) * 3 + Math.floor(v * 2) * 5 + 1) - 0.5);
    const c = (0.15 + brushed + tile + 0.02 * (nA(u * 8, v * 8) - 0.5)) * (0.5 + 0.5 * groove);
    return { h: groove * 0.6 + brushed * 0.15, r: c, g: c * 1.02, b: c * 1.06 };
  }, 5);

  // Grey ceiling grid, larger panels.
  const ceiling = build(S, (u, v) => {
    const d = seam(u, v, 1);
    const groove = Math.min(1, Math.max(0, (d - 0.008) / 0.01));
    const c = (0.42 + 0.03 * (nA(u * 16, v * 16) - 0.5)) * (0.45 + 0.55 * groove);
    return { h: groove, r: c, g: c, b: c * 1.03 };
  }, 4);

  // Dark, non-portalable metal for the blocks.
  const metal = build(S, (u, v) => {
    const d = seam(u, v, 1);
    const groove = Math.min(1, Math.max(0, (d - 0.01) / 0.015));
    const c = (0.22 + 0.04 * (nB(u * 64, v * 64) - 0.5) + 0.03 * (nA(u * 16, v * 16) - 0.5)) * (0.55 + 0.45 * groove);
    return { h: groove, r: c, g: c * 1.01, b: c * 1.04 };
  }, 4);

  // Test cube faces: light grey with a dark rim and an orange self-illuminated disc (mask in alpha).
  const cube = build(S, (u, v) => {
    const e = Math.min(u, 1 - u, v, 1 - v);
    const rim = e < 0.12 ? 0.35 : 0.72;
    const bevel = Math.min(1, e / 0.12);
    const r = Math.hypot(u - 0.5, v - 0.5);
    const disc = r < 0.12 ? 1 : r < 0.16 ? 0 : 0;
    const ring = r > 0.16 && r < 0.2 ? 1 : 0;
    const g = rim * (1 - 0.35 * ring) + 0.02 * (nB(u * 64, v * 64) - 0.5);
    return { h: bevel * 0.5 + (r < 0.2 ? -0.1 : 0), r: disc ? 1 : g, g: disc ? 0.55 : g, b: disc ? 0.2 : g * 1.02, a: disc };
  }, 3);

  return { wall, floor, ceiling, metal, cube };
}

function makeHash(n) {
  let x = Math.sin(n * 127.1 + 311.7) * 43758.5453;
  return x - Math.floor(x);
}
