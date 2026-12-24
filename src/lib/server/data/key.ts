import { CONTENT_PATH_RE } from '$lib/data/address';
import { DATASET_VERSION_RE } from '$lib/data/dataset-version';
export { DATASET_VERSION_RE };

const SEGMENT_RE = /^[A-Za-z0-9._-]+$/;
const MAX_PATH = 256;
const GROUP_LIST_RE = /^(?:simulation|map)\/[0-9a-f]{16}\.json$/;

/** What may follow `first`, the segment after `/data/`: files by content, group lists, a version. */
function isServed(first: string, rest: string): boolean {
  if (first === 'files') return CONTENT_PATH_RE.test(rest);
  if (first === 'groups') return GROUP_LIST_RE.test(rest);
  return DATASET_VERSION_RE.test(first);
}

/** Maps a request path to an R2 key under `data/`, or null if the path is not servable. */
export function dataKey(first: string, rest: string): string | null {
  if (!isServed(first, rest)) return null;
  if (rest.length < 1 || rest.length > MAX_PATH) return null;
  for (const seg of rest.split('/')) {
    if (seg === '.' || seg === '..' || !SEGMENT_RE.test(seg)) return null;
  }
  return `data/${first}/${rest}`;
}
