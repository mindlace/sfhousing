// A worker for the tests: it reads and writes the frames of pipeline/assayer/worker.ts. Each ask's
// kind is added to the file named by its first word, when there is one.
//
// A shape file for it has `frame` and `boxes`, each x0, y0, z0, x1, y1, z1 in that frame, and stands
// on the building of rust/golden/ept-box; it answers every ask about such a file about as the real
// one does. The building `bare` stands where the survey has no point, `two` is a lot with two towers
// and whatever starts with 9 is not there. `joined` has the boxes of the shape before it is cut by
// lot, where they are not `boxes`; `trees` are the places that a review excuses; `shared` and `unread` are answered by a `check` as they are.
//
// A text with any of these has it do so first, in this order, for a `check`, a `score-hold` or a `verdict-write`:
//
//   mark    a file to add this process's id to
//   growMb  how much memory to fill
//   spin    true: keep the processor busy until it is stopped
//   hold    a file to wait for
//   exit    the code to end with, with no answer
//   garble  what to answer that cannot be read, and live on: 'json', 'cut' (JSON that breaks off),
//           'id' (another ask's) or 'closed' (nothing, with the output closed)
//   refuse  what to refuse the ask with
//   trap    true: refuse, and end with 70 when the next ask comes, as after a trap of the mesh library
//
// A `score-stale` ends it with 3 when more files than `exitAbove` are asked about with one that has it.
//
// A `check` of one without boxes is answered with { ok, lines: [its id] } and the bytes 1, 2, 3.
import {
  appendFileSync,
  closeSync,
  existsSync,
  readdirSync,
  readFileSync,
  writeFileSync
} from 'node:fs';
import { join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';

const [, , asksFile] = process.argv;
const filled = [];
let isTrapped = false;

const { request } = JSON.parse(
  readFileSync(join(import.meta.dirname, '../../golden/ept-box/expected.json'), 'utf8')
);
const OWN_FRAME = request.frame;
const TODAY = [-10, -10, 0, 10, 10, 45];
/** Metres past the building's walls that a corner may stand: its lot is its footprint. */
const PAST_M = 2;

class Refused extends Error {
  constructor(message, code) {
    super(message);
    this.code = code;
  }
}

const turn = (angle) => [Math.cos((angle * Math.PI) / 180), Math.sin((angle * Math.PI) / 180)];
function moved([x, y, z], from, to) {
  const [c, s] = turn(from.angle);
  const east = from.origin[0] + c * x - s * y - to.origin[0];
  const north = from.origin[1] + s * x + c * y - to.origin[1];
  const [co, si] = turn(to.angle);
  return [co * east + si * north, co * north - si * east, z];
}

/** A box's corners, three a triangle, wound outward. */
function cornersOf([x0, y0, z0, x1, y1, z1]) {
  const [a, b, c, d] = [
    [x0, y0],
    [x1, y0],
    [x1, y1],
    [x0, y1]
  ];
  const at = ([x, y], z) => [x, y, z];
  const corners = [
    [at(a, z0), at(c, z0), at(b, z0)],
    [at(a, z0), at(d, z0), at(c, z0)],
    [at(a, z1), at(b, z1), at(c, z1)],
    [at(a, z1), at(c, z1), at(d, z1)]
  ];
  for (const [p, q] of [
    [a, b],
    [b, c],
    [c, d],
    [d, a]
  ])
    corners.push([at(p, z0), at(q, z0), at(q, z1)], [at(p, z0), at(q, z1), at(p, z1)]);
  return corners.flat();
}
const meshOf = (boxes, from, to) =>
  boxes.flatMap(cornersOf).flatMap((corner) => moved(corner, from, to));
const bytesOf = (numbers) => Buffer.from(Float64Array.from(numbers).buffer);

const nameOf = (towersDir, bid) =>
  readdirSync(towersDir).find((n) => n === `${bid}.json` || n.endsWith(`_${bid}.json`)) ?? null;

function parsed(name, text) {
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new Refused(`${name}: ${error.message}`, 1);
  }
}

function checked({ name, text }) {
  let file;
  try {
    file = parsed(name, text);
  } catch (error) {
    const lines = [`  FAULT ${error.message}`];
    return [{ ok: false, lines, frame: null, replaces: [], triangles: 0, joined: 0 }];
  }
  if (file.isBroken) {
    const lines = [`${name}:`, '  FAULT a made fault of the form'];
    return [{ ok: false, lines, frame: null, replaces: [], triangles: 0, joined: 0 }];
  }
  if (!file.boxes) return [{ ok: true, lines: [`${process.pid}`] }, Buffer.from([1, 2, 3])];
  const mesh = meshOf(file.boxes, file.frame, file.frame);
  const inOwn = meshOf(file.boxes, file.frame, OWN_FRAME);
  const past = Math.max(...inOwn.map((v, i) => (i % 3 === 2 ? 0 : Math.abs(v) - 10)));
  const isIn = past <= PAST_M + 0.005;
  const gone = (file.replaces ?? []).filter((r) => r.bid === 'gone');
  const lines = [
    `closed, ${mesh.length / 9} triangles of at most 1600`,
    '  note  a made note',
    ...(isIn ? [] : [`  FAULT a box stands ${past.toFixed(2)} m past its lots and footprint`]),
    ...gone.map((r) => `  FAULT made replaces ${r.bid}: no building of that id`),
    isIn ? 'check: ok' : 'check: 1 fault(s)'
  ];
  const isDrawn = isIn || file.isDrawnAnyway;
  const pieces = isDrawn ? mesh : [];
  const joined = isDrawn ? meshOf(file.joined ?? file.boxes, file.frame, file.frame) : [];
  const replaces = (file.replaces ?? []).map((r) => r.bid);
  const answer = {
    ok: isIn && !gone.length,
    lines,
    frame: file.frame,
    replaces,
    triangles: pieces.length / 9,
    joined: joined.length / 9,
    shared: file.shared,
    unread: file.unread
  };
  return [answer, bytesOf([...pieces, ...joined])];
}

function siteOf({ bid, replaces }) {
  if (replaces.includes('gone'))
    throw new Refused(`${bid} replaces gone: no building of that id`, 1);
  const by = bid === 'bare' ? 10000 : 0;
  const footprint = request.footprint.map((ring) => ring.map(([x, y]) => [x + by, y]));
  const { groundM, shift } = request;
  const lots = [{ id: 'L1', rings: footprint }];
  return {
    bid,
    groundM,
    shift,
    shiftDoubted: true,
    origin: OWN_FRAME.origin,
    footprint,
    neighbours: [],
    lots
  };
}

const kinds = {
  find({ towersDir, building }) {
    if (building.startsWith('9')) throw new Refused(`no building or lot ${building}`, 2);
    if (building === 'two')
      throw new Refused(
        `lot two has 2 towers; give the building's id:\n  a  60.0 m\n  b  50.0 m`,
        2
      );
    const bid = building === 'L1' ? 'made' : building;
    const lots = bid === 'nowhere' ? [] : ['L1'];
    return [{ bid, lots, topM: 50, name: nameOf(towersDir, bid) }];
  },
  site: (ask) => [siteOf(ask)],
  check: checked,
  meshes({ name, text, frame, want }) {
    const file = text === null ? undefined : parsed(name, text);
    const made = want.map((which) =>
      which === 'today' ? meshOf([TODAY], OWN_FRAME, frame) : meshOf(file.boxes, file.frame, frame)
    );
    return [{ corners: made.map((mesh) => mesh.length / 3) }, bytesOf(made.flat())];
  },
  'review-hold'({ name, text }) {
    const { outside = [], guesses = [], sources = [] } = parsed(name, text);
    const hashes = { shape: 'aa', outside: 'bb', points: 'cc' };
    return [{ hashes, outside, guesses, sources }];
  },
  'review-drawn': () => [{ line: 'The map draws the model: made' }],
  'review-beside'({ towersDir, name, text, names }) {
    const { frame } = parsed(name, text);
    const made = names.map((beside) => {
      const file = parsed(beside, readFileSync(join(towersDir, beside), 'utf8'));
      return meshOf(file.boxes, file.frame, frame);
    });
    return [{ corners: made.map((mesh) => mesh.length / 3) }, bytesOf(made.flat())];
  },
  'score-hold'({ name, text }) {
    return [{ trees: parsed(name, text).trees ?? [], others: [] }];
  },
  'score-stale'({ towersDir, names }) {
    const [stale, failed] = [[], []];
    for (const name of names.length ? names : readdirSync(towersDir).sort())
      try {
        const file = parsed(name, readFileSync(join(towersDir, name), 'utf8'));
        if (names.length > (file.exitAbove ?? Infinity)) process.exit(3);
        if (file.isGone) failed.push({ name, why: 'the data has no building of that id' });
        else if (!file.comparison) {
          const bid = name.slice(name.indexOf('_') + 1, -'.json'.length);
          stale.push({ name, bid, why: 'not scored' });
        }
      } catch (error) {
        failed.push({ name, why: error.message });
      }
    return [{ stale, failed }];
  },
  'score-write'({ towersDir, name, text, measured, trees, dryRun }) {
    if (readFileSync(join(towersDir, name), 'utf8') !== text)
      throw new Refused(`${name}: changed while it was scored, so nothing is written`, 1);
    const { points, versions } = measured;
    const comparison = { points, trees, ...versions };
    if (!dryRun)
      writeFileSync(join(towersDir, name), JSON.stringify({ ...JSON.parse(text), comparison }));
    return [{ line: `${name}: on ${points} points; draws the model: made` }];
  },
  'verdict-write'({ towersDir, name, text, packet, verdict, by, why, date }) {
    if (readFileSync(join(towersDir, name), 'utf8') !== text)
      throw new Refused(`${name}: changed while it was judged, so nothing is written`, 1);
    const review = { verdict, by, why, date, packet };
    writeFileSync(join(towersDir, name), JSON.stringify({ ...JSON.parse(text), review }));
    return [{ line: `${name}: ${verdict} by ${by}, ${date}` }];
  },
  fold({ towersDir, name, text }) {
    const file = parsed(name, text);
    if (file.folded) throw new Refused(`${name}: is folded already`, 1);
    writeFileSync(join(towersDir, name), JSON.stringify({ ...file, folded: true }));
    const count = file.boxes.length;
    return [{ line: `${name}: ${count} solids, now ${count} entries` }];
  },
  new({ towersDir, bid, draft }) {
    const path = join(towersDir, `L1_${bid}.json`);
    const { angle, topM, bounds } = draft;
    const [x0, y0, x1, y1] = bounds;
    const frame = { crs: 'EPSG:7131', origin: OWN_FRAME.origin, angle };
    writeFileSync(path, JSON.stringify({ frame, boxes: [[x0, y0, 0, x1, y1, topM]] }), {
      flag: 'wx'
    });
    return [{ path }];
  },
  list({ building, json }) {
    if (building !== null) return [{ lines: [`${building}  50.0 m  lots L1  no file`], notes: [] }];
    const lines = json ? ['[]'] : ['0 to model'];
    return [{ lines, notes: ['not read: a made one'] }];
  }
};

function write(message, data = Buffer.alloc(0)) {
  writeJson(JSON.stringify(message), data);
}

function writeJson(text, data) {
  const json = Buffer.from(text);
  const head = Buffer.alloc(8);
  head.writeUInt32LE(json.length, 0);
  head.writeUInt32LE(data.length, 4);
  process.stdout.write(Buffer.concat([head, json, data]));
}

/** What the ask's text has it do; none of a text that is no JSON. */
function doesOf({ kind, text }) {
  if (!['check', 'score-hold', 'verdict-write'].includes(kind)) return {};
  try {
    return JSON.parse(text);
  } catch {
    return {};
  }
}

async function answer({ id, ask }) {
  if (isTrapped) process.exit(70);
  if (asksFile) appendFileSync(asksFile, `${ask.kind}\n`);
  const does = doesOf(ask);
  if (does.mark) appendFileSync(does.mark, `${process.pid}\n`);
  if (does.growMb) filled.push(Buffer.alloc(does.growMb * 1e6, 1));
  // the end is for a test that is killed: nothing else would stop it
  for (const started = Date.now(); does.spin && Date.now() - started < 60_000;);
  while (does.hold && !existsSync(does.hold)) await pause(5);
  if (does.exit !== undefined) process.exit(does.exit);
  const none = Buffer.alloc(0);
  if (does.garble === 'json') return writeJson('out of memory', none);
  if (does.garble === 'cut') return writeJson('{"id":', none);
  if (does.garble === 'closed') return closeSync(1);
  if (does.garble === 'id') id += 1;
  const rssBytes = process.memoryUsage.rss();
  isTrapped = Boolean(does.trap);
  const message = does.trap ? 'the mesh library stopped: unreachable' : does.refuse;
  if (message) return write({ id, refused: { message, code: 1 }, rssBytes });
  try {
    const [given, data] = kinds[ask.kind](ask);
    write({ id, answer: given, rssBytes }, data);
  } catch (error) {
    write({ id, refused: { message: error.message, code: error.code === 2 ? 2 : 1 }, rssBytes });
  }
}

let held = Buffer.alloc(0);
process.stdin.on('data', (part) => {
  held = Buffer.concat([held, part]);
  while (held.length >= 8) {
    const jsonEnd = 8 + held.readUInt32LE(0);
    const end = jsonEnd + held.readUInt32LE(4);
    if (held.length < end) break;
    void answer(JSON.parse(held.toString('utf8', 8, jsonEnd)));
    held = held.subarray(end);
  }
});
// also when it holds: its server has gone
process.stdin.on('end', () => process.exit(0));
