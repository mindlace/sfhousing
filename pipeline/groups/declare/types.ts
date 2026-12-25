// What a part of the build says it reads.

export type GroupName = 'simulation' | 'map';

export interface Declaration {
  /** Repo-relative modules the part starts from, its workers too. */
  entries: readonly string[];
  /** Lock ids; one may be missing from a lock. */
  sources: readonly string[];
  /** Repo-relative files read by path (a live build's); one may be absent. */
  files: readonly string[];
  /** The shared tables handed to the group; any other does not exist there. */
  tables: readonly string[];
  tools: readonly ('tippecanoe' | 'pmtiles')[];
}
