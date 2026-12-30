/** What the sizes are made from, and the key of it. */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { projectsDir, thingsDir } from '../history/store';
import { HAND_READ_SPACE_PATH } from '../history/space';
import { CannotRun } from '../lib/cannot-run';
import { evidenceDir } from '../lib/evidence';
import { closure } from '../lib/imports';
import { hashFiles, keyOf, type FileHash } from '../lib/key';
import { readJson, type FileEntry } from '../lib/store';
import { handReadPath } from './known';
import type { QuestionName } from './question';
import { QUESTIONS } from './all-questions';

export const SIZES_ENTRIES = ['reference/sizes/step.ts'];
export const SIZES_MANIFEST = 'manifest.json';
export const sizesDir = (dataDir: string): string => join(dataDir, 'sizes');

export interface SizesInputs {
  step: 'sizes';
  form: 1;
  /** The keys of the manifests of the evidence and the lots, which are read beside the history. */
  evidence: string;
  lots: string;
  /** The keys of the history's two manifests. */
  history: { things: string; projects: string };
  /** keyOf of the files of the rolls and the shapes, and the hash of the energy reports. */
  extract: string;
  energy: string;
  /** keyOf of the files of each question's answers. */
  answers: Record<QuestionName, string>;
  /** The code, the questions' rules and hand-read sets, and the hand sizes and pairs. */
  files: FileHash[];
}

/** What is read by hand: a file that is absent decides nothing and is left out. */
const HAND_PATHS = [
  'reference/hand/sizes.json',
  'reference/hand/same-floor.json',
  HAND_READ_SPACE_PATH,
  ...QUESTIONS.map(handReadPath)
];

const keyIn = (dir: string): string =>
  readJson<{ key: string }>(join(dir, 'manifest.json'))?.key ?? 'none';
const hashOf = (path: string): string =>
  existsSync(path) ? createHash('sha256').update(readFileSync(path)).digest('hex') : 'none';

/** Every part that is absent is 'none'. */
export function sizesInputs(repoRoot: string, dataDir: string): SizesInputs {
  const extract = readJson<Record<'rolls' | 'shapes', { files: FileEntry[] }>>(
    join(sizesDir(dataDir), 'extract.json')
  );
  const answersOf = (name: QuestionName): string => {
    const path = join(dataDir, 'sizes-answers', name, 'manifest.json');
    const manifest = readJson<{ files: FileEntry[] }>(path);
    return manifest ? keyOf(manifest.files) : 'none';
  };
  return {
    step: 'sizes',
    form: 1,
    evidence: keyIn(evidenceDir(dataDir)),
    lots: keyIn(join(dataDir, 'lots')),
    history: { things: keyIn(thingsDir(dataDir)), projects: keyIn(projectsDir(dataDir)) },
    extract: extract ? keyOf([extract.rolls.files, extract.shapes.files]) : 'none',
    energy: hashOf(join(sizesDir(dataDir), 'energy.json')),
    answers: Object.fromEntries(
      QUESTIONS.map(({ name }) => [name, answersOf(name)])
    ) as SizesInputs['answers'],
    files: hashFiles(repoRoot, [
      ...closure(repoRoot, SIZES_ENTRIES),
      ...QUESTIONS.map(({ table }) => `reference/rules/sizes-${table}.json`),
      ...HAND_PATHS.filter((path) => existsSync(join(repoRoot, path)))
    ])
  };
}

/** `key`'s line of the sizes (`sizes <key> current|stale|absent`), or the files its key covers. */
export function sizesKeyCommand(o: {
  repoRoot: string;
  dataDir: string;
  files: boolean;
  out: (l: string) => void;
  err: (l: string) => void;
}): number {
  try {
    const inputs = sizesInputs(o.repoRoot, o.dataDir);
    if (o.files) {
      for (const { path } of inputs.files) o.out(path);
      return 0;
    }
    const [key, committed] = [keyOf(inputs), keyIn(sizesDir(o.dataDir))];
    o.out(
      `sizes ${key} ${committed === 'none' ? 'absent' : committed === key ? 'current' : 'stale'}`
    );
    return 0;
  } catch (e) {
    if (!(e instanceof CannotRun)) throw e;
    o.err(e.message);
    return 2;
  }
}
