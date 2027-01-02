import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { currentCommand, type Made } from './current';
import { dataDir as dataIn, pack, readJson, unpack } from './lib/store';
import { repoRoot } from './test/fixture';

// A copy of the committed data, each fault put back after it is told.
let dataDir: string;
beforeAll(() => {
  dataDir = join(mkdtempSync(join(tmpdir(), 'sfh-current-')), 'data');
  cpSync(dataIn(repoRoot), dataDir, { recursive: true });
});
afterAll(() => rmSync(join(dataDir, '..'), { recursive: true, force: true }));

function told(made: Made) {
  const out: string[] = [];
  const err: string[] = [];
  const io = { out: (l: string) => void out.push(l), err: (l: string) => void err.push(l) };
  return { code: currentCommand(made, { repoRoot, dataDir, ...io }), out, err };
}

/** What is told with a file of the copy changed. */
function toldWith(made: Made, file: string, change: (bytes: Buffer) => Buffer | null) {
  const path = join(dataDir, file);
  const was = readFileSync(path);
  const now = change(was);
  if (now === null) rmSync(path);
  else writeFileSync(path, now);
  try {
    return told(made);
  } finally {
    writeFileSync(path, was);
  }
}

const firstOf = (manifest: string, folder: string): string => {
  const m = readJson<Record<string, unknown> & { files?: Record<string, unknown> }>(
    join(dataIn(repoRoot), manifest)
  )!;
  return ((m.files ?? m)[folder] as { bucket: string }[])[0].bucket;
};
const CASES: [Made, string, string][] = [
  ['group', 'groups', `groups/links/${firstOf('groups/manifest.json', 'links')}.ndjson.br`],
  ['group', 'groups', 'groups/list.json.br'],
  [
    'history',
    'history/things',
    `history/things/events/${firstOf('history/things/manifest.json', 'events')}.ndjson.br`
  ],
  [
    'history',
    'history/projects',
    `history/projects/members/${firstOf('history/projects/manifest.json', 'members')}.ndjson.br`
  ],
  ['sizes', 'sizes', `sizes/jobs/${firstOf('sizes/manifest.json', 'jobs')}.ndjson.br`]
];

describe('the committed data by their keys', () => {
  it.each(['group', 'history', 'sizes'] as const)('%s is current as committed', (made) => {
    expect(told(made)).toEqual({
      code: 0,
      out: [`${made}: every key and file is current`],
      err: []
    });
  });

  it.each(CASES)('%s tells of a stale key in %s and a changed file, %s', (made, folder, file) => {
    const run = `run npx tsx reference/cli.ts ${made}`;
    const edited = toldWith(made, file, (b) =>
      pack(Buffer.concat([unpack(b, file), Buffer.from(' ')]), 1)
    );
    expect(edited.code).toBe(1);
    expect(edited.err).toEqual([`reference/data/${file}: not as its manifest has it`, run]);
    expect(toldWith(made, file, () => null).err).toEqual([`reference/data/${file}: missing`, run]);

    const stale = toldWith(made, `${folder}/manifest.json`, (b) =>
      Buffer.from(b.toString().replace(/^( {2}"key": ")[0-9a-f]{16}/m, '$10000000000000000'))
    );
    expect(stale.code).toBe(1);
    expect(stale.err[0]).toBe(`reference/data/${folder}: its inputs or its code changed`);
  });

  it('tells of evidence that is not as its manifest has it', () => {
    const file = 'evidence/hand-offices-lost/';
    const { sources } = readJson<{ sources: { id: string; files: { bucket: string }[] }[] }>(
      join(dataDir, 'evidence/manifest.json')
    )!;
    const { bucket } = sources.find((s) => s.id === 'hand-offices-lost')!.files[0];
    const got = toldWith('group', `${file}${bucket}.ndjson.br`, () => Buffer.from('not brotli'));
    expect(got.err[0]).toBe(
      `reference/data/${file}${bucket}.ndjson.br: not as its manifest has it`
    );
  });

  it('tells when the answers the sizes rest on change', () => {
    const got = toldWith('sizes', 'sizes/energy.json', (b) => Buffer.concat([b, Buffer.from(' ')]));
    expect(got.err).toEqual([
      'reference/data/sizes: its inputs or its code changed',
      'run npx tsx reference/cli.ts sizes'
    ]);
  });
});
