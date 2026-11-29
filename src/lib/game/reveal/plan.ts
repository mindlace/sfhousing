// The reveal's plan: its beats, where each card lands and where focus goes (pure, plus the
// landing loop that is given its steps).
import type { PolicyKind, SimPolicy4 } from '$lib/timeline/policy4';
import { keyOfId } from '../catalogue/rounds';
import type { RewardCard } from '../reward-cards';

/** The reveal's beats, in order: the timeline and the dialog carry the current one as
 *  `data-phase`. */
export const REVEAL_PHASES = ['box', 'deal', 'turn', 'accept', 'land', 'settled'] as const;
export type RevealPhase = (typeof REVEAL_PHASES)[number];

/** Where a card lands: the kind's rows it added, the first being the one landed on. */
export interface LandingTarget {
  kind: PolicyKind;
  policyIds: readonly string[];
}
export interface Landing {
  card: RewardCard;
  target: LandingTarget | null;
}

const KIND_ORDER: readonly PolicyKind[] = ['zoning', 'permitting', 'money'];

/** Ids in `after` and not in `before`, with their kind, in document order. */
export function addedRows(before: SimPolicy4, after: SimPolicy4): Map<string, PolicyKind> {
  const had = new Set<string>();
  for (const kind of KIND_ORDER) for (const p of before.kinds[kind]) had.add(p.id);
  const out = new Map<string, PolicyKind>();
  for (const kind of KIND_ORDER) {
    for (const p of after.kinds[kind]) if (!had.has(p.id)) out.set(p.id, kind);
  }
  return out;
}

/** Landed cards in the timeline's order (kind, then row), then rowless cards in card order. */
export function landingsOf(
  cards: readonly RewardCard[],
  before: SimPolicy4,
  after: SimPolicy4
): Landing[] {
  const rowsOfKey = new Map<string, { kind: PolicyKind; ids: string[]; first: number }>();
  for (const [id, kind] of addedRows(before, after)) {
    const rows = after.kinds[kind];
    const index = rows.findIndex((p) => p.id === id);
    const key = keyOfId(rows[index]);
    if (key === null) continue;
    const entry = rowsOfKey.get(key);
    if (entry === undefined) rowsOfKey.set(key, { kind, ids: [id], first: index });
    else entry.ids.push(id);
  }
  const landed: { landing: Landing; kindIndex: number; first: number }[] = [];
  const rowless: Landing[] = [];
  for (const card of cards) {
    const rows = rowsOfKey.get(card.key);
    if (rows === undefined || rows.kind !== card.kind) {
      rowless.push({ card, target: null });
    } else {
      landed.push({
        landing: { card, target: { kind: rows.kind, policyIds: rows.ids } },
        kindIndex: KIND_ORDER.indexOf(rows.kind),
        first: rows.first
      });
    }
  }
  landed.sort((a, b) => a.kindIndex - b.kindIndex || a.first - b.first);
  return [...landed.map((l) => l.landing), ...rowless];
}

export type FocusTarget =
  | { tag: 'new'; kind: PolicyKind; policyId: string }
  | { tag: 'kind'; kind: PolicyKind }
  | { tag: 'goal' };

/** Where the eye is: from md the last landed New row, below md the first landed kind, with
 *  nothing landed the goal. */
export function focusAfter(landings: readonly Landing[], wide: boolean): FocusTarget {
  const targets = landings.flatMap((l) => (l.target === null ? [] : [l.target]));
  if (targets.length === 0) return { tag: 'goal' };
  if (!wide) return { tag: 'kind', kind: targets[0].kind };
  const last = targets[targets.length - 1];
  return { tag: 'new', kind: last.kind, policyId: last.policyIds[0] };
}

export interface LandingDeps {
  spot(target: LandingTarget): Promise<HTMLElement | null>;
  /** A null `to` fades the card in place. */
  fly(card: RewardCard, to: HTMLElement | null): Promise<void>;
  landed(landing: Landing): Promise<void>;
  skipped(): boolean;
}

/** Each card in turn: spot its row, fly to it, land. Checks for a skip before every step. */
export async function runLanding(
  landings: readonly Landing[],
  deps: LandingDeps
): Promise<'landed' | 'skipped'> {
  for (const landing of landings) {
    let to: HTMLElement | null = null;
    if (landing.target !== null) {
      if (deps.skipped()) return 'skipped';
      to = await deps.spot(landing.target);
    }
    if (deps.skipped()) return 'skipped';
    await deps.fly(landing.card, to);
    if (deps.skipped()) return 'skipped';
    await deps.landed(landing);
  }
  return 'landed';
}
