import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import type { DerivedItem } from '../lib/claim';
import { writeBuckets } from '../lib/store';
import { makeProjects } from './projects-step';
import type { SpaceJob } from './space-jobs';
import type { ThingSummary } from './summary';
import { wholeJobs } from './whole-jobs';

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

interface Spec {
  state?: string;
  stories?: string;
  /** The names of its figures and their square feet. */
  areas?: [string, number][];
}
const permit = (id: string, o: Spec = {}): [string, ThingSummary] => {
  const about = { type: 'permit' as const, id };
  return [
    `permit:${id}`,
    {
      thing: item({
        id: `thing#permit:${id}`,
        about,
        values: {
          kind: 'alteration',
          state: o.state ?? 'open',
          addsFloorArea: 'yes',
          ...(o.stories ? { storiesAdded: o.stories } : {})
        }
      }),
      events: [],
      figures: (o.areas ?? []).map(([figure, value], i) =>
        item({
          id: `figure#permit:${id}:${figure}#${i}`,
          about,
          event: 'history-figure',
          figures: { value },
          values: { figure }
        })
      )
    }
  ];
};
const job = (permits: string[], counted: string, o: Partial<SpaceJob> = {}): SpaceJob => ({
  permits,
  counted,
  state: 'open',
  ...o
});
const project = (id: string, ...jobs: SpaceJob[]): DerivedItem =>
  item({
    id: `history#${id}`,
    about: { type: 'project', id },
    event: 'history-project',
    values: jobs.length > 0 ? { spaceJobs: JSON.stringify(jobs) } : {}
  });

describe('wholeJobs', () => {
  it('gives one work for a job that lies over two projects, by the permit that counts for both', () => {
    const things = new Map([
      permit('1', { stories: '1' }),
      permit('2', { state: 'delivered', areas: [['floorAreaAdded:office', 500]] }),
      permit('3', { areas: [['floorAreaAdded:retail', 900]] }),
      permit('4')
    ]);
    const items = [
      project('case:B', job(['3'], '3', { elsewhere: ['2'] }), job(['4'], '4')),
      project('case:A', job(['1', '2'], '1', { state: 'delivered', elsewhere: ['3'] })),
      project('case:C'),
      item({ id: 'history-member#permit:1', about: { type: 'permit', id: '1' }, event: 'link' })
    ];
    const works = wholeJobs(items, things);
    expect(works.map(({ areas: _, ...work }) => work)).toEqual([
      // One story and no area goes before 900 square feet with none.
      {
        permits: ['1', '2', '3'],
        projects: ['case:A', 'case:B'],
        counted: '1',
        state: 'delivered'
      },
      { permits: ['4'], projects: ['case:B'], counted: '4', state: 'open' }
    ]);
    expect(wholeJobs([...items].reverse(), things)).toEqual(works);
  });

  it('joins through a third project, and keeps the bridged', () => {
    const things = new Map([
      permit('1', { areas: [['floorAreaAdded:office', 5]] }),
      permit('2'),
      permit('3'),
      permit('4')
    ]);
    const works = wholeJobs(
      [
        project('p', job(['1', '4'], '1', { elsewhere: ['2'], bridged: ['4'] })),
        project('q', job(['2'], '2', { elsewhere: ['1', '3'] })),
        project('r', job(['3'], '3', { elsewhere: ['2'] }))
      ],
      things
    );
    expect(works).toMatchObject([
      { permits: ['1', '2', '3', '4'], projects: ['p', 'q', 'r'], counted: '1', bridged: ['4'] }
    ]);
  });

  it('gives the areas each permit states, also of a job counted by its stories', () => {
    const things = new Map([
      permit('1', { stories: '1' }),
      permit('2', {
        areas: [
          ['floorAreaAdded:office', 15000],
          ['floorAreaAdded:retail', 600],
          ['floorAreaAdded:parking', 4000],
          ['officeAllocated', 15000]
        ]
      }),
      permit('3', { areas: [['floorAreaAfter:office', 80000]] })
    ]);
    const [work] = wholeJobs([project('p', job(['1', '2', '3'], '1'))], things);
    expect(work.counted).toBe('1');
    expect(work.areas).toEqual([
      {
        permit: '2',
        changed: 15600,
        stated: [
          {
            side: 'added',
            use: 'office',
            squareFeet: 15000,
            figure: 'figure#permit:2:floorAreaAdded:office#0'
          },
          {
            side: 'added',
            use: 'retail',
            squareFeet: 600,
            figure: 'figure#permit:2:floorAreaAdded:retail#1'
          }
        ]
      },
      // A whole size after the work, with none before, says no change.
      {
        permit: '3',
        changed: 0,
        stated: [
          {
            side: 'after',
            use: 'office',
            squareFeet: 80000,
            figure: 'figure#permit:3:floorAreaAfter:office#0'
          }
        ]
      }
    ]);
  });

  it('counts a floor stated by its use before and by its use after once in the change', () => {
    const areas: [string, number][] = [
      ['floorAreaConvertedFrom:office', 62760],
      ['floorAreaConverted:housing', 62760]
    ];
    const things = new Map([permit('1', { areas })]);
    const [work] = wholeJobs([project('p', job(['1'], '1'))], things);
    expect(work.areas).toMatchObject([
      {
        changed: 62760,
        stated: [
          { side: 'converted-from', use: 'office', squareFeet: 62760 },
          { side: 'converted', use: 'housing', squareFeet: 62760 }
        ]
      }
    ]);
  });

  it('will not give part of a work, where a project it lies in was left out', () => {
    const things = new Map([permit('1'), permit('2')]);
    const items = [project('p', job(['1'], '1', { elsewhere: ['2'] }))];
    expect(() => wholeJobs(items, things)).toThrow(/permit 2 is in no job/);
  });
});

describe('the count of jobs', () => {
  const dir = mkdtempSync(join(tmpdir(), 'whole-jobs-'));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it('counts a job over two projects once', () => {
    const link = (a: string, b: string, kind: 'permit' | 'project', id: string): DerivedItem => ({
      ...item({ id, about: { type: 'permit', id: a }, event: 'link' }),
      link: { type: kind, id: b }
    });
    const items: Record<string, DerivedItem[]> = {
      members: [
        link('1', 'p', 'project', 'member#permit:1'),
        link('2', 'q', 'project', 'member#permit:2')
      ],
      projects: ['p', 'q'].map((id) =>
        item({
          id: `project#${id}`,
          about: { type: 'project', id },
          event: 'project',
          values: { mark: 'settled' }
        })
      ),
      links: [
        {
          ...link('1', '2', 'permit', 'link#permit:1|permit:2#policy'),
          values: { relation: 'same', verdict: 'joined', reason: 'same work; joins no projects' }
        }
      ]
    };
    const files = Object.fromEntries(
      Object.entries(items).map(([kind, list]) => {
        mkdirSync(join(dir, 'groups', kind), { recursive: true });
        return [kind, writeBuckets(join(dir, 'groups', kind), new Map([['all', list]]), [])];
      })
    );
    writeFileSync(join(dir, 'groups', 'manifest.json'), JSON.stringify({ files }));
    const { counts, unexplained } = makeProjects(dir, new Map([permit('1'), permit('2')]));
    expect(unexplained.filter((u) => u.claim === 'spaceJobs')).toEqual([]);
    expect(counts.jobs).toEqual({ all: 1, several: 1, bridged: 0 });
  });
});
