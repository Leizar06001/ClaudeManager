import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// Tauri charge http://localhost:1420 en dev (voir src-tauri/tauri.conf.json).
export default defineConfig({
  plugins: [react()],
  clearScreen: false,
  server: { port: 1420, strictPort: true, host: '127.0.0.1' },
  build: { target: 'es2022', outDir: 'dist', emptyOutDir: true },
})
