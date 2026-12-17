/**
 * The page file and its panel buckets from `/history-data/<key>/` (docs/dev/history-page.md,
 * "Serving and the gate"), each checked against the contract. `fetch` is injected.
 */
import { parseHistoryFile, parsePanelBucket, type HistoryFile, type PanelThing } from './file';

/** A served file of a key's folder. */
export const historyUrl = (key: string, path: string): string => `/history-data/${key}/${path}`;

async function readJson(url: string, fetch: typeof globalThis.fetch): Promise<unknown> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  return res.json();
}

/** The page file; rejects on a failed fetch or a file that breaks the contract. */
export async function loadHistory(
  key: string,
  fetch: typeof globalThis.fetch
): Promise<HistoryFile> {
  return parseHistoryFile(await readJson(historyUrl(key, 'history.json'), fetch));
}

const panels = new Map<string, Promise<Record<string, PanelThing[]>>>();

/** One panel bucket, read once per key and bucket; a failure is forgotten, so Retry reads again. */
export function loadPanel(
  key: string,
  bucket: number,
  fetch: typeof globalThis.fetch
): Promise<Record<string, PanelThing[]>> {
  const id = `${key}/${bucket}`;
  let found = panels.get(id);
  if (!found) {
    found = readJson(historyUrl(key, `panel/${bucket}.json`), fetch).then(parsePanelBucket);
    found.catch(() => panels.delete(id));
    panels.set(id, found);
  }
  return found;
}
