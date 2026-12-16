import { describe, expect, it } from 'vitest';
import type { SiteEvent, SiteEventsResult, SiteReading } from '../history/imagery';
import { earthWanted, overMonths } from './earth';
import type { ImageReading, ImagerySite, ListGroup } from './files';

type Read = Pick<ImageReading, 'source' | 'ground' | 'work'> & { when: string };

/** A site file and its events: readings r0, r1, ... in the order given. */
function site(reads: Read[], o: { groups?: ListGroup[]; buildings?: string[] } = {}) {
  const readings: ImageReading[] = reads.map((r, i) => {
    const when =
      r.when.length === 10
        ? { day: r.when }
        : r.when.length === 7
          ? { month: r.when }
          : { year: Number(r.when) };
    return {
      source: r.source,
      image: `image-${i}`,
      ...when,
      link: 'https://example.org/',
      ground: r.ground,
      work: r.work,
      buildings: null,
      readBy: 'model',
      role: 'first',
      read: '2026-12-15',
      note: ''
    };
  });
  const file: ImagerySite = {
    site: '0001001',
    name: '1 Test St',
    lots: ['0001001'],
    buildings: o.buildings ?? ['201901010001'],
    groups: o.groups ?? ['stall-rule'],
    readings
  };
  const order: SiteReading[] = reads.map((r, i) => ({
    claim: `r${i}`,
    when: r.when.length === 10 ? { day: r.when } : { year: Number(r.when.slice(0, 4)) },
    rawWhen: r.when,
    source: r.source,
    ground: r.ground,
    work: r.work,
    buildings: null
  }));
  return { file, order };
}

const ev = (event: SiteEvent['event'], by: string, after: string | null): SiteEvent => ({
  event,
  by,
  after,
  buildings: null
});

const want = (
  s: { file: ImagerySite; order: SiteReading[] },
  events: SiteEvent[],
  o: {
    second?: ImagerySite | null;
    partner?: { outcome: string }[];
    delivered?: string[];
  } = {}
) => {
  const result: SiteEventsResult = { order: s.order, events, sameDayDiffer: [] };
  return earthWanted({
    site: s.file,
    events: result,
    second: o.second ?? null,
    partner: o.partner ?? [],
    delivered: new Set(o.delivered ?? [])
  });
};

const naip = (when: string, ground: Read['ground'], work: Read['work']): Read => ({
  source: 'naip',
  when,
  ground,
  work
});

describe('which sites go on to Google Earth', () => {
  it('measures ranges on dates as written, a month or year end at its widest', () => {
    expect(overMonths('2020-06-15', '2021-06-15', 12)).toBe(false);
    expect(overMonths('2020-06-15', '2021-06-16', 12)).toBe(true);
    expect(overMonths('2020-06', '2021-05', 12)).toBe(false);
    expect(overMonths('2020-06', '2021-06', 12)).toBe(true);
    expect(overMonths('2020', '2020', 3)).toBe(true);
    expect(overMonths('2020-01-31', '2020-04-30', 3)).toBe(false);
  });

  it('wants a stop whose range is over 12 months, or has no earlier end', () => {
    const s = site([
      naip('2018-06-01', 'bare', 'seen'),
      naip('2020-06-02', 'bare', 'not-seen'),
      naip('2022-06-01', 'bare', 'not-seen')
    ]);
    const work = ev('work-seen', 'r0', null);
    expect(want(s, [work, ev('work-stopped', 'r1', 'r0')])).toEqual(['stop-range-over-12-months']);
    expect(want(s, [work, ev('work-stopped', 'r1', null)])).toEqual(['stop-range-over-12-months']);
    const close = site([
      naip('2020-01-01', 'bare', 'seen'),
      naip('2020-12-01', 'bare', 'not-seen'),
      naip('2021-06-01', 'bare', 'not-seen')
    ]);
    expect(want(close, [work, ev('work-stopped', 'r1', 'r0')])).toEqual([]);
  });

  it('wants work seen and the last usable image idle with no stop after it', () => {
    const s = site([
      naip('2020-06-01', 'bare', 'seen'),
      naip('2022-06-01', 'bare', 'not-seen'),
      { source: 'sentinel-2', when: '2022-09-01', ground: 'bare', work: 'not-seen' },
      naip('2022-10-01', 'cannot-tell', 'cannot-tell')
    ]);
    expect(want(s, [ev('work-seen', 'r0', null)])).toEqual(['stop-unconfirmed']);
    const busy = site([naip('2020-06-01', 'bare', 'not-seen'), naip('2022-06-01', 'bare', 'seen')]);
    expect(want(busy, [ev('work-seen', 'r1', 'r0')])).toEqual([]);
    const never = site([naip('2020-06-01', 'overgrown', 'not-seen')]);
    expect(want(never, [])).toEqual([]);
  });

  it('never takes a satellite pass of regrowth as the last idle image', () => {
    const s = site([
      naip('2020-06-01', 'bare', 'seen'),
      { source: 'sentinel-2', when: '2022-09-01', ground: 'overgrown', work: 'cannot-tell' }
    ]);
    expect(want(s, [ev('work-seen', 'r0', null)])).toEqual([]);
  });

  it('wants a site where the two readers differ on a field', () => {
    const s = site([naip('2020-06-01', 'bare', 'not-seen')]);
    const second = site([naip('2020-06-01', 'structure-unfinished', 'not-seen')]).file;
    expect(
      want(s, [], {
        second: {
          ...second,
          readings: second.readings.map((r) => ({ ...r, role: 'second' as const }))
        }
      })
    ).toEqual(['readers-differ']);
    expect(want(s, [], { second: s.file })).toEqual([]);
  });

  it("wants a site where the partner's verdict differs", () => {
    const s = site([naip('2020-06-01', 'bare', 'not-seen')]);
    expect(want(s, [], { partner: [{ outcome: 'differs' }] })).toEqual(['partner-differs']);
    expect(want(s, [], { partner: [{ outcome: 'agrees' }] })).toEqual([]);
  });

  it('wants a building finished on images and not by the City', () => {
    const s = site([naip('2020-06-01', 'finished-building', 'not-seen')]);
    expect(want(s, [ev('finished-seen', 'r0', null)])).toEqual(['finished-not-delivered']);
  });

  it('wants a site of which every free reading says cannot-tell on the ground', () => {
    const s = site([
      naip('2020-06-01', 'cannot-tell', 'cannot-tell'),
      { source: 'sentinel-2', when: '2021-06-01', ground: 'cannot-tell', work: 'cannot-tell' },
      { source: 'street-view', when: '2021-07', ground: 'bare', work: 'not-seen' }
    ]);
    expect(want(s, [])).toEqual(['nothing-told']);
  });

  it('wants nothing of a site whose buildings the City delivered, but for the sample', () => {
    const s = site([naip('2020-06-01', 'cannot-tell', 'cannot-tell')], { groups: ['partner'] });
    expect(want(s, [], { delivered: ['201901010001'], partner: [{ outcome: 'differs' }] })).toEqual(
      []
    );
  });

  it('wants nothing of a site with no readings', () => {
    const s = site([]);
    expect(want(s, [], { partner: [{ outcome: 'differs' }] })).toEqual([]);
  });

  it('wants a finished-sample site only for a start range over 3 months or no start seen', () => {
    const sample = { groups: ['finished-sample'] as ListGroup[] };
    const delivered = ['201901010001'];
    const s = site(
      [
        naip('2018-06-01', 'bare', 'not-seen'),
        naip('2018-08-30', 'structure-unfinished', 'seen'),
        naip('2020-06-01', 'finished-building', 'not-seen')
      ],
      sample
    );
    const finished = ev('finished-seen', 'r2', 'r1');
    expect(want(s, [ev('work-seen', 'r1', 'r0'), finished], { delivered })).toEqual([]);
    const wide = site(
      [
        naip('2016-06-01', 'bare', 'not-seen'),
        naip('2018-06-01', 'structure-unfinished', 'seen'),
        naip('2020-06-01', 'finished-building', 'not-seen')
      ],
      sample
    );
    // A partner's differing verdict, or a finish the City did not record, is not a reason here.
    expect(
      want(wide, [ev('work-seen', 'r1', 'r0'), finished], {
        delivered: [],
        partner: [{ outcome: 'differs' }]
      })
    ).toEqual(['start-range-over-3-months']);
    expect(want(s, [ev('work-seen', 'r1', null), finished], { delivered })).toEqual([
      'start-range-over-3-months'
    ]);
    expect(want(s, [finished], { delivered })).toEqual(['start-range-over-3-months']);
  });

  it('leaves out a building that stands elsewhere: it makes no site unfinished or a sample', () => {
    const why = 'filed on the parent lot 0001000';
    const two = site([naip('2020-06-01', 'finished-building', 'not-seen')], {
      groups: ['partner'],
      buildings: ['201901010001', '201901010002']
    });
    const twoAway = {
      ...two,
      file: { ...two.file, elsewhere: [{ building: '201901010002', why }] }
    };
    const finished = ev('finished-seen', 'r0', null);
    expect(want(two, [finished], { delivered: ['201901010001'] })).toEqual([
      'finished-not-delivered'
    ]);
    expect(want(twoAway, [finished], { delivered: ['201901010001'] })).toEqual([]);
    const sample = site([naip('2020-06-01', 'finished-building', 'not-seen')], {
      groups: ['finished-sample']
    });
    const sampleAway = {
      ...sample,
      file: { ...sample.file, elsewhere: [{ building: '201901010001', why }] }
    };
    expect(want(sample, [finished])).toEqual(['start-range-over-3-months']);
    expect(want(sampleAway, [finished])).toEqual([]);
    const alone = site([naip('2020-06-01', 'bare', 'not-seen')]);
    const aloneAway = {
      ...alone,
      file: { ...alone.file, elsewhere: [{ building: '201901010001', why }] }
    };
    expect(want(alone, [], { partner: [{ outcome: 'differs' }] })).toEqual(['partner-differs']);
    expect(want(aloneAway, [], { partner: [{ outcome: 'differs' }] })).toEqual([]);
  });
});
