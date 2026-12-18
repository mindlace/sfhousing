import { describe, expect, it } from 'vitest';
import hand from './fixtures/hand.json';
import handPanel from './fixtures/hand-panel.json';
import { dayOfText, type Recorded } from './days';
import { parseHistoryFile, parsePanelBucket, type HistoryFile } from './file';
import { HOMES_STAGE, NOTES, homesLine } from './copy';
import { Headline } from './count';
import { planHistory } from './lots';
import { panelView, planOf, standTogether, type PanelRow } from './panel';
import { building, demolition, historyFile, planningCase } from './fixtures/build-file';
import { together } from '../../../scripts/history-page/shapes';

// The panel's view of a project, from the hand-built file and its one panel bucket.

const file = parseHistoryFile(hand);
const bucket = parsePanelBucket(handPanel);
const RECORD_DAY = dayOfText(file.record.recordDate);

function project(id: string, f: HistoryFile = file) {
  const found = f.record.projects.find((p) => p.id === id);
  if (!found) throw new Error(`no project ${id}`);
  return found;
}
const viewOf = (id: string, day = RECORD_DAY) =>
  panelView(project(id), bucket[id] ?? [], file, day);
/** A panel event with one source, one way of measuring. */
const event = (name: string, when: Recorded) => ({
  event: name,
  when,
  support: 'single',
  sources: [{ name: 'Planning records' }] as {
    name: string;
    link?: string;
    title?: string;
    quote?: string;
  }[]
});

/** Every row of a track, before the divider and after. */
const rowsOf = (t: { now: PanelRow[]; later: PanelRow[] }) => [...t.now, ...t.later];
const rowNote = (v: ReturnType<typeof viewOf>, id: string) =>
  [...rowsOf(v.tracks.planning), ...rowsOf(v.tracks.permit)].find((r) => r.id === id)?.note ?? null;
const at = (text: string) => dayOfText(text);

describe('panelView', () => {
  it('splits a project into its Planning track and its permit track', () => {
    const v = viewOf('alteration-beside-building');
    expect(v.name).toBe('14 Beside St');
    expect(v.tracks.planning.now.map((r) => r.id)).toEqual(['case:2012-000201PRJ']);
    expect(v.tracks.permit.now.map((r) => r.id)).toEqual([
      'permit:201503020016',
      'permit:201802050017'
    ]);
    expect(v.tracks.planning.now[0].title).toBe('Planning case 2012-000201PRJ');
    expect(v.tracks.permit.now.map((r) => r.title)).toEqual([
      'New building 201503020016',
      'Alteration 201802050017'
    ]);
    expect(v.tracks.planning.now[0].events[0]).toEqual({
      label: 'Application filed',
      when: 'May 7, 2012',
      support: '',
      sources: [
        { name: 'Planning records', links: [], title: 'Hand-built case record', quote: null }
      ]
    });
  });

  it('gives homes at each stage, counted as the headline counts them', () => {
    const v = viewOf('alteration-beside-building');
    // The building's 16 and the City's +7 for the alteration beside it.
    expect(v.homes).toEqual([
      { stage: HOMES_STAGE.appliedFor, homes: 16 },
      { stage: HOMES_STAGE.permitted, homes: 16 },
      { stage: HOMES_STAGE.completed, homes: 23 }
    ]);
    expect(viewOf('demolition-city-loss').homes).toEqual([
      { stage: HOMES_STAGE.removed, homes: 2 }
    ]);
  });

  it('the homes lines give the state on the day', () => {
    const homes = (day: string) => viewOf('alteration-beside-building', at(day)).homes;
    // Nothing yet: no homes line.
    expect(homes('2012-01-01')).toEqual([]);
    expect(homes('2012-06-01')).toEqual([{ stage: HOMES_STAGE.appliedFor, homes: 16 }]);
    expect(homes('2015-04-01')).toEqual([
      { stage: HOMES_STAGE.appliedFor, homes: 16 },
      { stage: HOMES_STAGE.permitted, homes: 16 }
    ]);
    // Certificate 2017-05-15; the City's +7 on 2019-03-11.
    expect(homes('2018-01-01')).toContainEqual({ stage: HOMES_STAGE.completed, homes: 16 });
    expect(homes('2019-03-11')).toContainEqual({ stage: HOMES_STAGE.completed, homes: 23 });
    // A demolition's homes are removed on its completed day.
    expect(viewOf('demolition-city-loss', at('2012-09-30')).homes).toEqual([]);
  });

  it('a stalled project leads with its stalled homes; earlier, they were under way', () => {
    // 30 Van Ness's shape: one tower, permitted 348, begun, paused in Aug 2023.
    const f = historyFile(
      [
        building('permit:201912139539', ['1'], {
          project: 'p',
          homes: 348,
          homesPermitted: 348,
          stories: 47,
          issued: '2020-03-02',
          workBegan: '2020-06-01',
          documents: [{ stated: 'paused', by: { day: '2023-08-15' } }]
        })
      ],
      [{ id: '1' }]
    );
    const homes = (day: string) => panelView(f.record.projects[0], [], f, at(day)).homes;
    expect(homes('2022-06-01')).toEqual([
      { stage: HOMES_STAGE.permitted, homes: 348 },
      { stage: HOMES_STAGE.underWay, homes: 348 }
    ]);
    expect(homes('2026-12-04')).toEqual([
      { stage: HOMES_STAGE.permitted, homes: 348 },
      { stage: HOMES_STAGE.stalled, homes: 348, since: 'Aug 2023' }
    ]);
    expect(homesLine(HOMES_STAGE.underWay, 348)).toBe('Under way: 348 homes');
    expect(homesLine(HOMES_STAGE.stalled, 348, false, 'Aug 2023')).toBe(
      'Stalled: 348 homes, since Aug 2023'
    );
  });

  it('one building finished and one stalled: completed and stalled each counted', () => {
    // 878 La Salle's shape.
    const f = historyFile(
      [
        building('permit:1', ['1'], {
          project: 'p',
          homes: 73,
          homesPermitted: 73,
          issued: '2015-09-21',
          workBegan: '2016-05-01',
          delivered: '2019-04-01',
          certificates: [{ day: '2019-04-01', homes: 73 }]
        }),
        building('permit:2', ['2'], {
          project: 'p',
          homes: 271,
          homesPermitted: 271,
          issued: '2015-09-21',
          workBegan: '2020-06-01',
          documents: [{ stated: 'paused', by: { day: '2024-04-10' } }]
        })
      ],
      [{ id: '1' }, { id: '2' }]
    );
    expect(panelView(f.record.projects[0], [], f, RECORD_DAY).homes).toEqual([
      { stage: HOMES_STAGE.permitted, homes: 344 },
      { stage: HOMES_STAGE.stalled, homes: 271, since: 'Apr 2024' },
      { stage: HOMES_STAGE.completed, homes: 73 }
    ]);
    expect(panelView(f.record.projects[0], [], f, at('2021-01-01')).homes).toEqual([
      { stage: HOMES_STAGE.permitted, homes: 344 },
      { stage: HOMES_STAGE.underWay, homes: 271 },
      { stage: HOMES_STAGE.completed, homes: 73 }
    ]);
  });

  it('several stalls: their homes added, since the earliest', () => {
    const stalled = (id: string, lot: string, homes: number, paused: string) =>
      building(id, [lot], {
        project: 'p',
        homes,
        homesPermitted: homes,
        issued: '2019-01-07',
        workBegan: '2019-06-03',
        documents: [{ stated: 'paused', by: { day: paused } }]
      });
    const f = historyFile(
      [stalled('permit:1', '1', 100, '2023-08-15'), stalled('permit:2', '2', 50, '2022-03-09')],
      [{ id: '1' }, { id: '2' }]
    );
    expect(panelView(f.record.projects[0], [], f, RECORD_DAY).homes).toContainEqual({
      stage: HOMES_STAGE.stalled,
      homes: 150,
      since: 'Mar 2022'
    });
  });

  it('a stalled building with no homes count says Stalled since, with no number', () => {
    const f = historyFile(
      [
        building('permit:1', ['1'], {
          project: 'p',
          homes: null,
          homesPermitted: null,
          issued: '2019-01-07',
          workBegan: '2019-06-03',
          documents: [{ stated: 'paused', by: { day: '2023-08-15' } }]
        })
      ],
      [{ id: '1' }]
    );
    const v = panelView(f.record.projects[0], [], f, RECORD_DAY);
    expect(v.homes).toEqual([{ stage: HOMES_STAGE.stalled, homes: null, since: 'Aug 2023' }]);
    expect(homesLine(HOMES_STAGE.stalled, null, false, 'Aug 2023')).toBe('Stalled since Aug 2023');
  });

  it("the panels' under way and stalled add up to the headline's", () => {
    const headline = new Headline(file, planOf(file));
    for (const text of ['2015-06-15', '2017-03-01', '2019-06-15', '2023-12-15', '2026-12-04']) {
      const day = at(text);
      let underWay = 0;
      let stalled = 0;
      for (const p of file.record.projects)
        for (const h of panelView(p, bucket[p.id] ?? [], file, day).homes) {
          if (h.stage === HOMES_STAGE.underWay) underWay += h.homes ?? 0;
          if (h.stage === HOMES_STAGE.stalled) stalled += h.homes ?? 0;
        }
      const want = headline.at(day);
      expect([text, underWay, stalled]).toEqual([text, want.underWay, want.stalled]);
    }
  });

  it('Applied for takes the largest case on a lot, then adds across lots', () => {
    const f = historyFile(
      [
        planningCase('case:a', ['1'], { project: 'p', filed: '2017-01-10', homesAppliedFor: 333 }),
        planningCase('case:b', ['1'], { project: 'p', filed: '2024-09-12', homesAppliedFor: 333 }),
        // Shares lot 1 through lot 2: one group with a and b.
        planningCase('case:c', ['1', '2'], {
          project: 'p',
          filed: '2018-01-10',
          homesAppliedFor: 50
        }),
        planningCase('case:d', ['3'], { project: 'p', filed: '2019-01-10', homesAppliedFor: 100 })
      ],
      [{ id: '1' }, { id: '2' }, { id: '3' }]
    );
    const v = (day: string) => panelView(f.record.projects[0], [], f, at(day)).homes;
    expect(v('2026-12-04')).toEqual([{ stage: HOMES_STAGE.appliedFor, homes: 433 }]);
    expect(v('2017-06-01')).toEqual([{ stage: HOMES_STAGE.appliedFor, homes: 333 }]);
  });

  it('a completed demolition with no count says Removed: not recorded', () => {
    expect(viewOf('unknown-next-tile').homes).toEqual([
      { stage: HOMES_STAGE.removed, homes: null }
    ]);
    expect(homesLine(HOMES_STAGE.removed, null)).toBe('Removed: not recorded');
    // Not before it is completed.
    expect(viewOf('unknown-next-tile', at('2009-06-14')).homes).toEqual([]);
    const f = historyFile(
      [
        demolition('permit:1', ['1'], { project: 'p', completed: '2015-01-20', homesRemoved: 3 }),
        demolition('permit:2', ['2'], { project: 'p', completed: '2015-02-20' })
      ],
      [{ id: '1' }, { id: '2' }]
    );
    expect(panelView(f.record.projects[0], [], f, RECORD_DAY).homes).toEqual([
      { stage: HOMES_STAGE.removed, homes: 3, more: true }
    ]);
    expect(homesLine(HOMES_STAGE.removed, 3, true)).toBe('Removed: 3 homes, more not recorded');
  });

  it('a demolition that records 0 homes removed prints nothing (R94: 399 Fremont St)', () => {
    const f = historyFile(
      [
        demolition('permit:1', ['1'], { project: 'p', completed: '2008-11-24', homesRemoved: 0 }),
        demolition('permit:2', ['2'], { project: 'p', completed: '2008-11-24', homesRemoved: 0 })
      ],
      [{ id: '1' }, { id: '2' }]
    );
    expect(panelView(f.record.projects[0], [], f, RECORD_DAY).homes).toEqual([]);
    // Beside one with no figure, the line still says what is not recorded, and no more.
    const mixed = historyFile(
      [
        demolition('permit:1', ['1'], { project: 'p', completed: '2008-11-24', homesRemoved: 0 }),
        demolition('permit:2', ['2'], { project: 'p', completed: '2008-11-24' })
      ],
      [{ id: '1' }, { id: '2' }]
    );
    expect(panelView(mixed.record.projects[0], [], mixed, RECORD_DAY).homes).toEqual([
      { stage: HOMES_STAGE.removed, homes: null }
    ]);
  });

  it("rows dated after the day come after a divider; none at the record's date unless dated later", () => {
    const things = [
      {
        id: 'case:2012-000201PRJ',
        events: [
          event('application-filed', { day: '2012-05-07' }),
          event('entitlement-approved', { day: '2013-06-10' }),
          event('reported', { year: 2016 })
        ]
      },
      { id: 'permit:201503020016', events: [event('permit-issued', { day: '2015-03-02' })] }
    ];
    const p = project('alteration-beside-building');
    const early = panelView(p, things, file, at('2014-01-15'));
    expect(early.after).toBe('Jan 2014');
    expect(early.tracks.planning.now.map((r) => r.events.map((e) => e.label))).toEqual([
      ['Application filed', 'Approved']
    ]);
    expect(early.tracks.planning.later.map((r) => [r.id, r.events.map((e) => e.label)])).toEqual([
      ['case:2012-000201PRJ', ['Reported']]
    ]);
    // A thing with nothing yet is only after the divider; one with no events at all stays before it.
    expect(early.tracks.permit.later.map((r) => r.id)).toEqual(['permit:201503020016']);
    expect(early.tracks.permit.now.map((r) => r.id)).toEqual(['permit:201802050017']);
    const late = panelView(p, things, file, RECORD_DAY);
    expect(late.tracks.planning.later).toEqual([]);
    expect(late.tracks.permit.later).toEqual([]);
    // Something dated after the record's date still goes after the divider.
    const after = panelView(
      p,
      [{ id: 'permit:201503020016', events: [event('permit-issued', { day: '2027-01-02' })] }],
      file,
      RECORD_DAY
    );
    expect(after.tracks.permit.later.map((r) => r.id)).toEqual(['permit:201503020016']);
  });

  it('names the permit whose homes count where a building has several', () => {
    const v = viewOf('one-building-paused-resumed');
    expect(v.homes.find((h) => h.stage === HOMES_STAGE.completed)).toEqual({
      stage: HOMES_STAGE.completed,
      homes: 100,
      from: '201508030033'
    });
  });

  it('an image reading keeps its link and its range as written', () => {
    const v = viewOf('stalled-slab');
    const stop = rowsOf(v.tracks.permit)[0].events.find((e) => e.label === 'Work stopped')!;
    expect(stop.when).toBe('May 2017 – Feb 2018');
    expect(stop.sources[0].links).toEqual(['https://planetarycomputer.microsoft.com/dataset/naip']);
  });

  it('a quiet project says since when, and only once two years have passed', () => {
    const v = viewOf('approved-never-begun');
    expect(v.quietSince).toBe('2016-05-20');
    expect(viewOf('approved-never-begun', at('2017-06-01')).quietSince).toBeNull();
    // A finished project is not quiet.
    expect(viewOf('alteration-beside-building').quietSince).toBeNull();
  });

  it('a first certificate in the panel ends Not heard from', () => {
    const things = [
      { id: 'permit:201302010002', events: [event('first-certificate', { day: '2016-06-01' })] }
    ];
    expect(
      panelView(project('approved-never-begun'), things, file, RECORD_DAY).quietSince
    ).toBeNull();
    // Not before its day.
    expect(
      panelView(project('approved-never-begun'), things, file, at('2016-05-30')).quietSince
    ).toBeNull();
  });

  it('Not heard from since is no earlier than any row shown by the day', () => {
    const things = [{ id: 'permit:201302010002', events: [event('reported', { year: 2019 })] }];
    const p = project('approved-never-begun');
    // Reported in 2019: heard from then, so quiet only since the end of 2019.
    expect(panelView(p, things, file, RECORD_DAY).quietSince).toBe('2019-12-31');
    // A row shown in its own year counts as heard from by the day: not quiet.
    expect(panelView(p, things, file, at('2019-06-01')).quietSince).toBeNull();
  });

  it("a permit's notes sit on its heading, judged on the day", () => {
    const v = viewOf('approved-never-begun');
    expect(rowNote(v, 'permit:201302010002')).toContain(NOTES.neverBegun);
    expect(v.note ?? '').not.toContain(NOTES.neverBegun);
    // Not before the approval, and not while it is neither quiet nor ended.
    expect(
      rowNote(viewOf('approved-never-begun', at('2014-01-01')), 'permit:201302010002')
    ).toBeNull();
    expect(
      rowNote(viewOf('approved-never-begun', at('2016-06-01')), 'permit:201302010002')
    ).toBeNull();
    // Two permits: one expired, one built. The note is the expired one's, only once it expired.
    const f = historyFile(
      [
        building('permit:1', ['1'], {
          project: 'p',
          issued: '2007-03-05',
          ended: { how: 'expired', day: '2009-06-01' }
        }),
        building('permit:2', ['2'], {
          project: 'p',
          issued: '2015-01-12',
          workBegan: '2015-03-02',
          delivered: '2016-11-30',
          certificates: [{ day: '2016-11-30', homes: 6 }]
        })
      ],
      [{ id: '1' }, { id: '2' }]
    );
    const two = (day: string) => panelView(f.record.projects[0], [], f, at(day));
    expect(rowNote(two('2026-12-04'), 'permit:1')).toContain(NOTES.neverBegun);
    expect(rowNote(two('2026-12-04'), 'permit:2')).toBeNull();
    expect(two('2026-12-04').note ?? '').not.toContain(NOTES.neverBegun);
    expect(rowNote(two('2008-01-01'), 'permit:1')).toBeNull();
    expect(rowNote(two('2006-01-01'), 'permit:1')).toBeNull();
  });

  it('a permit delivered, even before the ruler, is not "never begun"', () => {
    const p = project('approved-never-begun');
    const done = {
      ...p,
      things: p.things.map((t) => (t.kind === 'building' ? { ...t, delivered: '2002-06-19' } : t))
    };
    expect(rowNote(panelView(done, [], file, RECORD_DAY), 'permit:201302010002')).toBeNull();
  });

  it('a stalled building says since when on its heading, and that its floors are estimated', () => {
    const plan = planHistory(file);
    const b = plan.buildings.find((x) => x.project === 'stalled-floors')!;
    const stall = b.stalled[0];
    const v = viewOf('stalled-floors', stall.from + 10);
    expect(rowNote(v, b.id)).toContain(NOTES.stalledSince('Jan 2017'));
    expect(rowNote(v, b.id)).toContain(NOTES.estimate);
    expect(v.note ?? '').not.toContain('Stalled');
    expect(rowNote(viewOf('stalled-floors', stall.from - 1), b.id) ?? '').not.toContain('Stalled');
  });

  it("notes a shared lot and a lot's unknown past or future", () => {
    expect(viewOf('two-lot-shared').note).toContain(NOTES.shared);
    expect(viewOf('unknown-next-tile').note).toContain(NOTES.nextNotRecorded);
  });

  it("says a lost building's shape, not also an unknown past, when its lots have both", () => {
    const p = project('alteration-beside-building');
    const base = planOf(file);
    const lots = new Map(base.lots);
    const [a] = p.things[0].lots;
    lots.set(a, { hide: [], looks: [], panelNote: 'stood-not-recorded' });
    lots.set('other', { hide: [], looks: [], panelNote: 'not-recorded' });
    const two = { ...p, things: [...p.things, { ...p.things[0], id: 'case:x', lots: ['other'] }] };
    const note = panelView(two, [], file, RECORD_DAY, { ...base, lots }).note!;
    expect(note).toContain(NOTES.stoodNotRecorded);
    expect(note).not.toContain(NOTES.notRecorded);
    lots.set(a, { hide: [], looks: [] });
    expect(panelView(two, [], file, RECORD_DAY, { ...base, lots }).note).toContain(
      NOTES.notRecorded
    );
  });

  it('puts entries of one source together, links each once, and links only http(s)', () => {
    const things = [
      {
        id: 'permit:201302010002',
        events: [
          {
            ...event('work-stopped', { month: '2024-04' }),
            range: { after: { month: '2023-05' } },
            sources: [
              { name: 'Google Earth', link: 'https://earth.google.com/a' },
              { name: 'Google Earth', link: 'https://earth.google.com/b' },
              { name: 'Google Earth', link: 'https://earth.google.com/a' },
              { name: 'Paper', link: 'javascript:alert(1)', title: 'A title', quote: 'Said so' }
            ]
          }
        ]
      }
    ];
    const v = panelView(project('approved-never-begun'), things, file, RECORD_DAY);
    expect(v.tracks.permit.now[0].events[0].sources).toEqual([
      {
        name: 'Google Earth',
        links: ['https://earth.google.com/a', 'https://earth.google.com/b'],
        title: null,
        quote: null
      },
      { name: 'Paper', links: [], title: 'A title', quote: 'Said so' }
    ]);
  });

  it('support: one way of measuring shows no label; records agree and disagree', () => {
    const things = [
      {
        id: 'permit:201302010002',
        events: [
          { ...event('permit-filed', { day: '2013-02-01' }), support: 'single' },
          { ...event('permit-issued', { day: '2016-05-04' }), support: 'corroborated' },
          { ...event('authorised', { day: '2016-05-20' }), support: 'conflicting' }
        ]
      }
    ];
    const v = panelView(project('approved-never-begun'), things, file, RECORD_DAY);
    expect(v.tracks.permit.now[0].events.map((e) => e.support)).toEqual([
      '',
      'Records agree',
      'Records disagree'
    ]);
  });

  it('short source names, the same ones merged into one', () => {
    const things = [
      {
        id: 'permit:201302010002',
        events: [
          {
            ...event('permit-issued', { day: '2016-05-04' }),
            sources: [
              {
                name: 'DataSF Building Permits (new construction)',
                link: 'https://data.sfgov.org/a'
              },
              {
                name: 'DataSF Building Permits (every permit a claim is about or names)',
                link: 'https://data.sfgov.org/b'
              },
              {
                name: 'State housing department annual progress report, Table A (applications)'
              },
              {
                name: 'State housing department annual progress report, Table A2 (projects, permits and completions)'
              }
            ]
          }
        ]
      }
    ];
    const v = panelView(project('approved-never-begun'), things, file, RECORD_DAY);
    expect(v.tracks.permit.now[0].events[0].sources).toEqual([
      {
        name: 'DataSF building permits',
        links: ['https://data.sfgov.org/a', 'https://data.sfgov.org/b'],
        title: null,
        quote: null
      },
      { name: 'State housing report', links: [], title: null, quote: null }
    ]);
  });

  it('a thing the bucket does not hold has its row with no events', () => {
    const v = panelView(project('approved-never-begun'), [], file, at('2015-01-01'));
    expect(v.tracks.permit).toEqual({
      now: [
        { id: 'permit:201302010002', title: 'New building 201302010002', note: null, events: [] }
      ],
      later: []
    });
  });

  it('a building finished only in images says so on its heading; one with no shape says so', () => {
    const v = viewOf('finished-on-images');
    expect(rowNote(v, 'permit:201409020020')).toContain(NOTES.imagesOnly);
    const flat = historyFile(
      [building('permit:1', ['3512001'], { homes: null, stories: null, issued: '2015-01-05' })],
      [{ id: '3512001' }],
      [],
      [],
      ['permit:1']
    );
    expect(panelView(flat.record.projects[0], [], flat, RECORD_DAY).note).toContain(NOTES.shape);
  });

  it('a building of no shape on a large lot says it shows by its mark (R93)', () => {
    const park = historyFile(
      [building('permit:1', ['3512001'], { homes: null, stories: null, issued: '2015-01-05' })],
      [{ id: '3512001', large: true }],
      [],
      [],
      ['permit:1']
    );
    expect(panelView(park.record.projects[0], [], park, RECORD_DAY).note).toContain(NOTES.markOnly);
    const small = historyFile(
      [building('permit:1', ['3512001'], { homes: null, stories: null, issued: '2015-01-05' })],
      [{ id: '3512001' }],
      [],
      [],
      ['permit:1']
    );
    expect(panelView(small.record.projects[0], [], small, RECORD_DAY).note).not.toContain(
      NOTES.markOnly
    );
  });
});

describe('Place on the lot estimated', () => {
  it('marks buildings that stand on one lot at the same time, not those that follow', () => {
    const together = historyFile(
      [
        building('permit:1', ['3512001'], { workBegan: '2015-03-02', delivered: '2017-05-15' }),
        building('permit:2', ['3512001'], { workBegan: '2016-03-02', delivered: '2018-05-15' })
      ],
      [{ id: '3512001' }]
    );
    for (const p of together.record.projects)
      expect(panelView(p, [], together, RECORD_DAY).note).toContain(NOTES.placeEstimated);
    const after = historyFile(
      [
        building('permit:1', ['3512001'], { workBegan: '2010-03-02', delivered: '2011-05-15' }),
        building('permit:2', ['3512001'], { workBegan: '2016-03-02', delivered: '2018-05-15' })
      ],
      [{ id: '3512001' }]
    );
    for (const p of after.record.projects)
      expect(panelView(p, [], after, RECORD_DAY).note ?? '').not.toContain(NOTES.placeEstimated);
  });

  it("agrees with the shapes step's rule for buildings on one lot", () => {
    const span = (from: number, to: number, completed: number | null) => ({ from, to, completed });
    // Overlapping spans stand together; spans that meet only in the hand-over follow.
    const cases = [
      [span(0, 100, 50), span(60, 200, null)],
      [span(0, 100, 50), span(100, 200, null)],
      [span(0, 140, 50), span(60, 200, null)],
      [span(0, 50, null), span(10, 20, null)]
    ] as const;
    for (const [a, b] of cases) expect(standTogether(a, b)).toBe(together(a, b));
  });
});
