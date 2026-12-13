/**
 * Union-find over string keys. The root of a set is its smallest key, so the result does not
 * depend on the order of unions.
 */
export class UnionFind {
  private readonly parent = new Map<string, string>();

  add(key: string): void {
    if (!this.parent.has(key)) this.parent.set(key, key);
  }

  has(key: string): boolean {
    return this.parent.has(key);
  }

  find(key: string): string {
    const parent = this.parent;
    if (!parent.has(key)) throw new Error(`union-find: unknown key ${key}`);
    let root = key;
    while (parent.get(root) !== root) root = parent.get(root)!;
    let x = key;
    while (x !== root) {
      const next = parent.get(x)!;
      parent.set(x, root);
      x = next;
    }
    return root;
  }

  union(a: string, b: string): void {
    const ra = this.find(a);
    const rb = this.find(b);
    if (ra === rb) return;
    if (ra < rb) this.parent.set(rb, ra);
    else this.parent.set(ra, rb);
  }

  /** Root to members, members sorted, roots in order. */
  groups(): Map<string, string[]> {
    const by = new Map<string, string[]>();
    for (const key of this.parent.keys()) {
      const root = this.find(key);
      const members = by.get(root);
      if (members) members.push(key);
      else by.set(root, [key]);
    }
    const out = new Map<string, string[]>();
    for (const root of [...by.keys()].sort(cmp)) out.set(root, by.get(root)!.sort(cmp));
    return out;
  }
}

const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
