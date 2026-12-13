import { loadInputs } from './build';
import { CannotRun } from './cannot-run';
import { EVENT_KINDS, type EventKind, type Evidence, type SubjectType } from './claim';
import {
  allClaims,
  readEvidenceManifest,
  readManifestOrNull,
  type EvidenceManifest
} from './evidence';
import { evidenceFiles, evidenceInputs, keyOf } from './key';

export interface CoverageRow {
  event: EventKind;
  year: number | null;
  claims: number;
  things: number;
  bySource: Record<string, number>;
  byMeasure: Record<string, number>;
  implausible: number;
}
export interface ImplausibleRow {
  source: string;
  field: string | null;
  rule: string;
  count: number;
  examples: string[];
}
export interface TotalRow {
  definition: string;
  year: number;
  homes: number;
  claims: number;
}

const MAX_EXAMPLES = 3;

interface Cell {
  event: EventKind;
  year: number | null;
  claims: number;
  things: Set<string>;
  bySource: Record<string, number>;
  byMeasure: Record<string, number>;
  implausible: number;
}

const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const bump = (m: Record<string, number>, k: string): void => {
  m[k] = (m[k] ?? 0) + 1;
};

/** Counters over a stream of evidence; holds no claim. */
export class CoverageAccumulator {
  private cells = new Map<string, Cell>();
  private bad = new Map<string, ImplausibleRow>();
  private sums = new Map<string, TotalRow>();

  add(e: Evidence): void {
    const year = e.when ? ('day' in e.when ? Number(e.when.day.slice(0, 4)) : e.when.year) : null;
    const id = `${e.event}|${year}`;
    let cell = this.cells.get(id);
    if (!cell) {
      cell = {
        event: e.event,
        year,
        claims: 0,
        things: new Set(),
        bySource: {},
        byMeasure: {},
        implausible: 0
      };
      this.cells.set(id, cell);
    }
    const source = e.origin === 'source' ? e.row.source : 'derived';
    cell.claims++;
    cell.things.add(`${e.about.type}:${e.about.id}`);
    bump(cell.bySource, source);
    bump(cell.byMeasure, e.origin === 'source' ? e.measure : 'derived');

    if (e.implausible) {
      cell.implausible++;
      const field = e.origin === 'source' ? e.field : null;
      const bid = `${source}|${field ?? ''}|${e.implausible.rule}`;
      let row = this.bad.get(bid);
      if (!row) {
        row = { source, field, rule: e.implausible.rule, count: 0, examples: [] };
        this.bad.set(bid, row);
      }
      row.count++;
      if (row.examples.length < MAX_EXAMPLES) {
        const at = e.origin === 'source' ? (e.row.key ?? e.row.n) : e.id;
        row.examples.push(`${at}: ${e.rawWhen}`);
      }
    }

    const homes = e.figures.homes;
    const definition = e.values.definition;
    if (e.event === 'yearly-total' && homes !== undefined && definition && year !== null) {
      const tid = `${definition}|${year}`;
      const t = this.sums.get(tid) ?? { definition, year, homes: 0, claims: 0 };
      t.homes += homes;
      t.claims++;
      this.sums.set(tid, t);
    }
  }

  rows(): CoverageRow[] {
    return [...this.cells.values()]
      .sort(
        (a, b) =>
          EVENT_KINDS.indexOf(a.event) - EVENT_KINDS.indexOf(b.event) ||
          (a.year ?? Infinity) - (b.year ?? Infinity)
      )
      .map(({ things, ...rest }) => ({ ...rest, things: things.size }));
  }

  implausible(): ImplausibleRow[] {
    return [...this.bad.values()].sort(
      (a, b) => cmp(a.source, b.source) || cmp(a.field ?? '', b.field ?? '') || cmp(a.rule, b.rule)
    );
  }

  totals(): TotalRow[] {
    return [...this.sums.values()].sort(
      (a, b) => cmp(a.definition, b.definition) || a.year - b.year
    );
  }
}

const pairs = (m: Record<string, number>): string =>
  Object.entries(m)
    .sort(([a], [b]) => cmp(a, b))
    .map(([k, n]) => `${k}=${n}`)
    .join(' ');
const skippedText = (m: Record<string, number>): string => {
  const t = pairs(m);
  return t ? ` skipped ${t}` : '';
};
const yearText = (y: number | null): string => (y === null ? 'undated' : String(y));
const table = (head: string[], body: string[][]): string[] => [
  `| ${head.join(' | ')} |`,
  `| ${head.map(() => '---').join(' | ')} |`,
  ...body.map((r) => `| ${r.join(' | ')} |`)
];

export function formatCoverage(
  c: {
    key: string;
    manifest: EvidenceManifest;
    rows: CoverageRow[];
    implausible: ImplausibleRow[];
    totals: TotalRow[];
  },
  o: { markdown: boolean }
): string {
  const out: string[] = [];
  const total = c.manifest.sources.reduce((n, s) => n + s.claims, 0);
  if (o.markdown) {
    out.push(`## Evidence ${c.key}`, '', `${total} claims.`, '');
    out.push(
      ...table(
        ['source', 'rows', 'claims', 'skipped'],
        c.manifest.sources.map((s) => [
          s.id,
          String(s.rows),
          String(s.claims),
          pairs(s.skipped) || 'none'
        ])
      )
    );
    out.push('', '## Claims and things by event and year', '');
    out.push(
      ...table(
        ['event', 'year', 'claims', 'things', 'implausible', 'by source', 'by measure'],
        c.rows.map((r) => [
          r.event,
          yearText(r.year),
          String(r.claims),
          String(r.things),
          String(r.implausible),
          pairs(r.bySource),
          pairs(r.byMeasure)
        ])
      )
    );
    out.push('', '## Yearly totals by definition', '');
    out.push(
      ...table(
        ['definition', 'year', 'homes', 'claims'],
        c.totals.map((t) => [t.definition, String(t.year), String(t.homes), String(t.claims)])
      )
    );
    out.push('', '## Days that cannot be right', '');
    out.push(
      ...table(
        ['source', 'field', 'rule', 'count', 'examples'],
        c.implausible.map((i) => [
          i.source,
          i.field ?? '',
          i.rule,
          String(i.count),
          i.examples.join('; ')
        ])
      )
    );
    return out.join('\n');
  }
  out.push(`evidence ${c.key} claims ${total}`);
  for (const s of c.manifest.sources) {
    out.push(`${s.id} rows ${s.rows} claims ${s.claims}${skippedText(s.skipped)}`);
  }
  out.push('', 'claims and things by event and year');
  for (const r of c.rows) {
    out.push(
      `${r.event} ${yearText(r.year)} claims ${r.claims} things ${r.things} implausible ${r.implausible} sources ${pairs(r.bySource)} measures ${pairs(r.byMeasure)}`
    );
  }
  out.push('', 'yearly totals by definition');
  for (const t of c.totals)
    out.push(`${t.definition} ${t.year} homes ${t.homes} claims ${t.claims}`);
  out.push('', 'days that cannot be right');
  for (const i of c.implausible) {
    out.push(
      `${i.source} ${i.field ?? '-'} ${i.rule} count ${i.count} examples ${i.examples.join('; ')}`
    );
  }
  return out.join('\n');
}

interface Io {
  out: (l: string) => void;
  err: (l: string) => void;
}

/** Runs a command body, turning CannotRun into its message and exit 2. */
function guarded(o: Io, body: () => number): number {
  try {
    return body();
  } catch (e) {
    if (!(e instanceof CannotRun)) throw e;
    o.err(e.message);
    return 2;
  }
}

/** Reads the committed evidence back and prints what it covers: 0 ran, 2 could not run. */
export async function coverageCommand(o: Io & { dataDir: string; markdown: boolean }) {
  return guarded(o, () => {
    const manifest = readEvidenceManifest(o.dataDir);
    const acc = new CoverageAccumulator();
    for (const e of allClaims(o.dataDir)) acc.add(e);
    o.out(
      formatCoverage(
        {
          key: manifest.key,
          manifest,
          rows: acc.rows(),
          implausible: acc.implausible(),
          totals: acc.totals()
        },
        { markdown: o.markdown }
      )
    );
    return 0;
  });
}

const SUBJECT_TYPES: readonly SubjectType[] = [
  'permit',
  'case',
  'building',
  'lot',
  'city',
  'project'
];
/** Claims `claims --find` prints at most. */
export const FIND_LIMIT = 200;

/**
 * `claims <type:id>`: every committed claim about the subject or linking to it; `claims --find
 * <text>`: the first FIND_LIMIT claims one of whose values holds the text, case ignored. Each is
 * one JSON line, sorted by id. 0 ran, 2 could not run (no evidence, a subject it cannot read).
 */
export function claimsCommand(o: Io & { dataDir: string; subject?: string; find?: string }) {
  return guarded(o, () => {
    let keep: (e: Evidence) => boolean;
    let limit = Infinity;
    if (o.subject !== undefined) {
      const at = o.subject.indexOf(':');
      const type = o.subject.slice(0, at) as SubjectType;
      const id = o.subject.slice(at + 1);
      if (at < 0 || !SUBJECT_TYPES.includes(type) || id === '') {
        throw new CannotRun(
          `cannot read the subject ${o.subject}: write <type>:<id>, type one of ${SUBJECT_TYPES.join(', ')}`
        );
      }
      keep = (e) =>
        (e.about.type === type && e.about.id === id) ||
        (e.link !== null && e.link.type === type && e.link.id === id);
    } else if (o.find !== undefined && o.find !== '') {
      const text = o.find.toLowerCase();
      keep = (e) => Object.values(e.values).some((v) => v.toLowerCase().includes(text));
      limit = FIND_LIMIT;
    } else {
      throw new CannotRun('usage: claims <type:id> | claims --find <text>');
    }
    const found: Evidence[] = [];
    for (const e of allClaims(o.dataDir)) {
      if (!keep(e)) continue;
      found.push(e);
      if (found.length >= limit) break;
    }
    found.sort((a, b) => cmp(a.id, b.id));
    for (const e of found) o.out(JSON.stringify(e));
    return 0;
  });
}

/**
 * `key`: `evidence <key> current|stale|absent`, the tree's key against the committed manifest's;
 * `key --files evidence`: the files the evidence key covers, one a line.
 */
export function keyCommand(o: Io & { repoRoot: string; dataDir: string; files: boolean }) {
  return guarded(o, () => {
    const inputs = loadInputs(o.repoRoot);
    if (o.files) {
      for (const f of evidenceFiles(o.repoRoot, inputs.catalogue)) o.out(f);
      return 0;
    }
    const key = keyOf(evidenceInputs(o.repoRoot, inputs));
    const m = readManifestOrNull(o.dataDir);
    o.out(`evidence ${key} ${!m ? 'absent' : m.key === key ? 'current' : 'stale'}`);
    return 0;
  });
}
