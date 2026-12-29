// Whether the items of a version 3 shape are well formed: their kinds and their keys. The numbers
// of a solid are checked where it is written out.
import type { Problems } from '../shape.js';
import { AXES, BASES, MOST_DEEP } from './types.js';

export type Fields = Record<string, unknown>;

export const isFields = (v: unknown): v is Fields =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
export const isText = (v: unknown): v is string => typeof v === 'string' && v.trim() !== '';

/** Each kind of item, by the key that makes it one, and the keys that only it has. */
const KINDS: Readonly<Record<string, readonly string[]>> = {
  levels: ['levels', 'curved'],
  box: ['box'],
  bar: ['bar'],
  group: ['group']
};
/** The keys that any item may have. */
const ANY_ITEM = ['name', 'label', 'basis', 'move', 'mirror', 'repeat'];

const isNumber = (v: unknown): v is number => Number.isFinite(v);
const isPoint = (v: unknown): boolean => Array.isArray(v) && v.length === 3 && v.every(isNumber);

function moveProblems(move: unknown, here: Problems): void {
  if (!isFields(move)) {
    here.add('the move is not an object');
    return;
  }
  here.keys(move, ['by', 'turn']);
  const { by, turn } = move;
  if (by === undefined && turn === undefined) here.add('the move needs by or turn');
  if (by !== undefined && !isPoint(by)) here.add('the move by is not three numbers');
  if (turn !== undefined && !isNumber(turn)) here.add('the turn is not a number');
}

function mirrorProblems(mirror: unknown, here: Problems): void {
  const lines = isFields(mirror) ? [mirror.x, mirror.y].filter((at) => at !== undefined) : [];
  if (isFields(mirror)) here.keys(mirror, ['x', 'y']);
  if (lines.length !== 1 || !isNumber(lines[0])) here.add('the mirror needs x or y, one number');
}

function countProblems({ count }: Fields, here: Problems): void {
  if (!Number.isInteger(count) || (count as number) < 0)
    here.add(`the count ${JSON.stringify(count)} is not a whole number of 0 or more`);
}

function repeatProblems(repeat: unknown, here: Problems): void {
  if (!isFields(repeat)) {
    here.add('the repeat is not an object');
    return;
  }
  if (repeat.step !== undefined || repeat.count !== undefined) {
    here.keys(repeat, ['step', 'count']);
    if (!isPoint(repeat.step)) here.add('the step of a line is not three numbers');
    countProblems(repeat, here);
    return;
  }
  here.keys(repeat, AXES);
  const along = AXES.filter((axis) => repeat[axis] !== undefined);
  if (!along.length) here.add('the repeat needs x, y or z, or a step and a count');
  for (const axis of along) {
    const places = repeat[axis];
    if (isFields(places)) {
      here.keys(places, ['step', 'count']);
      if (!isNumber(places.step)) here.add('the step is not a number');
      countProblems(places, here);
    } else if (!Array.isArray(places) || !places.length || !places.every(isNumber))
      here.add(`the repeat along ${axis} is neither a list of numbers nor a step and a count`);
  }
}

/** Problems of the items of one list, `inside` the items of these names. */
function listProblems(items: readonly unknown[], inside: string[], problems: Problems): void {
  items.forEach((item, i) => {
    const name = isFields(item) && isText(item.name) ? item.name : `item ${i + 1}`;
    const path = [...inside, name];
    const here = problems.at(path.join(' / '));
    if (path.length > MOST_DEEP) here.add(`nested ${path.length} deep, ${MOST_DEEP} at most`);
    else if (isFields(item)) oneProblems(item, path, here, problems);
    else here.add('not an object');
  });
}

/** Problems of one item, told `here`, and of all that is in it. */
function oneProblems(item: Fields, path: string[], here: Problems, problems: Problems): void {
  if (!isText(item.name)) here.add('no name');
  if (item.label !== undefined && !isText(item.label)) here.add('the label is not a text');
  if (item.basis !== undefined && !BASES.some((basis) => basis === item.basis))
    here.add(`the basis ${JSON.stringify(item.basis)} is not one of ${BASES.join(', ')}`);
  if (item.move !== undefined) moveProblems(item.move, here);
  if (item.mirror !== undefined) mirrorProblems(item.mirror, here);
  if (item.repeat !== undefined) repeatProblems(item.repeat, here);

  const all = Object.keys(KINDS);
  const kinds = all.filter((kind) => item[kind] !== undefined);
  const isOne = kinds.length === 1;
  if (!isOne) here.add(`needs one of ${all.slice(0, -1).join(', ')} or ${all.at(-1)}`);
  here.keys(item, [...ANY_ITEM, ...(isOne ? kinds : all).flatMap((kind) => KINDS[kind])]);
  if (!isOne || kinds[0] !== 'group') return;
  if (!Array.isArray(item.group)) here.add('the group is not a list');
  else if (!item.group.length) here.add('the group is empty');
  else listProblems(item.group, path, problems);
}

/** Everything wrong with the form of a version 3 `shape`; none when it can be written out. */
export function itemProblems(shape: unknown, problems: Problems): void {
  if (!isFields(shape) || !Array.isArray(shape.solids) || !shape.solids.length) {
    problems.add('no solids');
    return;
  }
  problems.keys(shape, ['solids']);
  listProblems(shape.solids, [], problems);
}
