import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, join } from 'node:path';
import type { StrategyRun } from '../judge/run';
import type { JudgedFile } from './judged';
import { CannotRun } from '../lib/cannot-run';
import type { Massing } from '../geom/massing';
import type { Lot, Population } from '../population/types';
import { pairView, silhouetteSvg } from './draw';
import {
  CHOICES,
  massingDigest,
  pairForms,
  selectPairs,
  type BandPlan,
  type Choice,
  type Pair,
  type Pick,
  type PicksFile
} from './select';

/** A pair's lot and its two forms, as the judge measures them. */
export interface PairForm {
  lot: Lot;
  real: Massing;
  simulated: Massing;
}

export interface PairsState {
  file: string;
  /** The pair's forms, or null when it has none here. */
  formsOf: (pair: Pair) => PairForm | null;
  neighbourhoodOf: (lotId: string) => string;
}

/** The forms of a set's pairs read from the population and runs; null when a pair has none. */
export function formsFromRuns(pop: Population, runs: StrategyRun[]): PairsState['formsOf'] {
  return (pair) => {
    try {
      return pairForms(pair, pop, runs);
    } catch {
      return null;
    }
  };
}

/** The forms of a set's pairs as its judged file keeps them: no runs or population needed. */
export function formsFromJudged(judged: JudgedFile): PairsState['formsOf'] {
  const byPair = new Map(judged.pairs.map((kept) => [kept.pair, kept]));
  return (pair) => byPair.get(pair.id) ?? null;
}

export const neighbourhoodsFromPopulation =
  (pop: Population): PairsState['neighbourhoodOf'] =>
  (lotId) =>
    pop.buildings.find((b) => b.id === lotId)?.lot.neighbourhood ?? '';

export const neighbourhoodsFromJudged =
  (judged: JudgedFile, picks: PicksFile): PairsState['neighbourhoodOf'] =>
  (lotId) => {
    const pair = picks.pairs.find((p) => p.lotId === lotId);
    return judged.pairs.find((kept) => kept.pair === pair?.id)?.lot.neighbourhood ?? '';
  };

export interface PairsRequest {
  method: string;
  url: string;
  body: string;
}

export interface PairsResponse {
  status: number;
  headers: Record<string, string>;
  body: string;
}

/** Where a new set of picks goes: `<made>-<source>.json`, or `<made>-<n>-<source>.json` beside one. */
export function newPicksPath(dir: string, made: string, source = 'building-boxes'): string {
  let path = join(dir, `${made}-${source}.json`);
  for (let n = 2; existsSync(path); n++) path = join(dir, `${made}-${n}-${source}.json`);
  return path;
}

export function readPicks(file: string): PicksFile {
  const picks = JSON.parse(readFileSync(file, 'utf8')) as PicksFile;
  if (!Array.isArray(picks.pairs) || !Array.isArray(picks.picks) || typeof picks.run !== 'string')
    throw new CannotRun('the picks file is not a set of blind picks');
  return picks;
}

/** Through a temp file and a rename, so a pick is never half written. */
export function writePicks(file: string, picks: PicksFile): void {
  mkdirSync(dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.tmp`;
  writeFileSync(temp, JSON.stringify(picks, null, 2) + '\n');
  renameSync(temp, file);
}

/** Whether a pair's two forms are no longer the ones its digests were made from. */
function pairChanged(pair: Pair, pop: Population, runs: StrategyRun[]): boolean {
  let digests: string[];
  try {
    const forms = pairForms(pair, pop, runs);
    digests = [massingDigest(forms.real), massingDigest(forms.simulated)];
  } catch {
    digests = [];
  }
  return digests[0] !== pair.realDigest || digests[1] !== pair.simulatedDigest;
}

/** The strategies with pairs whose buildings have changed, and how many of how many pairs. */
export function staleStrategies(
  picks: PicksFile,
  pop: Population,
  runs: StrategyRun[]
): { strategy: string; stale: number; of: number }[] {
  const byStrategy = new Map<string, { stale: number; of: number }>();
  for (const pair of picks.pairs) {
    const entry = byStrategy.get(pair.strategy) ?? { stale: 0, of: 0 };
    entry.of++;
    if (pairChanged(pair, pop, runs)) entry.stale++;
    byStrategy.set(pair.strategy, entry);
  }
  return [...byStrategy]
    .filter(([, { stale }]) => stale > 0)
    .map(([strategy, counts]) => ({ strategy, ...counts }));
}

/** Why the picks no longer match the population and runs, naming no lot or strategy; or null. */
function staleReason(picks: PicksFile, pop: Population, runs: StrategyRun[], run: string) {
  if (picks.source !== pop.source || picks.detail !== pop.detail)
    return `the picks file is of ${picks.source} at ${picks.detail}, not ${pop.source} at ${pop.detail}`;
  if (!picks.run.startsWith(`${pop.key}-`))
    return `the picks file was made on population ${picks.run.split('-')[0]}, not ${pop.key}`;
  if (picks.run !== run) return `the picks file was made on runs ${picks.run}, not ${run}`;
  for (const [k, pair] of picks.pairs.entries())
    if (pairChanged(pair, pop, runs))
      return `pair ${k + 1}'s buildings have changed since the picks were made`;
  return null;
}

/**
 * Opens the picks file, making it with 40 new pairs when there is none. A file whose population,
 * runs or buildings no longer match is refused and left as it is.
 */
export function openPicks(opts: {
  file: string;
  pop: Population;
  runs: StrategyRun[];
  run: string;
  made: string;
  seed: number;
  exclude?: ReadonlySet<string>;
  byBand?: BandPlan;
}): PicksFile {
  const { file, pop, runs, run } = opts;
  if (existsSync(file)) {
    const picks = readPicks(file);
    const reason = staleReason(picks, pop, runs, run);
    if (reason) throw new CannotRun(`${reason}: start another set with --new`);
    return picks;
  }
  const picks: PicksFile = {
    source: pop.source,
    detail: pop.detail,
    run,
    made: opts.made,
    pairs: selectPairs(runs, pop, opts.seed, { exclude: opts.exclude, byBand: opts.byBand }),
    picks: []
  };
  writePicks(file, picks);
  return picks;
}

const simulatedSide = (pair: Pair): Choice => (pair.realSide === 'left' ? 'right' : 'left');

const fooledBy = (pair: Pair, choice: Choice): number =>
  choice === 'cant-tell' ? 0.5 : choice === simulatedSide(pair) ? 1 : 0;

/** Per strategy, the share of its picked pairs where the partner took its building for real. */
export function fooledByStrategy(picks: PicksFile): Record<string, number> {
  const byId = new Map(picks.pairs.map((p) => [p.id, p]));
  const sums: Record<string, { fooled: number; of: number }> = {};
  for (const pick of picks.picks) {
    const pair = byId.get(pick.pair);
    if (!pair) continue;
    const s = (sums[pair.strategy] ??= { fooled: 0, of: 0 });
    s.fooled += fooledBy(pair, pick.choice);
    s.of++;
  }
  return Object.fromEntries(Object.entries(sums).map(([id, s]) => [id, s.fooled / s.of]));
}

const CHOICE_WORDS: Record<Choice, string> = {
  left: 'Left is real',
  right: 'Right is real',
  'cant-tell': 'Can’t tell'
};

const escapeHtml = (text: string): string =>
  text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

const HEADERS = {
  'Content-Type': 'text/html; charset=utf-8',
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff'
};

const STYLE = `
body{margin:0;font:16px/1.4 system-ui,sans-serif;color:#1a1a1a;background:#fff}
main{max-width:1600px;margin:0 auto;padding:12px 20px 24px}
h1{font-size:1.25rem;margin:0}
.bar{display:flex;gap:16px;align-items:baseline;flex-wrap:wrap}
.pair{display:grid;grid-template-columns:1fr 1fr;gap:16px;margin:12px 0}
figure{margin:0;border:1px solid #ccc;border-radius:4px;padding:4px}
figcaption{font-weight:600;padding:2px 4px}
.pair svg{display:block;width:100%;height:calc(100vh - 220px);min-height:320px}
.choices{display:flex;gap:12px;justify-content:center;flex-wrap:wrap}
.why{text-align:center}
.why input{font:inherit;padding:6px}
button{font:inherit;font-weight:600;padding:10px 20px;border:2px solid #333;border-radius:4px;background:#f2f2f2;cursor:pointer;min-width:10em}
button:hover{background:#e2e2e2}
:focus-visible{outline:3px solid #1d5fd1;outline-offset:2px}
a{color:#1d5fd1}
table{border-collapse:collapse;margin:12px 0}
th,td{border-bottom:1px solid #ddd;padding:4px 10px;text-align:left;vertical-align:middle}
td svg{display:block;width:220px;height:160px}
`;

function page(title: string, content: string): string {
  return (
    `<!doctype html>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n` +
    `<meta name="viewport" content="width=device-width, initial-scale=1">\n` +
    `<title>${escapeHtml(title)}</title>\n<style>${STYLE}</style>\n</head>\n` +
    `<body>\n<main>\n${content}\n</main>\n</body>\n</html>\n`
  );
}

const respond = (status: number, body: string, extra: Record<string, string> = {}) => ({
  status,
  headers: { ...HEADERS, ...extra },
  body
});

const message = (status: number, text: string, extra: Record<string, string> = {}) =>
  respond(
    status,
    page(
      'Blind pairs',
      `<h1>Blind pairs</h1>\n<p>${text}</p>\n<p><a href="/">Back to the pairs</a></p>`
    ),
    extra
  );

/** The two drawings of a pair as the page draws them (one view, smoothed, labelled). */
export function pairDrawings(
  lot: Lot,
  real: Massing,
  simulated: Massing
): { real: string; simulated: string } {
  const view = pairView(lot, [real, simulated]);
  const label = (svg: string) =>
    svg.replace(
      '<svg ',
      '<svg role="img" aria-label="A building on its lot, among its neighbours" '
    );
  return {
    real: label(silhouetteSvg(real, lot, view)),
    simulated: label(silhouetteSvg(simulated, lot, view))
  };
}

/** Longest reason taken with a pick. */
export const REASON_MAX = 200;

const drawings = new Map<string, { real: string; simulated: string }>();

/** The pair's two drawings, cached by what they show; null when its buildings changed. */
function drawingsOf(pair: Pair, state: PairsState): { real: string; simulated: string } | null {
  const key = `${pair.lotId}:${pair.realDigest}:${pair.simulatedDigest}`;
  const cached = drawings.get(key);
  if (cached) return cached;
  const forms = state.formsOf(pair);
  if (
    !forms ||
    massingDigest(forms.real) !== pair.realDigest ||
    massingDigest(forms.simulated) !== pair.simulatedDigest
  )
    return null;
  const drawn = pairDrawings(forms.lot, forms.real, forms.simulated);
  drawings.set(key, drawn);
  return drawn;
}

const sidesOf = (pair: Pair, drawn: { real: string; simulated: string }): [string, string] =>
  pair.realSide === 'left' ? [drawn.real, drawn.simulated] : [drawn.simulated, drawn.real];

const STALE = 'The picks file no longer matches its shapes. Stop the command and start it again.';

function pairPage(picks: PicksFile, index: number, state: PairsState, back: boolean) {
  const pair = picks.pairs[index];
  const drawn = drawingsOf(pair, state);
  if (!drawn) return message(409, STALE);
  const [left, right] = sidesOf(pair, drawn);
  const total = picks.pairs.length;
  const current = back ? picks.picks[index]?.choice : undefined;
  const reason = back ? (picks.picks[index]?.reason ?? '') : '';
  const buttons = CHOICES.map(
    (choice) =>
      `<button type="submit" name="choice" value="${choice}">${CHOICE_WORDS[choice]}</button>`
  ).join('\n');
  const after = back
    ? `<p>Your pick: ${CHOICE_WORDS[current!]}. <a href="/">Keep it and go on</a></p>`
    : index > 0
      ? `<p><a href="/back">Back to pair ${index}</a></p>`
      : '';
  return respond(
    200,
    page(
      `Pair ${index + 1} of ${total}`,
      `<div class="bar"><h1>Which building is real?</h1><p>Pair ${index + 1} of ${total}</p>` +
        `<p>Same lot, same neighbours, same view; the street is the darker band.</p></div>\n` +
        `<div class="pair">\n<figure><figcaption>Left</figcaption>\n${left}\n</figure>\n` +
        `<figure><figcaption>Right</figcaption>\n${right}\n</figure>\n</div>\n` +
        `<form method="post" action="/pick">\n<input type="hidden" name="pair" value="${pair.id}">\n` +
        `<p class="why"><label>Why (optional) <input type="text" name="reason" ` +
        `maxlength="${REASON_MAX}" value="${escapeHtml(reason)}" size="60"></label></p>\n` +
        `<div class="choices">\n${buttons}\n</div>\n</form>\n${after}`
    )
  );
}

const percent = (share: number): string => `${Math.round(share * 100)}%`;

function revealPage(picks: PicksFile, state: PairsState) {
  const fooled = fooledByStrategy(picks);
  const strategies = [...new Set(picks.pairs.map((p) => p.strategy))];
  const counts = (id: string) => picks.pairs.filter((p) => p.strategy === id).length;
  const summary = strategies
    .map(
      (id) =>
        `<tr><td>${escapeHtml(id)}</td><td>${percent(fooled[id] ?? 0)}</td>` +
        `<td>${((fooled[id] ?? 0) * counts(id)).toFixed(1)} of ${counts(id)}</td></tr>`
    )
    .join('\n');
  const pickOf = new Map(picks.picks.map((p) => [p.pair, p]));
  const rows = picks.pairs
    .map((pair, k) => {
      const drawn = drawingsOf(pair, state);
      const [left, right] = drawn ? sidesOf(pair, drawn) : ['', ''];
      const { choice, reason } = pickOf.get(pair.id)!;
      const where = state.neighbourhoodOf(pair.lotId);
      return (
        `<tr><td>${k + 1}</td><td>${left}</td><td>${right}</td>` +
        `<td>${CHOICE_WORDS[choice]}</td><td>${reason ? escapeHtml(reason) : ''}</td><td>${pair.realSide === 'left' ? 'Left' : 'Right'}</td>` +
        `<td>${escapeHtml(pair.strategy)}</td><td>${escapeHtml(pair.lotId)}</td>` +
        `<td>${where ? escapeHtml(where) : ''}</td></tr>`
      );
    })
    .join('\n');
  return respond(
    200,
    page(
      'Blind pairs: the answers',
      `<h1>Blind pairs: the answers</h1>\n` +
        `<p>Share fooled per strategy: picked the made building, can’t tell as half.</p>\n` +
        `<table>\n<thead><tr><th>Strategy</th><th>Fooled</th><th>Pairs</th></tr></thead>\n` +
        `<tbody>\n${summary}\n</tbody>\n</table>\n` +
        `<table>\n<thead><tr><th>Pair</th><th>Left</th><th>Right</th><th>Your pick</th>` +
        `<th>Why</th>` +
        `<th>Real</th><th>Strategy</th><th>Lot</th><th>Neighbourhood</th></tr></thead>\n` +
        `<tbody>\n${rows}\n</tbody>\n</table>`
    )
  );
}

function pickResponse(picks: PicksFile, body: string, state: PairsState) {
  const form = new URLSearchParams(body);
  const choice = form.get('choice') as Choice | null;
  const given = form.get('reason') ?? '';
  const index = picks.pairs.findIndex((p) => p.id === form.get('pair'));
  if (!choice || !CHOICES.includes(choice) || index < 0)
    return message(400, 'That is not a pick this page offers.');
  if (given.length > REASON_MAX)
    return message(400, `A reason is ${REASON_MAX} characters at most.`);
  const reason = given.replace(/\s+/g, ' ').trim();
  const made = picks.picks.length;
  if (made >= picks.pairs.length) return message(409, 'All the pairs are picked.');
  const entry: Pick = { pair: picks.pairs[index].id, choice, ...(reason ? { reason } : {}) };
  if (index === made) picks.picks.push(entry);
  else if (index === made - 1) picks.picks[index] = entry;
  else return message(409, 'Only the next pair, or the one before it, can be picked now.');
  writePicks(state.file, picks);
  return respond(303, '', { Location: '/' });
}

/**
 * The page: GET / shows the next pair, or every answer once all are picked; GET /back shows the
 * last picked pair to change it; POST /pick saves a pick at once. Nothing names a lot, strategy,
 * band or the real side before the last pick.
 */
export function handlePairs(req: PairsRequest, state: PairsState): PairsResponse {
  const path = new URL(req.url, 'http://127.0.0.1').pathname;
  if (req.method !== 'GET' && req.method !== 'POST')
    return message(405, 'This page only shows pairs and takes picks.', { Allow: 'GET, POST' });
  const picks = readPicks(state.file);
  const made = picks.picks.length;
  const total = picks.pairs.length;
  if (req.method === 'POST') {
    if (path !== '/pick') return message(404, 'There is nothing here.');
    return pickResponse(picks, req.body, state);
  }
  if (path === '/')
    return made >= total ? revealPage(picks, state) : pairPage(picks, made, state, false);
  if (path === '/back') {
    if (made === 0 || made >= total) return message(409, 'There is no pair to go back to.');
    return pairPage(picks, made - 1, state, true);
  }
  return message(404, 'There is nothing here.');
}

/** Largest form body taken: a pick is a few dozen bytes. */
const MAX_BODY_BYTES = 4096;

/**
 * Serves the page on 127.0.0.1 only; resolves once listening. A taken port rejects with the
 * listen error (code `EADDRINUSE`). Prints the picks file's path only once the last pick is made.
 */
export function servePairs(opts: {
  port: number;
  state: PairsState;
  out?: (line: string) => void;
}): Promise<void> {
  const out = opts.out ?? ((line: string) => console.log(line));
  const { state } = opts;
  const server = createServer((req, res) => {
    let body = '';
    let tooLarge = false;
    req.on('data', (chunk: Buffer) => {
      body += chunk.toString('utf8');
      if (body.length > MAX_BODY_BYTES) tooLarge = true;
    });
    req.on('end', () => {
      let response: PairsResponse;
      try {
        if (tooLarge) response = message(413, 'That is more than a pick.');
        else {
          const before = readPicks(state.file);
          response = handlePairs({ method: req.method ?? 'GET', url: req.url ?? '/', body }, state);
          const after = readPicks(state.file);
          if (
            before.picks.length < before.pairs.length &&
            after.picks.length === after.pairs.length
          )
            out(`all ${after.pairs.length} pairs picked; the picks are in ${state.file}`);
        }
      } catch (e) {
        out(`a request failed: ${e instanceof Error ? e.message : String(e)}`);
        response = message(500, 'Something went wrong; the picks so far are saved.');
      }
      res.writeHead(response.status, response.headers);
      res.end(response.body);
    });
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(opts.port, '127.0.0.1', () => {
      server.off('error', reject);
      server.on('error', (e) => out(`the server failed: ${e.message}`));
      resolve();
    });
  });
}
