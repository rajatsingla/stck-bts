import { defineConfig } from 'vite';
import vue from '@vitejs/plugin-vue';

// base './' so the built dist/ works from any folder or static host
export default defineConfig({
  base: './',
  plugins: [vue()],
});
