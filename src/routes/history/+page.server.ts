import { dev } from '$app/environment';
import { historyEnvOf, historyKey } from '$lib/server/history-key';
import type { PageServerLoad } from './$types';

/** The history page (docs/dev/history-page.md, "The page"): the key of the file the page reads. */
export const load: PageServerLoad = ({ platform }) => ({
  key: historyKey(historyEnvOf(platform?.env, dev))
});
