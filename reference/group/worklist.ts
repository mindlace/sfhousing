import { CannotRun } from '../lib/cannot-run';
import type { DerivedItem } from '../lib/claim';
import type { ListEntry, ListFile } from './assemble';
import type { Finding, Search } from './findings';
import { answersOf } from './judgments';
import { load, readList, type Loaded } from './run';
import { answersLine, findingLines, parseThing, thingLines } from './show';
import { homesOf, thingKey } from './things';

const USAGE = 'usage: npx tsx reference/cli.ts worklist [--top <n>] [--json] [<case id>]';

/** One line per entry, in the list's order (by homes): id, homes, reasons and how many things,
 *  pairs, searches and findings. `top` cuts it; `json` prints the entries instead. */
export function formatWorklist(list: ListFile, o: { top?: number; json?: boolean }): string {
  const entries = o.top === undefined ? list.entries : list.entries.slice(0, o.top);
  if (o.json) return JSON.stringify(entries, null, 2);
  return entries
    .map(
      (e) =>
        `${e.id} homes ${e.homes} ${e.reasons.join(',')} things ${e.things.length}` +
        ` pairs ${e.pairs.length} searches ${e.searches.length} findings ${e.findings.length}`
    )
    .join('\n');
}

/**
 * One entry in full: each thing with its kind, address, first description, homes and days; each
 * pair with its verdict, relation, reason and, where asked, Jev's answers; each earlier search;
 * each finding with its standing.
 */
export function formatCase(
  e: ListEntry,
  ctx: { loaded: Loaded; searches: Search[]; findings: Finding[] }
): string {
  const { index, judgments, standings } = ctx.loaded.input;
  const lines = [
    `${e.id}  homes ${e.homes}  reasons ${e.reasons.join(', ')}`,
    `projects ${e.projects.join(', ')}`,
    `Things (${e.things.length})`
  ];
  for (const k of e.things) {
    const t = index.things.get(k);
    if (t) lines.push(...thingLines(t, homesOf(t)));
    else lines.push(`  ${k}  (not held)`);
  }
  const byId = new Map<string, DerivedItem>();
  for (const j of judgments.values()) byId.set(j.id, j);
  lines.push(`Pairs (${e.pairs.length})`);
  for (const p of e.pairs) {
    lines.push(`  ${p.a} ${p.b}  ${p.rule}  ${p.relation ?? '-'}  ${p.verdict}  ${p.reason}`);
    const j = p.judgment === null ? undefined : byId.get(p.judgment);
    if (j) lines.push(`    ${answersLine(answersOf(j))}`);
  }
  const searches = new Map(ctx.searches.map((s) => [s.id, s]));
  lines.push(`Searches (${e.searches.length})`);
  for (const id of e.searches) {
    const s = searches.get(id);
    if (!s) {
      lines.push(`  ${id}  (not in reference/findings as it stands)`);
      continue;
    }
    lines.push(
      `  ${s.id}  ${s.day}  by ${s.by}  about ${s.records.map(thingKey).join(' ')}`,
      `    looked: ${s.looked.join('; ')}`,
      `    asked: ${s.asked.join('; ')}`
    );
  }
  const findings = new Map(ctx.findings.map((f) => [f.id, f]));
  const standing = new Map(standings.map((s) => [s.finding, s]));
  // The list names every finding about its things that the grouping read; one naming a thing here
  // that the list does not name was added since the last `group` run.
  const things = new Set(e.things);
  const listed = new Set(e.findings);
  const late = ctx.findings
    .filter((f) => !listed.has(f.id) && f.records.some((r) => things.has(thingKey(r))))
    .map((f) => f.id);
  lines.push(`Findings (${e.findings.length + late.length})`);
  for (const id of e.findings) {
    const f = findings.get(id);
    if (f) lines.push(...findingLines(f, standing.get(id) ?? null));
    else lines.push(`  ${id}  (not in reference/findings as it stands)`);
  }
  for (const id of late) lines.push(...findingLines(findings.get(id)!, null));
  return lines.join('\n');
}

interface Args {
  top?: number;
  json: boolean;
  id: string | null;
}

function parseArgs(args: string[]): Args {
  const o: Args = { json: false, id: null };
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--json') o.json = true;
    else if (a === '--top') {
      const v = args[++i];
      if (v === undefined || !/^[1-9]\d*$/.test(v))
        throw new CannotRun(`--top takes a whole number above 0\n${USAGE}`);
      o.top = Number(v);
    } else if (!a.startsWith('--') && o.id === null) o.id = a;
    else throw new CannotRun(`worklist does not take ${a}\n${USAGE}`);
  }
  return o;
}

/** A case id as the list writes it: a thing key. */
function normal(id: string): string {
  const s = parseThing(id);
  return s ? thingKey(s) : id;
}

/** `worklist`: the list, or one entry in full. 0 ran, 2 could not run or the id is not listed. */
export function worklistCommand(o: {
  repoRoot: string;
  dataDir: string;
  args: string[];
  out: (l: string) => void;
  err: (l: string) => void;
}): number {
  try {
    const args = parseArgs(o.args);
    const list = readList(o.dataDir);
    if (args.id === null) {
      const text = formatWorklist(list, { top: args.top, json: args.json });
      if (text !== '') for (const l of text.split('\n')) o.out(l);
      return 0;
    }
    const id = normal(args.id);
    const e = list.entries.find((x) => x.id === id);
    if (!e) throw new CannotRun(`${id} is not on the list`);
    if (args.json) {
      for (const l of JSON.stringify(e, null, 2).split('\n')) o.out(l);
      return 0;
    }
    const loaded = load(o.repoRoot, o.dataDir);
    const text = formatCase(e, {
      loaded,
      searches: loaded.input.searches,
      findings: loaded.input.findings
    });
    for (const l of text.split('\n')) o.out(l);
    return 0;
  } catch (e) {
    if (!(e instanceof CannotRun)) throw e;
    o.err(e.message);
    return 2;
  }
}
