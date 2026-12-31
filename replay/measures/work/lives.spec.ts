import { describe, expect, it } from 'vitest';
import { floorOf } from '../../lib/floor';
import type { CannotSay, FloorIn, Thing } from '../../lib/form';
import { building, cellOf, CONTEXT, historyOf, type NamedEvents } from '../../test/make';
import { endings } from '../endings';
import { time } from '../time';
import { lives } from './lives';

const readings = (...things: Thing[]) => lives.read(historyOf(things), CONTEXT);
const ISSUED = 'work/time-filed-to-issued';

/** A building of 2010 that waited so many months for its permit. */
const waited = (months: number, more: { homes?: number; floor?: FloorIn }): Thing =>
  building({
    ...more,
    events: {
      'permit-filed': '2010-01-01',
      issued: `2010-${String(months + 1).padStart(2, '0')}-01`
    }
  });
const shop = floorOf({ retail: 5000 });

describe('the lives of buildings without homes', () => {
  it("reads a shop's wait from filing to permit, and not that of homes", () => {
    const things = [waited(9, { homes: 0, floor: shop }), waited(3, { homes: 4 })];
    const got = readings(...things);
    expect(cellOf(got, ISSUED, '6')).toMatchObject({ value: 0, n: 1 });
    expect(cellOf(got, ISSUED, '12')).toMatchObject({ value: 1, n: 1 });
    const ofHomes = time.read(historyOf(things), CONTEXT);
    expect(cellOf(ofHomes, 'time/filed-to-issued', '6')).toMatchObject({ value: 1, n: 1 });
  });

  it('reads the wait from work begun to the finish, by a completed day where there is no certificate', () => {
    const begun = (events: NamedEvents) =>
      building({ homes: 0, floor: shop, events: { 'work-began': '2016-01-01', ...events } });
    const got = readings(
      begun({ completed: '2016-09-01' }),
      begun({ certificate: '2017-09-01', completed: '2016-03-01' }),
      begun({}),
      begun({ completed: '2017' })
    );
    const finished = 'work/time-work-began-to-finished';
    expect(cellOf(got, finished, '6')).toMatchObject({ value: 0, n: 3 });
    expect(cellOf(got, finished, '12')!.value).toBeCloseTo(1 / 3, 10);
    expect(cellOf(got, finished, '24')!.value).toBeCloseTo(2 / 3, 10);
  });

  it('takes a building whose use nobody could tell', () => {
    const none: FloorIn = { uses: [], total: null, byUse: {}, known: null };
    const got = readings(waited(3, { floor: none }), waited(3, {}));
    expect(cellOf(got, ISSUED, '6')).toMatchObject({ value: 1, n: 2 });
  });

  it('leaves out homes over a shop', () => {
    const over = floorOf({ housing: 9000, retail: 5000 });
    const got = readings(waited(3, { homes: 9, floor: over }), waited(3, { floor: over }));
    expect(got.every((r) => r.n === 0)).toBe(true);
  });

  it('leaves out what is no building', () => {
    const events = { 'permit-filed': '2010-01-01', authorised: '2010-02-01' };
    const got = readings(
      building({ kind: 'demolition', events, floor: shop }),
      building({ kind: 'planning-case', events, floor: shop })
    );
    expect(got.every((r) => r.n === 0)).toBe(true);
  });

  it('reads what became of a shop, and not of homes', () => {
    const authorised = (homes: number, ended: string) =>
      building({ homes, events: { authorised: '2010-01-01', ended } });
    const things = [authorised(0, '2013-01-01'), authorised(4, '2010-06-01')];
    const got = readings(...things);
    const ended = 'work/endings-authorised-ended';
    expect(cellOf(got, ended, '2010 to 2014 after 1')).toMatchObject({ value: 0, n: 1 });
    expect(cellOf(got, ended, '2010 to 2014 after 5')).toMatchObject({ value: 1, n: 1 });
    expect(cellOf(got, 'work/endings-authorised-open', '2010 to 2014 after 1')).toMatchObject({
      value: 1
    });
    const ofHomes = endings.read(historyOf(things), CONTEXT);
    expect(cellOf(ofHomes, 'endings/authorised-ended', '2010 to 2014 after 1')).toMatchObject({
      value: 1,
      n: 1
    });
  });

  it('leaves the lines of homes the titles they had', () => {
    expect(time.lines.map((l) => l.title)).toEqual([
      'Share of buildings filed for a permit that had it issued, by months since',
      'Share of buildings authorised that had begun work, by months since',
      'Share of buildings with work begun that had a certificate, by months since'
    ]);
    expect(endings.lines[0].title).toBe(
      'Share of buildings filed for a permit that were finished, by years since'
    );
  });

  it('has the lines and cells of time and endings, but for the finish in place of a certificate', () => {
    const ofHomes = [...time.lines, ...endings.lines];
    expect(lives.lines.map((l) => l.id)).toEqual(
      ofHomes.map((l) => `work/${l.id.replace('/', '-').replace('to-certificate', 'to-finished')}`)
    );
    expect(lives.lines.every((l) => l.family === 'work' && l.manyRecords && !l.yearly)).toBe(true);
    expect(lives.lines.map((l) => l.title)).toEqual(
      ofHomes.map((l) =>
        l.title
          .replace('buildings', 'buildings without homes')
          .replace('had a certificate', 'were finished')
      )
    );
    const cells = (family: typeof time) => family.read(historyOf([]), CONTEXT).map((r) => r.cell);
    expect(cells(lives)).toEqual([...cells(time), ...cells(endings)]);
  });

  it('needs what the lines of homes need, and buildings without homes', () => {
    const also: CannotSay[] = ['floor-area', 'buildings-without-homes'];
    expect(lives.lines.map((l) => l.needs)).toEqual(
      [...time.lines, ...endings.lines].map((l) => [...also, ...l.needs])
    );
    expect([...time.lines, ...endings.lines].some((l) => l.needs.includes(also[1]))).toBe(false);
  });
});
