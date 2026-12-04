import { featureValue, type ChoiceFeatures } from '$lib/data/scenario-codec';
import { allowedCount, capFrom, choiceFeatures } from '$lib/sim/choice/choose';
import { projectDollars } from '$lib/sim/finance';
import { isCityTier } from '$lib/sim/finance/instruments';
import { exp, log } from '$lib/timelapse/math';
import { binIndex } from '$lib/timelapse/model';
import type { Day } from '$lib/timelapse/time';
import { STAGE_ORDER, type AffordableModel, type Dollars } from '$lib/timelapse/types';
import { affordableBuilding, type AffordableBuilding } from '../affordable';
import { lotRow } from '../columns';
import { dayOf } from '../dates';
import type { FinanceFrame } from '../policy/frame';
import { capOn } from '../policy/round-days';
import { lotEntity, oddsStepOf } from '../rates';
import { callHomes, fundedPerYear, siteShare } from '../rules/city';
import { CITY_ENTITY, P, drawOn, seedHash, streamOf } from '../rules/rng';
import {
  BACKING_CITY,
  FIN_BUILDING,
  FIN_COMMITTED,
  FIN_SEEKING,
  NO_DAY,
  ORIGIN_PHASE,
  ORIGIN_SIM,
  type StepCtx,
  type World
} from '../types';
import {
  availableOf,
  bookPart,
  cityPot,
  commitCity,
  payCity,
  releaseCity,
  type Part
} from './pools';
import { closingOf, heldOf, offeredOf, priceBuilding, priceRow } from './price';

/** Entries of a row's `entered` columns: one per stage of `STAGE_ORDER`. */
const STAGES = STAGE_ORDER.length;

/** The frame's affordable model, or null with no `finance` or no `calibration.affordable`. */
function modelOf(ctx: StepCtx): AffordableModel | null {
  if (!ctx.frame.finance) return null;
  return ctx.frame.calibration.affordable ?? null;
}

/**
 * The day `row` started: the earliest of its `entered` days that is not `NO_DAY` (a simulated row's
 * first stage entry, a phase's filing day), `NO_DAY` when none. A phase's `filed` is the dataset
 * date and is not read.
 *
 * Tier 4, the model's own (city-money spec, "Predevelopment loans").
 */
function startDayOf(world: World, row: number): Day {
  const entered = world.projects.entered;
  let start: Day = NO_DAY;
  for (let s = row * STAGES; s < (row + 1) * STAGES; s++) {
    const day = entered[s];
    if (day !== NO_DAY && (start === NO_DAY || day < start)) start = day;
  }
  return start;
}

/**
 * The rows this month's predevelopment loans go to, in row order: `BACKING_CITY`, of origin
 * `ORIGIN_SIM` (a site call's row) or `ORIGIN_PHASE` (a phase's filing), whose start day is in the
 * month. A sponsor's own row is left out by its backing; a recorded row and a multi-phase site's
 * own row by their origin.
 *
 * Tier 4, the model's own (city-money spec, E4 and "Predevelopment loans").
 */
function loanRows(ctx: StepCtx): number[] {
  const p = ctx.world.projects;
  const out: number[] = [];
  for (let row = 0; row < p.n; row++) {
    if (p.backing[row] !== BACKING_CITY) continue;
    if (p.origin[row] !== ORIGIN_SIM && p.origin[row] !== ORIGIN_PHASE) continue;
    const start = startDayOf(ctx.world, row);
    if (start >= ctx.firstDay && start <= ctx.lastDay) out.push(row);
  }
  return out;
}

/**
 * System: the City's predevelopment loans. Each row of `loanRows` is paid `predevelopmentPerHome`
 * times its homes from the City tier (`payCity`), a grant spent on its start day. A row the pot
 * cannot pay gets none and is not delayed. The money counts toward the City's part of the project:
 * the gap committed later is less by it. Nothing with no affordable model or no finance.
 *
 * Tier 4, the model's own (city-money spec, "Predevelopment loans"). The dollars per home are the
 * affordable model's `predevelopmentPerHome` (C1), with their own tier and source.
 */
export function lendPredevelopment(ctx: StepCtx): void {
  const model = modelOf(ctx);
  if (!model) return;
  const p = ctx.world.projects;
  for (const row of loanRows(ctx)) {
    const dollars = projectDollars(model.predevelopmentPerHome.dollars, p.units[row]);
    // A row the pot cannot pay gets none: `payCity` pays nothing and returns false.
    payCity(ctx, row, startDayOf(ctx.world, row), dollars);
  }
}

/** Whether frame pool `q` is a balance pool outside the City tier (a bank pool). */
function outsideCity(fin: FinanceFrame, q: number): boolean {
  return fin.round?.[q] !== 1 && !isCityTier(fin.pools[q].kind);
}

/** The frame pool index of programme `g`'s pool. */
function poolOf(fin: FinanceFrame, g: number): number {
  const id = fin.programmes[g].pool;
  return fin.pools.findIndex((d) => d.id === id);
}

/** What `bookPart` holds of a part: its grant, its loan, or its guarantee's reserve. */
function holdOf(fin: FinanceFrame, part: Part): Dollars {
  const kind = fin.programmes[part.programme].instrument.kind;
  return kind === 'grant' ? part.granted : kind === 'loan' ? part.lent : part.reserve;
}

/**
 * The rows `commitGaps` visits: `BACKING_CITY`, `FIN_SEEKING` and ready, in order of `ready`, then
 * row.
 *
 * Tier 2, an inference (design M3): earliest ready first, and a row the City cannot yet cover does
 * not stop those behind it. The weakest rule in the model, listed in the docs as a limit.
 */
function seekingRows(ctx: StepCtx): number[] {
  const p = ctx.world.projects;
  const out: number[] = [];
  for (let row = 0; row < p.n; row++) {
    if (p.backing[row] === BACKING_CITY && p.fin[row] === FIN_SEEKING && p.ready[row] !== NO_DAY) {
      out.push(row);
    }
  }
  return out.sort((a, b) => p.ready[a] - p.ready[b] || a - b);
}

/**
 * The bundle a commitment prices `row` over: the closing programmes, those it holds and every
 * affordable programme on offer from a balance pool, in the frame's programme order.
 */
function commitBundle(ctx: StepCtx, fin: FinanceFrame, row: number): number[] {
  const set = new Set([...closingOf(fin), ...heldOf(ctx, row)]);
  for (let q = 0; q < fin.pools.length; q++) {
    if (fin.round?.[q] !== 1) for (const g of offeredOf(fin, q)) set.add(g);
  }
  return [...set].sort((a, b) => a - b);
}

/**
 * `row` priced over its commit bundle with the pools outside the City tier fitted: walking the
 * parts in the bundle's order, each such pool's total of what `bookPart` would hold is kept, and
 * the first programme whose pool's total passes `availableOf` is taken out and the row priced
 * again, until no total passes. So of one pool's programmes the later leaves first, and `bookPart`
 * never throws at a commitment.
 */
function fittedPrice(ctx: StepCtx, fin: FinanceFrame, row: number) {
  const set = commitBundle(ctx, fin, row);
  for (;;) {
    const price = priceRow(ctx, row, set);
    const total = new Map<number, Dollars>();
    let over = -1;
    for (const part of price.parts) {
      const q = poolOf(fin, part.programme);
      if (!outsideCity(fin, q)) continue;
      const held = (total.get(q) ?? 0) + holdOf(fin, part);
      total.set(q, held);
      if (held > availableOf(ctx, q)) {
        over = part.programme;
        break;
      }
    }
    if (over < 0) return price;
    set.splice(set.indexOf(over), 1);
  }
}

/**
 * System: the City's gap commitments, on the month's last day. Each row of `seekingRows` is priced
 * over its commit bundle (`fittedPrice`); its gap is the City tier's granted part of that price
 * (the City's ceiling per home is in the price) less the City dollars already paid to the row,
 * never below 0. A row is committed when the bundle covers its whole cost and `cityPot` holds its
 * gap: `commitCity` holds the gap (a gap of 0 with no dollars), `bookPart` books each part of the
 * other balance pools, the row is `FIN_COMMITTED` with `committedOn` that day, and `'committed'`
 * carries the City's dollars. Any other row is passed over and visited again next month; the pot
 * is read again after each commitment. A row the ceiling leaves short waits for a State award.
 * Nothing with no affordable model or no finance.
 *
 * The order is tier 2, an inference (design M3), and a limit (`seekingRows`). The rest is tier 4,
 * the model's own (city-money spec, E4 and "Commitments").
 */
export function commitGaps(ctx: StepCtx): void {
  if (!modelOf(ctx)) return;
  const fin = ctx.frame.finance!;
  const p = ctx.world.projects;
  const day = ctx.lastDay;
  for (const row of seekingRows(ctx)) {
    const price = fittedPrice(ctx, fin, row);
    let city = 0;
    const outside: Part[] = [];
    for (const part of price.parts) {
      const q = poolOf(fin, part.programme);
      if (outsideCity(fin, q)) outside.push(part);
      else if (fin.round?.[q] !== 1) city += part.granted;
    }
    const gap = Math.max(0, city - p.paid[row]);
    if (!price.covered || cityPot(ctx) < gap) continue;
    commitCity(ctx, row, day, gap);
    for (const part of outside) bookPart(ctx, row, day, part);
    p.fin[row] = FIN_COMMITTED;
    p.committedOn[row] = day;
    ctx.out.event({ kind: 'committed', row, day, dollars: gap });
  }
}

/**
 * System: settling a gap at the award. Each row, in row order, with `BACKING_CITY` and `awarded`
 * in the month is priced over the sorted union of what it holds and what the City tier's balance
 * pools offer; the City tier's granted parts are what the City still owes, `city`. The row keeps
 * `city` less what it was paid, never below 0, and what it holds above that goes back to the pools
 * (`releaseCity`, on the award's day). A row whose price rose keeps its commitment; one whose City
 * part fell below what was paid is released down to 0, no further. Nothing with no affordable
 * model or no finance.
 *
 * Tier 4, the model's own (city-money spec, "Settling a gap at the award": the record's
 * preliminary gap commitment, then the final gap loan).
 */
export function settleGaps(ctx: StepCtx): void {
  if (!modelOf(ctx)) return;
  const fin = ctx.frame.finance!;
  const p = ctx.world.projects;
  const cityPools: number[] = [];
  for (let q = 0; q < fin.pools.length; q++) {
    if (fin.round?.[q] !== 1 && isCityTier(fin.pools[q].kind)) cityPools.push(q);
  }
  for (let row = 0; row < p.n; row++) {
    if (p.backing[row] !== BACKING_CITY) continue;
    if (p.awarded[row] < ctx.firstDay || p.awarded[row] > ctx.lastDay) continue;
    const set = new Set(heldOf(ctx, row));
    for (const q of cityPools) for (const g of offeredOf(fin, q)) set.add(g);
    let city = 0;
    for (const part of priceRow(
      ctx,
      row,
      [...set].sort((a, b) => a - b)
    ).parts) {
      if (cityPools.includes(poolOf(fin, part.programme))) city += part.granted;
    }
    const keep = Math.max(0, city - p.paid[row]);
    if (keep < p.held[row]) releaseCity(ctx, row, p.awarded[row], p.held[row] - keep);
  }
}

/**
 * The month of the year the site call is held in: July, whose first day begins the City's fiscal
 * year. Each fiscal year the City counts the homes its money funds (design M5; sites report
 * pp. 41-42, tier 1); the call on its first day is the model's own (tier 4), the day the City's
 * sources arrive.
 */
const CALL_MONTH = 7;
/** The day of `CALL_MONTH` the call is held on: its first. Tier 4, the model's own (design M5). */
const CALL_DAY = 1;

/**
 * The most draws one site makes. Tier 4, the model's own (city-money spec, "The site call"): site
 * n's j-th draw takes its size from site n's stream at index j, and `drawOn`'s index holds 0 to
 * 255. A site whose draws find no lot ends the call.
 */
const MAX_DRAWS_PER_SITE = 255;

/** The calendar year of `day`. */
function yearOf(day: Day): number {
  return new Date(day * 86_400_000).getUTCFullYear();
}

/**
 * The call's day (1 July) of the year of `firstDay` or of `lastDay`, when it falls from `firstDay`
 * to `lastDay`; null in a month that holds none.
 */
function julyFirstIn(firstDay: Day, lastDay: Day): Day | null {
  for (const year of [yearOf(firstDay), yearOf(lastDay)]) {
    const day = dayOf(year, CALL_MONTH, CALL_DAY);
    if (day >= firstDay && day <= lastDay) return day;
  }
  return null;
}

/** The four choice features, for a draw whose terms read none of them. */
const NO_CHOICE: ChoiceFeatures = {
  potentialRatio: 0,
  storiesGap: 0,
  choiceMargin: 0,
  valueOverCost: 0
};

/** The features the start model takes from a lot's choice (`featureValue`). */
const CHOICE_FEATURES = new Set(['potentialRatio', 'storiesGap', 'choiceMargin', 'valueOverCost']);

/**
 * A lot's weight in the call's draw: the exponential of the sum of each term's coefficient of the
 * bin its feature's value falls in, with no constant (one would multiply every lot's weight
 * alike). Each value is read as the start model reads it (`input/build.ts`): `featureValue` of the
 * view's parcels, the choice features at the cost step the month's start odds read (`oddsStepOf`).
 * NaN when a value is not finite: the start model gives such a lot no start odds, and `binIndex`
 * would put the value in bin 0.
 *
 * The form is tier 4, the model's own (city-money spec, "The site call"); the terms are C1's
 * `siteDraw`, with its provenance.
 */
function siteWeight(
  ctx: StepCtx,
  lot: number,
  terms: NonNullable<AffordableModel['siteDraw']>['terms']
): number {
  const view = ctx.frame.view;
  const parcels = view.parcels;
  let choice = NO_CHOICE;
  if (terms.some((term) => CHOICE_FEATURES.has(term.feature))) {
    const choiceCtx = view.pre.choice;
    choice = choiceFeatures(
      choiceCtx,
      oddsStepOf(ctx.frame) ?? view.pre.choiceStep,
      lot,
      allowedCount(choiceCtx.t, lot, parcels.envelopeStories[lot]),
      capFrom(parcels.fzpCap[lot]),
      parcels.existingUnits[lot],
      parcels.existingStories[lot]
    );
  }
  let sum = 0;
  for (const term of terms) {
    const value = featureValue(parcels, lot, term.feature, choice);
    if (!Number.isFinite(value)) return NaN;
    sum += term.coef[binIndex(term.bins, value)];
  }
  return exp(sum);
}

/** A State housing programme on offer at a call: its paying pool, the bundle priced, its cap. */
interface StateCap {
  pays: number;
  set: number[];
  cap: Dollars;
}

/**
 * The State housing programmes on offer at the call on `day` and their caps, found once per call:
 * the programmes of the calibration's round model with `closes` false and `rides` null whose own
 * pool is in the frame, each with its paying pool, the frame's `payer` for that pool, the closing
 * programmes and its paying pool's on offer (the bundle its ask is priced over) and
 * `capOn(programme, day)`. A programme whose `payer` is -1 is not on offer and is left out; a frame
 * with no `payer` has none on offer. The unit keeps no rule of its own for who pays (E6 does).
 * Null when no building can be kept out: no such programme is on offer, or one of them has no cap.
 *
 * Tier 4, the model's own (city-money spec, "The site call", the caps; `payer` is E6's).
 */
function stateCaps(ctx: StepCtx, fin: FinanceFrame, day: Day): StateCap[] | null {
  const rounds = ctx.frame.calibration.rounds;
  const payer = fin.payer;
  if (!rounds || !payer) return null;
  const out: StateCap[] = [];
  for (const prog of rounds.programmes) {
    if (prog.closes || prog.rides !== null) continue;
    const own = fin.pools.findIndex((d) => d.id === prog.pool);
    if (own < 0) continue;
    const pays = payer[own];
    if (pays < 0) continue;
    const cap = capOn(prog, day);
    // A programme with no cap keeps nothing out.
    if (cap === null) return null;
    const set = [...new Set([...closingOf(fin), ...offeredOf(fin, pays)])].sort((a, b) => a - b);
    out.push({ pays, set, cap });
  }
  return out.length === 0 ? null : out;
}

/**
 * Whether `building` on `lot` is over every cap: for every State housing programme of `caps`, its ask is
 * over its cap. The ask is what a row of that building holding nothing would hold against the cap:
 * of the building priced over the programme's bundle (`priceBuilding`), the paying pool's parts,
 * a grant's `granted`, a loan's `lent`, a guarantee's `reserve`, summed. False with `caps` null.
 *
 * Tier 4, the model's own (city-money spec, "The site call", the caps; the ask is E3's).
 */
function overEveryCap(
  ctx: StepCtx,
  fin: FinanceFrame,
  caps: StateCap[] | null,
  lot: number,
  building: AffordableBuilding
): boolean {
  if (caps === null) return false;
  for (const { pays, set, cap } of caps) {
    let ask = 0;
    for (const part of priceBuilding(ctx, lot, building, set).parts) {
      if (poolOf(fin, part.programme) === pays) ask += holdOf(fin, part);
    }
    if (ask <= cap) return false;
  }
  return true;
}

/**
 * The size of `sizes` (ascending) a lot whose own affordable building has `units` homes is of: the
 * value nearest `units`, the smaller of two equally near.
 *
 * Tier 4, the model's own join of a recorded size to a lot (city-money spec, E4 "The site call"
 * and its rules: "Each admitted lot's size is found once per call").
 */
function sizeOf(sizes: readonly number[], units: number): number {
  let best = sizes[0];
  for (const size of sizes) {
    if (Math.abs(size - units) < Math.abs(best - units)) best = size;
  }
  return best;
}

/**
 * The admitted lots in the call's order: greatest key first, the lower lot first on a tie. A lot's
 * key is `P.SITE` at index 0 on its own stream at attempt 0 (`lotEntity`, k 0), raised to the power
 * of one over its weight: fixed by the seed and the lot alone, whatever its count of attempts, so
 * the order holds across a run's calls. `lots` is in lot order; the result holds indices into it.
 *
 * Tier 4, the model's own (city-money spec, "The site call": a weighted draw without replacement
 * by keys).
 */
function keyOrder(ctx: StepCtx, lots: number[], weights: number[]): number[] {
  const seed = seedHash(ctx.seed);
  // The key's log, log(u) / weight, orders the lots as the key does (`math.ts`'s log, for
  // determinism; u is in (0, 1), so it is finite).
  const keys = lots.map((lot, i) => {
    const u = drawOn(streamOf(seed, lotEntity(ctx.statics, lot), 0), P.SITE, 0);
    return log(u) / weights[i];
  });
  return lots.map((_, i) => i).sort((a, b) => keys[b] - keys[a] || a - b);
}

/**
 * Whether `lot` holds a home in the month's view: its existing homes there are above 0 and its lot
 * row is not marked demolished, the count `affordableBuilding` sizes against. A call admits no
 * such lot, so no site a call buys demolishes a home (city-money spec, "The site call": "and that
 * holds no home ... So no site a call buys demolishes a home (M5)").
 */
function holdsHome(ctx: StepCtx, lot: number): boolean {
  const l = ctx.world.lots;
  const row = lotRow(l, lot);
  if (row >= 0 && l.demolished[row] === 1) return false;
  return ctx.frame.view.parcels.existingUnits[lot] > 0;
}

/**
 * The number of the call's first site: the rows with `BACKING_CITY` and origin `ORIGIN_SIM` in the
 * world when the call opens, the sites the run's calls have bought before it. A phase's row, a
 * recorded row and a sponsor's own row are not counted; no row is ever removed, so the count needs
 * no state of its own.
 *
 * Tier 4, the model's own (city-money spec, "The site call" and the `holdSiteCall` rules).
 */
function firstSite(world: World): number {
  const p = world.projects;
  let n = 0;
  for (let row = 0; row < p.n; row++) {
    if (p.backing[row] === BACKING_CITY && p.origin[row] === ORIGIN_SIM) n++;
  }
  return n;
}

/**
 * System: the City's yearly site call, in the month holding 1 July and in no other.
 *
 * The target is `fundedPerYear` seen from 1 July, over the City's gap per home, times
 * `yearsToConstruction`. The gap per home is C1's `gapPerHome`, the record's figure, at every call;
 * the call reads neither of the run's gap counters (`gapDollars`, `gapHomes`). The City's pipeline
 * is the homes of rows with `BACKING_CITY` and `fin` below `FIN_BUILDING`. The call buys sites
 * until their homes reach `callHomes`, no admitted lot is left, the pot or the budget cannot pay
 * the next site, or the next site's draws find it no lot.
 *
 * A lot is admitted, once per call in lot order, when it holds no home (`holdsHome` false), its
 * `affordableBuilding` has from `call.minHomes` to `call.maxHomes` homes and its weight
 * (`siteWeight`, 1 with no `siteDraw`) is a finite number above 0. The admitted lots are ordered
 * once by their keys (`keyOrder`).
 *
 * The sites are one sequence over the run. They are numbered from 0 in the order the run's calls
 * buy them: the call's first site is `firstSite`, and each site it buys raises the number by one.
 * With `call.homes`, each admitted lot's size is found once per call (`sizeOf`): the value of
 * `call.homes` nearest the homes of its `affordableBuilding`, the smaller of two equally near. Site
 * n has its own stream, `streamOf(seedHash(seed), CITY_ENTITY, n)`; its j-th draw, j from 0 to
 * `MAX_DRAWS_PER_SITE` less 1, takes a size from `call.homes`, evenly, by `P.SITE` at index j on
 * that stream. The site takes the first of its draws whose size an admitted lot is of that is not
 * yet taken and not kept out by the caps, and the first such lot in the order. A draw that finds no
 * lot raises no site number, and a site whose draws find none ends the call. So the site a call
 * stops before is the next call's first: the same draws, and the same lot while that lot is still
 * admitted and not kept out. With no `call.homes` the call reads nothing from the City's streams
 * and a site takes the first lot not yet taken; no lot left ends the call. Either way the site's
 * building is its lot's own `affordableBuilding`, its homes and stories as they are (above the
 * lot's limit where the lot's bonus takes it), and a lot whose building is over every one of the
 * State caps (`stateCaps`, `overEveryCap`, checked only for the lots a draw reaches) is passed over.
 *
 * The call spends at most the sites' share of the pot: its budget, found once when the call opens,
 * is `cityPot` then times `siteShare` (`acquisitionPerHome` plus `predevelopmentPerHome` over the
 * gap per home the target uses, at most 1), in whole dollars rounded down. A call that needs more
 * than its budget buys takes its share and stops; the month's commitments, in their place after
 * the rounds (`commitGaps`), find the rest of the pot. The call commits nothing itself.
 *
 * A site costs its acquisition and its predevelopment loan (`projectDollars` of each per home).
 * The call keeps the loans due this month: at its start those of `loanRows`, then each site's.
 * When `cityPot` less those loans holds less than the site's cost, or the cost of the call's sites
 * with this one would be over the budget, the call ends. A site bought starts its row on 1 July
 * (`startAffordable`, `BACKING_CITY`, the building given) and pays its acquisition (`payCity`); its
 * loan is `lendPredevelopment`'s, later in the month. Nothing with no affordable model or no
 * finance.
 *
 * Tiers: the gap per home the record's (C1, with its provenance); the sites' share and the budget
 * tier 4, the model's own (city-money spec, E4 "The site call" and the `holdSiteCall` rules); the
 * pipeline rule tier 1 (sites report pp. 41-42, design M5); the admission by size tier 0 (the
 * calls' printed terms); the admission of lots that hold no home the design's (M5); the
 * predevelopment paid when a site is bought tier 0 (M5); the sizes drawn from `call.homes` the
 * record's (C1, with its provenance), the drawing of them and their join to a lot (`sizeOf`) tier
 * 4; the numbering of the sites, one sequence over the run, and the cap of 255 draws a site
 * (`MAX_DRAWS_PER_SITE`) tier 4, the model's own (city-money spec, "The site call" and the
 * `holdSiteCall` rules); the order of keys, the weight's form and the caps rule tier 4, the model's
 * own (city-money spec, "The site call"), the fitted terms' provenance C1's and the caps' the round
 * model's.
 */
export function holdSiteCall(ctx: StepCtx): void {
  const model = modelOf(ctx);
  if (!model) return;
  const july = julyFirstIn(ctx.firstDay, ctx.lastDay);
  if (july === null) return;
  const fin = ctx.frame.finance!;
  const p = ctx.world.projects;

  let pipeline = 0;
  for (let row = 0; row < p.n; row++) {
    if (p.backing[row] === BACKING_CITY && p.fin[row] < FIN_BUILDING) pipeline += p.units[row];
  }
  const perHome = model.gapPerHome.dollars;
  const years = model.yearsToConstruction.years;
  const need = callHomes(pipeline, fundedPerYear(fin, july, perHome, years), years);
  if (need === 0) return;
  const share = siteShare(
    model.acquisitionPerHome.dollars,
    model.predevelopmentPerHome.dollars,
    perHome
  );
  const budget = Math.floor(cityPot(ctx) * share);

  const { minHomes, maxHomes } = model.call;
  const lots: number[] = [];
  const buildings: AffordableBuilding[] = [];
  const weights: number[] = [];
  const terms = model.siteDraw?.terms ?? null;
  for (let lot = 0; lot < ctx.statics.parcelId.length; lot++) {
    if (holdsHome(ctx, lot)) continue;
    const building = affordableBuilding(ctx, lot);
    if (!building) continue;
    if (building.units < minHomes || building.units > maxHomes) continue;
    const weight = terms === null ? 1 : siteWeight(ctx, lot, terms);
    if (!(Number.isFinite(weight) && weight > 0)) continue;
    lots.push(lot);
    buildings.push(building);
    weights.push(weight);
  }
  const order = keyOrder(ctx, lots, weights);
  const caps = stateCaps(ctx, fin, july);

  let due = 0;
  for (const row of loanRows(ctx)) {
    due += projectDollars(model.predevelopmentPerHome.dollars, p.units[row]);
  }

  const sizes = model.call.homes && model.call.homes.length > 0 ? model.call.homes : null;
  const sizeOfLot = sizes ? buildings.map((b) => sizeOf(sizes, b.units)) : null;
  const seed = seedHash(ctx.seed);
  // The number of the next site: the sites bought before the call, then the call's own.
  let n = firstSite(ctx.world);
  const taken = new Uint8Array(lots.length);
  // Each lot's caps check, found once per call: 0 not yet, 1 kept out, 2 not.
  const kept = new Uint8Array(lots.length);
  const keptOut = (i: number): boolean => {
    if (kept[i] === 0) kept[i] = overEveryCap(ctx, fin, caps, lots[i], buildings[i]) ? 1 : 2;
    return kept[i] === 1;
  };
  let left = lots.length;
  // With no `call.homes` a lot passed over stays so for the call: the first lot it may take.
  let cursor = 0;
  const view = ctx.frame.view;
  let homes = 0;
  // The acquisition and predevelopment loan of the call's sites so far.
  let spent = 0;
  while (homes < need && left > 0) {
    let pick = -1;
    if (sizes && sizeOfLot) {
      const stream = streamOf(seed, CITY_ENTITY, n);
      for (let j = 0; j < MAX_DRAWS_PER_SITE && pick < 0; j++) {
        const want = sizes[Math.floor(drawOn(stream, P.SITE, j) * sizes.length)];
        for (const i of order) {
          if (taken[i] === 1 || sizeOfLot[i] !== want || keptOut(i)) continue;
          pick = i;
          break;
        }
      }
      // A site whose draws find no lot ends the call.
      if (pick < 0) return;
    } else {
      for (; cursor < order.length; cursor++) {
        const i = order[cursor];
        if (taken[i] === 1 || keptOut(i)) continue;
        pick = i;
        break;
      }
      if (pick < 0) return;
    }
    const lot = lots[pick];
    const site = buildings[pick];
    const acquire = projectDollars(model.acquisitionPerHome.dollars, site.units);
    const loan = projectDollars(model.predevelopmentPerHome.dollars, site.units);
    if (cityPot(ctx) - due < acquire + loan) return;
    if (spent + acquire + loan > budget) return;
    const row = ctx.startAffordable(lot, july, {
      backing: BACKING_CITY,
      view,
      f: site.f,
      units: site.units,
      stories: site.stories
    });
    // `cityPot` sums what `payCity`'s split may take from each pool, so it pays in full here.
    if (!payCity(ctx, row, july, acquire)) {
      throw new Error(`holdSiteCall: the pot did not pay row ${row}'s acquisition of ${acquire}`);
    }
    taken[pick] = 1;
    left--;
    n++;
    due += loan;
    spent += acquire + loan;
    homes += site.units;
  }
}
