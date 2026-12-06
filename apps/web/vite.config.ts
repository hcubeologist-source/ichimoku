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
        runtimeCaching: [],
        globPatterns: ['**/*.{js,css,html,svg,woff2}'],
      },
    }),
  ],
  server: { proxy: { '/api': 'http://localhost:8787' } },
  build: { chunkSizeWarningLimit: 200 },
});
