# Data serving

Static, versioned geographic data is served from R2 by `src/routes/data/[version]/[...path]/+server.ts` (exports `GET`, `HEAD`, `OPTIONS`). The worker never parses object bodies. The route checks the path (`dataKey`) and hands the R2 key to `serveObject` (`src/lib/server/data/serve.ts`), which does everything below from GET to the headers. The history page's files use the same function at `/history-data/<key>/<path>` ([history-page.md](history-page.md), "Serving").

## Key layout

A file's R2 key is its URL without the leading slash; uploaders must use exactly these keys. A dataset's manifest is always at `/data/<datasetVersion>/manifest.json`, and it names every other file by a URL in one of two forms:

| Form                | URL                                                                                                                       |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| readable            | `/data/<datasetVersion>/<path>`, for example `/data/<datasetVersion>/parcels/50_25.json`                                  |
| by content          | `/data/files/<sha256>.<ext>`, the sha256 of the file's bytes in 64 lowercase hex digits                                   |
| by content, a font  | `/data/files/<folder hash>/<stack>/<range>.pbf`; the manifest holds the template with `{fontstack}` and `{range}`         |
| by content, licence | `/data/files/<folder hash>/OFL.txt`, the fonts' licence; the manifest does not name it (readable: beside the font stacks) |

All fonts and their licence share one folder hash: the sha256 of a line `<sha256>  <path under fonts/>` a file, sorted by path (`addressFiles`, `pipeline/lib/content-address.ts`). It needs the whole folder, so `addressFiles` refuses a part of it.

Which dataset uses which form:

- A live build names its files by content. A file that is the same in two datasets has one address and is stored once.
- A fixture build (`fixture-<n>`) names them by readable paths, and so do the older published versions. Those stay as they are.

The manifest and `report.json` are always under `data/<datasetVersion>/`; the app never asks for the report.

### The groups' lists

A live dataset is made of two groups of files, the simulation's and the map's, each with a key over everything it is made from ([pipeline.md](pipeline.md), "Finished groups"). Its manifest names both keys, `"groups": { "simulation": "<16 hex>", "map": "<16 hex>" }`, and each group's list is at `/data/groups/<group>/<key>.json`, once for every version that has the key. A list is never replaced, so its form is settled (`GroupList`, `pipeline/groups/saved.ts`):

| Field                    | What it holds                                                                                                                                               |
| ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `schema`, `group`, `key` | `1`, and what the address says                                                                                                                              |
| `files`                  | each published file: `name` (readable), `url`, `sha256`, `bytes`                                                                                            |
| `checkFiles`             | the same for the record check's `project-histories.json` and `record-targets.json`, which are by content too and which no manifest names; none in the map's |
| `part`                   | the group's part of the build report: counts, warnings, timings, checks, and what the manifest takes from it                                                |
| `packages`               | what made it that the key does not cover: `node`, `platform`, each npm package's version, and the map's `tippecanoe`                                        |

A list goes up after its files, so one that is served says that all its files are there. The two lists together name every file of the manifest, every font and the fonts' licence. The app does not read them; `upload`, `verify`, `build` and `record-check.ts --version` do. Fixtures and versions published before the groups name none, and those have the record check's files, when they have them, at `data/<datasetVersion>/checks/`. `npm run data:local` copies both lists and the record check's files into local R2, so `verify` and `record-check.ts --version` work against a local site. With `--out <dir>` it copies neither: the folder holds what the manifest names, as a build's `out/<v>/` does, and the lists belong to a site.

The app, the scripts and `verify` read both forms, because saved plans open old datasets. The browser tests open a dataset of each form ([testing.md](testing.md), "Fixture dataset"). Never cut a URL up to find a file: `manifestFiles` (`src/lib/data/manifest.ts`) gives each file's URL and its readable name, the same whichever form the URL has, and a dataset's folder on disk always uses the readable names. Scripts read a folder or a published version with `dirSource` and `versionSource` (`scripts/lib/dataset-files.ts`).

`datasetVersion` matches `^(\d{4}-\d{2}-\d{2}-[0-9a-f]{8}|fixture-\d+)$` (`DATASET_VERSION_RE`). The pipeline uploads `manifest.json` last so a version is never visible half-uploaded ([pipeline.md](pipeline.md), "Finishing a branch that changes the dataset", step 4).

## Reading a published version

These commands read a published dataset through a running site. `--from <origin>` names the site:

| Command                                                                                          | Without `--from` |
| ------------------------------------------------------------------------------------------------ | ---------------- |
| `npm run data:local -- <version>`                                                                | production       |
| `npx tsx scripts/history-page/cli.ts build [--version <v>]` (no `--dataset`)                     | production       |
| `npx tsx scripts/map-stream-live.ts <version> <outDir>`                                          | production       |
| `record-check.ts`, `effect-audit.ts`, `reach-check.ts`, `money-monotone.ts` with `--version <v>` | production       |
| `npx tsx scripts/scenario-diff.ts <datasetDir> --against <version>`                              | staging          |

**Production cannot serve files by content until the release after v0.8.0.** Until then it gives such a dataset's manifest and answers 404 for the files it names, so give these commands `--from https://sfhousing-staging.mindlace.net`. Staging serves every published version, in either form.

## Path validation

Done before any R2 call (`src/lib/server/data/key.ts`): the segment after `/data/` decides what may follow it.

- A dataset version, matching the pattern above: any path that passes the rules below.
- `files`: only the by-content paths above (`CONTENT_PATH_RE`, `src/lib/data/address.ts`).
- `groups`: only `simulation/<16 hex>.json` or `map/<16 hex>.json`, a group's list.
- Anything else is refused.

In every case the path is 1 to 256 characters and every `/`-separated segment must match `^[A-Za-z0-9._-]+$` and not be `.` or `..`. Failure gives 404 `Not found` with `Cache-Control: no-store`.

Because of this, **no segment may contain spaces or commas**. MapLibre glyph URLs built from a fontstack such as "Noto Sans Regular" or a comma-joined stack would 404; name fontstack directories with only `A-Za-z0-9._-` (for example `NotoSans-Regular`).

## GET

| Condition                                              | Status | Notes                                                         |
| ------------------------------------------------------ | ------ | ------------------------------------------------------------- |
| invalid path/version                                   | 404    | `no-store`                                                    |
| `BUCKET` missing                                       | 503    | `Data storage unavailable`, `no-store`                        |
| object absent                                          | 404    | `public, max-age=60` so a late upload appears within a minute |
| `If-None-Match` matches                                | 304    | headers set, no body                                          |
| `If-Match` fails                                       | 412    | headers set, no body                                          |
| valid single `Range`, satisfiable                      | 206    | `Content-Range: bytes a-b/size`, `Content-Length`             |
| valid single `Range`, start at/after end or `bytes=-0` | 416    | `Content-Range: bytes */size`, `no-store`                     |
| otherwise                                              | 200    | `Content-Length: size`                                        |

Details that come from how R2 behaves:

- Only `If-Match` and `If-None-Match` are forwarded to R2 `onlyIf`. `If-Modified-Since` is not forwarded, so an IMS-only request gets 200.
- Invalid or multi-range `Range` headers are ignored (RFC 9110 permits) and the full object is returned with 200.
- 416 is decided by the route from the header and the object size. Local workerd R2 returns the whole object for a past-the-end range instead of throwing, and reports suffix ranges as resolved `{offset, length}`, so the route does not trust R2 for this.

## Headers

On every 200/206/304/412: `ETag` (R2 `httpEtag`), `Accept-Ranges: bytes`, `Last-Modified`, `Cache-Control: public, max-age=31536000, immutable`, `X-Content-Type-Options: nosniff`, and CORS (`Access-Control-Allow-Origin: *`, `Access-Control-Expose-Headers: Content-Range, Content-Length, ETag, Accept-Ranges`). The data is open; third parties may range-read it.

`Content-Type` is chosen by extension, overriding stored metadata: `.json` application/json, `.geojson` application/geo+json, `.pmtiles` application/vnd.pmtiles, `.pbf` and `.bin` application/octet-stream. Unknown extensions use the stored `httpMetadata.contentType`, else application/octet-stream. If the pipeline stores a pre-compressed object it sets `contentEncoding` and it passes through.

## HEAD and OPTIONS

`HEAD` uses `BUCKET.head`, same status and headers as a 200 GET with no body. Its `Content-Length` is the stored size when the request says `Accept-Encoding: identity`; without that, Cloudflare compresses text types and gives no length. The pipeline's upload reads the sizes this way. `OPTIONS` returns 204 with `Access-Control-Allow-Methods: GET, HEAD, OPTIONS`, `Access-Control-Allow-Headers: Range, If-None-Match, If-Match`, `Access-Control-Max-Age: 86400`. Other methods get 405.

## Caching

Browsers cache via `immutable`. The route itself makes no Cache API calls, but the `@sveltejs/adapter-cloudflare` worker wrapper puts cacheable responses (anything without `private`/`no-cache`/`no-store`, so full 200 `/data` responses with the 1-year `immutable` header) into `caches.default` and answers later matching requests from it; 206 partial responses are not stored by the Cache API. In production this is harmless because published versions are never modified, so a changed dataset means a new version path, and a file stored by content has a new address when its bytes change. One that did not change keeps its address, so a browser's copy still serves after a new dataset. The one exception is a stored object of the wrong size, which an upload replaces at the same address: purge that address from Cloudflare's cache afterwards, or visitors may keep getting the old bytes. Locally, `wrangler dev` persists that cache on disk under `.wrangler/state/v3/cache`, so re-loading a fixture under the same version would be served stale; `npm run data:fixture`, `npm run data:fixture:content` and `npm run data:transit` therefore purge `.wrangler/state/v3/cache` after loading (`purgeLocalCache`, `scripts/r2-load-local.ts`).
