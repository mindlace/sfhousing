// Whether the items of a version 3 shape are well formed: their kinds and their keys. The numbers
// of a solid are checked where it is written out.
import type { Problems } from '../shape.js';
import { ALONG, AXES, BASES, HIGH, MOST_DEEP, ROOF_KINDS } from './types.js';

export type Fields = Record<string, unknown>;

export const isFields = (v: unknown): v is Fields =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
export const isText = (v: unknown): v is string => typeof v === 'string' && v.trim() !== '';

/** Each kind of item, by the key that makes it one, and the keys that only it has. */
const KINDS: Readonly<Record<string, readonly string[]>> = {
  levels: ['levels', 'curved'],
  box: ['box'],
  bar: ['bar'],
  rim: ['rim'],
  roof: ['roof'],
  group: ['group', 'floors']
};
/** The keys that any item may have. */
const ANY_ITEM = ['name', 'label', 'basis', 'cut', 'on', 'move', 'mirror', 'repeat'];

/** A number, or a text to be read as a sum where it is written out. */
const isNumber = (v: unknown): boolean => Number.isFinite(v) || typeof v === 'string';
const isPoint = (v: unknown, count = 3): boolean =>
  Array.isArray(v) && v.length === count && v.every(isNumber);

function basisProblems({ basis }: Fields, here: Problems): void {
  if (basis !== undefined && !BASES.some((known) => known === basis))
    here.add(`the basis ${JSON.stringify(basis)} is not one of ${BASES.join(', ')}`);
}

function floorsProblems(floors: unknown, here: Problems): void {
  if (!isFields(floors)) {
    here.add('not an object');
    return;
  }
  basisProblems(floors, here);
  if (floors.z !== undefined) {
    here.keys(floors, ['z', 'basis']);
    const { z } = floors;
    if (!Array.isArray(z) || z.length < 2 || !z.every(isNumber))
      here.add('z is not a list of two or more heights');
    return;
  }
  const keys = ['from', 'ground', 'height', 'count'];
  here.keys(floors, [...keys, 'basis']);
  for (const key of keys) if (!isNumber(floors[key])) here.add(`${key} is not a number`);
}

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

const isCorner = (v: unknown): boolean => Number.isInteger(v) && (v as number) >= 0;

/** Whether the body and its corner are there is told where it is written out. */
function onProblems(on: unknown, here: Problems): void {
  if (!isFields(on)) {
    here.add('the on is not an object');
    return;
  }
  const { of, corner, line } = on;
  if ((of === undefined) === (line === undefined)) {
    here.add('the on needs of or line, one of them');
    return;
  }
  here.keys(on, [...(line === undefined ? ['of', 'corner'] : ['line']), 'along', 'z']);
  if (line === undefined) {
    if (!isText(of)) here.add('the of is not a name');
    if (!isCorner(corner)) here.add('the corner is not a whole number of 0 or more');
  } else if (!Array.isArray(line) || line.length !== 2 || !line.every((p) => isPoint(p, 2)))
    here.add('the line is not two points');
  for (const key of ['along', 'z'])
    if (on[key] !== undefined && !isNumber(on[key])) here.add(`the ${key} is not a number`);
}

function mirrorProblems(mirror: unknown, here: Problems): void {
  const lines = isFields(mirror) ? [mirror.x, mirror.y].filter((at) => at !== undefined) : [];
  if (isFields(mirror)) here.keys(mirror, ['x', 'y']);
  if (lines.length !== 1 || !isNumber(lines[0])) here.add('the mirror needs x or y, one number');
}

/** Whether it is a whole number is checked where it is worked out. */
function countProblems({ count }: Fields, here: Problems): void {
  if (!isNumber(count))
    here.add(`the count ${JSON.stringify(count)} is not a whole number of 0 or more`);
}

function repeatProblems(repeat: unknown, here: Problems): void {
  if (!isFields(repeat)) {
    here.add('the repeat is not an object');
    return;
  }
  if (repeat.floors !== undefined) {
    here.keys(repeat, ['floors']);
    const { floors } = repeat;
    if (!Array.isArray(floors) || floors.length !== 2 || !floors.every(isNumber))
      here.add('the repeat by floor needs a first and a last floor');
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

/** What is wrong with its outline is told where it is written out, as of a solid's. */
function rimProblems(rim: unknown, here: Problems): void {
  if (!isFields(rim)) {
    here.add('the rim is not an object');
    return;
  }
  here.keys(rim, ['z', 'outline', 'rect', 'in', 'out', 'sides']);
  const { z, sides } = rim;
  if (!Array.isArray(z) || z.length !== 2 || !z.every(isNumber))
    here.add('z is not two heights, from and to');
  for (const key of ['in', 'out'])
    if (rim[key] !== undefined && !isNumber(rim[key])) here.add(`${key} is not a number`);
  const isPair = (v: unknown): boolean =>
    Array.isArray(v) && v.length === 2 && v.every(isCorner) && v[0] !== v[1];
  if (sides !== undefined && !(Array.isArray(sides) && sides.length && sides.every(isPair)))
    here.add('sides is not a list of pairs of two different corners');
}

/** What each kind of roof has beside the keys of all. */
const ROOFS: Readonly<Record<string, readonly string[]>> = {
  gable: ['along'],
  hip: ['along', 'slope'],
  shed: ['high'],
  vault: ['along', 'steps']
} satisfies Record<(typeof ROOF_KINDS)[number], string[]>;

function roofProblems(roof: unknown, here: Problems): void {
  if (!isFields(roof)) {
    here.add('the roof is not an object');
    return;
  }
  const kind = ROOF_KINDS.find((known) => known === roof.kind);
  if (!kind) {
    here.add(`the kind ${JSON.stringify(roof.kind)} is not one of ${ROOF_KINDS.join(', ')}`);
    return;
  }
  const heights = ['base', 'eave', 'ridge'];
  here.keys(roof, ['kind', 'rect', ...heights, 'eaves', ...ROOFS[kind]]);
  const { rect, eaves } = roof;
  if (!Array.isArray(rect) || rect.length !== 4 || !rect.every(isNumber))
    here.add('the rect is not four numbers');
  for (const key of heights) if (!isNumber(roof[key])) here.add(`${key} is not a number`);
  for (const key of ROOFS[kind]) {
    const known: readonly string[] | null = key === 'along' ? ALONG : key === 'high' ? HIGH : null;
    if (!known) {
      if (!isNumber(roof[key])) here.add(`${key} is not a number`);
    } else if (!known.some((one) => one === roof[key]))
      here.add(`${key} is not one of ${known.join(', ')}`);
  }
  if (eaves === undefined) return;
  if (!isFields(eaves) || !isNumber(eaves.out) || !isNumber(eaves.thick))
    here.add('the eaves need out and thick, two numbers');
  else here.keys(eaves, ['out', 'thick']);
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

/** Problems of the list of items that an item has under the key. */
function innerProblems(
  items: unknown,
  key: 'group' | 'cut',
  path: string[],
  here: Problems,
  problems: Problems
): void {
  if (!Array.isArray(items)) here.add(`the ${key} is not a list`);
  else if (!items.length) here.add(`the ${key} is empty`);
  else listProblems(items, path, problems);
}

/** Problems of one item, told `here`, and of all that is in it. */
function oneProblems(item: Fields, path: string[], here: Problems, problems: Problems): void {
  if (!isText(item.name)) here.add('no name');
  if (item.label !== undefined && !isText(item.label)) here.add('the label is not a text');
  basisProblems(item, here);
  if (item.cut !== undefined) innerProblems(item.cut, 'cut', path, here, problems);
  if (item.on !== undefined) onProblems(item.on, here);
  if (item.move !== undefined) moveProblems(item.move, here);
  if (item.on !== undefined && item.move !== undefined)
    here.add('both on and move: put it in a group for one of them');
  if (item.mirror !== undefined) mirrorProblems(item.mirror, here);
  if (item.repeat !== undefined) repeatProblems(item.repeat, here);

  const all = Object.keys(KINDS);
  const kinds = all.filter((kind) => item[kind] !== undefined);
  const isOne = kinds.length === 1;
  if (!isOne) here.add(`needs one of ${all.slice(0, -1).join(', ')} or ${all.at(-1)}`);
  here.keys(item, [...ANY_ITEM, ...(isOne ? kinds : all).flatMap((kind) => KINDS[kind])]);
  if (!isOne) return;
  if (kinds[0] === 'rim') rimProblems(item.rim, here);
  if (kinds[0] === 'roof') roofProblems(item.roof, here);
  if (kinds[0] !== 'group') return;
  if (item.floors !== undefined) floorsProblems(item.floors, here.at('floors'));
  innerProblems(item.group, 'group', path, here, problems);
}

/** Everything wrong with the form of a version 3 `shape`; none when it can be written out. */
export function itemProblems(shape: unknown, problems: Problems): void {
  if (!isFields(shape) || !Array.isArray(shape.solids) || !shape.solids.length) {
    problems.add('no solids');
    return;
  }
  problems.keys(shape, ['floors', 'solids']);
  if (shape.floors !== undefined) floorsProblems(shape.floors, problems.at('floors'));
  listProblems(shape.solids, [], problems);
}
