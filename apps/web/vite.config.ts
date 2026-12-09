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
      manifest: {
        name: 'Ichimoku Scanner',
        short_name: 'Ichimoku',
        display: 'standalone',
        background_color: '#000000',
        theme_color: '#000000',
        start_url: '/',
        icons: [],
      },
      workbox: {
        // The service worker must never touch the API: market data is live or it is nothing.
        navigateFallbackDenylist: [/^\/api\//],
        // Push and notification-click handlers for alerts with the browser closed (public/push-sw.js).
        importScripts: ['push-sw.js'],
        runtimeCaching: [],
        globPatterns: ['**/*.{js,css,html,svg,woff2}'],
      },
    }),
  ],
  // API_PROXY=https://<your-site> previews the UI against a deployed API (read-only market data).
  server: { proxy: { '/api': { target: process.env.API_PROXY ?? 'http://localhost:8787', changeOrigin: true, ws: false } } },
  build: { chunkSizeWarningLimit: 200 },
});
