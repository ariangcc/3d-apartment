// Re-packs public/bake/lightmap-uv.bin.gz (scripts/bake/bake.py) for a smaller download, losslessly: every array in
// it becomes the differences between consecutive values (uv1 per component, the seam vertices' sources, the remapped
// index slots and their new vertices), which gzip packs far better (2.6 → ~1.6 MB). Same offsets, same byte length;
// src/bake/bake.js adds the differences back when lightmap.json says `uvCoding: 'delta'`.
//
// usage: node scripts/bake/pack-uv.mjs   (after every bake.py run that rewrote the UVs; a no-op on a packed file)
import { readFileSync, writeFileSync } from 'node:fs';
import { gunzipSync, gzipSync } from 'node:zlib';

const DIR = new URL('../../public/bake/', import.meta.url).pathname;
const meta = JSON.parse(readFileSync(DIR + 'lightmap.json', 'utf8'));
if (meta.uvCoding === 'delta') { console.log('lightmap-uv.bin.gz: already packed'); process.exit(0); }
const gz = readFileSync(DIR + 'lightmap-uv.bin.gz');
const raw = gunzipSync(gz);
const buf = raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength);

// in place, from the end so each difference reads the original previous value; `stride` interleaved components
function diff(arr, stride) {
  for (let i = arr.length - 1; i >= stride; i--) arr[i] -= arr[i - stride];
}
for (const e of Object.values(meta.meshes)) {
  const nv = e.v * Math.max(1, e.inst || 0) + (e.dup ? e.dup[1] : 0); // as bake.js bakedGeometry: flattened instances + seams
  diff(new Uint16Array(buf, e.uv, nv * 2), 2);
  if (e.dup) {
    diff(new Uint32Array(buf, e.dup[0], e.dup[1]), 1);
    diff(new Uint32Array(buf, e.remap[0], e.remap[1] * 2), 2);
  }
}
const out = gzipSync(Buffer.from(buf), { level: 9 });
writeFileSync(DIR + 'lightmap-uv.bin.gz', out);
meta.uvCoding = 'delta';
writeFileSync(DIR + 'lightmap.json', JSON.stringify(meta, null, 0));
console.log(`lightmap-uv.bin.gz: ${(gz.length / 1e6).toFixed(2)} → ${(out.length / 1e6).toFixed(2)} MB`);
