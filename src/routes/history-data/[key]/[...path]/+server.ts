import type { RequestHandler } from './$types';
import { dev } from '$app/environment';
import { serveObject } from '$lib/server/data/serve';
import { gateEnvOf, historyDataKey, historyOn } from '$lib/server/history-gate';

/**
 * The history page's files, `/history-data/<key>/<path>` from R2 `history/<key>/<path>`
 * (docs/dev/history-page.md, "Serving and the gate"). With the gate off it answers as for a path
 * that does not exist: 404, `no-store`, so the answer is not kept once the gate opens.
 */
const serve: RequestHandler = ({ params, request, platform }) => {
  const on = historyOn(gateEnvOf(platform?.env, dev));
  const key = on ? historyDataKey(params.key, params.path) : null;
  return serveObject(platform?.env?.BUCKET, key, request, params.path);
};

export const GET = serve;
export const HEAD = serve;
