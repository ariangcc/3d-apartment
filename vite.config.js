// Production build for the engine's pages (multi-page app). `npm run build` → dist/, `npm run preview` serves it.
// - Explicit allow-list of pages (PAGES; a missing file is skipped).
// - three.js (+ addons) in its own long-cached vendor chunk; lil-gui in another (debug panels only).
// - Hashed file names under assets/ (public/ files keep their paths: they are fetched by URL at runtime).
// - .local/ (private reference photos, caches) is never bundled (vite.plugins.js noLocal).
import { defineConfig } from 'vite';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { noLocal } from './vite.plugins.js';

const ROOT = import.meta.dirname;
const PAGES = ['index', 'darkroom', 'portal', 'estilo'];

function pageInputs() {
  const input = {};
  for (const name of PAGES) {
    const file = resolve(ROOT, `${name}.html`);
    if (existsSync(file)) input[name] = file;
  }
  return input;
}

export default defineConfig({
  plugins: [noLocal()],
  server: { fs: { deny: ['.env', '.env.*', '*.{crt,pem}'] } },
  build: {
    target: 'es2022', // top-level await in the page scripts
    outDir: 'dist',
    emptyOutDir: true,
    sourcemap: false,
    assetsInlineLimit: 4096,
    chunkSizeWarningLimit: 900,
    reportCompressedSize: true,
    rolldownOptions: {
      input: pageInputs(),
      output: {
        entryFileNames: 'assets/[name]-[hash].js',
        chunkFileNames: 'assets/[name]-[hash].js',
        assetFileNames: 'assets/[name]-[hash][extname]',
        codeSplitting: {
          groups: [
            { name: 'three', test: /[\\/]node_modules[\\/]three[\\/]/, priority: 20 },
            { name: 'lil-gui', test: /[\\/]node_modules[\\/]lil-gui[\\/]/, priority: 10 },
            // the asset registry is loaded whole (src/assets/index.js): one chunk instead of many tiny requests
            { name: 'assets', test: /[\\/]src[\\/]assets[\\/]/, priority: 5 },
          ],
        },
      },
    },
  },
});
