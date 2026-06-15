import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
  server: {
    port: 80,
    allowedHosts: ['lvh.me', "unmenacing-preharmonious-staci.ngrok-free.dev"]
  }
})
