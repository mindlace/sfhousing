import type { RequestHandler } from './$types';
import { dataKey } from '$lib/server/data/key';
import { serveObject } from '$lib/server/data/serve';

export const GET: RequestHandler = ({ params, request, platform }) =>
  serveObject(platform?.env?.BUCKET, dataKey(params.version, params.path), request, params.path);

export const HEAD: RequestHandler = ({ params, request, platform }) =>
  serveObject(platform?.env?.BUCKET, dataKey(params.version, params.path), request, params.path);

export const OPTIONS: RequestHandler = async () =>
  new Response(null, {
    status: 204,
    headers: {
      'access-control-allow-origin': '*',
      'access-control-allow-methods': 'GET, HEAD, OPTIONS',
      'access-control-allow-headers': 'Range, If-None-Match, If-Match',
      'access-control-max-age': '86400'
    }
  });
