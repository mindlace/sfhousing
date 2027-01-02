import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { sharedCache } from '../pipeline/lib/cache-root';
import { archiveCommand, restoreCommand } from './archive';
import { against, projectsOfMembers } from './group/against';
import { findingsCommand, pdftotextOnPath } from './group/findings';
import { judgeCommand } from './group/judge';
import { knownCommand } from './group/known';
import { groupReport } from './group/report';
import { groupCommand, groupsKeyCommand } from './group/run';
import { showCommand } from './group/show';
import { worklistCommand } from './group/worklist';
import { askCommand, knownHomesCommand } from './history/ask';
import {
  areaCheckCommand,
  areaJobsCommand,
  areaMissingCommand,
  areaWordsAskCommand,
  areaWordsKnownCommand
} from './history/ask-area';
import { spaceAskCommand, spaceKnownCommand } from './history/ask-space';
import { structureAskCommand, structureKnownCommand } from './history/ask-structure';
import { reportOf } from './history/report';
import { historyCommand, historyKeyCommand } from './history/run';
import { sampleHistoryCommand, showHistoryCommand } from './history/show';
import { checkCommand } from './imagery/check';
import { greennessCommand } from './imagery/greenness';
import { imageryListCommand } from './imagery/list-command';
import { SITE_FILES } from './imagery/load';
import { TAKE_ROLES, takeCommand, type TakeRole } from './imagery/take';
import { imageryCacheDir, prepareCommand } from './imagery/prepare';
import { buildEvidence, loadInputs } from './lib/build';
import { CannotRun } from './lib/cannot-run';
import { claimsCommand, coverageCommand, keyCommand } from './lib/coverage';
import { fetchCommand } from './lib/fetch';
import { nodeFetcher } from './lib/http';
import { PLUMBING } from './lib/plumbing';
import { READERS } from './lib/registry';
import { dataDir } from './lib/store';
import { lotsCommand, lotsKeyCommand } from './lots/run';
import { sizesCommand } from './sizes/cli';
import { sizesKeyCommand } from './sizes/key';
import { isAsOnMain, type Reads } from './unchanged';

const USAGE =
  'usage: npx tsx reference/cli.ts fetch [--refresh] [<id>...] | archive | restore' +
  ' | build [--force]' +
  ' | lots [--force] | key [--files evidence|lots|groups|history-things|history-projects|sizes] | coverage [--markdown] | claims <type:id> | claims --find <text>' +
  ' | judge [--dry-run] [--repeat] [--limit <n>] [--concurrency <n>] | known [import-refiles]' +
  ' | findings list | findings fetch <url> | findings import-multiphase' +
  ' | findings import-worked <case id>... | group [--check] [--markdown] [--against <dir>]' +
  ' | worklist [--top <n>] [--json] [<case id>] | show <project id | type:id> | show <type:id> <type:id>' +
  ' | history [--check] [--force] [--markdown] [--unsure] | history ask [--dry-run] [--concurrency <n>]' +
  ' | history known [--sample [--seed <n>]]' +
  ' | history structure ask [--dry-run] [--concurrency <n>]' +
  ' | history structure known [--sample [--seed <n>]]' +
  ' | history area ask [--dry-run] [--concurrency <n>]' +
  ' | history area known [--sample [--seed <n>]] | history area known --state <permit>...' +
  ' | history area words ask [--dry-run] [--concurrency <n>]' +
  ' | history area words known [--sample [--seed <n>]]' +
  ' | history area check | history area jobs [--top <n>] | history area missing' +
  ' | history show <permit|case|building>:<id> | project:<id> | lot:<id> | history sample [--seed <text>] [--count <n>] [--kind <kind>]' +
  ' | imagery list [--json] | imagery prepare [--site <lot>] [--cache-only]' +
  ' | imagery greenness <site> --role first|second|earth | imagery check [--dir <dir>]' +
  ' | imagery take <site> --role first|second|earth' +
  ' | sizes [--check] | sizes report [--markdown] | sizes known | sizes show <permit:id>' +
  ' | sizes <command>';

const io = { out: (l: string) => console.log(l), err: (l: string) => console.error(l) };

/**
 * What each step with a `--check` reads. The record's data, rules, hand files, findings and sources
 * are all under reference/, which is compared whole: a new folder there counts without being named.
 * The plumbing is named because the keys cover it even where only its types are used.
 */
const RECORD = ['reference', ...PLUMBING];
export const READS: Record<'group' | 'history' | 'sizes', Reads> = {
  group: { entry: 'reference/cli.ts', folders: RECORD },
  history: { entry: 'reference/cli.ts', folders: RECORD },
  // The rolls and the shapes are held to the build's lock.
  sizes: { entry: 'reference/sizes/cli.ts', folders: [...RECORD, 'pipeline/sources.lock.json'] }
};

/** Runs one command and returns the exit code: 0 ran, 1 a fetch failed, 2 could not run. */
export async function main(argv: string[], isOnMain = isAsOnMain): Promise<number> {
  const [command, ...rest] = argv;
  const repoRoot = resolve(import.meta.dirname, '..');
  if (
    (command === 'group' || command === 'history' || command === 'sizes') &&
    rest.length === 1 &&
    rest[0] === '--check' &&
    isOnMain(repoRoot, READS[command])
  ) {
    console.log(`${command}: nothing it reads differs from origin/main, whose signoff checked it`);
    return 0;
  }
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
  if (command === 'archive' || command === 'restore') {
    if (rest.length > 0) {
      console.error(`${command} takes nothing\n${USAGE}`);
      return 2;
    }
    const at = { repoRoot, rawDir: sharedCache().raw, ...io };
    return command === 'archive' ? archiveCommand(at) : restoreCommand(at);
  }
  if (command === 'key') {
    const files = rest[0] === '--files';
    if (rest.length > 0 && !files) {
      console.error(`key takes nothing or --files <step>\n${USAGE}`);
      return 2;
    }
    const steps = ['evidence', 'lots', 'groups', 'history-things', 'history-projects', 'sizes'];
    if (files && (rest.length !== 2 || !steps.includes(rest[1]))) {
      console.error(`key --files takes ${steps.join(', ')}\n${USAGE}`);
      return 2;
    }
    const at = { repoRoot, dataDir: dataDir(repoRoot) };
    if (files && rest[1] === 'lots') return lotsKeyCommand({ ...at, files, ...io });
    if (files && rest[1] === 'groups') return groupsKeyCommand({ ...at, files, ...io });
    if (files && rest[1] === 'sizes') return sizesKeyCommand({ ...at, files, ...io });
    if (files && rest[1].startsWith('history-'))
      return historyKeyCommand({
        ...at,
        step: rest[1] as 'history-things' | 'history-projects',
        ...io
      });
    const code = await keyCommand({ ...at, files, ...io });
    if (files || code !== 0) return code;
    // The later steps' lines follow the evidence's, except when only its files are asked for.
    const lots = lotsKeyCommand({ ...at, files: false, ...io });
    if (lots !== 0) return lots;
    const groups = groupsKeyCommand({ ...at, files: false, ...io });
    if (groups !== 0) return groups;
    const history = historyKeyCommand({ ...at, step: null, ...io });
    return history === 0 ? sizesKeyCommand({ ...at, files: false, ...io }) : history;
  }
  if (command === 'sizes') return sizesCommand(rest, { repoRoot, dataDir: dataDir(repoRoot) });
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
  if (command === 'history') {
    const [sub, ...args] = rest;
    if (sub === 'ask') {
      return askCommand({
        repoRoot,
        dataDir: dataDir(repoRoot),
        args,
        env: process.env,
        // The one clock read of the step, taken once: the day asked, in UTC.
        today: new Date().toISOString().slice(0, 10),
        ...io
      });
    }
    if (sub === 'known') {
      return knownHomesCommand({ repoRoot, dataDir: dataDir(repoRoot), args, ...io });
    }
    if (sub === 'structure') {
      const [what, ...more] = args;
      const at = { repoRoot, dataDir: dataDir(repoRoot), args: more, ...io };
      if (what === 'ask')
        return structureAskCommand({
          ...at,
          env: process.env,
          // The one clock read of the step, taken once: the day asked, in UTC.
          today: new Date().toISOString().slice(0, 10)
        });
      if (what === 'known') return structureKnownCommand(at);
      console.error(`history structure takes ask or known\n${USAGE}`);
      return 2;
    }
    if (sub === 'area') {
      const words = args[0] === 'words';
      const [what, ...more] = words ? args.slice(1) : args;
      const at = { repoRoot, dataDir: dataDir(repoRoot), args: more, ...io };
      if (what === 'ask')
        return (words ? areaWordsAskCommand : spaceAskCommand)({
          ...at,
          env: process.env,
          // The one clock read of the step, taken once: the day asked, in UTC.
          today: new Date().toISOString().slice(0, 10)
        });
      if (what === 'known') return (words ? areaWordsKnownCommand : spaceKnownCommand)(at);
      if (what === 'check' && !words) return areaCheckCommand(at);
      if (what === 'jobs' && !words) return areaJobsCommand(at);
      if (what === 'missing' && !words)
        return areaMissingCommand({ ...at, rawDir: sharedCache().raw });
      console.error(
        `history area takes ask, known, check, jobs, missing, words ask or words known\n${USAGE}`
      );
      return 2;
    }
    if (sub === 'show') {
      return showHistoryCommand({ dataDir: dataDir(repoRoot), args, ...io });
    }
    if (sub === 'sample') {
      return sampleHistoryCommand({ dataDir: dataDir(repoRoot), args, ...io });
    }
    let check = false;
    let force = false;
    let markdown = false;
    let unsure = false;
    for (const a of rest) {
      if (a === '--check') check = true;
      else if (a === '--unsure') unsure = true;
      else if (a === '--force') force = true;
      else if (a === '--markdown') markdown = true;
      else {
        console.error(
          `history takes --check, --force, --markdown, --unsure, show, sample, ask or known\n${USAGE}`
        );
        return 2;
      }
    }
    return historyCommand({
      repoRoot,
      dataDir: dataDir(repoRoot),
      check,
      force,
      // The report reads what the run wrote; under --check nothing is written, so the counts stand.
      ...(check
        ? {}
        : { report: () => reportOf(repoRoot, dataDir(repoRoot), { markdown, unsure }) }),
      ...io
    });
  }
  if (command === 'imagery') {
    const [sub, ...args] = rest;
    const at = { repoRoot, dataDir: dataDir(repoRoot), ...io };
    if (sub === 'list' && args.every((a) => a === '--json'))
      return imageryListCommand({ ...at, json: args.includes('--json') });
    if (sub === 'prepare') {
      let site: string | null = null;
      let cacheOnly = false;
      for (let i = 0; i < args.length; i++) {
        if (args[i] === '--cache-only') cacheOnly = true;
        else if (args[i] === '--site' && args[i + 1] !== undefined && !args[i + 1].startsWith('--'))
          site = args[++i];
        else {
          console.error(`imagery prepare takes --site <lot> and --cache-only\n${USAGE}`);
          return 2;
        }
      }
      return prepareCommand({
        ...at,
        rawDir: sharedCache().raw,
        cacheDir: imageryCacheDir(),
        site,
        cacheOnly
      });
    }
    /** `<site> --role first|second|earth` and nothing else, or null. */
    const siteAndRole = (): { site: string; role: TakeRole } | null => {
      const [site, flag, value, ...rest] = args;
      if (site === undefined || site.startsWith('--') || flag !== '--role' || rest.length > 0)
        return null;
      return TAKE_ROLES.includes(value as TakeRole) ? { site, role: value as TakeRole } : null;
    };
    if (sub === 'greenness') {
      const parsed = siteAndRole();
      if (!parsed) {
        console.error(`imagery greenness takes <site> --role first|second|earth\n${USAGE}`);
        return 2;
      }
      return greennessCommand({ cacheDir: imageryCacheDir(), ...parsed, ...io });
    }
    if (sub === 'check') {
      let dir = SITE_FILES;
      for (let i = 0; i < args.length; i++) {
        if (args[i] === '--dir' && args[i + 1] !== undefined && !args[i + 1].startsWith('--'))
          dir = args[++i];
        else {
          console.error(`imagery check takes --dir <dir>\n${USAGE}`);
          return 2;
        }
      }
      const cacheDir = imageryCacheDir();
      return checkCommand({
        repoRoot,
        dir,
        cacheDir: existsSync(cacheDir) ? cacheDir : null,
        out: io.out
      });
    }
    if (sub === 'take') {
      const parsed = siteAndRole();
      if (!parsed) {
        console.error(`imagery take takes <site> --role first|second|earth\n${USAGE}`);
        return 2;
      }
      return takeCommand({ repoRoot, cacheDir: imageryCacheDir(), ...parsed, ...io });
    }
    console.error(
      `imagery takes list [--json], prepare, greenness <site>, check or take\n${USAGE}`
    );
    return 2;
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
    let check = false;
    let markdown = false;
    let againstDir: string | null = null;
    for (let i = 0; i < rest.length; i++) {
      if (rest[i] === '--check') check = true;
      else if (rest[i] === '--markdown') markdown = true;
      else if (rest[i] === '--against' && rest[i + 1] !== undefined) againstDir = rest[++i];
      else {
        console.error(`group takes --check, --markdown and --against <dir>\n${USAGE}`);
        return 2;
      }
    }
    let histories: unknown = undefined;
    if (againstDir !== null) {
      const path = join(resolve(againstDir), 'project-histories.json');
      try {
        histories = JSON.parse(readFileSync(path, 'utf8'));
      } catch (e) {
        console.error(`${path}: cannot read (${(e as Error).message})`);
        return 2;
      }
    }
    const at = { repoRoot, dataDir: dataDir(repoRoot), markdown };
    return groupCommand({
      repoRoot,
      dataDir: dataDir(repoRoot),
      check,
      // The comparison reads the projects this run makes, not the committed ones.
      report: (out, loaded) => {
        const projects = histories === undefined ? null : projectsOfMembers(out.members);
        const result = projects ? against(histories, (k) => projects.get(k) ?? null) : undefined;
        return groupReport({ ...at, against: result })(out, loaded);
      },
      ...io
    });
  }
  if (command === 'worklist') {
    return worklistCommand({ repoRoot, dataDir: dataDir(repoRoot), args: rest, ...io });
  }
  if (command === 'show') {
    return showCommand({ repoRoot, dataDir: dataDir(repoRoot), args: rest, ...io });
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
