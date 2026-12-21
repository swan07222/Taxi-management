import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
export default defineConfig({ base: './', publicDir: '../../shared/assets', plugins: [vue()] })
