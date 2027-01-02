import adapter from '@sveltejs/adapter-cloudflare';
import { vitePreprocess } from '@sveltejs/vite-plugin-svelte';

// The browser tests build into a folder of their own (scripts/e2e-workspace.ts), and the type check
// has one (tsconfig.check.json).
const { SFH_KIT_DIR, SFH_WRANGLER_CONFIG, VITEST } = process.env;

/**
 * SvelteKit deletes some of its generated files and writes them again whenever it starts, so two
 * test runs that start together would each find files of the other's missing: signoff runs the
 * projects side by side, and each set of projects has a folder.
 */
const vitestDir = () => {
  const projects = process.argv.filter((_, i, args) => args[i - 1] === '--project');
  return `.wrangler/vitest/${projects.join('+') || 'all'}`;
};
const outDir = SFH_KIT_DIR ?? (VITEST ? vitestDir() : undefined);

/** @type {import('@sveltejs/kit').Config} */
const config = {
  preprocess: vitePreprocess(),
  kit: {
    adapter: adapter(SFH_WRANGLER_CONFIG ? { config: SFH_WRANGLER_CONFIG } : {}),
    ...(outDir && { outDir }),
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
