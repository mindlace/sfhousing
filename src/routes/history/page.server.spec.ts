import { describe, expect, it, vi } from 'vitest';
import { PUBLISHED } from '$lib/history/published';
import { load } from './+page.server';

// The deployed worker is never the vite dev server.
vi.mock('$app/environment', () => ({ dev: false }));

const run = (env: Record<string, string>) => load({ platform: { env } } as never);

describe('/history load', () => {
  it('gives the published key, and the development key in development', async () => {
    expect(await run({ ENVIRONMENT: 'production' })).toEqual({ key: PUBLISHED.key });
    expect(await run({ ENVIRONMENT: 'staging', HISTORY_KEY: '0123456789abcdef' })).toEqual({
      key: PUBLISHED.key
    });
    expect(await run({ ENVIRONMENT: 'development', HISTORY_KEY: '0123456789abcdef' })).toEqual({
      key: '0123456789abcdef'
    });
  });
});
