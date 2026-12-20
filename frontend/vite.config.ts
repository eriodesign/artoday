import path from 'node:path'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// Backend Webman binds to APP_PORT (default 8787 in repo .env, 8788 in this
// dev box). Keep proxy in sync with backend .env — see CLAUDE.md note.
const BACKEND = process.env.VITE_PROXY_BACKEND ?? 'http://127.0.0.1:8788'

export default defineConfig({
  plugins: [react()],
  optimizeDeps: { exclude: ['pdfjs-dist'] },
  resolve: {
    // Dialog, Select and Popover must share one focus / dismissal stack. Nested
    // versions otherwise refocus each other when a select opens after text input.
    dedupe: ['@radix-ui/react-focus-scope', '@radix-ui/react-dismissable-layer'],
    alias: { '@': path.resolve(__dirname, './src') },
  },
  build: {
    rollupOptions: {
      output: {
        // Move all styles (including lazy chunks) off the former immutable URLs.
        assetFileNames: asset => asset.names.some(name => name.endsWith('.css'))
          ? 'assets/styles/[name]-[hash][extname]'
          : 'assets/[name]-[hash][extname]',
        manualChunks: {
          react: ['react', 'react-dom', 'react-dom/client', 'react-router-dom'],
          flow: ['@xyflow/react'],
          radix: ['@radix-ui/react-dialog', '@radix-ui/react-dropdown-menu', '@radix-ui/react-popover', '@radix-ui/react-select', '@radix-ui/react-tabs', '@radix-ui/react-tooltip'],
          icons: ['lucide-react'],
          command: ['cmdk'],
          state: ['zustand', '@tanstack/react-query', 'axios'],
        },
      },
    },
  },
  server: {
    port: 5173,
    allowedHosts: true,
    proxy: {
      '/api':     { target: BACKEND, changeOrigin: true },
      '/storage': { target: BACKEND, changeOrigin: true },
      '/ws':      { target: BACKEND, ws: true, changeOrigin: true },
    },
  },
})
