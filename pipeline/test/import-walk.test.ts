import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { runtimeModules } from './helpers/import-walk';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

/** What a walk from `a.ts` reaches in a folder of `files`. */
function walked(files: Record<string, string>): string[] {
  const root = mkdtempSync(join(tmpdir(), 'sfh-walk-'));
  roots.push(root);
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, name)), { recursive: true });
    writeFileSync(join(root, name), text);
  }
  return [...runtimeModules(root, ['a.ts'], () => true)].sort();
}

describe('runtimeModules', () => {
  it('follows an import call with a literal, wherever it stands', () => {
    const b = "export const load = async () => (await import('./c')).c;";
    expect(walked({ 'a.ts': "import './b';", 'b.ts': b, 'c.ts': '', 'd.ts': '' })).toEqual([
      'a.ts',
      'b.ts',
      'c.ts'
    ]);
  });

  it('follows a URL beside the module: a worker, a file it reads', () => {
    const a =
      "new Worker(new URL('./b.ts', import.meta.url)); read(new URL('./c.json', import.meta.url));" +
      "new URL('./d.ts', 'https://example.org');";
    expect(walked({ 'a.ts': a, 'b.ts': '', 'c.json': '{}', 'd.ts': '' })).toEqual([
      'a.ts',
      'b.ts',
      'c.json'
    ]);
  });

  it('leaves out a URL that names a folder or no file yet, whose files are not imports', () => {
    const a = "new URL('..', import.meta.url); new URL('./made.json', import.meta.url);";
    expect(walked({ 'a.ts': a, 'b.ts': '' })).toEqual(['a.ts']);
  });

  it('drops the ending that says how Vite gives a file', () => {
    const a =
      "import b from './b.json?raw'; import c from './c.glb?url'; import D from './d?worker';";
    expect(walked({ 'a.ts': a, 'b.json': '{}', 'c.glb': '', 'd.ts': '' })).toEqual([
      'a.ts',
      'b.json',
      'c.glb',
      'd.ts'
    ]);
  });

  it('follows the scripts of a component', () => {
    const b = `<script lang="ts" module>import './c';</script>\n<script lang="ts">import './d';</script>\n<p>import './e'</p>`;
    expect(
      walked({ 'a.ts': "import './b.svelte';", 'b.svelte': b, 'c.ts': '', 'd.ts': '' })
    ).toEqual(['a.ts', 'b.svelte', 'c.ts', 'd.ts']);
  });

  it('takes no text and no type for an import', () => {
    const a =
      "import type { B } from './b'; type C = import('./c').C; const s = `import './d'`; import 'zod';";
    expect(walked({ 'a.ts': a, 'b.ts': '', 'c.ts': '', 'd.ts': '' })).toEqual(['a.ts']);
  });

  it('throws on an import that names no file', () => {
    expect(() => walked({ 'a.ts': "import './gone';" })).toThrow('./gone in a.ts');
    expect(() => walked({ 'a.ts': "void import('./gone');" })).toThrow('./gone in a.ts');
  });
});
