// What `scripts/assay try` says of a building's walls held to what a reader said of its sides. The
// comparison of scripts/assay-walls.ts, which has the form of the file.

/** Two readers of the same points put a line of wall within this of each other (m). */
const SAME_OFF_M = 0.15;

type Said = 'off' | 'one height' | 'right' | 'not told';
interface Face {
  length: number;
  z: [number, number];
}
interface Side {
  bid: string;
  side: string;
  result: string;
  said: Said;
  /** How far off the reader put the line; none on a side that is right, or was only told as off. */
  off?: number;
  /** Whether the reader found the roof's edge where the wall is drawn. */
  edgeIsRight: boolean;
  faces: Face[];
}
/** What a call is, beside the walls and the number of the reader. */
type Kind = 'a wall that was read' | 'another number' | 'another wall';
interface Call extends Face {
  side: string;
  off: number;
  line: string;
}
const OUTCOMES = [
  'called',
  'another number',
  'another wall',
  'under an eave',
  'none',
  'not called'
] as const;
type Outcome = (typeof OUTCOMES)[number];
interface Row {
  side: Side;
  /** What `try` says of the side in its line of sides. */
  number: string;
  calls: { line: string; kind: Kind }[];
  /** The nearest to the reader's of all that is told on the side. */
  outcome: Outcome;
  hasEave: boolean;
}

function saidOf(result: string): Said {
  if (/two or more|^off/.test(result)) return 'off';
  if (result.includes('one height')) return 'one height';
  return /^no narrow|not this/.test(result) ? 'right' : 'not told';
}

/** The reader left out about 1.2 m at a wall's foot and 0.9 m at its top. */
function facesOf(text: string): Face[] {
  if (!text.startsWith('[')) return [];
  const faces = JSON.parse(text) as [number, [[number, number], number[] | null][]][];
  return faces.map(([length, bands]) => ({
    length,
    z: [bands[0][0][0] - 1.2, bands.at(-1)![0][1] + 0.9]
  }));
}

/** The sides of a file of them. */
export function sidesOf(text: string): Side[] {
  const [head, ...lines] = text.trimEnd().split('\n');
  if (!head.split('\t').join().startsWith('building,half,side,try,result,faces'))
    throw new Error('not a file of sides');
  return lines.map((line) => {
    const [bid, , side, , result, faces] = line.split('\t');
    const off = /([+-][\d.]+) m/.exec(result)?.[1];
    return {
      bid,
      side,
      result,
      said: saidOf(result),
      off: off === undefined ? undefined : Number(off),
      edgeIsRight: result.includes('roof edge at the drawn wall'),
      faces: facesOf(faces)
    };
  });
}

function callsOf(answer: string): Call[] {
  const form = /^WALL OFF (\S+) (\S+) m: (\S+) m long, z (\S+) to (\S+);/;
  return answer.split('\n').flatMap((line) => {
    const [, side, off, length, z0, z1] = form.exec(line) ?? [];
    if (!side) return [];
    return [{ side, off: Number(off), length: Number(length), z: [Number(z0), Number(z1)], line }];
  });
}

/**
 * Whether the two are one wall: about as long, and most of the heights the same. The file does not
 * say where on the side a wall was, so of two bays alike one passes for the other.
 */
function isSame(a: Face, b: Face): boolean {
  const common = Math.min(a.z[1], b.z[1]) - Math.max(a.z[0], b.z[0]);
  const longest = Math.max(a.z[1] - a.z[0], b.z[1] - b.z[0]);
  return Math.abs(a.length - b.length) <= Math.max(0.6, 0.1 * b.length) && common > 0.6 * longest;
}

function kindOf(side: Side, call: Call): Kind {
  if (!side.faces.some((face) => isSame(call, face))) return 'another wall';
  const isNear =
    side.off === undefined || Math.abs(call.off - side.off) <= SAME_OFF_M + Number.EPSILON;
  return isNear ? 'a wall that was read' : 'another number';
}

/** What `try` says of a side: a number, one under an eave, or none. */
function numberOf(answer: string, side: string): string {
  const line = answer.split('\n').find((line) => line.startsWith('walls by side')) ?? '';
  const sides = line.slice(line.indexOf('): ') + 3).split(', ');
  return sides.find((of) => of.startsWith(side))?.slice(side.length + 1) ?? 'not measured';
}

/** Each side with what its building's answer tells there. */
export function compared(sides: Side[], answers: Map<string, string>): Row[] {
  return sides.map((side) => {
    const answer = answers.get(side.bid)!;
    const calls = callsOf(answer)
      .filter((call) => call.side === side.side)
      .map((call) => ({ line: call.line, kind: kindOf(side, call) }));
    const number = numberOf(answer, side.side);
    const hasEave = number.endsWith('under an eave');
    const has = (kind: Kind) => calls.some((call) => call.kind === kind);
    const outcome = (): Outcome => {
      if (has('a wall that was read')) return 'called';
      if (has('another number')) return 'another number';
      if (has('another wall')) return 'another wall';
      if (hasEave) return 'under an eave';
      return /^[+-]/.test(number) ? 'not called' : 'none';
    };
    return { side, number, calls, outcome: outcome(), hasEave };
  });
}

function share(part: Row[], all: Row[]): string {
  const percent = all.length ? ` (${Math.round((100 * part.length) / all.length)}%)` : '';
  return `${part.length} of ${all.length}${percent}`;
}

/** The sides on which the two differ, how many sides are what, and the shares. */
export function reportOf(sides: Side[], answers: Map<string, string>): string {
  const rows = compared(sides, answers);
  const said = (...what: Said[]) => rows.filter(({ side }) => what.includes(side.said));
  const has = (row: Row, ...kinds: Kind[]) => row.calls.some(({ kind }) => kinds.includes(kind));
  const isCalled = (row: Row) => row.calls.length > 0;
  const [off, right] = [said('off'), said('right')];

  const list = (title: string, found: Row[]) => [
    `${title}: ${found.length}`,
    ...found.flatMap(({ side, number, calls }) => [
      `  ${side.bid} ${side.side} ${number} | ${side.result}`,
      ...calls.map(({ line, kind }) => `    ${line} (${kind})`)
    ]),
    ''
  ];
  const line = (name: string, cells: (string | number)[]) =>
    name.padEnd(24) + cells.map((cell) => String(cell).padStart(16)).join('');
  const count = (name: string, of: Row[]) =>
    line(
      name,
      OUTCOMES.map((outcome) => of.filter((row) => row.outcome === outcome).length)
    );
  const onRead = said('off', 'right').filter((row) =>
    has(row, 'a wall that was read', 'another number')
  );
  const called = said('off', 'right').filter(isCalled);
  const isOff = (row: Row) => row.side.said === 'off';
  const isStrict = (row: Row) => isOff(row) && has(row, 'a wall that was read');
  return [
    ...list(
      'The reader says right, called on a wall that was read',
      right.filter((row) => has(row, 'a wall that was read'))
    ),
    ...list(
      'The reader says right, called on another wall',
      right.filter((row) => has(row, 'another wall'))
    ),
    ...list(
      'The reader says right, under an eave',
      right.filter((row) => row.hasEave)
    ),
    ...list('The reader says off, and that wall is called', off.filter(isStrict)),
    ...list(
      'The reader says off, called with another number',
      off.filter((row) => row.outcome === 'another number')
    ),
    ...list(
      'The reader says off, called on another wall',
      off.filter((row) => row.outcome === 'another wall')
    ),
    ...list(
      'The reader says off, and nothing is called',
      off.filter((row) => !isCalled(row))
    ),
    `${answers.size} buildings, ${sides.length} sides. The reader's answer, and try's nearest to it:`,
    line('', [...OUTCOMES]),
    count(
      'off',
      off.filter(({ side }) => !side.edgeIsRight)
    ),
    count(
      'off, the edge is right',
      off.filter(({ side }) => side.edgeIsRight)
    ),
    count('off at one height', said('one height')),
    count('right', right),
    count('does not tell', said('not told')),
    '',
    'Of the sides that the reader says are off:',
    `  strictly, that wall called, with its number: ${share(off.filter(isStrict), off)}`,
    `  loosely, anything told on the side, an eave or another wall too: ${share(
      off.filter((row) => isCalled(row) || row.hasEave),
      off
    )}`,
    'Of the sides with a WALL OFF that the reader says are off or right:',
    `  strictly, on a wall that was read: off by the reader, with that number: ${share(
      onRead.filter(isStrict),
      onRead
    )}`,
    `  loosely, on any wall: off by the reader, whatever the wall and the number: ${share(
      called.filter(isOff),
      called
    )}`,
    ''
  ].join('\n');
}
