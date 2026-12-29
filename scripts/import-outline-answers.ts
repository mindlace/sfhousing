// `npx tsx scripts/import-outline-answers.ts <look.json> --date <day>`: the readers' answers about
// building outlines into pipeline/outlines/answers.tsv, in place of what it holds. The look's file
// has no hashes of the outlines, so they are made here from the locked raw outlines. Exit 1 when the
// lock has other outlines than the readers saw, 2 when it cannot run. (pipeline/outlines/README.md)
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { fromGeoJson, type MultiPoly } from '../pipeline/geom';
import { writeFileAtomic } from '../pipeline/lib/atomic';
import { sharedCache } from '../pipeline/lib/cache-root';
import { createTableFromRows, openDuck } from '../pipeline/lib/duck';
import { canonicalJson, readLock, type Lock, type LockEntry } from '../pipeline/lib/lock';
import {
  ANSWERS_TSV,
  formatAnswers,
  parseAnswers,
  seenHash,
  type Choice,
  type OutlineAnswer
} from '../pipeline/lib/outlines/answers';
import { loadNormalised, normaliseAll } from '../pipeline/sources/normalise';

const LOCK = path.join(import.meta.dirname, '../pipeline/sources.lock.json');
/** City pieces under this were not part of the question. */
const SMALL_CITY_M2 = 10;

const SOURCES = ['overture-buildings', 'datasf-footprints'] as const;
type OutlineSource = (typeof SOURCES)[number];

/** `entryHash` of each source's lock entry in commit 0636b5e8a, whose outlines the readers saw. */
const SEEN_ENTRIES: Record<OutlineSource, string> = {
  'overture-buildings': 'e1c5ef8d571a798a5ae9aeb9beafbd1dcf25a6e717171a141ea6f1916d3b420b',
  'datasf-footprints': '28509ccf19ccacef11604f6fead7a6feb165d7b5fd3ad49dafb2a412806bbe4d'
};

/** A row of the look's file, its yellow and cyan already read as City and Overture. */
export interface LookRow {
  bids: string[];
  city: string[];
  choice: string;
  better: string;
  sure: string;
  why: string;
  reader: string;
}

export interface LookOutlines {
  overture: ReadonlyMap<string, { shape: MultiPoly }>;
  /** `areaM2` in EPSG:7131. */
  city: ReadonlyMap<string, { shape: MultiPoly; areaM2: number }>;
}

/** The readers' words where Overture has a building, and where only the City has one. */
const CHOICE_OF: Record<string, Choice> = {
  City: 'city',
  Overture: 'overture',
  same: 'same',
  neither: 'neither',
  gone: 'gone',
  unclear: 'unclear'
};
const CITY_ONLY_CHOICE_OF: Record<string, Choice> = {
  missing: 'add',
  misplaced: 'add',
  shed: 'not-add',
  drawn: 'not-add',
  none: 'not-add',
  unclear: 'not-add'
};

function named<T>(from: ReadonlyMap<string, T>, id: string): T & { id: string } {
  const outline = from.get(id);
  if (!outline) throw new Error(`no outline ${id} in the locked sources`);
  return { ...outline, id };
}

/** One row as an answer, less its day. */
export function answerOf(row: LookRow, outlines: LookOutlines): Omit<OutlineAnswer, 'date'> {
  const words = row.bids.length > 0 ? CHOICE_OF : CITY_ONLY_CHOICE_OF;
  if (!Object.hasOwn(words, row.choice))
    throw new Error(`${[...row.bids, ...row.city].join(', ')}: unknown choice "${row.choice}"`);
  const choice = words[row.choice];
  const overture = row.bids.map((id) => named(outlines.overture, id));
  const city = row.city
    .map((id) => named(outlines.city, id))
    .filter((c) => c.areaM2 >= SMALL_CITY_M2);
  return {
    overture: overture.map((o) => o.id).sort(),
    city: city.map((c) => c.id).sort(),
    choice,
    better: choice === 'neither' ? (row.better.toLowerCase() as OutlineAnswer['better']) : '',
    sure: row.sure as OutlineAnswer['sure'],
    reason: row.choice.toLowerCase() === choice ? row.why : `${row.choice}: ${row.why}`,
    reader: row.reader,
    seen: seenHash(overture, city),
    piece: '',
    to: ''
  };
}

export function entryHash(entry: LockEntry): string {
  return createHash('sha256').update(canonicalJson(entry)).digest('hex');
}

/** The outline sources whose lock entry is missing or not the one the readers saw. */
export function changedSources(
  lock: Lock,
  seen: Record<OutlineSource, string> = SEEN_ENTRIES
): OutlineSource[] {
  return SOURCES.filter((id) => {
    const entry = lock.sources.find((s) => s.id === id);
    return !entry || entryHash(entry) !== seen[id];
  });
}

/** The outlines the rows name, from the locked raw files. */
async function outlinesOf(rows: readonly LookRow[], lock: Lock): Promise<LookOutlines> {
  const dir = mkdtempSync(path.join(tmpdir(), 'outline-answers-'));
  const db = await openDuck();
  try {
    await normaliseAll(db, lock, sharedCache().raw, dir, { ids: SOURCES });
    await loadNormalised(db, dir, SOURCES);
    const read = async (table: string, column: string, ids: string[]) => {
      const wanted = [...new Set(ids)].map((id) => [id]);
      await createTableFromRows(db, 'wanted', [['id', 'VARCHAR']], wanted);
      const found = await db.all<{ id: string; shape: string; areaM2: number }>(`
        SELECT id, ST_AsGeoJSON(geom)::VARCHAR AS shape,
          ST_Area(ST_MakeValid(
            ST_Transform(geom, 'EPSG:4326', 'EPSG:7131', always_xy := true))) AS "areaM2"
        FROM (SELECT ${column} AS id, geom FROM ${table}) SEMI JOIN wanted USING (id)`);
      const out = new Map(found.map((f) => [f.id, { ...f, shape: fromGeoJson(f.shape) }]));
      if (out.size !== found.length) throw new Error(`${table}: an id comes twice`);
      return out;
    };
    return {
      overture: await read(
        'src_overture',
        'id',
        rows.flatMap((r) => r.bids)
      ),
      city: await read(
        'src_footprints',
        'sf16_bldgid',
        rows.flatMap((r) => r.city)
      )
    };
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

export async function main(argv: string[]): Promise<number> {
  const [file, flag, date] = argv;
  if (argv.length !== 3 || flag !== '--date') {
    console.error('usage: import-outline-answers.ts <look.json> --date <day>');
    return 2;
  }
  const lock = readLock(LOCK);
  const changed = changedSources(lock);
  if (changed.length > 0) {
    console.error(`the lock has other outlines than the readers saw: ${changed.join(', ')}`);
    return 1;
  }
  const rows = Object.values(JSON.parse(readFileSync(file, 'utf8')) as Record<string, LookRow>);
  const outlines = await outlinesOf(rows, lock);
  const tsv = formatAnswers(rows.map((row) => ({ ...answerOf(row, outlines), date })));
  const counts = new Map<string, number>();
  for (const { choice, better } of parseAnswers(tsv)) {
    const name = better ? `${choice} (${better} the better)` : choice;
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  writeFileAtomic(ANSWERS_TSV.live, tsv);
  for (const [name, n] of counts) console.log(`${name}: ${n}`);
  console.log(`${rows.length} answers`);
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (error: unknown) => {
      console.error(error instanceof Error ? error.message : String(error));
      process.exit(2);
    }
  );
