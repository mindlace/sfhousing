/** `sizes show`: one size, with what each source gave of it and why it was used or passed over. */
import { buildingInputs, repeatsOf, totalOf } from './buildings';
import { readDemolitions } from './demolitions';
import type { Amount, ByUse, RollRun } from './form';
import { idOf, keyOf, type Parts, type Told } from './job-work';
import { readJobs } from './jobs';
import type { Looked } from './looked';
import { flagText, lookedAtText, noneText, notCountedText, sourceText, whyText } from './plain';
import type { Sizes } from './read';
import type { AllSources } from './step';

const feet = (n: number): string => Math.round(n).toLocaleString('en-US');
export const amountText = (a: Amount): string =>
  `${feet(a.squareFeet)} (${feet(a.low)} to ${feet(a.high)}), ${a.mark}, ` +
  `${sourceText[a.source]}${a.basis ? `: ${sourceText[a.basis]}` : ''}`;
const usesText = (of: Partial<Record<string, number>>): string =>
  Object.entries(of)
    .map(([use, n]) => `${use} ${feet(n!)}`)
    .join(', ') || 'nothing';
const sizesText = (of: ByUse): string =>
  Object.entries(of)
    .map(([use, a]) => `${use} ${amountText(a)}`)
    .join('; ') || 'nothing';
const partsText = (parts: Parts): string =>
  usesText(Object.fromEntries([...parts].map(([use, p]) => [use, p.squareFeet])));
const toldText = ({ added, removed, moved }: Told): string =>
  `added ${partsText(added)}; removed ${partsText(removed)}; moved ` +
  (moved.map((m) => `${m.before} to ${m.after} ${feet(m.squareFeet)}`).join(', ') || 'nothing');
const runText = (r: RollRun): string =>
  `${r.lot} ${r.first}-${r.last}: ${feet(r.floor)}, built ${r.built}`;

function givesText(gives: Looked['gives']): string {
  if (gives === null) return 'nothing';
  if ('squareFeet' in gives) return feet(gives.squareFeet);
  if ('byUse' in gives) return usesText(gives.byUse);
  if ('runs' in gives) return gives.runs.map(runText).join('; ');
  if ('told' in gives) return toldText(gives.told);
  return `the question says ${gives.said}`;
}
const READ_BY_HAND = 'read by hand, over what the sources give:';
const IS_GARAGE = 'a garage by its form: what the sources give is its parking';
const lookedLines = (looked: Looked[]): string[] => [
  'considered, in order:',
  ...looked.map(({ source, gives, why, after }) => {
    const reason = after ? `it comes after ${sourceText[after]}` : whyText[why];
    return `  ${lookedAtText[source]}: ${givesText(gives)} - ${reason}`;
  })
];

/** The lines of one size; null where the thing has none in the sizes. */
export function linesOfSize(key: string, sizes: Sizes, from: AllSources): string[] | null {
  const lines: string[] = [];
  const thing = sizes.things.get(key);
  if (thing) {
    const { total, byUse, parking, sameAs, none, flags, side } = thing;
    const { state, kind } = from.things.history.things.get(key)!.thing.values;
    lines.push(`${key}: ${kind}, ${state}, ${side} the work`);
    if (sameAs) return [...lines, `the floor is counted as ${sameAs}`];
    lines.push(`total: ${total ? amountText(total) : `none: ${noneText[none!]}`}`);
    for (const [use, a] of Object.entries(byUse)) lines.push(`  ${use} ${amountText(a)}`);
    if (parking) lines.push(`parking, in no total: ${amountText(parking)}`);
    for (const flag of flags) lines.push(`flag ${flag}: ${flagText[flag]}`);
    if (total?.source === 'by-hand') lines.push(READ_BY_HAND);
    if (total?.source === 'form') lines.push(IS_GARAGE);
    const { things: own } = from;
    if (side === 'before') {
      const read = readDemolitions(own, sizes.spreads).find((d) => d.size.thing === key)!;
      return [...lines, ...lookedLines(read.looked)];
    }
    const inputs = buildingInputs(own, sizes.spreads, repeatsOf(own.history.things, own.repeated));
    return [...lines, ...lookedLines(totalOf(inputs.get(key)!, sizes.spreads).looked)];
  }
  const job = sizes.jobs.find((j) => j.permits.some((id) => keyOf(id) === key));
  if (!job) return null;
  lines.push(`${key}: a job of ${job.permits.join(' ')}, counted ${job.id}, ${job.state}`);
  if (job.notCounted) lines.push(`in no total: ${notCountedText[job.notCounted]}`);
  if (job.none) lines.push(`no size: ${noneText[job.none]}`);
  lines.push(`added: ${sizesText(job.added)}`, `removed: ${sizesText(job.removed)}`);
  for (const m of job.moved)
    lines.push(
      `moved ${m.from} to ${m.to}: ${m.amount ? amountText(m.amount) : `none: ${noneText[m.none!]}`}`
    );
  for (const flag of job.flags) lines.push(`flag ${flag}: ${flagText[flag]}`);
  const own = [...Object.values(job.added), ...Object.values(job.removed)];
  if ([...own, ...job.moved.map((m) => m.amount)].some((a) => a?.source === 'by-hand'))
    lines.push(READ_BY_HAND);
  const read = readJobs(from.jobs, sizes.spreads).find((j) => j.size.permits.includes(idOf(key)));
  return [...lines, ...lookedLines(read?.looked ?? [])];
}
