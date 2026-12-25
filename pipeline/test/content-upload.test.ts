import { describe, expect, it, vi } from 'vitest';
import type { AddressedFile } from '../lib/content-address';
import { sendMissing, servedSize } from '../lib/content-upload';

const ORIGIN = 'https://h';
const file = (name: string, bytes: number, hash = name): AddressedFile => ({
  name,
  url: `/data/files/${hash}`,
  sha256: hash,
  bytes
});
const url = file('ground.bin', 3).url;
const NO_WAIT = { delayMs: 0 };

/** A fetch that gives each answer in turn, the last one again and again, and its requests. */
function fakeFetch(...answers: (() => Response)[]) {
  const requests: { url: string; init: RequestInit }[] = [];
  const f = (async (input: string | URL | Request, init: RequestInit = {}) => {
    requests.push({ url: String(input), init });
    return answers[Math.min(requests.length, answers.length) - 1]();
  }) as typeof fetch;
  return { f, requests };
}
const status = (code: number, headers: Record<string, string> = {}) => {
  return () => new Response(null, { status: code, headers });
};

describe('servedSize', () => {
  it('gives the content length of a served file', async () => {
    const { f } = fakeFetch(status(200, { 'content-length': '42' }));
    expect(await servedSize(ORIGIN, f, NO_WAIT)(url)).toBe(42);
  });

  it('asks for the plain size, past every cache', async () => {
    const { f, requests } = fakeFetch(status(200, { 'content-length': '42' }));
    await servedSize(`${ORIGIN}/`, f, NO_WAIT)(url);
    expect(requests).toHaveLength(1);
    expect(requests[0].url).toMatch(/^https:\/\/h\/data\/files\/ground\.bin\?check=\d+$/);
    expect(requests[0].init.method).toBe('HEAD');
    expect(new Headers(requests[0].init.headers).get('accept-encoding')).toBe('identity');
  });

  it('gives null for a 404, asked once', async () => {
    const { f, requests } = fakeFetch(status(404));
    expect(await servedSize(ORIGIN, f, NO_WAIT)(url)).toBeNull();
    expect(requests).toHaveLength(1);
  });

  it('asks again after a 503 or a network error', async () => {
    const down = () => {
      throw new Error('network');
    };
    const { f } = fakeFetch(status(503), down, status(200, { 'content-length': '7' }));
    expect(await servedSize(ORIGIN, f, NO_WAIT)(url)).toBe(7);
  });

  it('stops when a size cannot be learned', async () => {
    const { f, requests } = fakeFetch(status(503));
    await expect(servedSize(ORIGIN, f, NO_WAIT)(url)).rejects.toThrow(/503/);
    expect(requests).toHaveLength(3);
  });

  it('refuses a 200 with no content-length, naming the file', async () => {
    const { f, requests } = fakeFetch(status(200));
    await expect(servedSize(ORIGIN, f, NO_WAIT)(url)).rejects.toThrow(
      `${url}: 200 with no content-length`
    );
    expect(requests).toHaveLength(1);
  });

  it('refuses the size of a compressed answer', async () => {
    const { f } = fakeFetch(status(200, { 'content-length': '7', 'content-encoding': 'gzip' }));
    await expect(servedSize(ORIGIN, f, NO_WAIT)(url)).rejects.toThrow(/gzip/);
  });
});

describe('sendMissing', () => {
  const put = () => vi.fn(async (_file: AddressedFile): Promise<void> => {});
  const names = (p: ReturnType<typeof put>) => p.mock.calls.map(([f]) => f.name);

  it('sends only files that are missing or of another size', async () => {
    const files = [file('ok.bin', 5), file('missing.bin', 10), file('short.bin', 20)];
    const sizes = new Map([
      [files[0].url, 5],
      [files[2].url, 19]
    ]);
    const p = put();
    const r = await sendMissing(files, { sizeOf: async (u) => sizes.get(u) ?? null, put: p });
    expect(names(p)).toEqual(['missing.bin', 'short.bin']);
    expect(r).toEqual({ sent: 2, present: 1, bytes: 30 });
  });

  it('sends two files with the same bytes once', async () => {
    const files = [file('a.bin', 5, 'same'), file('b.bin', 5, 'same')];
    const sizeOf = vi.fn(async () => null);
    const p = put();
    expect(await sendMissing(files, { sizeOf, put: p })).toEqual({ sent: 1, present: 0, bytes: 5 });
    expect(names(p)).toEqual(['a.bin']);
    expect(sizeOf).toHaveBeenCalledTimes(1);
  });

  it('sends nothing when a size cannot be learned, naming the file', async () => {
    const p = put();
    const sizeOf = async (u: string) => {
      if (u.endsWith('b.bin')) throw new Error('503');
      return null;
    };
    await expect(
      sendMissing([file('a.bin', 1), file('b.bin', 1)], { sizeOf, put: p })
    ).rejects.toThrow('b.bin: 503');
    expect(p).not.toHaveBeenCalled();
  });

  it('names each file that fails and still sends the others', async () => {
    const sent: string[] = [];
    const fails = async (f: AddressedFile) => {
      if (f.name === 'a.bin') throw new Error('flaky');
      sent.push(f.name);
    };
    await expect(
      sendMissing([file('a.bin', 1), file('b.bin', 1)], { sizeOf: async () => null, put: fails })
    ).rejects.toThrow('a.bin: flaky');
    expect(sent).toEqual(['b.bin']);
  });

  it('asks for 64 sizes at once and sends 8 files at once', async () => {
    let now = 0;
    const most = { sizes: 0, puts: 0 };
    const during = async (what: keyof typeof most) => {
      most[what] = Math.max(most[what], ++now);
      await new Promise((r) => setImmediate(r));
      now--;
    };
    await sendMissing(
      Array.from({ length: 100 }, (_, i) => file(`${i}.bin`, 1)),
      {
        sizeOf: async () => {
          await during('sizes');
          return null;
        },
        put: () => during('puts')
      }
    );
    expect(most).toEqual({ sizes: 64, puts: 8 });
  });
});
