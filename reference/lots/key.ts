import type { Lock } from '../../pipeline/lib/lock';
import { CannotRun } from '../lib/cannot-run';
import { closure } from '../lib/imports';
import { hashFiles, type FileHash } from '../lib/key';

/** The files whose imports make up the lots step: the run and what it reads. */
export const LOTS_ENTRIES = ['reference/lots/run.ts'];
/** The City's lot file: the rows of every lot, and the outlines of today's. */
export const LOT_SOURCES = { rows: 'datasf-parcel-attrs', outlines: 'datasf-parcels' } as const;

export interface LotsInputs {
  step: 'lots';
  /** The committed evidence manifest's key. */
  evidence: string;
  sources: { id: string; files: string[] }[];
  files: FileHash[];
}

/** The key's inputs: the evidence's key, the two lot sources' locked sha256s, and the code. */
export function lotsInputs(repoRoot: string, evidenceKey: string, buildLock: Lock): LotsInputs {
  const sources = Object.values(LOT_SOURCES)
    .map((id) => {
      const entry = buildLock.sources.find((s) => s.id === id);
      if (!entry)
        throw new CannotRun(`${id}: not in the build lock; run npm run pipeline -- fetch`);
      return { id, files: entry.files.map((f) => f.sha256) };
    })
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return {
    step: 'lots',
    evidence: evidenceKey,
    sources,
    files: hashFiles(repoRoot, closure(repoRoot, LOTS_ENTRIES))
  };
}
