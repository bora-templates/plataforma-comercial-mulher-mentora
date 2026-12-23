import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import path from 'node:path';

export default defineConfig(({ mode }) => {
  // Em produção o endereço vem de /api/config. Em dev, vale o
  // process.env ou um arquivo .env/.env.local na raiz, para o
  // app já abrir configurado e pular o wizard /setup.
  const fileEnv = loadEnv(mode, process.cwd(), '');
  const supabaseUrl = process.env.SUPABASE_URL ?? fileEnv.SUPABASE_URL ?? '';
  const supabaseAnonKey =
    process.env.SUPABASE_ANON_KEY ?? fileEnv.SUPABASE_ANON_KEY ?? '';

  return {
    plugins: [react(), tailwindcss()],
    define: {
      'import.meta.env.VITE_SUPABASE_URL': JSON.stringify(supabaseUrl),
      'import.meta.env.VITE_SUPABASE_ANON_KEY': JSON.stringify(supabaseAnonKey),
    },
    resolve: {
      alias: {
        '@': path.resolve(__dirname, './src'),
      },
    },
    server: {
      port: 5173,
      // Em dev, as rotas api/*.ts nao existem (rodam no Worker). Aponte
      // VITE_API_PROXY para um servidor que as sirva (ex.: wrangler dev) e o
      // front continua chamando /api/... como em producao.
      ...(process.env.VITE_API_PROXY
        ? { proxy: { '/api': { target: process.env.VITE_API_PROXY, changeOrigin: true } } }
        : {}),
    },
  };
});
