import { describe, expect, it } from 'vitest';
import hand from './fixtures/hand.json';
import handPanel from './fixtures/hand-panel.json';
import { dayOfText } from './days';
import { parseHistoryFile, parsePanelBucket, type HistoryFile } from './file';
import { HOMES_STAGE, NOTES } from './copy';
import { planHistory } from './lots';
import { panelView, planOf, standTogether } from './panel';
import { building, historyFile } from './fixtures/build-file';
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

describe('panelView', () => {
  it('splits a project into its Planning track and its permit track', () => {
    const v = viewOf('alteration-beside-building');
    expect(v.name).toBe('14 Beside St');
    expect(v.tracks.planning.map((r) => r.id)).toEqual(['case:2012-000201PRJ']);
    expect(v.tracks.permit.map((r) => r.id)).toEqual([
      'permit:201503020016',
      'permit:201802050017'
    ]);
    expect(v.tracks.planning[0].title).toBe('Planning case 2012-000201PRJ');
    expect(v.tracks.permit.map((r) => r.title)).toEqual([
      'New building 201503020016',
      'Alteration 201802050017'
    ]);
    const filed = v.tracks.planning[0].events[0];
    expect(filed).toEqual({
      label: 'Application filed',
      when: 'May 7, 2012',
      support: 'One source',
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
    const stop = v.tracks.permit[0].events.find((e) => e.label === 'Work stopped')!;
    expect(stop.when).toBe('May 2017 – Feb 2018');
    expect(stop.sources[0].links).toEqual(['https://planetarycomputer.microsoft.com/dataset/naip']);
  });

  it('a quiet project says since when, and only once two years have passed', () => {
    const v = viewOf('approved-never-begun');
    expect(v.quietSince).toBe('2016-05-20');
    expect(v.note).toContain(NOTES.neverBegun);
    expect(viewOf('approved-never-begun', dayOfText('2017-06-01')).quietSince).toBeNull();
    // A finished project is not quiet.
    expect(viewOf('alteration-beside-building').quietSince).toBeNull();
  });

  it('a permit delivered, even before the ruler, is not "never begun"', () => {
    const p = project('approved-never-begun');
    const done = {
      ...p,
      things: p.things.map((t) => (t.kind === 'building' ? { ...t, delivered: '2002-06-19' } : t))
    };
    expect(panelView(done, [], file, RECORD_DAY).note ?? '').not.toContain(NOTES.neverBegun);
  });

  it('a stalled building says since when, and that its floors are estimated', () => {
    const plan = planHistory(file);
    const b = plan.buildings.find((x) => x.project === 'stalled-floors')!;
    const stall = b.stalled[0];
    const v = viewOf('stalled-floors', stall.from + 10);
    expect(v.note).toContain(NOTES.stalledSince('Jan 2017'));
    expect(v.note).toContain(NOTES.estimate);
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
            event: 'work-stopped',
            when: { month: '2024-04' },
            range: { after: { month: '2023-05' } },
            support: 'single',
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
    expect(v.tracks.permit[0].events[0].sources).toEqual([
      {
        name: 'Google Earth',
        links: ['https://earth.google.com/a', 'https://earth.google.com/b'],
        title: null,
        quote: null
      },
      { name: 'Paper', links: [], title: 'A title', quote: 'Said so' }
    ]);
  });

  it('a thing the bucket does not hold has its row with no events', () => {
    const v = panelView(project('approved-never-begun'), [], file, RECORD_DAY);
    expect(v.tracks.permit).toEqual([
      { id: 'permit:201302010002', title: 'New building 201302010002', events: [] }
    ]);
  });

  it('a building finished only in images says so; one with no shape says so', () => {
    expect(viewOf('finished-on-images').note).toContain(NOTES.imagesOnly);
    const flat = historyFile(
      [building('permit:1', ['3512001'], { homes: null, stories: null, issued: '2015-01-05' })],
      [{ id: '3512001' }],
      [],
      [],
      ['permit:1']
    );
    const v = panelView(flat.record.projects[0], [], flat, RECORD_DAY);
    expect(v.note).toContain(NOTES.shape);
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
