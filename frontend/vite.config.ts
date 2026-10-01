import { fileURLToPath } from 'node:url'
import { defineConfig, searchForWorkspaceRoot } from 'vite'
import react from '@vitejs/plugin-react'

// Dev server proxies API + media to the backend so the app is same-origin
// (no CORS in dev, mirrors the nginx setup in production).
export default defineConfig({
  plugins: [react()],
  server: {
    proxy: {
      '/api': 'http://localhost:3001',
      '/media': 'http://localhost:3001',
    },
    fs: {
      // The researcher guide and the export codebook (../docs/*.md, imported
      // with `?raw` by src/pages/GuidePage.tsx) live beside the project.
      allow: [searchForWorkspaceRoot(process.cwd()), fileURLToPath(new URL('../docs', import.meta.url))],
    },
  },
})
