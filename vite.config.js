import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
  // TECH-03：GitHub Pages 的網址是 /Deal-Management/，打包後的檔案路徑要以它開頭。不能改。
  base: '/Deal-Management/',
})
