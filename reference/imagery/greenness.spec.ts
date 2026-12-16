import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  aerialBracket,
  CLEARING_RULES,
  GREENNESS_RULES,
  greennessCommand,
  judgePasses,
  proposedPasses,
  readPasses,
  satelliteClearing,
  type AerialReading,
  type Pass
} from './greenness';

const pass = (
  day: string,
  site: number,
  control: number,
  cloud = 0,
  image = `S2A_10SEG_${day.replaceAll('-', '')}_0_L2A`
): Pass => ({
  day,
  image,
  link: `https://earth-search.aws.element84.com/v1/collections/sentinel-2-l2a/items/${image}`,
  siteGreenness: site,
  controlGreenness: control,
  controlPoints: [control],
  cloudShare: cloud
});

/**
 * La Salle (site 4591D144) as fetch.py measured it on 15 December 2026, with the trial's two
 * control points. The site was dry grass by May 2020, already much less green than the control,
 * and was cleared in June: the ratio falls from 0.60 (8 June) to 0.45 (18 June). The trial's
 * "1.0 then 0.4" and its "impossible" 2024-10-30 came from a faulty copy: Sentinel-2C scenes that
 * Earth Search marks as not offset-corrected though their values already are, so taking the
 * offset off again leaves NDVI over 1. 30 October 2024 has a sound S2A scene beside its S2C copy;
 * 28 January 2025 has only S2C copies.
 */
const laSalle: Pass[] = [
  pass('2020-04-14', 0.4771, 0.6357),
  pass('2020-04-24', 0.4018, 0.5476),
  pass('2020-05-04', 0.3547, 0.4982),
  pass('2020-05-24', 0.277, 0.4396),
  pass('2020-06-03', 0.2581, 0.4357),
  pass('2020-06-08', 0.2679, 0.4463),
  pass('2020-06-13', 0.2049, 0.3946),
  pass('2020-06-18', 0.1885, 0.4151),
  // The control dries fast at the season's turn, and the next pass is 70 days on.
  pass('2020-06-28', 0.1397, 0.2517),
  pass('2020-09-06', 0.116, 0.2646),
  pass('2020-09-16', 0.1354, 0.2673),
  pass('2024-09-30', 0.2073, 0.3762),
  pass('2024-10-05', 0.1925, 0.3721),
  pass('2024-10-30', 0.2178, 0.394),
  pass('2024-11-04', 0.2147, 0.4084),
  pass('2024-12-04', 0.2754, 0.5679),
  pass('2024-12-09', 0.3237, 0.597),
  pass('2024-12-19', 0.3595, 0.6321),
  pass('2025-01-08', 0.4741, 0.7627),
  pass('2025-01-13', 0.4651, 0.7739),
  pass('2025-01-18', 0.4174, 0.7201),
  pass('2025-01-23', 0.4623, 0.753),
  pass('2025-01-28', 4.8008, 2.0545, 0, 'S2C_10SEG_20250128_0_L2A')
];
/** The offset-error copy of 30 October 2024, as the trial took it. */
const faultyCopy = pass('2024-10-30', 1.511, 1.062, 0, 'S2C_10SEG_20241030_1_L2A');

describe('judgePasses', () => {
  it('drops a pass with cloud or shadow over 5% of the site', () => {
    const judged = judgePasses([
      pass('2021-03-01', 0.2, 0.4, 0.06),
      pass('2021-03-11', 0.2, 0.4, 0.05),
      pass('2021-03-21', 0.2, 0.4, 0)
    ]);
    expect(judged.map((p) => [p.day, p.kept, p.why])).toEqual([
      ['2021-03-01', false, 'cloud'],
      ['2021-03-11', true, null],
      ['2021-03-21', true, null]
    ]);
    expect(GREENNESS_RULES.maxCloudShare).toBe(0.05);
  });

  it("drops La Salle's impossible passes and keeps the June 2020 change", () => {
    const judged = judgePasses(laSalle);
    const at = (day: string) => judged.find((p) => p.day === day)!;
    expect(judged.filter((p) => !p.kept).map((p) => [p.day, p.why])).toEqual([
      ['2020-06-28', 'control-outlier'],
      ['2025-01-28', 'impossible']
    ]);
    expect(at('2020-06-08')).toMatchObject({ kept: true });
    expect(at('2020-06-08').ratio).toBeCloseTo(0.6, 2);
    expect(at('2020-06-18')).toMatchObject({ kept: true });
    expect(at('2020-06-18').ratio).toBeCloseTo(0.45, 2);
    expect(at('2024-10-30')).toMatchObject({ kept: true, image: 'S2A_10SEG_20241030_0_L2A' });
  });

  it('drops the offset-error copy of 2024-10-30 as impossible, and no neighbour counts it', () => {
    const withCopy = laSalle.map((p) => (p.day === '2024-10-30' ? faultyCopy : p));
    const judged = judgePasses(withCopy);
    const at = (day: string) => judged.find((p) => p.day === day)!;
    expect(at('2024-10-30')).toMatchObject({ kept: false, why: 'impossible' });
    // Its control (1.06) beside 4 November's (0.41) would make 4 November an outlier.
    expect(at('2024-11-04')).toMatchObject({ kept: true });
  });

  it('calls greenness outside -1 to 1, site or control, impossible', () => {
    const judged = judgePasses([
      pass('2022-05-01', 0.2, 0.4),
      pass('2022-05-06', 1.2, 0.41),
      pass('2022-05-11', 0.2, -1.1),
      pass('2022-05-16', 0.2, 0.42, 0.5),
      pass('2022-05-21', -0.3, 0.4)
    ]);
    expect(judged.map((p) => p.why)).toEqual([null, 'impossible', 'impossible', 'cloud', null]);
    expect(GREENNESS_RULES).toEqual({
      maxCloudShare: 0.05,
      controlWindowDays: 20,
      controlDeparture: 0.15,
      maxRatio: 1.3
    });
  });

  it('drops a pass whose control ground departs from the kept passes beside it', () => {
    const judged = judgePasses([
      pass('2022-05-01', 0.2, 0.4),
      pass('2022-05-11', 0.2, 0.41),
      pass('2022-05-21', 0.12, 0.2),
      pass('2022-05-31', 0.2, 0.42),
      pass('2022-06-10', 0.2, 0.4)
    ]);
    expect(judged.filter((p) => !p.kept).map((p) => [p.day, p.why])).toEqual([
      ['2022-05-21', 'control-outlier']
    ]);
  });

  it('gives no ratio and keeps nothing when the control has no greenness', () => {
    const [judged] = judgePasses([pass('2022-05-01', 0.2, 0)]);
    expect(judged).toMatchObject({ ratio: null, kept: false, why: 'impossible' });
  });

  it('returns the passes in day order', () => {
    const judged = judgePasses([pass('2022-05-11', 0.2, 0.4), pass('2022-05-01', 0.2, 0.4)]);
    expect(judged.map((p) => p.day)).toEqual(['2022-05-01', '2022-05-11']);
  });
});

describe('judgePasses, the control worst first', () => {
  it('does not let a hazy neighbour drop a sound pass', () => {
    // The median of a sound and a hazy neighbour is their mean, 0.18 from the sound 0.45: the
    // pass furthest out goes first, and the rest are judged again without it.
    const judged = judgePasses([
      pass('2020-10-01', 0.2, 0.45),
      pass('2020-10-06', 0.2, 0.47),
      pass('2020-10-11', 0.03, 0.08)
    ]);
    expect(judged.map((p) => [p.day, p.why])).toEqual([
      ['2020-10-01', null],
      ['2020-10-06', null],
      ['2020-10-11', 'control-outlier']
    ]);
  });

  it('does not let two lone passes drop each other', () => {
    const judged = judgePasses([pass('2020-10-01', 0.2, 0.45), pass('2020-10-06', 0.1, 0.2)]);
    expect(judged.map((p) => p.why)).toEqual([null, null]);
  });
});

/**
 * La Salle's aerial readings in calibration 1 (the first real reading, labels A to K): plants on
 * most buildings to 24 May 2020, bare ground and works on 18 May 2022.
 */
const calibration: AerialReading[] = [
  ['2012-05-20', 'overgrown', 'not-seen', 'ABCEFGHJK'],
  ['2012-05-20', 'overgrown', 'cannot-tell', 'DI'],
  ['2016-06-25', 'overgrown', 'not-seen', 'ABCEFGHIJK'],
  ['2016-06-25', 'overgrown', 'cannot-tell', 'D'],
  ['2018-08-04', 'overgrown', 'not-seen', 'CEFGHIJK'],
  ['2018-08-04', 'overgrown', 'cannot-tell', 'ABD'],
  ['2020-05-24', 'overgrown', 'not-seen', 'CEFGHIJK'],
  ['2020-05-24', 'overgrown', 'cannot-tell', 'ABD'],
  ['2022-05-18', 'bare', 'seen', 'ABCDEFGHI'],
  ['2022-05-18', 'bare', 'cannot-tell', 'JK'],
  ['2024-05-20', 'bare', 'cannot-tell', 'ABCDEGIJK'],
  ['2024-05-20', 'overgrown', 'cannot-tell', 'FH']
].map(([day, ground, work, labels]) => ({
  source: 'naip',
  day,
  ground,
  work,
  buildings: labels.split('')
}));

describe('aerialBracket', () => {
  it('runs from the last photo with plants to the first with bare ground or work', () => {
    expect(aerialBracket(calibration, 11)).toEqual({
      bracket: { from: '2020-05-24', to: '2022-05-18' },
      reason: null
    });
  });

  it('reads a whole-site reading, and most buildings, as the photo', () => {
    const whole = (day: string, ground: string, work = 'not-seen'): AerialReading => ({
      source: 'naip',
      day,
      ground,
      work,
      buildings: null
    });
    expect(
      aerialBracket([whole('2016-06-25', 'overgrown'), whole('2018-08-04', 'bare', 'seen')], 1)
        .bracket
    ).toEqual({ from: '2016-06-25', to: '2018-08-04' });
    // Two of five buildings with plants is not the photo with plants.
    const few: AerialReading[] = [
      {
        source: 'naip',
        day: '2016-06-25',
        ground: 'overgrown',
        work: 'not-seen',
        buildings: ['A', 'B']
      },
      {
        source: 'naip',
        day: '2016-06-25',
        ground: 'old-building',
        work: 'not-seen',
        buildings: ['C', 'D', 'E']
      },
      whole('2018-08-04', 'bare', 'seen')
    ];
    expect(aerialBracket(few, 5).bracket).toBeNull();
  });

  const photo = (day: string, ground: string, work = 'not-seen'): AerialReading => ({
    source: 'naip',
    day,
    ground,
    work,
    buildings: null
  });

  it('takes the next cleared photo after one with plants, not an earlier bare one', () => {
    const series = [
      photo('2012-05-20', 'bare'),
      photo('2014-06-08', 'overgrown'),
      photo('2016-06-25', 'overgrown'),
      photo('2018-08-04', 'overgrown'),
      photo('2020-05-24', 'bare', 'seen')
    ];
    expect(aerialBracket(series, 1).bracket).toEqual({ from: '2018-08-04', to: '2020-05-24' });
  });

  it('gives none for an early bare photo with no plants before it', () => {
    const series = [photo('2018-08-04', 'bare'), photo('2020-05-24', 'bare', 'seen')];
    expect(aerialBracket(series, 1).bracket).toBeNull();
  });

  it('skips a pair whose cleared photo is before 2018, and takes the first pair after', () => {
    const series = [
      photo('2014-06-08', 'overgrown'),
      photo('2016-06-25', 'bare', 'seen'),
      photo('2018-08-04', 'overgrown'),
      photo('2020-05-24', 'bare', 'seen'),
      photo('2022-05-18', 'overgrown'),
      photo('2024-05-20', 'bare', 'seen')
    ];
    expect(aerialBracket(series, 1).bracket).toEqual({ from: '2018-08-04', to: '2020-05-24' });
  });

  it('takes neighbouring usable photos only: one it cannot read between is passed over', () => {
    const series = [
      photo('2016-06-25', 'overgrown'),
      photo('2018-08-04', 'cannot-tell', 'cannot-tell'),
      photo('2020-05-24', 'bare', 'seen')
    ];
    expect(aerialBracket(series, 1).bracket).toEqual({ from: '2016-06-25', to: '2020-05-24' });
    const broken = [
      photo('2016-06-25', 'overgrown'),
      photo('2018-08-04', 'finished-building'),
      photo('2020-05-24', 'bare', 'seen')
    ];
    expect(aerialBracket(broken, 1).bracket).toBeNull();
  });

  it('reads buildings read apart as the photo, by most buildings', () => {
    const apart = (
      day: string,
      ground: string,
      labels: string,
      work = 'not-seen'
    ): AerialReading => ({
      source: 'naip',
      day,
      ground,
      work,
      buildings: labels.split('')
    });
    const series = [
      apart('2018-08-04', 'overgrown', 'ABC'),
      apart('2018-08-04', 'bare', 'D'),
      apart('2020-05-24', 'overgrown', 'A'),
      apart('2020-05-24', 'bare', 'BCD'),
      apart('2022-05-18', 'bare', 'ABCD', 'seen')
    ];
    expect(aerialBracket(series, 4).bracket).toEqual({ from: '2018-08-04', to: '2020-05-24' });
  });

  it('gives none, with the reason, when no photo with plants comes before one cleared', () => {
    const r = aerialBracket(
      calibration.filter((x) => (x.day ?? '') >= '2022'),
      11
    );
    expect(r.bracket).toBeNull();
    expect(r.reason).toBe('no aerial photo with plants before one with bare ground or work seen');
  });
});

describe('satelliteClearing', () => {
  const bracket = { from: '2020-05-24', to: '2022-05-18' };
  const series = (file: string) =>
    judgePasses(readPasses(join(import.meta.dirname, '../test/fixtures', file)));
  const days = (c: ReturnType<typeof satelliteClearing>) =>
    c.clearing ? [c.clearing.lastBefore.day, c.clearing.firstAfter.day] : null;

  it("gives R34's numbers", () => {
    expect(CLEARING_RULES).toEqual({ fallShare: 0.2, holdDays: 120, monthSpread: 1 });
  });

  it("finds La Salle's clearing in summer 2020 with calibration 1's control", () => {
    const c = satelliteClearing(series('la-salle-sentinel-calibration.csv'), bracket);
    expect(c.reason).toBeNull();
    expect(c.points.map((p) => [p.lastBefore?.day, p.firstAfter?.day])).toEqual([
      ['2020-06-28', '2020-09-06'],
      ['2020-06-08', '2020-06-13']
    ]);
    expect(days(c)).toEqual(['2020-06-08', '2020-09-06']);
  });

  it("records what the trial's control gives: point 2 sees no fall until late 2021", () => {
    // Recorded, not wanted, and not tuned to. Point 1 gives 13 to 18 June 2020. Point 2 (the
    // scrub south-east of 4591D150) browns far more in the autumn of 2020 than in 2017 to 2019,
    // so the site stands above its months there until the winter, and the first fall held 120
    // days is in November 2021. See the task 8 report.
    const c = satelliteClearing(series('la-salle-sentinel.csv'), bracket);
    expect(c.points.map((p) => [p.lastBefore?.day, p.firstAfter?.day])).toEqual([
      ['2020-06-13', '2020-06-18'],
      ['2021-10-16', '2021-11-20']
    ]);
    expect(days(c)).toEqual(['2020-06-13', '2021-11-20']);
  });

  it('proposes nothing in 2018 or 2019, where the photos show no clearing', () => {
    for (const file of ['la-salle-sentinel.csv', 'la-salle-sentinel-calibration.csv']) {
      const c = satelliteClearing(series(file), { from: '2018-08-04', to: '2020-05-24' });
      expect(c.clearing).toBeNull();
      expect(c.reason).toMatch(/^point \d: /);
    }
  });

  it('proposes nothing with no bracket, and gives the two passes to read', () => {
    const judged = series('la-salle-sentinel-calibration.csv');
    expect(satelliteClearing(judged, null)).toEqual({
      clearing: null,
      points: [],
      reason: 'no bracket from the aerial readings'
    });
    const c = satelliteClearing(judged, bracket);
    expect(proposedPasses(c).map((p) => p.day)).toEqual(days(c));
    expect(proposedPasses(satelliteClearing(judged, null))).toEqual([]);
  });

  it("takes the baseline only from passes before the bracket's start, and says what it skips", () => {
    // 2018 and 2019 green, 2020 dry from June; the bracket starts in March 2020, so June 2020's
    // baseline is May to July of 2018 and 2019.
    const months = [1, 2, 3, 4, 5, 6, 7, 8, 9, 11, 12];
    const year = (y: number, ratio: number, only = months) =>
      only.map((m) => pass(`${y}-${String(m).padStart(2, '0')}-15`, ratio * 0.5, 0.5));
    const judged = judgePasses([
      ...year(2018, 0.8),
      ...year(2019, 0.8),
      ...year(2020, 0.8, [1, 2, 3, 4, 5]),
      ...year(2020, 0.3, [6, 7, 8, 9, 10, 11, 12]),
      ...year(2021, 0.3, [1, 2, 3])
    ]);
    const c = satelliteClearing(judged, { from: '2020-03-01', to: '2021-03-31' });
    expect(c.points[0].lastBefore?.day).toBe('2020-05-15');
    expect(c.points[0].firstAfter?.day).toBe('2020-06-15');
    expect(c.points[0].skipped).toEqual([]);
    // Move the bracket's start to before any pass: nothing has a baseline.
    const none = satelliteClearing(judged, { from: '2018-01-01', to: '2021-03-31' });
    expect(none.points[0].skipped.length).toBeGreaterThan(0);
    expect(none.clearing).toBeNull();
    // With the start in 2019, 2019's own green months are not a baseline for 2019's passes, and
    // 2020's dry months never enter 2021's.
    const early = satelliteClearing(judged, { from: '2019-06-01', to: '2021-03-31' });
    expect(early.points[0].firstAfter?.day).toBe('2020-06-15');
    expect(early.points[0].skipped).toEqual([]);
  });

  it('fails a hold with no kept pass in its 120 days', () => {
    const judged = judgePasses([
      ...[2018, 2019].flatMap((y) =>
        Array.from({ length: 12 }, (_, m) =>
          pass(`${y}-${String(m + 1).padStart(2, '0')}-15`, 0.4, 0.5)
        )
      ),
      pass('2020-05-15', 0.4, 0.5),
      pass('2020-06-15', 0.2, 0.5)
    ]);
    const c = satelliteClearing(judged, { from: '2020-01-01', to: '2020-12-31' });
    expect(c.points[0].firstAfter).toBeNull();
    expect(c.clearing).toBeNull();
  });

  it('gives none when any one point gives none', () => {
    // Point 2 dries with the site, so the site never falls 20% below its own months there.
    const year = (y: number, fall: boolean) =>
      Array.from({ length: 12 }, (_, m) => {
        const day = `${y}-${String(m + 1).padStart(2, '0')}-15`;
        const site = fall && m >= 5 ? 0.2 : 0.4;
        return { ...pass(day, site, 0.5), controlPoints: [0.5, fall && m >= 5 ? 0.25 : 0.5] };
      });
    const judged = judgePasses([
      ...year(2018, false),
      ...year(2019, false),
      ...year(2020, true),
      ...year(2021, true)
    ]);
    const c = satelliteClearing(judged, { from: '2020-01-01', to: '2021-12-31' });
    expect(c.points[0].firstAfter?.day).toBe('2020-06-15');
    expect(c.points[0].lastBefore?.day).toBe('2020-05-15');
    expect(c.points[1].firstAfter).toBeNull();
    expect(c.clearing).toBeNull();
    expect(c.reason).toBe(
      'point 2: no kept pass in the bracket 20% below its months, held 120 days'
    );
  });
});

describe('readPasses', () => {
  it("reads fetch.py's sentinel.csv", () => {
    const dir = mkdtempSync(join(tmpdir(), 'greenness-'));
    try {
      const path = join(dir, 'sentinel.csv');
      writeFileSync(
        path,
        'day,image,link,site_greenness,control_greenness,control_1,control_2,cloud_share\n' +
          '2020-06-08,S2B_X,https://earth-search.aws.element84.com/v1/x,0.452,0.451,0.4,0.502,0.0\n'
      );
      expect(readPasses(path)).toEqual([
        {
          day: '2020-06-08',
          image: 'S2B_X',
          link: 'https://earth-search.aws.element84.com/v1/x',
          siteGreenness: 0.452,
          controlGreenness: 0.451,
          controlPoints: [0.4, 0.502],
          cloudShare: 0
        }
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('refuses a file with another header', () => {
    const dir = mkdtempSync(join(tmpdir(), 'greenness-'));
    try {
      const path = join(dir, 'sentinel.csv');
      writeFileSync(path, 'date,ndvi\n2020-06-08,0.4\n');
      expect(() => readPasses(path)).toThrow(/header/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('greennessCommand', () => {
  it("prints every pass judged from the role's own sentinel.csv, and exits 2 with none", () => {
    const dir = mkdtempSync(join(tmpdir(), 'greenness-'));
    try {
      const out: string[] = [];
      const err: string[] = [];
      const run = () =>
        greennessCommand({
          cacheDir: dir,
          site: '0001001',
          role: 'second',
          out: (l) => out.push(l),
          err: (l) => err.push(l)
        });
      expect(run()).toBe(2);
      expect(err[0]).toContain(join('0001001', 'second', 'sentinel.csv'));
      mkdirSync(join(dir, '0001001', 'first'), { recursive: true });
      writeFileSync(join(dir, '0001001', 'first', 'sentinel.csv'), 'not this one\n');
      expect(run()).toBe(2);
      mkdirSync(join(dir, '0001001', 'second'));
      writeFileSync(
        join(dir, '0001001', 'second', 'sentinel.csv'),
        'day,image,link,site_greenness,control_greenness,control_1,cloud_share\n' +
          '2020-06-08,A,https://earth-search.aws.element84.com/v1/a,0.45,0.45,0.45,0\n' +
          '2020-06-18,B,https://earth-search.aws.element84.com/v1/b,0.18,0.45,0.45,0.2\n'
      );
      expect(run()).toBe(0);
      expect(out).toEqual([
        'day         ratio  site   control  cloud  judged           image',
        '2020-06-08  1.00   0.450  0.450    0.000  kept             A',
        '2020-06-18  0.40   0.180  0.450    0.200  cloud            B',
        '2 passes, 1 kept',
        'bracket: none: no second/readings.json',
        'clearing: none proposed'
      ]);
      // The bracket comes from the role's own aerial readings.
      out.length = 0;
      writeFileSync(
        join(dir, '0001001', 'second', 'readings.json'),
        JSON.stringify({
          readings: [
            {
              source: 'naip',
              day: '2018-06-01',
              ground: 'overgrown',
              work: 'not-seen',
              buildings: null
            },
            { source: 'naip', day: '2022-06-01', ground: 'bare', work: 'seen', buildings: null }
          ]
        })
      );
      expect(run()).toBe(0);
      expect(out.slice(-4)).toEqual([
        'bracket: 2018-06-01 to 2022-06-01',
        'point 1: 1 passes in the bracket skipped, no baseline (2020-06-08 first)',
        'point 1: none: no kept pass in the bracket 20% below its months, held 120 days',
        'clearing: none: point 1: no kept pass in the bracket 20% below its months, held 120 days'
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
