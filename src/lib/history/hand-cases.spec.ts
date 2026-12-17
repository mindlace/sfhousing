import { describe, expect, it } from 'vitest';
import hand from './fixtures/hand.json';
import { dayOfText, knownFrom, type Day } from './days';
import {
  parseHistoryFile,
  type Alteration,
  type Demolition,
  type HistoryFile,
  type NewBuilding,
  type PlanningCase,
  type Thing
} from './file';

// Each case of the hand-built file holds data under which a wrong rule gives another answer.
// This table checks that data, so a later edit cannot quietly blunt a case. It does not apply
// the rules; docs/dev/history-page.md says which rule each case is for.

const file = parseHistoryFile(hand);
const tileSurvey = dayOfText(file.shapes.tileSurveyDay);
const MEDIAN_4_TO_7 = 662;
const MEDIAN_8_TO_12 = 763;

function things(id: string): Thing[] {
  const project = file.record.projects.find((p) => p.id === id);
  if (!project) throw new Error(`no project ${id}`);
  return project.things;
}
const buildings = (id: string) => things(id).filter((t): t is NewBuilding => t.kind === 'building');
const building = (id: string) => buildings(id)[0];
const alterations = (id: string) =>
  things(id).filter((t): t is Alteration => t.kind === 'alteration');
const demolition = (id: string) =>
  things(id).find((t): t is Demolition => t.kind === 'demolition')!;
const planningCase = (id: string) => things(id).find((t): t is PlanningCase => t.kind === 'case')!;
const day = (text: string | undefined | null): Day => dayOfText(text as string);
const image = (b: NewBuilding, event: string) => b.images.find((e) => e.event === event);
const tileOn = (f: HistoryFile, lot: string) => f.shapes.lots[lot]?.tileTopM != null;
const homesOn = (b: NewBuilding) => b.certificates.reduce((sum, c) => sum + c.homes, 0);

const cases: [project: string, canFailBecause: string, holds: () => boolean][] = [
  [
    'planning-quiet-return',
    'quiet for over 730 days between two events, and its first gap under 730',
    () => {
      const e = planningCase('planning-quiet-return').events.map(day);
      return e[1] - e[0] < 730 && e[2] - e[1] > 730;
    }
  ],
  [
    'planning-withdrawn',
    'its case ends within 730 days of its last event',
    () => {
      const c = planningCase('planning-withdrawn');
      return day(c.ended?.day) - day(c.events[c.events.length - 1]) < 730;
    }
  ],
  [
    'alteration-beside-building, its case',
    'its case is heard of within 730 days of the delivery',
    () => {
      const events = planningCase('alteration-beside-building').events.map(day);
      return day(building('alteration-beside-building').delivered) - Math.max(...events) < 730;
    }
  ],
  [
    'stopped-expired',
    'a stated ending and no delivery',
    () => {
      const b = building('stopped-expired');
      return b.ended !== undefined && b.delivered === undefined;
    }
  ],
  [
    'approved-never-begun',
    'authorised over two years before the record date, with no work and no delivery',
    () => {
      const b = building('approved-never-begun');
      const quiet = !b.workBegan && !b.delivered && b.images.length === 0;
      return quiet && day(file.record.recordDate) - day(b.authorised) > 730;
    }
  ],
  [
    'before-ended-by-start',
    'images show work before the inspections do, and authorised is earlier still',
    () => {
      const b = building('before-ended-by-start');
      const seen = knownFrom(image(b, 'work-seen')!.by);
      return seen < day(b.workBegan) && day(b.authorised) < day(b.workBegan);
    }
  ],
  [
    'start-images',
    'authorised before work is seen; a structure seen after work; delivered',
    () => {
      const b = building('start-images');
      const seen = knownFrom(image(b, 'work-seen')!.by);
      const structure = knownFrom(image(b, 'structure-seen')!.by);
      return day(b.authorised) < seen && seen < structure && b.delivered !== undefined;
    }
  ],
  [
    'start-authorised-delivered',
    'delivered, no inspections and no images; certificates carry no homes, permitted homes do',
    () => {
      const b = building('start-authorised-delivered');
      const plain = !b.workBegan && b.images.length === 0 && b.delivered !== undefined;
      return plain && homesOn(b) === 0 && (b.homesPermitted ?? 0) > 0 && !b.city;
    }
  ],
  [
    'stalled-floors',
    'paused past the 4 to 7 median, so its floors are at the cap and an uncapped fill overshoots',
    () => {
      const b = building('stalled-floors');
      const run = knownFrom(b.documents.find((d) => d.stated === 'paused')!.by) - day(b.workBegan);
      const band = (b.stories ?? 0) >= 4 && (b.stories ?? 0) <= 7;
      return band && !b.imageRead && run > MEDIAN_4_TO_7;
    }
  ],
  [
    'rising-at-band-edge',
    '8 stories, undelivered, at the cap by the 4 to 7 median and under it by the 8 to 12 one',
    () => {
      const b = building('rising-at-band-edge');
      const run = day(file.record.recordDate) - day(b.workBegan);
      const between = run > 0.9 * MEDIAN_4_TO_7 && run < 0.9 * MEDIAN_8_TO_12;
      return b.stories === 8 && !b.delivered && between;
    }
  ],
  [
    'stalled-slab',
    'image-read, never delivered, a structure seen and work seen after the clearing',
    () => {
      const b = building('stalled-slab');
      const cleared = knownFrom(image(b, 'site-cleared')!.by);
      const seen = image(b, 'work-seen')!;
      return (
        b.imageRead &&
        !b.delivered &&
        image(b, 'structure-seen') !== undefined &&
        !image(b, 'finished-seen') &&
        knownFrom(seen.by) > cleared &&
        knownFrom(image(b, 'work-stopped')!.by) > knownFrom(seen.by)
      );
    }
  ],
  [
    'cleared-no-work',
    'a stop after a clearing, every stop with noWorkSeenBefore, no work seen',
    () => {
      const b = building('cleared-no-work');
      const stops = b.images.filter((e) => e.event === 'work-stopped');
      return stops.length > 0 && stops.every((e) => e.noWorkSeenBefore) && !image(b, 'work-seen');
    }
  ],
  [
    'demolition-work-before-clearing',
    'work seen whose later image is before the clearing, then a stop without the mark',
    () => {
      const b = building('demolition-work-before-clearing');
      const seen = knownFrom(image(b, 'work-seen')!.by);
      const stop = image(b, 'work-stopped')!;
      return seen < knownFrom(image(b, 'old-building-gone')!.by) && !stop.noWorkSeenBefore;
    }
  ],
  [
    'tape-cleared-start',
    'a demolition completed before the next start, which comes before the delivery',
    () => {
      const d = demolition('tape-cleared-start');
      const b = building('tape-cleared-start');
      return day(d.issued) < day(d.completed) && day(d.completed) < day(b.workBegan);
    }
  ],
  [
    'demolition-never-completed',
    'a demolition with no completed day, then a start',
    () => {
      const d = demolition('demolition-never-completed');
      return !d.completed && day(d.issued) < day(building('demolition-never-completed').workBegan);
    }
  ],
  [
    'demolition-city-loss',
    'no homesRemoved, a City loss, no tile building and no building after',
    () => {
      const d = demolition('demolition-city-loss');
      return d.homesRemoved === null && (d.city?.netHomes ?? 0) < 0 && !tileOn(file, d.lots[0]);
    }
  ],
  [
    'unknown-next-tile',
    'completed before the survey on a tile lot, with no homes recorded or listed',
    () => {
      const d = demolition('unknown-next-tile');
      const early = day(d.completed) < tileSurvey && tileOn(file, d.lots[0]);
      return early && d.homesRemoved === null && !d.city;
    }
  ],
  [
    'demolished-after-survey',
    'completed after the survey on a tile lot; recorded homes differ from the City loss',
    () => {
      const d = demolition('demolished-after-survey');
      const late = day(d.completed) > tileSurvey && tileOn(file, d.lots[0]);
      return late && d.homesRemoved !== null && -d.homesRemoved !== d.city?.netHomes;
    }
  ],
  [
    'short-certificates-city-at-permit',
    'starts after the clearing and the survey, on the same tile lot; final certificate later than the last; list above the certificates',
    () => {
      const b = building('short-certificates-city-at-permit');
      const cleared = day(demolition('demolished-after-survey').completed);
      const last = Math.max(...b.certificates.map((c) => day(c.day)));
      return (
        b.lots[0] === demolition('demolished-after-survey').lots[0] &&
        day(b.workBegan) > cleared &&
        cleared > tileSurvey &&
        day(b.finalCertificate) > last &&
        (b.city?.netHomes ?? 0) > homesOn(b)
      );
    }
  ],
  [
    'short-certificates-city-at-certificates',
    'certificates below the permit, the list equal to the certificates; starts after the survey on a tile lot',
    () => {
      const b = building('short-certificates-city-at-certificates');
      const short = homesOn(b) < (b.homesPermitted ?? 0) && b.city?.netHomes === homesOn(b);
      return short && day(b.workBegan) > tileSurvey && tileOn(file, b.lots[0]);
    }
  ],
  [
    'short-certificates-silent',
    'certificates below the permit, not on the list',
    () => {
      const b = building('short-certificates-silent');
      return homesOn(b) < (b.homesPermitted ?? 0) && !b.city;
    }
  ],
  [
    'alterations-listed',
    'listed gain and loss whose net differs from after less before; a City day not the completed day',
    () => {
      const [gain, loss] = alterations('alterations-listed');
      const off = (a: Alteration) => a.city?.netHomes !== (a.after ?? 0) - (a.before ?? 0);
      return (
        (gain.city?.netHomes ?? 0) > 0 &&
        (loss.city?.netHomes ?? 0) < 0 &&
        off(gain) &&
        off(loss) &&
        gain.city?.day !== gain.completed
      );
    }
  ],
  [
    'alteration-pair-3590117',
    'two permits, same lots, day, before and after, one listed',
    () => {
      const [a, b] = alterations('alteration-pair-3590117');
      const same = a.completed === b.completed && a.before === b.before && a.after === b.after;
      return same && a.lots.join() === b.lots.join() && !!a.city !== !!b.city;
    }
  ],
  [
    'alteration-net-zero',
    'listed at net 0 with before and after that differ',
    () => {
      const [a] = alterations('alteration-net-zero');
      return a.city?.netHomes === 0 && a.before !== a.after;
    }
  ],
  [
    'alteration-beside-building',
    'a listed alteration in a building project, net unlike after less before, City day not completed',
    () => {
      const [a] = alterations('alteration-beside-building');
      const off = a.city?.netHomes !== (a.after ?? 0) - (a.before ?? 0);
      return off && a.city?.day !== a.completed && a.lots[0] === building(a.project).lots[0];
    }
  ],
  [
    'alteration-is-building',
    'filed as an alteration, delivered, homes only as after less before; an unlisted 0 to N beside it',
    () => {
      const b = building('alteration-is-building');
      const [crane] = alterations('alteration-is-building');
      const onlyAfter = homesOn(b) === 0 && b.homesPermitted === null && !b.city;
      return (
        b.filedAs === 'alteration' &&
        b.delivered !== undefined &&
        onlyAfter &&
        (b.after ?? 0) - (b.before ?? 0) > 0 &&
        crane.before === 0 &&
        (crane.after ?? 0) > 0 &&
        !crane.city &&
        crane.lots[0] === b.lots[0]
      );
    }
  ],
  [
    'finished-on-images',
    'finished seen, image-read, never delivered',
    () => {
      const b = building('finished-on-images');
      return image(b, 'finished-seen') !== undefined && b.imageRead && !b.delivered;
    }
  ],
  [
    'month-only-image',
    'the start is known only to the month',
    () => {
      const by = image(building('month-only-image'), 'work-seen')!.by;
      return by.month !== undefined && !building('month-only-image').workBegan;
    }
  ],
  [
    'ended-and-delivered',
    'a stated ending after the delivery',
    () => {
      const b = building('ended-and-delivered');
      return b.delivered !== undefined && day(b.ended?.day) > day(b.delivered);
    }
  ],
  [
    'homes-city-only',
    'delivered with no homes but the City list, and the earlier building on the shared lot',
    () => {
      const b = building('homes-city-only');
      const none = homesOn(b) === 0 && b.homesPermitted === null && b.homes === null;
      const shared = building('two-lot-shared');
      return none && !!b.city && shared.lots.includes(b.lots[0]);
    }
  ],
  [
    'two-lot-shared',
    'two lots, one shared with a building delivered before its start, the other with a tile building',
    () => {
      const b = building('two-lot-shared');
      const earlier = building('homes-city-only');
      const other = b.lots.find((l) => l !== earlier.lots[0])!;
      return (
        b.lots.length === 2 &&
        day(earlier.delivered) < day(b.workBegan) &&
        tileOn(file, other) &&
        !tileOn(file, earlier.lots[0])
      );
    }
  ],
  [
    'one-building-paused-resumed',
    'two permits of one building, each delivered with the same homes; a pause then a resumption',
    () => {
      const [first, second] = buildings('one-building-paused-resumed');
      const homes = (b: NewBuilding) =>
        homesOn(b) || b.homesPermitted || b.city?.netHomes || (b.after ?? 0) - (b.before ?? 0);
      const stated = first.documents.map((d) => d.stated);
      return (
        first.oneBuilding?.includes(second.id) === true &&
        second.oneBuilding?.includes(first.id) === true &&
        !!first.delivered &&
        !!second.delivered &&
        homes(first) === homes(second) &&
        homes(first) > 0 &&
        stated.indexOf('paused') < stated.indexOf('resumed') &&
        new Set(first.certificates.map((c) => c.day)).size > 1
      );
    }
  ]
];

describe('the hand-built file', () => {
  it.each(cases)('%s can fail: %s', (_project, _because, holds) => {
    expect(holds()).toBe(true);
  });

  it('has a case for every project', () => {
    const covered = new Set(cases.map(([project]) => project));
    expect(file.record.projects.map((p) => p.id).filter((id) => !covered.has(id))).toEqual([]);
  });
});
