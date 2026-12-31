// The scan's points kept between runs: `<name>.f32`, with the request it was fetched by beside it
// as `<name>.json`. A file is used only if that request is what would be asked now.
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/** The path of the kept points that `request` gives, fetched by `fetch` where none are. */
export async function keptScan(
  dir: string,
  name: string,
  request: string,
  fetch: (requestPath: string, out: string) => Promise<void>,
  say: (line: string) => void
): Promise<string> {
  const file = join(dir, `${name}.f32`);
  const beside = join(dir, `${name}.json`);
  const kept = existsSync(file);
  if (kept && existsSync(beside) && readFileSync(beside, 'utf8') === request) return file;
  if (kept)
    say(`${file}: not known to be what is asked for now (see ${name}.json), so fetched again`);
  mkdirSync(dir, { recursive: true });
  // the request takes its name only once its points are in: a fetch that fails leaves none
  rmSync(beside, { force: true });
  const asked = `${beside}.asked`;
  writeFileSync(asked, request);
  await fetch(asked, file);
  renameSync(asked, beside);
  return file;
}
