import { defineConfig } from 'vite';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = fileURLToPath(new URL('.', import.meta.url));
const rootDir = resolve(__dirname, '..');

export default defineConfig({
  root: __dirname,
  base: '/',
  resolve: {
    alias: {
      '@natal/contract/fixtures/births.json': resolve(rootDir, 'packages/contract/fixtures/births.json'),
      '@natal/contract': resolve(rootDir, 'packages/contract/index.js'),
      '@natal/editorial/corpus.json': resolve(rootDir, 'packages/editorial/dist/corpus.json'),
      '@natal/editorial/corpus': resolve(rootDir, 'packages/editorial/dist/corpus.js'),
      '@natal/editorial/resolve': resolve(rootDir, 'packages/editorial/resolve.js'),
      '@natal/editorial': resolve(rootDir, 'packages/editorial/index.js'),
      '@natal/plates/bodygraph': resolve(rootDir, 'packages/plates/bodygraph.js'),
      '@natal/plates/wheel': resolve(rootDir, 'packages/plates/wheel.js'),
      '@natal/plates/vedic': resolve(rootDir, 'packages/plates/vedic.js'),
      '@natal/plates/places': resolve(rootDir, 'packages/plates/places.js'),
      '@natal/plates/genekeys': resolve(rootDir, 'packages/plates/genekeys.js'),
      '@natal/plates/png': resolve(rootDir, 'packages/plates/png.js'),
      '@natal/plates/tokens': resolve(rootDir, 'packages/plates/tokens.js'),
      '@natal/plates': resolve(rootDir, 'packages/plates/index.js')
    }
  },
  server: {
    port: 5174,
    strictPort: true,
    proxy: {
      '/api': 'http://localhost:8787',
      '/auth': 'http://localhost:8787',
      '/authorize': 'http://localhost:8787',
      '/oauth': 'http://localhost:8787',
      '/mcp': 'http://localhost:8787',
      '/digest': 'http://localhost:8787',
      '/editorial': 'http://localhost:8787',
      '/llms.txt': 'http://localhost:8787',
      '/chart.json': 'http://localhost:8787',
      '/chart.md': 'http://localhost:8787',
      '/timing.json': 'http://localhost:8787',
      '/timing.md': 'http://localhost:8787',
      '/bond.json': 'http://localhost:8787',
      '/bond.md': 'http://localhost:8787',
      '/og': 'http://localhost:8787'
    }
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    sourcemap: false,
    target: 'es2022',
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('packages/editorial/dist/corpus')) return 'editorial-corpus';
          if (id.includes('natalengine')) return 'natalengine';
          if (id.includes('packages/plates')) return 'plates';
          if (id.includes('packages/contract')) return 'contract';
          return undefined;
        }
      }
    }
  }
});
