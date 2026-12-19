// KTX2 / Basis Universal versions of the app's image textures: `npm run textures:ktx2` (repeatable; files whose
// source and settings did not change are skipped). Dependencies live in scripts/textures/package.json (dev-only, out of
// the app's package.json); the npm script installs them first.
//
// For every source below it writes <name>.ktx2 next to the original and lists it in src/assets/_ktx2.json, the
// manifest the runtime reads (src/assets/_kit.js: texture() and loadTextureFile() load the .ktx2 when the manifest has
// it and the renderer was handed over with setTextureRenderer(); otherwise, or when the .ktx2 fails, the original).
// The originals stay: textureImage() (canvas composites that need pixels), the dev pages and the GLB exporter use them.
//
// Encoding (GPU cost per texel after transcoding: ETC1S → ETC2 / BC7 / BC1 0.5-1 B, UASTC → ASTC / BC7 1 B; RGBA8 is 4):
//   - colour, roughness, single-channel maps: ETC1S (BasisLZ), mipmaps
//   - normal maps and packed AO/rough/metal (ETC1S shares chroma per block: it bleeds between packed channels):
//     UASTC + RDO + zstd, mipmaps
//   - baked lightmaps (public/bake): UASTC without RDO + zstd, no mipmaps (as loaded: bake.js samples level 0 only);
//     banding is not acceptable there. 4096² is over the wasm encoder's 12 Mpx limit: encoded as 2048² tiles whose
//     UASTC blocks are stitched into one level (UASTC blocks are independent without RDO, so it is the same result)
//   - sprite atlases (sharp alpha edges): UASTC without RDO + zstd, mipmaps
// Every image is flipped vertically before encoding: three.js uploads KTX2 data as is (flipY has no effect on
// compressed textures), while the JPG/PNG path flips on upload; pre-flipping keeps every UV mapping identical.
// Sizes that are not powers of two are resampled to one (UVs are 0..1, so nothing moves): block-compressed mip chains
// of odd sizes are not valid on every WebGL implementation.
//
// Flags: --force (re-encode everything), --check (decode each result with three's transcoder and print its PSNR
// against the source), --only <substring>, --root <dir> (another project that uses this engine: its public/ and its
// src/assets/_ktx2.json, which it hands to _kit.js registerKtx2Manifest(); the transcoder in public/basis/ is only
// written for this repo). A ktx2.sources.json at the root adds folders of public/: { "atlas": [dirs of *-atlas.png
// sprite sheets], "photo": [dirs of photos] }.
import { gzipSync } from 'node:zlib';
import { encodeToKTX2 } from 'ktx2-encoder';
import sharp from 'sharp';
import { read, write, KHR_SUPERCOMPRESSION_ZSTD } from 'ktx-parse';
import { zstdCompressSync, constants as zc } from 'node:zlib';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, existsSync, readdirSync, statSync, mkdirSync, copyFileSync, unlinkSync } from 'node:fs';
import { join, relative, resolve, extname } from 'node:path';
import { createRequire } from 'node:module';

const ENGINE = resolve(import.meta.dirname, '../..');
const args = process.argv.slice(2);
const ROOT = args.includes('--root') ? resolve(args[args.indexOf('--root') + 1]) : ENGINE;
const PUB = join(ROOT, 'public');
const MANIFEST = join(ROOT, 'src/assets/_ktx2.json');
const EXTRA = existsSync(join(ROOT, 'ktx2.sources.json')) ? JSON.parse(readFileSync(join(ROOT, 'ktx2.sources.json'), 'utf8')) : {};
const PHOTO_DIRS = EXTRA.photo || [];
const FORCE = args.includes('--force');
const CHECK = args.includes('--check');
const ONLY = args.includes('--only') ? args[args.indexOf('--only') + 1] : null;

// 1K versions of 2K maps the camera never gets close to (made once from the 2K file, then encoded like the others)
const DOWNSIZE = [
  ['textures/escritorio/wood_floor_diff_2k.jpg', 'textures/escritorio/wood_floor_diff_1k.jpg', 1024],
  ['textures/escritorio/walnut_veneer_diff_2k.jpg', 'textures/escritorio/walnut_veneer_diff_1k.jpg', 1024],
  ['textures/escritorio/walnut_veneer_nor_gl_2k.jpg', 'textures/escritorio/walnut_veneer_nor_gl_1k.jpg', 1024],
];

// sources (paths relative to public/)
function walk(dir, re) {
  const out = [];
  const abs = join(PUB, dir);
  if (!existsSync(abs)) return out;
  for (const f of readdirSync(abs)) {
    const p = join(abs, f);
    if (statSync(p).isDirectory()) out.push(...walk(join(dir, f), re));
    else if (re.test(f)) out.push(join(dir, f).split('\\').join('/'));
  }
  return out;
}
const SOURCES = [
  ...walk('textures', /\.(jpe?g|png)$/i),
  // the baked lightmaps stay JPG: as UASTC they were ~4× the download (night 1.8 → 7.1 MB) for 48 MB of GPU memory,
  // and the first load's download weighs more (measured: +0.7 s at 50 Mbps). BAKE_KTX2=1 encodes them anyway.
  ...(process.env.BAKE_KTX2 ? ['day.jpg', 'night.jpg', 'day-2k.jpg', 'night-2k.jpg', 'screens.jpg'].map((f) => 'bake/' + f).filter((p) => existsSync(join(PUB, p))) : []),
  ...(EXTRA.atlas || []).flatMap((d) => walk(d, /-atlas\.png$/i)),
  ...PHOTO_DIRS.flatMap((d) => walk(d, /\.(jpe?g|png|webp)$/i)),
];

// encoding profile of a file
function profile(p) {
  const name = p.split('/').pop();
  if (p.startsWith('bake/')) return { kind: 'lightmap', uastc: true, rdo: 0, mips: false, srgb: false, pot: false };
  if (/-atlas\.png$/.test(name)) return { kind: 'atlas', uastc: true, rdo: 0, mips: true, srgb: true };
  // normal maps: ETC1S with the normal-map flag (1.29° mean angle error vs 0.87° for UASTC, invisible on these
  // surfaces) at about a fifth of UASTC's download
  if (/_(nor|nrm)/.test(name)) return { kind: 'normal', uastc: false, q: 255, mips: true, srgb: false, normal: true };
  if (/_arm/.test(name)) return { kind: 'arm', uastc: true, rdo: 1, mips: true, srgb: false };
  if (/\.png$/.test(name)) return { kind: 'alpha', uastc: true, rdo: 1, mips: true, srgb: true };
  // photos: ETC1S at full quality (UASTC was 6-15× the size of small WebPs for no visible gain)
  if (PHOTO_DIRS.some((d) => p.startsWith(d + '/'))) return { kind: 'photo', uastc: false, q: 255, mips: true, srgb: true };
  if (/_(diff|color|col)\b|_(diff|color|col)_|leaves/.test(name)) return { kind: 'colour', uastc: false, q: 255, mips: true, srgb: true };
  return { kind: 'data', uastc: false, q: 255, mips: true, srgb: false };
}

const pot = (n) => {
  const lo = 2 ** Math.floor(Math.log2(n)), hi = lo * 2;
  if (lo === n) return n;
  // the nearer power of two, but never shrink by more than 12 %
  return n - lo <= hi - n && lo >= n * 0.88 ? lo : hi;
};

async function raster(buf, w, h) {
  let img = sharp(buf).flip().ensureAlpha();
  const m = await sharp(buf).metadata();
  if (m.width !== w || m.height !== h) img = img.resize(w, h, { fit: 'fill', kernel: 'lanczos3' });
  const { data, info } = await img.raw().toBuffer({ resolveWithObject: true });
  return { data: new Uint8Array(data.buffer, data.byteOffset, data.length), width: info.width, height: info.height };
}

function encOptions(pr) {
  const o = {
    generateMipmap: pr.mips, isPerceptual: pr.srgb, isSetKTX2SRGBTransferFunc: pr.srgb, isNormalMap: !!pr.normal,
  };
  if (pr.uastc) Object.assign(o, { isUASTC: true, uastcLDRQualityLevel: 2, enableRDO: pr.rdo > 0, rdoQualityLevel: pr.rdo || 1, needSupercompression: true });
  else Object.assign(o, { isUASTC: false, qualityLevel: pr.q, compressionLevel: 2 });
  return o;
}

const MAX_TEXELS = 12 * 1024 * 1024;
async function encode(img, pr) {
  const opts = encOptions(pr);
  if (img.width * img.height <= MAX_TEXELS) {
    return encodeToKTX2(new Uint8Array(1), { ...opts, imageDecoder: async () => img });
  }
  // stitched UASTC tiles (no mips, no RDO)
  if (!pr.uastc || pr.mips || pr.rdo) throw new Error('large images: only UASTC without mips / RDO can be tiled');
  const T = 2048, W = img.width, H = img.height;
  if (W % T || H % T) throw new Error(`tiling needs multiples of ${T}: ${W}x${H}`);
  const BW = W / 4, TB = T / 4, BLOCK = 16;
  const out = new Uint8Array(BW * (H / 4) * BLOCK);
  let first = null;
  for (let ty = 0; ty < H / T; ty++) for (let tx = 0; tx < W / T; tx++) {
    const tile = new Uint8Array(T * T * 4);
    for (let y = 0; y < T; y++) tile.set(img.data.subarray(((ty * T + y) * W + tx * T) * 4, ((ty * T + y) * W + tx * T + T) * 4), y * T * 4);
    const k = await encodeToKTX2(new Uint8Array(1), { ...opts, needSupercompression: false, imageDecoder: async () => ({ data: tile, width: T, height: T }) });
    const c = read(k);
    const lv = c.levels[0].levelData;
    if (lv.length !== TB * TB * BLOCK) throw new Error('unexpected UASTC level size ' + lv.length);
    for (let by = 0; by < TB; by++) out.set(lv.subarray(by * TB * BLOCK, (by + 1) * TB * BLOCK), ((ty * TB + by) * BW + tx * TB) * BLOCK);
    first ??= c;
  }
  first.pixelWidth = W;
  first.pixelHeight = H;
  first.supercompressionScheme = KHR_SUPERCOMPRESSION_ZSTD;
  first.levels = [{ levelData: new Uint8Array(zstdCompressSync(out, { params: { [zc.ZSTD_c_compressionLevel]: 19 } })), uncompressedByteLength: out.length }];
  return write(first);
}

// --check: three's own transcoder, to RGBA
let transcoder = null;
async function decodeKTX2(bytes) {
  if (!transcoder) {
    const B = join(ROOT, 'node_modules/three/examples/jsm/libs/basis/');
    const mod = {};
    new Function('module', 'exports', 'require', '__dirname', readFileSync(B + 'basis_transcoder.js', 'utf8') + '\nmodule.exports = BASIS;')(mod, {}, createRequire(import.meta.url), B);
    transcoder = await mod.exports({ wasmBinary: readFileSync(B + 'basis_transcoder.wasm') });
    transcoder.initializeBasis();
  }
  const f = new transcoder.KTX2File(new Uint8Array(bytes));
  f.startTranscoding();
  const dst = new Uint8Array(f.getImageTranscodedSizeInBytes(0, 0, 0, 13));
  f.transcodeImage(dst, 0, 0, 0, 13, 0, -1, -1);
  f.close(); f.delete();
  return dst;
}
function psnr(a, b, n) {
  let se = 0;
  for (let i = 0; i < n; i++) for (let c = 0; c < 3; c++) { const e = a[i * 4 + c] - b[i * 4 + c]; se += e * e; }
  return se ? 10 * Math.log10((255 * 255) / (se / (n * 3))) : Infinity;
}

// ---- the runtime transcoder (public/basis/): three's Basis transcoder (wasm), and the worker KTX2Loader would
// otherwise build as a blob: URL (constants + basis_transcoder.js + its worker function), as a static file. A blob
// worker inherits the page's CSP, and the transcoder's embind glue needs 'unsafe-eval' (new Function) besides
// 'wasm-unsafe-eval'; a same-origin worker URL gets its own CSP from public/_headers (/basis/*), so the page keeps a
// strict script-src. src/assets/_kit.js loads it (KTX2Loader with init() replaced). Regenerated on every run: it must
// match the installed three.js. Only for this repo (a --root project serves the engine's public/basis/).
if (ROOT === ENGINE) {
  const { KTX2Loader } = await import(join(ROOT, 'node_modules/three/examples/jsm/loaders/KTX2Loader.js'));
  const LIB = join(ROOT, 'node_modules/three/examples/jsm/libs/basis/');
  const fn = KTX2Loader.BasisWorker.toString();
  const body = [
    '/* generated by scripts/textures/ktx2.mjs from three.js KTX2Loader (same body as its blob worker) */',
    '/* constants */',
    'let _EngineFormat = ' + JSON.stringify(KTX2Loader.EngineFormat),
    'let _TranscoderFormat = ' + JSON.stringify(KTX2Loader.TranscoderFormat),
    'let _BasisFormat = ' + JSON.stringify(KTX2Loader.BasisFormat),
    '/* basis_transcoder.js */',
    readFileSync(LIB + 'basis_transcoder.js', 'utf8'),
    '/* worker */',
    fn.substring(fn.indexOf('{') + 1, fn.lastIndexOf('}')),
  ].join('\n');
  mkdirSync(join(PUB, 'basis'), { recursive: true });
  writeFileSync(join(PUB, 'basis/ktx2-worker.js'), body);
  copyFileSync(LIB + 'basis_transcoder.wasm', join(PUB, 'basis/basis_transcoder.wasm'));
  // and gzipped: what src/assets/_kit.js downloads (527 → ~245 KB; a host may not compress application/wasm itself)
  writeFileSync(join(PUB, 'basis/basis_transcoder.wasm.gz'), gzipSync(readFileSync(LIB + 'basis_transcoder.wasm'), { level: 9 }));
  if (existsSync(join(PUB, 'basis/basis_transcoder.js'))) unlinkSync(join(PUB, 'basis/basis_transcoder.js')); // inside the worker now
  console.log('public/basis: ktx2-worker.js, basis_transcoder.wasm (+ .gz)');
}

// ---- run ----
for (const [from, to, size] of DOWNSIZE) {
  if (existsSync(join(PUB, to)) || !existsSync(join(PUB, from))) continue;
  await sharp(join(PUB, from)).resize(size, size, { kernel: 'lanczos3' }).jpeg({ quality: 92, mozjpeg: true }).toFile(join(PUB, to));
  console.log('made', to);
}
const sources = [...new Set([...SOURCES, ...DOWNSIZE.map((d) => d[1]).filter((p) => existsSync(join(PUB, p)))])].sort();
const old = existsSync(MANIFEST) ? JSON.parse(readFileSync(MANIFEST, 'utf8')) : { files: {} };
const files = {};
let tot = { src: 0, ktx: 0, gpuRGBA: 0, gpuKTX: 0 };
const MB = (b) => (b / 1048576).toFixed(1) + ' MB';
for (const p of sources) {
  const abs = join(PUB, p);
  const out = p.slice(0, -extname(p).length) + '.ktx2';
  const pr = profile(p);
  const buf = readFileSync(abs);
  const meta = await sharp(buf).metadata();
  const W = pr.pot === false ? meta.width : pot(meta.width), H = pr.pot === false ? meta.height : pot(meta.height);
  const hash = createHash('sha1').update(buf).update(JSON.stringify([pr, W, H])).digest('hex').slice(0, 12);
  const prev = old.files?.[p];
  if (ONLY && !p.includes(ONLY)) { if (prev && existsSync(join(PUB, out))) files[p] = prev; continue; }
  let bytes;
  const skip = !FORCE && prev?.hash === hash && existsSync(join(PUB, out));
  const t0 = Date.now();
  if (skip) bytes = readFileSync(join(PUB, out));
  else {
    const img = await raster(buf, W, H);
    bytes = await encode(img, pr);
    writeFileSync(join(PUB, out), bytes);
    if (CHECK) {
      const dec = await decodeKTX2(bytes);
      pr.psnr = +psnr(dec, img.data, W * H).toFixed(1);
    }
  }
  const mip = pr.mips ? 4 / 3 : 1;
  const bpt = pr.uastc ? 1 : 0.75; // ETC1S: ETC2 RGB (0.5) on Apple / Android, BC7 (1) on desktop
  tot.src += buf.length; tot.ktx += bytes.length; tot.gpuRGBA += meta.width * meta.height * 4 * mip; tot.gpuKTX += W * H * bpt * mip;
  files[p] = { ktx2: out, w: W, h: H, kind: pr.kind, mode: pr.uastc ? 'uastc' : 'etc1s', mips: pr.mips, bytes: bytes.length, hash };
  console.log(`${skip ? 'skip' : 'done'} ${p.padEnd(56)} ${meta.width}x${meta.height}→${W}x${H} ${pr.kind.padEnd(8)} ${(buf.length / 1024).toFixed(0).padStart(5)}K → ${(bytes.length / 1024).toFixed(0).padStart(5)}K${pr.psnr ? ' ' + pr.psnr + ' dB' : ''}${skip ? '' : ` (${((Date.now() - t0) / 1000).toFixed(1)} s)`}`);
}
// a tiny UASTC texture the runtime transcodes first (src/assets/_kit.js): if the worker cannot start (e.g. a CSP that
// blocks its wasm) it never answers, so a probe with a timeout is what turns KTX2 off instead of textures waiting forever
const probe = await encodeToKTX2(new Uint8Array(1), { isUASTC: true, uastcLDRQualityLevel: 0, generateMipmap: false, needSupercompression: true,
  imageDecoder: async () => ({ data: new Uint8Array(4 * 4 * 4).fill(128), width: 4, height: 4 }) });
writeFileSync(MANIFEST, JSON.stringify({ note: 'generated by scripts/textures/ktx2.mjs (npm run textures:ktx2): public paths that have a .ktx2', probe: Buffer.from(probe).toString('base64'), files }, null, 1) + '\n');
console.log(`\n${Object.keys(files).length} files: download ${MB(tot.src)} → ${MB(tot.ktx)}; GPU (all loaded) ~${MB(tot.gpuRGBA)} → ~${MB(tot.gpuKTX)}`);
console.log('manifest:', relative(ROOT, MANIFEST));
