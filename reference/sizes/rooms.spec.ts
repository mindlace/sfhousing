import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { groupHere } from '../history/history-repo';
import { holds, spaceRepo, USE_SOURCE, useRow, writeHistory } from '../history/space-fixture';
import { claim, kase, permit } from '../group/fixture';
import { repoRoot } from '../test/fixture';
import { readThingsManifest, thingsDir } from '../history/store';
import { readBucket, writeBuckets, writeJson } from '../lib/store';
import type { Claim } from '../lib/claim';
import type { Use } from '../lib/uses';
import { readHistory } from './inputs';
import { handReadPath, readKnown } from './known';
import { sizesItem, unanswered, writeSizesAnswers } from './question';
import { ROOMS, roomsOf, roomsWanted, usesByRooms } from './rooms';
import { readSizesTable } from './rules';

const [FORM, LISTED, SRO, OFFICE] = [
  '201801010001',
  '201801010002',
  '201801010003',
  '201801010004'
];
const CASE = '2018-000001PRJ';
const key = (id: string): string => `permit:${id}`;

/**
 * A permit's rows, with what its form states of the use. One of another source holds it in the
 * history, whatever floor its work moves.
 */
const formed = (id: string, existingUse: string, proposedUse = existingUse): Claim[] => [
  claim('datasf-permits-cited', permit(id), 'filed', {
    day: '2018-01-01',
    values: { permitType: '3' }
  }),
  ...useRow(id, { filed: '2018-01-01', description: 'interior alterations' }).filter(
    (c) => c.field !== 'proposed_use'
  ),
  claim(USE_SOURCE, permit(id), 'status', {
    id: `${USE_SOURCE}#${id}:use`,
    field: 'proposed_use',
    values: { existingUse, proposedUse }
  })
];

const root = mkdtempSync(join(tmpdir(), 'sizes-rooms-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));
let dataDir: string;
beforeAll(() => {
  dataDir = spaceRepo(
    root,
    [
      ...formed(FORM, 'tourist hotel/motel'),
      ...formed(LISTED, 'office'),
      ...formed(SRO, 'residential hotel', 'apartments'),
      ...formed(OFFICE, 'office'),
      claim('datasf-planning-projects', kase(CASE), 'filed', {
        day: '2018-01-01',
        measure: 'planning-cases'
      }),
      claim('datasf-planning-floor-area', kase(CASE), 'status', {
        field: 'floor_area',
        measure: 'planning-cases',
        figures: { 'floorAreaBefore:hotel': 9_000, 'floorAreaAfter:hotel': 9_000 }
      })
    ],
    {
      space: {
        [key(LISTED)]: { changes_use: 0.9, before: holds('office'), after: holds('hotel') }
      }
    }
  );
  groupHere(root, dataDir);
  writeHistory(root, dataDir);
  listHotel(dataDir, CASE);
});

/** Gives a thing's uses a hotel in the written history, which no case's uses hold today. */
function listHotel(dataDir: string, id: string): void {
  const manifest = readThingsManifest(dataDir);
  const dir = join(thingsDir(dataDir), 'things');
  const buckets = new Map(
    manifest.files.things.map((entry) => [
      entry.bucket,
      readBucket(dir, entry).map((item) =>
        item.about.id === id ? { ...item, values: { ...item.values, usesAfter: 'hotel' } } : item
      )
    ])
  );
  const things = writeBuckets(dir, buckets, manifest.files.things);
  writeJson(join(thingsDir(dataDir), 'manifest.json'), {
    ...manifest,
    files: { ...manifest.files, things }
  });
}

const table = readSizesTable(repoRoot, 'rooms');
const withBar = { ...table, bars: { bar: 0.6 } };
type Option = 'night' | 'homes' | 'both' | 'none' | 'not_said';
/** Stores, for each permit named, the option and its chance before the work and after. */
function answer(made: Record<string, [Option, number, Option, number]>): void {
  const items = ROOMS.wanted(dataDir, table).flatMap((job) => {
    const given = made[job.thing];
    if (!given) return [];
    const choice = (option: Option, chance: number) => ({
      type: 'choice' as const,
      choice: option,
      probabilities: { [option]: chance },
      confidence: chance
    });
    const answers = { rooms_1: choice(given[0], given[1]), rooms_2: choice(given[2], given[3]) };
    return [sizesItem('rooms', job, answers, table, '2026-12-29', false)];
  });
  writeSizesAnswers(dataDir, 'rooms', items);
}
beforeEach(() => answer({}));

describe('roomsWanted', () => {
  it('asks a permit whose form alone names a hotel', () => {
    expect(roomsWanted(dataDir)).toContain(key(FORM));
    expect(roomsWanted(dataDir)).toContain(key(SRO));
  });

  it('asks a permit whose uses name a hotel, and no other', () => {
    expect(roomsWanted(dataDir)).toEqual([key(FORM), key(LISTED), key(SRO)]);
  });

  it('asks no Planning case, though its uses name a hotel', () => {
    const { things } = readHistory(dataDir);
    expect(things.get(`case:${CASE}`)?.thing.values).toMatchObject({
      kind: 'planning-case',
      usesAfter: 'hotel'
    });
    expect(roomsWanted(dataDir)).not.toContain(`case:${CASE}`);
  });
});

describe('what is asked of a permit', () => {
  it('asks how the rooms are let before the work and after it, of the record and its form', () => {
    const job = ROOMS.wanted(dataDir, table).find((w) => w.thing === key(SRO))!;
    expect(job.request.state).toMatchObject({
      permit: { id: SRO },
      form: [{ use: ['residential hotel', 'apartments'] }],
      with: []
    });
    expect(Object.keys(job.request.questions)).toEqual(['rooms_1', 'rooms_2']);
    expect(job.request.questions.rooms_1.instructions).toBe(
      "Before this permit's work, how are the building's rooms let?"
    );
    expect(job.request.questions.rooms_2.instructions).toBe(
      "When this permit's work is done, how are the building's rooms let?"
    );
    expect(Object.keys((job.request.questions.rooms_1 as { criteria: object }).criteria)).toEqual([
      'night',
      'homes',
      'both',
      'none',
      'not_said'
    ]);
  });

  it('draws the permits let in as a change apart from the others', () => {
    const wanted = ROOMS.wanted(dataDir, table);
    expect(ROOMS.draws.map((d) => [d.take, d.ids(wanted)])).toEqual([
      [50, [key(LISTED)]],
      [50, [key(FORM), key(SRO)]]
    ]);
  });

  it('counts the permits let in as a change and the unresolved', () => {
    expect(ROOMS.counts(ROOMS.wanted(dataDir, table))).toBe('let in as a change 1 unresolved 2');
  });
});

describe('roomsOf', () => {
  it('takes an answer at the bar, and says nothing under it', () => {
    answer({ [key(FORM)]: ['night', 0.6, 'homes', 0.59] });
    expect(roomsOf(dataDir, withBar).get(key(FORM))).toEqual({
      before: 'night',
      after: 'not-said'
    });
  });

  it('says nothing where the answer is that the records do not say', () => {
    answer({ [key(FORM)]: ['not_said', 0.99, 'night', 0.99] });
    expect(roomsOf(dataDir, withBar).get(key(FORM))).toEqual({
      before: 'not-said',
      after: 'night'
    });
  });

  it('says nothing while there is no bar', () => {
    answer({ [key(FORM)]: ['night', 0.99, 'homes', 0.99] });
    const none = { ...table, bars: { bar: null } };
    expect(roomsOf(dataDir, none).get(key(FORM))).toEqual({
      before: 'not-said',
      after: 'not-said'
    });
  });

  it('holds no permit with no answer', () => {
    expect(roomsOf(dataDir, withBar).size).toBe(0);
  });

  it('leaves the permits with no current answer to be counted', () => {
    answer({ [key(FORM)]: ['night', 0.99, 'night', 0.99] });
    expect(unanswered(ROOMS, { repoRoot, dataDir })).toBe(2);
  });
});

describe('the hand-read set against the answers', () => {
  it('keeps from the bar the answers that the records do not say, not the readings', () => {
    answer({
      [key(FORM)]: ['not_said', 0.9, 'night', 0.9],
      [key(SRO)]: ['homes', 0.7, 'not_said', 0.9]
    });
    mkdirSync(join(root, 'reference/known'), { recursive: true });
    copyFileSync(
      join(repoRoot, 'reference/rules/sizes-rooms.json'),
      join(root, 'reference/rules/sizes-rooms.json')
    );
    const read = (id: string, right: string): object => ({
      id,
      right,
      why: 'made',
      documents: [],
      drawn: [{ from: 'not let in as a change', of: 2, taken: 2 }]
    });
    writeFileSync(
      join(root, handReadPath(ROOMS)),
      JSON.stringify({
        readings: [
          read(`${key(FORM)}#rooms_1`, 'night'),
          read(`${key(FORM)}#rooms_2`, 'not_said'),
          read(`${key(SRO)}#rooms_1`, 'homes')
        ]
      })
    );
    const [bar] = readKnown(ROOMS, { repoRoot: root, dataDir }).bars;
    // Each stands for itself alone: an answer of `not_said` is in no part that a case stands for.
    expect(bar.cases).toEqual([
      { chance: 0.9, right: 'no', squareFeet: 1 },
      { chance: 0.7, right: 'yes', squareFeet: 1 }
    ]);
    expect(bar.unread).toBe(0);
  });
});

describe('usesByRooms', () => {
  const both: Use[] = ['housing', 'hotel'];

  it('takes housing off a hotel let by the night, and hotel off one let as homes', () => {
    expect(usesByRooms(both, 'night')).toEqual(['hotel']);
    expect(usesByRooms(both, 'homes')).toEqual(['housing']);
    expect(usesByRooms(['housing'], 'night')).toEqual(['hotel']);
    expect(usesByRooms([], 'homes')).toEqual(['housing']);
  });

  it('keeps both where both are let', () => {
    expect(usesByRooms(both, 'both')).toEqual(['housing', 'hotel']);
    expect(usesByRooms(['hotel'], 'both')).toEqual(['housing', 'hotel']);
  });

  it('takes both off a building with no rooms to let', () => {
    expect(usesByRooms(['hotel', 'office'], 'none')).toEqual(['office']);
  });

  it('leaves the uses alone where nothing is said', () => {
    expect(usesByRooms(both, 'not-said')).toEqual(both);
    expect(usesByRooms(['hotel'], 'not-said')).toEqual(['hotel']);
  });

  it('leaves shops in the building as they were', () => {
    expect(usesByRooms(['housing', 'retail', 'hotel'], 'night')).toEqual(['retail', 'hotel']);
    expect(usesByRooms(['retail'], 'homes')).toEqual(['housing', 'retail']);
  });
});
