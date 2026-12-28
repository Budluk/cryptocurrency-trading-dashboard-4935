import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react-swc";
import path from "path";
import { componentTagger } from "lovable-tagger";

// Política de segurança de conteúdo (CSP) do app. Origens permitidas:
// - 'self': bundle e assets do próprio app;
// - cdn.gpteng.co: script do editor Lovable;
// - s3.tradingview.com / www.tradingview.com / s.tradingview.com: widget de
//   gráfico opcional (tv.js + iframe);
// - *.supabase.co (https + wss): API, edge functions e realtime;
// - api.bybit.com: cotação pública usada na simulação demo;
// - ws://localhost:* / 127.0.0.1:*: HMR do Vite em desenvolvimento.
// Estilos inline são necessários (Tailwind/Radix/Recharts). Em `vite dev` o
// script-src também aceita 'unsafe-inline' por causa do preâmbulo do React
// Refresh e do componentTagger; no build de produção isso NÃO é permitido.
const CSP_PROD = [
  "default-src 'self'",
  "base-uri 'self'",
  "object-src 'none'",
  "form-action 'self'",
  "script-src 'self' https://cdn.gpteng.co https://s3.tradingview.com",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https:",
  "font-src 'self' data:",
  "connect-src 'self' https://*.supabase.co wss://*.supabase.co https://api.bybit.com ws://localhost:* ws://127.0.0.1:*",
  "frame-src https://www.tradingview.com https://s.tradingview.com https://s3.tradingview.com",
  "worker-src 'self' blob:",
  "manifest-src 'self'",
  "media-src 'self' blob:",
].join('; ');

const CSP_DEV = CSP_PROD.replace(
  "script-src 'self' ",
  "script-src 'self' 'unsafe-inline' ",
);

function appCsp(command: string): Plugin {
  return {
    name: 'app-csp',
    transformIndexHtml: {
      order: 'post',
      handler(html) {
        const csp = command === 'serve' ? CSP_DEV : CSP_PROD;
        if (!/<!--\s*app-csp\s*-->/.test(html)) {
          throw new Error('index.html sem o marcador <!-- app-csp --> para injetar a CSP');
        }
        return html.replace(
          /<!--\s*app-csp\s*-->/,
          `<meta http-equiv="Content-Security-Policy" content="${csp}" />`,
        );
      },
    },
  };
}

// https://vitejs.dev/config/
export default defineConfig(({ mode, command }) => ({
  server: {
    host: "::",
    port: 8080,
  },
  plugins: [
    react(),
    appCsp(command),
    mode === 'development' && componentTagger(),
  ].filter(Boolean),
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
    },
  },
  build: {
    // Mantém o bundle inicial abaixo de 500 kB e separa bibliotecas que
    // só são usadas em telas carregadas sob demanda (gráficos, Supabase, UI).
    chunkSizeWarningLimit: 600,
    rollupOptions: {
      output: {
        manualChunks(id) {
          // Helpers gerados pelo Rollup (ex.: interop default) precisam de um
          // chunk próprio; se ficarem em "charts", react-vendor passa a
          // importar de charts e charts importa React de volta (ciclo/TDZ).
          if (id.includes('commonjsHelpers')) return 'vendor-helpers';
          if (!id.includes('node_modules')) return;
          // decimal.js e os helpers do Rollup ficam fora do chunk de gráficos:
          // incluí-los aqui cria uma dependência circular com react-vendor
          // (react-vendor -> charts -> react-vendor) e quebra a inicialização
          // do React em produção ("Cannot access 'P' before initialization").
          if (/[\\/](recharts|d3-|victory)/.test(id)) return 'charts';
          if (id.includes('@supabase')) return 'supabase';
          if (id.includes('@radix-ui') || id.includes('vaul') || id.includes('cmdk')) return 'ui-vendor';
          if (/[\\/](react|react-dom|scheduler)[\\/]/.test(id)) return 'react-vendor';
          if (/[\\/](date-fns|lodash)[\\/]/.test(id)) return 'date-utils';
        },
      },
    },
  },
}));
