import { cwd } from 'node:process'
import react, { reactCompilerPreset } from '@vitejs/plugin-react'
import babel from '@rolldown/plugin-babel'
import { defineConfig, loadEnv } from 'vite'

// https://vite.dev/config/
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, cwd(), 'VITE_')
  const parkingProxy = {
    '/wook-api': {
      target: env.VITE_WOOK_API_URL || env.VITE_API_URL || 'http://localhost:8080',
      changeOrigin: true,
      rewrite: (path) => path.replace(/^\/wook-api/, ''),
    },
  }

  return {
    plugins: [
      react(),
      babel({ presets: [reactCompilerPreset()] })
    ],
    server: { proxy: parkingProxy },
    preview: { proxy: parkingProxy },
  }
})
