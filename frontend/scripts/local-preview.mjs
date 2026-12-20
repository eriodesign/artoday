// Serve the built app locally. Never inherit the development server's host policy.
import { preview } from 'vite'

const api = 'http://127.0.0.1:' + process.env.APP_PORT
const server = await preview({
  configFile: false,
  envDir: false,
  preview: {
    host: '127.0.0.1',
    port: Number(process.env.WEB_PORT),
    strictPort: true,
    proxy: {
      '/api': api,
      '/storage': api,
      '/ws': { target: api, ws: true },
    },
  },
})
server.printUrls()
