// money-system E2: the document's round setting applied to a run's input, after the world setting.
// The money track reads the setting from `finance.roundSetting` and from nowhere else.
import { LeverFormatError } from '$lib/sim/levers/types';
import type { SimInput } from './types';

/** Applied inputs by base input and setting id: one object per pair, so input-keyed caches hold. */
const memo = new WeakMap<SimInput, Map<string, SimInput>>();

/**
 * The input with the round setting `rounds` in force. `rounds` undefined, or the setting the input
 * already holds, returns `input` itself (its `finance.roundSetting` is the dataset's default,
 * `buildSimInput`). A string where the input has no rounds model, or one its model does not list,
 * throws `LeverFormatError` rooted at `rounds`. Otherwise a shallow copy with
 * `finance.roundSetting = rounds`, memoised by input and setting; `input` is never changed.
 */
export function applyRoundSetting(input: SimInput, rounds: string | undefined): SimInput {
  if (rounds === undefined) return input;
  const fin = input.finance;
  const model = fin?.rounds;
  if (fin === undefined || model === undefined) {
    throw new LeverFormatError('rounds', `no round settings in this data (got ${rounds})`);
  }
  if (!model.settings.list.some((s) => s.id === rounds)) {
    const ids = model.settings.list.map((s) => s.id).join(', ');
    throw new LeverFormatError('rounds', `no round setting ${rounds} (have ${ids})`);
  }
  if (fin.roundSetting === rounds) return input;
  let byId = memo.get(input);
  if (byId === undefined) {
    byId = new Map();
    memo.set(input, byId);
  }
  let out = byId.get(rounds);
  if (out === undefined) {
    out = { ...input, finance: { ...fin, roundSetting: rounds } };
    byId.set(rounds, out);
  }
  return out;
}
