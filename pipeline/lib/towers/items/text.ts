// Items as the text of a shape file.
import type { Described, Item } from './types.js';

const COLUMNS = 100;

/** The texts one a line between the brackets, which stand at `indent`. */
const lines = ([open, close]: string, texts: readonly string[], indent: string): string =>
  `${open}\n${texts.map((text) => `${indent}  ${text}`).join(',\n')}\n${indent}${close}`;

const listText = (items: readonly Item[], indent: string): string =>
  lines(
    '[]',
    items.map((item) => itemText(item, `${indent}  `)),
    indent
  );

/** The item on one line when it fits there with a comma, otherwise its keys one a line. */
function itemText(item: object, indent: string): string {
  const text = JSON.stringify(item);
  if (indent.length + text.length < COLUMNS) return text;
  const members = Object.entries(item).map(([key, value]) => {
    const written =
      key === 'group' || key === 'cut' ? listText(value, `${indent}  `) : JSON.stringify(value);
    return `${JSON.stringify(key)}: ${written}`;
  });
  return lines('{}', members, indent);
}

/** `shape` as a version 3 file has it, to stand after its key. */
export const describedText = ({ floors, solids }: Described): string =>
  lines(
    '{}',
    [
      ...(floors ? [`"floors": ${itemText(floors, '    ')}`] : []),
      `"solids": ${listText(solids, '    ')}`
    ],
    '  '
  );
