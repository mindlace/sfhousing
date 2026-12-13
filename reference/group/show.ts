import { join } from 'node:path';
import { CannotRun } from '../lib/cannot-run';
import type { DerivedItem, Subject } from '../lib/claim';
import { keyOf } from '../lib/key';
import { readBucket, yearOf } from '../lib/store';
import { readFindings, type Finding, type Standing } from './findings';
import { answersOf, type Answers } from './judgments';
import { groupInputs } from './key';
import { decide, type Outcome } from './policy';
import { RELATIONS } from './questions';
import {
  linksAbout,
  linksBetween,
  load,
  membersOf,
  projectOf,
  readGroupsManifest,
  readList
} from './run';
import { pairState, stateHash } from './state';
import { STAGES, thingKey, type Thing } from './things';

const USAGE =
  'usage: npx tsx reference/cli.ts show <project id | type:id> | show <type:id> <type:id>';
const THING_TYPES = new Set(['permit', 'case', 'building']);
const FINDING = 'finding#';

const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** 'permit:201901010001', 'case:2015-000453PRJ' or 'building:<name>' as a subject; null otherwise. */
export function parseThing(arg: string): Subject | null {
  const at = arg.indexOf(':');
  if (at <= 0 || at === arg.length - 1) return null;
  const type = arg.slice(0, at);
  if (!THING_TYPES.has(type)) return null;
  return { type: type as Subject['type'], id: arg.slice(at + 1) };
}

const n3 = (x: number | undefined): string =>
  x === undefined ? '-' : String(Number(x.toFixed(3)));

/** Jev's answers on one line: the relation chosen, each relation's probability, the scores. */
export function answersLine(a: Answers): string {
  const p = RELATIONS.map((r) => `${r} ${n3(a.p[r])}`).join(' ');
  return (
    `answers relation ${a.relation}; p ${p}; records_say ${n3(a.records_say)}` +
    ` same_work ${n3(a.same_work)} takes_place ${n3(a.takes_place)}` +
    ` same_building ${n3(a.same_building)} earlier_built ${n3(a.earlier_built)}` +
    ` earlier_stopped ${n3(a.earlier_stopped)}`
  );
}

export function outcomeLine(o: Outcome): string {
  const mark = o.mark ? ` (${o.mark})` : '';
  return `outcome ${o.verdict} ${o.relation ?? '-'}${mark}: ${o.reason}`;
}

/** One thing: key, kind, address, homes, the first description and the days. */
export function thingLines(t: Thing, homes: number): string[] {
  const days = t.days
    .filter((d) => STAGES.has(d.event))
    .map((d) => `${d.event} ${d.day}`)
    .join(', ');
  return [
    `  ${t.key}  ${t.kind}  ${t.address ?? '-'}  homes ${homes}`,
    `    ${t.descriptions[0]?.text ?? '(no description)'}`,
    `    ${days || '(no days)'}`
  ];
}

/** One link: its ends, rule, relation, verdict, reason, what overrules it and what it rests on. */
export function linkLine(l: DerivedItem): string {
  const v = l.values;
  const mark = v.mark ? ` (${v.mark})` : '';
  const over = v.overruledBy ? `; overruled by ${v.overruledBy}` : '';
  return (
    `  ${thingKey(l.about)} ${thingKey(l.link!)}  ${l.rule.id}  ${v.relation ?? '-'}` +
    `  ${v.verdict}${mark}  ${v.reason}${over}; rests on ${l.from.join(', ')}`
  );
}

/**
 * A finding, its standing and its document: title, publisher, day, address and quoted line.
 * `standing` is the committed grouping's: a Standing, 'counts', or null when the grouping holds
 * none for it (a finding added since the last `group` run), printed as `not yet grouped`.
 */
export function findingLines(f: Finding, standing: Standing | 'counts' | null): string[] {
  const s =
    standing === null
      ? 'not yet grouped'
      : standing === 'counts'
        ? 'counts'
        : `${standing.status} (${standing.note})`;
  const d = f.document;
  return [
    `  ${f.id}  ${f.relation}  ${s}  ${f.records.map(thingKey).join(' ')}`,
    `    ${d.title}, ${d.publisher}, retrieved ${d.retrieved}`,
    `    ${d.url}`,
    `    "${f.quote}"`
  ];
}

/** The project item of a project id, from the one projects bucket it falls in. */
function readProject(dataDir: string, project: string): DerivedItem | null {
  const m = readGroupsManifest(dataDir);
  const bucket = yearOf(project.slice(project.indexOf(':') + 1));
  const entry = m.files.projects.find((f) => f.bucket === bucket);
  if (!entry) return null;
  const items = readBucket(join(dataDir, 'groups', 'projects'), entry) as DerivedItem[];
  return items.find((i) => i.id === `project#${project}`) ?? null;
}

function showProject(o: { repoRoot: string; dataDir: string; s: Subject }): string[] {
  const key = thingKey(o.s);
  const project = projectOf(o.dataDir, o.s);
  if (project === null) throw new CannotRun(`no claim is about ${key}`);
  const p = readProject(o.dataDir, project);
  const f = p?.figures ?? {};
  const lines = [
    `project ${project} ${p?.values.mark ?? '-'} members ${f.members ?? '-'} permits ${f.permits ?? '-'}` +
      ` cases ${f.cases ?? '-'} buildings ${f.buildings ?? '-'} homes ${f.homes ?? '-'}`
  ];
  const members = membersOf(o.dataDir, project).map((m) => thingKey(m.about));
  lines.push('Members');
  for (const m of members) lines.push(`  ${m}`);
  const keys = new Set(members);
  const links = linksAbout(o.dataDir, keys);
  lines.push(`Links (${links.length})`);
  for (const l of links) lines.push(linkLine(l));

  // The findings a link rests on (each of them counts), then every finding naming a member.
  const ruling = new Set(
    links.flatMap((l) =>
      l.from.filter((x) => x.startsWith(FINDING)).map((x) => x.slice(FINDING.length))
    )
  );
  const named = new Set(ruling);
  const { findings } = readFindings(o.repoRoot);
  const byId = new Map(findings.map((x) => [x.id, x]));
  for (const x of findings) if (x.records.some((r) => keys.has(thingKey(r)))) named.add(x.id);
  // The committed grouping's standing: the list holds those that do not count; a finding a link
  // rests on counts; when the groups are current every other finding was grouped and counts.
  const standings = new Map(readList(o.dataDir).findings.map((s) => [s.finding, s]));
  const current = readGroupsManifest(o.dataDir).key === keyOf(groupInputs(o.repoRoot, o.dataDir));
  const standingOf = (id: string): Standing | 'counts' | null =>
    standings.get(id) ?? (ruling.has(id) || current ? 'counts' : null);
  lines.push(`Findings (${named.size})`);
  for (const id of [...named].sort(cmp)) {
    const x = byId.get(id);
    if (x) lines.push(...findingLines(x, standingOf(id)));
    else lines.push(`  ${id}  not in reference/findings as it stands`);
  }
  return lines;
}

function showPair(o: { repoRoot: string; dataDir: string; a: Subject; b: Subject }): string[] {
  const [ka, kb] = [thingKey(o.a), thingKey(o.b)].sort(cmp);
  const { input, q } = load(o.repoRoot, o.dataDir);
  for (const k of [ka, kb])
    if (!input.index.things.has(k)) throw new CannotRun(`no claim is about ${k}`);
  const links = linksBetween(o.dataDir, o.a, o.b);
  const lines = [`pair ${ka} ${kb}`, `Links (${links.length})`];
  for (const l of links) lines.push(linkLine(l));
  const state = pairState(input.index, input.stated, ka, kb);
  const hash = stateHash(state, q);
  lines.push('State', JSON.stringify(state, null, 2));
  const j = input.judgments.get(hash) ?? null;
  lines.push(`hash ${hash} ${j ? 'judgment found' : 'no judgment with this hash'}`);
  const pair = input.pairs.find((p) => p.a === ka && p.b === kb);
  if (j) lines.push(answersLine(answersOf(j)));
  if (!pair) {
    lines.push('not a candidate');
    return lines;
  }
  lines.push(`candidate by ${pair.rules.join(', ')}`);
  lines.push(outcomeLine(decide(j ? answersOf(j) : null, input.policy)));
  return lines;
}

/** `show`: a project (of a thing), or a pair. 0 ran, 2 could not run or no claim is about it. */
export function showCommand(o: {
  repoRoot: string;
  dataDir: string;
  args: string[];
  out: (l: string) => void;
  err: (l: string) => void;
}): number {
  try {
    if (o.args.length < 1 || o.args.length > 2) throw new CannotRun(USAGE);
    const subjects = o.args.map((a) => {
      const s = parseThing(a);
      if (!s) throw new CannotRun(`not a thing (permit:, case: or building:): ${a}\n${USAGE}`);
      return s;
    });
    const lines =
      subjects.length === 1
        ? showProject({ repoRoot: o.repoRoot, dataDir: o.dataDir, s: subjects[0] })
        : showPair({ repoRoot: o.repoRoot, dataDir: o.dataDir, a: subjects[0], b: subjects[1] });
    for (const l of lines) o.out(l);
    return 0;
  } catch (e) {
    if (!(e instanceof CannotRun)) throw e;
    o.err(e.message);
    return 2;
  }
}
