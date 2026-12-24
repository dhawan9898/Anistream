import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { aniCliBridgePlugin } from './aniCliBridgePlugin.ts'

const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'))

function readSiteHost(): string {
  try {
    const cfg = JSON.parse(readFileSync(new URL('./site-config.json', import.meta.url), 'utf8')) as { host?: unknown }
    if (typeof cfg.host === 'string') {
      const u = new URL(cfg.host)
      if (u.protocol === 'https:' && !u.username && !u.password && u.pathname === '/' && !u.search && !u.hash) {
        return u.origin
      }
    }
  } catch {
    // fall back to built-in default
  }
  return 'https://hianime.at'
}

const siteHost = readSiteHost()

// https://vite.dev/config/
export default defineConfig({
  plugins: [react(), aniCliBridgePlugin()],
  define: { __APP_VERSION__: JSON.stringify(process.env.APP_VERSION || pkg.version) },
  build: { chunkSizeWarningLimit: 700 },
  resolve: {
    alias: {
      'streamkit': path.resolve(__dirname, 'streamkit/src')
    }
  },
  server: {
    port: 3000,
    host: '0.0.0.0',
    allowedHosts: true,
    proxy: {
      '/api-hianime': {
        target: siteHost,
        changeOrigin: true,
        // Disable blind redirect following across arbitrary origins; update site-config.json when the host moves.
        followRedirects: false,
        rewrite: (p) => p.replace(/^\/api-hianime/, ''),
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
          'Referer': `${siteHost}/`
        }
      }
    }
  }
})


