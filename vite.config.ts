import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
// @ts-expect-error local Babel plugin (plain ESM)
import ifgI18n from './i18n-plugin.mjs'

export default defineConfig({
  base: './',
  build: { chunkSizeWarningLimit: 900 },
  plugins: [react({ babel: { plugins: [ifgI18n] } })],
  server: {
    host: '127.0.0.1',
    port: 5178,
    strictPort: false,
    proxy: {
      '/api': { target: 'http://127.0.0.1:8787', changeOrigin: false },
    },
  },
  preview: {
    host: '127.0.0.1',
    port: 5179,
  },
})
