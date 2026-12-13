import { join } from 'node:path';
import type { DerivedItem, Subject } from '../lib/claim';
import {
  readBuckets,
  readJson,
  writeBuckets,
  writeJson,
  yearOf,
  type FileEntry
} from '../lib/store';
import type { JevAnswer, JevReply } from './jev';
import {
  PAIR_QUESTIONS,
  RELATIONS,
  type JevRequest,
  type Questions,
  type Relation
} from './questions';
import { thingKey } from './things';

/** The reply cannot be read as answers to the request: no judgment is written for it. */
export class BadReply extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BadReply';
  }
}

const isProbability = (v: unknown): v is number =>
  typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1;

/** `probabilities` holding exactly `keys`, each a probability. */
function probabilities(name: string, v: unknown, keys: string[]): Record<string, number> {
  if (!v || typeof v !== 'object' || Array.isArray(v))
    throw new BadReply(`${name}: probabilities is not an object`);
  const got = v as Record<string, unknown>;
  const have = Object.keys(got).sort().join(',');
  if (have !== [...keys].sort().join(','))
    throw new BadReply(
      `${name}: probabilities are for ${have || 'nothing'}, not ${keys.join(',')}`
    );
  const out: Record<string, number> = {};
  for (const k of keys) {
    if (!isProbability(got[k])) throw new BadReply(`${name}: probability of ${k} is not 0 to 1`);
    out[k] = got[k];
  }
  return out;
}

/** Each question answered in its own type, every probability a number from 0 to 1, a choice among
 *  the criteria, `model` equal to the one asked. Throws BadReply saying what is wrong. */
export function readAnswers(reply: JevReply, req: JevRequest): Record<string, JevAnswer> {
  if (!reply || typeof reply !== 'object') throw new BadReply('the reply is not an object');
  if (reply.model !== req.model)
    throw new BadReply(`answered by ${String(reply.model)}, not ${req.model}`);
  const answers = reply.answers;
  if (!answers || typeof answers !== 'object' || Array.isArray(answers))
    throw new BadReply('the reply has no answers');
  const out: Record<string, JevAnswer> = {};
  for (const [name, question] of Object.entries(req.questions)) {
    const a = answers[name] as Record<string, unknown> | undefined;
    if (!a || typeof a !== 'object') throw new BadReply(`${name}: not answered`);
    if (a.type !== question.type)
      throw new BadReply(`${name}: answered as ${String(a.type)}, asked as ${question.type}`);
    if (question.type === 'noul') {
      if (!isProbability(a.noul)) throw new BadReply(`${name}: noul is not 0 to 1`);
      out[name] = { type: 'noul', noul: a.noul };
    } else if (question.type === 'choice') {
      const options = Object.keys(question.criteria);
      if (typeof a.choice !== 'string' || !options.includes(a.choice))
        throw new BadReply(`${name}: choice ${String(a.choice)} is not among the criteria`);
      if (!isProbability(a.confidence)) throw new BadReply(`${name}: confidence is not 0 to 1`);
      out[name] = {
        type: 'choice',
        choice: a.choice,
        confidence: a.confidence,
        probabilities: probabilities(name, a.probabilities, options)
      };
    } else {
      const top = question.criteria.length - 1;
      if (typeof a.score !== 'number' || !Number.isFinite(a.score) || a.score < 0 || a.score > top)
        throw new BadReply(`${name}: score is not 0 to ${top}`);
      if (!isProbability(a.confidence)) throw new BadReply(`${name}: confidence is not 0 to 1`);
      const levels = question.criteria.map((_, i) => String(i));
      out[name] = {
        type: 'score',
        score: a.score,
        confidence: a.confidence,
        probabilities: probabilities(name, a.probabilities, levels)
      };
    }
  }
  return out;
}

const NOULS = PAIR_QUESTIONS.filter(
  (n) => n !== 'relation' && n !== 'same_building'
) as readonly string[];

/** The recorded judgment of one pair. `a` and `b` may come in either order. A pair answered in
 *  long context carries `values.long: 'true'`. */
export function judgmentItem(o: {
  a: Subject;
  b: Subject;
  rules: string[];
  hash: string;
  answers: Record<string, JevAnswer>;
  q: Questions;
  day: string;
  from: string[];
  /** Answered in long context: `values.long` is 'true'; absent otherwise. */
  long?: boolean;
}): DerivedItem {
  const swap = thingKey(o.b) < thingKey(o.a);
  const [about, link] = swap ? [o.b, o.a] : [o.a, o.b];
  const from = swap ? [...o.from].reverse() : [...o.from];
  const relation = o.answers.relation;
  const building = o.answers.same_building;
  if (relation?.type !== 'choice' || building?.type !== 'score')
    throw new Error('judgmentItem: answers lack relation or same_building');
  const figures: Record<string, number> = {};
  for (const r of RELATIONS) figures[`relation.${r}`] = relation.probabilities[r];
  figures['relation.confidence'] = relation.confidence;
  for (const n of NOULS) {
    const a = o.answers[n];
    if (a?.type !== 'noul') throw new Error(`judgmentItem: answers lack ${n}`);
    figures[n] = a.noul;
  }
  // From 0, a different building, to 1, the same: the third level plus half the second.
  figures.same_building = building.probabilities['2'] + building.probabilities['1'] / 2;
  figures['same_building.confidence'] = building.confidence;
  return {
    id: `judgment#${o.hash.slice(0, 16)}`,
    origin: 'derived',
    about: { type: about.type, id: about.id },
    event: 'judgment',
    when: { day: o.day },
    rawWhen: null,
    implausible: null,
    figures,
    values: {
      state: o.hash,
      model: o.q.model,
      questions: String(o.q.version),
      rules: o.rules.join(','),
      relation: relation.choice,
      ...(o.long ? { long: 'true' } : {})
    },
    link: { type: link.type, id: link.id },
    rule: { id: 'judge/jev', version: o.q.version },
    from
  };
}

export interface Answers {
  relation: Relation;
  p: Record<Relation, number>;
  records_say: number;
  same_work: number;
  takes_place: number;
  same_building: number;
  earlier_built: number;
  earlier_stopped: number;
}

export function answersOf(item: DerivedItem): Answers {
  const f = item.figures;
  const p = Object.fromEntries(RELATIONS.map((r) => [r, f[`relation.${r}`]])) as Record<
    Relation,
    number
  >;
  return {
    relation: item.values.relation as Relation,
    p,
    records_say: f.records_say,
    same_work: f.same_work,
    takes_place: f.takes_place,
    same_building: f.same_building,
    earlier_built: f.earlier_built,
    earlier_stopped: f.earlier_stopped
  };
}

interface JudgmentsManifest {
  form: 1;
  files: FileEntry[];
}
const judgmentsDir = (dataDir: string): string => join(dataDir, 'judgments');
const MANIFEST = 'manifest.json';

/** Every recorded judgment by `values.state`; empty when there are none. */
export function readJudgments(dataDir: string): Map<string, DerivedItem> {
  const dir = judgmentsDir(dataDir);
  const m = readJson<JudgmentsManifest>(join(dir, MANIFEST));
  const out = new Map<string, DerivedItem>();
  if (!m) return out;
  for (const i of readBuckets(dir, m.files)) out.set(i.values.state, i as DerivedItem);
  return out;
}

/** The later year of the two ids; an id with no year does not count. */
function bucketOf(item: DerivedItem): string {
  const years = [yearOf(item.about.id), yearOf(item.link!.id)].filter((y) => y !== 'other');
  return years.length === 0 ? 'other' : years.sort().at(-1)!;
}

/** Writes `<dataDir>/judgments/`: a bucket a year and the manifest; an unchanged bucket is left. */
export function writeJudgments(dataDir: string, items: DerivedItem[]): void {
  const dir = judgmentsDir(dataDir);
  const buckets = new Map<string, DerivedItem[]>();
  for (const i of items) {
    const b = bucketOf(i);
    const list = buckets.get(b);
    if (list) list.push(i);
    else buckets.set(b, [i]);
  }
  const before = readJson<JudgmentsManifest>(join(dir, MANIFEST))?.files ?? [];
  const files = writeBuckets(dir, buckets, before);
  const manifest: JudgmentsManifest = { form: 1, files };
  writeJson(join(dir, MANIFEST), manifest);
}

const repeatsDir = (dataDir: string): string => join(dataDir, 'repeats');

/** The pairs asked a second time (`reference/data/repeats/`), by `values.state`; empty when none. */
export function readRepeats(dataDir: string): Map<string, DerivedItem> {
  const dir = repeatsDir(dataDir);
  const m = readJson<JudgmentsManifest>(join(dir, MANIFEST));
  const out = new Map<string, DerivedItem>();
  if (!m) return out;
  for (const i of readBuckets(dir, m.files)) out.set(i.values.state, i as DerivedItem);
  return out;
}

/** Writes `<dataDir>/repeats/all.ndjson.br` and its manifest; ids are `repeat#<16 hex>`. */
export function writeRepeats(dataDir: string, items: DerivedItem[]): void {
  const dir = repeatsDir(dataDir);
  const renamed = items.map((i) => ({ ...i, id: `repeat#${i.values.state.slice(0, 16)}` }));
  const before = readJson<JudgmentsManifest>(join(dir, MANIFEST))?.files ?? [];
  const files = writeBuckets(dir, new Map([['all', renamed]]), before);
  writeJson(join(dir, MANIFEST), { form: 1, files } satisfies JudgmentsManifest);
}
