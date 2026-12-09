import { defineConfig } from 'vite';

export default defineConfig({
  // Relative base so the static build works from any sub-path (hash router).
  base: './',
  build: {
    target: 'es2022',
    chunkSizeWarningLimit: 1200,
    rollupOptions: {
      output: {
        // Keep three.js in its own long-cached chunk instead of riding along with a core module.
        manualChunks(id) {
          if (id.includes('node_modules/three')) return 'three';
        },
      },
    },
  },
  server: { port: 5173 },
});
