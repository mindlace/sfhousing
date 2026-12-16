import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { CannotRun } from '../lib/cannot-run';
import type { Claim, DerivedItem, Subject, When } from '../lib/claim';
import { allClaims } from '../lib/evidence';
import { readBucket } from '../lib/store';
import { imageryOfThing, projectHistory, projectOfThing, siteHistory, thingHistory } from './read';
import { HISTORY_KINDS } from './kinds';
import { readThingsManifest, thingsDir } from './store';
import type { ThingSummary } from './summary';

/**
 * `history show` and `history sample`: one thing, project or lot of the written history whole,
 * each value beside the claims behind it. They read the history under the data folder and the
 * evidence for the claim lines, and change nothing. Not on either history key.
 */

const USAGE =
  'usage: npx tsx reference/cli.ts history show <permit|case|building>:<id> | project:<id> | lot:<id>' +
  ' | history sample [--seed <text>] [--count <n>] [--kind <kind>]';
const THING_TYPES = new Set(['permit', 'case', 'building']);
/** Things `history sample` shows when no `--count` is given. */
export const SAMPLE_COUNT = 5;

const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const whenText = (w: When | null): string =>
  w === null ? '-' : 'day' in w ? w.day : String(w.year);
const orderKey = (w: When | null): string =>
  w === null ? '~' : 'day' in w ? `${w.day}a` : `${w.year}-12-31z`;

/** A claim's value as printed: cut at this many characters, then `...`. */
export const VALUE_SHOWN = 120;
const valueText = (v: string): string =>
  v.length > VALUE_SHOWN ? `${v.slice(0, VALUE_SHOWN)}...` : v;

/**
 * One claim as a line: id, source, field, event, day or year, figures, the way it measures and
 * the values it holds (document type, status: the record's own content). The evidence holds no
 * column that names a person, so none can print.
 */
export function claimLine(c: Claim): string {
  const figures = Object.keys(c.figures)
    .sort(cmp)
    .map((k) => `${k} ${c.figures[k]}`)
    .join(', ');
  const values = Object.keys(c.values)
    .sort(cmp)
    .map((k) => `${k}=${valueText(c.values[k])}`)
    .join(' ');
  return (
    `${c.id}  ${c.row.source} ${c.field ?? '-'}  ${c.event} ${whenText(c.when)}` +
    `${figures ? `  ${figures}` : ''}  ${c.measure}${values ? `  ${values}` : ''}`
  );
}

/** The claim ids a thing's items name: its events', figures' and own `from`, and its unused ones. */
function idsOf(s: ThingSummary): string[] {
  const ids = new Set<string>();
  for (const item of [s.thing, ...s.events, ...s.figures]) for (const id of item.from) ids.add(id);
  for (const ids2 of unusedOf(s.thing).values()) for (const id of ids2) ids.add(id);
  return [...ids];
}

/** The thing item's unused claims by reason. */
function unusedOf(thing: DerivedItem): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const [k, v] of Object.entries(thing.values))
    if (k.startsWith('unused.')) out.set(k.slice('unused.'.length), JSON.parse(v) as string[]);
  return out;
}

function claimsById(dataDir: string, ids: Set<string>): Map<string, Claim> {
  const found = new Map<string, Claim>();
  if (ids.size === 0) return found;
  for (const c of allClaims(dataDir)) {
    if (!ids.has(c.id)) continue;
    found.set(c.id, c);
    if (found.size === ids.size) break;
  }
  return found;
}

const THING_SHOWN = new Set(['kind', 'state', 'endedHow', 'contradicted', 'lots', 'unmatchedLots']);

/** One thing whole, as lines. `claims` holds the claim lines' claims by id. */
function thingLines(
  dataDir: string,
  subject: Subject,
  s: ThingSummary,
  claims: Map<string, Claim>,
  images: DerivedItem[]
) {
  const v = s.thing.values;
  const lines: string[] = [];
  const claimOf = (id: string, mark: string): string => {
    const c = claims.get(id);
    return `      ${mark} ${c ? claimLine(c) : `${id}  (not in the evidence)`}`;
  };
  lines.push(
    `${subject.type}:${subject.id}  ${v.kind}  state ${v.state}` +
      `${v.endedHow ? ` (ended ${v.endedHow})` : ''}` +
      `${v.contradicted ? `  contradicted ${v.contradicted}` : ''}`
  );
  lines.push(
    `  lots ${v.lots || '-'}${v.unmatchedLots ? `  unmatched lots ${v.unmatchedLots}` : ''}`
  );
  lines.push(`  first heard of ${v.firstHeardOf ?? '-'}; last heard of ${v.lastHeardOf ?? '-'}`);
  const stated = Object.keys(v)
    .filter((k) => !THING_SHOWN.has(k) && !k.startsWith('unused.') && !k.endsWith('HeardOf'))
    .sort(cmp);
  if (stated.length > 0) lines.push(`  stated ${stated.map((k) => `${k} ${v[k]}`).join('; ')}`);
  const projectId = projectOfThing(dataDir, subject);
  const project = projectId ? projectHistory(dataDir, projectId) : null;
  if (project)
    lines.push(
      `  project ${projectId}  mark ${project.values.mark}  state ${project.values.state}` +
        `  (history show project:${projectId})`
    );
  lines.push(`  events ${s.events.length}`);
  const events = [...s.events].sort(
    (a, b) => cmp(orderKey(a.when), orderKey(b.when)) || cmp(a.values.event, b.values.event)
  );
  for (const e of events) {
    lines.push(
      `    ${e.values.event}  ${whenText(e.when)}  ${e.values.support}` +
        `  measures ${e.values.measures}${e.values.how ? `  how ${e.values.how}` : ''}` +
        `  ${e.rule.id} v${e.rule.version}`
    );
    for (const id of e.from) lines.push(claimOf(id, id === e.values.picked ? '*' : ' '));
  }
  lines.push(`  figures ${s.figures.length}`);
  const figures = [...s.figures].sort(
    (a, b) =>
      cmp(orderKey(a.when), orderKey(b.when)) ||
      cmp(a.values.event, b.values.event) ||
      cmp(a.values.figure, b.values.figure)
  );
  for (const f of figures) {
    lines.push(
      `    ${f.values.figure} ${f.figures.value}  at ${f.values.event} ${whenText(f.when)}` +
        `  ${f.values.support}  measures ${f.values.measures}  ${f.rule.id} v${f.rule.version}`
    );
    for (const id of f.from) lines.push(claimOf(id, id === f.values.picked ? '*' : ' '));
  }
  // Each image event by its range: after the earlier image, by the later; its readings below.
  lines.push(`  image events ${images.length}`);
  for (const e of images) {
    const v = e.values;
    const against = v.againstPermit
      ? `  against permit ${v.againstPermit}${v.permitDay ? ` (${v.permitDay})` : ''}`
      : '';
    lines.push(
      `    ${v.event}  after ${v.after ?? '-'}  by ${e.rawWhen ?? '-'}  site ${v.site}` +
        `${against}  ${e.rule.id} v${e.rule.version}`
    );
    for (const id of e.from) lines.push(claimOf(id, ' '));
  }
  const unused = unusedOf(s.thing);
  const total = [...unused.values()].reduce((n, l) => n + l.length, 0);
  lines.push(`  claims not used ${total}`);
  for (const [reason, ids] of [...unused].sort(([a], [b]) => cmp(a, b))) {
    lines.push(`    ${reason} ${ids.length}`);
    for (const id of ids) lines.push(claimOf(id, ' '));
  }
  lines.push(`  a marked line (*) is the claim the day or figure was taken from`);
  return lines;
}

function projectLines(dataDir: string, project: DerivedItem): string[] {
  const v = project.values;
  const lines: string[] = [
    `project:${project.about.id}  mark ${v.mark}  state ${v.state}`,
    `  first heard of ${v.firstHeardOf ?? '-'}${v.firstHeardOfBy ? ` by ${v.firstHeardOfBy}` : ''}; last heard of ${v.lastHeardOf ?? '-'}${v.lastHeardOfBy ? ` by ${v.lastHeardOfBy}` : ''}`
  ];
  const figures = Object.keys(project.figures).sort(cmp);
  lines.push(
    `  homes, line by line (no one number): ${figures.length === 0 ? 'none' : figures.map((k) => `${k} ${project.figures[k]}`).join('; ')}`
  );
  for (const k of ['replaces', 'replacedBy', 'tiedTo', 'replacedWithin'])
    if (v[k]) lines.push(`  ${k} ${(JSON.parse(v[k]) as string[]).join(', ')}`);
  const members = project.from.filter((f) => f.startsWith('thing#')).map((f) => f.slice(6));
  lines.push(`  members ${members.length}`);
  for (const key of members) {
    const at = key.indexOf(':');
    const s = thingHistory(dataDir, {
      type: key.slice(0, at) as Subject['type'],
      id: key.slice(at + 1)
    });
    if (!s) {
      lines.push(`    ${key}  (not in the history)`);
      continue;
    }
    lines.push(`    ${key}  ${s.thing.values.kind}  state ${s.thing.values.state}`);
    const events = [...s.events].sort(
      (a, b) => cmp(orderKey(a.when), orderKey(b.when)) || cmp(a.values.event, b.values.event)
    );
    for (const e of events)
      lines.push(`      ${e.values.event}  ${whenText(e.when)}  ${e.values.support}`);
  }
  return lines;
}

function siteLines(site: DerivedItem): string[] {
  const order = JSON.parse(site.values.order) as {
    key: string;
    kind: string;
    events: { event: string; when: When; support: string }[];
  }[];
  const lines = [`lot:${site.about.id}  things on it, in order ${order.length}`];
  for (const t of order) {
    lines.push(`  ${t.key}  ${t.kind}`);
    for (const e of t.events) lines.push(`    ${e.event}  ${whenText(e.when)}  ${e.support}`);
    if (t.events.length === 0) lines.push("    (none of the cleared site's events)");
  }
  return lines;
}

interface Io {
  out: (l: string) => void;
  err: (l: string) => void;
}

function guarded(o: Io, body: () => number): number {
  try {
    return body();
  } catch (e) {
    if (!(e instanceof CannotRun)) throw e;
    o.err(e.message);
    return 2;
  }
}

/** `type:id` as a subject of a thing; null when the type is not one. */
function parseThing(arg: string): Subject | null {
  const at = arg.indexOf(':');
  if (at <= 0 || at === arg.length - 1) return null;
  const type = arg.slice(0, at);
  return THING_TYPES.has(type) ? { type: type as Subject['type'], id: arg.slice(at + 1) } : null;
}

/**
 * `history show <permit|case|building>:<id> | project:<id> | lot:<id>`: the thing's kind, state,
 * lots, each event and figure with its day or value, support and the claims behind it, the unused
 * claims by reason; a project's lines, links and members' events; a lot's order. 0 shown, 2 for an
 * id not held or not understood.
 */
export function showHistoryCommand(o: Io & { dataDir: string; args: string[] }): number {
  return guarded(o, () => {
    const [arg, ...extra] = o.args;
    if (arg === undefined || extra.length > 0) {
      o.err(USAGE);
      return 2;
    }
    if (arg.startsWith('project:')) {
      const project = projectHistory(o.dataDir, arg.slice('project:'.length));
      if (!project) {
        o.err(`the history holds no ${arg}`);
        return 2;
      }
      for (const l of projectLines(o.dataDir, project)) o.out(l);
      return 0;
    }
    if (arg.startsWith('lot:')) {
      const site = siteHistory(o.dataDir, arg.slice('lot:'.length));
      if (!site) {
        o.err(`the history holds no ${arg}`);
        return 2;
      }
      for (const l of siteLines(site)) o.out(l);
      return 0;
    }
    const subject = parseThing(arg);
    if (!subject) {
      o.err(`${arg}: not a thing, project or lot\n${USAGE}`);
      return 2;
    }
    const s = thingHistory(o.dataDir, subject);
    if (!s) {
      o.err(`the history holds no ${arg}`);
      return 2;
    }
    const images = imageryOfThing(o.dataDir, subject);
    const claims = claimsById(o.dataDir, new Set([...idsOf(s), ...images.flatMap((e) => e.from)]));
    for (const l of thingLines(o.dataDir, subject, s, claims, images)) o.out(l);
    return 0;
  });
}

/** The seed `history sample` uses when none is given. */
export const DEFAULT_SEED = 'history';
const hashOf = (seed: string, key: string): string =>
  createHash('sha256').update(`${seed}\n${key}`).digest('hex');

/** The first `count` keys by the hash of the seed and each key, ties by key: the same seed and keys give the same draw. */
export function sampleKeys(keys: string[], count: number, seed: string): string[] {
  return keys
    .map((k) => ({ k, h: hashOf(seed, k) }))
    .sort((a, b) => cmp(a.h, b.h) || cmp(a.k, b.k))
    .slice(0, count)
    .map((x) => x.k);
}

/**
 * `history sample [--seed <text>] [--count <n>] [--kind <kind>]`: the first n things (default 5)
 * by the sha-256 of the seed (default "history") and each key, among the things of the kind
 * (default every kind the history resolves, not the unresolved), each shown whole as `show`
 * does. No clock and no randomness: the same seed and history give the same sample.
 */
export function sampleHistoryCommand(o: Io & { dataDir: string; args: string[] }): number {
  return guarded(o, () => {
    let count = SAMPLE_COUNT;
    let seed = DEFAULT_SEED;
    let kind: string | null = null;
    for (let i = 0; i < o.args.length; i++) {
      const next = o.args[i + 1];
      const n = Number(next);
      if (o.args[i] === '--count' && Number.isInteger(n) && n > 0) count = n;
      else if (o.args[i] === '--seed' && next !== undefined && next !== '') seed = next;
      else if (
        o.args[i] === '--kind' &&
        next !== undefined &&
        (HISTORY_KINDS as readonly string[]).includes(next)
      )
        kind = next;
      else {
        o.err(`${o.args[i]}${next === undefined ? '' : ` ${next}`}: not read\n${USAGE}`);
        return 2;
      }
      i++;
    }
    const manifest = readThingsManifest(o.dataDir);
    const keys: string[] = [];
    for (const entry of manifest.files.things)
      for (const item of readBucket(join(thingsDir(o.dataDir), 'things'), entry) as DerivedItem[])
        if (kind === null ? item.values.kind !== 'unresolved' : item.values.kind === kind)
          keys.push(item.id.slice('thing#'.length));
    const picked = sampleKeys(keys, count, seed);
    o.out(
      `sample: the first ${picked.length} of ${keys.length} ${kind ?? 'resolved'} things by the sha-256 of the seed "${seed}" and their key`
    );
    const summaries = picked.map((key) => {
      const subject = parseThing(key)!;
      return {
        subject,
        s: thingHistory(o.dataDir, subject)!,
        images: imageryOfThing(o.dataDir, subject)
      };
    });
    const ids = summaries.flatMap(({ s, images }) => [
      ...idsOf(s),
      ...images.flatMap((e) => e.from)
    ]);
    const claims = claimsById(o.dataDir, new Set(ids));
    for (const { subject, s, images } of summaries) {
      o.out('');
      for (const l of thingLines(o.dataDir, subject, s, claims, images)) o.out(l);
    }
    return 0;
  });
}
