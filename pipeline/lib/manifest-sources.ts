// The sources the manifest prints, apart from manifest.ts: the dataset version covers them, and
// the app's build computes it with Node built-ins only.
import type { Manifest } from '../../src/lib/data/manifest.js';
import type { Lock } from './lock.js';

/** Every locked source as the manifest lists it, sorted by id. */
export function manifestSources(lock: Lock): Manifest['sources'] {
  return [...lock.sources]
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    .map((s) => ({
      id: s.id,
      ...(s.label !== undefined ? { label: s.label } : {}),
      url: s.homepage,
      retrievedAt: s.retrievedAt,
      license: s.license
    }));
}
