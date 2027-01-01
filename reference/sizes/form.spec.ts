import { describe, expect, it } from 'vitest';
import {
  jobSizeSchema,
  lotShapeSchema,
  shapePieceSchema,
  spreadsSchema,
  thingSizeSchema,
  type Amount,
  type Spread,
  type ThingSize
} from './form';

const amount = (squareFeet: number, low: number, high: number): Amount => ({
  squareFeet,
  low,
  high,
  mark: 'stated',
  source: 'planning',
  from: ['case:2015.001']
});

const thing = (more: Partial<ThingSize> = {}): ThingSize => ({
  thing: 'permit:201501019999',
  side: 'after',
  total: amount(1000, 800, 1200),
  byUse: { housing: amount(900, 700, 1100), retail: amount(100, 50, 200) },
  parking: null,
  flags: [],
  ...more
});

const takes = (t: unknown): boolean => thingSizeSchema.safeParse(t).success;

describe('an amount', () => {
  const alone = (a: Amount) => thing({ total: a, byUse: { unknown: a } });

  it('refuses an amount whose low or high is the size itself', () => {
    expect(takes(alone(amount(100, 80, 120)))).toBe(true);
    expect(takes(alone(amount(100, 100, 120)))).toBe(false);
    expect(takes(alone(amount(100, 80, 100)))).toBe(false);
  });

  it('allows an amount of 0 with a low and high of 0', () => {
    const none = amount(0, 0, 0);
    expect(takes(thing({ byUse: { housing: amount(1000, 800, 1200), office: none } }))).toBe(true);
  });
});

describe('the source behind a size that is a whole total', () => {
  const of = (more: Partial<Amount>) => {
    const a = { ...amount(1000, 800, 1200), ...more };
    return takes(thing({ total: amount(1000, 800, 1200), byUse: { housing: a } }));
  };

  it('is named by a use or a move that takes the total', () => {
    expect(of({ source: 'one-use', basis: 'roll' })).toBe(true);
    expect(of({ source: 'whole-building', basis: 'by-hand' })).toBe(true);
    expect(of({ source: 'one-use' })).toBe(false);
    expect(of({ source: 'whole-building' })).toBe(false);
  });

  it('is a source that gave the total, and is named nowhere else', () => {
    expect(of({ source: 'one-use', basis: 'whole-building' })).toBe(false);
    expect(of({ source: 'whole-building', basis: 'one-use' })).toBe(false);
    expect(of({ source: 'roll', basis: 'roll' })).toBe(false);
  });
});

describe('a thing', () => {
  it('refuses a thing whose uses do not add up to its total', () => {
    const of = (retail: number) =>
      thing({ byUse: { housing: amount(900, 700, 1100), retail: amount(retail, 50, 200) } });
    expect(takes(of(101))).toBe(true);
    expect(takes(of(102))).toBe(false);
    expect(takes(thing({ byUse: {} }))).toBe(false);
  });

  it('refuses a thing with neither a total nor a reason', () => {
    const bare = { total: null, byUse: {} };
    expect(takes(thing(bare))).toBe(false);
    expect(takes(thing({ ...bare, none: 'no-source' }))).toBe(true);
  });

  it('takes a thing whose figure from Planning could not be shared', () => {
    const unshared = { total: null, byUse: {}, none: 'not-shared', flags: ['planning-not-shared'] };
    expect(takes({ ...thing(), ...unshared })).toBe(true);
    const outside = {
      flags: [
        'footprint-set-aside',
        'planning-over-band',
        'lot-set-aside',
        'cost-apart',
        'planning-more-homes',
        'lot-outside-band'
      ]
    };
    expect(takes({ ...thing(), ...outside })).toBe(true);
  });

  it('refuses a thing with both a total and a reason for none', () => {
    expect(takes(thing({ none: 'no-source' }))).toBe(false);
  });

  it('refuses uses on a thing with no total', () => {
    expect(takes(thing({ total: null, none: 'no-source' }))).toBe(false);
  });

  it('gives a thing that repeats another floor no size of its own', () => {
    const sameAs = 'permit:201401019999';
    expect(takes(thing({ total: null, byUse: {}, sameAs }))).toBe(true);
    expect(takes(thing({ sameAs }))).toBe(false);
    expect(takes(thing({ total: null, sameAs }))).toBe(false);
    expect(takes(thing({ total: null, byUse: {}, sameAs, none: 'no-source' }))).toBe(false);
  });

  it('takes a garage: a total of 0 by its form, no use, and its parking apart', () => {
    const total: Amount = { ...amount(0, 0, 0), source: 'form', from: ['form:permit:1'] };
    const garage = { total, byUse: {}, parking: amount(1000, 800, 1200) };
    expect(takes(thing(garage))).toBe(true);
    expect(takes(thing({ ...garage, parking: null }))).toBe(true);
    expect(takes(thing({ ...garage, byUse: { unknown: amount(1000, 800, 1200) } }))).toBe(false);
  });

  it('gives a use that is the whole total the low and high of the total', () => {
    expect(takes(thing({ byUse: { housing: amount(1000, 800, 1200) } }))).toBe(true);
    expect(takes(thing({ byUse: { housing: amount(1000, 900, 1200) } }))).toBe(false);
    expect(takes(thing({ byUse: { housing: amount(1000, 800, 1300) } }))).toBe(false);
  });

  it('refuses a key that is not in the form', () => {
    expect(takes({ ...thing(), stories: 4 })).toBe(false);
  });
});

describe('the other rows', () => {
  const job = {
    id: 'permit:201501019999',
    permits: ['201501019999'],
    projects: [],
    state: 'open',
    added: { office: amount(100, 80, 120) },
    removed: {},
    moved: [],
    flags: []
  };
  const takesJob = (more: object = {}): boolean =>
    jobSizeSchema.safeParse({ ...job, ...more }).success;

  it('takes a job with its moves, and refuses a use that is not one', () => {
    const moved = [{ from: 'parking', to: 'housing', amount: null, none: 'no-source' }];
    expect(takesJob({ moved, notCounted: 'same-rooms' })).toBe(true);
    expect(takesJob({ added: { lab: amount(100, 80, 120) } })).toBe(false);
  });

  it('refuses a move without exactly one of an amount and a reason', () => {
    const move = { from: 'office', to: 'housing' };
    const moving = (more: object) => takesJob({ moved: [{ ...move, ...more }] });
    expect(moving({ amount: amount(100, 80, 120) })).toBe(true);
    expect(moving({ amount: null })).toBe(false);
    expect(moving({ amount: amount(100, 80, 120), none: 'no-source' })).toBe(false);
  });

  it('refuses a job that changes nothing and does not say why', () => {
    const empty = { added: {}, removed: {}, moved: [] };
    expect(takesJob(empty)).toBe(false);
    expect(takesJob({ ...empty, none: 'no-source' })).toBe(true);
    expect(takesJob({ ...empty, notCounted: 'no-change' })).toBe(true);
    expect(takesJob({ notCounted: 'floor-of-a-building' })).toBe(true);
    expect(takesJob({ ...empty, flags: ['cost-too-low'] })).toBe(true);
    // Its floor stands under `moved`, so there is a move.
    expect(takesJob({ ...empty, flags: ['told-as-moved'] })).toBe(false);
  });

  it('refuses an amount that names nothing it is from', () => {
    expect(takesJob({ added: { office: { ...amount(100, 80, 120), from: [] } } })).toBe(false);
  });

  it('refuses a lot shape of no width', () => {
    const lot = { lot: '3708096', squareFeet: 10, low: 10, high: 10 };
    expect(lotShapeSchema.safeParse(lot).success).toBe(false);
    expect(lotShapeSchema.safeParse({ ...lot, low: 5, high: 20 }).success).toBe(true);
    const nothing = { ...lot, squareFeet: 0, low: 0, high: 0 };
    expect(lotShapeSchema.safeParse(nothing).success).toBe(false);
  });

  it('takes a shape piece with or without the lot that holds the same mesh', () => {
    const piece = {
      lot: '3708096',
      building: 'a',
      volume: 10,
      footprint: 2,
      top: 5,
      afterFlight: false
    };
    const takesPiece = (p: object) => shapePieceSchema.safeParse(p).success;
    expect(takesPiece(piece)).toBe(true);
    expect(takesPiece({ ...piece, sameAs: '3708095' })).toBe(true);
    expect(takesPiece({ ...piece, sameAs: '' })).toBe(false);
  });

  it('refuses a spread of no width', () => {
    const spread: Spread = { n: 10, middle: 1, low: 0.8, high: 1.2, truthOverSizes: 1.1 };
    const pair = { 'homes-only': spread, other: spread };
    const dollars = { n: 100, holds: 0.98, low: 50, high: 500 };
    const spreads = {
      heightPerFloor: { 'homes-only': 3.4, other: 4 },
      planning: { 'homes-only': { ownError: 0.1 }, other: { ownError: 0.1 } },
      roll: pair,
      shape: pair,
      footprint: pair,
      share: spread,
      lotShare: spread,
      statedShare: spread,
      housingPerHome: { n: 100, holds: 0.98, low: 300, high: 2_000 },
      costPerFoot: { decades: { '2010': dollars }, all: dollars },
      groundFloor: spread,
      added: { words: spread, stories: spread, rollChange: spread },
      moved: { rollChange: spread },
      allocation: spread,
      energy: spread
    };
    expect(spreadsSchema.safeParse(spreads).success).toBe(true);
    const flat = { ...spreads, share: { ...spread, low: 1, high: 1 } };
    expect(spreadsSchema.safeParse(flat).success).toBe(false);
    const unsummed = { ...spreads, share: { ...spread, truthOverSizes: 0 } };
    expect(spreadsSchema.safeParse(unsummed).success).toBe(false);
    const closed = { ...spreads, housingPerHome: { n: 100, holds: 0.98, low: 300, high: 300 } };
    expect(spreadsSchema.safeParse(closed).success).toBe(false);
    const year = { ...spreads, costPerFoot: { decades: { '2013': dollars }, all: dollars } };
    expect(spreadsSchema.safeParse(year).success).toBe(false);
  });
});
