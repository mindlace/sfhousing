// The study's cases (`review-cases.json`) through `scripts/assay review`, which asks Jev what stands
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
  writeFileSync
} from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { filesUnder, INPUTS_FILE } from '../pipeline/assayer/inputs.js';
import { formatShapeFile, parseShapeFile, TOWERS_DIR } from '../pipeline/lib/towers/shape.js';
import { ROOT, TOWERS } from './assay-copy.js';
import { damaged, inCopy, type Damage } from './assay-damage.js';

const USAGE = 'usage: review-cases.ts study --out <dir> [--minutes <n>]';
const KEY = 'TYPESAFE_API_KEY';
const SERVICE = 'https://api.typesafe.ai/v1/systemone';
/** Packets at once: others model on this machine. */
const AT_ONCE = 6;
/** The first of `sound` are the study's own. */
const STUDIED = 40;

/** A place of `review.json` (rust/assay/src/review.rs). */
export interface PacketPatch {
  kind: 'missing' | 'extra' | 'no-points' | 'on-neighbour' | 'whose';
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
  /** Buildings whose walls stand under wide eaves. */
  eaves: string[];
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

function casesOf({ sound, accepted, copies }: Cases) {
  const slug = (what: string) => what.replaceAll(' ', '-');
  return {
    sound: sound.slice(0, STUDIED).map((bid): Case => ({ name: soundName(bid), bid })),
    accepted: accepted.map((bid): Case => ({ name: `accepted/${bid}`, bid })),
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
      for (const { one, patch } of of) say(`  - ${one.bid.slice(0, 8)}: ${oneLine(patch)}`);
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

async function study(out: string, minutes: number, key: string): Promise<number> {
  const until = performance.now() + minutes * 60_000;
  const cases = casesOf(readCases());
  const listed = readFileSync(join(ROOT, INPUTS_FILE), 'utf8').split('\n').filter(Boolean);
  const tools = sha256(
    ...filesUnder(ROOT, listed).map((file) => readFileSync(join(ROOT, file), 'latin1'))
  );
  const names = readdirSync(TOWERS_DIR);
  const pathOf = (name: string) => join(out, 'results', `${name.replace('/', '-')}.json`);
  mkdirSync(join(out, 'results'), { recursive: true });

  const shapeOf = ({ bid, damage }: Case) => {
    const name = names.find((name) => name.endsWith(`_${bid}.json`));
    if (!name) throw new Error(`no shape file of ${bid}`);
    const text = readFileSync(join(TOWERS_DIR, name), 'utf8');
    const changed = damage && formatShapeFile(damaged(parseShapeFile(text, name), damage));
    return { name, text, changed: changed ?? text };
  };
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

async function main(words: string[]): Promise<number> {
  const [command, ...rest] = words;
  const given = new Map<string, string>();
  for (let i = 0; i < rest.length; i += 2) given.set(rest[i], rest[i + 1] ?? '');
  const [out, minutes] = [given.get('--out'), Number(given.get('--minutes') ?? Infinity)];
  const isKnown = [...given.keys()].every((flag) => ['--out', '--minutes'].includes(flag));
  if (command !== 'study' || !out || !isKnown || !(minutes > 0)) {
    console.error(USAGE);
    return 2;
  }
  const key = process.env[KEY];
  // no program that is started from here gets it
  delete process.env[KEY];
  if (!key) {
    console.error('no key: run it as jev with-key -- npx tsx scripts/review-cases.ts study …');
    return 2;
  }
  return study(resolve(out), minutes, key);
}

const [, startedBy] = process.argv;
if (startedBy && import.meta.url === pathToFileURL(realpathSync(startedBy)).href) {
  try {
    process.exitCode = await main(process.argv.slice(2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 2;
  }
}
