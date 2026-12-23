import { describe, expect, it, vi } from 'vitest';
import hand from './fixtures/hand.json';
import handPanel from './fixtures/hand-panel.json';
import { HistoryFormatError, type HistoryFile } from './file';
import { loadHistory, loadPanel } from './load';
import { createHistoryHost, firstYear } from './host';
import type { FromWorker } from './protocol';
import { dayOfText } from './days';
import { Headline } from './count';
import { parseHistoryFile } from './file';

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

describe('loadHistory', () => {
  it('reads the key folder and checks the file against the contract', async () => {
    const fetch = vi.fn(async () => json(hand));
    const f = await loadHistory('0123456789abcdef', fetch);
    expect(fetch).toHaveBeenCalledWith('/history-data/0123456789abcdef/history.json');
    expect(f.record.recordDate).toBe('2026-12-04');
    await expect(loadHistory('0123456789abcdef', async () => json({ record: {} }))).rejects.toThrow(
      HistoryFormatError
    );
    await expect(loadHistory('0123456789abcdef', async () => json({}, 404))).rejects.toThrow(
      'HTTP 404'
    );
  });
});

describe('loadPanel', () => {
  it('reads a bucket once, and again after a failure', async () => {
    const fetch = vi.fn(async () => json(handPanel));
    const a = await loadPanel('1111111111111111', 0, fetch);
    const b = await loadPanel('1111111111111111', 0, fetch);
    expect(a).toBe(b);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch).toHaveBeenCalledWith('/history-data/1111111111111111/panel/0.json');
    const failing = vi.fn(async () => json({}, 503));
    await expect(loadPanel('2222222222222222', 3, failing)).rejects.toThrow('HTTP 503');
    await expect(loadPanel('2222222222222222', 3, fetch)).resolves.toEqual(a);
  });
});

describe('the history worker host', () => {
  function host(fetch: typeof globalThis.fetch, headline?: () => never) {
    const out: { msg: FromWorker; transfer: Transferable[] }[] = [];
    const h = createHistoryHost({
      fetch,
      post: (msg, transfer) => out.push({ msg, transfer }),
      ...(headline ? { headline } : {})
    });
    return { h, out };
  }

  it('sends the feed with its typed arrays to transfer, then the headline by day', async () => {
    const { h, out } = host(async () => json(hand));
    await h.handle({ type: 'open', key: '0123456789abcdef' });
    expect(out.map((o) => o.msg.type)).toEqual(['feed', 'headline']);
    const feed = out[0].msg as Extract<FromWorker, { type: 'feed' }>;
    expect(feed.recordDate).toBe('2026-12-04');
    expect(feed.projects).toContainEqual({
      id: 'stalled-floors',
      name: '6 Floors St',
      bucket: 0,
      at: parseHistoryFile(hand).shapes.lots['3512008'].anchor,
      year: firstYear(
        parseHistoryFile(hand).record.projects.find((p) => p.id === 'stalled-floors')!
      ),
      detail: null
    });
    expect(feed.update.revision).toBe(0);
    expect(feed.hideLots.length).toBeGreaterThan(0);
    // Every buffer once, so postMessage can move them.
    const buffers = out[0].transfer;
    expect(new Set(buffers).size).toBe(buffers.length);
    expect(buffers).toContain(feed.looks.kind.buffer);
    for (const c of feed.update.cells) expect(buffers).toContain(c.positions.buffer);
    const headline = out[1].msg as Extract<FromWorker, { type: 'headline' }>;
    expect(out[1].transfer).toEqual([headline.values.buffer]);
    // The table holds Headline.at for every day of the ruler.
    const f = parseHistoryFile(hand);
    const want = new Headline(f);
    for (const text of ['2005-01-01', '2017-06-30', '2026-12-04']) {
      const day = dayOfText(text);
      const i = 4 * (day - headline.start);
      const at = want.at(day);
      expect([...headline.values.slice(i, i + 4)]).toEqual([
        at.completed,
        at.removed,
        at.underWay,
        at.stalled
      ]);
    }
  });

  it('moves the stored ground of a copied building and of its stalled looks', async () => {
    const copied = structuredClone(hand) as unknown as HistoryFile;
    const stalled = copied.shapes.buildings['permit:201412010006'];
    stalled.by = 'survey';
    stalled.parts[0].ground = [30, 28];
    const { h, out } = host(async () => json(copied));
    await h.handle({ type: 'open', key: '0123456789abcdef' });
    const { update, looks } = out[0].msg as Extract<FromWorker, { type: 'feed' }>;
    expect(looks.groundM).toBeDefined();
    expect(out[0].transfer).toContain(looks.groundM!.buffer);
    const grounds = update.cells.flatMap((c) => (c.partGroundM ? [c.partGroundM.buffer] : []));
    expect(grounds.length).toBeGreaterThan(0);
    for (const buffer of grounds) expect(out[0].transfer).toContain(buffer);
  });

  it("a project's year is its first recorded day's", () => {
    const f = parseHistoryFile(hand);
    const p = f.record.projects.find((x) => x.id === 'alteration-beside-building')!;
    expect(firstYear(p)).toBe(2012);
    expect(firstYear({ ...p, things: [] })).toBeNull();
  });

  it('says it failed when the file does not load, and answers a panel with nothing', async () => {
    const { h, out } = host(async () => json({}, 404));
    await h.handle({ type: 'open', key: '0123456789abcdef' });
    expect(out.map((o) => o.msg)).toEqual([{ type: 'failed', message: expect.any(String) }]);
    await h.handle({ type: 'panel', id: 1, project: 'x', things: [], day: 0 });
    expect(out[1].msg).toEqual({ type: 'panel', id: 1, view: null });
  });

  it("answers a panel request with the project's view at the day", async () => {
    const { h, out } = host(async () => json(hand));
    await h.handle({ type: 'open', key: '0123456789abcdef' });
    const things = (handPanel as Record<string, unknown>)['approved-never-begun'];
    await h.handle({
      type: 'panel',
      id: 7,
      project: 'approved-never-begun',
      things: things as never,
      day: dayOfText('2026-12-04')
    });
    const reply = out[2].msg as Extract<FromWorker, { type: 'panel' }>;
    expect(reply.id).toBe(7);
    expect(reply.view?.name).toBe('2 Approved Ave');
    expect(reply.view?.quietSince).toBe('2016-05-20');
  });

  it('a throw in panelView answers the panel with nothing', async () => {
    const { h, out } = host(async () => json(hand));
    await h.handle({ type: 'open', key: '0123456789abcdef' });
    const bad = [
      {
        id: 'permit:201302010002',
        events: [
          { event: 'permit-issued', when: { day: 'not a day' }, support: 'single', sources: [] }
        ]
      }
    ];
    await h.handle({
      type: 'panel',
      id: 3,
      project: 'approved-never-begun',
      things: bad as never,
      day: dayOfText('2026-12-04')
    });
    expect(out.at(-1)!.msg).toEqual({ type: 'panel', id: 3, view: null });
  });

  it('a throw in headlineTable says it failed, and panels still answer', async () => {
    const { h, out } = host(
      async () => json(hand),
      () => {
        throw new Error('no table');
      }
    );
    await h.handle({ type: 'open', key: '0123456789abcdef' });
    expect(out.map((o) => o.msg.type)).toEqual(['feed', 'failed']);
    await h.handle({
      type: 'panel',
      id: 4,
      project: 'approved-never-begun',
      things: [],
      day: dayOfText('2026-12-04')
    });
    const reply = out.at(-1)!.msg as Extract<FromWorker, { type: 'panel' }>;
    expect(reply.view?.name).toBe('2 Approved Ave');
  });

  it("the feed names the file's dataset, and tells apart projects of one name and year", async () => {
    const twin = structuredClone(hand) as typeof hand;
    const a = twin.record.projects.find((p) => p.id === 'stalled-floors')!;
    const b = twin.record.projects.find((p) => p.id === 'stalled-slab')!;
    b.name = a.name;
    // Same year (2014 vs 2016 otherwise): give b a's first day.
    (b.things[0] as { issued?: string }).issued = '2014-12-01';
    const { h, out } = host(async () => json(twin));
    await h.handle({ type: 'open', key: '0123456789abcdef' });
    const feed = out[0].msg as Extract<FromWorker, { type: 'feed' }>;
    expect(feed.datasetVersion).toBe('fixture-0');
    const pair = feed.projects.filter((p) => p.name === a.name);
    expect(pair.map((p) => p.year)).toEqual([2014, 2014]);
    // Their homes differ: 24 and 44.
    expect(pair.map((p) => p.detail)).toEqual(['24 homes', '44 homes']);
    expect(feed.projects.find((p) => p.id === 'alteration-beside-building')!.detail).toBeNull();
  });
});
