// The effect audit (A1): which policy effects the model gives, and which of them a verdict says
// are real. Types and stubs for now; the checks come with the unit that owns them.
import type { Offender } from '../money-monotone';
import type { BuildingType } from '../../src/lib/sim/choice/types';
import type { Day } from '../../src/lib/timelapse/time';
import type { KeptFall, ProjectKind } from '../../src/lib/timelapse/types';

export type LotClass =
  'same' | 'retimed' | 'earlier' | 'later' | 'planOnly' | 'comparisonOnly' | 'resized';

export interface EffectRow {
  subject: string;
  horizon: string;
  net: number;
  funded: number;
  affordable: number;
  waiting: number;
  byClass: Record<LotClass, { lots: number; homes: number }>;
  byType: Record<'V' | 'III' | 'I', number>;
}

export type FlagKind =
  'no-effect' | 'below-comparison' | 'money-drop' | 'kept-fall' | 'off-differs';

export interface Flag {
  key: string;
  subject: string;
  kind: FlagKind;
  horizon: string;
  homes: number;
}

export interface Verdict {
  key: string;
  mechanism: string;
  evidence: string;
  tier: 0 | 1 | 2 | 3;
  ruled: string;
  dataset: string;
}

export interface AuditProject {
  id: string;
  first: Day;
  homes: number;
  existing: number;
  stories: number | null;
  type: BuildingType | null;
  kind: ProjectKind;
  funded: boolean;
  construction: Day | null;
  completed: Day | null;
}

export interface AuditRun {
  projects: AuditProject[];
  series: { net: number[]; funded: number[]; affordable: number[]; waiting: number[] };
}

export interface AuditRuns {
  dataset: string;
  asOf: Day;
  comparison: AuditRun;
  subjects: { subject: string; run: AuditRun }[];
  allOff: { subject: string; run: AuditRun }[];
  drops: Offender[];
  keptFalls: KeptFall[];
}

export function auditOf(_runs: AuditRuns): { rows: EffectRow[]; flags: Flag[] } {
  throw new Error('not implemented: auditOf');
}

export function auditExit(_flags: Flag[], _verdicts: readonly Verdict[], _dataset: string): 0 | 1 {
  throw new Error('not implemented: auditExit');
}
