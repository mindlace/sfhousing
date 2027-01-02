import adapter from '@sveltejs/adapter-cloudflare';
import { vitePreprocess } from '@sveltejs/vite-plugin-svelte';

// The browser tests build into a folder of their own (scripts/e2e-workspace.ts).
const { SFH_KIT_DIR, SFH_WRANGLER_CONFIG } = process.env;

/** @type {import('@sveltejs/kit').Config} */
const config = {
  preprocess: vitePreprocess(),
  kit: {
    adapter: adapter(SFH_WRANGLER_CONFIG ? { config: SFH_WRANGLER_CONFIG } : {}),
    ...(SFH_KIT_DIR && { outDir: SFH_KIT_DIR }),
    csp: {
      mode: 'auto',
      directives: {
        'default-src': ['self'],
        'img-src': ['self', 'data:', 'blob:'],
        'style-src': ['self', 'unsafe-inline'],
        'worker-src': ['self', 'blob:'],
        'connect-src': ['self'],
        'font-src': ['self'],
        'object-src': ['none'],
        'base-uri': ['self'],
        'frame-ancestors': ['none']
      }
    }
  }
};

export default config;
