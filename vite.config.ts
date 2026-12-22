import { defineConfig, loadEnv, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'path';
import { resolveDeployEnv, stripTracking, SANDBOX_ENV_PREFIX } from './scripts/deploy-env.mjs';
import { firebaseEnvGuard, STAGING_ENV_DIR } from './tools/firebase-env-guard.ts';
import { wheelEarlyScript } from './scripts/wheel-early.mjs';
import { productEarlyScript, catalogueEarlyScript, publicFirebaseIds, fontPreloadsNotOnProduct, productChunkPreloads } from './scripts/product-early.mjs';
import { readFileSync } from 'fs';

export default defineConfig(({ mode }) => {
  // `vite --mode staging` (npm run dev:staging) reads env files ONLY from env/staging/ — never the repository root
  // (.env.local, production files). Every other mode keeps Vite's default (the root), unchanged.
  const envDir = mode === 'staging' ? STAGING_ENV_DIR : undefined;
  const viteEnv = loadEnv(mode, path.resolve(__dirname, envDir ?? '.'), 'VITE_');
  const firebaseTarget = viteEnv.VITE_FIREBASE_TARGET;
  // prize wheel build mode, folded at build time so a build without the wheel does not even contain its code
  const wheelMode = viteEnv.VITE_WHEEL_MODE === 'live' || viteEnv.VITE_WHEEL_MODE === 'test' ? viteEnv.VITE_WHEEL_MODE : 'off';

  // 🛡️ Fail-closed deployment guard (see scripts/deploy-env.mjs and src/config/deployEnv.ts)
  const { deployEnv, reason } = resolveDeployEnv(process.env, { firebaseTarget });
  const isLive = deployEnv === 'production';
  console.log(`[deploy-guard] ${deployEnv.toUpperCase()} build (${reason})`);

  const sandboxHtml = (): Plugin => ({
    name: 'deploy-guard-sandbox-html',
    transformIndexHtml: (html) => (isLive ? html : stripTracking(html)),
  });
  // prize wheel: the campaign check starts from the page's first lines, while the app's code still downloads (only a
  // production build — or a local-test build against a LOCAL Worker — with the wheel on; never a sandbox build)
  const wheelEarly = wheelEarlyScript({ wheelMode, deployEnv, workerUrl: viteEnv.VITE_WORKER_URL });
  const wheelEarlyHtml = (): Plugin => ({
    name: 'wheel-early-campaign-check',
    transformIndexHtml: (html) => (wheelEarly ? html.replace('<meta charset="UTF-8" />', `<meta charset="UTF-8" />
    ${wheelEarly}`) : html),
  });
  // an ad / shared link to a product: that product is asked for from the page's first lines too (production builds
  // only; the public project id + web key are read from src/services/firebase.ts exactly like scripts/check-guard.mjs)
  // + the catalogue (any other landing): one plain GET, also from the page's first lines (src/services/catalogueEarly.ts)
  const earlyIds = isLive ? publicFirebaseIds(readFileSync(path.resolve(__dirname, 'src/services/firebase.ts'), 'utf8')) : null;
  const productEarly = isLive
    ? productEarlyScript({ deployEnv, ids: earlyIds }) + catalogueEarlyScript({ deployEnv, ids: earlyIds })
    : '';
  const productEarlyHtml = (): Plugin => ({
    name: 'product-early-read',
    transformIndexHtml: (html) => (productEarly ? html.replace('<meta charset="UTF-8" />', `<meta charset="UTF-8" />
    ${productEarly}`) : html),
  });
  // the first-screen font preloads of index.html: not on a product link (scripts/product-early.mjs). 'post' = on the
  // final html, with Vite's hashed /assets/ addresses (the same files src/fonts.css uses)
  const fontPreloadHtml = (): Plugin => ({
    name: 'font-preload-not-on-product',
    transformIndexHtml: { order: 'post', handler: (html) => fontPreloadsNotOnProduct(html) },
  });

  // a product link: the product page's code chunks asked for from the page's first lines too (production builds only)
  const productChunksHtml = (): Plugin => ({
    name: 'product-chunks-preload',
    transformIndexHtml: {
      order: 'post',
      handler: (html, ctx) => {
        const script = isLive ? productChunkPreloads(ctx.bundle) : '';
        return script ? html.replace('</head>', `    ${script}
  </head>`) : html;
      },
    },
  });

  return {
    base: '/', // ✅ مهم
    ...(envDir ? { envDir } : {}),
    plugins: [
      // Fail-closed: `vite` (dev) only runs against the Firebase Emulator + a demo- project, or (mode staging) the
      // dairsharaf-staging project through the local staging proxy; `vite preview` refuses production bundles;
      // production builds are unchanged (see tools/firebase-env-guard.ts, .env.example, env/staging/).
      firebaseEnvGuard({ root: __dirname, loadEnv }),
      react(),
      sandboxHtml(),
      // both insert right after <meta charset>: the product one first, so the wheel's request stays the page's FIRST
      productEarlyHtml(),
      wheelEarlyHtml(),
      fontPreloadHtml(),
      productChunksHtml(),
    ],
    define: { __DEPLOY_ENV__: JSON.stringify(deployEnv), __WHEEL_MODE__: JSON.stringify(wheelMode) },
    // sandbox: no VITE_* value is exposed to the client bundle (local-test values are validated by firebaseEnvGuard)
    ...(deployEnv === 'sandbox' ? { envPrefix: SANDBOX_ENV_PREFIX } : {}),
    resolve: {
      alias: { '@': path.resolve(__dirname, './src') },
    },
    // Local only: the dev/preview servers listen on 127.0.0.1 (not the LAN) and keep Vite's host check.
    // staging: the file watcher never even looks at .env files of the repository.
    server: { port: 3000, host: '127.0.0.1', strictPort: true, ...(mode === 'staging' ? { watch: { ignored: ['**/.env', '**/.env.*'] } } : {}) },
    preview: { host: '127.0.0.1' },
    build: {
      outDir: 'dist',
      sourcemap: false,
      chunkSizeWarningLimit: 1000, // بدل 500 الافتراضية
      // the fonts (src/fonts.css) are always separate files: inlined as base64 they would sit inside the first CSS file
      // that the page waits for. Everything else keeps Vite's default (inline below 4 KB).
      assetsInlineLimit: (file: string) => (file.endsWith('.woff2') ? false : undefined),
    },
  };
});
