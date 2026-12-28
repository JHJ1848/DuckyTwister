import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  base: './',
  envDir: false,
  plugins: [react()],
  server: {
    fs: {
      deny: [
        '.env', '.env.*', '*.env', '*.{crt,pem,p12,pfx,key,jks,keystore,mobileprovision}', '**/.git/**',
        '**/private/**', '**/.signing/**', '**/server/data/**', '**/*.sqlite*', '**/artifacts/**', '**/output/**',
      ],
    },
    proxy: {
      '/api': { target: 'http://127.0.0.1:47831' },
      '/ws': { target: 'ws://127.0.0.1:47831', ws: true },
    },
  },
  build: { target: ['es2020', 'safari16', 'chrome100'], modulePreload: false, sourcemap: false },
})
