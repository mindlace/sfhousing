import { describe, expect, it, vi } from 'vitest';
import { PUBLISHED } from '$lib/history/published';
import { load } from './+page.server';

// The deployed worker is never the vite dev server.
vi.mock('$app/environment', () => ({ dev: false }));

const run = (env: Record<string, string>) => load({ platform: { env } } as never);

describe('/history load', () => {
  it('/history 404s when the gate is off', async () => {
    const offs: Record<string, string>[] = [
      { ENVIRONMENT: 'production', HISTORY_PAGE: 'off' },
      { ENVIRONMENT: 'staging' },
      {}
    ];
    for (const env of offs)
      await expect(Promise.resolve().then(() => run(env))).rejects.toMatchObject({ status: 404 });
  });

  it('gives the published key when on, and the development key in development', async () => {
    expect(await run({ ENVIRONMENT: 'production', HISTORY_PAGE: 'on' })).toEqual({
      key: PUBLISHED.key
    });
    expect(await run({ ENVIRONMENT: 'development', HISTORY_KEY: '0123456789abcdef' })).toEqual({
      key: '0123456789abcdef'
    });
  });
});
