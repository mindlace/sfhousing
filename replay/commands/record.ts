import { resolve } from 'node:path';
import type { Io } from '../cli';
import type { ThingKind } from '../lib/form';
import { readRecord } from '../record/read';
import { theRecord } from '../record/sites';

const KINDS: readonly ThingKind[] = ['planning-case', 'building', 'alteration', 'demolition'];

/** Reads the record, keeping it in the shared cache, and prints its things by kind. */
export async function run(args: string[], io: Io): Promise<number> {
  if (args.length > 0) {
    io.err('record takes nothing');
    return 2;
  }
  const repoRoot = resolve(import.meta.dirname, '../..');
  const record = readRecord(repoRoot);
  const counts = new Map<ThingKind, number>();
  for (const project of record.projects)
    for (const { kind } of project.things) counts.set(kind, (counts.get(kind) ?? 0) + 1);
  io.out(`record: ${record.from} to ${record.until}, ${record.projects.length} projects`);
  for (const kind of KINDS) io.out(`${kind}: ${counts.get(kind) ?? 0}`);
  const { jobs, officeApprovals } = theRecord(repoRoot).history;
  io.out(`permits that may add floor or change a use: ${jobs?.length ?? '-'}`);
  io.out(`office approvals: ${officeApprovals?.length ?? '-'}`);
  return 0;
}
