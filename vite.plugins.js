// Vite plugins for this engine and for the projects that use it (`import { noLocal, engineAssets } from '3d-apartment/vite'`).
import { cpSync, createReadStream, existsSync, statSync } from 'node:fs';
import { extname, join, relative, resolve, sep } from 'node:path';

const ENGINE_PUBLIC = resolve(import.meta.dirname, 'public');

// .local/ (private reference photos, plans, caches) is never bundled: fails the build if any emitted file or module
// comes from it
export function noLocal() {
  const bad = (id) => /[\\/]\.local[\\/]/.test(id);
  return {
    name: 'no-local-files',
    apply: 'build',
    load(id) {
      if (bad(id)) this.error(`.local/ is private and must not be bundled: ${id}`);
    },
    generateBundle(_, bundle) {
      for (const [file, chunk] of Object.entries(bundle)) {
        if (bad('/' + file)) this.error(`.local/ file in the bundle: ${file}`);
        for (const m of Object.keys(chunk.modules || {})) if (bad(m)) this.error(`.local/ module in ${file}: ${m}`);
      }
    },
  };
}

const TYPES = {
  '.js': 'text/javascript', '.json': 'application/json', '.wasm': 'application/wasm', '.gz': 'application/gzip',
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp', '.ktx2': 'image/ktx2',
  '.bin': 'application/octet-stream', '.gltf': 'model/gltf+json', '.glb': 'model/gltf-binary', '.md': 'text/markdown',
};

// The engine's public/ files (the KTX2 transcoder, CC0 textures and models) at the same URLs in a project that uses the
// engine: served by the dev server when the project's own public/ lacks them, copied under the project's build output
// (the project's files win). exclude: public paths (relative, '/'-separated; a folder covers what is under it) left out
// of the build output.
export function engineAssets({ outDir = null, exclude = [] } = {}) {
  let out = outDir;
  return {
    name: 'engine-assets',
    configResolved(c) { out ??= resolve(c.root, c.build.outDir); },
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const path = decodeURIComponent((req.url || '').split('?')[0]);
        const file = join(ENGINE_PUBLIC, path);
        if (!file.startsWith(ENGINE_PUBLIC + '/') || !existsSync(file) || !statSync(file).isFile()) return next();
        if (existsSync(join(server.config.publicDir, path))) return next();
        res.setHeader('Content-Type', TYPES[extname(file)] || 'application/octet-stream');
        createReadStream(file).pipe(res);
      });
    },
    closeBundle() {
      if (!existsSync(out)) return;
      cpSync(ENGINE_PUBLIC, out, {
        recursive: true, force: false,
        filter: (src) => {
          const rel = relative(ENGINE_PUBLIC, src).split(sep).join('/');
          return !exclude.some((p) => rel === p || rel.startsWith(p + '/'));
        },
      });
    },
  };
}
