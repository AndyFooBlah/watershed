import { defineConfig } from 'vite';

// Relative base so the built page works from any path (artifact, file server).
export default defineConfig({ base: './', build: { chunkSizeWarningLimit: 2000 } });
