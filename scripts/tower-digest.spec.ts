import { describe, expect, it } from 'vitest';
import { differences, digestOf } from './tower-digest';

const full = { shape: 's', solids: 'o', mesh: 'm', pieces: 'p' };

describe('digestOf', () => {
  it('tells two lists apart that join to the same bytes', () => {
    expect(digestOf(['ab', 'c'])).not.toBe(digestOf(['a', 'bc']));
    expect(digestOf(['ab', 'c'])).toBe(digestOf(['ab', new TextEncoder().encode('c')]));
  });
});

describe('differences', () => {
  it('names a file whose pieces differ, one that is new and one that is gone', () => {
    const old = { 'c.json': full, 'a.json': full };
    const now = { 'b.json': full, 'a.json': { ...full, pieces: 'q' } };
    expect(differences(old, now)).toEqual(['a.json: pieces', 'b.json: new', 'c.json: gone']);
    expect(differences(old, structuredClone(old))).toEqual([]);
  });

  it('compares only what both have', () => {
    const quick = { shape: 's', solids: 'o' };
    expect(differences({ 'a.json': full }, { 'a.json': quick })).toEqual([]);
    expect(differences({ 'a.json': quick }, { 'a.json': full })).toEqual([]);
    expect(differences({ 'a.json': full }, { 'a.json': { shape: 't', solids: 'u' } })).toEqual([
      'a.json: shape, solids'
    ]);
  });
});
