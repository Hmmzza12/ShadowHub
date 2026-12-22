import { fileURLToPath, URL } from 'node:url'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

export default defineConfig(({ mode }) => ({
  plugins: [react(), tailwindcss()],
  // The design preview route (/dev/feedback) is compiled in for development and for test
  // builds made with VITE_DESIGN_PREVIEW=1; release builds fold it away entirely.
  define: {
    __DESIGN_PREVIEW__: JSON.stringify(
      mode === 'development' || process.env.VITE_DESIGN_PREVIEW === '1',
    ),
    // The friends' beta closes the paid Cloud in the page too (src-tauri/src/edition.rs does
    // it in the binary); the local test service is a development and test-build tool only.
    __BETA__: JSON.stringify(process.env.VITE_BETA === '1'),
    __TEST_SERVICE__: JSON.stringify(
      mode === 'development' || process.env.VITE_TEST_SERVICE === '1',
    ),
    // The Cloud address this build uses: built in, never shown or typed. Empty means no Cloud sign-in. A
    // development run, or a build made for one person's testing (scripts/full-test), names the sandbox Worker.
    __CLOUD_ENDPOINT__: JSON.stringify(process.env.VITE_CLOUD_ENDPOINT ?? ''),
  },
  resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
  clearScreen: false,
  server: {
    host: '127.0.0.1',
    port: 1420,
    strictPort: true,
    watch: { ignored: ['**/src-tauri/**', '**/.agents/**', '**/.codex/**'] },
  },
  build: { target: 'chrome111' },
}))
