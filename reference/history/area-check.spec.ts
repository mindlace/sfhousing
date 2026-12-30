import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { claim, kase, permit } from '../group/fixture';
import type { DerivedItem, Subject } from '../lib/claim';
import { writeBuckets, writeJson } from '../lib/store';
import { downtownPlanCheck, largestJobs, missingCompletions } from './area-check';
import { areaCheckCommand, areaJobsCommand, areaMissingCommand } from './ask-area';
import { historyRepo } from './history-repo';
import { projectsDir, thingsDir } from './output';
import type { SpaceJob } from './space-jobs';

const roots: string[] = [];
afterAll(() => roots.forEach((r) => rmSync(r, { recursive: true, force: true })));

const item = (o: Partial<DerivedItem> & Pick<DerivedItem, 'id' | 'about'>): DerivedItem => ({
  origin: 'derived',
  event: 'history-thing',
  when: null,
  rawWhen: null,
  implausible: null,
  figures: {},
  values: {},
  link: null,
  rule: { id: 'test', version: 1 },
  from: ['c'],
  ...o
});

interface Made {
  about: Subject;
  kind?: string;
  state?: string;
  lots?: string;
  usesAfter?: string;
  firstHeardOf?: string;
  /** The names of its figures, their square feet and, where told, the source that states each. */
  areas?: [string, number, string?][];
  /** Its events and the day of each. */
  events?: [string, string][];
}
interface Repo {
  root: string;
  dataDir: string;
}

const nameOf = (a: Subject): string => `${a.type}:${a.id}`;

/** A repository of the claims, with a written history of the things and projects made. */
function repo(o: {
  things: Made[];
  /** Project id -> its things' keys and its jobs. */
  projects?: Record<
    string,
    { members: string[]; jobs?: SpaceJob[]; values?: Record<string, string> }
  >;
  claims?: Parameters<typeof historyRepo>[1];
}): Repo {
  const root = mkdtempSync(join(tmpdir(), 'area-check-'));
  roots.push(root);
  const claims = o.claims ?? [claim('datasf-permits-named', permit('none'), 'filed')];
  const dataDir = historyRepo(root, claims);

  const things = o.things.map((t) =>
    item({
      id: `thing#${nameOf(t.about)}`,
      about: t.about,
      values: {
        kind: t.kind ?? 'building',
        state: t.state ?? 'open',
        lots: t.lots ?? '',
        ...(t.usesAfter ? { usesAfter: t.usesAfter } : {}),
        ...(t.firstHeardOf ? { firstHeardOf: t.firstHeardOf } : {})
      }
    })
  );
  const events = o.things.flatMap((t) =>
    (t.events ?? []).map(([event, day], i) =>
      item({
        id: `event#${nameOf(t.about)}:${event}#${i}`,
        about: t.about,
        event: 'history-event',
        when: { day },
        values: { event }
      })
    )
  );
  const figures = o.things.flatMap((t) =>
    (t.areas ?? []).map(([figure, value, source], i) =>
      item({
        id: `figure#${nameOf(t.about)}:${figure}#${i}`,
        about: t.about,
        event: 'history-figure',
        figures: { value },
        values: {
          figure,
          ...(source ? { claimed: JSON.stringify([{ claim: `${source}#1:x`, value }]) } : {})
        }
      })
    )
  );
  const projects = Object.entries(o.projects ?? {});
  const write = (dir: string, folders: Record<string, DerivedItem[]>): void => {
    const files = Object.fromEntries(
      Object.entries(folders).map(([folder, items]) => [
        folder,
        writeBuckets(join(dir, folder), new Map([['all', items]]), [])
      ])
    );
    writeJson(join(dir, 'manifest.json'), { form: 1, key: 'k', quality: 11, files });
  };
  write(thingsDir(dataDir), { things, events, figures });
  write(projectsDir(dataDir), {
    projects: projects.map(([id, p]) =>
      item({
        id: `history#${id}`,
        about: { type: 'project', id },
        event: 'history-project',
        values: { ...p.values, ...(p.jobs ? { spaceJobs: JSON.stringify(p.jobs) } : {}) }
      })
    ),
    members: projects.flatMap(([id, p]) =>
      p.members.map((key) => {
        const [type, ...rest] = key.split(':');
        return item({
          id: `history-member#${key}`,
          about: { type: type as Subject['type'], id: rest.join(':') },
          event: 'link',
          link: { type: 'project', id }
        });
      })
    )
  });
  return { root, dataDir };
}

function file(root: string, path: string, text: string): void {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), text);
}

const lines = (): { out: string[]; io: { out: (l: string) => void; err: (l: string) => void } } => {
  const out: string[] = [];
  return { out, io: { out: (l) => out.push(l), err: (l) => out.push(l) } };
};

const SHA = 'a'.repeat(64);

describe('downtownPlanCheck', () => {
  const office = (project: string, o: object = {}) => ({
    page: 47,
    project,
    address: project,
    zoning: 'C-3-O',
    year: 2006,
    squareFeet: 200000,
    ...o
  });
  const NAMES = [
    'over',
    'near',
    'named',
    'mixed',
    'whole',
    'converted',
    'stays',
    'spoken-twice',
    'two',
    'partly',
    'none',
    'allocated',
    'planned',
    'empty-case'
  ];
  const entry = (
    address: string,
    things: string[],
    why: string | null = null,
    kase: string | null = null
  ) => ({ address, year: 2006, things, case: kase, why });
  const ENTRIES: ReturnType<typeof entry>[] = [
    // The record states a size: its case is not read.
    entry('over', ['permit:OVER'], null, 'case:ALLOCATED'),
    entry('near', ['permit:NEAR'], 'once thought off'),
    entry('named', ['permit:NAMED'], 'a part stands on federal land'),
    entry('mixed', ['permit:MIXED']),
    entry('whole', ['permit:WHOLE']),
    entry('converted', ['permit:CONVERTED']),
    entry('stays', ['permit:STAYS']),
    entry('spoken-twice', ['permit:TWICE']),
    entry('two', ['permit:CONVERTED', 'permit:SMALL']),
    entry('partly', ['permit:NEAR', 'permit:LATER']),
    entry('none', [], 'federal land'),
    entry('allocated', ['permit:STAYS'], null, 'case:ALLOCATED'),
    entry('planned', ['permit:LATER'], null, 'case:PLANNED'),
    entry('empty-case', ['permit:STAYS'], null, 'case:EMPTY')
  ];
  const made = (entries: object[] = ENTRIES): Repo => {
    const built = (id: string, ...areas: [string, number, string?][]): Made => ({
      about: permit(id),
      areas
    });
    const altered = (id: string, ...areas: [string, number, string?][]): Made => ({
      about: permit(id),
      kind: 'space-alteration',
      areas
    });
    const r = repo({
      things: [
        built('OVER', ['floorAreaAfter:office', 252000]),
        built('NEAR', ['floorAreaAfter:office', 150001], ['floorAreaAfter:parking', 90000]),
        built('NAMED', ['floorAreaAfter:office', 100000]),
        // The building is large enough, its offices are not.
        built('MIXED', ['floorAreaAfter:office', 140000], ['floorAreaAfter:retail', 60000]),
        // The uses it states, or the whole with no use given: the larger, never the two summed.
        built('WHOLE', ['floorAreaAfter:unknown', 210000], ['floorAreaAfter:retail', 5000]),
        // What stays is not what the work made.
        altered(
          'CONVERTED',
          ['floorAreaConverted:office', 190000],
          ['floorAreaAfter:office', 500000],
          ['floorAreaBefore:office', 310000]
        ),
        altered('STAYS', ['floorAreaAfter:office', 200000]),
        // One area as two sources word it, and offices made into something else.
        altered(
          'TWICE',
          ['floorAreaAdded:office', 180000, 'datasf-planning-projects'],
          ['floorAreaConverted:office', 180000, 'datasf-permits-named'],
          ['floorAreaAdded:office', 5000, 'datasf-permits-named'],
          ['floorAreaConvertedFrom:office', 990000, 'hand-offices-lost']
        ),
        built('SMALL', ['floorAreaAfter:office', 20000]),
        // The allocation comes before Planning's floor area, its entries together.
        {
          about: kase('ALLOCATED'),
          kind: 'planning-case',
          areas: [
            ['officeAllocated', 190000],
            ['officeAllocated', 15000],
            ['floorAreaAfter:office', 53000]
          ]
        },
        {
          about: kase('PLANNED'),
          kind: 'planning-case',
          areas: [['floorAreaAfter:office', 195000]]
        },
        { about: kase('EMPTY'), kind: 'planning-case', areas: [['floorAreaAfter:retail', 195000]] }
      ]
    });
    file(
      r.root,
      'reference/known/downtown-plan-2009.json',
      JSON.stringify({
        document: { source: 's', sha256: SHA },
        offices: [
          ...NAMES.map((n) => office(n)),
          office('early', { year: 2004 }),
          office('late', { year: 2010 }),
          office('small', { squareFeet: 99999 })
        ],
        shops: [],
        hotels: [],
        conversions: [],
        totals: []
      })
    );
    file(r.root, 'reference/known/downtown-plan-check.json', JSON.stringify({ rows: entries }));
    return r;
  };

  it('judges a new building by its offices and an alteration by what it makes', () => {
    const r = made();
    expect(
      downtownPlanCheck(r.root, r.dataDir).map((x) => [
        x.name,
        x.stated,
        x.within,
        x.things.map((t) => t.basis).join()
      ])
    ).toEqual([
      ['over', 252000, false, 'office after'],
      ['near', 150001, true, 'office after'],
      ['named', 100000, false, 'office after'],
      ['mixed', 140000, false, 'office after'],
      ['whole', 210000, true, 'whole after'],
      ['converted', 190000, true, 'office added or converted'],
      ['stays', null, false, ''],
      ['spoken-twice', 185000, true, 'office added or converted'],
      ['two', 210000, true, 'office added or converted,office after'],
      // A part with no size leaves the row unjudged, however near the rest comes.
      ['partly', 150001, false, 'office after,'],
      ['none', null, false, ''],
      ['allocated', 205000, true, ''],
      ['planned', 195000, true, ''],
      ['empty-case', null, false, '']
    ]);
    const approved = downtownPlanCheck(r.root, r.dataDir).filter((x) => x.approved !== null);
    expect(approved.map((x) => [x.name, x.approved])).toEqual([
      [
        'allocated',
        { case: 'case:ALLOCATED', squareFeet: 205000, record: 'the office allocation' }
      ],
      ['planned', { case: 'case:PLANNED', squareFeet: 195000, record: "Planning's floor area" }]
    ]);
  });

  it('names a plan row with no entry, and an entry with no plan row', () => {
    const without = made(ENTRIES.slice(1));
    expect(() => downtownPlanCheck(without.root, without.dataDir)).toThrow(
      'reference/known/downtown-plan-check.json: no entry for over, 2006'
    );
    const beside = made([...ENTRIES, { ...entry('early', []), year: 2004 }]);
    expect(() => downtownPlanCheck(beside.root, beside.dataDir)).toThrow(
      'reference/known/downtown-plan-check.json: early, 2004 is no row of the plan that is checked'
    );
  });

  it('refuses a record named twice in one row', () => {
    const r = made([entry('over', ['permit:OVER', 'permit:OVER']), ...ENTRIES.slice(1)]);
    expect(() => downtownPlanCheck(r.root, r.dataDir)).toThrow(/permit:OVER: named twice/);
  });

  it('is printed part by part, and exits 1 while a building is off with no reason', () => {
    const r = made();
    const { out, io } = lines();
    expect(areaCheckCommand({ repoRoot: r.root, dataDir: r.dataDir, args: [], ...io })).toBe(1);
    expect(out).toContain(
      '2006 over: report 200000 history 252000 (permit:OVER 252000 office after) off'
    );
    expect(out).toContain(
      '2006 near: report 200000 history 150001 (permit:NEAR 150001 office after) within;' +
        ' why: once thought off'
    );
    expect(out).toContain(
      '2006 two: report 200000 history 210000' +
        ' (permit:CONVERTED 190000 office added or converted; permit:SMALL 20000 office after)' +
        ' within'
    );
    expect(out).toContain('2006 stays: report 200000 history - (permit:STAYS no size) off');
    expect(out).toContain(
      '2006 partly: report 200000 history 150001' +
        ' (permit:NEAR 150001 office after; permit:LATER not held) off'
    );
    expect(out).toContain('2006 none: report 200000 history - (-) has a reason; why: federal land');
    expect(out).toContain(
      '2006 allocated: report 200000 history 205000 (permit:STAYS no size;' +
        ' approved, not built: the office allocation of case:ALLOCATED) within'
    );
    expect(out.at(-1)).toBe(
      'office buildings 14 within 7 (2 on an approved size) with a reason 2 off 5'
    );
  });
});

describe('largestJobs', () => {
  const alteration = (id: string, o: Partial<Made> = {}): Made => ({
    about: permit(id),
    kind: 'alteration',
    events: [['permit-filed', '2010-01-02']],
    ...o
  });
  const job = (permits: string[], counted: string, o: Partial<SpaceJob> = {}): SpaceJob => ({
    permits,
    counted,
    state: 'open',
    ...o
  });
  const cost = (id: string, figures: Record<string, number>) =>
    claim('datasf-permits-named', permit(id), 'status', {
      figures,
      values: { streetNumber: id, streetName: 'Main', streetSuffix: 'St' }
    });
  const made = (): Repo =>
    repo({
      things: [
        alteration('CHEAP', { areas: [['floorAreaAdded:office', 500]] }),
        alteration('DEAR', { areas: [['floorAreaAdded:office', 500]] }),
        // One floor from its two sides: offices before the work, homes after it.
        alteration('LARGE', {
          areas: [
            ['floorAreaConvertedFrom:office', 900],
            ['floorAreaConverted:housing', 900]
          ]
        }),
        // Counted by its stories: the other permit's area is the job's stated change.
        alteration('TALL'),
        alteration('BESIDE', { areas: [['floorAreaAdded:retail', 700]] }),
        alteration('SILENT'),
        alteration('UNDATED', { events: [] }),
        alteration('OLD', {
          areas: [['floorAreaAdded:office', 9000]],
          events: [['permit-completed', '2004-12-31']]
        })
      ],
      claims: [
        cost('CHEAP', { estimatedCost: 10 }),
        cost('DEAR', { estimatedCost: 1, revisedCost: 99 }),
        cost('LARGE', { estimatedCost: 5 }),
        cost('SILENT', { estimatedCost: 1000 })
      ],
      projects: {
        a: {
          members: ['permit:CHEAP', 'permit:DEAR', 'permit:LARGE'],
          jobs: [
            job(['CHEAP'], 'CHEAP'),
            job(['DEAR'], 'DEAR'),
            job(['LARGE'], 'LARGE', { state: 'delivered' })
          ]
        },
        b: {
          members: ['permit:TALL', 'permit:SILENT', 'permit:OLD', 'permit:UNDATED'],
          jobs: [
            job(['TALL'], 'TALL', { elsewhere: ['BESIDE'] }),
            job(['SILENT'], 'SILENT'),
            job(['OLD'], 'OLD'),
            job(['UNDATED'], 'UNDATED')
          ]
        },
        c: {
          members: ['permit:BESIDE'],
          jobs: [job(['BESIDE'], 'BESIDE', { elsewhere: ['TALL'] })]
        }
      }
    });

  const short = (j: { permits: string[]; squareFeet: number | null; cost: number | null }) => [
    j.permits.join('+'),
    j.squareFeet,
    j.cost
  ];

  it('ranks the jobs since 2005 by stated change, and apart by cost those that state none', () => {
    const r = made();
    const { largest, unsized, neither, undated } = largestJobs(r.dataDir, 10);
    expect(largest.map(short)).toEqual([
      ['LARGE', 900, 5],
      ['BESIDE+TALL', 700, null],
      ['DEAR', 500, 99],
      ['CHEAP', 500, 10]
    ]);
    expect(unsized.map(short)).toEqual([['SILENT', null, 1000]]);
    expect([neither, undated]).toEqual([0, 1]);
    const two = largestJobs(r.dataDir, 1);
    expect([two.largest.length, two.unsized.length, two.neither]).toEqual([1, 1, 3]);
  });

  it('prints those over several projects first, with what each permit states', () => {
    const r = made();
    const { out, io } = lines();
    expect(areaJobsCommand({ dataDir: r.dataDir, args: ['--top', '2'], ...io })).toBe(0);
    expect(out[0]).toBe('the largest by stated change');
    expect(out[1]).toBe(
      '1. -: changes 700 sq ft, cost -, open, projects b c, permits BESIDE TALL, counted BESIDE'
    );
    expect(out).toContain('  permit BESIDE changes 700: added retail 700');
    expect(out.find((l) => l.startsWith('2. '))).toBe(
      '2. LARGE Main St: changes 900 sq ft, cost 5, delivered, projects a, permits LARGE,' +
        ' counted LARGE'
    );
    expect(out).toContain(
      '  permit LARGE changes 900: converted to housing 900; converted from office 900'
    );
    const at = out.indexOf('the costliest that state no size');
    expect(out[at + 1]).toBe(
      '1. SILENT Main St: changes -, cost 1,000, open, projects b, permits SILENT, counted SILENT'
    );
    expect(out.at(-1)).toBe(
      'jobs since 2005: 5; printed 2 by stated change and 1 that state no size,' +
        ' 1 of them over several projects; in neither list 2; with no dated event 1'
    );
  });

  it('refuses a --top that is not a whole number', () => {
    const r = made();
    const { io } = lines();
    expect(areaJobsCommand({ dataDir: r.dataDir, args: ['--top', 'all'], ...io })).toBe(2);
  });
});

describe('missingCompletions', () => {
  // The office list's rows take permit numbers of twelve digits alone.
  const [LISTED, NO_FLOOR] = ['201501010001', '201501010004'];
  const building = (id: string, lot: string, o: Partial<Made> = {}): Made => ({
    about: permit(id),
    lots: lot,
    usesAfter: 'housing,office',
    events: [['permit-filed', '2015-03-04']],
    ...o
  });
  const allocation = (caseId: string | null, permits: string[], completed: number[]) => ({
    page: 14,
    period: '2016-2017',
    caseId,
    printedCase: caseId ?? '-',
    address: 'x',
    apn: '',
    squareFeet: 1,
    motion: null,
    status: 'complete',
    completed,
    permits,
    comment: null
  });
  const rollRow = (year: number, parcel: string, built: string, area: string): string =>
    `${year},${parcel},${built},${area}`;

  const allocations = (statuses: object[]) => ({
    document: { source: 's', sha256: SHA, updated: '2026-01-05' },
    rows: [],
    years: [],
    statuses,
    totals: [],
    closing: { small: 0, large: 0 }
  });
  /** The build's lock and raw files: the roll, and the lot file of the lots and parcels. */
  const rawSources = (
    root: string,
    o: { roll: string[]; lots: string[]; parcels?: Record<string, string> }
  ): void => {
    const source = (id: string, name: string, text: string) => {
      file(root, `raw/${name}`, text);
      const f = { url: 'u', sha256: name, bytes: text.length, archiveKey: name, name };
      return { id, files: [f] };
    };
    const parcels = [
      ...o.lots.map((lot) => [lot, lot]),
      ...Object.entries(o.parcels ?? {}).map(([parcel, lot]) => [lot, parcel])
    ];
    writeJson(join(root, 'pipeline/sources.lock.json'), {
      sources: [
        source('datasf-assessor-roll', 'roll-1', o.roll.join('\n')),
        source(
          'datasf-parcel-attrs',
          'parcels',
          [
            'mapblklot,blklot,active,centroid_latitude,centroid_longitude',
            ...parcels.map(([lot, parcel]) => `${lot},${parcel},true,,`)
          ].join('\n')
        )
      ]
    });
  };

  const made = (): Repo => {
    const r = repo({
      things: [
        building(LISTED, '1000001'),
        building('BY-CASE', '1000002'),
        // Its case is all the list says of it, but the roll shows it standing too.
        building('CASE-AND-ROLL', '1000010'),
        building('ON-ROLL', '1000003'),
        building(NO_FLOOR, '1000004'),
        // The floor on its lot is an older building's.
        building('OLDER', '1000005'),
        building('DONE', '1000006', {
          state: 'delivered',
          events: [['permit-completed', '2020-01-01']]
        }),
        building('HOMES', '1000006', { usesAfter: 'housing' }),
        building('ENDED', '1000006', { state: 'ENDED' }),
        building('BY-FIGURE', '1000007', {
          usesAfter: undefined,
          areas: [['floorAreaAfter:retail', 100]]
        }),
        { about: kase('C'), kind: 'planning-case' },
        // Not judged, one for each reason.
        building('NO-DAY', '1000003', { events: [] }),
        building('NO-LOT', ''),
        building('NO-ROW', '1000008'),
        building('NO-YEAR', '1000009')
      ],
      projects: { p: { members: ['case:C', 'permit:BY-CASE', 'permit:CASE-AND-ROLL'] } },
      claims: [
        claim('datasf-permits-named', permit('ON-ROLL'), 'status', {
          values: { streetNumber: '300', streetName: 'Toni Stone', streetSuffix: 'Cg' }
        })
      ]
    });
    file(
      r.root,
      'reference/hand/office-allocations.json',
      JSON.stringify(
        allocations([
          allocation(null, [LISTED], [2018, 2019]),
          allocation('C', [], []),
          // These reach no record.
          allocation('NONE', [], [2019]),
          allocation(null, ['201501019999'], [2019]),
          { ...allocation(null, [NO_FLOOR], [2019]), status: 'under-construction' }
        ])
      )
    );
    rawSources(r.root, {
      roll: [
        'closed_roll_year,parcel_number,year_property_built,property_area',
        rollRow(2025, '1000003', '2024', '300000.0'),
        // A condominium parcel of the same land lot.
        rollRow(2025, '1000903', '2024', '19119.0'),
        rollRow(2024, '1000003', '2024', '5.0'),
        rollRow(2025, '1000004', '', '0.0'),
        rollRow(2025, '1000005', '1925', '4000.0'),
        // Shown standing, but finished, of homes alone, or ended.
        rollRow(2025, '1000006', '2020', '900.0'),
        rollRow(2025, '1000007', '2020', '100.0'),
        rollRow(2025, '1000009', '', '500.0'),
        rollRow(2025, '1000010', '2021', '80.0')
      ],
      lots: ['1000003', '1000004', '1000005', '1000006', '1000007', '1000009', '1000010'],
      parcels: { '1000903': '1000003' }
    });
    return r;
  };
  const find = (r: Repo) =>
    missingCompletions({ dataDir: r.dataDir, repoRoot: r.root, rawDir: join(r.root, 'raw') });

  it('lists an open building with work space that a source shows standing', async () => {
    const { missing, unjudged } = await find(made());
    expect(unjudged).toEqual({
      noDay: 1,
      noLot: 1,
      noRollRow: 1,
      noYearBuilt: 1,
      rowsWithNoRecord: 2
    });
    expect(missing).toMatchObject([
      {
        thing: 'permit:ON-ROLL',
        address: '300 Toni Stone Cg',
        why: 'on-the-roll',
        since: 2024,
        rollSquareFeet: 319119,
        lots: ['1000003'],
        replaced: false,
        delivered: []
      },
      {
        thing: 'permit:BY-FIGURE',
        address: '',
        why: 'on-the-roll',
        since: 2020,
        rollSquareFeet: 100,
        lots: ['1000007'],
        replaced: false,
        delivered: []
      },
      {
        thing: 'permit:CASE-AND-ROLL',
        why: 'on-the-roll',
        since: 2021,
        rollSquareFeet: 80
      },
      {
        thing: `permit:${LISTED}`,
        address: '',
        why: 'office-list-complete',
        since: 2019,
        rollSquareFeet: null,
        lots: ['1000001'],
        replaced: false,
        delivered: []
      },
      {
        thing: 'permit:BY-CASE',
        address: '',
        why: 'office-list-by-case',
        since: 2026,
        rollSquareFeet: null,
        lots: ['1000002'],
        replaced: false,
        delivered: []
      }
    ]);
  });

  it('is printed with the square feet of each lot once', async () => {
    const r = made();
    const { out, io } = lines();
    const code = await areaMissingCommand({
      repoRoot: r.root,
      dataDir: r.dataDir,
      rawDir: join(r.root, 'raw'),
      args: [],
      ...io
    });
    expect(code).toBe(0);
    expect(out[0]).toBe(
      'permit:ON-ROLL 300 Toni Stone Cg: on-the-roll since 2024, roll 319119 sq ft'
    );
    expect(out).toContain(
      "permit:BY-CASE -: on the office list by its project's case alone since 2026, roll -"
    );
    expect(out.slice(-4)).toEqual([
      'missing 4 records on 4 lines, on the roll 319299 sq ft, with no roll figure 1',
      'apart, on lots with a delivered building: 0 records on 0 lines, on the roll 0 sq ft,' +
        ' with no roll figure 0',
      "apart, on the office list by a project's case alone: 1 records on 1 lines," +
        ' on the roll 0 sq ft, with no roll figure 1',
      'not judged: no dated event 1, no matched lot 1, no roll row 1, floor with no year built 1;' +
        ' complete office rows that reach no record 2'
    ]);
  });

  it('lists the open filings of one lot on one line, the replaced one marked where told', async () => {
    const filing = (id: string, lot: string, day: string): Made =>
      building(id, lot, {
        firstHeardOf: `permit-filed ${day}`,
        events: [['permit-filed', day]]
      });
    const r = repo({
      things: [
        filing('OLD', '1000001', '2015-01-01'),
        filing('NEW', '1000001', '2016-01-01'),
        filing('ONE', '1000002', '2015-01-01'),
        filing('OTHER', '1000002', '2016-01-01'),
        // Replaced by a filing of another project.
        filing('FIRST', '1000003', '2015-01-01'),
        filing('SECOND', '1000003', '2016-01-01')
      ],
      projects: {
        a: {
          members: ['permit:OLD', 'permit:NEW'],
          values: { replacedWithin: JSON.stringify([['permit:NEW', 'permit:OLD']]) }
        },
        b: { members: ['permit:ONE', 'permit:OTHER'] },
        c: { members: ['permit:FIRST'], values: { replacedBy: '["d"]' } },
        d: { members: ['permit:SECOND'], values: { replaces: '["c"]' } }
      }
    });
    const columns = 'closed_roll_year,parcel_number,year_property_built,property_area';
    const lots = ['1000001', '1000002', '1000003'];
    rawSources(r.root, {
      roll: [columns, ...lots.map((lot) => rollRow(2025, lot, '2020', '1000.0'))],
      lots
    });
    file(r.root, 'reference/hand/office-allocations.json', JSON.stringify(allocations([])));
    const { out, io } = lines();
    await areaMissingCommand({
      repoRoot: r.root,
      dataDir: r.dataDir,
      rawDir: join(r.root, 'raw'),
      args: [],
      ...io
    });
    const shown = 'on-the-roll since 2020, roll 1000 sq ft';
    expect(out).toEqual([
      `permit:FIRST - (replaced), permit:SECOND -: ${shown}`,
      `permit:NEW -, permit:OLD - (replaced): ${shown}`,
      `permit:ONE -, permit:OTHER -: ${shown}, both open`,
      'missing 6 records on 3 lines, on the roll 3000 sq ft, with no roll figure 0',
      'apart, on lots with a delivered building: 0 records on 0 lines, on the roll 0 sq ft,' +
        ' with no roll figure 0',
      "apart, on the office list by a project's case alone: 0 records on 0 lines," +
        ' on the roll 0 sq ft, with no roll figure 0',
      'not judged: no dated event 0, no matched lot 0, no roll row 0, floor with no year built 0;' +
        ' complete office rows that reach no record 0'
    ]);
  });

  it("says a line stands by a record the list names, not by another's case", async () => {
    const r = repo({
      things: [
        { about: kase('C'), kind: 'planning-case' },
        building('BY-CASE', '1000001'),
        building(LISTED, '1000001'),
        // By its case alone, on a lot that holds a delivered building.
        building('BESIDE', '1000002'),
        building('DONE', '1000002', {
          state: 'delivered',
          events: [['permit-completed', '2008-01-01']]
        })
      ],
      projects: { p: { members: ['case:C', 'permit:BY-CASE', 'permit:BESIDE'] } }
    });
    rawSources(r.root, {
      roll: ['closed_roll_year,parcel_number,year_property_built,property_area'],
      lots: ['1000001', '1000002']
    });
    file(
      r.root,
      'reference/hand/office-allocations.json',
      JSON.stringify(allocations([allocation(null, [LISTED], [2019]), allocation('C', [], [2020])]))
    );
    const { out, io } = lines();
    await areaMissingCommand({
      repoRoot: r.root,
      dataDir: r.dataDir,
      rawDir: join(r.root, 'raw'),
      args: [],
      ...io
    });
    const none = 'on the roll 0 sq ft, with no roll figure';
    expect(out.slice(0, 5)).toEqual([
      `permit:${LISTED} -, permit:BY-CASE -: office-list-complete since 2019, roll -, both open`,
      "permit:BESIDE -: on the office list by its project's case alone since 2020, roll -," +
        ' lot also holds permit:DONE, completed 2008',
      `missing 2 records on 1 lines, ${none} 1`,
      `apart, on lots with a delivered building: 0 records on 0 lines, ${none} 0`,
      `apart, on the office list by a project's case alone: 1 records on 1 lines, ${none} 1`
    ]);
  });

  it('names the delivered building on a lot, counts those lines apart, each lot once', async () => {
    const done = (id: string, lots: string, day: string): Made =>
      building(id, lots, { state: 'delivered', events: [['permit-completed', day]] });
    const r = repo({
      things: [
        // Three records over three lots, one line: each lot's floor once.
        building('A', '1000001'),
        building('B', '1000001,1000002'),
        building('C', '1000002,1000003'),
        building('D', '1000004'),
        done('D-DONE', '1000004', '2012-05-05'),
        building('201501010005', '1000005'),
        done('E-DONE', '1000005', '2008-01-01')
      ]
    });
    const columns = 'closed_roll_year,parcel_number,year_property_built,property_area';
    rawSources(r.root, {
      roll: [
        columns,
        rollRow(2025, '1000001', '2020', '1.0'),
        rollRow(2025, '1000002', '2020', '20.0'),
        rollRow(2025, '1000003', '2020', '300.0'),
        rollRow(2025, '1000004', '2020', '4000.0')
      ],
      lots: ['1000001', '1000002', '1000003', '1000004', '1000005']
    });
    file(
      r.root,
      'reference/hand/office-allocations.json',
      JSON.stringify(allocations([allocation(null, ['201501010005'], [2019])]))
    );
    const { out, io } = lines();
    await areaMissingCommand({
      repoRoot: r.root,
      dataDir: r.dataDir,
      rawDir: join(r.root, 'raw'),
      args: [],
      ...io
    });
    expect(out.slice(0, 3)).toEqual([
      'permit:D -: on-the-roll since 2020, roll 4000 sq ft,' +
        ' lot also holds permit:D-DONE, completed 2012',
      'permit:A -, permit:B -, permit:C -: on-the-roll since 2020, roll 321 sq ft, all open',
      'permit:201501010005 -: office-list-complete since 2019, roll -,' +
        ' lot also holds permit:E-DONE, completed 2008'
    ]);
    expect(out.slice(3, 5)).toEqual([
      'missing 3 records on 1 lines, on the roll 321 sq ft, with no roll figure 0',
      'apart, on lots with a delivered building: 2 records on 2 lines, on the roll 4000 sq ft,' +
        ' with no roll figure 1'
    ]);
  });

  it('cannot run without the raw roll', async () => {
    const r = made();
    rmSync(join(r.root, 'raw'), { recursive: true });
    const { out, io } = lines();
    const code = await areaMissingCommand({
      repoRoot: r.root,
      dataDir: r.dataDir,
      rawDir: join(r.root, 'raw'),
      args: [],
      ...io
    });
    expect(code).toBe(2);
    expect(out[0]).toContain('npm run pipeline -- fetch --restore');
  });
});
