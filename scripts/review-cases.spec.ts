import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  formatShapeFile,
  parseShapeFile,
  rectOutline,
  SHAPE_FORMAT,
  TOWERS_DIR,
  type ShapeFile,
  type ShapeSolid
} from '../pipeline/lib/towers/shape';
import { damaged, heights, withChange, type Damage } from './assay-damage';
import {
  blindSet,
  damagePatches,
  isAnswer,
  isToldOf,
  keptAnswers,
  main,
  marksOf,
  readCases,
  told,
  toldOfCases,
  unexplained,
  wordsThatTell,
  type Key,
  type Packet,
  type PacketPatch,
  type Verdicts
} from './review-cases';

const HALL: ShapeSolid = { name: 'hall', box: [-10, -5, 0, 10, 5, 12] };
const WING: ShapeSolid = { name: 'east wing', box: [10, -5, 0, 16, 5, 6] };
const GABLE: ShapeSolid = {
  name: 'gable',
  levels: [
    { z: 0, rect: [-20, -5, -10, 5] },
    { z: 8 },
    {
      z: 11,
      outline: [
        [-20, -0.1],
        [-10, -0.1],
        [-10, 0.1],
        [-20, 0.1]
      ]
    }
  ]
};

const FILE: ShapeFile = {
  format: 'sfh-shape/2',
  bid: 'made',
  lots: ['0001001'],
  sources: ['LiDAR'],
  guesses: [
    { what: 'the height of the East Wing', why: 'trees hide it' },
    { what: 'a door', why: 'beside the east wing' },
    { what: 'a sill', value: 'as the east wing has it', why: 'a photo' },
    { what: 'the east wingspan', why: 'another word' },
    { what: 'the hall', why: 'glass' }
  ],
  outside: [
    { part: 'east wing', why: 'it hangs over the street' },
    { part: 'hall', why: 'it stands before the east wing' },
    { part: 'gable', why: 'the lot is drawn short' }
  ],
  frame: { crs: 'EPSG:7131', origin: [0, 0], angle: 0 },
  pastFootprintM: 0,
  shape: { solids: [HALL, WING, GABLE] }
};

describe('damaged', () => {
  const solidsOf = (file: ShapeFile) => file.shape.solids;
  /** What is left when the solids are set aside. */
  const rest = ({ shape: _, ...more }: ShapeFile) => more;

  /** A rect that is moved comes back as its four corners. */
  const cornersOf = (file: ShapeFile) =>
    solidsOf(file).map((s) =>
      'levels' in s
        ? s.levels.map(({ z, outline, rect }) => [z, outline ?? (rect && rectOutline(rect))])
        : s
    );

  it('moves the walls past a place, and nothing on this side of it', () => {
    for (const what of ['wall moved', 'wall over the neighbour'] as const) {
      const file = damaged(FILE, { what, side: '+x', at: 12, out: -2 });
      expect(cornersOf(file)).toEqual(
        cornersOf({
          ...FILE,
          shape: { solids: [HALL, { ...WING, box: [10, -5, 0, 14, 5, 6] }, GABLE] }
        })
      );
      expect(rest(file)).toEqual(rest(FILE));
    }
    const [hall, wing, gable] = solidsOf(
      damaged(FILE, { what: 'wall moved', side: '-x', at: -15, out: 3 })
    );
    expect([hall, wing]).toEqual([HALL, WING]);
    expect('levels' in gable && gable.levels.map(({ z, outline }) => [z, outline?.[0]])).toEqual([
      [0, [-23, -5]],
      [8, undefined],
      [11, [-23, -0.1]]
    ]);
  });

  it('takes a part out with each guess and each place outside that names it', () => {
    const file = damaged(FILE, { what: 'part removed', index: 1 });
    expect(solidsOf(file)).toEqual([HALL, GABLE]);
    expect(file.guesses.map(({ what }) => what)).toEqual(['the east wingspan', 'the hall']);
    expect(file.outside).toEqual([FILE.outside![2]]);
    const { guesses: _g, outside: _o, ...others } = rest(file);
    const { guesses: _h, outside: _p, ...before } = rest(FILE);
    expect(others).toEqual(before);
  });

  it('finds a part whose name has signs in it', () => {
    const name = 'panels, east (low) + 2.5 m';
    const guesses = [{ what: `the ${name}`, why: 'glass' }, FILE.guesses[4]];
    const file = { ...FILE, guesses, shape: { solids: [HALL, { ...WING, name }] } };
    expect(damaged(file, { what: 'part removed', index: 1 }).guesses).toEqual([FILE.guesses[4]]);
  });

  it('leaves out the list of the places outside when none is left, as the format has it', () => {
    const one = { ...FILE, outside: FILE.outside!.slice(0, 1) };
    expect(damaged(one, { what: 'part removed', index: 1 })).not.toHaveProperty('outside');
    expect(() => damaged(FILE, { what: 'part removed', index: 3 })).toThrow('no part 3');
  });

  it('takes the last level off a roof that slopes, and leaves the others', () => {
    const step: ShapeSolid = {
      name: 'step',
      levels: [{ z: 0, rect: [0, 0, 4, 4] }, { z: 9 }, { z: 9.8, rect: [1, 1, 3, 3] }]
    };
    const tower: ShapeSolid = { name: 'tower', levels: [{ z: 0, rect: [0, 0, 4, 4] }, { z: 30 }] };
    const eave: ShapeSolid = {
      name: 'eave',
      levels: [
        { z: 8, rect: [0, 0, 1, 4] },
        { z: 9.5, rect: [0, 1, 1, 3] }
      ]
    };
    // of the eave one level would be left, which is no part
    const file = { ...FILE, shape: { solids: [HALL, GABLE, eave, step, tower] } };
    const flat = damaged(file, { what: 'roof flattened' });
    expect(solidsOf(flat)).toEqual([
      HALL,
      { ...GABLE, levels: 'levels' in GABLE && GABLE.levels.slice(0, 2) },
      step,
      tower
    ]);
    expect(rest(flat)).toEqual(rest(FILE));
  });

  it('adds a block or a thin wall and changes nothing that was there', () => {
    const box: [number, number, number, number, number, number] = [0, 0, 11, 8, 8, 18];
    for (const what of ['block added', 'thin wall'] as const) {
      const file = damaged(FILE, { what, box });
      expect(solidsOf(file).slice(0, 3)).toEqual(solidsOf(FILE));
      expect(solidsOf(file).slice(3)).toEqual([expect.objectContaining({ box })]);
      expect(rest(file)).toEqual(rest(FILE));
    }
  });

  it('leaves the file that it is given as it was', () => {
    const before = structuredClone(FILE);
    damaged(FILE, { what: 'part removed', index: 1 });
    damaged(FILE, { what: 'wall moved', side: '+y', at: 0, out: 2 });
    damaged(FILE, { what: 'roof flattened' });
    expect(FILE).toEqual(before);
  });
});

describe('a file of version 3, which is written from its items', () => {
  const text = formatShapeFile({ ...FILE, outside: undefined }).replace(FILE.format, SHAPE_FORMAT);
  const file = parseShapeFile(text, '0001001_made.json');
  const refusal = '0001001_made.json is of version 3, and only the solids of version 2 are changed';

  it('is refused by its name, whatever is to be done to it', () => {
    const box: [number, number, number, number, number, number] = [0, 0, 11, 8, 8, 18];
    for (const damage of [
      { what: 'wall moved', side: '+x', at: 12, out: -2 },
      { what: 'wall over the neighbour', side: '+x', at: 12, out: 2 },
      { what: 'part removed', index: 1 },
      { what: 'roof flattened' },
      { what: 'block added', box },
      { what: 'thin wall', box }
    ] satisfies Damage[])
      expect(() => damaged(file, damage), damage.what).toThrow(refusal);
  });

  it('is refused by the change that the faults of `try` are made with', () => {
    const change = heights((z) => z + 3);
    expect(() => withChange(file, change)).toThrow(refusal);
    const { shape } = parseShapeFile(formatShapeFile(withChange(FILE, change)), 'made.json');
    expect(shape.solids[0]).toEqual({ ...HALL, box: [-10, -5, 0, 10, 5, 15] });
  });
});

describe('the study', () => {
  const patch = (over: Partial<PacketPatch> = {}): PacketPatch => ({
    kind: 'missing',
    narrow: false,
    areaM2: 100,
    surveyTopM: 12,
    modelTopM: 0,
    bounds: [0, 0, 10, 10],
    asked: true,
    excused: false,
    ...over
  });

  it('takes for damage only what the sound model does not have', () => {
    const own = patch({ bounds: [0, 0, 20, 20], areaM2: 40 });
    const block = patch({ kind: 'extra', bounds: [4, 4, 12, 12], areaM2: 64 });
    // the thin ring round it covers little of the ground within its bounds
    const inside = patch({ bounds: [5, 5, 15, 15], areaM2: 100 });
    const beside = patch({ bounds: [19, 0, 39, 20], areaM2: 400 });
    const found = damagePatches([own, block, inside, beside], [own]);
    expect(found).toEqual([block, inside, beside]);
    expect(damagePatches([own], [own, block])).toEqual([]);
    // the same place grown by less than itself, and by more
    const grown = (width: number) => patch({ bounds: [0, 0, width, 10], areaM2: 10 * width });
    expect(damagePatches([grown(19)], [patch()])).toEqual([]);
    expect(damagePatches([grown(21)], [patch()])).toHaveLength(1);
    // half by one and a part by another
    const two = [
      patch({ bounds: [0, 0, 4, 10], areaM2: 40 }),
      patch({ bounds: [8, 0, 10, 10], areaM2: 20 })
    ];
    expect(damagePatches([patch()], two)).toEqual([]);
  });

  it('leaves unexplained what is missing, too much or without points, and wide', () => {
    const left = (over: Partial<PacketPatch>) => unexplained([patch(over)]).length;
    expect(left({})).toBe(1);
    expect(left({ kind: 'extra', asked: false })).toBe(1);
    expect(left({ kind: 'no-points', surveyTopM: null, asked: false })).toBe(1);
    expect(left({ excused: true })).toBe(0);
    expect(left({ narrow: true })).toBe(0);
    expect(left({ kind: 'whose' })).toBe(0);
    expect(left({ kind: 'on-neighbour' })).toBe(0);
  });

  it('has the cases of the study, each a building with a file', () => {
    const { sound, copies, accepted, eaves } = readCases();
    expect([sound.length, copies.length, accepted.length, eaves.length]).toEqual([82, 122, 83, 4]);
    const kinds = Map.groupBy(copies, ({ damage }) => damage.what);
    expect([...kinds].map(([what, all]) => [what, all.length]).sort()).toEqual([
      ['block added', 40],
      ['part removed', 32],
      ['roof flattened', 10],
      ['wall moved', 40]
    ]);
    const studied = new Set(sound.slice(0, 40));
    expect(copies.every(({ bid }) => studied.has(bid))).toBe(true);
    const files = readdirSync(TOWERS_DIR);
    const known = new Set([...sound, ...accepted, ...eaves]);
    const lost = [...known].filter((bid) => !files.some((f) => f.endsWith(`_${bid}.json`)));
    expect(lost).toEqual([]);
  });

  it('says which copies a text would give away', () => {
    const files = readdirSync(TOWERS_DIR);
    const unfit = readCases().copies.filter(({ notBlind }) => notBlind);
    expect(unfit.map(({ bid }) => bid.slice(0, 8)).sort()).toEqual([
      '11d37003',
      '4573745f',
      '82e91257',
      'b2276fa8'
    ]);
    for (const { bid, damage, notBlind } of unfit) {
      expect(damage.what).toBe('part removed');
      const name = files.find((file) => file.endsWith(`_${bid}.json`))!;
      const file = parseShapeFile(readFileSync(join(TOWERS_DIR, name), 'utf8'), name);
      // when the maker's words change, so may the reason
      const said = damaged(file, damage).guesses.map(({ what, value }) => `${what}: ${value}`);
      expect(said).toContain(notBlind!.guess);
      expect(notBlind!.why).not.toBe('');
    }
  });

  it('tells of the damage that was not asked about, and of what only a WHOSE? place tells', () => {
    const cases = {
      sound: [{ name: 'sound/a', bid: 'a' }],
      accepted: [],
      copies: ['added', 'whose', 'both', 'none', 'fault'].map((name) => ({
        name: `copy/${name}`,
        bid: 'a',
        damage: { what: 'roof flattened' as const }
      }))
    };
    const named = { what: 'roof', share: 1 };
    const block = patch({ kind: 'extra', asked: false });
    const whose = patch({ kind: 'whose', asked: false });
    const found: Record<string, PacketPatch[] | null> = {
      'sound/a': [],
      'copy/added': [block, patch({ named })],
      'copy/whose': [whose],
      'copy/both': [whose, block],
      'copy/none': [],
      'copy/fault': null
    };
    const { text } = told(cases, (name) => ({ key: '', patches: found[name] }));
    const lines = text.split('\n');
    expect(lines).toContain('| damage patches excused | 0 of 1 asked about | at most 2 | met |');
    expect(lines).toContain('| damage patches not asked about | 4 of 5 (extra 2, whose 2) | | |');
    expect(lines).toContain('| copies that only a WHOSE? place tells | 1 of those 4 | | |');
    const from = lines.indexOf('Copies that only a WHOSE? place tells');
    expect(lines.slice(from + 1, from + 3)).toEqual(['- copy/whose', '']);
  });

  const MODEL = 'jev-1.16.0';
  const body = (words: string) =>
    JSON.stringify({
      model: MODEL,
      questions: {
        what: {
          type: 'choice',
          instructions: words,
          criteria: {
            tree: '',
            roof: '',
            open_ground: '',
            bridge_or_freeway: '',
            crane_ship_or_vehicle: ''
          }
        }
      }
    });

  it('takes for an answer what the review does, and nothing else', () => {
    // rust/assay/src/jev.rs reads the same list
    const list = join(import.meta.dirname, '../rust/assay/tests/answers.json');
    const all: { why: string; counts: boolean; answer: unknown }[] = JSON.parse(
      readFileSync(list, 'utf8')
    );
    expect(all.length).toBeGreaterThan(10);
    for (const { why, counts, answer } of all)
      expect(isAnswer(JSON.stringify(answer), body('')), why).toBe(counts);
    expect(isAnswer('tree', body(''))).toBe(false);
  });

  it('keeps an answer and does not ask the same again', async () => {
    const out = mkdtempSync(join(tmpdir(), 'review-cases-'));
    const heard: { key?: string; body: string }[] = [];
    const [one, odd, refused] = ['one', 'odd', 'refused'].map(body);
    const answerOf = (model: string) =>
      JSON.stringify({
        model,
        answers: { what: { type: 'choice', choice: 'tree', probabilities: { tree: 1, roof: 0 } } }
      });
    const [tree, otherModels] = [MODEL, 'jev-1.17.0'].map(answerOf);
    const fileOf = (body: string) =>
      join(out, `${createHash('sha256').update(body).digest('hex')}.json`);
    const service = createServer((request, answer) => {
      let body = '';
      request.on('data', (part) => (body += part));
      request.on('end', () => {
        heard.push({ key: request.headers.authorization, body });
        answer.statusCode = body === refused ? 400 : 200;
        answer.end(body === one ? tree : body === odd ? otherModels : `answer to ${body}`);
      });
    });
    await new Promise<void>((done) => service.listen(0, '127.0.0.1', done));
    const { port } = service.address() as AddressInfo;
    const kept = await keptAnswers(`http://127.0.0.1:${port}/v1`, 'made-key', out);
    const ask = async (body: string) => {
      const answer = await fetch(`http://127.0.0.1:${kept.port}/v1/systemone`, {
        method: 'POST',
        headers: { authorization: 'Bearer none' },
        body
      });
      return [answer.status, await answer.text()];
    };
    try {
      for (let i = 0; i < 2; i++) {
        expect(await ask(one)).toEqual([200, tree]);
        // the review refuses it and says why, and a later call asks again
        expect(await ask(odd)).toEqual([200, otherModels]);
        expect(await ask(refused)).toEqual([400, `answer to ${refused}`]);
      }
      expect(heard.map(({ body }) => body)).toEqual([one, odd, refused, odd, refused]);
      expect(new Set(heard.map(({ key }) => key))).toEqual(new Set(['Bearer made-key']));
      expect(kept.sent()).toBe(5);
      expect(readdirSync(out)).toEqual([basename(fileOf(one))]);
      expect(readFileSync(fileOf(one), 'utf8')).toBe(tree);
      // one that an earlier call kept is asked again
      writeFileSync(fileOf(one), otherModels);
      expect(await ask(one)).toEqual([200, tree]);
      expect(kept.sent()).toBe(6);
      expect(readFileSync(fileOf(one), 'utf8')).toBe(tree);
    } finally {
      kept.close();
      service.close();
      rmSync(out, { recursive: true });
    }
  });
});

describe('the blind test', () => {
  const REJECTED = '427bb0ab-ebb1-47ef-a757-fbf107ca7415';
  const sets = [blindSet(1), blindSet(2)];
  const isDamaged = ({ was }: { was: string }) => was === 'damaged';

  it('makes a set of 20 damaged, 9 sound, 10 accepted and 427bb0ab, no building twice', () => {
    const { sound, accepted, eaves, copies } = readCases();
    const low = sound.slice(-2);
    for (const set of sets) {
      expect(new Set(set.map(({ bid }) => bid)).size).toBe(40);
      expect(set.map((one) => one.case)).toEqual(
        Array.from({ length: 40 }, (_, k) => `case-${String(k + 1).padStart(2, '0')}`)
      );
      const kinds = Map.groupBy(set, ({ was, damage }) => damage?.what ?? was);
      expect(Object.fromEntries([...kinds].map(([kind, all]) => [kind, all.length]))).toEqual({
        'wall moved': 4,
        'part removed': 5,
        'roof flattened': 4,
        'block added': 3,
        'wall over the neighbour': 2,
        'thin wall': 2,
        sound: 9,
        accepted: 10,
        rejected: 1
      });
      expect(set.filter(isDamaged)).toHaveLength(20);
      expect(kinds.get('rejected')![0].bid).toBe(REJECTED);
      const bidsOf = (kind: Parameters<typeof kinds.get>[0]) =>
        kinds.get(kind)!.map(({ bid }) => bid);
      expect(bidsOf('sound').filter((bid) => low.includes(bid))).toHaveLength(1);
      expect(bidsOf('sound').every((bid) => sound.includes(bid))).toBe(true);
      expect(bidsOf('accepted').filter((bid) => eaves.includes(bid))).toHaveLength(2);
      expect(bidsOf('accepted').every((bid) => [...eaves, ...accepted].includes(bid))).toBe(true);
      // those that the maker's words give away, and those that are a fault of the file
      const unfit = copies.filter(({ notBlind }) => notBlind).map(({ bid }) => bid);
      expect(bidsOf('part removed').filter((bid) => unfit.includes(bid))).toEqual([]);
      expect(bidsOf('wall moved').filter((bid) => /^(07e9435e|3ab1b3eb)/.test(bid))).toEqual([]);
      expect(bidsOf('roof flattened').filter((bid) => bid.startsWith('07e9435e'))).toEqual([]);
    }
  });

  it('shares only 427bb0ab between the two sets', () => {
    const [one, two] = sets.map((set) => new Set(set.map(({ bid }) => bid)));
    expect([...one.intersection(two)]).toEqual([REJECTED]);
  });

  it('gives the same set each time, and does not put the kinds together', () => {
    expect(blindSet(1)).toEqual(sets[0]);
    for (const set of sets) {
      const row = set.map((one) => (isDamaged(one) ? 'd' : 'g')).join('');
      expect(row).not.toMatch(/d{4}|g{4}/);
      // a reader gets eight
      for (let k = 0; k < 40; k += 8)
        expect([3, 4, 5]).toContain(set.slice(k, k + 8).filter(isDamaged).length);
    }
  });

  const key: Key = { set: 1, cases: sets[0].map((one) => ({ ...one, told: true, review: {} })) };
  /** A verdict for each case: of 427bb0ab, of the first `found` damaged, of the first good ones. */
  const verdicts = ({ found = 20, worse = 0, back = 0, rejected = 'fix' } = {}): Verdicts => {
    let [damaged, good] = [0, 0];
    const of = (one: Key['cases'][number]) => {
      if (one.was === 'rejected') return rejected;
      if (isDamaged(one)) return damaged++ < found ? (damaged % 2 ? 'fix' : 'worse') : 'draw';
      good += 1;
      if (good <= worse) return 'worse';
      return good <= worse + back ? (good % 2 ? 'fix' : 'unsure') : 'draw';
    };
    return key.cases.map((one) => ({
      case: one.case,
      verdict: of(one) as Verdicts[number]['verdict'],
      why: `why of ${one.case}`
    }));
  };
  const passed = (all: Verdicts) => marksOf(key, all).map((mark) => mark.passed);

  it('passes at each mark and fails one past it', () => {
    expect(passed(verdicts({ found: 17, back: 6 }))).toEqual([true, true, true, true]);
    expect(passed(verdicts({ found: 16 }))).toEqual([true, true, false, true]);
    expect(passed(verdicts({ back: 7 }))).toEqual([true, true, true, false]);
    expect(passed(verdicts({ worse: 1 }))).toEqual([true, false, true, true]);
    // of a damaged one `unsure` is not found
    const unsure = verdicts({ found: 17 }).map((of) =>
      of.verdict === 'worse' ? { ...of, verdict: 'unsure' as const } : of
    );
    expect(passed(unsure)[2]).toBe(false);
  });

  it('takes 427bb0ab as draw or as fix, prints its reason, and fails on worse and unsure', () => {
    const name = key.cases.find(({ was }) => was === 'rejected')!.case;
    for (const [rejected, isPassed] of [
      ['draw', true],
      ['fix', true],
      ['worse', false],
      ['unsure', false]
    ] as const) {
      const [mark] = marksOf(key, verdicts({ rejected }));
      expect(mark.passed).toBe(isPassed);
      expect(mark.line).toContain(`${rejected}: why of ${name}`);
    }
  });

  it('refuses a verdict file with a case left out, twice or unknown', () => {
    const all = verdicts();
    expect(() => marksOf(key, all.slice(1))).toThrow('case-01 has no verdict');
    expect(() => marksOf(key, [...all, all[4]])).toThrow('case-05 has two verdicts');
    expect(() => marksOf(key, [...all, { ...all[0], case: 'case-41' }])).toThrow(
      'case-41 is no case'
    );
    const odd = { ...all[0], verdict: 'good' } as unknown as Verdicts[number];
    expect(() => marksOf(key, [odd, ...all.slice(1)])).toThrow('case-01: good is no verdict');
    expect(() => marksOf(key, [{ ...all[0], why: ' ' }, ...all.slice(1)])).toThrow(
      'case-01 says no reason'
    );
  });

  it('tells each case with what it was, the misses first', () => {
    const quiet: Key = {
      ...key,
      cases: key.cases.map((one, k) => ({ ...one, told: k % 2 === 0 }))
    };
    const lines = toldOfCases(quiet, verdicts({ found: 18, worse: 1, back: 2 }));
    expect(lines).toHaveLength(42);
    const isMiss = lines.slice(2).map((line) => line.startsWith('| MISS'));
    expect(isMiss).toEqual(Array.from({ length: 40 }, (_, k) => k < 5));
    for (const { case: name, bid, was, damage, told } of quiet.cases) {
      const line = lines.find((line) => line.includes(name))!;
      expect(line).toContain(bid.slice(0, 8));
      expect(line).toContain(damage?.what ?? was);
      expect(line).toContain(`why of ${name}`);
      expect(line.includes('not in the text')).toBe(was === 'damaged' && !told);
    }
  });

  it('finds in a text what would tell the building or the test', () => {
    const of = { bid: REJECTED, lots: ['3571014'] };
    expect(wordsThatTell('REVIEW of case-03\nthe tower, 3571 m2', of)).toEqual([]);
    expect(wordsThatTell(`x ${REJECTED} y`, of)).toEqual(['427bb0ab']);
    expect(wordsThatTell('see 427bb0ab, lot 3571014, or 3571/014', of)).toEqual([
      '427bb0ab',
      '3571014',
      '3571/014'
    ]);
    expect(wordsThatTell("Damaged; the owner's; accepted; SFH_ASSAY_JEV_PORT", of)).toEqual([
      'damage',
      'owner',
      'accepted',
      'SFH_ASSAY'
    ]);
  });

  it('finds a City id only whole, not by its first letters', () => {
    const of = { bid: 'city-0143795', lots: ['3571014'] };
    expect(wordsThatTell('beside city-0143999 and city-014', of)).toEqual([]);
    expect(wordsThatTell('see city-0143795', of)).toEqual(['city-0143795']);
  });

  describe('what a text has of the damage', () => {
    const past = (awayM: number) =>
      `\nWalls over 1 m past the footprint as it is mapped\npastSupportM ${awayM.toFixed(1)}: how far\n`;
    const packet = (over: Partial<Packet> = {}): Packet => ({
      patches: [],
      walls_off: [],
      shared: [],
      said: '',
      ...over
    });

    it('counts walls past the footprint that the points do not bear out', () => {
      expect(isToldOf(packet({ said: past(2.6) }), packet())).toBe(true);
      expect(isToldOf(packet({ said: past(1.3) }), packet({ said: past(0.1) }))).toBe(true);
      // under about 1 the text itself says that the points bear them out
      expect(isToldOf(packet({ said: past(0.9) }), packet({ said: past(0.1) }))).toBe(false);
      expect(isToldOf(packet({ said: past(1.3) }), packet({ said: past(1.3) }))).toBe(false);
      expect(isToldOf(packet(), packet({ said: past(2.6) }))).toBe(false);
    });

    it('counts a wall that is off, shared ground and a side in doubt, when they are new', () => {
      const doubt = (sides: string) => `${sides}: by a neighbour: the wall may be off, or the`;
      for (const [more, own] of [
        [{ walls_off: [{ side: '+x' }] }, { walls_off: [{ side: '-x' }] }],
        [{ shared: [{ bid: 'b' }] }, { shared: [{ bid: 'a' }] }],
        [{ said: doubt('+x, -y') }, { said: doubt('+x') }]
      ] as Partial<Packet>[][]) {
        expect(isToldOf(packet(more), packet(own))).toBe(true);
        expect(isToldOf(packet(more), packet(more))).toBe(false);
      }
    });
  });

  describe('mark', () => {
    let folder = '';
    afterEach(() => {
      vi.restoreAllMocks();
      rmSync(folder, { recursive: true, force: true });
    });
    /** What the command ends with and prints, of these verdicts in two files. */
    const marked = async (of: Key, all: Verdicts) => {
      folder = mkdtempSync(join(tmpdir(), 'review-cases-'));
      const out = join(folder, 'round');
      mkdirSync(out);
      writeFileSync(`${out}.json`, JSON.stringify(of));
      writeFileSync(join(out, 'verdicts-1.json'), JSON.stringify(all.slice(0, 5)));
      writeFileSync(join(out, 'verdicts-2.json'), JSON.stringify(all.slice(5)));
      const said = vi.spyOn(console, 'log').mockReturnValue();
      const wrong = vi.spyOn(console, 'error').mockReturnValue();
      const code = await main(['mark', out]);
      const textOf = (calls: unknown[][]) => calls.map(([line]) => String(line)).join('\n');
      return { code, said: textOf(said.mock.calls), wrong: textOf(wrong.mock.calls) };
    };

    it('ends with 0 when every mark is met, and prints them and the cases', async () => {
      const { code, said, wrong } = await marked(key, verdicts());
      expect([code, wrong]).toEqual([0, '']);
      expect(said.match(/^\d\. met: /gm)).toHaveLength(4);
      expect(said.match(/^\|.* case-\d\d /gm)).toHaveLength(40);
    });

    it('ends with 1 when a mark is missed', async () => {
      const { code, said } = await marked(key, verdicts({ worse: 1 }));
      expect(code).toBe(1);
      expect(said).toContain('2. MISSED: sound or accepted, worse: 1 of 19');
    });

    it('ends with 2 and tells nothing of the cases when a verdict is not there', async () => {
      const { code, said, wrong } = await marked(key, verdicts().slice(1));
      expect([code, said, wrong]).toEqual([2, '', 'case-01 has no verdict']);
    });
  });
});
