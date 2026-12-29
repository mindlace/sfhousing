import { strFromU8, unzipSync } from 'fflate';

/** Reads the rows of one sheet of an .xlsx file: named entries only, nothing run. */

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

const decode = (text: string): string =>
  text.replace(/&(#x?[0-9a-fA-F]+|amp|lt|gt|quot|apos);/g, (_, name: string) =>
    name.startsWith('#')
      ? String.fromCodePoint(Number(name[1] === 'x' ? `0${name.slice(1)}` : name.slice(1)))
      : ENTITIES[name]
  );

/** The text of every <t> in a piece of XML, joined: a string may be split into runs. */
const textOf = (xml: string): string =>
  decode([...xml.matchAll(/<t(?:\s[^>]*)?>([^<]*)<\/t>/g)].map((m) => m[1]).join(''));

const attribute = (tag: string, name: string): string | undefined =>
  new RegExp(`\\s${name}="([^"]*)"`).exec(tag)?.[1];

function entries(xlsx: Buffer, names: string[]): Record<string, string> {
  const held = unzipSync(xlsx, { filter: (file) => names.includes(file.name) });
  return Object.fromEntries(Object.entries(held).map(([name, b]) => [name, strFromU8(b)]));
}

/** The entry of the sheet at this place in the workbook. */
function sheetEntry(xlsx: Buffer, sheet: number): string {
  const { 'xl/workbook.xml': book = '', 'xl/_rels/workbook.xml.rels': rels = '' } = entries(xlsx, [
    'xl/workbook.xml',
    'xl/_rels/workbook.xml.rels'
  ]);
  const id = attribute([...book.matchAll(/<sheet\s[^>]*>/g)][sheet]?.[0] ?? '', 'r:id');
  const relation = [...rels.matchAll(/<Relationship\s[^>]*>/g)].find(
    (m) => attribute(m[0], 'Id') === id
  );
  const target = id && relation ? attribute(relation[0], 'Target') : undefined;
  if (!target) throw new Error(`the workbook has no sheet ${sheet}`);
  return target.startsWith('/') ? target.slice(1) : `xl/${target}`;
}

/** 'A' is column 0. */
const columnOf = (reference: string): number =>
  [...reference.replace(/\d+$/, '')].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0) - 1;

export function sheetRows(xlsx: Buffer, sheet = 0): (string | null)[][] {
  const name = sheetEntry(xlsx, sheet);
  const held = entries(xlsx, [name, 'xl/sharedStrings.xml']);
  const strings = [...(held['xl/sharedStrings.xml'] ?? '').matchAll(/<si>([\s\S]*?)<\/si>/g)].map(
    (m) => textOf(m[1])
  );
  const rows: (string | null)[][] = [];
  for (const row of held[name].matchAll(/<row\s([^>]*?)(?:\/>|>([\s\S]*?)<\/row>)/g)) {
    const at = Number(attribute(` ${row[1]}`, 'r')) - 1;
    while (rows.length <= at) rows.push([]);
    const cells = rows[at];
    for (const cell of (row[2] ?? '').matchAll(/<c\s([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const tag = ` ${cell[1]}`;
      const body = cell[2] ?? '';
      const type = attribute(tag, 't');
      const raw = /<v>([^<]*)<\/v>/.exec(body)?.[1];
      let value: string | null = raw === undefined ? null : decode(raw);
      if (type === 's' && raw !== undefined) value = strings[Number(raw)];
      else if (type === 'inlineStr') value = textOf(body);
      const column = columnOf(attribute(tag, 'r')!);
      while (cells.length < column) cells.push(null);
      cells[column] = value;
    }
    while (cells.at(-1) === null) cells.pop();
  }
  return rows;
}
