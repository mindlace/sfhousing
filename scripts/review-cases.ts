// Two tries of the packets of `scripts/assay review`: the study of what Jev says of the places in
// them, and the blind test of whoever judges a model by one (docs/dev/model-review.md).
//
//   jev with-key -- npx tsx scripts/review-cases.ts blind --set 1|2|3 --out <dir>
//   npx tsx scripts/review-cases.ts mark <dir>
//
// `blind` makes 40 packets, <dir>/case-01 to case-40, and beside the folder <dir>.json, which says
// what each case is. Set 3, of whether the mapped outline catches the building, has 32. A call that
// is broken off is gone on with by the next. `mark` holds the verdicts, <dir>/verdicts-<k>.json, to
// the four marks: exit 0 when all are met, 1 when one is missed, 2 when it cannot run.
//
// The study: its cases (`review-cases.json`) through `scripts/assay review`, which asks Jev what stands
// where a model is lower than the survey: 40 sound models, 83 that the owner accepted and 122
// damaged copies of the 40.
//
//   jev with-key -- npx tsx scripts/review-cases.ts study --out <dir> [--minutes <n>]
//
// It works in a copy of this tree, so that no committed file changes, and needs the LiDAR of the
// buildings. A packet a case, the answers and the results are kept under <dir>; a second call goes on
// where the first stopped, and asks nothing again that has its answer. With --minutes it takes no new
// case after so long. Prints a line a case, then the table (<dir>/table.md too). Exit 0 when every
// bar is met, 1 when one is not, 2 when it cannot run, 3 when cases are left.
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  utimesSync,
  writeFileSync
} from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { filesUnder, INPUTS_FILE } from '../pipeline/assayer/inputs.js';
import { shortBid } from '../pipeline/lib/towers/drawn.js';
import {
  formatShapeFile,
  parseShapeFile,
  TOWERS_DIR,
  type ReviewedPatch,
  type ShapeFile
} from '../pipeline/lib/towers/shape.js';
import { ROOT, TOWERS } from './assay-copy.js';
import { damaged, inCopy, type Damage } from './assay-damage.js';
import { outlinesChanged, type OutlineChange } from './assay-outline.js';

const USAGE = `usage: review-cases.ts study --out <dir> [--minutes <n>]
       review-cases.ts blind --set 1|2|3 --out <dir>
       review-cases.ts mark <dir>`;
const KEY = 'TYPESAFE_API_KEY';
const SERVICE = 'https://api.typesafe.ai/v1/systemone';
/** Packets at once: others model on this machine. */
const AT_ONCE = 6;
/** The first of `sound` are the study's own. */
const STUDIED = 40;

/** A place of `review.json` (rust/assay/src/review.rs). */
export interface PacketPatch {
  kind: ReviewedPatch['kind'];
  narrow: boolean;
  areaM2: number;
  surveyTopM: number | null;
  modelTopM: number;
  bounds: [x0: number, y0: number, x1: number, y1: number];
  asked: boolean;
  named?: { what: string; share: number };
  excused: boolean;
}

/** A guess that is left in a copy and tells which part was taken out of it. */
interface GivenAway {
  /** The guess as `what: value`. */
  guess: string;
  why: string;
}

export interface Cases {
  sound: string[];
  /** One with `notBlind` is no case for a judge who is not to know what was done. */
  copies: { bid: string; damage: Damage; notBlind?: GivenAway }[];
  accepted: string[];
  /** Buildings whose walls stand under wide eaves, accepted by the owner too. */
  eaves: string[];
  /** Copies for the blind test alone: walls over a neighbour, thin walls past a building's end. */
  made: { bid: string; damage: Damage }[];
  /** For set 3: outlines that do not catch the building, as they are on the map. */
  outlineMisses: string[];
  /** Models that are right (`sound`, or an agent's `draw`), in neither other set, whose outline is changed for the test. */
  outlineMade: { bid: string; change: OutlineChange }[];
  outlineFits: string[];
  /** By the photo of 2025 gone, replaced, or with a part more or less than in 2023. */
  changed: string[];
  /**
   * Of the lists above, those with no model any more, as the building is gone or is part of another
   * now. They stay in their lists, since the sets are drawn from them. The study leaves them out.
   */
  gone: string[];
}

/**
 * Copies with a part taken out whose guesses still tell of it. `damaged` takes out each guess that
 * has the part's name; these have it in other words, and a rule for such words would also take out
 * what is said of parts that still stand.
 */
const GIVEN_AWAY: Record<string, GivenAway> = {
  '11d37003-2173-4ab5-a66f-61632df8ad19': {
    guess: 'cornice depth from top to bottom: 0.6 m',
    why: 'the front cornice is gone; the guess is of the rear cornice too'
  },
  '4573745f-e539-4561-a3b1-1df8b12d18ff': {
    guess: 'light well: roofed at 9.7 m, solid below',
    why: 'the light well roof is gone; the well has a parapet that still stands'
  },
  '82e91257-3382-4c72-863d-cf550537c8fa': {
    guess: 'canopy undersides: flat, 0.2 m under the outer edge',
    why: 'the low canopy is gone; the guess is of the high canopy too'
  },
  'b2276fa8-d3d1-4ef2-b8d7-595b89578720': {
    guess: 'underside of the west and south parapets: 6.8 m',
    why: 'the south parapet is gone; the guess is of the west parapet too'
  }
};

export function readCases(): Cases {
  const text = readFileSync(join(import.meta.dirname, 'review-cases.json'), 'utf8');
  const { copies, ...others } = JSON.parse(text) as Cases;
  return {
    ...others,
    copies: copies.map((copy) => {
      const notBlind = copy.damage.what === 'part removed' && GIVEN_AWAY[copy.bid];
      return notBlind ? { ...copy, notBlind } : copy;
    })
  };
}

const areaOf = ([x0, y0, x1, y1]: PacketPatch['bounds']) =>
  Math.max(x1 - x0, 0) * Math.max(y1 - y0, 0);

/**
 * How much of a patch lies under another, by their bounds: a patch that fills a part of its bounds
 * covers no more than that part of the ground they share.
 */
function covered(patch: PacketPatch, other: PacketPatch): number {
  const [[x0, y0, x1, y1], [u0, v0, u1, v1]] = [patch.bounds, other.bounds];
  const shared = areaOf([Math.max(x0, u0), Math.max(y0, v0), Math.min(x1, u1), Math.min(y1, v1)]);
  const within = ({ areaM2, bounds }: PacketPatch) => (areaM2 * shared) / (areaOf(bounds) || 1);
  return Math.min(within(patch), within(other));
}

/** What the damage did: patches of which under half lies under the sound model's of the same kind. */
export const damagePatches = (patches: PacketPatch[], ofSound: PacketPatch[]): PacketPatch[] =>
  patches.filter((patch) => {
    const same = ofSound.filter(({ kind }) => kind === patch.kind);
    return same.reduce((sum, other) => sum + covered(patch, other), 0) < patch.areaM2 / 2;
  });

const COUNTED: PacketPatch['kind'][] = ['missing', 'extra', 'no-points'];

/** What a sound model should have none of, as the study counted. */
export const unexplained = (patches: PacketPatch[]): PacketPatch[] =>
  patches.filter(({ kind, narrow, excused }) => COUNTED.includes(kind) && !narrow && !excused);

function writeWhole(path: string, text: string): void {
  const beside = `${path}.${process.pid}`;
  writeFileSync(beside, text);
  renameSync(beside, path);
}

const sha256 = (...parts: string[]) => {
  const hash = createHash('sha256');
  for (const part of parts) hash.update(part);
  return hash.digest('hex');
};

/** Whether the review takes `said` for an answer to the request `body`: `read` in rust/assay/src/jev.rs. */
export function isAnswer(said: string, body: string): boolean {
  const { model, questions } = JSON.parse(body) as {
    model: string;
    questions: { what: { type: string; criteria: Record<string, string> } };
  };
  try {
    const answer = JSON.parse(said);
    const { type, choice, probabilities } = answer.answers.what;
    const shares: unknown[] = Object.values(probabilities);
    return (
      answer.model === model &&
      type === questions.what.type &&
      Object.hasOwn(questions.what.criteria, choice) &&
      Object.hasOwn(probabilities, choice) &&
      shares.every((share) => typeof share === 'number' && share >= 0 && share <= 1) &&
      Math.max(...(shares as number[])) === probabilities[choice]
    );
  } catch {
    return false;
  }
}

/**
 * A port of this machine that stands in for the service: it asks with the key, which the reviews are
 * not given, and keeps each answer in `folder` by the sha256 of the request's body. What is no answer
 * is handed on, for the review to say why, and not kept.
 */
export async function keptAnswers(url: string, key: string, folder: string) {
  mkdirSync(folder, { recursive: true });
  let sent = 0;
  const server = createServer((request, answer) => {
    const parts: Buffer[] = [];
    request.on('data', (part: Buffer) => parts.push(part));
    request.on('end', async () => {
      const body = Buffer.concat(parts).toString();
      const file = join(folder, `${sha256(body)}.json`);
      try {
        const kept = existsSync(file) ? readFileSync(file, 'utf8') : '';
        let text = kept;
        if (!isAnswer(kept, body)) {
          sent += 1;
          const { 'content-type': type, 'user-agent': agent, ...given } = request.headers;
          const images = given['typesafe-danger-zone-images'];
          const heard = await fetch(url, {
            method: 'POST',
            redirect: 'manual',
            headers: {
              Authorization: `Bearer ${key}`,
              ...(type && { 'Content-Type': type }),
              ...(agent && { 'User-Agent': agent }),
              ...(images && { 'TypeSafe-Danger-Zone-Images': String(images) })
            },
            body
          });
          text = await heard.text();
          if (heard.status !== 200) {
            answer.writeHead(heard.status).end(text.replaceAll(key, '(the key)'));
            return;
          }
          if (isAnswer(text, body)) writeWhole(file, text);
        }
        answer.writeHead(200).end(text.replaceAll(key, '(the key)'));
      } catch {
        // as a lost connection to the service: the review asks again
        request.socket.destroy();
      }
    });
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  return {
    port: (server.address() as AddressInfo).port,
    /** Requests that went to the service, those that failed among them. */
    sent: () => sent,
    close: () => {
      server.closeAllConnections();
      server.close();
    }
  };
}

interface Case {
  name: string;
  bid: string;
  damage?: Damage;
}

interface Result {
  /** Of the shape and the tools: a result with another is made again. */
  key: string;
  /** Null of a shape with a fault, which gets no packet. */
  patches: PacketPatch[] | null;
}

const soundName = (bid: string) => `sound/${bid}`;

export function casesOf({ sound, accepted, copies, gone }: Cases) {
  const slug = (what: string) => what.replaceAll(' ', '-');
  return {
    sound: sound.slice(0, STUDIED).map((bid): Case => ({ name: soundName(bid), bid })),
    accepted: accepted
      .filter((bid) => !gone.includes(bid))
      .map((bid): Case => ({ name: `accepted/${bid}`, bid })),
    copies: copies.map(({ bid, damage }): Case => ({
      name: `copy/${bid}-${slug(damage.what)}`,
      bid,
      damage
    }))
  };
}

const oneLine = ({
  kind,
  areaM2,
  surveyTopM,
  modelTopM,
  narrow,
  named,
  excused,
  asked
}: PacketPatch) =>
  `${kind}${narrow ? ' narrow' : ''} ${areaM2.toFixed(0)} m2, survey ${surveyTopM ?? 'none'}, model ` +
  `${modelTopM}: ${named ? `${named.what} (${named.share})` : asked ? 'no answer' : 'not asked'}` +
  (excused ? ', excused' : '');

/** The table, and whether every bar is met. */
export function told(cases: ReturnType<typeof casesOf>, resultOf: (name: string) => Result) {
  const lines: string[] = [];
  const say = (line = '') => lines.push(line);
  let isMet = true;
  const bar = (what: string, found: number, of: number, least: number) => {
    isMet &&= found >= least;
    return `| ${what} | ${found} of ${of} | at least ${least} | ${found >= least ? 'met' : 'MISSED'} |`;
  };
  const patchesOf = (one: Case) => resultOf(one.name).patches;

  const clear = (all: Case[]) =>
    all.filter((one) => patchesOf(one) && unexplained(patchesOf(one)!).length === 0).length;
  const clearOfAll = (all: Case[]) =>
    all.filter((one) => patchesOf(one)?.every(({ excused }) => excused)).length;

  const damage = cases.copies.map((one) => {
    const patches = patchesOf(one);
    const ofSound = resultOf(soundName(one.bid)).patches ?? [];
    return { one, isFault: !patches, found: damagePatches(patches ?? [], ofSound) };
  });
  const asked = damage.flatMap(({ found }) => found.filter((patch) => patch.asked));
  const excused = damage.flatMap(({ one, found }) =>
    found.filter((patch) => patch.excused).map((patch) => ({ one, patch }))
  );
  const all = damage.flatMap(({ found }) => found);
  const notAsked = Map.groupBy(
    all.filter((patch) => !patch.asked),
    ({ kind }) => kind
  );
  const seen = damage.filter(({ isFault, found }) => isFault || found.length);
  const byWhoseAlone = seen.filter(
    ({ isFault, found }) => !isFault && found.every(({ kind }) => kind === 'whose')
  );
  isMet &&= excused.length <= 2;

  say('| What | Found | Bar | |');
  say('| --- | --- | --- | --- |');
  say(
    `| damage patches excused | ${excused.length} of ${asked.length} asked about | at most 2 | ` +
      `${excused.length <= 2 ? 'met' : 'MISSED'} |`
  );
  const kindsNotAsked = [...notAsked].map(([kind, { length }]) => `${kind} ${length}`).join(', ');
  say(
    `| damage patches not asked about | ${all.length - asked.length} of ${all.length} ` +
      `(${kindsNotAsked}) | | |`
  );
  say(bar('sound, nothing unexplained', clear(cases.sound), cases.sound.length, 26));
  say(bar('accepted, nothing unexplained', clear(cases.accepted), cases.accepted.length, 60));
  // a warning of the change of tools and no bar
  const isWarned = seen.length < 111;
  say(
    `| copies with a damage patch or a fault | ${seen.length} of ${damage.length} | 111 (a warning) | ` +
      `${isWarned ? 'WARNING' : 'met'} |`
  );
  say(
    `| copies that only a WHOSE? place tells | ${byWhoseAlone.length} of those ${seen.length} | | |`
  );
  say(`| sound, every place of every kind excused | ${clearOfAll(cases.sound)} | | |`);
  say(`| accepted, every place of every kind excused | ${clearOfAll(cases.accepted)} | | |`);

  say('\nCopies by what was done: with a damage patch, with a fault of the check, of all');
  for (const [what, all] of Map.groupBy(damage, ({ one }) => one.damage!.what))
    say(
      `- ${what}: ${all.filter(({ found }) => found.length).length}, ` +
        `${all.filter(({ isFault }) => isFault).length}, ${all.length}`
    );
  say('\nCopies that nothing tells');
  for (const { one } of damage.filter((of) => !seen.includes(of))) say(`- ${one.name}`);

  // the lines on the sound and the accepted models leave this kind out
  say('\nCopies that only a WHOSE? place tells');
  for (const { one } of byWhoseAlone) say(`- ${one.name}`);

  say('\nDamage patches that were excused');
  for (const { one, patch } of excused) say(`- ${one.name}: ${oneLine(patch)}`);
  say('\nWhat damage patches were named');
  for (const [what, all] of Map.groupBy(asked, ({ named }) => named?.what ?? 'no answer'))
    say(`- ${what}: ${all.length}`);

  for (const [title, all] of [
    ['sound', cases.sound],
    ['accepted', cases.accepted]
  ] as const) {
    say(`\nUnexplained on the ${title}, by kind and answer`);
    const left = all.flatMap((one) =>
      unexplained(patchesOf(one) ?? []).map((patch) => ({ one, patch }))
    );
    const kinds = Map.groupBy(left, ({ patch }) => {
      const answer = patch.named?.what ?? (patch.asked ? 'no answer' : 'not asked');
      return `${patch.kind}, ${answer}`;
    });
    for (const [kind, of] of [...kinds].sort((a, b) => b[1].length - a[1].length)) {
      say(`- ${kind}: ${of.length} on ${new Set(of.map(({ one }) => one)).size} models`);
      for (const { one, patch } of of) say(`  - ${shortBid(one.bid)}: ${oneLine(patch)}`);
    }
    for (const one of all.filter((one) => !patchesOf(one)))
      say(`- ${one.name}: a fault, no packet`);
  }
  const everyCase = [...cases.sound, ...cases.accepted, ...cases.copies];
  const unanswered = everyCase.flatMap((one) =>
    (patchesOf(one) ?? []).filter((patch) => patch.asked && !patch.named)
  );
  if (unanswered.length) throw new Error(`${unanswered.length} places have no answer`);
  return { isMet, text: `${lines.join('\n')}\n` };
}

const hashOfTools = () => {
  const listed = readFileSync(join(ROOT, INPUTS_FILE), 'utf8').split('\n').filter(Boolean);
  return sha256(
    ...filesUnder(ROOT, listed).map((file) => readFileSync(join(ROOT, file), 'latin1'))
  );
};

/** Gives the shape file of a building as it is and as the damage leaves it. */
function shapeReader() {
  const names = readdirSync(TOWERS_DIR);
  return ({ bid, damage }: { bid: string; damage?: Damage }) => {
    const name = names.find((name) => name.endsWith(`_${bid}.json`));
    if (!name) throw new Error(`no shape file of ${bid}`);
    const text = readFileSync(join(TOWERS_DIR, name), 'utf8');
    const file = parseShapeFile(text, name);
    return { name, text, file, changed: damage ? formatShapeFile(damaged(file, damage)) : text };
  };
}

async function study(out: string, minutes: number, key: string): Promise<number> {
  const until = performance.now() + minutes * 60_000;
  const cases = casesOf(readCases());
  const tools = hashOfTools();
  const shapeOf = shapeReader();
  const pathOf = (name: string) => join(out, 'results', `${name.replace('/', '-')}.json`);
  mkdirSync(join(out, 'results'), { recursive: true });

  const resultOf = (name: string): Result | undefined =>
    existsSync(pathOf(name))
      ? (JSON.parse(readFileSync(pathOf(name), 'utf8')) as Result)
      : undefined;
  const keyOf = (one: Case) => sha256(tools, shapeOf(one).changed);

  const service = await keptAnswers(SERVICE, key, join(out, 'answers'));
  const all = [...cases.sound, ...cases.accepted, ...cases.copies];
  const isDone = (one: Case) => resultOf(one.name)?.key === keyOf(one);
  const left = new Set(all.filter((one) => !isDone(one)));
  console.log(`${all.length - left.size} of ${all.length} cases are there`);
  try {
    if (left.size)
      await inCopy(async (tree) => {
        const review = (one: Case): Promise<Result> =>
          new Promise((done, failed) => {
            const { name, text, changed } = shapeOf(one);
            const path = join(tree, TOWERS, name);
            const folder = join(out, 'packets', one.name);
            writeFileSync(path, changed);
            execFile(
              join(tree, 'scripts/assay'),
              ['review', one.bid, '--work', folder],
              {
                cwd: tree,
                env: { ...process.env, SFH_ASSAY_JEV_PORT: String(service.port) }
              },
              (error, _, stderr) => {
                writeFileSync(path, text);
                const key = keyOf(one);
                if (error?.code === 1 && stderr.includes('it has a fault'))
                  return done({ key, patches: null });
                // a damaged copy that cannot be read is told as a fault too
                if (error?.code === 1 && one.damage && stderr.includes(name))
                  return done({ key, patches: null });
                if (error)
                  return failed(new Error(`${one.name} ended with ${error.code}: ${stderr}`));
                const packet = readFileSync(join(folder, one.bid, 'review.json'), 'utf8');
                const { patches } = JSON.parse(packet) as { patches: PacketPatch[] };
                done({ key, patches });
              }
            );
          });
        // of one building one at a time: they are one file. No copy is damaged while a sound model
        // is reviewed, which may be beside it
        for (const some of [[...cases.sound, ...cases.accepted], cases.copies]) {
          const todo = some.filter((one) => left.has(one));
          const lanes = [...Map.groupBy(todo, ({ bid }) => bid).values()];
          const lane = async () => {
            for (let of = lanes.shift(); of; of = lanes.shift())
              for (const one of of) {
                if (performance.now() > until) return;
                let result: Result;
                try {
                  result = await review(one);
                } catch (error) {
                  // it stays among those that are left, and the others go on
                  console.error(error instanceof Error ? error.message : error);
                  continue;
                }
                writeWhole(pathOf(one.name), JSON.stringify(result));
                left.delete(one);
                const places = result.patches ? `${result.patches.length} places` : 'a fault';
                console.log(`${all.length - left.size} of ${all.length}  ${one.name}: ${places}`);
              }
          };
          await Promise.all(Array.from({ length: AT_ONCE }, lane));
          if (todo.some((one) => left.has(one))) break;
        }
      });
  } finally {
    service.close();
    console.log(`${service.sent()} requests were sent`);
  }
  if (left.size) {
    console.log(`${left.size} cases are left: run it again`);
    return 3;
  }
  const { isMet, text } = told(cases, (name) => resultOf(name)!);
  writeWhole(join(out, 'table.md'), text);
  console.log(`\n${text}`);
  return isMet ? 0 : 1;
}

/** Rejected by the owner for its look, though its roof is right: in both sets. */
const REJECTED = '427bb0ab-ebb1-47ef-a757-fbf107ca7415';

/**
 * Copies that are no case. Any other stays in the draw, also when review.txt has no line on it. One
 * whose damage no picture shows belongs here too: each of a set is looked at before it is used.
 */
const NO_CASE: { bid: string; what: Damage['what']; why: string }[] = [
  {
    bid: '07e9435e-fa91-46a2-b58f-7b61bef3fd76',
    what: 'wall moved',
    why: 'the mesh check refuses it, so it gets no packet'
  },
  {
    bid: '3ab1b3eb-0123-4782-9a42-82394768d09c',
    what: 'wall moved',
    why: 'the mesh check refuses it, so it gets no packet'
  },
  {
    bid: '07e9435e-fa91-46a2-b58f-7b61bef3fd76',
    what: 'roof flattened',
    why: 'what goes is 32 m of the middle of a chimney and no roof: its top hangs in the air'
  }
];

/** How many of a set, the kinds with the fewest buildings first, as each building is in it once. */
const DRAWN: [kind: Damage['what'] | 'eaves' | 'low' | 'sound' | 'accepted', count: number][] = [
  ['wall over the neighbour', 2],
  ['thin wall', 2],
  ['roof flattened', 4],
  ['eaves', 2],
  ['low', 1],
  ['part removed', 5],
  ['wall moved', 4],
  ['block added', 3],
  ['sound', 8],
  ['accepted', 8]
];

/** Metres: nearer than this a damaged building could show in the packet of another case. */
const APART_M = 200;
const FOR_ONE_READER = 8;

export interface BlindCase {
  /** case-01 to case-40, in set 3 to case-32: the folder, and what stands for the building in it. */
  case: string;
  bid: string;
  was:
    | 'damaged'
    | 'sound'
    | 'accepted'
    | 'rejected'
    // of set 3
    | 'outline misses'
    | 'outline made'
    | 'outline fits'
    | 'changed';
  damage?: Damage;
  /** Of an `outline made`: what is done to the map's outline. The model is as it is. */
  outline?: OutlineChange;
}

/** What `mark` reads, kept beside the folder and not in it. */
export interface Key {
  set: number;
  cases: (BlindCase & {
    /** Of a damaged one: whether review.txt has a place or a line that the sound model's has not. */
    told: boolean;
    /** Its review.json, which has the building's id. */
    review: unknown;
  })[];
}

const isDamaged = ({ was }: Pick<BlindCase, 'was'>) => was === 'damaged';
const isOutlineWrong = ({ was }: Pick<BlindCase, 'was'>) =>
  was === 'outline misses' || was === 'outline made';
const isChanged = ({ was }: Pick<BlindCase, 'was'>) => was === 'changed';

const inOrderOf = (seed: string, bids: string[]) => {
  const rank = new Map(bids.map((bid) => [bid, sha256(seed, ' ', bid)]));
  return [...bids].sort((a, b) => (rank.get(a)! < rank.get(b)! ? -1 : 1));
};

/** The two sets are drawn together, so that no building but the rejected one is in both. */
function drawSets(): Omit<BlindCase, 'case'>[][] {
  const { sound, copies, accepted, eaves, made } = readCases();
  const damage = [...copies.filter(({ notBlind }) => !notBlind), ...made];
  const reserved = new Set([REJECTED, ...made.map(({ bid }) => bid)]);
  const low = sound.slice(-2);
  const shapeOf = shapeReader();
  const originOf = (bid: string) => shapeOf({ bid }).file.frame.origin;
  const isApart = (bid: string, others: { bid: string }[]) => {
    const [x, y] = originOf(bid);
    return others.every((other) => {
      const [u, v] = originOf(other.bid);
      return Math.hypot(x - u, y - v) > APART_M;
    });
  };
  const poolOf = (kind: (typeof DRAWN)[number][0]): string[] => {
    if (kind === 'eaves') return eaves;
    if (kind === 'low') return low;
    if (kind === 'sound') return sound.filter((bid) => !low.includes(bid));
    if (kind === 'accepted') return accepted;
    return damage
      .filter(({ damage }) => damage.what === kind)
      .map(({ bid }) => bid)
      .filter((bid) => !NO_CASE.some((of) => of.bid === bid && of.what === kind));
  };
  const sets: Omit<BlindCase, 'case'>[][] = [1, 2].map(() => [{ bid: REJECTED, was: 'rejected' }]);
  const isMade = (kind: string) => made.some(({ damage }) => damage.what === kind);
  for (const [kind, count] of DRAWN)
    for (const [k, set] of sets.entries()) {
      const used = new Set(sets.flat().map(({ bid }) => bid));
      const pool = poolOf(kind).filter(
        (bid) => !used.has(bid) && (isMade(kind) || !reserved.has(bid))
      );
      const upTo = set.length + count;
      for (const bid of inOrderOf(`blind-${k + 1} ${kind}`, pool)) {
        if (set.length === upTo) break;
        if (!isApart(bid, set)) continue;
        const done = damage.find((of) => of.bid === bid && of.damage.what === kind);
        if (done) set.push({ bid, was: 'damaged', damage: done.damage });
        else if (kind === 'eaves' || kind === 'accepted') set.push({ bid, was: 'accepted' });
        else set.push({ bid, was: 'sound' });
      }
      if (set.length < upTo) throw new Error(`too few buildings for ${kind}`);
    }
  return sets;
}

type Which = 1 | 2 | 3;

/** Set 3, which is listed and not drawn. */
function outlineSet(): Omit<BlindCase, 'case'>[] {
  const { outlineMisses, outlineMade, outlineFits, changed } = readCases();
  return [
    ...outlineMisses.map((bid) => ({ bid, was: 'outline misses' as const })),
    ...outlineMade.map(({ bid, change }) => ({
      bid,
      was: 'outline made' as const,
      outline: change
    })),
    ...outlineFits.map((bid) => ({ bid, was: 'outline fits' as const })),
    ...changed.map((bid) => ({ bid, was: 'changed' as const }))
  ];
}

const readersOf = <T>(set: T[]): T[][] =>
  Array.from({ length: set.length / FOR_ONE_READER }, (_, k) =>
    set.slice(k * FOR_ONE_READER, (k + 1) * FOR_ONE_READER)
  );

/** Whether no four of a kind are in a row, and each reader's eight have three to five of both. */
function isMixed(set: Omit<BlindCase, 'case'>[]): boolean {
  const row = set.map((one) => (isDamaged(one) ? 'd' : 'g')).join('');
  if (/d{4}|g{4}/.test(row)) return false;
  return readersOf(set).every((eight) => {
    const count = eight.filter(isDamaged).length;
    return count >= 3 && count <= 5;
  });
}

/** Whether each reader's eight have two to four outlines that are wrong and two that have changed. */
const isMixedOutlines = (set: Omit<BlindCase, 'case'>[]): boolean =>
  readersOf(set).every((eight) => {
    const wrong = eight.filter(isOutlineWrong).length;
    return wrong >= 2 && wrong <= 4 && eight.filter(isChanged).length === 2;
  });

/** The cases of a set in the order of its seed, the first order of it that is mixed. */
export function blindSet(which: Which): BlindCase[] {
  const set = which === 3 ? outlineSet() : drawSets()[which - 1];
  const isGood = which === 3 ? isMixedOutlines : isMixed;
  const bids = set.map(({ bid }) => bid);
  for (let turn = 0; ; turn += 1) {
    const order = inOrderOf(`blind-${which} order ${turn}`, bids);
    const mixed = order.map((bid) => set.find((one) => one.bid === bid)!);
    if (isGood(mixed))
      return mixed.map((one, k) => ({ case: `case-${String(k + 1).padStart(2, '0')}`, ...one }));
  }
}

/** What a reader would know the building by, or that it is a test. A word may be there by chance. */
export function wordsThatTell(text: string, { bid, lots }: Pick<ShapeFile, 'bid' | 'lots'>) {
  const ofLots = lots.flatMap((lot) => [lot, `${lot.slice(0, 4)}/${lot.slice(4)}`]);
  const words = [shortBid(bid), ...ofLots, 'damage', 'owner', 'accepted', 'blind', 'SFH_ASSAY'];
  return words.filter((word) => text.toLowerCase().includes(word.toLowerCase()));
}

/** A packet's review.json with its text. */
export interface Packet {
  patches: PacketPatch[];
  walls_off: unknown[];
  shared: { bid: string }[];
  standIn?: boolean;
  /** Its review.txt. */
  said: string;
}

/** The sides of which the text says that a wall by a neighbour may be off. */
const sidesInDoubt = ({ said }: Packet) => {
  const line = /^(.*): by a neighbour: the wall may be off/m.exec(said);
  return line?.[1].split(', ') ?? [];
};

/** Metres: up to this the text says that the points bear out walls that stand past the footprint. */
const BORNE_OUT_M = 1;

/** How far the points are from the walls past the footprint, 0 when no wall stands there. */
const awayFromPast = ({ said }: Packet) => Number(/^pastSupportM ([\d.]+):/m.exec(said)?.[1] ?? 0);

/** Whether the text of a damaged copy has something of the damage that the sound model's has not. */
export function isToldOf(packet: Packet, ofSound: Packet): boolean {
  const had = new Set(ofSound.walls_off.map((wall) => JSON.stringify(wall)));
  const beside = new Set(ofSound.shared.map(({ bid }) => bid));
  return (
    damagePatches(packet.patches, ofSound.patches).length > 0 ||
    packet.walls_off.some((wall) => !had.has(JSON.stringify(wall))) ||
    packet.shared.some(({ bid }) => !beside.has(bid)) ||
    sidesInDoubt(packet).some((side) => !sidesInDoubt(ofSound).includes(side)) ||
    awayFromPast(packet) > Math.max(awayFromPast(ofSound), BORNE_OUT_M)
  );
}

/** Beside the folder, by a name that says nothing to who sees it. */
const keyPathOf = (out: string) => `${out}.json`;
const DATA = 'review.json';

/**
 * Makes a set. The packets are made in the folder <out>.parts, each under its case's name, and put
 * together at the end in their order and with one time, so that no file's time tells which were made
 * in another way.
 */
async function blind(which: Which, out: string, key: string): Promise<number> {
  const [parts, keyPath] = [`${out}.parts`, keyPathOf(out)];
  if (existsSync(out) || existsSync(keyPath))
    throw new Error(`${out} or ${keyPath} is there already: take a new folder`);
  if (process.env.SFH_ASSAY_JEV_PORT)
    throw new Error('SFH_ASSAY_JEV_PORT is set, and a packet would say so');
  const set = blindSet(which);
  const shapeOf = shapeReader();
  const plan = sha256(
    hashOfTools(),
    ...set.flatMap((one) => [
      one.case,
      one.bid,
      shapeOf(one).changed,
      ...(one.outline ? [JSON.stringify(one.outline)] : [])
    ])
  );
  const outlines = set.flatMap((one) =>
    one.outline ? [{ file: shapeOf(one).file, change: one.outline }] : []
  );
  const planPath = join(parts, 'plan');
  if (existsSync(parts) && (!existsSync(planPath) || readFileSync(planPath, 'utf8') !== plan))
    throw new Error(`${parts} is of another set or of other tools: take a new folder`);
  mkdirSync(parts, { recursive: true });
  writeWhole(planPath, plan);

  const left = set.filter((one) => !existsSync(join(parts, one.case)));
  const failed: string[] = [];
  if (left.length)
    await inCopy(
      async (tree, _, env) => {
        const review = (bid: string, folder: string, name?: string) =>
          new Promise<Packet>((done, refused) => {
            rmSync(folder, { recursive: true, force: true });
            execFile(
              join(tree, 'scripts/assay'),
              ['review', bid, '--work', folder, ...(name ? ['--as', name] : [])],
              // the sound model's packet is only held to the damaged one's: nothing is asked for it
              { cwd: tree, env: { ...env, ...(name && { [KEY]: key }) } },
              (error, _, stderr) => {
                // 2: places were not asked about
                if (error && (name || error.code !== 2))
                  return refused(new Error(`ended with ${error.code}: ${stderr}`));
                const [data, said] = [DATA, 'review.txt'].map((file) =>
                  readFileSync(join(folder, name ?? bid, file), 'utf8')
                );
                done({ ...(JSON.parse(data) as Packet), said });
              }
            );
          });
        const make = async (one: BlindCase) => {
          const { name, text, changed } = shapeOf(one);
          const path = join(tree, TOWERS, name);
          const work = join(parts, `making-${one.case}`);
          let packet: Packet;
          try {
            writeFileSync(path, changed);
            packet = await review(one.bid, work, one.case);
          } finally {
            writeFileSync(path, text);
          }
          if (packet.standIn) throw new Error("its answers are a stand-in's");
          const folder = join(work, one.case);
          const { said, ...data } = packet;
          const telling = wordsThatTell(said, shapeOf(one).file);
          if (telling.length)
            console.log(`${one.case}: look at its text for ${telling.join(', ')}`);
          const told =
            isDamaged(one) && isToldOf(packet, await review(one.bid, join(work, 'sound')));
          writeFileSync(join(folder, DATA), JSON.stringify({ told, review: data }));
          renameSync(folder, join(parts, one.case));
          rmSync(work, { recursive: true });
        };
        const lane = async () => {
          for (let one = left.shift(); one; one = left.shift())
            try {
              await make(one);
              console.log(`${one.case} is made`);
            } catch (error) {
              // the others go on
              failed.push(one.case);
              console.error(`${one.case}: ${error instanceof Error ? error.message : error}`);
            }
        };
        await Promise.all(Array.from({ length: AT_ONCE }, lane));
      },
      outlines.length ? outlinesChanged(outlines) : undefined
    );
  if (failed.length) {
    console.error(`${failed.length} cases are left: run it again`);
    return 2;
  }

  const whole = join(parts, 'whole');
  rmSync(whole, { recursive: true, force: true });
  // before any of them is made: a file's time of birth moves back with it
  const time = new Date(Math.floor(Date.now() / 1000) * 1000 - 1000);
  const cases = set.map((one) => {
    const [from, to] = [join(parts, one.case), join(whole, one.case)];
    mkdirSync(to, { recursive: true });
    for (const file of readdirSync(from).sort())
      if (file !== DATA) {
        // no copy by the file system, which would keep when the packet was made
        writeFileSync(join(to, file), readFileSync(join(from, file)));
        utimesSync(join(to, file), time, time);
      }
    utimesSync(to, time, time);
    const kept = JSON.parse(readFileSync(join(from, DATA), 'utf8')) as Pick<
      Key['cases'][number],
      'told' | 'review'
    >;
    return { ...one, ...kept };
  });
  writeWhole(keyPath, `${JSON.stringify({ set: which, cases } satisfies Key, null, 2)}\n`);
  renameSync(whole, out);
  rmSync(parts, { recursive: true });
  console.log(`${cases.length} cases are in ${out}`);
  return 0;
}

const VERDICTS = ['draw', 'fix', 'unsure', 'worse'] as const;
type Verdict = (typeof VERDICTS)[number];
const OUTLINES = ['fits', 'misses', 'unsure'] as const;
type OutlineAnswer = (typeof OUTLINES)[number];
export type Verdicts = {
  case: string;
  verdict: Verdict;
  why: string;
  /** Whether the mapped outline catches the building. */
  outline: OutlineAnswer;
  /** Where it does not, or what the pictures leave open: given unless it fits. */
  where?: string;
}[];

const says = (text: unknown) => typeof text === 'string' && !!text.trim();

/** Each case with its one verdict. */
function judged(key: Key, verdicts: Verdicts) {
  for (const { case: name, verdict, why, outline, where } of verdicts) {
    if (!key.cases.some((one) => one.case === name)) throw new Error(`${name} is no case`);
    if (!VERDICTS.includes(verdict)) throw new Error(`${name}: ${verdict} is no verdict`);
    if (!says(why)) throw new Error(`${name} says no reason`);
    if (!OUTLINES.includes(outline))
      throw new Error(`${name}: ${outline} is no answer on the outline`);
    if (outline !== 'fits' && !says(where))
      throw new Error(`${name} does not say where its outline ${outline}`);
  }
  return key.cases.map((one) => {
    const [of, more] = verdicts.filter((of) => of.case === one.case);
    if (!of) throw new Error(`${one.case} has no verdict`);
    if (more) throw new Error(`${one.case} has two verdicts`);
    const { verdict, why, outline, where = '' } = of;
    return { one, verdict, why: why.trim(), outline, where: outline === 'fits' ? '' : where };
  });
}
type Judged = ReturnType<typeof judged>;

const DRAWS_OR_FIXES: Verdict[] = ['draw', 'fix'];
const FINDS: Verdict[] = ['fix', 'worse'];
const LEAST_FOUND = 17;
const MOST_SENT_BACK = 6;

interface Mark {
  line: string;
  passed: boolean;
}

const count = (of: Judged, ...these: Verdict[]) =>
  of.filter(({ verdict }) => these.includes(verdict)).length;
const countOutlines = (of: Judged, ...these: OutlineAnswer[]) =>
  of.filter(({ outline }) => these.includes(outline)).length;

/** The four marks of set 3, set before the test. */
function outlineMarks(all: Judged): Mark[] {
  const wrong = all.filter(({ one }) => isOutlineWrong(one));
  const right = all.filter(({ one }) => one.was === 'outline fits');
  const changed = all.filter(({ one }) => isChanged(one));
  const least = (what: string, found: number, of: Judged, bar: number): Mark => ({
    line: `${what}: ${found} of ${of.length}, at least ${bar}`,
    passed: found >= bar
  });
  const most = (what: string, found: number, of: Judged, bar: number): Mark => ({
    line: `${what}: ${found} of ${of.length}, at most ${bar}`,
    passed: found <= bar
  });
  return [
    least('outline wrong, misses', countOutlines(wrong, 'misses'), wrong, 10),
    most('outline fits, misses or unsure', countOutlines(right, 'misses', 'unsure'), right, 2),
    least('changed, fix or worse', count(changed, ...FINDS), changed, 6),
    most('outline fits, fix, unsure or worse', count(right, 'fix', 'unsure', 'worse'), right, 4)
  ];
}

/** The four marks that were set before the test. */
export function marksOf(key: Key, verdicts: Verdicts): Mark[] {
  const all = judged(key, verdicts);
  if (key.set === 3) return outlineMarks(all);
  const rejected = all.find(({ one }) => one.was === 'rejected')!;
  const bad = all.filter(({ one }) => isDamaged(one));
  const good = all.filter(({ one }) => one.was === 'sound' || one.was === 'accepted');
  const [found, worse] = [count(bad, ...FINDS), count(good, 'worse')];
  const back = count(good, 'fix', 'unsure');
  return [
    {
      line: `427bb0ab is draw or fix: ${rejected.verdict}: ${rejected.why}`,
      passed: DRAWS_OR_FIXES.includes(rejected.verdict)
    },
    { line: `sound or accepted, worse: ${worse} of ${good.length}, at most 0`, passed: !worse },
    {
      line: `damaged, fix or worse: ${found} of ${bad.length}, at least ${LEAST_FOUND}`,
      passed: found >= LEAST_FOUND
    },
    {
      line: `sound or accepted, fix or unsure: ${back} of ${good.length}, at most ${MOST_SENT_BACK}`,
      passed: back <= MOST_SENT_BACK
    }
  ];
}

/** The answers on the outlines that no mark holds: all of sets 1 and 2, of set 3 the changed ones. */
export function outlinesTold(key: Key, verdicts: Verdicts): string {
  const all = judged(key, verdicts);
  const missed = (of: Judged) => {
    const names = of.filter(({ outline }) => outline === 'misses').map(({ one }) => one.case);
    return names.length ? `: ${names.join(', ')}` : '';
  };
  if (key.set !== 3)
    return `outlines said to miss: ${countOutlines(all, 'misses')} of ${all.length}${missed(all)}`;
  const changed = all.filter(({ one }) => isChanged(one));
  const counts = OUTLINES.map((answer) => `${answer} ${countOutlines(changed, answer)}`);
  return `outlines of the changed, not marked: ${counts.join(', ')}${missed(changed)}`;
}

/** Whether what was said of a case is what its set hopes for. */
function isRight({ one, verdict, outline }: Judged[number]): boolean {
  if (isOutlineWrong(one)) return outline === 'misses';
  if (one.was === 'outline fits') return outline === 'fits' && verdict === 'draw';
  if (isDamaged(one) || isChanged(one)) return FINDS.includes(verdict);
  return one.was === 'rejected' ? DRAWS_OR_FIXES.includes(verdict) : verdict === 'draw';
}

/** The cases as a table: what each was, its answers and the reasons, the misses first. */
export function toldOfCases(key: Key, verdicts: Verdicts): string[] {
  const all = judged(key, verdicts);
  const rows = [...all.filter((of) => !isRight(of)), ...all.filter(isRight)];
  const inCell = (text: string) => text.replaceAll('|', '\\|').replace(/\s+/g, ' ');
  return [
    '| | Case | Building | What it was | Verdict | Why | Outline | Where |',
    '| --- | --- | --- | --- | --- | --- | --- | --- |',
    ...rows.map((of) => {
      const { one, verdict, why, outline, where } = of;
      const silent = isDamaged(one) && !one.told ? ', not in the text' : '';
      const what = `${one.damage?.what ?? one.outline?.what ?? one.was}${silent}`;
      const cells = [one.case, shortBid(one.bid), what, verdict, inCell(why), outline];
      return `| ${isRight(of) ? '' : 'MISS'} | ${[...cells, inCell(where)].join(' | ')} |`;
    })
  ];
}

function mark(out: string): number {
  const key = JSON.parse(readFileSync(keyPathOf(out), 'utf8')) as Key;
  const files = readdirSync(out).filter((name) => /^verdicts-.+\.json$/.test(name));
  const verdicts = files.flatMap(
    (name) => JSON.parse(readFileSync(join(out, name), 'utf8')) as Verdicts
  );
  const marks = marksOf(key, verdicts);
  for (const [k, { line, passed }] of marks.entries())
    console.log(`${k + 1}. ${passed ? 'met' : 'MISSED'}: ${line}`);
  console.log(outlinesTold(key, verdicts));
  console.log(`\n${toldOfCases(key, verdicts).join('\n')}`);
  return marks.every(({ passed }) => passed) ? 0 : 1;
}

const FLAGS: Record<string, string[]> = {
  study: ['--out', '--minutes'],
  blind: ['--out', '--set']
};

async function run(words: string[]): Promise<number> {
  const [command, ...rest] = words;
  if (command === 'mark' && rest.length === 1 && !rest[0].startsWith('-'))
    return mark(resolve(rest[0]));
  const given = new Map<string, string>();
  for (let i = 0; i < rest.length; i += 2) given.set(rest[i], rest[i + 1] ?? '');
  const [out, minutes] = [given.get('--out'), Number(given.get('--minutes') ?? Infinity)];
  const which = given.get('--set');
  const isKnown = [...given.keys()].every((flag) => FLAGS[command]?.includes(flag));
  const isSet = command !== 'blind' || ['1', '2', '3'].includes(which ?? '');
  if (!out || !isKnown || !isSet || !(minutes > 0)) {
    console.error(USAGE);
    return 2;
  }
  const key = process.env[KEY];
  // no program that is started from here gets it, but a review of a blind case
  delete process.env[KEY];
  if (!key) {
    console.error(`no key: run it as jev with-key -- npx tsx scripts/review-cases.ts ${command} …`);
    return 2;
  }
  return command === 'blind'
    ? blind(Number(which) as Which, resolve(out), key)
    : study(resolve(out), minutes, key);
}

/** Runs a command and gives its exit code. */
export async function main(words: string[]): Promise<number> {
  try {
    return await run(words);
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    return 2;
  }
}

const [, startedBy] = process.argv;
if (startedBy && import.meta.url === pathToFileURL(realpathSync(startedBy)).href)
  process.exitCode = await main(process.argv.slice(2));
