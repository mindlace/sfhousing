/**
 * The page file into R2 (docs/dev/history-page.md, "Serving"): `load-local` into the
 * local bucket, and `upload`, which prints its plan and sends nothing unless `--really-upload` is
 * given. Both take a key's folder as the build writes it (`<out>/<key>/`) and send its served files
 * only, `history.json` and `panel/<n>.json`, to `history/<key>/<path>`; the report stays here.
 */
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync, rmSync } from 'node:fs';
import { basename, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseHistoryFile, parsePanelBucket } from '../../src/lib/history/file';
import { localState } from '../local-state';
import { folderKey } from './cli';

const REPO_ROOT = fileURLToPath(new URL('../..', import.meta.url));
const KEY_RE = /^[0-9a-f]{16}$/;
const PANEL_RE = /^panel\/(0|[1-9]\d*)\.json$/;
/** The local worker's persisted response cache (docs/dev/data-serving.md, "Caching"). */
const LOCAL_CACHE = join(localState(), 'v3', 'cache');
const IMMUTABLE = 'public, max-age=31536000, immutable';

/** What sends to the remote bucket. Only `upload` with `reallyUpload` calls it. */
export interface Sender {
  head: (r2Key: string) => Promise<boolean>;
  put: (r2Key: string, bytes: Uint8Array) => Promise<void>;
}

interface ServedFile {
  /** Relative to the key's folder, with `/`. */
  path: string;
  file: string;
  r2Key: string;
  bytes: number;
}

/** Every file under `dir`, relative with `/`, sorted; dot names (a build's leftovers) skipped. */
function filesUnder(dir: string): string[] {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((d) => d.isFile())
    .map((d) => relative(dir, join(d.parentPath, d.name)).split(sep).join('/'))
    .filter((path) => !path.split('/').some((part) => part.startsWith('.')))
    .sort();
}

/**
 * The served files of a key's folder, panel buckets by number and `history.json` last, after
 * checking the folder: its name is `key`, its files hash to that key (`folderKey`), the file and
 * every bucket read against the contract, and there is a bucket for every bucket the file's
 * projects name. Throws naming the first fault.
 */
function servedFiles(dir: string, key: string): ServedFile[] {
  const root = resolve(dir);
  if (!KEY_RE.test(key)) throw new Error(`${key} is not a key (16 lowercase hex)`);
  if (basename(root) !== key) throw new Error(`${root} is not the folder of key ${key}`);
  const paths = filesUnder(root);
  const strange = paths.filter(
    (p) => p !== 'history.json' && p !== 'report.md' && !PANEL_RE.test(p)
  );
  if (strange.length > 0) throw new Error(`${root} holds files the page does not know: ${strange}`);
  if (!paths.includes('history.json')) throw new Error(`${root} has no history.json`);
  const served = paths.filter((p) => p !== 'report.md');
  const bytesOf = new Map(served.map((p) => [p, readFileSync(join(root, p))]));
  const file = parseHistoryFile(JSON.parse(bytesOf.get('history.json')!.toString('utf8')));
  const named = new Set(file.record.projects.map((p) => `panel/${p.bucket}.json`));
  const missing = [...named].filter((p) => !bytesOf.has(p)).sort();
  if (missing.length > 0) throw new Error(`${root} lacks ${missing.join(', ')}`);
  const got = folderKey(served.map((p) => ({ path: p, bytes: bytesOf.get(p)! })));
  if (got !== key) throw new Error(`${root}: its files give the key ${got}, not ${key}`);
  const panels = served
    .filter((p) => p !== 'history.json')
    .sort((a, b) => Number(a.match(/\d+/)![0]) - Number(b.match(/\d+/)![0]));
  for (const p of panels) parsePanelBucket(JSON.parse(bytesOf.get(p)!.toString('utf8')));
  return [...panels, 'history.json'].map((path) => ({
    path,
    file: join(root, ...path.split('/')),
    r2Key: `history/${key}/${path}`,
    bytes: bytesOf.get(path)!.length
  }));
}

/** One file into the local bucket (`wrangler r2 object put --local`, no shell). */
function putLocalObject(r2Key: string, file: string): void {
  execFileSync(
    'npx',
    [
      'wrangler',
      'r2',
      'object',
      'put',
      `sfhousing/${r2Key}`,
      '--local',
      '--persist-to',
      localState(),
      '--file',
      file,
      '--content-type',
      'application/json',
      '--cache-control',
      IMMUTABLE
    ],
    { stdio: 'inherit', cwd: REPO_ROOT }
  );
}

/**
 * Puts a key's served files into local R2 under `history/<key>/`, `history.json` last, then drops
 * the local worker's response cache, as `npm run data:fixture` does.
 */
export function loadLocal(
  dir: string,
  key: string,
  o: { put?: (r2Key: string, file: string) => void; cacheDir?: string } = {}
): void {
  const put = o.put ?? putLocalObject;
  for (const f of servedFiles(dir, key)) put(f.r2Key, f.file);
  rmSync(o.cacheDir ?? LOCAL_CACHE, { recursive: true, force: true });
}

/** What an upload sends, in order: the panel buckets, then `history.json`. */
export function uploadPlan(dir: string, key: string): { r2Key: string; bytes: number }[] {
  return servedFiles(dir, key).map((f) => ({ r2Key: f.r2Key, bytes: f.bytes }));
}

/**
 * Sends a key's files to the remote bucket, only when `reallyUpload`; otherwise neither `head` nor
 * `put` is called and nothing is sent. A key whose `history.json` is there is published and is
 * refused. `history.json` goes last, so an upload cut short never looks published, and a rerun
 * sends the files again and finishes it.
 */
export async function upload(
  dir: string,
  key: string,
  o: { reallyUpload: boolean } & Sender
): Promise<{ sent: string[] }> {
  const files = servedFiles(dir, key);
  if (o.reallyUpload !== true) return { sent: [] };
  const marker = `history/${key}/history.json`;
  if (await o.head(marker)) throw new Error(`${key} is already published (${marker} is there)`);
  const sent: string[] = [];
  for (const f of files) {
    await o.put(f.r2Key, readFileSync(f.file));
    sent.push(f.r2Key);
  }
  return { sent };
}

/**
 * The key folders `dir` names: itself when its name is a key, else each folder in it named by a
 * key, dot-folders (a build's temporary folders) skipped. Any other folder or file is refused.
 */
export function keyFolders(dir: string): string[] {
  const root = resolve(dir);
  if (KEY_RE.test(basename(root))) return [root];
  const entries = readdirSync(root, { withFileTypes: true }).filter((d) => !d.name.startsWith('.'));
  const strange = entries.filter((d) => !d.isDirectory() || !KEY_RE.test(d.name));
  if (strange.length > 0)
    throw new Error(`${root} holds what is not a key's folder: ${strange.map((d) => d.name)}`);
  if (entries.length === 0) throw new Error(`${root} holds no key's folder`);
  return entries.map((d) => join(root, d.name)).sort();
}

const REALLY_UPLOAD = '--really-upload';
export const UPLOAD_USAGE = `usage: cli.ts upload <key folder> [${REALLY_UPLOAD}]`;

/** `<key folder> [--really-upload]`; the flag is the only way to send. */
export function parseUploadArgs(
  argv: string[]
): { dir: string; reallyUpload: boolean } | { error: string } {
  const flags = argv.filter((a) => a.startsWith('-'));
  const dirs = argv.filter((a) => !a.startsWith('-'));
  const unknown = flags.filter((f) => f !== REALLY_UPLOAD);
  if (unknown.length > 0) return { error: `unknown argument ${unknown[0]}\n${UPLOAD_USAGE}` };
  if (dirs.length !== 1 || flags.length > 1) return { error: UPLOAD_USAGE };
  return { dir: dirs[0], reallyUpload: flags.length === 1 };
}

/** R2 through wrangler `--remote`, made only for a real upload. */
async function remoteSender(dir: string, key: string): Promise<Sender> {
  const { wranglerTarget } = await import('../../pipeline/lib/r2');
  const target = wranglerTarget({ local: false });
  const prefix = `history/${key}/`;
  return {
    head: (r2Key) => target.exists(r2Key),
    // wrangler sends a file: the folder's own, by the path the key names (its bytes, checked).
    put: (r2Key) =>
      target.put(
        r2Key,
        join(dir, ...r2Key.slice(prefix.length).split('/')),
        'application/json',
        IMMUTABLE
      )
  };
}

/**
 * The upload command: prints the plan; with `--really-upload` checks the key is not published and
 * sends it. `sender` is called only then.
 */
export async function uploadCommand(
  argv: string[],
  o: {
    sender?: (dir: string, key: string) => Sender | Promise<Sender>;
    log?: (line: string) => void;
  } = {}
): Promise<number> {
  const log = o.log ?? ((line: string) => console.log(line));
  const args = parseUploadArgs(argv);
  if ('error' in args) {
    log(args.error);
    return 2;
  }
  const dir = resolve(args.dir);
  const key = basename(dir);
  const plan = uploadPlan(dir, key);
  for (const p of plan) log(`${p.r2Key}  ${p.bytes} bytes`);
  if (!args.reallyUpload) {
    log(`Nothing was sent: ${plan.length} files would go to the bucket. ${REALLY_UPLOAD} sends.`);
    return 0;
  }
  const sender = await (o.sender ?? remoteSender)(dir, key);
  const { sent } = await upload(dir, key, { reallyUpload: args.reallyUpload, ...sender });
  log(`Sent ${sent.length} files under history/${key}/`);
  return 0;
}
