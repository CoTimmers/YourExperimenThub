import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { defineConfig, searchForWorkspaceRoot } from 'vite'
import react from '@vitejs/plugin-react'

// WSL does not deliver file-change events for Windows drives (/mnt/c/...), so
// the dev server would keep serving stale code there: poll instead.
// VITE_USE_POLLING=1/0 forces it either way.
function wslWindowsDrive(): boolean {
  if (process.platform !== 'linux' || !process.cwd().startsWith('/mnt/')) return false
  try {
    return /microsoft/i.test(readFileSync('/proc/version', 'utf8'))
  } catch {
    return false
  }
}
const usePolling = process.env.VITE_USE_POLLING ? process.env.VITE_USE_POLLING === '1' : wslWindowsDrive()

// Dev server proxies API + media to the backend so the app is same-origin
// (no CORS in dev, mirrors the nginx setup in production).
export default defineConfig({
  plugins: [react()],
  server: {
    watch: usePolling ? { usePolling: true, interval: 1000, binaryInterval: 3000 } : undefined,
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
