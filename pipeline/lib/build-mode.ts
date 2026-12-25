/** A build of the City's data, or of the mini fixture. */
export type BuildMode = 'live' | 'fixture';

const FIXTURE_RE = /^fixture-\d+$/;

/** Which of the two a dataset version names: a fixture is `fixture-<n>`. */
export function buildMode(datasetVersion: string): BuildMode {
  return FIXTURE_RE.test(datasetVersion) ? 'fixture' : 'live';
}
