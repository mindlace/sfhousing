import fs from 'node:fs';
import { PMTiles, tileIdToZxy, type RangeResponse, type Source } from 'pmtiles';

/** A PMTiles `Source` over a local file (the pmtiles package ships only fetch/in-memory sources). */
export class NodeFileSource implements Source {
  constructor(private readonly path: string) {}

  async getBytes(offset: number, length: number): Promise<RangeResponse> {
    const fh = await fs.promises.open(this.path, 'r');
    try {
      const buf = new Uint8Array(length);
      const { bytesRead } = await fh.read(buf, 0, length, offset);
      return { data: buf.slice(0, bytesRead).buffer as ArrayBuffer };
    } finally {
      await fh.close();
    }
  }

  getKey(): string {
    return this.path;
  }
}

/** The [z, x, y] of every tile of an archive written by writePmtiles, in tile id order. */
export async function archiveTiles(file: string): Promise<[number, number, number][]> {
  const source = new NodeFileSource(file);
  const archive = new PMTiles(source);
  const header = await archive.getHeader();
  const entries = await archive.cache.getDirectory(
    source,
    header.rootDirectoryOffset,
    header.rootDirectoryLength,
    header
  );
  const tiles: [number, number, number][] = [];
  for (const entry of entries) {
    if (entry.runLength === 0) throw new Error(`${file}: a leaf directory, not written by build`);
    for (let id = entry.tileId; id < entry.tileId + entry.runLength; id++)
      tiles.push(tileIdToZxy(id));
  }
  return tiles;
}
