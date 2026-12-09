import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { aniCliBridgePlugin } from './aniCliBridgePlugin.ts'

const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'))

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
        target: 'https://hianime.at',
        changeOrigin: true,
        // The site answers from a new address with a redirect now and then; follow it here, or the
        // browser receives the 301 itself and the cross-origin request is blocked.
        followRedirects: true,
        rewrite: (path) => path.replace(/^\/api-hianime/, ''),
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
          'Referer': 'https://hianime.at/'
        }
      }
    }
  }
})


