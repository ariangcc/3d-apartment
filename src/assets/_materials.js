// Shared physically-based materials for the asset modules (not an asset: helpers only, not registered in index.js).
//
// Every factory takes physical sizes in metres and returns a fresh material (the viewers dispose materials, never
// textures: the textures below are cached and shared). Colour params keep working through tintFor() (the material
// colour is chosen so the textured surface averages out at the requested colour).
//
//   wood(type, { color, w, h, size, grain, seed, … })    'walnut' | 'teak' | 'zebrano' veneers / laminates
//   marble({ tileL, tileW, seed, tint, gloss })          polished emperador-like stone laid as rectangular tiles
//   porcelainTile({ tile, tileH, color, look, … })       glazed porcelain floor / wall tile with real grout relief
//   tileBacksplash({ tile })                             square stone-look ceramic (ambientCG Tiles141)
//   quartz(color, { size })                              polished engineered-quartz counter (fine speckle)
//   paintedWall(color, { repeat, roughness, relief })    smooth matte paint: tone/sheen mottling + a faint paint stipple
//   fabric(kind, color, { w, h, size, seed, sheen })     'linen' | 'upholstery' | 'felt' | 'velvet' | 'knit' | 'quilt'
//   leatherMaps(color, { w, h, size, seed })             scanned faux-leather grain (options to spread into phys())
//   chrome({ color, roughness, envMap, … })              polished chrome with faint smudges in the roughness
//   ceramicGlaze(color, { … })                           vitreous china / enamel: clearcoat with faint smudges
//   glass({ color, opacity, … })                         thin architectural glass
//
// UVs: pass `w`/`h` (the face size in metres) for geometry whose UVs run 0..1 across a face (BoxGeometry, PlaneGeometry,
// RoundedBoxGeometry, see tileRepeat()); omit them for geometry whose UVs are already in metres (boxM / ExtrudeGeometry /
// projectUV): the repeat is then 1 / size. Or pass an explicit `repeat`.
// Anti-tiling: `seed` shifts the texture by a deterministic random offset, so neighbouring objects/faces built from the
// same map never line up (cached per offset; clones share the GPU upload).
//
// Texture files: CC0, public/textures/escritorio/ (see ATTRIBUTION.md there).
import { THREE, std, phys, texture, pbr, tintFor, canvasTexture, textureImage, textureJob, sameSource } from './_kit.js';

const T = 'escritorio/';
export const IMPERFECTIONS = T + 'imperfections008_rough_1k.jpg'; // 0.32 (clean) … 1 (smudge), mean ≈ 0.51

// ---------- small helpers ----------
export function rng(seed) {
  let a = (seed >>> 0) || 1;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const q = (n) => Math.round(n * 1000) / 1000; // quantise so cache keys stay few
function seedOffset(seed) {
  if (seed === undefined || seed === null) return [0, 0];
  const R = rng(Math.round(seed * 7919) + 17);
  return [q(R()), q(R())];
}
// repeat for a face of w × h metres (0..1 UVs) or metric UVs (no w/h); `rot` 90° swaps the axes (see setUvTransform)
function repeatFor({ w, h, size, repeat, rotated = false }) {
  let r = repeat ? (Array.isArray(repeat) ? repeat : [repeat, repeat]) : w !== undefined ? [w / size, (h ?? w) / size] : [1 / size, 1 / size];
  r = r.map((x) => Math.max(0.01, Math.round(x * 100) / 100));
  return rotated ? [r[1], r[0]] : r;
}

// ---------- wood ----------
// grain: the direction of the texture's grain in the image ('u' = horizontal, 'v' = vertical). size: metres per tile.
export const WOODS = {
  // Poly Haven walnut_veneer: dark walnut, cathedral figure (desk tops, side tables, shelves; espresso stain)
  walnut: { map: 'walnut_veneer_diff_1k.jpg', normal: 'walnut_veneer_nor_gl_1k.jpg', rough: 'walnut_veneer_rough_1k.jpg', mean: [0.2559, 0.1429, 0.0824], size: 0.9, grain: 'v' },
  // ambientCG Wood023: golden straight-grain (teak-like quarter-cut laminate), e.g. kitchen cabinets
  teak: { map: 'wood023_color_1k.jpg', normal: 'wood023_nor_gl_1k.jpg', rough: 'wood023_rough_1k.jpg', mean: [0.4082, 0.1614, 0.0329], size: 0.7, grain: 'u' },
  // ambientCG Wood049 (80 cm): ribbed straight grain with real relief, e.g. a textured cabinet panel
  zebrano: { map: 'wood049_color_1k.jpg', normal: 'wood049_nor_gl_1k.jpg', rough: 'wood049_rough_1k.jpg', mean: [0.202, 0.1273, 0.0769], size: 0.8, grain: 'u' },
};

// opts: color (hex, default: the texture's own colour), w/h/size/repeat (see top), grain: the UV axis the grain must
// follow ('u' | 'v'), seed (anti-tiling offset), normalScale, roughness (× the map, whose mean is ~0.9), clearcoat,
// clearcoatRoughness, physical (force MeshPhysicalMaterial), plus any extra material options.
export function wood(type = 'walnut', {
  color, w, h, size, repeat, grain = 'u', seed, normalScale = 0.5, roughness = 0.6, clearcoat = 0, clearcoatRoughness = 0.35,
  physical = false, ...rest
} = {}) {
  const W = WOODS[type] || WOODS.walnut;
  const rotated = W.grain !== grain;
  const rep = repeatFor({ w, h, size: size ?? W.size, repeat, rotated });
  const maps = pbr({ map: T + W.map, normal: T + W.normal, rough: T + W.rough },
    { repeat: rep, offset: seedOffset(seed), rotation: rotated ? Math.PI / 2 : 0, normalScale });
  const col = color ? tintFor(color, W.mean) : '#ffffff';
  const opts = { ...maps, roughness, ...rest };
  return clearcoat > 0 || physical ? phys(col, { ...opts, clearcoat, clearcoatRoughness }) : std(col, opts);
}
export const woodMean = (type) => (WOODS[type] || WOODS.walnut).mean;

// ---------- tile / mosaic compositor ----------
// Builds colour, normal and roughness canvases for a running-bond or stacked grid of tiles, each tile cut from a real
// stone/ceramic photo at a random place and orientation (so no two tiles repeat), with recessed grout joints in the
// normal map and duller joints + smudges in the roughness map. Everything is computed once per distinct option set,
// after the source photos arrive (flat fallback until then); build() only pays for a cache lookup.
const surfaces = new Map();

function imageMean(img) {
  const c = document.createElement('canvas');
  c.width = c.height = 16;
  const g = c.getContext('2d');
  g.drawImage(img, 0, 0, 16, 16);
  const d = g.getImageData(0, 0, 16, 16).data;
  let r = 0, gg = 0, b = 0;
  for (let i = 0; i < d.length; i += 4) { r += d[i]; gg += d[i + 1]; b += d[i + 2]; }
  const n = d.length / 4;
  return [r / n / 255, gg / n / 255, b / n / 255];
}

function heightToNormal(hc, nc, strength) {
  const W = hc.width, H = hc.height;
  const hd = hc.getContext('2d').getImageData(0, 0, W, H).data;
  const g = nc.getContext('2d');
  const out = g.createImageData(W, H);
  const o = out.data;
  const hgt = (x, y) => hd[(((y + H) % H) * W + ((x + W) % W)) * 4] / 255;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const dx = (hgt(x + 1, y) - hgt(x - 1, y)) * strength;
    const dy = (hgt(x, y + 1) - hgt(x, y - 1)) * strength;
    const l = Math.hypot(dx, dy, 1);
    const i = (y * W + x) * 4;
    // OpenGL convention (+y up in tangent space; canvas y runs down, so flip dy)
    o[i] = ((-dx / l) * 0.5 + 0.5) * 255;
    o[i + 1] = ((dy / l) * 0.5 + 0.5) * 255;
    o[i + 2] = ((1 / l) * 0.5 + 0.5) * 255;
    o[i + 3] = 255;
  }
  g.putImageData(out, 0, 0);
}

// opts:
//   sources: texture paths of the photos tiles are cut from; sourceSize: metres one photo covers
//   size: metres one output texture covers (rounded to whole tiles); px: colour canvas size (normal/rough use px / 2)
//   tileW, tileH: nominal tile size (m); bond: row shift as a fraction of a tile (0.5 running bond, 0 stacked)
//   grout (m), groutColor; gray: true → tiles in neutral grey of linear mean `grayMean` (colour comes from a param)
//   contrast (1 = the photo as is), jitter (± per-tile brightness), rough: [lo, hi] tile roughness, groutRough,
//   smudge (0..1 how much the imperfection map dulls the polish), relief (normal strength), fallback colour, seed,
//   detailPx: normal/roughness canvas size (default px / 2); filters: a CSS filter per source (colour grading).
export function tiledSurface(o) {
  const opt = {
    sources: [], sourceSize: 0.6, size: 0.8, px: 1024, tileW: 0.2, tileH: 0.1, bond: 0.5, grout: 0.002, groutColor: '#4a4038',
    gray: false, grayMean: 0.6, contrast: 1, jitter: 0.08, rough: [0.18, 0.28], groutRough: 0.85, smudge: 0.5, relief: 6,
    fallback: '#808080', seed: 1, detailPx: 0, filters: [], ...o,
  };
  const key = JSON.stringify(opt);
  let s = surfaces.get(key);
  if (s) return s;
  const cols = Math.max(1, Math.round(opt.size / opt.tileW));
  let rows = Math.max(1, Math.round(opt.size / opt.tileH));
  if (opt.bond && rows % 2) rows++;
  const size = opt.size;
  const mk = (n, fill) => {
    const c = document.createElement('canvas');
    c.width = c.height = n;
    const g = c.getContext('2d');
    g.fillStyle = fill;
    g.fillRect(0, 0, n, n);
    return c;
  };
  const PX = opt.px, PH = opt.detailPx || PX / 2;
  const roughFill = Math.round(((opt.rough[0] + opt.rough[1]) / 2) * 255);
  const mapC = mk(PX, opt.fallback), normC = mk(PH, 'rgb(128,128,255)'), roughC = mk(PH, `rgb(${roughFill},${roughFill},${roughFill})`);
  const tex = (c, srgb) => {
    const t = new THREE.CanvasTexture(c);
    t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.anisotropy = 8;
    t.userData.shared = true; // cached surface (clones inherit the flag): never disposed by disposeReplaced()
    return t;
  };
  s = { size, cols, rows, base: { map: tex(mapC, true), normalMap: tex(normC, false), roughnessMap: tex(roughC, false) }, variants: new Map(), ready: false };
  surfaces.set(key, s);

  // each tile: rect in [0,1]² (wrapping copies at the right edge), its random draw parameters
  const tiles = [];
  const R = rng(opt.seed * 1013 + 7);
  for (let r = 0; r < rows; r++) {
    const off = r % 2 ? opt.bond / cols : 0;
    for (let c = 0; c < cols; c++) {
      const t = { x: c / cols + off, y: r / rows, w: 1 / cols, h: 1 / rows, src: R(), u: R(), v: R(), flip: R() < 0.5, rot: R() < 0.5, k: (R() * 2 - 1), rough: R() };
      tiles.push(t);
      if (t.x + t.w > 1 + 1e-6) tiles.push({ ...t, x: t.x - 1 });
    }
  }
  const forTile = (g, N, t, fn) => {
    const gp = (opt.grout / size) * N; // grout width in px of this canvas
    const x = t.x * N + gp / 2, y = t.y * N + gp / 2, w = t.w * N - gp, h = t.h * N - gp;
    g.save();
    g.beginPath();
    g.rect(x, y, w, h);
    g.clip();
    fn(x, y, w, h);
    g.restore();
  };

  // drawn once the surface is wanted (textureJob: at once, or when the page's camera is about to show it)
  textureJob(Object.values(s.base), () => Promise.all([...opt.sources.map((p) => textureImage(p)), opt.smudge > 0 ? textureImage(IMPERFECTIONS) : null]).then((imgs) => {
    const imperf = opt.smudge > 0 ? imgs.pop() : null;
    const srcs = imgs.filter(Boolean);
    // ---- colour ----
    const g = mapC.getContext('2d');
    g.fillStyle = opt.groutColor;
    g.fillRect(0, 0, PX, PX);
    if (srcs.length) {
      const means = srcs.map(imageMean);
      for (const t of tiles) forTile(g, PX, t, (x, y, w, h) => {
        const i = Math.floor(t.src * srcs.length), img = srcs[i];
        let m = means[i];
        if (!opt.gray && opt.filters[i]) { // the graded mean, for the contrast pull below
          const c = document.createElement('canvas');
          c.width = c.height = 16;
          const cg = c.getContext('2d');
          cg.filter = opt.filters[i];
          cg.drawImage(img, 0, 0, 16, 16);
          m = imageMean(c);
        }
        const scale = (img.width / opt.sourceSize) / (PX / size); // source px per output px
        const sw = Math.min(img.width, (t.w * PX) * scale), sh = Math.min(img.height, (t.h * PX) * scale);
        const sx = t.u * (img.width - sw), sy = t.v * (img.height - sh);
        if (opt.gray) {
          const L = 0.2126 * m[0] + 0.7152 * m[1] + 0.0722 * m[2];
          const target = Math.pow(opt.grayMean, 1 / 2.2) * (1 + t.k * opt.jitter);
          g.filter = `grayscale(1) brightness(${(0.5 / L).toFixed(3)}) contrast(${opt.contrast.toFixed(3)}) brightness(${(2 * target).toFixed(3)})`;
        } else if (opt.filters[i]) g.filter = opt.filters[i];
        g.translate(x + w / 2, y + h / 2);
        if (t.rot) g.rotate(Math.PI);
        if (t.flip) g.scale(-1, 1);
        g.drawImage(img, sx, sy, sw, sh, -w / 2 - 1, -h / 2 - 1, w + 2, h + 2);
        g.setTransform(1, 0, 0, 1, 0, 0);
        g.filter = 'none';
        if (!opt.gray) {
          if (opt.contrast < 1) { // pull the tile towards its photo's mean colour
            g.globalAlpha = 1 - opt.contrast;
            g.fillStyle = `rgb(${m.map((v) => Math.round(v * 255)).join(',')})`;
            g.fillRect(x, y, w, h);
          }
          g.globalAlpha = Math.abs(t.k) * opt.jitter; // per-tile brightness: stone pieces are never identical
          g.fillStyle = t.k > 0 ? '#fff4e8' : '#000000';
          g.fillRect(x, y, w, h);
          g.globalAlpha = 1;
        }
      });
    }
    // ---- relief: tiles raised, grout recessed, eased edges ----
    const hC = mk(PH, '#000');
    const hg = hC.getContext('2d');
    hg.fillStyle = '#fff';
    for (const t of tiles) forTile(hg, PH, t, (x, y, w, h) => hg.fillRect(x, y, w, h));
    const bl = mk(PH, '#000');
    const bg = bl.getContext('2d');
    bg.filter = `blur(${opt.blur ?? 1}px)`;
    for (const dx of [-PH, 0, PH]) for (const dy of [-PH, 0, PH]) bg.drawImage(hC, dx, dy); // wrap so the blur tiles
    bg.filter = 'none';
    heightToNormal(bl, normC, opt.relief);
    // ---- roughness: per-tile polish, smudges, dull joints ----
    const rg = roughC.getContext('2d');
    const gr = Math.round(opt.groutRough * 255);
    rg.fillStyle = `rgb(${gr},${gr},${gr})`;
    rg.fillRect(0, 0, PH, PH);
    for (const t of tiles) forTile(rg, PH, t, (x, y, w, h) => {
      const v = Math.round((opt.rough[0] + t.rough * (opt.rough[1] - opt.rough[0])) * 255);
      rg.fillStyle = `rgb(${v},${v},${v})`;
      rg.fillRect(x, y, w, h);
      if (imperf) {
        rg.globalCompositeOperation = 'multiply';
        rg.globalAlpha = opt.smudge;
        rg.drawImage(imperf, 0, 0, PH, PH);
        rg.globalAlpha = 1;
        rg.globalCompositeOperation = 'source-over';
      }
    });
    s.ready = true;
    for (const v of [s.base, ...s.variants.values()]) for (const t of Object.values(v)) t.needsUpdate = true;
  }));
  return s;
}

// The surface's textures with a given repeat/offset (clones share the canvases).
function surfaceMaps(s, repeat, offset = [0, 0]) {
  const k = repeat.join(',') + '|' + offset.join(',');
  let v = s.variants.get(k);
  if (v) return v;
  v = {};
  for (const [name, t] of Object.entries(s.base)) {
    const c = sameSource(t.clone(), t);
    c.repeat.set(repeat[0], repeat[1]);
    c.offset.set(offset[0], offset[1]);
    c.needsUpdate = true;
    v[name] = c;
  }
  s.variants.set(k, v);
  return v;
}

// ---------- marble ----------
export const MARBLE_SOURCES = [T + 'marble011_color_1k.jpg', T + 'marble008_color_1k.jpg', T + 'marble011_color_1k.jpg', T + 'marble011_color_1k.jpg'];
// colour grading per source: darker chocolate pieces, a desaturated warm-brown one, and a lighter grey-brown one
const MARBLE_FILTERS = ['brightness(0.95) contrast(1.1)', 'saturate(0.5) brightness(0.88)', 'sepia(0.3) brightness(0.8) contrast(1.1)', 'brightness(1.12)'];
// Polished emperador-like marble laid as rectangular tiles (dark grey-brown and warmer brown pieces, cream veins), e.g. for a
// coffee table or TV console. Metric UVs (projectUV): one texture covers ~0.8 m.
export function marbleTextures({ tileL = 0.2, tileW = 0.1, seed = 7, size = 0.8 } = {}) {
  const s = tiledSurface({
    sources: MARBLE_SOURCES, filters: MARBLE_FILTERS, sourceSize: 0.55, size, px: 1024, tileW: tileL, tileH: tileW, bond: 0.5,
    grout: 0.0015, groutColor: '#2a211c', contrast: 1, jitter: 0.08, rough: [0.1, 0.2], groutRough: 0.5, smudge: 0.45, relief: 1.2, blur: 2,
    fallback: '#4a3c33', seed: 1, detailPx: 1024,
  });
  // one composite per tile size (≈ 16 MB of GPU memory with mips); `seed` picks a different window into it, so pieces
  // of furniture with different seeds still never show the same tiles
  return surfaceMaps(s, [1 / s.size, 1 / s.size], seedOffset(seed));
}
export function marble({ tileL, tileW, seed, tint = '#ffffff', gloss = 1, ...rest } = {}) {
  const m = marbleTextures({ tileL, tileW, seed });
  return phys(tint, {
    ...m, normalScale: new THREE.Vector2(1, 1), roughness: 1, metalness: 0, specularIntensity: 0.5,
    clearcoat: gloss, clearcoatRoughness: 0.06, clearcoatNormalMap: m.normalMap, clearcoatNormalScale: new THREE.Vector2(0.3, 0.3),
    ...rest,
  });
}

// ---------- porcelain / ceramic tile ----------
// look: 'grey' (cool light-grey stone-look porcelain, ambientCG Marble012) or 'beige' (warm cream, Marble014).
// The tiles are neutral grey (linear mean 0.6) and `color` tints them, so colour params keep working.
const LOOKS = { grey: T + 'marble012_color_1k.jpg', beige: T + 'marble014_color_1k.jpg' };
export function porcelainTile({
  tile = 0.6, tileH, color = '#e3ded6', look = 'beige', w, h, repeat, seed = 3, grout = 0.003, groutColor = '#a9a49c',
  contrast = 0.35, roughness = [0.2, 0.32], smudge = 0.5, relief = 5, bond = 0, ...rest
} = {}) {
  const th = tileH ?? tile;
  const n = Math.max(1, Math.round(Math.min(2.4, Math.max(1.2, 4 * tile)) / tile)); // whole tiles per texture, ~1.2-2.4 m
  const s = tiledSurface({
    sources: [LOOKS[look] || LOOKS.beige], sourceSize: 1.2, size: n * tile, px: 1024, tileW: tile, tileH: th, bond, grout,
    groutColor, gray: true, grayMean: 0.6, contrast, jitter: 0.03, rough: roughness, groutRough: 0.9, smudge, relief,
    fallback: '#cbcbcb', seed, detailPx: n * tile > 1.5 ? 1024 : 512,
  });
  const rep = repeatFor({ w, h, size: s.size, repeat });
  const maps = surfaceMaps(s, rep);
  // grout is drawn in its own colour, so tint only partly: keep the mean of tiles at `color`
  return phys(tintFor(color, [0.6, 0.6, 0.6]), {
    ...maps, roughness: 1, specularIntensity: 0.6, clearcoat: 0.25, clearcoatRoughness: 0.1, ...rest,
  });
}

// Square stone-look ceramic (ambientCG Tiles141: 6 × 6 tiles per image) scaled so a tile is `tile` metres.
export function tileBacksplash({ tile = 0.15, color = '#ffffff', w, h, repeat, roughness = 0.5, ...rest } = {}) {
  const rep = repeatFor({ w, h, size: tile * 6, repeat });
  return phys(color === '#ffffff' ? color : tintFor(color, [0.6564, 0.6004, 0.5492]), {
    ...pbr({ map: T + 'tiles141_color_1k.jpg', normal: T + 'tiles141_nor_gl_1k.jpg', rough: T + 'tiles141_rough_1k.jpg' }, { repeat: rep, normalScale: 0.8 }),
    roughness, clearcoat: 0.6, clearcoatRoughness: 0.08, ...rest,
  });
}

// ---------- quartz ----------
const QUARTZ_MEAN = [0.2586, 0.2586, 0.2586]; // terrazzo019s_color_1k.jpg (greyscale, contrast 0.45)
export function quartz(color = '#8d847b', { size = 0.15, w, h, repeat, seed, roughness = 0.32, ...rest } = {}) {
  const rep = repeatFor({ w, h, size, repeat });
  const off = seedOffset(seed);
  return phys(tintFor(color, QUARTZ_MEAN), {
    map: texture(T + 'terrazzo019s_color_1k.jpg', { srgb: true, repeat: rep, offset: off }),
    roughnessMap: texture(IMPERFECTIONS, { repeat: rep.map((r) => q(r / 3)), offset: off }),
    roughness, specularIntensity: 0.6, clearcoat: 0.5, clearcoatRoughness: 0.06, ...rest,
  });
}

// ---------- painted wall ----------
// Smooth painted drywall: no normal map (textured plaster reads wrong for modern drywall). What real paint does show is a very
// soft, large-scale unevenness in tone and sheen (roller laps, touch-ups, light falloff on slightly wavy board):
// colour within ±1.5 % and roughness 0.85-1 × `roughness`, at a 2.4 m period, from a seamless value-noise canvas.
const WALL_PERIOD = 2.4;
let wallMaps = null;
function wallNoise(seed, octaves) {
  const N = 256, out = new Float32Array(N * N);
  const R = rng(seed);
  let total = 0;
  for (const [cells, amp] of octaves) {
    const lat = new Float32Array(cells * cells).map(() => R());
    for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
      const fx = (x / N) * cells, fy = (y / N) * cells;
      const x0 = Math.floor(fx), y0 = Math.floor(fy), tx = fx - x0, ty = fy - y0;
      const sx = tx * tx * (3 - 2 * tx), sy = ty * ty * (3 - 2 * ty);
      const L = (i, j) => lat[((j % cells) * cells) + (i % cells)];
      const a = L(x0, y0) + (L(x0 + 1, y0) - L(x0, y0)) * sx;
      const b = L(x0, y0 + 1) + (L(x0 + 1, y0 + 1) - L(x0, y0 + 1)) * sx;
      out[y * N + x] += (a + (b - a) * sy) * amp;
    }
    total += amp;
  }
  for (let i = 0; i < out.length; i++) out[i] /= total;
  return out;
}
function wallTextures() {
  if (wallMaps) return wallMaps;
  const draw = (vals, lo, hi) => (g, W, H) => {
    const img = g.createImageData(W, H);
    for (let i = 0; i < vals.length; i++) {
      const v = Math.round((lo + (hi - lo) * vals[i]) * 255);
      img.data[i * 4] = img.data[i * 4 + 1] = img.data[i * 4 + 2] = v;
      img.data[i * 4 + 3] = 255;
    }
    g.putImageData(img, 0, 0);
  };
  const tone = wallNoise(5, [[3, 0.5], [6, 0.3], [24, 0.2]]);
  const sheen = wallNoise(9, [[4, 0.5], [12, 0.3], [48, 0.2]]);
  const map = canvasTexture(256, 256, draw(tone, 0.97, 1.0));
  const roughnessMap = canvasTexture(256, 256, draw(sheen, 0.85, 1.0), { srgb: false });
  for (const t of [map, roughnessMap]) { t.wrapS = t.wrapT = THREE.RepeatWrapping; t.userData.shared = true; }
  wallMaps = { map, roughnessMap, mean: Math.pow(0.985, 2.2) };
  return wallMaps;
}
const wallVariants = new Map();
// repeat: as the old wallMat (tiles per UV unit for a 1.2 m tile), or a number of metres per UV unit via `uvMetres`.
// relief: strength of the paint's micro-texture (Poly Haven painted_plaster_wall normal, a 2 m scan of painted
// drywall-like plaster). Kept far below "textured plaster" (walls should read smooth): at 0.1 it only shows as the
// faint roller stipple real paint has when sunlight rakes across it; 0 turns it off.
const WALL_NORMAL = T + 'painted_plaster_wall_nor_gl_1k.jpg', WALL_NORMAL_SIZE = 2.0;
export function paintedWall(color, { repeat = 1, tile = 1.2, roughness = 0.9, relief = 0.1, ...rest } = {}) {
  const base = wallTextures();
  const rr = Array.isArray(repeat) ? repeat : [repeat, repeat];
  const r = rr.map((x) => q((x * tile) / WALL_PERIOD));
  const k = r.join(',');
  let v = wallVariants.get(k);
  if (!v) {
    v = { map: base.map.clone(), roughnessMap: base.roughnessMap.clone() };
    for (const t of Object.values(v)) { t.repeat.set(r[0], r[1]); t.needsUpdate = true; }
    wallVariants.set(k, v);
  }
  const m = base.mean;
  const opts = { ...v, roughness: roughness / 0.925 };
  if (relief > 0) {
    opts.normalMap = texture(WALL_NORMAL, { repeat: rr.map((x) => q((x * tile) / WALL_NORMAL_SIZE)), rotation: 0.37 });
    opts.normalScale = new THREE.Vector2(relief, relief);
  }
  return std(tintFor(color, [m, m, m]), { ...opts, ...rest });
}

// ---------- fabric ----------
// arm: a Poly Haven ARM map (R = ambient occlusion, G = roughness, B = metalness), used as both aoMap and roughnessMap
// (one upload); roughMean is the mean of its G channel, so `roughness` keeps meaning "× a map of mean ~0.9" like the
// older single-channel roughness maps.
export const FABRICS = {
  linen: { map: 'fabric036_color_1k.jpg', normal: 'fabric036_nor_gl_1k.jpg', rough: 'fabric036_rough_1k.jpg', mean: [0.4926, 0.4926, 0.4926], size: 0.16, sheen: 0.55 },
  // Poly Haven rough_linen (27 cm scan, colour in greyscale so the param tints it): slub weave with real relief and
  // occlusion between the yarns, for upholstery seen up close (the NOCKEBY sofa)
  upholstery: { map: 'rough_linen_diff_1k.jpg', normal: 'rough_linen_nor_gl_1k.jpg', arm: 'rough_linen_arm_1k.jpg', roughMean: 0.659, mean: [0.39, 0.39, 0.39], size: 0.27, sheen: 0.5 },
  felt: { normal: 'fabric034_nor_gl_1k.jpg', rough: 'fabric034_rough_1k.jpg', size: 0.25, sheen: 0.3 },
  // Poly Haven velour_velvet (28 cm scan): crushed pile relief + occlusion
  velvet: { normal: 'velour_velvet_nor_gl_1k.jpg', arm: 'velour_velvet_arm_1k.jpg', roughMean: 0.726, size: 0.28, sheen: 1 },
  knit: { normal: 'fabric019_nor_gl_1k.jpg', size: 0.12, sheen: 0.4 },
  quilt: { map: 'fabric048_color_1k.jpg', normal: 'fabric048_nor_gl_1k.jpg', size: 0.5, sheen: 0.3 },
};
// sheen (0..1) and sheenRoughness give the soft grazing-angle highlight of fibres; the sheen colour is a lighter,
// dimmer version of the cloth colour.
export function fabric(kind = 'linen', color = '#e9e3d6', { w, h, size, repeat, seed, normalScale = 0.55, roughness = 1, sheen, sheenRoughness = 0.6, aoMapIntensity = 1, ...rest } = {}) {
  const F = FABRICS[kind] || FABRICS.linen;
  const rep = repeatFor({ w, h, size: size ?? F.size, repeat }).map((r) => Math.round(r * 20) / 20);
  const files = {};
  for (const k of ['map', 'normal', 'rough']) if (F[k]) files[k] = T + F[k];
  const off = seedOffset(seed);
  const maps = pbr(files, { repeat: rep, offset: off, normalScale });
  let rough = roughness;
  if (F.arm) {
    const arm = texture(T + F.arm, { repeat: rep, offset: off });
    Object.assign(maps, { roughnessMap: arm, aoMap: arm, aoMapIntensity });
    rough = Math.min(2, (roughness * 0.9) / F.roughMean);
  }
  const base = new THREE.Color(color);
  return phys(F.mean && F.map ? tintFor(color, F.mean) : color, {
    ...maps,
    roughness: rough,
    sheen: sheen ?? F.sheen,
    sheenRoughness,
    sheenColor: base.clone().lerp(new THREE.Color('#ffffff'), 0.25).multiplyScalar(0.6),
    ...rest,
  });
}

// Faux leather / PU (Poly Haven leather_white, 30 cm scan; colour in greyscale, tinted by `color`): fine pebbled grain
// in the normal map, the scan's own roughness and occlusion (ARM: one texture as aoMap + roughnessMap). Returns material
// options to spread into phys()/std() so callers keep their own sheen/clearcoat: { color, map?, normalMap, normalScale,
// roughnessMap, aoMap }. Multiply your roughness by LEATHER_ROUGH (≈ 0.9 / the map's mean) to keep its meaning.
const LEATHER = { map: 'leather_white_diff_1k.jpg', normal: 'leather_white_nor_gl_1k.jpg', arm: 'leather_white_arm_1k.jpg', mean: [0.2858, 0.2858, 0.2858], size: 0.3 };
export const LEATHER_ROUGH = 0.9 / 0.618;
export function leatherMaps(color, { w, h, size, repeat, seed, normalScale = 0.6, withMap = true } = {}) {
  const rep = repeatFor({ w, h, size: size ?? LEATHER.size, repeat });
  const off = seedOffset(seed);
  const files = { normal: T + LEATHER.normal };
  if (withMap) files.map = T + LEATHER.map;
  const arm = texture(T + LEATHER.arm, { repeat: rep, offset: off });
  return {
    ...pbr(files, { repeat: rep, offset: off, normalScale }),
    roughnessMap: arm,
    aoMap: arm,
    color: withMap ? tintFor(color, LEATHER.mean) : new THREE.Color(color),
  };
}

// ---------- metals, ceramics, glass ----------
// Polished chrome: a near-white mirror metal. The imperfection map (0.32 clean … 1 smudged) scales the roughness, so
// clean areas sit at ~0.7 × `roughness` and fingerprints/water marks at ~2 ×. smudge: false for a perfect mirror.
export function chrome({ color = '#f2f3f4', roughness = 0.07, smudge = true, repeat = 1, ...rest } = {}) {
  const opts = { metalness: 1, roughness, ...rest };
  if (smudge) {
    opts.roughnessMap = texture(IMPERFECTIONS, { repeat });
    opts.roughness = Math.min(1, roughness * 2);
  }
  return phys(color, opts);
}
// Brushed / satin metal (e.g. stainless appliances): anisotropic look faked with a stretched brushed-metal normal.
export function brushedMetal({ color = '#b4b8bc', roughness = 0.32, repeat = [1, 0.25], rotation = 0, normalScale = 0.25, ...rest } = {}) {
  return phys(color, {
    metalness: 1, roughness,
    ...pbr({ normal: T + 'metal009_nor_gl_1k.jpg', rough: T + 'metal009_rough_1k.jpg' }, { repeat, rotation, normalScale }),
    ...rest,
  });
}
// Vitreous china / enamel: a diffuse white body under a hard glaze (clearcoat), with faint smudges in the glaze.
export function ceramicGlaze(color = '#f4f3ef', { roughness = 0.35, clearcoatRoughness = 0.03, smudge = true, repeat = 1, ...rest } = {}) {
  const opts = { roughness, specularIntensity: 0.5, clearcoat: 1, clearcoatRoughness, ...rest };
  if (smudge) {
    opts.clearcoatRoughnessMap = texture(IMPERFECTIONS, { repeat });
    opts.clearcoatRoughness = Math.min(1, clearcoatRoughness * 2.2);
  }
  return phys(color, opts);
}
// Thin architectural glass: almost invisible head-on, reflective at grazing angles (Fresnel via ior/specular).
export function glass({ color = '#c9d6dc', opacity = 0.1, roughness = 0.03, ...rest } = {}) {
  return phys(color, {
    roughness, metalness: 0, ior: 1.5, specularIntensity: 1, transparent: true, opacity, depthWrite: false, side: THREE.DoubleSide,
    ...rest,
  });
}
