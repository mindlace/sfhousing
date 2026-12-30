// Which outline each building gets: the City's unless the survey or somebody who looked says
// otherwise, and which City pieces and City buildings get an id of their own.
import { OUTLINES } from '../../outlines-config.js';
import { answerKey, type Choice, type OutlineAnswer } from './answers.js';
import type { GroupGround } from './ground.js';
import type { GroupKind, OutlineGroup } from './groups.js';

/**
 * What the survey says of a group. `overture-kept` and `city-only` have nothing to compare. `look`:
 * the two differ much and the survey favours neither clearly.
 */
export type Rule =
  'city-alike' | 'city-clearly' | 'overture-clearly' | 'look' | 'overture-kept' | 'city-only';

export function ruleOf(kind: GroupKind, g: GroupGround): Rule {
  if (kind === 'overture-only') return 'overture-kept';
  if (kind === 'city-only') return 'city-only';
  const sizeM2 = Math.min(g.cityM2, g.overtureM2);
  const clearM2 = Math.max(OUTLINES.clearM2, OUTLINES.clearShare * sizeM2);
  const cityBetterM2 = g.overtureWrongM2 - g.cityWrongM2;
  if (cityBetterM2 >= clearM2) return 'city-clearly';
  if (cityBetterM2 <= -clearM2) return 'overture-clearly';
  const lookM2 = Math.max(OUTLINES.lookM2, OUTLINES.lookShare * sizeM2);
  return g.differsM2 > lookM2 ? 'look' : 'city-alike';
}

/**
 * `city-joined`: several City pieces as one. `city-only`: a building under a City id. `none`: the
 * Overture id is taken off. `piece` and `unanswered`: a roof left over, as a building or not
 * answered yet.
 */
export type OutlineSource =
  'city' | 'city-joined' | 'overture' | 'city-only' | 'none' | 'piece' | 'unanswered';

export interface Chosen {
  bid: string;
  source: OutlineSource;
  why: Rule | `answer:${Choice}` | 'split' | 'taken-in' | 'cut:rest' | 'cut:open' | 'cut:row';
  /** The City outlines it is made of, sorted; [] for any other source. */
  cityIds: string[];
  /** The Overture id whose group a split-off building comes from. */
  splitFrom: string | null;
}

/** The lists are sorted; all but `notAdded` hold answer keys. */
export interface ChoiceReport {
  /** Groups by what the rule says, answered or not. */
  rules: Record<Rule, number>;
  /** Answers about outlines that changed or no longer form one group. They are not used. */
  staleAnswers: string[];
  /** Groups of both sources to look at (`look`, `overture-clearly`) that nobody has answered. */
  unanswered: string[];
  /** Both outlines are bad: used until somebody draws the building. */
  toDraw: string[];
  /** Buildings only the City has that are left out. */
  notAdded: { city: string; why: string }[];
  /** Answers used whose reader was not sure. */
  low: string[];
  /** Large buildings split at a lot line with no step in height, not answered `join` or `split`. */
  splitsToLook: string[];
}

export interface ChoiceInput {
  /** `groupOutlines` */
  groups: readonly OutlineGroup[];
  /** By the group's id; needed only with an Overture outline and a City piece of smallCityM2. */
  ground: ReadonlyMap<number, GroupGround>;
  answers: readonly OutlineAnswer[];
  /**
   * `seenHash` of the group's outlines as published. Its City side must hold only the pieces of
   * smallCityM2 or more, as the answers' keys and hashes do.
   */
  seen: (g: OutlineGroup) => string;
  /** `buildingsOf` */
  buildings: (g: OutlineGroup, acrossLots: boolean) => string[][];
  /** `medianHeight` of a City outline. */
  heightM: (cityId: string) => number | null;
  /** The group's Overture id with the most ground in common with its City outlines. */
  mostShared: (g: OutlineGroup) => string;
  /** Of every City outline, measured as `smallCityM2` says. */
  cityAreaM2: ReadonlyMap<string, number>;
}

const byText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** The id of a building only the City has: '201006.0143795' -> 'city-0143795'. */
export function cityBid(sf16: string): string {
  const number = /^201006\.(\d{7})$/.exec(sf16)?.[1];
  if (!number) throw new Error(`"${sf16}" is no City building number of the form 201006.0000000`);
  return `city-${number}`;
}

/** True when touching pieces of one building across lots are in two buildings of the split. */
function splitsTouching(split: readonly string[][], acrossLots: readonly string[][]): boolean {
  const buildingOf = new Map(split.flatMap((ids, i) => ids.map((id) => [id, i] as const)));
  return acrossLots.some(
    (ids) => new Set(ids.map((id) => buildingOf.get(id)).filter((i) => i !== undefined)).size > 1
  );
}

/**
 * The outline of every Overture id, each in one row, and of every building the City adds: first the
 * groups with an Overture outline, by its id. An answer counts however sure its reader was. Answers
 * about a roof left over are not read here.
 */
export function chooseOutlines(i: ChoiceInput): { chosen: Chosen[]; report: ChoiceReport } {
  const chosen: Chosen[] = [];
  const report: ChoiceReport = {
    rules: {
      'city-alike': 0,
      'city-clearly': 0,
      'overture-clearly': 0,
      look: 0,
      'overture-kept': 0,
      'city-only': 0
    },
    staleAnswers: [],
    unanswered: [],
    toDraw: [],
    notAdded: [],
    low: [],
    splitsToLook: []
  };
  const areaOf = (id: string): number => {
    const m2 = i.cityAreaM2.get(id);
    if (m2 === undefined) throw new Error(`no area for the City outline ${id}`);
    return m2;
  };
  const byArea = (a: string, b: string): number => areaOf(b) - areaOf(a) || byText(a, b);
  const answers = new Map<string, OutlineAnswer>();
  for (const answer of i.answers) {
    if (answer.piece !== '') continue;
    const key = answerKey(answer.overture, answer.city);
    if (answers.has(key)) throw new Error(`two answers for ${key}`);
    answers.set(key, answer);
  }
  const used = new Set<string>();

  /** The City's outlines: the first building under an Overture id, the others under their own. */
  const takeCity = (
    g: OutlineGroup,
    large: readonly string[],
    key: string,
    why: Chosen['why'],
    choice: Choice | undefined
  ): void => {
    const main = g.overture.length === 1 ? g.overture[0] : i.mostShared(g);
    if (!g.overture.includes(main)) throw new Error(`${main} is not of the group ${key}`);
    const [first, ...further] = i.buildings(g, choice === 'join');
    for (const bid of g.overture)
      chosen.push(
        bid === main
          ? {
              bid,
              source: first.length > 1 ? 'city-joined' : 'city',
              why,
              cityIds: first,
              splitFrom: null
            }
          : { bid, source: 'none', why: 'taken-in', cityIds: [], splitFrom: null }
      );
    for (const cityIds of further)
      chosen.push({
        bid: cityBid([...cityIds].sort(byArea)[0]),
        source: 'city-only',
        why: 'split',
        cityIds,
        splitFrom: main
      });

    if (further.length === 0 || large.length < 2 || choice === 'join' || choice === 'split') return;
    if (large.reduce((sum, id) => sum + areaOf(id), 0) <= OUTLINES.joinLookM2) return;
    if (!splitsTouching([first, ...further], i.buildings(g, true))) return;
    const [a, b] = [...large].sort(byArea).slice(0, 2).map(i.heightM);
    if (a !== null && b !== null && Math.abs(a - b) < OUTLINES.joinLookStepM)
      report.splitsToLook.push(key);
  };

  /** A building only the City has. */
  const addCity = (id: string, choice: Choice | undefined): void => {
    if (areaOf(id) < OUTLINES.addMinM2)
      report.notAdded.push({ city: id, why: `under ${OUTLINES.addMinM2} m2` });
    else if (choice === 'add')
      chosen.push({
        bid: cityBid(id),
        source: 'city-only',
        why: 'answer:add',
        cityIds: [id],
        splitFrom: null
      });
    else report.notAdded.push({ city: id, why: choice ? `answer:${choice}` : 'no answer' });
  };

  const firstId = (g: OutlineGroup): string => g.overture[0] ?? g.city[0];
  const groups = [...i.groups].sort(
    (a, b) =>
      Number(a.overture.length === 0) - Number(b.overture.length === 0) ||
      byText(firstId(a), firstId(b))
  );
  for (const g of groups) {
    const large = g.city.filter((id) => areaOf(id) >= OUTLINES.smallCityM2);
    // small pieces alone are no City outline: one of them would shrink the building to a sliver
    const [hasOverture, hasCity] = [g.overture.length > 0, large.length > 0];
    const key = answerKey(g.overture, large);
    const ground = i.ground.get(g.id);
    if (!ground && hasOverture && hasCity) throw new Error(`no ground for the group ${key}`);
    const rule = ruleOf(
      hasOverture && !hasCity ? 'overture-only' : g.kind,
      ground ?? { cityM2: 0, overtureM2: 0, cityWrongM2: 0, overtureWrongM2: 0, differsM2: 0 }
    );
    report.rules[rule]++;

    const found = answers.get(key);
    const answer = found && found.seen === i.seen(g) ? found : undefined;
    if (answer) {
      used.add(key);
      if (answer.choice === 'neither') report.toDraw.push(key);
      if (answer.sure === 'low') report.low.push(key);
    } else if (rule === 'look' || rule === 'overture-clearly') report.unanswered.push(key);

    if (!hasOverture) {
      for (const id of g.city) addCity(id, answer?.choice);
      continue;
    }
    const why: Chosen['why'] = answer ? `answer:${answer.choice}` : rule;
    const all = (source: 'none' | 'overture'): void => {
      for (const bid of g.overture) chosen.push({ bid, source, why, cityIds: [], splitFrom: null });
    };
    const keepsOverture = answer
      ? answer.choice === 'overture' ||
        (answer.choice === 'neither' && answer.better === 'overture')
      : g.overture.length > 1 || rule === 'overture-clearly';
    if (answer?.choice === 'gone' || answer?.choice === 'drop') all('none');
    else if (!hasCity || keepsOverture) all('overture');
    else takeCity(g, large, key, why, answer?.choice);
  }

  report.staleAnswers = [...answers.keys()].filter((key) => !used.has(key));
  for (const list of [
    report.staleAnswers,
    report.unanswered,
    report.toDraw,
    report.low,
    report.splitsToLook
  ])
    list.sort(byText);
  return { chosen, report };
}
