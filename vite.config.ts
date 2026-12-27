/// <reference types="vitest/config" />
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { VitePWA } from 'vite-plugin-pwa'
import { localkeepCourier } from 'localkeep/vite'

// Only names the chunk of the encryption `pqbox-<hash>.js`. The page of localkeep that calls the storage is for sites
// whose policy forbids it: this one has none.
const { name, outputOptions } = localkeepCourier()

export default defineConfig({
  base: '/',
  plugins: [
    react(),
    { name, outputOptions },
    VitePWA({
      // The new version waits until the user takes it, so old and new files never mix.
      registerType: 'prompt',
      includeAssets: ['icon.svg', 'icon-180.png'],
      manifest: {
        name: 'lastdone',
        short_name: 'lastdone',
        description: 'When did I last water the plants? Recurring chores you log in a sentence, with a language model running in your browser.',
        lang: 'en',
        theme_color: '#f6c800',
        background_color: '#fbf7e8',
        display: 'standalone',
        id: '/',
        start_url: '/',
        scope: '/',
        icons: [
          { src: 'icon.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'any' },
          { src: 'icon-maskable.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'maskable' },
        ],
      },
      workbox: {
        // A first visit can use the caches right away, and be offline for the next one.
        clientsClaim: true,
        importScripts: ['notification-click.js'],
        // App shell only: model weights live in WebLLM's own Cache Storage.
        globPatterns: ['**/*.{js,css,html,svg,webmanifest}', '**/*-latin-*.woff2', '**/*-latin-ext-*.woff2'],
        // WebLLM's runtime (~6 MB, main thread and worker) is cached on first use, not on install.
        // So is the encryption of the sync, for whoever sets it up.
        // move.html copies the data of the former address, and search engines read the others: they always come from the network.
        globIgnores: ['**/lib-*.js', '**/worker-*.js', '**/pqbox-*.js', 'notification-click.js', 'move.html', 'about/**'],
        navigateFallbackDenylist: [/^\/move\.html/, /^\/about(\/|$)/, /^\/(robots\.txt|sitemap\.xml|og\.png)$/],
        runtimeCaching: [
          {
            urlPattern: /\/assets\/(lib|worker)-[\w-]+\.js$/,
            handler: 'CacheFirst',
            options: { cacheName: 'lastdone-webllm-runtime', expiration: { maxEntries: 6 } },
          },
          {
            urlPattern: /\/pqbox-[\w-]+\.js$/,
            handler: 'CacheFirst',
            options: { cacheName: 'pqbox' },
          },
        ],
      },
    }),
  ],
  worker: { format: 'es' },
  test: {
    environment: 'node',
    include: ['src/**/*.test.{ts,tsx}'],
  },
})
