import { recordView, type RecordView } from '../group/state';
import { formOf, type FormSides } from '../history/space';
import type { readRecords } from './inputs';

export type Records = ReturnType<typeof readRecords>;
/** A permit as the questions about one floor show it. */
export interface PermitView extends RecordView {
  /** What its form states before and after the work; absent where it states nothing. */
  form?: FormSides[];
}

/**
 * The record whole, with its form. What ties it to other records (a case that names it, the
 * grouping's links) is not in it: a pair so tied would pass on that alone.
 */
export function permitView({ index, things }: Records, key: string): PermitView {
  const form = formOf(things.get(key)!).filter((sides) =>
    Object.values(sides).some((pair: unknown[]) => pair.some((side) => side !== null))
  );
  return { ...recordView(index.things.get(key)!), ...(form.length > 0 ? { form } : {}) };
}
