import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeR2Bucket } from '$lib/server/test/fake-r2';
import { GET, HEAD } from './+server';

// The deployed worker is never the vite dev server.
vi.mock('$app/environment', () => ({ dev: false }));

const KEY = '0123456789abcdef';
const IMMUTABLE = 'public, max-age=31536000, immutable';
const ON = { ENVIRONMENT: 'production', HISTORY_PAGE: 'on' };
let bucket: FakeR2Bucket;

function call(
  method: 'GET' | 'HEAD',
  key: string,
  path: string,
  vars: Record<string, string> = ON,
  withBucket = true
) {
  const request = new Request(`https://x.test/history-data/${key}/${path}`, { method });
  const handler = method === 'HEAD' ? HEAD : GET;
  const env = withBucket ? { ...vars, BUCKET: bucket } : vars;
  return handler({ params: { key, path }, request, platform: { env } } as never);
}

beforeEach(() => {
  bucket = new FakeR2Bucket();
  bucket.put(`history/${KEY}/history.json`, '{"record":1}');
  bucket.put(`history/${KEY}/panel/3.json`, '{"p":[]}');
  bucket.put(`history/${KEY}/report.md`, '# report');
});

describe('GET /history-data/<key>/*', () => {
  it('serves history.json under its key with immutable caching', async () => {
    const res = await call('GET', KEY, 'history.json');
    expect(res.status).toBe(200);
    expect(await res.text()).toBe('{"record":1}');
    expect(res.headers.get('cache-control')).toBe(IMMUTABLE);
    expect(res.headers.get('content-type')).toBe('application/json');
    expect(res.headers.get('etag')).toBe('"etag1"');
    expect(bucket.calls).toEqual([{ method: 'get', key: `history/${KEY}/history.json` }]);

    const panel = await call('GET', KEY, 'panel/3.json');
    expect(panel.status).toBe(200);
    expect(await panel.text()).toBe('{"p":[]}');

    const head = await call('HEAD', KEY, 'history.json');
    expect(head.status).toBe(200);
    expect(head.headers.get('content-length')).toBe('12');
    expect(head.headers.get('cache-control')).toBe(IMMUTABLE);
  });

  it('serves under development with the var off', async () => {
    const res = await call('GET', KEY, 'history.json', {
      ENVIRONMENT: 'development',
      HISTORY_PAGE: 'off'
    });
    expect(res.status).toBe(200);
  });

  it('404s a malformed key or a path with ..', async () => {
    for (const [key, path] of [
      ['0123456789ABCDEF', 'history.json'],
      ['0123456789abcde', 'history.json'],
      ['..', 'history.json'],
      [KEY, '../history.json'],
      [KEY, 'panel/../history.json'],
      [KEY, 'report.md']
    ]) {
      const res = await call('GET', key, path);
      expect(res.status).toBe(404);
      expect(res.headers.get('cache-control')).toBe('no-store');
    }
    expect(bucket.calls).toEqual([]);
  });

  it('404s a well-formed key that is not there, briefly cached', async () => {
    const res = await call('GET', 'fedcba9876543210', 'history.json');
    expect(res.status).toBe(404);
    expect(res.headers.get('cache-control')).toBe('public, max-age=60');
  });

  it('404s the route when the gate is off', async () => {
    for (const vars of <Record<string, string>[]>[
      { ENVIRONMENT: 'production', HISTORY_PAGE: 'off' },
      { ENVIRONMENT: 'staging', HISTORY_PAGE: 'off' },
      { ENVIRONMENT: 'production' }
    ]) {
      for (const method of ['GET', 'HEAD'] as const) {
        const res = await call(method, KEY, 'history.json', vars);
        expect(res.status).toBe(404);
        // As for a path that does not exist, and never kept once the gate opens.
        expect(res.headers.get('cache-control')).toBe('no-store');
        expect(res.headers.get('etag')).toBeNull();
      }
    }
    // Off, the bucket is never read.
    expect(bucket.calls).toEqual([]);
  });

  it('503s without a bucket, with the gate on', async () => {
    const res = await call('GET', KEY, 'history.json', ON, false);
    expect(res.status).toBe(503);
    expect(res.headers.get('cache-control')).toBe('no-store');
  });
});
