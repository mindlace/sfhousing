import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { sharedCache } from '../pipeline/lib/cache-root';
import { findingsCommand, pdftotextOnPath } from './group/findings';
import { groupCommand, groupsKeyCommand } from './group/run';
import { judgeCommand } from './group/judge';
import { knownCommand } from './group/known';
import { buildEvidence, loadInputs } from './lib/build';
import { CannotRun } from './lib/cannot-run';
import { claimsCommand, coverageCommand, keyCommand } from './lib/coverage';
import { fetchCommand } from './lib/fetch';
import { nodeFetcher } from './lib/http';
import { READERS } from './lib/registry';
import { dataDir } from './lib/store';
import { lotsCommand, lotsKeyCommand } from './lots/run';

const USAGE =
  'usage: npx tsx reference/cli.ts fetch [--refresh] [<id>...] | build [--force]' +
  ' | key [--files evidence|lots|groups] | coverage [--markdown] | claims <type:id> | claims --find <text>' +
  ' | judge [--dry-run] [--repeat] [--limit <n>] [--concurrency <n>] | known [import-refiles]' +
  ' | findings list | findings fetch <url> | findings import-multiphase' +
  ' | findings import-worked <case id>... | group [--check]';

const io = { out: (l: string) => console.log(l), err: (l: string) => console.error(l) };

/** Runs one command and returns the exit code: 0 ran, 1 a fetch failed, 2 could not run. */
export async function main(argv: string[]): Promise<number> {
  const [command, ...rest] = argv;
  const repoRoot = resolve(import.meta.dirname, '..');
  if (command === 'fetch') {
    const refresh = rest.includes('--refresh');
    return fetchCommand({
      repoRoot,
      dataDir: dataDir(repoRoot),
      ids: rest.filter((a) => a !== '--refresh'),
      rawDir: sharedCache().raw,
      http: nodeFetcher,
      refresh,
      ...io
    });
  }
  if (command === 'key') {
    const files = rest[0] === '--files';
    if (files && rest[1] !== 'evidence' && rest[1] !== 'lots' && rest[1] !== 'groups') {
      console.error(`key --files takes evidence, lots or groups\n${USAGE}`);
      return 2;
    }
    const at = { repoRoot, dataDir: dataDir(repoRoot) };
    if (files && rest[1] === 'lots') return lotsKeyCommand({ ...at, files, ...io });
    if (files && rest[1] === 'groups') return groupsKeyCommand({ ...at, files, ...io });
    const code = await keyCommand({ ...at, files, ...io });
    if (files || code !== 0) return code;
    // The lots and groups lines follow the evidence's, except when only its files are asked for.
    const lots = lotsKeyCommand({ ...at, files: false, ...io });
    return lots === 0 ? groupsKeyCommand({ ...at, files: false, ...io }) : lots;
  }
  if (command === 'build') {
    try {
      const built = await buildEvidence({
        repoRoot,
        dataDir: dataDir(repoRoot),
        rawDir: sharedCache().raw,
        inputs: loadInputs(repoRoot),
        readers: READERS,
        force: rest.includes('--force'),
        out: io.out
      });
      console.log(built.key);
      return 0;
    } catch (e) {
      if (!(e instanceof CannotRun)) throw e;
      console.error(e.message);
      return 2;
    }
  }
  if (command === 'lots') {
    return lotsCommand({
      repoRoot,
      dataDir: dataDir(repoRoot),
      rawDir: sharedCache().raw,
      force: rest.includes('--force'),
      ...io
    });
  }
  if (command === 'judge') {
    return judgeCommand({
      repoRoot,
      dataDir: dataDir(repoRoot),
      rawDir: sharedCache().raw,
      args: rest,
      env: process.env,
      // The one clock read of the step, taken once: the day asked, in UTC like a lock's retrievedAt.
      today: new Date().toISOString().slice(0, 10),
      ...io
    });
  }
  if (command === 'findings') {
    return findingsCommand({
      repoRoot,
      dataDir: dataDir(repoRoot),
      rawDir: sharedCache().raw,
      args: rest,
      http: nodeFetcher,
      pdftotext: (path) => pdftotextOnPath(path, { warn: io.err }),
      ...io
    });
  }
  if (command === 'group') {
    const check = rest.includes('--check');
    if (rest.some((a) => a !== '--check')) {
      console.error(`group takes --check only\n${USAGE}`);
      return 2;
    }
    return groupCommand({ repoRoot, dataDir: dataDir(repoRoot), check, ...io });
  }
  if (command === 'known') {
    return knownCommand({ repoRoot, dataDir: dataDir(repoRoot), args: rest, ...io });
  }
  if (command === 'coverage') {
    return coverageCommand({
      dataDir: dataDir(repoRoot),
      markdown: rest.includes('--markdown'),
      ...io
    });
  }
  if (command === 'claims') {
    const find = rest[0] === '--find';
    return claimsCommand({
      dataDir: dataDir(repoRoot),
      ...(find ? { find: rest.slice(1).join(' ') } : { subject: rest[0] ?? '' }),
      ...io
    });
  }
  console.error(command ? `unknown command: ${command}\n${USAGE}` : USAGE);
  return 2;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (e) => {
      console.error(e instanceof Error ? e.message : String(e));
      process.exit(2);
    }
  );
}
