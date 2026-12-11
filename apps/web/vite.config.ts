import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwind from '@tailwindcss/vite';
import { VitePWA } from 'vite-plugin-pwa';

export default defineConfig({
  plugins: [
    react(),
    tailwind(),
    VitePWA({
      registerType: 'autoUpdate',
      // Registered by hand in main.tsx so a new deploy reloads the open page at once.
      injectRegister: false,
      manifest: {
        id: '/',
        name: 'Ichimoku Desk',
        short_name: 'Ichimoku',
        scope: '/',
        orientation: 'portrait-primary',
        categories: ['finance'],
        display: 'standalone',
        background_color: '#000000',
        theme_color: '#000000',
        start_url: '/',
        description: 'Ichimoku swing setups for NSE stocks, live momentum alerts and F&O plays.',
        icons: [
          { src: '/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
          { src: '/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
          { src: '/icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
      },
      workbox: {
        // The service worker must never touch the API: market data is live or it is nothing.
        navigateFallbackDenylist: [/^\/api\//],
        // Push and notification-click handlers for alerts with the browser closed (public/push-sw.js).
        importScripts: ['push-sw.js'],
        runtimeCaching: [],
        skipWaiting: true,
        clientsClaim: true,
        cleanupOutdatedCaches: true,
        globPatterns: ['**/*.{js,css,html,svg,png,woff2}'],
      },
    }),
  ],
  // API_PROXY=https://<your-site> previews the UI against a deployed API (read-only market data).
  server: {
    proxy: {
      '/api': {
        target: process.env.API_PROXY ?? 'http://localhost:8787',
        changeOrigin: true,
        ws: false,
        // Same-site checks compare Origin with the API's host: present the target's origin in local preview.
        configure: (proxy) => proxy.on('proxyReq', (req) => req.getHeader('origin') && req.setHeader('origin', new URL(process.env.API_PROXY ?? 'http://localhost:8787').origin)),
      },
    },
  },
  build: { chunkSizeWarningLimit: 200 },
});
