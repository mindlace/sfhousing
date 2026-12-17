/**
 * The history page's gate and its file's key (docs/dev/history-page.md, "Serving and the gate").
 * The page and its files are served only when `HISTORY_PAGE` is "on", or in development (dev,
 * preview, e2e); `wrangler.jsonc` sets "off" in both deployed environments.
 */
import { PUBLISHED } from '$lib/history/published';

export const HISTORY_KEY_RE = /^[0-9a-f]{16}$/;

/** The files a key's folder serves: the page file and its panel buckets, never the report. */
const SERVED_PATH_RE = /^(history\.json|panel\/(0|[1-9]\d{0,3})\.json)$/;

export type GateEnv = { HISTORY_PAGE?: string; ENVIRONMENT?: string; HISTORY_KEY?: string };

/** Whether the page and its files are served. */
export function historyOn(env: { HISTORY_PAGE?: string; ENVIRONMENT?: string }): boolean {
  return env.HISTORY_PAGE === 'on' || env.ENVIRONMENT === 'development';
}

/** The key of the file the page reads: `HISTORY_KEY` in development, else the published one. */
export function historyKey(env: { HISTORY_KEY?: string; ENVIRONMENT?: string }): string {
  if (env.ENVIRONMENT !== 'development' || !env.HISTORY_KEY) return PUBLISHED.key;
  if (!HISTORY_KEY_RE.test(env.HISTORY_KEY))
    throw new Error(`HISTORY_KEY "${env.HISTORY_KEY.slice(0, 32)}" is not 16 lowercase hex`);
  return env.HISTORY_KEY;
}

/** The R2 key of a served file, `history/<key>/<path>`, or null when it is not one. */
export function historyDataKey(key: string, path: string): string | null {
  if (!HISTORY_KEY_RE.test(key) || !SERVED_PATH_RE.test(path)) return null;
  return `history/${key}/${path}`;
}

/**
 * The gate's vars from a platform env, strings only. The vite dev server counts as development,
 * as the root layout counts it, since it reads `wrangler.jsonc`'s production vars.
 */
export function gateEnvOf(env: unknown, viteDev: boolean): GateEnv {
  const out: GateEnv = {};
  if (typeof env === 'object' && env !== null) {
    const vars = env as Record<string, unknown>;
    for (const name of ['HISTORY_PAGE', 'ENVIRONMENT', 'HISTORY_KEY'] as const)
      if (typeof vars[name] === 'string') out[name] = vars[name];
  }
  if (viteDev) out.ENVIRONMENT = 'development';
  return out;
}
