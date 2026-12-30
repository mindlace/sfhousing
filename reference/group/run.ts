import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { writeFileAtomic } from '../../pipeline/lib/atomic';
import { canonicalJson, sortKeys } from '../../pipeline/lib/lock';
import { CannotRun } from '../lib/cannot-run';
import type { DerivedItem, Evidence, Subject } from '../lib/claim';
import { readEvidenceManifest } from '../lib/evidence';
import { keyOf } from '../lib/key';
import {
  pack,
  prepare,
  readBucket,
  readJson,
  unpack,
  writeJson,
  writePrepared,
  yearOf,
  type FileEntry,
  type Prepared
} from '../lib/store';
import { readLotsManifest } from '../lots/run';
import {
  assemble,
  type Counts,
  type GroupInput,
  type GroupOutput,
  type ListFile
} from './assemble';
import { candidates, readCandidateRules, type Pair } from './candidates';
import { findingRulings, readChecks, readFindings } from './findings';
import { readJudgments } from './judgments';
import { groupInputs, type GroupInputs } from './key';
import { readPolicy } from './policy';
import { readQuestions, type Questions } from './questions';
import { groupIndex, spaceMembers } from './space-members';
import { pairState, stateHash } from './state';
import { stated } from './stated';
import { thingKey } from './things';

export interface GroupsManifest {
  form: 1;
  key: string;
  inputs: GroupInputs;
  counts: Counts;
  files: { links: FileEntry[]; members: FileEntry[]; projects: FileEntry[]; list: FileEntry };
}
export interface Loaded {
  input: GroupInput;
  q: Questions;
}

type Kind = 'links' | 'members' | 'projects';
const KINDS: Kind[] = ['links', 'members', 'projects'];
const MANIFEST = 'manifest.json';
const LIST = 'list.json.br';
const RUN_HINT = 'run npx tsx reference/cli.ts group';
const groupsDir = (dataDir: string): string => join(dataDir, 'groups');
const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const sha = (b: Buffer): string => createHash('sha256').update(b).digest('hex');

/** The later year of two ids; an id with no year does not count; 'other' when neither has one. */
function laterYear(a: string, b: string): string {
  const years = [yearOf(a), yearOf(b)].filter((y) => y !== 'other').sort(cmp);
  return years.length === 0 ? 'other' : years[years.length - 1];
}
const afterType = (id: string): string => id.slice(id.indexOf(':') + 1);
const BUCKET_OF: Record<Kind, (i: DerivedItem) => string> = {
  links: (i) => laterYear(i.about.id, i.link!.id),
  members: (i) => yearOf(i.about.id),
  projects: (i) => yearOf(afterType(i.about.id))
};

/**
 * Reads the committed evidence, lots, judgments, checks, findings and rules, and the answers on
 * floor area and use. About half a minute, and as long again once there are such answers.
 */
export function load(repoRoot: string, dataDir: string): Loaded {
  const q = readQuestions(repoRoot);
  const rules = readCandidateRules(repoRoot);
  const policy = readPolicy(repoRoot);
  const { findings, searches, refused } = readFindings(repoRoot);
  readEvidenceManifest(dataDir);
  readLotsManifest(dataDir);
  const space = spaceMembers(repoRoot, dataDir);
  const index = groupIndex(dataDir, space);
  const s = stated(index);
  const { pairs, overLimit } = candidates(index, s, rules, { space });
  const judgments = readJudgments(dataDir);
  const r = findingRulings({ findings, checks: readChecks(dataDir), index, q, policy });
  return {
    input: {
      index,
      stated: s,
      pairs,
      overLimit,
      hashOf: (p: Pair) => stateHash(pairState(index, s, p.a, p.b), q),
      judgments,
      rulings: r.rulings,
      standings: r.standings,
      refused,
      searches,
      findings,
      policy,
      rules,
      space
    },
    q
  };
}

/** The counts as `group` prints them, one line each. */
export function formatCounts(c: Counts): string {
  const marks = (r: Record<string, number>): string =>
    `settled ${r.settled} unsettled ${r.unsettled} contradicted ${r.contradicted}`;
  const reasons = (r: Record<string, number>): string =>
    Object.entries(r)
      .map(([reason, n]) => `${reason} ${n}`)
      .join(' ');
  return [
    `things ${c.things}`,
    `projects ${marks(c.projects)}`,
    `homes ${marks(c.homes)}`,
    ...Object.keys(c.links)
      .sort(cmp)
      .map((k) => `links ${k} ${c.links[k]}`),
    `dangling ${c.dangling}`,
    `would unite two projects ${c.wouldUnite}`,
    `list ${reasons(c.list)}`,
    `projects of new permits alone ${marks(c.newAlone.projects)}`,
    `list of new permits alone ${reasons(c.newAlone.list)}`
  ].join('\n');
}

function prepared(out: GroupOutput): Record<Kind, Prepared[]> {
  const by = {} as Record<Kind, Prepared[]>;
  for (const kind of KINDS) {
    const buckets = new Map<string, Evidence[]>();
    for (const item of out[kind]) {
      const b = BUCKET_OF[kind](item);
      const list = buckets.get(b);
      if (list) list.push(item);
      else buckets.set(b, [item]);
    }
    by[kind] = prepare(buckets);
  }
  return by;
}

const manifestText = (m: GroupsManifest): string => JSON.stringify(sortKeys(m), null, 2) + '\n';

/**
 * Groups the committed records: prints `not asked <n>`, the counts (or `report`'s text) and the
 * key. 0 ran; 2 an input could not be read or a rule file applied, with nothing written. With
 * `check` nothing is written, and 1 names each file whose lines differ from the manifest's.
 */
export function groupCommand(o: {
  repoRoot: string;
  dataDir: string;
  check?: boolean;
  report?: (out: GroupOutput, loaded: Loaded) => string;
  out: (l: string) => void;
  err: (l: string) => void;
}): number {
  try {
    const inputs = groupInputs(o.repoRoot, o.dataDir);
    const key = keyOf(inputs);
    const loaded = load(o.repoRoot, o.dataDir);
    const out = assemble(loaded.input);
    const files = prepared(out);
    const listBytes = Buffer.from(canonicalJson(out.list), 'utf8');
    const listEntry: FileEntry = {
      bucket: 'list',
      items: out.list.entries.length,
      sha256: sha(listBytes)
    };

    o.out(`not asked ${out.counts.notAsked}`);
    const text = o.report ? o.report(out, loaded) : formatCounts(out.counts);
    for (const line of text.replace(/\n$/, '').split('\n')) o.out(line);
    o.out(key);

    const dir = groupsDir(o.dataDir);
    const before = readJson<GroupsManifest>(join(dir, MANIFEST));
    if (o.check) {
      if (!before) {
        o.err(`no groups under reference/data: ${RUN_HINT}`);
        return 1;
      }
      const differ: string[] = [];
      for (const kind of KINDS) {
        const want = new Map(files[kind].map((p) => [p.bucket, p.sha256]));
        const have = new Map(before.files[kind].map((f) => [f.bucket, f.sha256]));
        for (const b of [...new Set([...want.keys(), ...have.keys()])].sort(cmp))
          if (want.get(b) !== have.get(b)) differ.push(`groups/${kind}/${b}.ndjson.br`);
      }
      if (before.files.list.sha256 !== listEntry.sha256) differ.push(`groups/${LIST}`);
      if (before.key !== key) differ.push(`the key: ${before.key} committed, ${key} from the tree`);
      for (const d of differ) o.err(`differs: ${d}`);
      if (differ.length > 0) o.err(RUN_HINT);
      return differ.length > 0 ? 1 : 0;
    }

    mkdirSync(dir, { recursive: true });
    const written = {} as Record<Kind, FileEntry[]>;
    for (const kind of KINDS)
      written[kind] = writePrepared(join(dir, kind), files[kind], before?.files[kind] ?? []).files;
    const listPath = join(dir, LIST);
    if (before?.files.list.sha256 !== listEntry.sha256 || !existsSync(listPath))
      writeFileAtomic(listPath, pack(listBytes));
    const manifest: GroupsManifest = {
      form: 1,
      key,
      inputs,
      counts: out.counts,
      files: { ...written, list: listEntry }
    };
    const path = join(dir, MANIFEST);
    const was = existsSync(path) ? readFileSync(path, 'utf8') : null;
    if (was !== manifestText(manifest)) writeJson(path, manifest);
    return 0;
  } catch (e) {
    if (!(e instanceof CannotRun)) throw e;
    o.err(e.message);
    return 2;
  }
}

/** `key`'s groups line (`groups <key> current|stale|absent`), or with `files` the files it covers. */
export function groupsKeyCommand(o: {
  repoRoot: string;
  dataDir: string;
  files: boolean;
  out: (l: string) => void;
  err: (l: string) => void;
}): number {
  try {
    const inputs = groupInputs(o.repoRoot, o.dataDir);
    if (o.files) {
      for (const f of inputs.files) o.out(f.path);
      return 0;
    }
    const key = keyOf(inputs);
    const m = readJson<GroupsManifest>(join(groupsDir(o.dataDir), MANIFEST));
    o.out(`groups ${key} ${!m ? 'absent' : m.key === key ? 'current' : 'stale'}`);
    return 0;
  } catch (e) {
    if (!(e instanceof CannotRun)) throw e;
    o.err(e.message);
    return 2;
  }
}

/** CannotRun 'no groups under reference/data: run npx tsx reference/cli.ts group' when absent. */
export function readGroupsManifest(dataDir: string): GroupsManifest {
  const m = readJson<GroupsManifest>(join(groupsDir(dataDir), MANIFEST));
  if (!m) throw new CannotRun(`no groups under reference/data: ${RUN_HINT}`);
  return m;
}

export function readList(dataDir: string): ListFile {
  const m = readGroupsManifest(dataDir);
  const path = join(groupsDir(dataDir), LIST);
  if (!existsSync(path)) throw new CannotRun(`${path}: missing`);
  const bytes = unpack(readFileSync(path), path);
  if (sha(bytes) !== m.files.list.sha256)
    throw new CannotRun(`${path}: does not hash to ${m.files.list.sha256}`);
  return JSON.parse(bytes.toString('utf8')) as ListFile;
}

function readKind(dataDir: string, kind: Kind, bucket?: string): DerivedItem[] {
  const m = readGroupsManifest(dataDir);
  const dir = join(groupsDir(dataDir), kind);
  const entries = m.files[kind].filter((f) => bucket === undefined || f.bucket === bucket);
  return entries.flatMap((f) => readBucket(dir, f) as DerivedItem[]);
}

const idOf = (s: Subject): string => thingKey(s).slice(s.type.length + 1);

/** The project of a thing, from the one members bucket it falls in; null when it has none. */
export function projectOf(dataDir: string, s: Subject): string | null {
  const key = thingKey(s);
  const m = readKind(dataDir, 'members', yearOf(idOf(s))).find((i) => i.id === `member#${key}`);
  return m?.link?.id ?? null;
}

/** Every link between two things, from the one links bucket they fall in. */
export function linksBetween(dataDir: string, a: Subject, b: Subject): DerivedItem[] {
  const ka = thingKey(a);
  const kb = thingKey(b);
  return readKind(dataDir, 'links', laterYear(idOf(a), idOf(b))).filter((i) => {
    const x = thingKey(i.about);
    const y = thingKey(i.link!);
    return (x === ka && y === kb) || (x === kb && y === ka);
  });
}

/** Every member item of a project, by id; reads every members bucket. */
export function membersOf(dataDir: string, project: string): DerivedItem[] {
  return readKind(dataDir, 'members')
    .filter((i) => i.link?.id === project)
    .sort((x, y) => cmp(x.id, y.id));
}

/** Every link with a side among `keys` (thing keys), by id; reads every links bucket. */
export function linksAbout(dataDir: string, keys: ReadonlySet<string>): DerivedItem[] {
  return readKind(dataDir, 'links')
    .filter((i) => keys.has(thingKey(i.about)) || keys.has(thingKey(i.link!)))
    .sort((x, y) => cmp(x.id, y.id));
}
