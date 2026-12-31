import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { keptScan } from './scan';

describe('the kept scan', () => {
  let dir: string;
  const request = JSON.stringify({ reachM: 70 });
  const fetch = vi.fn(async (asked: string, out: string) => {
    writeFileSync(out, `points for ${readFileSync(asked, 'utf8')}`);
  });
  const say = vi.fn<(line: string) => void>();
  const scan = () => keptScan(dir, 'one', request, fetch, say);
  const keep = (name: string, text: string) => writeFileSync(join(dir, name), text);
  const read = (name: string) => readFileSync(join(dir, name), 'utf8');

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'scan-'));
    vi.clearAllMocks();
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('is fetched when there is none, with its request written beside it', async () => {
    expect(await scan()).toBe(join(dir, 'one.f32'));
    expect(read('one.f32')).toBe(`points for ${request}`);
    expect(read('one.json')).toBe(request);
    expect(say).not.toHaveBeenCalled();
  });

  it('is used where its request is what would be asked now', async () => {
    keep('one.f32', 'kept');
    keep('one.json', request);
    await scan();
    expect(fetch).not.toHaveBeenCalled();
    expect(read('one.f32')).toBe('kept');
  });

  it.each([
    ['another request', JSON.stringify({ reachM: 75 })],
    ['no request', null]
  ])('is fetched again, and says so, with %s beside it', async (_, beside) => {
    keep('one.f32', 'kept');
    if (beside) keep('one.json', beside);
    await scan();
    expect(read('one.f32')).toBe(`points for ${request}`);
    expect(read('one.json')).toBe(request);
    expect(say).toHaveBeenCalledOnce();
  });

  it('is not counted good after a fetch that failed', async () => {
    keep('one.f32', 'kept');
    keep('one.json', JSON.stringify({ reachM: 75 }));
    fetch.mockRejectedValueOnce(new Error('no network'));
    await expect(scan()).rejects.toThrow('no network');
    await scan();
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(read('one.f32')).toBe(`points for ${request}`);
  });
});
