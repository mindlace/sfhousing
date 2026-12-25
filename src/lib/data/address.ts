// Where a dataset's files are served: under the version by a readable path
// (`/data/<version>/…`), or by the hash of their bytes (`/data/files/…`). No imports: the client,
// the worker and the pipeline all use this module.

const VERSION_FREE = '/data/files/';

/**
 * The path after `/data/files/`: one file named by its sha256, or, under the font folder's sha256,
 * a font or the fonts' licence. `{` and `}` are for the glyphs template. It lets `.` and `..`
 * segments through: a caller refuses those itself.
 */
export const CONTENT_PATH_RE =
  /^[0-9a-f]{64}(?:\.[a-z0-9]+|(?:\/[A-Za-z0-9._{}-]+){2}\.pbf|\/OFL\.txt)$/;

/** The URL of the file with this sha256 (64 lowercase hex) and extension (no dot). */
export function contentUrl(sha256: string, ext: string): string {
  return `${VERSION_FREE}${sha256}.${ext}`;
}

/** The URL of the folder with this sha256, without a trailing slash. */
export function contentFolderUrl(sha256: string): string {
  return `${VERSION_FREE}${sha256}`;
}

/** The R2 key of a dataset URL. */
export const keyOfUrl = (url: string): string => url.slice(1);

/** Whether a manifest of `version` may name `url`: a file of that version, or one by content. */
export function isDatasetUrl(url: string, version: string): boolean {
  const byContent = url.startsWith(VERSION_FREE);
  const prefix = byContent ? VERSION_FREE : `/data/${version}/`;
  if (!url.startsWith(prefix)) return false;
  const path = url.slice(prefix.length);
  if (path.split('/').some((s) => s === '' || s === '.' || s === '..')) return false;
  return !byContent || CONTENT_PATH_RE.test(path);
}
