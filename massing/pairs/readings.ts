import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { CannotRun } from '../lib/cannot-run';
import type { JudgedFile } from './judged';
import { CHOICES, type Choice, type Pair, type Pick, type PicksFile } from './select';
import { readPicks, REASON_MAX } from './server';
import { SPOT_DIR } from './spot';

/** What a reader gave for one pair: the pick, the cue it went by and a reason. Nothing else. */
export interface ReadingPick {
  pair: string;
  choice: Choice;
  cue: string;
  reason: string;
}

/** A reader's whole file for one set. `model` is the id a model reader ran as, else null. */
export interface Reading {
  /** The set's folder and file name, `spot/<made>-building-boxes.json`: unique across folders. */
  set: string;
  /** sha256 of the set's pair ids and digests: the answer key the reading was taken against. */
  pairsDigest: string;
  reader: string;
  model: string | null;
  read: string;
  picks: ReadingPick[];
}

/** Longest cue taken; a reason is held to `REASON_MAX` as a pick's is. */
export const CUE_MAX = 60;
// eslint-disable-next-line no-control-regex
const CONTROL = /[\x00-\x08\x0a-\x1f\x7f]/;

const LINE = /^pair-0*(\d+):\s*(\S+)\s*\[([^\]]*)\]\s*(.*)$/;
// eslint-disable-next-line no-control-regex
const squash = (text: string): string => text.replace(/[\s\x00-\x1f\x7f]+/g, ' ').trim();

/**
 * 'pair-<n>: <left|right|cant-tell> [<cue>] <reason>', one a pair, every pair of the set once;
 * blank lines are skipped. Anything else is refused, naming the pair or the line.
 */
export function parseReading(text: string, picks: PicksFile): ReadingPick[] {
  const known = new Set(picks.pairs.map((p) => p.id));
  const given = new Map<string, ReadingPick>();
  for (const raw of text.split('\n')) {
    const line = raw.replace(/\r$/, '');
    if (!line.trim()) continue;
    const match = LINE.exec(line.trim());
    if (CONTROL.test(line)) throw new CannotRun('a reading line holds a control character');
    if (!match) throw new CannotRun(`not a reading line: ${line.trim().slice(0, 80)}`);
    const pair = `pair-${Number(match[1])}`;
    if (!known.has(pair)) throw new CannotRun(`${pair} is not a pair of this set`);
    if (given.has(pair)) throw new CannotRun(`${pair} is given more than once`);
    if (!CHOICES.includes(match[2] as Choice))
      throw new CannotRun(`${pair}: ${match[2]} is not left, right or cant-tell`);
    const cue = squash(match[3]);
    const reason = squash(match[4]);
    if (!cue) throw new CannotRun(`${pair} has no cue between the brackets`);
    if (cue.length > CUE_MAX) throw new CannotRun(`${pair}'s cue is over ${CUE_MAX} characters`);
    if (reason.length > REASON_MAX)
      throw new CannotRun(`${pair}'s reason is over ${REASON_MAX} characters`);
    given.set(pair, { pair, choice: match[2] as Choice, cue, reason });
  }
  const missing = picks.pairs.filter((p) => !given.has(p.id)).map((p) => p.id);
  if (missing.length) throw new CannotRun(`no pick for ${missing.join(', ')}`);
  return picks.pairs.map((p) => given.get(p.id)!);
}

const setName = (setFile: string): string => basename(setFile).replace(/\.json$/, '');

/** The set's folder and file name: set names repeat across folders (picks and spot). */
export const setIdentity = (setFile: string): string =>
  `${basename(dirname(resolve(setFile)))}/${basename(setFile)}`;

/** sha256 of the set's pair ids and digests: the answer key a reading is taken against. */
export const pairsDigest = (picks: PicksFile): string =>
  createHash('sha256')
    .update(JSON.stringify(picks.pairs.map((p) => [p.id, p.realDigest, p.simulatedDigest])))
    .digest('hex');

/**
 * Always under massing/data/spot, as the spec puts readings, whatever folder the set is in; the
 * set's folder is in the name, so two sets of one name in two folders never share a file.
 */
export const readingPath = (setFile: string, reader: string, dir: string = SPOT_DIR): string =>
  join(dir, `${basename(dirname(resolve(setFile)))}-${setName(setFile)}.reading-${reader}.json`);

/** 'partner' names the set's own picks, so no reading may take it. */
function checkReader(reader: string): void {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(reader) || reader.includes('..'))
    throw new CannotRun(`${reader} is not a reader name: letters, digits, '.', '_' and '-'`);
  if (reader === 'partner') throw new CannotRun('partner is the set’s own picks, not a reading');
}

/** A reading is of this set and these pairs only; names both when it is not. */
function checkReadingOf(setFile: string, reading: Reading): void {
  const own = setIdentity(setFile);
  const digest = pairsDigest(readPicks(setFile));
  if (reading.set !== own || reading.pairsDigest !== digest)
    throw new CannotRun(`the reading is of ${reading.set}, not of ${own}`);
}

/** Writes a reading once, through a temp file and a rename; an existing file is refused. */
export function writeReading(setFile: string, reading: Reading, dir: string = SPOT_DIR): string {
  checkReader(reading.reader);
  checkReadingOf(setFile, reading);
  const path = readingPath(setFile, reading.reader, dir);
  if (existsSync(path)) throw new CannotRun(`${path} is kept already: it is never written again`);
  mkdirSync(dir, { recursive: true });
  const temp = `${path}.${process.pid}.tmp`;
  writeFileSync(temp, JSON.stringify(reading, null, 2) + '\n');
  renameSync(temp, path);
  return path;
}

/** A reader's reading of a set, refused unless it was taken of this very set and its pairs. */
export function readReading(setFile: string, reader: string, dir: string = SPOT_DIR): Reading {
  checkReader(reader);
  const path = readingPath(setFile, reader, dir);
  if (!existsSync(path)) throw new CannotRun(`no reading by ${reader} of ${setIdentity(setFile)}`);
  const reading = JSON.parse(readFileSync(path, 'utf8')) as Reading;
  checkReadingOf(setFile, reading);
  const ids = new Set(readPicks(setFile).pairs.map((p) => p.id));
  if (
    !Array.isArray(reading.picks) ||
    reading.picks.length !== ids.size ||
    reading.picks.some((p) => !ids.has(p.pair))
  )
    throw new CannotRun(
      `the reading in ${path} does not give each pair of ${setIdentity(setFile)}`
    );
  return reading;
}

const quantile = (sorted: readonly number[], share: number): number => {
  const at = share * (sorted.length - 1);
  const below = Math.floor(at);
  const above = Math.min(below + 1, sorted.length - 1);
  return sorted[below] + (at - below) * (sorted[above] - sorted[below]);
};

/**
 * The simulated row scored under the median of its strategy's real rows (lower reads real): the
 * judge took the made building for the real one.
 */
export function judgeWrong(judged: JudgedFile, pair: Pair): boolean {
  const score = judged.scores.find((s) => s.strategy === pair.strategy);
  if (!score) throw new CannotRun(`the judged file holds no score of ${pair.id}'s strategy`);
  const real: number[] = [];
  let simulated: number | undefined;
  for (const [k, row] of score.rows.entries()) {
    if (row.nothing) continue;
    if (row.label === 0) real.push(score.scores[k]);
    else if (row.id === pair.lotId) simulated = score.scores[k];
  }
  if (simulated === undefined || real.length === 0)
    throw new CannotRun(`the judged file holds no scored row of ${pair.id}`);
  return (
    simulated <
    quantile(
      real.sort((a, b) => a - b),
      0.5
    )
  );
}

export interface ReaderReport {
  right: number;
  of: number;
  agreement: { same: number; of: number } | null;
  /** Cues on pairs right by the reader, wrong by the judge. */
  cues: { cue: string; pairs: string[] }[];
  /** Those on three pairs or more. */
  leads: { cue: string; pairs: string[] }[];
}

/** A cue on this many pairs the reader got right and the judge wrong is a lead. */
export const LEAD_PAIRS = 3;

/** How a reader did, and the cues worth measuring: leads, never a score of the judge. */
export function readerReport(
  picks: PicksFile,
  judged: JudgedFile,
  reading: readonly ReadingPick[],
  partner?: readonly Pick[]
): ReaderReport {
  const byId = new Map(picks.pairs.map((p) => [p.id, p]));
  const order = new Map(picks.pairs.map((p, k) => [p.id, k]));
  let right = 0;
  const byCue = new Map<string, { cue: string; pairs: string[] }>();
  for (const pick of reading) {
    const pair = byId.get(pick.pair);
    if (!pair || pick.choice !== pair.realSide) continue;
    right++;
    if (!pick.cue || !judgeWrong(judged, pair)) continue;
    const key = pick.cue.toLowerCase();
    const group = byCue.get(key) ?? { cue: pick.cue, pairs: [] };
    group.pairs.push(pick.pair);
    byCue.set(key, group);
  }
  const cues = [...byCue.values()]
    .map(({ cue, pairs }) => ({ cue, pairs: pairs.sort((a, b) => order.get(a)! - order.get(b)!) }))
    .sort((a, b) => b.pairs.length - a.pairs.length || a.cue.localeCompare(b.cue));
  let agreement: ReaderReport['agreement'] = null;
  if (partner) {
    const theirs = new Map(reading.map((p) => [p.pair, p.choice]));
    const both = partner.filter((p) => theirs.has(p.pair));
    agreement = {
      same: both.filter((p) => theirs.get(p.pair) === p.choice).length,
      of: both.length
    };
  }
  return {
    right,
    of: reading.length,
    agreement,
    cues,
    leads: cues.filter((c) => c.pairs.length >= LEAD_PAIRS)
  };
}

/** The set's own picks as a reading, the reason as the cue, so the partner's leads can be named. */
export const partnerReading = (picks: PicksFile): ReadingPick[] =>
  picks.picks.map((p) => ({
    pair: p.pair,
    choice: p.choice,
    cue: squash(p.reason ?? ''),
    reason: squash(p.reason ?? '')
  }));

/** One line each: the share right, the agreement with the partner, then each lead. */
export function readerReportLines(reader: string, report: ReaderReport): string[] {
  const share = Math.round((100 * report.right) / Math.max(report.of, 1));
  const lines = [`${reader}: right on ${report.right} of ${report.of} (${share}%)`];
  if (report.agreement)
    lines.push(
      `agreement with the partner: ${report.agreement.same} of ${report.agreement.of} pairs`
    );
  for (const lead of report.leads) lines.push(`lead: ${lead.cue} on ${lead.pairs.join(', ')}`);
  if (!report.leads.length)
    lines.push('no lead: no cue on three pairs the reader got right and the judge got wrong');
  return lines;
}
