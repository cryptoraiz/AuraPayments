import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import path from 'path'
import fs from 'node:fs'
import { fileURLToPath, pathToFileURL } from 'node:url'

const CONFIG_DIR = path.dirname(fileURLToPath(import.meta.url));

function localCircleWalletPlugin() {
  const localChatPath = path.resolve(CONFIG_DIR, './api/agent/chat.js');

  return {
    name: 'local-circle-wallet-middleware',
    configureServer(server) {
      server.middlewares.use('/api/agent/chat', async (req, res, next) => {
        if ((req.method || 'GET').toUpperCase() === 'OPTIONS') {
          res.statusCode = 200;
          res.end();
          return;
        }
        try {
          const chunks = [];
          for await (const chunk of req) chunks.push(chunk);
          const rawBody = Buffer.concat(chunks).toString('utf8');

          const mtime = fs.statSync(localChatPath).mtimeMs;
          const mod = await import(`${pathToFileURL(localChatPath).href}?t=${mtime}`);
          const hasLlm = Boolean(process.env.OPENAI_API_KEY || process.env.GEMINI_API_KEY);

          let capturedCode = 200;
          let capturedBody = null;
          const mockReq = {
            method: req.method || 'POST',
            headers: req.headers,
            body: rawBody ? JSON.parse(rawBody) : {},
          };
          const mockRes = {
            setHeader(k, v) { if (!res.headersSent) res.setHeader(k, v); },
            status(code) { capturedCode = code; return mockRes; },
            json(body) { capturedBody = body; return mockRes; },
            end() { return mockRes; },
          };

          await mod.handleAgentChat(mockReq, mockRes);

          if (!hasLlm && capturedBody?.engine === 'deterministic_generic') {
            const targetBase = process.env.VITE_API_URL || 'https://www.aurapayments.xyz';
            const upstream = await fetch(`${targetBase}/api/agent/chat`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: rawBody || '{}',
            });
            res.statusCode = upstream.status;
            res.setHeader('Content-Type', 'application/json');
            res.end(await upstream.text());
            return;
          }

          res.statusCode = capturedCode;
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify(capturedBody || {}));
        } catch (err) {
          next(err);
        }
      });

      server.middlewares.use('/api/agent/wallet', async (req, res, next) => {
        try {
          const chunks = [];
          for await (const chunk of req) chunks.push(chunk);
          const rawBody = Buffer.concat(chunks);

          const targetUrl = 'http://127.0.0.1:3001/api/agent/wallet';
          const upstream = await fetch(targetUrl, {
            method: req.method || 'POST',
            headers: {
              'Content-Type': req.headers['content-type'] || 'application/json',
              ...(req.headers.authorization ? { Authorization: req.headers.authorization } : {}),
            },
            body: ['GET', 'HEAD'].includes((req.method || '').toUpperCase()) ? undefined : rawBody,
          });

          res.statusCode = upstream.status;
          upstream.headers.forEach((value, key) => {
            if (!['transfer-encoding', 'content-encoding'].includes(key.toLowerCase())) {
              res.setHeader(key, value);
            }
          });
          const text = await upstream.text();
          res.end(text);
        } catch (err) {
          // Only fall through if local 3001 server is not listening
          if (err?.cause?.code === 'ECONNREFUSED' || String(err?.message || '').includes('ECONNREFUSED')) {
            res.statusCode = 503;
            res.setHeader('Content-Type', 'application/json');
            res.end(JSON.stringify({
              success: false,
              configured: false,
              error: 'Local Circle server (port 3001) is not running. Start via test-circle-local.bat.',
            }));
            return;
          }
          next(err);
        }
      });
    },
  };
}

export default defineConfig({
  plugins: [react(), localCircleWalletPlugin()],
  define: {
    'import.meta.env.VITE_TURNSTILE_SITE_KEY': JSON.stringify(process.env.VITE_TURNSTILE_SITE_KEY || "0x4AAAAAACMO_7n8OQXZuB4g")
  },
  resolve: {
    preserveSymlinks: true,
    alias: {
      '@': path.resolve(CONFIG_DIR, './src'),
    },
  },
  server: {
    port: 3000,
    watch: {
      usePolling: true,
      interval: 1000,
    },
    proxy: {
      '/api': {
        target: process.env.VITE_API_URL || 'https://www.aurapayments.xyz',
        changeOrigin: true,
        secure: true,
      },
    },
  },
})
