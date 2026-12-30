import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { canonicalJson } from '../../pipeline/lib/lock';
import { storeBytes } from '../../pipeline/lib/raw';
import { CannotRun } from '../lib/cannot-run';
import type { DerivedItem, Subject } from '../lib/claim';
import { readEvidenceManifest } from '../lib/evidence';
import type { Fetcher } from '../lib/http';
import { redactText } from '../lib/redact';
import { readBuckets, readJson, writeBuckets, writeJson, type FileEntry } from '../lib/store';
import { askWithLong, isRefusal, JevError, MAX_REFUSED, MAX_REQUEST_CHARS, type Ask } from './jev';
import { BadReply, readAnswers } from './judgments';
import { decode, documentText, normalChars, passageOf } from './passage';
import { readPolicy, type Policy } from './policy';
import {
  RELATIONS,
  SUPPORT_QUESTION,
  readQuestions,
  type JevRequest,
  type Questions,
  type Relation
} from './questions';
import { groupIndex, spaceMembers } from './space-members';
import { recordView, type RecordView } from './state';
import { thingKey, type Index } from './things';
import { readWorked, type Doc, type WorkedCase } from './worked';

export const FINDINGS_DIR = 'reference/findings';
/** The phased-project file the build keeps, read as a file. */
export const MULTIPHASE_SOURCE = 'pipeline/enrichment/multiphase.json';

export type By = 'agent' | 'owner' | 'multiphase' | 'worked';
export interface Finding {
  id: string;
  kind: 'finding';
  records: Subject[];
  relation: Relation;
  document: Doc;
  quote: string;
  by: By;
  case: string | null;
}
export interface Search {
  id: string;
  kind: 'search';
  records: Subject[];
  looked: string[];
  asked: string[];
  day: string;
  by: By;
  case: string | null;
}
export interface Refused {
  file: string;
  id: string | null;
  why: string;
}

const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const sha = (b: Uint8Array | string): string => createHash('sha256').update(b).digest('hex');
const HEX64 = /^[0-9a-f]{64}$/;
const QUOTE_MAX = 300;
/** Relations that tie one record to one other: a finding of one names exactly two records. */
const ONE_PAIR: ReadonlySet<Relation> = new Set(['replaced', 'resumed', 'unrelated']);

// ---- the form ----

const text = z.string().min(1);
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'must be a day YYYY-MM-DD');
const id = z
  .string()
  .regex(/^[a-z0-9][a-z0-9.-]*$/, 'the id must be lower case letters, digits, dots and hyphens');
const subject = z.strictObject({
  type: z.enum(['permit', 'case', 'building', 'lot', 'city', 'project']),
  id: text
});
const by = z.enum(['agent', 'owner', 'multiphase', 'worked']);
const docSchema = z.strictObject({
  title: text,
  publisher: text,
  url: z
    .string()
    .url()
    .refine((u) => /^https?:\/\//i.test(u), 'the address must be https or http'),
  retrieved: day,
  sha256: z.string().regex(HEX64, 'must be a sha256 in hex').nullable(),
  text: z.string().regex(HEX64, 'must be the text hash in hex').nullable()
});
const findingSchema = z
  .strictObject({
    id,
    kind: z.literal('finding'),
    records: z.array(subject).min(2, 'a finding names two or more records'),
    relation: z.enum(RELATIONS),
    document: docSchema,
    quote: z.string().min(1, 'no quoted line').max(QUOTE_MAX, 'the quote is over 300 characters'),
    by,
    case: text.nullable()
  })
  .superRefine((f, ctx) => {
    if (new Set(f.records.map(thingKey)).size !== f.records.length)
      ctx.addIssue({ code: 'custom', path: ['records'], message: 'a record is named twice' });
    // Every pair of a finding's records is ruled: true of same and part, not of the other three.
    if (f.records.length > 2 && ONE_PAIR.has(f.relation))
      ctx.addIssue({
        code: 'custom',
        path: ['records'],
        message: `a finding of ${f.relation} names two records, no more`
      });
  });
const searchSchema = z.strictObject({
  id,
  kind: z.literal('search'),
  records: z.array(subject).min(1, 'a search names a record'),
  looked: z.array(text).min(1, 'a search says where it looked'),
  asked: z.array(text).min(1, 'a search says what it asked'),
  day,
  by,
  case: text.nullable()
});

const problems = (e: z.ZodError): string =>
  e.issues.map((i) => `${i.path.join('.') || '(entry)'}: ${i.message}`).join('; ');

type Read = { ok: true; entry: Finding | Search } | { ok: false; why: string };

function readEntry(e: unknown): Read {
  if (!e || typeof e !== 'object' || Array.isArray(e)) return { ok: false, why: 'not an object' };
  const o = e as Record<string, unknown>;
  if (o.kind === 'finding') {
    if (o.document === undefined || o.document === null) return { ok: false, why: 'no document' };
    if (o.quote === undefined || o.quote === null || o.quote === '')
      return { ok: false, why: 'no quoted line' };
    const p = findingSchema.safeParse(e);
    if (!p.success) return { ok: false, why: problems(p.error) };
    const f = p.data as Finding;
    if (f.document.sha256 === null && f.by !== 'multiphase')
      return { ok: false, why: 'the document has no hash' };
    return { ok: true, entry: f };
  }
  if (o.kind === 'search') {
    const p = searchSchema.safeParse(e);
    return p.success
      ? { ok: true, entry: p.data as Search }
      : { ok: false, why: problems(p.error) };
  }
  return { ok: false, why: 'kind must be finding or search' };
}

/** Every *.json under `dir`, at any depth, as paths relative to `root` with '/'. */
function jsonFiles(root: string, rel: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(join(root, rel)).sort(cmp)) {
    const r = `${rel}/${name}`;
    if (statSync(join(root, r)).isDirectory()) out.push(...jsonFiles(root, r));
    else if (name.endsWith('.json')) out.push(r);
  }
  return out;
}

/** Every *.json under reference/findings/, at any depth, each `{ "entries": [...] }`, by path. */
export function readFindings(repoRoot: string): {
  findings: Finding[];
  searches: Search[];
  refused: Refused[];
} {
  if (!existsSync(join(repoRoot, FINDINGS_DIR))) return { findings: [], searches: [], refused: [] };
  const read: { file: string; id: string | null; r: Read }[] = [];
  for (const file of jsonFiles(repoRoot, FINDINGS_DIR)) {
    let json: unknown;
    try {
      json = JSON.parse(readFileSync(join(repoRoot, file), 'utf8'));
    } catch (e) {
      throw new CannotRun(`${file}: not JSON (${(e as Error).message})`);
    }
    const entries = (json as { entries?: unknown } | null)?.entries;
    if (!Array.isArray(entries)) throw new CannotRun(`${file}: must be { "entries": [...] }`);
    for (const e of entries) {
      const raw = (e as { id?: unknown } | null)?.id;
      read.push({ file, id: typeof raw === 'string' ? raw : null, r: readEntry(e) });
    }
  }
  const uses = new Map<string, number>();
  for (const x of read) if (x.id !== null) uses.set(x.id, (uses.get(x.id) ?? 0) + 1);
  const findings: Finding[] = [];
  const searches: Search[] = [];
  const refused: Refused[] = [];
  for (const x of read) {
    if (!x.r.ok) refused.push({ file: x.file, id: x.id, why: x.r.why });
    else if ((uses.get(x.id!) ?? 0) > 1)
      refused.push({ file: x.file, id: x.id, why: 'the id is used twice' });
    else if (x.r.entry.kind === 'finding') findings.push(x.r.entry);
    else searches.push(x.r.entry);
  }
  findings.sort((a, b) => cmp(a.id, b.id));
  searches.sort((a, b) => cmp(a.id, b.id));
  return { findings, searches, refused };
}

/** sha256 of canonicalJson({ records, relation, url, sha256, text, quote }). */
export function findingHash(f: Finding): string {
  return sha(
    canonicalJson({
      records: f.records.map((r) => ({ type: r.type, id: r.id })),
      relation: f.relation,
      url: f.document.url,
      sha256: f.document.sha256,
      text: f.document.text,
      quote: f.quote
    })
  );
}

// ---- the text check ----

export type TextCheck = 'found' | 'not-found' | 'no-bytes';

/** null for a PDF; otherwise the UTF-8 text with scripts, styles and tags removed, entities decoded. */
export function plainText(bytes: Buffer): string | null {
  if (bytes.subarray(0, 4).toString('latin1') === '%PDF') return null;
  const s = bytes
    .toString('utf8')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi, ' ')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style\s*>/gi, ' ')
    .replace(/<\/?[a-zA-Z!?][^>]*>/g, ' ');
  return decode(s);
}

/** The text check's normal form: each character's part, joined. */
function normal(s: string): string {
  return Array.from(s, normalChars).join('');
}

export function textCheck(f: Finding, bytesOf: (sha256: string) => Buffer | null): TextCheck {
  const hash = f.document.text ?? f.document.sha256;
  if (!hash) return 'no-bytes';
  const bytes = bytesOf(hash);
  if (!bytes) return 'no-bytes';
  const t = plainText(bytes);
  if (t === null) return 'no-bytes';
  return normal(t).includes(normal(f.quote)) ? 'found' : 'not-found';
}

// ---- the support question ----

/** What a check sends Jev: the line, the document, the passage, the claim and the records whole. */
export interface CheckState {
  quote: string;
  document: { title: string; publisher: string; url: string; retrieved: string };
  passage: string[] | null;
  claimed: Relation;
  meaning: string | null;
  /** Every record of the finding, shown as a pair's side is shown. */
  records: RecordView[];
  /** The sites two or more of the records stand on, sorted. */
  shared_sites: string[];
}

/** Whether the document's text was at hand, and the passage around the line when it was. */
export type PassageRead = { bytes: false } | { bytes: true; passage: string[] | null };

/** The host of the City's data rows. */
export const CITY_ROWS_HOST = 'data.sfgov.org';

/** Whether a document's address is on the City's data rows' host (exact hostname). */
export function cityRowsDocument(url: string): boolean {
  try {
    return new URL(url).hostname.toLowerCase() === CITY_ROWS_HOST;
  } catch {
    return false;
  }
}

/**
 * The document's text, from `f.document.text ?? f.document.sha256` through `bytesOf`, and the
 * passage around the finding's line in it: null for a PDF with no text, for a line not found, and
 * for a row of the City's data (`cityRowsDocument`), whose columns name people and whose records
 * are shown whole. Every piece goes through `redactText`, so contact details are never sent and
 * `passageHash` is of what is sent.
 */
export function readPassage(f: Finding, bytesOf: (sha256: string) => Buffer | null): PassageRead {
  const hash = f.document.text ?? f.document.sha256;
  if (!hash) return { bytes: false };
  const bytes = bytesOf(hash);
  if (!bytes) return { bytes: false };
  if (cityRowsDocument(f.document.url)) return { bytes: true, passage: null };
  const text = documentText(bytes);
  const pieces = text === null ? null : passageOf(text, f.quote);
  return { bytes: true, passage: pieces === null ? null : pieces.map((p) => redactText(p).text) };
}

/**
 * The one question `supports`, on the line, the document, the passage and the records whole.
 * Throws an Error (not CannotRun: callers ask only about findings whose records are held) when a
 * record of the finding is not held.
 */
export function supportRequest(
  f: Finding,
  index: Index,
  q: Questions,
  passage: string[] | null
): JevRequest & { state: CheckState } {
  const relation = q.questions.relation;
  const meaning = relation?.type === 'choice' ? relation.criteria[f.relation] : null;
  const things = f.records.map((r) => {
    const key = thingKey(r);
    const t = index.things.get(key);
    if (!t) throw new Error(`supportRequest: ${f.id} names ${key}, which is not held`);
    return t;
  });
  const standing = new Map<string, number>();
  for (const t of things)
    for (const s of new Set(t.sites)) standing.set(s, (standing.get(s) ?? 0) + 1);
  return {
    model: q.model,
    state: {
      quote: f.quote,
      document: {
        title: f.document.title,
        publisher: f.document.publisher,
        url: f.document.url,
        retrieved: f.document.retrieved
      },
      passage,
      claimed: f.relation,
      meaning,
      records: things.map(recordView),
      shared_sites: [...standing]
        .filter(([, n]) => n >= 2)
        .map(([s]) => s)
        .sort(cmp)
    },
    questions: { [SUPPORT_QUESTION]: q.questions[SUPPORT_QUESTION] }
  };
}

/**
 * sha256 of canonicalJson({ model, supports: <the supports version>, state }) of the request a
 * finding's check would send now, with `state.passage` null: what a check's `values.request`
 * holds, and all `group` holds a check to, so it needs no raw cache.
 */
export function checkRequestHash(f: Finding, index: Index, q: Questions): string {
  const { state } = supportRequest(f, index, q, null);
  return sha(canonicalJson({ model: q.model, supports: q.supportsVersion, state }));
}

/** sha256 of canonicalJson(passage), or 'none' for null: what a check's `values.passage` holds. */
export function passageHash(passage: string[] | null): string {
  return passage === null ? 'none' : sha(canonicalJson(passage));
}

/**
 * `request`: the hash of the request the check was made for (`checkRequestHash`); `passage`: the
 * hash of the passage it sent (`passageHash`). No text of the passage is kept.
 */
export function checkItem(o: {
  finding: Finding;
  text: TextCheck;
  supports: number | null;
  q: Questions;
  day: string;
  request?: string;
  passage?: string;
  /** Answered in long context: `values.long` is 'true'; absent otherwise. */
  long?: boolean;
}): DerivedItem {
  const [a, b] = o.finding.records;
  const values: Record<string, string> = {
    finding: findingHash(o.finding),
    text: o.text,
    model: o.q.model
  };
  if (o.request !== undefined) values.request = o.request;
  if (o.passage !== undefined) values.passage = o.passage;
  if (o.long) values.long = 'true';
  return {
    id: `check#${o.finding.id}`,
    origin: 'derived',
    about: { type: a.type, id: a.id },
    event: 'judgment',
    when: { day: o.day },
    rawWhen: null,
    implausible: null,
    figures: o.supports === null ? {} : { supports: o.supports },
    values,
    link: { type: b.type, id: b.id },
    rule: { id: 'check/finding', version: o.q.supportsVersion },
    from: [`finding#${o.finding.id}`]
  };
}

interface ChecksManifest {
  form: 1;
  files: FileEntry[];
}
const checksDir = (dataDir: string): string => join(dataDir, 'checks');
const MANIFEST = 'manifest.json';
const CHECK = 'check#';

/** Every check by finding id; empty when there are none. */
export function readChecks(dataDir: string): Map<string, DerivedItem> {
  const dir = checksDir(dataDir);
  const m = readJson<ChecksManifest>(join(dir, MANIFEST));
  const out = new Map<string, DerivedItem>();
  if (!m) return out;
  for (const i of readBuckets(dir, m.files)) out.set(i.id.slice(CHECK.length), i as DerivedItem);
  return out;
}

/** Writes `<dataDir>/checks/all.ndjson.br` and its manifest. */
export function writeChecks(dataDir: string, items: DerivedItem[]): void {
  const dir = checksDir(dataDir);
  const before = readJson<ChecksManifest>(join(dir, MANIFEST))?.files ?? [];
  const files = writeBuckets(dir, new Map([['all', items]]), before);
  writeJson(join(dir, MANIFEST), { form: 1, files } satisfies ChecksManifest);
}

// ---- checking findings, for judge ----

export interface CheckPlan {
  /** Checks kept as they are. */
  keep: DerivedItem[];
  /** Findings to check, with the text result to record, the hash of the request built now
   *  (`checkRequestHash`) and the passage to send (null when there is none or no bytes). */
  todo: {
    finding: Finding;
    text: TextCheck;
    old: DerivedItem | null;
    request: string;
    passage: string[] | null;
  }[];
  /** Findings whose request, passage and all, is over `MAX_REQUEST_CHARS`: never sent, and no
   *  check of them is kept, so `group` holds them as it holds a finding with no current check. */
  tooLarge: { finding: string; chars: number }[];
  had: number;
}

/**
 * Which findings need a check: one whose records are all held and that has no check made for its
 * current hash, the current `supports` version and the request that would be sent now without
 * its passage (a check kept from before the request hash was stored is asked again); one whose
 * check matches that but whose passage, with the bytes at hand, differs from the one it was made
 * with (without the bytes the check is kept); and one whose kept check did not find its line where
 * the line is found in the bytes at hand now. A text result of found or not-found is kept from an
 * earlier check of the same finding when the bytes are not here. A check whose finding is gone or
 * changed is dropped. A finding to ask whose request is over `MAX_REQUEST_CHARS` goes in
 * `tooLarge` instead, and its earlier check is dropped.
 */
export function planChecks(o: {
  findings: Finding[];
  checks: ReadonlyMap<string, DerivedItem>;
  index: Index;
  q: Questions;
  bytesOf: (sha256: string) => Buffer | null;
}): CheckPlan {
  const keep: DerivedItem[] = [];
  const todo: CheckPlan['todo'] = [];
  const tooLarge: CheckPlan['tooLarge'] = [];
  const add = (t: CheckPlan['todo'][number]): void => {
    if (t.text !== 'not-found') {
      const chars = JSON.stringify(supportRequest(t.finding, o.index, o.q, t.passage)).length;
      if (chars > MAX_REQUEST_CHARS) {
        tooLarge.push({ finding: t.finding.id, chars });
        return;
      }
    }
    todo.push(t);
  };
  let had = 0;
  for (const f of o.findings) {
    const hash = findingHash(f);
    const c = o.checks.get(f.id);
    const same = c !== undefined && c.values.finding === hash ? c : null;
    if (!f.records.every((r) => o.index.things.has(thingKey(r)))) {
      if (same) keep.push(same);
      continue;
    }
    const request = checkRequestHash(f, o.index, o.q);
    const read = readPassage(f, o.bytesOf);
    const passage = read.bytes ? read.passage : null;
    if (
      same &&
      same.rule.version === o.q.supportsVersion &&
      same.values.request === request &&
      (!read.bytes || same.values.passage === passageHash(passage))
    ) {
      // A line not found is looked for again when the bytes are here (the text rule may have
      // changed since); it is asked only if it is found now. A found line is never looked again.
      if (same.values.text === 'not-found' && textCheck(f, o.bytesOf) === 'found') {
        add({ finding: f, text: 'found', old: same, request, passage });
        continue;
      }
      keep.push(same);
      had++;
      continue;
    }
    let text = textCheck(f, o.bytesOf);
    const before = same?.values.text;
    if (text === 'no-bytes' && (before === 'found' || before === 'not-found')) text = before;
    add({ finding: f, text, old: same, request, passage });
  }
  return { keep, todo, tooLarge, had };
}

/**
 * Makes the checks a plan holds: asks `supports` unless the text is not found. A finding the
 * service refuses with a 4xx (`isRefusal`) goes in `refused`, keeps its earlier check if it had
 * one, and the rest are asked; one refused as too long is sent once more in long context
 * (`askWithLong`) and, answered, is written with `values.long` and listed in `long`. This goes on
 * until more than `MAX_REFUSED` are refused in the run (counting
 * `refusedBefore`, the pairs refused before), which sets `stopped` and asks no more.
 */
export async function runChecks(o: {
  plan: CheckPlan;
  index: Index;
  ask: Ask;
  q: Questions;
  today: string;
  refusedBefore?: number;
}): Promise<{
  items: DerivedItem[];
  checked: number;
  unread: string[];
  refused: { finding: string; chars: number; message: string }[];
  stopped: boolean;
  long: { finding: string; chars: number }[];
  tokens: number;
  failed: string | null;
}> {
  const items = [...o.plan.keep];
  const unread: string[] = [];
  const refused: { finding: string; chars: number; message: string }[] = [];
  const long: { finding: string; chars: number }[] = [];
  let stopped = false;
  let checked = 0;
  let tokens = 0;
  let failed: string | null = null;
  for (const t of o.plan.todo) {
    if (failed !== null || stopped) {
      if (t.old) items.push(t.old);
      continue;
    }
    if (t.text === 'not-found') {
      items.push(
        checkItem({
          finding: t.finding,
          text: t.text,
          supports: null,
          q: o.q,
          day: o.today,
          request: t.request,
          passage: passageHash(t.passage)
        })
      );
      checked++;
      continue;
    }
    const req = supportRequest(t.finding, o.index, o.q, t.passage);
    try {
      const { reply, long: wasLong } = await askWithLong(o.ask, req);
      const used = reply?.usage?.input_tokens;
      if (typeof used === 'number' && Number.isFinite(used)) tokens += used;
      const a = readAnswers(reply, req)[SUPPORT_QUESTION];
      const supports = a.type === 'noul' ? a.noul : null;
      items.push(
        checkItem({
          finding: t.finding,
          text: t.text,
          supports,
          q: o.q,
          day: o.today,
          request: t.request,
          passage: passageHash(t.passage),
          long: wasLong
        })
      );
      if (wasLong) long.push({ finding: t.finding.id, chars: JSON.stringify(req).length });
      checked++;
    } catch (e) {
      if (t.old) items.push(t.old);
      if (e instanceof BadReply) unread.push(`${t.finding.id}: ${e.message}`);
      else if (isRefusal(e)) {
        refused.push({
          finding: t.finding.id,
          chars: JSON.stringify(req).length,
          message: e.message
        });
        if ((o.refusedBefore ?? 0) + refused.length > MAX_REFUSED) stopped = true;
      } else if (e instanceof JevError) failed = e.message;
      else throw e;
    }
  }
  items.sort((x, y) => cmp(x.id, y.id));
  return { items, checked, unread, refused, stopped, long, tokens, failed };
}

/** The bytes at `<rawDir>/<sha256>`, or null. */
export function rawBytes(rawDir: string): (sha256: string) => Buffer | null {
  return (h) => {
    if (!HEX64.test(h)) return null;
    const p = join(rawDir, h);
    return existsSync(p) ? readFileSync(p) : null;
  };
}

// ---- rulings ----

export type Status =
  'counts' | 'unchecked' | 'text-not-found' | 'not-supported' | 'unknown-record' | 'conflict';
export interface Standing {
  finding: string;
  status: Status;
  note: string;
}
/** Thing keys, a < b. */
export interface Ruling {
  a: string;
  b: string;
  relation: Relation;
  finding: string;
}

function pairsOf(f: Finding): [string, string][] {
  const keys = [...new Set(f.records.map(thingKey))].sort(cmp);
  const out: [string, string][] = [];
  for (let i = 0; i < keys.length; i++)
    for (let j = i + 1; j < keys.length; j++) out.push([keys[i], keys[j]]);
  return out;
}

/** What a finding's `supports` answer must have been given for now: the question's version and,
 *  per finding, the hash of the request that would be sent without its passage
 *  (`checkRequestHash`). The passage's hash is not read here: it needs the raw cache. */
export interface CurrentCheck {
  supportsVersion: number;
  requestOf: (f: Finding) => string;
}

/** The reason a phased-project note at or above the bar does not count. */
export const PHASED_NOTE = 'a note about a document, with no bytes to check: it does not count';

/** The current check of the committed questions and records, as `planChecks` keeps one. */
export function currentCheck(index: Index, q: Questions): CurrentCheck {
  return { supportsVersion: q.supportsVersion, requestOf: (f) => checkRequestHash(f, index, q) };
}

/**
 * Whether `c` was made for `f` as it stands now: of its current hash, under the current
 * `supports` version, for the request that would be sent now. `f`'s records must be held.
 */
export function madeForNow(c: DerivedItem, f: Finding, now: CurrentCheck): boolean {
  return (
    c.values.finding === findingHash(f) &&
    c.rule.version === now.supportsVersion &&
    c.values.request === now.requestOf(f)
  );
}

/**
 * What each finding stands as, in order: a record no claim is about; no check of its current
 * hash; its line not in its document; its line not looked for, the bytes not at hand (except a
 * phased-project finding, which has no hash by its form); unchecked when its `supports` answer
 * was given under another version of the question or for another request than the one that would
 * be sent now (as `planChecks` would ask it again); not supported; a conflict with another that
 * passed; otherwise it counts, and gives its relation to every pair of its records (the smallest
 * id when several agree). An owner's finding, when the policy does not ask support of the owner,
 * needs no `supports` answer: the version and the request do not apply to it, its text check
 * alone does. A phased-project note has no document bytes to check its words against, so it never
 * counts on Jev's answer: it is unknown-record, unchecked, or not supported (below the bar as any
 * finding, at or above it with the reason `PHASED_NOTE`), and rules no pair.
 */
export function rulings(
  findings: Finding[],
  checks: ReadonlyMap<string, DerivedItem>,
  held: (key: string) => boolean,
  p: Policy,
  now: CurrentCheck
): { rulings: Ruling[]; standings: Standing[] } {
  const sorted = [...findings].sort((a, b) => cmp(a.id, b.id));
  const standing = new Map<string, Standing>();
  const passed: Finding[] = [];
  for (const f of sorted) {
    const set = (status: Status, note: string) =>
      standing.set(f.id, { finding: f.id, status, note });
    const missing = f.records.map(thingKey).filter((k) => !held(k));
    if (missing.length > 0) {
      set('unknown-record', `not held: ${missing.join(' ')}`);
      continue;
    }
    const c = checks.get(f.id);
    if (!c || c.values.finding !== findingHash(f)) {
      set('unchecked', 'no check of the finding as it stands');
      continue;
    }
    if (c.values.text === 'not-found') {
      set('text-not-found', 'the quoted line is not in the document');
      continue;
    }
    // A finding with no hash by its form (a phased-project note) is still asked, but never counts.
    if (c.values.text !== 'found' && f.by !== 'multiphase') {
      set('unchecked', "the document's bytes were not at hand: its line was not looked for");
      continue;
    }
    const supports = c.figures.supports;
    const excused = f.by === 'owner' && !p.ownerNeedsSupport;
    if (!excused && !madeForNow(c, f, now)) {
      set('unchecked', 'its supports answer was given for another question or request');
      continue;
    }
    if (!excused && (supports === undefined || supports < p.supports)) {
      set(
        'not-supported',
        supports === undefined ? 'supports not asked' : `supports ${supports} below ${p.supports}`
      );
      continue;
    }
    if (f.by === 'multiphase') {
      set('not-supported', PHASED_NOTE);
      continue;
    }
    passed.push(f);
  }
  const given = new Map<string, { relation: Relation; finding: string }[]>();
  for (const f of passed)
    for (const [a, b] of pairsOf(f)) {
      const k = `${a}|${b}`;
      const list = given.get(k) ?? [];
      list.push({ relation: f.relation, finding: f.id });
      given.set(k, list);
    }
  const out = new Map<string, Ruling>();
  for (const f of passed) {
    const against = new Set<string>();
    for (const [a, b] of pairsOf(f))
      for (const g of given.get(`${a}|${b}`)!)
        if (g.relation !== f.relation) against.add(`${g.finding} (${g.relation})`);
    if (against.size > 0) {
      standing.set(f.id, {
        finding: f.id,
        status: 'conflict',
        note: `disagrees with ${[...against].sort(cmp).join(', ')}`
      });
      continue;
    }
    const pairs = pairsOf(f);
    standing.set(f.id, {
      finding: f.id,
      status: 'counts',
      note: `${f.relation}, ${pairs.length} ${pairs.length === 1 ? 'pair' : 'pairs'}`
    });
    for (const [a, b] of pairs) {
      const k = `${a}|${b}`;
      // `passed` runs in id order: the first to rule a pair has the smallest id.
      if (!out.has(k)) out.set(k, { a, b, relation: f.relation, finding: f.id });
    }
  }
  return {
    rulings: [...out.values()].sort((x, y) => cmp(x.a, y.a) || cmp(x.b, y.b)),
    standings: sorted.map((f) => standing.get(f.id)!)
  };
}

/** Every finding's standing and the rulings, from the committed records and questions: what
 *  `group`, `known` and `findings list` all read, so they cannot drift. */
export function findingRulings(o: {
  findings: Finding[];
  checks: ReadonlyMap<string, DerivedItem>;
  index: Index;
  q: Questions;
  policy: Policy;
}): { rulings: Ruling[]; standings: Standing[] } {
  return rulings(
    o.findings,
    o.checks,
    (k) => o.index.things.has(k),
    o.policy,
    currentCheck(o.index, o.q)
  );
}

// ---- imports ----

const fact = z.object({ url: z.string().url(), retrieved: day, locator: z.string() });
const multiphaseSchema = z.object({
  schema: z.literal(1),
  projects: z.array(
    z.object({
      caseNo: text,
      label: text,
      phases: z.array(
        z.object({
          name: text,
          facts: z.object({
            units: fact.optional(),
            blklots: fact.optional(),
            affordable: fact.optional()
          }),
          separateRef: z.object({ dataset: z.string(), id: text, key: text }).optional().nullable()
        })
      )
    })
  )
});

/** A finding of a part for each phase that names a permit (`separateRef.key` bpa_no) and a fact. */
export function importMultiphase(file: unknown): Finding[] {
  const parsed = multiphaseSchema.safeParse(file);
  if (!parsed.success) throw new CannotRun(`${MULTIPHASE_SOURCE}: ${problems(parsed.error)}`);
  const out: Finding[] = [];
  for (const p of parsed.data.projects)
    for (const ph of p.phases) {
      if (ph.separateRef?.key !== 'bpa_no') continue;
      const f = ph.facts.units ?? ph.facts.blklots ?? ph.facts.affordable;
      if (!f || f.locator.length === 0) continue;
      const permit = ph.separateRef.id;
      out.push({
        id: `multiphase-${p.caseNo.toLowerCase().replace(/\./g, '-')}-${permit.toLowerCase()}`,
        kind: 'finding',
        records: [
          { type: 'case', id: p.caseNo },
          { type: 'permit', id: permit }
        ],
        relation: 'part',
        document: {
          title: `${p.label}, ${ph.name}`,
          publisher: new URL(f.url).host,
          url: f.url,
          retrieved: f.retrieved,
          sha256: null,
          text: null
        },
        quote: f.locator.slice(0, QUOTE_MAX),
        by: 'multiphase',
        case: null
      });
    }
  return out;
}

const slug = (s: string): string =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9.-]+/g, '-')
    .replace(/^[^a-z0-9]+/, '')
    .replace(/-+$/, '');

/** One finding per relation of a worked case, by 'worked'. */
export function importWorked(c: WorkedCase): Finding[] {
  return c.relations.map((r, i) => ({
    id: `worked-${slug(c.id)}-${i + 1}`,
    kind: 'finding',
    records: [
      { type: r.a.type, id: r.a.id },
      { type: r.b.type, id: r.b.id }
    ],
    relation: r.relation,
    document: { ...r.document },
    quote: r.quote,
    by: 'worked',
    case: c.id
  }));
}

// ---- fetching a document ----

/** `pdftotext -layout <path> -` when the program is on the PATH; it parses the file, nothing in
 *  the file is run. null when it is absent or fails. */
export const PDFTOTEXT_MAX_BYTES = 64 * 1024 * 1024;
export const PDFTOTEXT_TIMEOUT_MS = 60_000;
export function pdftotextOnPath(
  path: string,
  o: { run?: typeof execFileSync; warn?: (l: string) => void } = {}
): Buffer | null {
  const run = o.run ?? execFileSync;
  try {
    return run('pdftotext', ['-layout', path, '-'], {
      stdio: ['ignore', 'pipe', 'ignore'],
      maxBuffer: PDFTOTEXT_MAX_BYTES,
      timeout: PDFTOTEXT_TIMEOUT_MS
    }) as Buffer;
  } catch (e) {
    // Over the bounds the document is held to have no text; the bytes are never printed.
    const code = (e as { code?: unknown }).code;
    if (code === 'ETIMEDOUT' || code === 'ENOBUFS')
      o.warn?.(
        `pdftotext stopped (${code === 'ETIMEDOUT' ? 'over 60 seconds' : 'over 64 MiB of text'}): no text kept`
      );
    return null;
  }
}

/** Fetches `url`, keeps the bytes at `<rawDir>/<sha256>`, and a PDF's text beside them. */
export async function fetchDocument(o: {
  url: string;
  rawDir: string;
  http: Fetcher;
  pdftotext?: (path: string) => Buffer | null;
}): Promise<{ sha256: string; path: string; text: string | null }> {
  const res = await o.http.get(o.url);
  if (res.status !== 200) throw new Error(`GET ${o.url}: HTTP ${res.status}`);
  const stored = storeBytes(o.rawDir, 'document', o.url, res.body);
  const path = join(o.rawDir, stored.sha256);
  let text: string | null = null;
  if (Buffer.from(res.body.subarray(0, 4)).toString('latin1') === '%PDF' && o.pdftotext) {
    const out = o.pdftotext(path);
    if (out && out.length > 0) text = storeBytes(o.rawDir, 'document.txt', o.url, out).sha256;
  }
  return { sha256: stored.sha256, path, text };
}

// ---- the command ----

const USAGE =
  'usage: npx tsx reference/cli.ts findings list | fetch <url> | import-multiphase' +
  ' | import-worked <case id>...';

/** `findings`: list, fetch, import-multiphase, import-worked. 0 ran, 1 a fetch failed, 2 could not run. */
export async function findingsCommand(o: {
  repoRoot: string;
  dataDir: string;
  rawDir: string;
  args: string[];
  http: Fetcher;
  pdftotext?: (path: string) => Buffer | null;
  out: (l: string) => void;
  err: (l: string) => void;
}): Promise<number> {
  const [sub, ...rest] = o.args;
  try {
    if (sub === 'list' && rest.length === 0) {
      const { findings, searches, refused } = readFindings(o.repoRoot);
      const policy = readPolicy(o.repoRoot);
      readEvidenceManifest(o.dataDir);
      const index = groupIndex(o.dataDir, spaceMembers(o.repoRoot, o.dataDir));
      const r = findingRulings({
        findings,
        checks: readChecks(o.dataDir),
        index,
        q: readQuestions(o.repoRoot),
        policy
      });
      for (const s of r.standings) o.out(`${s.finding} ${s.status} ${s.note}`);
      for (const x of refused) o.out(`refused ${x.file} ${x.id ?? '-'}: ${x.why}`);
      o.out(`searches ${searches.length}`);
      return 0;
    }
    if (sub === 'fetch' && rest.length === 1) {
      const url = rest[0];
      if (!/^https?:\/\/\S+$/i.test(url)) throw new CannotRun(`not an http address: ${url}`);
      try {
        const got = await fetchDocument({
          url,
          rawDir: o.rawDir,
          http: o.http,
          pdftotext: o.pdftotext
        });
        o.out(`sha256 ${got.sha256}`);
        o.out(`path ${got.path}`);
        if (got.text !== null) o.out(`text ${got.text} ${join(o.rawDir, got.text)}`);
        return 0;
      } catch (e) {
        o.err((e as Error).message);
        return 1;
      }
    }
    if (sub === 'import-multiphase' && rest.length === 0) {
      const file = readJson<unknown>(join(o.repoRoot, MULTIPHASE_SOURCE));
      if (file === null) throw new CannotRun(`${MULTIPHASE_SOURCE}: missing`);
      const entries = importMultiphase(file);
      writeJson(join(o.repoRoot, FINDINGS_DIR, 'multiphase.json'), { entries });
      o.out(`multiphase ${entries.length} findings`);
      return 0;
    }
    if (sub === 'import-worked' && rest.length > 0) {
      const cases = new Map(readWorked(o.repoRoot).map((c) => [c.id, c]));
      for (const want of rest) {
        const c = cases.get(want);
        if (!c) throw new CannotRun(`no worked case ${want}`);
        const entries = importWorked(c);
        const rel = `${FINDINGS_DIR}/worked/${slug(c.id)}.json`;
        writeJson(join(o.repoRoot, rel), { entries });
        o.out(`${rel} ${entries.length} findings`);
      }
      return 0;
    }
    throw new CannotRun(USAGE);
  } catch (e) {
    if (!(e instanceof CannotRun)) throw e;
    o.err(e.message);
    return 2;
  }
}
