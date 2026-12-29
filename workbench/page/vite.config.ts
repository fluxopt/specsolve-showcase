import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// The build lands inside the Python package, which serves it. In development, `workbench serve` answers /api.
export default defineConfig({
  plugins: [react()],
  build: { outDir: '../src/workbench/page', emptyOutDir: true },
  server: { proxy: { '/api': 'http://localhost:8000' } },
})
