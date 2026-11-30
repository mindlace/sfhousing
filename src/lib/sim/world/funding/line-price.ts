// The price of a funding-line row (building-choice Task 10): its option's construction type,
// stories and homes priced by `optionPrototype` on the price step in force at the cost step its
// size was drawn at (the frame's `choiceStep`, else the dataset date's), never the binning.
import type { ProjectKind } from '$lib/timelapse/types';
import type { PolicyTimeline } from '../policy/frame';
import { sizedPrototype, type PricedPrototype } from '../sized-price';
import type { FundLine } from './columns';

/**
 * The line's price tag of a row of `kind` priced as `proto`: a market row's is `marketTag` (its
 * `priceTag`); an affordable row's is its prototype's cost multiple, `costMultiple ?? 1`, since
 * affordable pricing reads only that (`finance` costPerHome). Rows with one tag are priced alike.
 */
export function rowPriceTag(kind: ProjectKind, proto: PricedPrototype, marketTag: string): string {
  return kind === 'market' ? marketTag : `${proto.costMultiple ?? 1}`;
}

/** Line row `i`'s prototype: its option priced at its own cost step, in its view's choice. */
export function linePrototype(
  timeline: PolicyTimeline,
  line: FundLine,
  i: number
): PricedPrototype {
  const choice = timeline.frameAt(line.viewMonth[i]).view.pre.choice;
  return sizedPrototype(choice, line.btype[i], line.stories[i], line.units[i], line.cstep[i]);
}
