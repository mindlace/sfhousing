import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { BANDS } from '../population/types';
import type { StrategyRun } from '../judge/run';
import { pairView, silhouetteSvg } from './draw';
import { pairForms, type PicksFile } from './select';
import {
  fooledByStrategy,
  formsFromJudged,
  formsFromRuns,
  handlePairs,
  newPicksPath,
  openPicks,
  readPicks,
  type PairsState
} from './server';
import { judgedPathFor, keepJudged, readJudged } from './judged';
import { pairsFixture, scoresOf, simulatedOn, STRATEGY_IDS } from './test-runs';

const { pop, runs } = pairsFixture();
const RUN = `${pop.key}-measures0-0`;
const MADE = '2026-12-17';

let dir: string;
let state: PairsState;

const neighbourhoodOf = (lotId: string): string =>
  pop.buildings.find((b) => b.id === lotId)?.lot.neighbourhood ?? '';
const stateFor = (file: string): PairsState => ({
  file,
  formsOf: formsFromRuns(pop, runs),
  neighbourhoodOf
});

const get = (url: string) => handlePairs({ method: 'GET', url, body: '' }, state);
const pick = (pair: string, choice: string) =>
  handlePairs(
    { method: 'POST', url: '/pick', body: new URLSearchParams({ pair, choice }).toString() },
    state
  );
const pickWhy = (pair: string, choice: string, reason: string) =>
  handlePairs(
    {
      method: 'POST',
      url: '/pick',
      body: new URLSearchParams({ pair, choice, reason }).toString()
    },
    state
  );
const picks = (): PicksFile => readPicks(state.file);
const openHere = (file = state.file) =>
  openPicks({ file, pop, runs, run: RUN, made: MADE, seed: 0 });
/** Everything a response sends, headers and body. */
const sent = (r: ReturnType<typeof get>): string => JSON.stringify(r.headers) + '\n' + r.body;
const svgsOf = (body: string): string[] => body.match(/<svg[\s\S]*?<\/svg>/g) ?? [];

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'pairs-'));
  state = stateFor(join(dir, 'picks.json'));
  openHere();
});

afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('the blind pairs page', () => {
  it('hides lot, address and strategy until the 40th pick', () => {
    const file = picks();
    const secrets = [
      ...file.pairs.map((p) => p.lotId),
      ...file.pairs.map((p) => p.realDigest.slice(0, 12)),
      ...STRATEGY_IDS,
      ...BANDS.map((b) => b.id),
      ...pop.buildings.map((b) => b.lot.neighbourhood),
      'realSide',
      'real-side',
      'simulated'
    ];
    expect(handlePairs({ method: 'GET', url: '/', body: '' }, state).body).not.toContain(
      file.pairs[0].lotId
    );
    for (let k = 0; k < 40; k++) {
      const pages = [get('/'), ...(k > 0 ? [get('/back')] : [])];
      for (const page of pages) {
        expect(page.status).toBe(200);
        for (const secret of secrets) expect(sent(page)).not.toContain(secret);
      }
      const response = pick(file.pairs[k].id, ['left', 'right', 'cant-tell'][k % 3]);
      if (k < 39) for (const secret of secrets) expect(sent(response)).not.toContain(secret);
    }
    const reveal = get('/').body;
    for (const p of file.pairs) expect(reveal).toContain(p.lotId);
    for (const id of STRATEGY_IDS) expect(reveal).toContain(id);
  });

  it('shows a pair by its two drawings alone, so the real side cannot be read', () => {
    const before = get('/').body;
    const file = picks();
    const flipped: PicksFile = {
      ...file,
      pairs: file.pairs.map((p, k) =>
        k === 0 ? { ...p, realSide: p.realSide === 'left' ? 'right' : 'left' } : p
      )
    };
    writeFileSync(state.file, JSON.stringify(flipped));
    const after = get('/').body;
    const [left, right] = svgsOf(before);
    expect(svgsOf(after)).toEqual([right, left]);
    expect(after.replace(right, 'A').replace(left, 'B')).toBe(
      before.replace(left, 'A').replace(right, 'B')
    );
  });

  it('draws both sides of a pair through the same call, on one view', () => {
    const file = picks();
    for (let k = 0; k < 3; k++) {
      const pair = file.pairs[k];
      const forms = pairForms(pair, pop, runs);
      const view = pairView(forms.lot, [forms.real, forms.simulated]);
      const real = silhouetteSvg(forms.real, forms.lot, view);
      const simulated = silhouetteSvg(forms.simulated, forms.lot, view);
      const unlabelled = svgsOf(get('/').body).map((svg) =>
        svg.replace(/ role="img" aria-label="[^"]*"/, '')
      );
      expect(unlabelled).toEqual(pair.realSide === 'left' ? [real, simulated] : [simulated, real]);
      pick(pair.id, 'cant-tell');
    }
  });

  it('draws both sides with the same structure apart from the building', () => {
    for (let k = 0; k < 5; k++) {
      const [left, right] = svgsOf(get('/').body);
      const scene = (svg: string) =>
        svg
          .split('\n')
          .filter((line) => !line.includes('class="building'))
          .sort();
      expect(scene(left)).toEqual(scene(right));
      pick(picks().pairs[k].id, 'left');
    }
  });

  it('resumes after the last saved pick and reveals only after 40', () => {
    const file = picks();
    for (let k = 0; k < 3; k++) pick(file.pairs[k].id, 'left');
    state = stateFor(state.file);
    expect(get('/').body).toContain('Pair 4 of 40');
    for (let k = 3; k < 39; k++) pick(file.pairs[k].id, 'right');
    expect(get('/').body).toContain('Pair 40 of 40');
    expect(get('/').body).not.toContain(file.pairs[39].lotId);
    pick(file.pairs[39].id, 'cant-tell');
    const reveal = get('/').body;
    expect(reveal).not.toContain('Pair 40 of 40');
    expect(svgsOf(reveal).length).toBe(80);
    for (const p of file.pairs) expect(reveal).toContain(p.lotId);
    expect(reveal).toContain('Synthetic');
  });

  it('writes each pick at once and refuses a pick for an unknown pair', () => {
    const file = picks();
    const first = pick(file.pairs[0].id, 'left');
    expect(first.status).toBe(303);
    expect(first.headers.Location).toBe('/');
    expect(picks().picks).toEqual([{ pair: file.pairs[0].id, choice: 'left' }]);
    expect(pick('pair-99', 'left').status).toBe(400);
    expect(pick(file.pairs[1].id, 'both').status).toBe(400);
    // a pair ahead of the next one
    expect(pick(file.pairs[5].id, 'left').status).toBe(409);
    expect(picks().picks).toHaveLength(1);
    expect(readFileSync(state.file, 'utf8')).toContain('"choice": "left"');
  });

  it('lets the partner go back one pair and change it before the 40th', () => {
    const file = picks();
    pick(file.pairs[0].id, 'left');
    pick(file.pairs[1].id, 'right');
    const back = get('/back');
    expect(back.body).toContain('Pair 2 of 40');
    expect(back.body).toContain('Your pick: Right is real');
    expect(pick(file.pairs[1].id, 'cant-tell').status).toBe(303);
    expect(picks().picks).toEqual([
      { pair: file.pairs[0].id, choice: 'left' },
      { pair: file.pairs[1].id, choice: 'cant-tell' }
    ]);
    expect(get('/').body).toContain('Pair 3 of 40');
    // only the last pick can change
    expect(pick(file.pairs[0].id, 'right').status).toBe(409);
    for (let k = 2; k < 40; k++) pick(file.pairs[k].id, 'left');
    expect(pick(file.pairs[39].id, 'right').status).toBe(409);
    expect(get('/back').status).toBe(409);
    expect(picks().picks[39].choice).toBe('left');
  });

  it('counts the share fooled per strategy, can not tell as half', () => {
    const file = picks();
    for (const p of file.pairs) {
      const simulatedSide = p.realSide === 'left' ? 'right' : 'left';
      const choice =
        p.strategy === 'today' ? p.realSide : p.strategy === 'refit' ? simulatedSide : 'cant-tell';
      pick(p.id, choice);
    }
    expect(fooledByStrategy(picks())).toEqual({ today: 0, refit: 1, pieces: 0.5, parts: 0.5 });
    const reveal = get('/').body;
    expect(reveal).toMatch(/today<\/td><td>0%/);
    expect(reveal).toMatch(/refit<\/td><td>100%/);
    expect(reveal).toMatch(/pieces<\/td><td>50%/);
  });

  it('refuses to resume a file made on other runs or buildings', () => {
    expect(() =>
      openPicks({ file: state.file, pop, runs, run: 'other-0', made: MADE, seed: 0 })
    ).toThrow(/made on runs .* not /);
    const otherPop = { ...pop, key: 'another' };
    expect(() =>
      openPicks({ file: state.file, pop: otherPop, runs, run: RUN, made: MADE, seed: 0 })
    ).toThrow(/population/);
    const file = picks();
    const changed: StrategyRun[] = runs.map((run, index) => ({
      ...run,
      lots: run.lots.map((lot) =>
        lot.lotId === file.pairs[3].lotId && run.strategy === file.pairs[3].strategy
          ? { ...lot, massing: simulatedOn(simulatedOn(lot.massing!, index), index) }
          : lot
      )
    }));
    let message = '';
    try {
      openPicks({ file: state.file, pop, runs: changed, run: RUN, made: MADE, seed: 0 });
    } catch (e) {
      message = (e as Error).message;
    }
    expect(message).toMatch(/pair 4's buildings have changed/);
    expect(message).not.toContain(file.pairs[3].lotId);
    expect(message).not.toContain(file.pairs[3].strategy);
    // the file is left as it was
    expect(picks()).toEqual(file);
  });

  it('keeps a picks file whole and starts a new set beside it, never over it', () => {
    const file = picks();
    expect(file.source).toBe('building-boxes');
    expect(file.detail).toBe(pop.detail);
    expect(file.run).toBe(RUN);
    expect(file.made).toBe(MADE);
    expect(file.pairs).toHaveLength(40);
    expect(file.picks).toEqual([]);
    // reopening the same file reads it back, unchanged
    expect(openHere()).toEqual(file);
    writeFileSync(join(dir, `${MADE}-building-boxes.json`), '{}');
    expect(newPicksPath(dir, MADE)).toBe(join(dir, `${MADE}-2-building-boxes.json`));
    expect(newPicksPath(join(dir, 'empty'), MADE)).toBe(
      join(dir, 'empty', `${MADE}-building-boxes.json`)
    );
  });

  it('keeps a reason with the pick and shows it after the last pair', () => {
    pickWhy('pair-1', 'left', 'roof boxes');
    expect(picks().picks[0]).toEqual({ pair: 'pair-1', choice: 'left', reason: 'roof boxes' });
    expect(get('/').body).toContain('name="reason"');
    expect(get('/').body).toContain('maxlength="200"');
    for (const p of picks().pairs.slice(1)) pick(p.id, 'right');
    expect(get('/').body).toContain('roof boxes');
  });

  it('keeps a pick with no reason as it was, and the reason on one line', () => {
    pickWhy('pair-1', 'left', '   ');
    expect(picks().picks[0]).toEqual({ pair: 'pair-1', choice: 'left' });
    pickWhy('pair-1', 'right', 'a\n  b');
    expect(picks().picks[0]).toEqual({ pair: 'pair-1', choice: 'right', reason: 'a b' });
  });

  it('opens an existing set from its kept forms without the runs', () => {
    keepJudged({
      picksFile: state.file,
      pop,
      runs,
      scores: scoresOf(pop, runs),
      measuresKey: 'measures0',
      seed: 0,
      commit: 'abc'
    });
    const kept = {
      ...state,
      formsOf: formsFromJudged(readJudged(judgedPathFor(state.file), picks(), state.file))
    };
    const page = handlePairs({ method: 'GET', url: '/', body: '' }, kept);
    expect(page.status).toBe(200);
    expect(svgsOf(page.body)).toEqual(svgsOf(get('/').body));
  });

  it('refuses a reason over 200 characters', () => {
    expect(pickWhy('pair-1', 'left', 'x'.repeat(201)).status).toBe(400);
    expect(picks().picks).toHaveLength(0);
    expect(pickWhy('pair-1', 'left', 'x'.repeat(200)).status).toBe(303);
  });

  it('answers other paths and methods without naming anything', () => {
    const missing = get('/pairs/1');
    expect(missing.status).toBe(404);
    const wrong = handlePairs({ method: 'DELETE', url: '/', body: '' }, state);
    expect(wrong.status).toBe(405);
    for (const r of [missing, wrong])
      for (const p of picks().pairs) expect(sent(r)).not.toContain(p.lotId);
  });
});
