import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import type { Claim } from '../lib/claim';
import { claim, lot, permit } from '../group/fixture';
import { JevError, type Ask, type JevReply } from '../group/jev';
import type { JevRequest } from '../group/questions';
import { repoRoot } from '../test/fixture';
import { spaceAskCommand, spaceKnownCommand } from './ask-space';
import { historyRepo } from './history-repo';
import { HISTORY_RULE_PATHS } from './rules';
import { HAND_READ_SPACE_PATH, readSpace, type SpaceState } from './space';

const dirs: string[] = [];
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

const SOURCE = 'datasf-permits-use';
/** A permit nothing else held: its row and its uses. */
function row(id: string, permitType: string, description: string, occupancy = 'B'): Claim[] {
  return [
    claim(SOURCE, permit(id), 'status', {
      id: `${SOURCE}#${id}:status`,
      field: 'status_date',
      values: { permitType, description }
    }),
    claim(SOURCE, permit(id), 'status', {
      id: `${SOURCE}#${id}:use`,
      field: 'proposed_use',
      values: { existingOccupancy: occupancy, proposedOccupancy: occupancy }
    }),
    claim(SOURCE, permit(id), 'link', { id: `${SOURCE}#${id}:lot`, link: lot('0001001') })
  ];
}
const idOf = (n: number): string => String(200000000000 + n);

type Repo = { root: string; dataDir: string };
function ready(claims: Claim[], hand?: unknown[]): Repo {
  const root = mkdtempSync(join(tmpdir(), 'ask-space-'));
  dirs.push(root);
  const dataDir = historyRepo(root, claims);
  for (const path of Object.values(HISTORY_RULE_PATHS))
    copyFileSync(join(repoRoot, path), join(root, path));
  if (hand) {
    mkdirSync(join(root, 'reference/known'), { recursive: true });
    writeFileSync(join(root, HAND_READ_SPACE_PATH), JSON.stringify({ permits: hand }));
  }
  return { root, dataDir };
}

/** Adds floor area at 0.9 where the description says so, else 0.2; every other answer 0.04. */
const replyTo = (req: JevRequest): JevReply => {
  const text = (req.state as SpaceState).record.descriptions[0].text;
  return {
    model: req.model,
    answers: Object.fromEntries(
      Object.keys(req.questions).map((name) => [
        name,
        {
          type: 'noul',
          noul: name !== 'adds_floor_area' ? 0.04 : text.startsWith('Add') ? 0.9 : 0.2
        }
      ])
    ),
    usage: { input_tokens: 10 }
  };
};
const standIn = (failAfter = Infinity) => {
  const sent: JevRequest[] = [];
  const ask: Ask = async (req) => {
    if (sent.length >= failAfter) throw new JevError(null, 'Jev could not be reached');
    sent.push(req);
    return replyTo(req);
  };
  return { ask, sent };
};
const printed = () => {
  const out: string[] = [];
  const err: string[] = [];
  return { out, err, io: { out: (l: string) => out.push(l), err: (l: string) => err.push(l) } };
};
const run = async (r: Repo, args: string[], ask?: Ask, key?: string) => {
  const p = printed();
  const code = await spaceAskCommand({
    repoRoot: r.root,
    dataDir: r.dataDir,
    args,
    env: { TYPESAFE_API_KEY: key },
    today: '2026-12-28',
    ask,
    ...p.io
  });
  return { code, out: p.out, err: p.err };
};
const known = (r: Repo, args: string[]) => {
  const p = printed();
  const code = spaceKnownCommand({ repoRoot: r.root, dataDir: r.dataDir, args, ...p.io });
  return { code, out: p.out, err: p.err };
};

const three = () => [
  ...row(idOf(1), '3', 'Add a story'),
  ...row(idOf(2), '1', 'New building'),
  ...row(idOf(3), '6', 'Demolish')
];

describe('history area ask', () => {
  it('counts on --dry-run, asks once, stores one item a permit and asks no more', async () => {
    const r = ready(three());
    const dry = await run(r, ['--dry-run']);
    expect(dry.out[0]).toMatch(
      /^wanted 3 had 0 to ask 3 too large 0 questions 32 about \d+ tokens alterations 1 new buildings 1 demolitions 1$/
    );
    const s = standIn();
    expect((await run(r, [], s.ask, 'k')).code).toBe(0);
    expect(s.sent).toHaveLength(3);
    const stored = [...readSpace(r.dataDir).values()];
    expect(stored.map((i) => [i.id, Object.keys(i.figures).length])).toEqual([
      [`space#permit:${idOf(1)}`, 18],
      [`space#permit:${idOf(2)}`, 7],
      [`space#permit:${idOf(3)}`, 7]
    ]);
    expect(stored[0].figures.adds_floor_area).toBe(0.9);
    expect((await run(r, ['--dry-run'])).out[0]).toMatch(/^wanted 3 had 3 to ask 0 /);
  });

  it('keeps what was answered when the service fails, and goes on from there', async () => {
    const r = ready(three());
    const cut = await run(r, ['--concurrency', '1'], standIn(2).ask, 'k');
    expect(cut.code).toBe(1);
    expect(cut.err).toEqual(['Jev could not be reached']);
    const again = standIn();
    expect((await run(r, [], again.ask, 'k')).code).toBe(0);
    expect(again.sent).toHaveLength(1);
    expect(readSpace(r.dataDir).size).toBe(3);
  });

  it('exits 2 with no key, or on an argument it does not take', async () => {
    const none = await run(ready(three()), []);
    expect(none.code).toBe(2);
    expect(none.err).toEqual([
      'no key: run jev with-key -- npx tsx reference/cli.ts history area ask'
    ]);
    const bad = await run(ready(three()), ['--limit']);
    expect(bad.code).toBe(2);
    expect(bad.err[0]).toContain('history area ask does not take --limit');
  });
});

const reading = (n: number, adds: string, squareFeet: number | null) => ({
  thing: `permit:${idOf(n)}`,
  why: 'Read.',
  adds_floor_area: adds,
  removes_floor_area: 'no',
  changes_use: 'no',
  homes_from_garage: 'no',
  usesBefore: [],
  usesAfter: [],
  squareFeet,
  drawn: [{ question: 'adds_floor_area', low: 0, high: 1, of: 10, taken: 2 }]
});

describe('history area known', () => {
  it('prints the square feet let in and left out at each bar, and the chosen bars', async () => {
    const claims = [...row(idOf(1), '3', 'Add a story'), ...row(idOf(2), '3', 'Sprinklers')];
    const r = ready(claims, [reading(1, 'yes', 400), reading(2, 'no', 100)]);
    await run(r, [], standIn().ask, 'k');
    const { code, out } = known(r, []);
    expect(code).toBe(0);
    expect(out[0]).toMatch(/^hand-read 2 adds_floor_area yes 1 no 1 unsure 0 removes_floor_area /);
    expect(out[1]).toBe('permits answered 2 of 2');
    expect(out).toContain('adds_floor_area bar 0.2 let in 500 left out 0');
    expect(out).toContain('adds_floor_area bar 0.95 let in 0 left out 2000');
    expect(out).toContain('weighed adds_floor_area 2 largest 2000');
    expect(out).toContain('weighed changes_use 0 largest 0');
    expect(out).toContain('chosen adds_floor_area bar 0.9 unsure from 0.9');
    expect(out).toContain('chosen changes_use bar none unsure from none');
    expect(out).toContain('weighed uses 28 largest 2000');
    // Every use is at 0.04 and none is held: the lowest bar lets in none.
    expect(out).toContain('chosen uses bar 0.05');
    expect(out.at(-1)).toBe('unmatched 0');
  });

  it('names a hand-read permit with no answer, and exits 1', async () => {
    const r = ready(row(idOf(1), '3', 'Add a story'), [reading(9, 'yes', null)]);
    const { code, out } = known(r, []);
    expect(code).toBe(1);
    expect(out).toContain(`unmatched permit:${idOf(9)}`);
  });

  const many = [
    ...Array.from({ length: 50 }, (_, i) => row(idOf(100 + i), '3', 'Add a story')).flat(),
    ...Array.from({ length: 45 }, (_, i) => row(idOf(200 + i), '3', 'Sprinklers')).flat(),
    ...Array.from({ length: 45 }, (_, i) => row(idOf(300 + i), '1', 'New', 'B,R-2')).flat(),
    ...row(idOf(400), '6', 'Demolish', 'B')
  ];

  it('draws from each band of each question, and names a band that gives none', async () => {
    const r = ready(many);
    await run(r, [], standIn().ask, 'k');
    const { code, out } = known(r, ['--sample']);
    expect(code).toBe(0);
    const bands = out.filter((l) => l.startsWith('band '));
    expect(bands).toHaveLength(26);
    expect(bands).toContain('band adds_floor_area 0.9 to 1 holds 50 drawn 40');
    expect(bands).toContain('band adds_floor_area 0.1 to 0.3 holds 45 drawn 40');
    expect(bands).toContain('band adds_floor_area 0.3 to 0.5 holds 0 drawn 0');
    // Permits drawn for the first question are drawn for the next ones too.
    expect(bands).toContain('band removes_floor_area 0 to 0.1 holds 95 drawn 20');
    expect(bands.slice(-2)).toEqual([
      'band uses 0 to 1 holds 45 drawn 40 with several codes',
      'band uses 0 to 1 holds 1 drawn 1 with one code or none'
    ]);

    expect(out.at(-1)).toMatch(/^drawn \d+ already read 0$/);
    const permits = out.slice(bands.length, -1).map((l) => {
      const [thing, , ...rest] = l.split(' ');
      return { thing, drawn: JSON.parse(rest.join(' ')) as { question: string }[] };
    });
    expect(new Set(permits.map((p) => p.thing)).size).toBe(permits.length);
    const count = (q: string) =>
      permits.filter((p) => p.drawn.some((d) => d.question === q)).length;
    expect(count('adds_floor_area')).toBe(80);
    expect(count('changes_use')).toBe(30);
    expect(count('uses')).toBe(41);
    expect(permits.some((p) => p.drawn.length > 1)).toBe(true);
    expect(permits.find((p) => p.thing === `permit:${idOf(400)}`)!.drawn).toEqual([
      { question: 'uses', low: 0, high: 1, of: 1, taken: 1 }
    ]);
    expect(known(r, ['--sample', '--seed', '1']).out).toEqual(out);
    expect(known(r, ['--sample', '--seed', '7']).out).not.toEqual(out);
    expect(known(r, ['--seed', '7']).code).toBe(2);
  });

  it('says which permits drawn are read already, and draws the same whatever is read', async () => {
    const r = ready(many);
    await run(r, [], standIn().ask, 'k');
    const { out } = known(r, ['--sample']);
    const drawnFor = (question: string) =>
      out
        .filter((l) => l.startsWith('permit:') && l.includes(question))
        .map((l) => l.split(' ')[0]);
    const thingFor = drawnFor('adds_floor_area');
    const byHand = (thing: string, adds: string) => ({
      ...reading(1, adds, null),
      thing,
      drawn: []
    });
    const [read, unsettled] = thingFor.filter((k) => {
      const line = out.find((l) => l.startsWith(`${k} `))!;
      return JSON.parse(line.slice(line.indexOf('['))).length === 1;
    });
    const file = join(r.root, HAND_READ_SPACE_PATH);
    mkdirSync(dirname(file), { recursive: true });
    const permits = [byHand(read, 'yes'), byHand(unsettled, 'unsure')];
    writeFileSync(file, JSON.stringify({ permits }));

    const again = known(r, ['--sample']).out;
    expect(again.at(-1)).toMatch(/^drawn \d+ already read 1$/);
    expect(again.find((l) => l.startsWith(`${read} `))).toMatch(/\] already read$/);
    // What is unsure on the question it is drawn for is read anew.
    expect(again.find((l) => l.startsWith(`${unsettled} `))).toMatch(/\]$/);
    const plain = again.slice(0, -1).map((l) => l.replace(/ already read$/, ''));
    expect(plain).toEqual(out.slice(0, -1));
  });

  it('draws no sample while a request has no answer', async () => {
    const r = ready(three());
    expect((await run(r, ['--concurrency', '1'], standIn(2).ask, 'k')).code).toBe(1);
    const { code, out, err } = known(r, ['--sample']);
    expect(code).toBe(2);
    expect(out).toEqual([]);
    expect(err).toEqual(['1 of 3 requests have no answer: run history area ask first']);
  });

  it('prints what is shown of a permit, and no chance', async () => {
    const r = ready(three());
    await run(r, [], standIn().ask, 'k');
    const { code, out } = known(r, ['--state', `permit:${idOf(1)}`]);
    expect(code).toBe(0);
    const shown = JSON.parse(out[0]);
    expect(shown).toMatchObject({ thing: `permit:${idOf(1)}`, asks: 'change' });
    expect(shown.record.descriptions[0].text).toBe('Add a story');
    expect(shown.same_lots).toEqual([]);
    expect(shown).not.toHaveProperty('guide');
    expect(out.join()).not.toContain('0.9');
    expect(known(r, ['--state', 'permit:9']).err).toEqual(['not asked about: permit:9']);
    expect(known(r, ['--state']).code).toBe(2);
  });
});
