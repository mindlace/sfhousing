import { describe, expect, it } from 'vitest';
import { askPool, type PoolJob } from './ask-pool';
import { JevError, MAX_REFUSED, type Ask, type JevReply } from './jev';
import { BadReply } from './judgments';
import type { JevRequest } from './questions';

const request = (name: string): JevRequest => ({ model: 'm', state: name, questions: {} });
const job = (name: string, chars = 10): PoolJob => ({ label: name, request: request(name), chars });
const reply = (tokens = 3): JevReply => ({
  model: 'm',
  answers: {},
  usage: { input_tokens: tokens }
});
const stateOf = (req: JevRequest): string => req.state as string;
const keepLabel = (j: PoolJob): string => j.label;

describe('askPool', () => {
  it('answers every job and saves at the end', async () => {
    const saves: string[][] = [];
    const r = await askPool({
      jobs: [job('a'), job('b'), job('c')],
      ask: async () => reply(),
      concurrency: 2,
      read: keepLabel,
      save: (done) => saves.push([...done].sort()),
      saveEvery: 100
    });
    expect([...r.done].sort()).toEqual(['a', 'b', 'c']);
    expect(saves).toEqual([['a', 'b', 'c']]);
    expect(r).toMatchObject({
      unread: 0,
      refused: [],
      long: [],
      stopped: false,
      failed: null,
      tokens: 9
    });
  });

  it('saves every saveEvery answers as well', async () => {
    const sizes: number[] = [];
    await askPool({
      jobs: [job('a'), job('b'), job('c'), job('d')],
      ask: async () => reply(),
      concurrency: 1,
      read: keepLabel,
      save: (done) => sizes.push(done.length),
      saveEvery: 2
    });
    expect(sizes).toEqual([2, 4, 4]);
  });

  it('sends a job refused as too long once more in long context and marks it long', async () => {
    const seen: [string, boolean][] = [];
    const ask: Ask = async (req, o) => {
      seen.push([stateOf(req), o?.long === true]);
      if (!o?.long) throw new JevError(400, 'too long', true);
      return reply();
    };
    const flags: boolean[] = [];
    const r = await askPool({
      jobs: [job('a', 77)],
      ask,
      concurrency: 1,
      read: (j, _reply, long) => (flags.push(long), j.label),
      saveEvery: 10
    });
    expect(seen).toEqual([
      ['a', false],
      ['a', true]
    ]);
    expect(flags).toEqual([true]);
    expect(r.long).toEqual([{ label: 'a', chars: 77 }]);
    expect(r.done).toEqual(['a']);
    expect(r.refused).toEqual([]);
  });

  it('names a refused job and goes on; stops past MAX_REFUSED', async () => {
    const ask: Ask = async (req) => {
      if (stateOf(req) === 'bad') throw new JevError(422, 'no');
      return reply();
    };
    const some = await askPool({
      jobs: [job('a'), job('bad', 5), job('b')],
      ask,
      concurrency: 1,
      read: keepLabel,
      saveEvery: 10
    });
    expect(some.done).toEqual(['a', 'b']);
    expect(some.refused).toEqual([{ label: 'bad', chars: 5, message: 'no' }]);
    expect(some.stopped).toBe(false);

    const asked: string[] = [];
    const all = await askPool({
      jobs: Array.from({ length: MAX_REFUSED + 5 }, (_, i) => job(`j${i}`)),
      ask: async (req) => {
        asked.push(stateOf(req));
        throw new JevError(400, 'refused');
      },
      concurrency: 1,
      read: keepLabel,
      saveEvery: 10
    });
    expect(all.stopped).toBe(true);
    expect(all.refused).toHaveLength(MAX_REFUSED + 1);
    expect(asked).toHaveLength(MAX_REFUSED + 1);
    expect(all.done).toEqual([]);
  });

  it('counts an unreadable reply unread and keeps nothing for it', async () => {
    const r = await askPool({
      jobs: [job('a'), job('odd'), job('b')],
      ask: async () => reply(),
      concurrency: 1,
      read: (j) => {
        if (j.label === 'odd') throw new BadReply('cannot read');
        return j.label;
      },
      saveEvery: 10
    });
    expect(r.done).toEqual(['a', 'b']);
    expect(r.unread).toBe(1);
    expect(r.failed).toBeNull();
  });

  it('stops new requests on a service failure and keeps what was answered', async () => {
    const asked: string[] = [];
    const saves: string[][] = [];
    const r = await askPool({
      jobs: [job('a'), job('down'), job('c'), job('d')],
      ask: async (req) => {
        asked.push(stateOf(req));
        if (stateOf(req) === 'down') throw new JevError(503, 'service down');
        return reply();
      },
      concurrency: 1,
      read: keepLabel,
      save: (done) => saves.push([...done]),
      saveEvery: 10
    });
    expect(r.failed).toBe('service down');
    expect(r.done).toEqual(['a']);
    expect(asked).toEqual(['a', 'down']);
    expect(saves).toEqual([['a']]);
  });

  it('stops at the first answer that the account has no credits', async () => {
    const asked: string[] = [];
    const r = await askPool({
      jobs: [job('a'), job('b'), job('c')],
      ask: async (req) => {
        asked.push(stateOf(req));
        if (asked.length > 1) throw new JevError(402, 'no credits');
        return reply();
      },
      concurrency: 1,
      read: keepLabel,
      saveEvery: 10
    });
    expect(asked).toEqual(['a', 'b']);
    expect(r).toMatchObject({ done: ['a'], failed: 'no credits', refused: [], stopped: false });
  });

  it('rethrows an unexpected error after the last save', async () => {
    const saves: string[][] = [];
    const run = askPool({
      jobs: [job('a'), job('boom'), job('c')],
      ask: async (req) => {
        if (stateOf(req) === 'boom') throw new TypeError('bug');
        return reply();
      },
      concurrency: 1,
      read: keepLabel,
      save: (done) => saves.push([...done]),
      saveEvery: 10
    });
    await expect(run).rejects.toThrow('bug');
    expect(saves).toEqual([['a']]);
  });
});
