/// <reference types="vitest/config" />
import { defineConfig } from 'vite';
import type { Plugin } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';
import { resolve } from 'path';
import { readFileSync, copyFileSync, mkdirSync, existsSync, readdirSync } from 'fs';

const ORT_DIST = resolve(__dirname, 'node_modules/onnxruntime-web/dist');

/**
 * Plugin to handle onnxruntime-web WASM files:
 * - Dev: serves them from node_modules at /ort-*
 * - Build: copies them to dist/
 */
function ortWasmPlugin(): Plugin {
  // Cache file reads for dev (13MB WASM file is expensive to re-read)
  const cache = new Map<string, Buffer>();

  return {
    name: 'ort-wasm',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        if (req.url && /^\/ort-wasm[^/]*\.(wasm|mjs)$/.test(req.url)) {
          const fileName = req.url.slice(1);
          const filePath = resolve(ORT_DIST, fileName);

          if (!existsSync(filePath)) {
            next();
            return;
          }

          let data = cache.get(fileName);
          if (!data) {
            data = readFileSync(filePath);
            cache.set(fileName, data);
          }

          res.setHeader('Content-Type', fileName.endsWith('.wasm') ? 'application/wasm' : 'application/javascript');
          res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
          res.end(data);
        } else {
          next();
        }
      });
    },
    writeBundle(options) {
      // Copy WASM files to dist root for production
      const distDir = options.dir ?? resolve(__dirname, 'dist');
      if (!existsSync(distDir)) return;

      for (const file of readdirSync(ORT_DIST)) {
        if (/^ort-wasm-simd-threaded\.(wasm|mjs)$/.test(file)) {
          copyFileSync(resolve(ORT_DIST, file), resolve(distDir, file));
          console.log(`  copied ${file} to dist/`);
        }
      }
    },
  };
}

export default defineConfig({
  test: {
    include: ['src/**/*.test.ts'],
    environment: 'node',
  },
  plugins: [
    ortWasmPlugin(),
    VitePWA({
      registerType: 'autoUpdate',
      includeAssets: ['favicon.svg', 'robots.txt'],
      manifest: {
        name: 'Paint by Numbers Generator',
        short_name: 'PbN Generator',
        description: 'Генератор раскраски по номерам из любых изображений',
        theme_color: '#1a1a2e',
        background_color: '#1a1a2e',
        display: 'standalone',
        icons: [
          {
            src: 'favicon.svg',
            sizes: 'any',
            type: 'image/svg+xml',
          },
        ],
      },
      workbox: {
        globPatterns: ['**/*.{js,css,html,svg,png,woff2,wasm,mjs}'],
        // Exclude ALL ONNX-runtime assets from precache so users with
        // `useAiSegmentation === false` download ZERO ONNX code at install:
        //   - The ~13 MB WASM blob (`ort-wasm-simd-threaded.{wasm,mjs}`)
        //   - The lazy JS chunk wrapping onnxruntime-web/wasm (`ort.wasm.bundle.min-*.js`)
        //   - The U2-Net model itself (`models/u2netp.onnx`)
        // All of them are fetched on demand via the runtimeCaching rule below
        // the first time the user actually toggles AI segmentation.
        globIgnores: [
          '**/ort-wasm-*',
          '**/ort.wasm.bundle.min-*',
          '**/models/u2netp.*',
          '**/u2netp.*',
        ],
        runtimeCaching: [
          {
            urlPattern: /^https:\/\/fonts\.googleapis\.com\/.*/i,
            handler: 'CacheFirst',
            options: {
              cacheName: 'google-fonts-cache',
              expiration: { maxEntries: 10, maxAgeSeconds: 60 * 60 * 24 * 365 },
              cacheableResponse: { statuses: [0, 200] },
            },
          },
          {
            // Match any URL pointing to ONNX runtime assets — both
            // un-hashed root copies (`/ort-wasm-*.{wasm,mjs}`) and hashed
            // versions under `/assets/`, plus the .onnx model file. The
            // handler caches them aggressively (CacheFirst + 1y TTL) so
            // the second AI run is offline-friendly.
            urlPattern: /\/(?:(?:assets\/)?(?:ort-wasm[^/]+|ort\.wasm\.bundle\.min[^/]+)|models\/u2netp\.onnx)(?:\.(wasm|mjs|js|onnx))?$/,
            handler: 'CacheFirst',
            options: {
              cacheName: 'onnxruntime',
              expiration: { maxEntries: 8, maxAgeSeconds: 60 * 60 * 24 * 365 },
              cacheableResponse: { statuses: [0, 200] },
            },
          },
        ],
      },
    }),
  ],
  server: {
    port: 3000,
    open: true,
  },
  optimizeDeps: {
    exclude: ['onnxruntime-web'],
  },
  resolve: {
    alias: {
      'html2canvas': resolve(__dirname, 'src/stubs/html2canvas-stub.ts'),
    },
  },
  // Emit workers as ES modules so Rollup can code-split dynamic
  // `import()` calls inside them. Default 'iife' would break the lazy
  // ONNX-runtime chunk we now create in `ai-segmentation.ts`.
  worker: {
    format: 'es',
  },
  build: {
    rollupOptions: {
      output: {
        // Make the dynamic-import chunk self-explanatory in build output.
        chunkFileNames: 'assets/[name]-[hash].js',
      },
    },
  },
});
