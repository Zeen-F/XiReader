import { defineConfig } from 'vite';

const apiPort = Number(process.env.DEV_API_PORT || 4318);
if (!Number.isInteger(apiPort) || apiPort < 1 || apiPort > 65535 || apiPort === 5173) {
  throw new Error('DEV_API_PORT must be an integer from 1 to 65535, different from the UI port 5173.');
}

const enableSourcemap = process.env.PAPERDESK_SOURCEMAP === '1';

export default defineConfig({
  server: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: true,
    proxy: { '/api': `http://127.0.0.1:${apiPort}` },
  },
  build: {
    sourcemap: enableSourcemap,
    chunkSizeWarningLimit: 1500,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (!id.includes('node_modules')) return;
          if (id.includes('/pdfjs-dist/')) return 'pdfjs';
          if (id.includes('/lucide-react/')) return 'lucide';
          if (id.includes('/react/') || id.includes('/react-dom/') || id.includes('/scheduler/')) return 'react-vendor';
        },
      },
    },
  },
  esbuild: { jsx: 'automatic' },
});
