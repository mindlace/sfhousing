import { namesHeld, type Index } from './things';
import { UnionFind } from './union-find';

export interface Join {
  a: string;
  b: string;
  kind: 'parent' | 'permit';
  claims: string[];
}
export interface Dangling {
  from: string;
  to: string;
  kind: 'parent' | 'permit';
  claim: string;
}
export interface Stated {
  /** Sorted by a, b. */
  joins: Join[];
  /** Permit key to the keys of the cases that name it, two or more. */
  contested: Map<string, string[]>;
  dangling: Dangling[];
  /** Every statement between two things held. */
  raw: UnionFind;
  /** Every thing, united by the joins only. */
  joined: UnionFind;
}

const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

export function stated(index: Index): Stated {
  const raw = new UnionFind();
  const joined = new UnionFind();
  for (const key of index.things.keys()) {
    raw.add(key);
    joined.add(key);
  }

  const dangling: Dangling[] = [];
  const pairs = new Map<string, Join>();
  const permitNames = new Map<string, Map<string, string[]>>(); // permit -> case -> claims

  const join = (from: string, to: string, kind: 'parent' | 'permit', claims: string[]) => {
    const [a, b] = from < to ? [from, to] : [to, from];
    const id = `${a}\u0000${b}\u0000${kind}`;
    const j = pairs.get(id);
    if (j) j.claims.push(...claims);
    else pairs.set(id, { a, b, kind, claims: [...claims] });
  };

  for (const s of index.statements) {
    if (s.from === s.to) continue;
    if (!namesHeld(index, s)) {
      dangling.push({ from: s.from, to: s.to, kind: s.kind, claim: s.claim });
      continue;
    }
    raw.union(s.from, s.to);
    if (s.kind === 'parent') {
      join(s.from, s.to, 'parent', [s.claim]);
      continue;
    }
    let cases = permitNames.get(s.to);
    if (!cases) permitNames.set(s.to, (cases = new Map()));
    const claims = cases.get(s.from);
    if (claims) claims.push(s.claim);
    else cases.set(s.from, [s.claim]);
  }

  const contested = new Map<string, string[]>();
  for (const permit of [...permitNames.keys()].sort(cmp)) {
    const cases = permitNames.get(permit)!;
    if (cases.size === 1) {
      const [[from, claims]] = [...cases];
      join(from, permit, 'permit', claims);
    } else contested.set(permit, [...cases.keys()].sort(cmp));
  }

  const joins = [...pairs.values()]
    .map((j) => ({ ...j, claims: [...new Set(j.claims)].sort(cmp) }))
    .sort((x, y) => cmp(x.a, y.a) || cmp(x.b, y.b) || cmp(x.kind, y.kind));
  for (const j of joins) joined.union(j.a, j.b);
  dangling.sort(
    (x, y) => cmp(x.from, y.from) || cmp(x.to, y.to) || cmp(x.kind, y.kind) || cmp(x.claim, y.claim)
  );
  return { joins, contested, dangling, raw, joined };
}
