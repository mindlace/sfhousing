import { describe, expect, it } from 'vitest';
import { UnionFind } from './union-find';

describe('UnionFind', () => {
  it('roots a set at its smallest key whatever the order of unions', () => {
    const pairs: [string, string][] = [
      ['c', 'b'],
      ['b', 'd'],
      ['e', 'a']
    ];
    const build = (order: [string, string][]) => {
      const u = new UnionFind();
      for (const k of 'abcde') u.add(k);
      for (const [x, y] of order) u.union(x, y);
      return u;
    };
    const one = build(pairs);
    const two = build([...pairs].reverse());
    for (const k of 'abcde') expect(one.find(k)).toBe(two.find(k));
    expect(one.find('d')).toBe('b');
    expect(one.find('e')).toBe('a');
    expect([...one.groups()]).toEqual([
      ['a', ['a', 'e']],
      ['b', ['b', 'c', 'd']]
    ]);
  });

  it('knows its keys and refuses an unknown one', () => {
    const u = new UnionFind();
    u.add('x');
    u.add('x');
    expect(u.has('x')).toBe(true);
    expect(u.has('y')).toBe(false);
    expect(() => u.find('y')).toThrow(/unknown key/);
  });
});
