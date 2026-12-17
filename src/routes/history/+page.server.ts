import { error } from '@sveltejs/kit';
import { dev } from '$app/environment';
import { gateEnvOf, historyKey, historyOn } from '$lib/server/history-gate';
import type { PageServerLoad } from './$types';

/**
 * The history page (docs/dev/history-page.md, "The page"): behind its gate it is a page that does
 * not exist; open, it gives the key of the file the page reads.
 */
export const load: PageServerLoad = ({ platform }) => {
  const env = gateEnvOf(platform?.env, dev);
  if (!historyOn(env)) error(404, 'Not found');
  return { key: historyKey(env) };
};
