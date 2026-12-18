import type { RequestHandler } from './$types';
import { serveObject } from '$lib/server/data/serve';
import { historyDataKey } from '$lib/server/history-key';

/**
 * The history page's files, `/history-data/<key>/<path>` from R2 `history/<key>/<path>`
 * (docs/dev/history-page.md, "Serving"). A key or path that is not one of the page's files
 * answers as for a path that does not exist: 404, `no-store`.
 */
const serve: RequestHandler = ({ params, request, platform }) =>
  serveObject(platform?.env?.BUCKET, historyDataKey(params.key, params.path), request, params.path);

export const GET = serve;
export const HEAD = serve;
