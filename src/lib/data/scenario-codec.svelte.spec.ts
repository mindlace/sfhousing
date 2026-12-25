import { describe, expect, it } from 'vitest';
// A file of a dataset built when its files named their version.
import publishedParcelsUrl from './fixtures/named/parcels.bin?url';
import { scenarioTiny } from './fixtures/scenario-tiny';
import { ScenarioFormatError, encodeScenarioPayload, readScenarioParcels } from './scenario-codec';

const oneChunk = (bytes: Uint8Array) =>
  new ReadableStream<Uint8Array>({
    start(c) {
      c.enqueue(bytes);
      c.close();
    }
  });

// The DOM lib types the writable side as BufferSource; the encoder's Uint8Array is the same bytes.
const deflateRaw = (bytes: Uint8Array) =>
  oneChunk(bytes).pipeThrough(
    new CompressionStream('deflate-raw') as unknown as TransformStream<Uint8Array, Uint8Array>
  );

describe('readScenarioParcels in the browser', () => {
  it('inflates a deflate-raw stream and decodes the fixture', async () => {
    const t = scenarioTiny();
    await expect(readScenarioParcels(deflateRaw(encodeScenarioPayload(t)))).resolves.toEqual(t);
  });

  it('rejects a truncated compressed body with ScenarioFormatError', async () => {
    const z = new Uint8Array(
      await new Response(deflateRaw(encodeScenarioPayload(scenarioTiny()))).arrayBuffer()
    );
    const cut = z.subarray(0, z.length >> 1);
    await expect(readScenarioParcels(oneChunk(cut))).rejects.toThrow(ScenarioFormatError);
    await expect(readScenarioParcels(oneChunk(cut))).rejects.toThrow(/inflate failed/);
  });
});

describe('parcels.bin and the version name', () => {
  it('round-trips without a version name', async () => {
    const t = { ...scenarioTiny(), datasetVersion: null };
    const bytes = encodeScenarioPayload(t);
    expect(new TextDecoder('latin1').decode(bytes)).not.toContain('datasetVersion');
    await expect(readScenarioParcels(deflateRaw(bytes))).resolves.toEqual(t);
  });

  it('still reads the form with a name', async () => {
    const body = new Uint8Array(await (await fetch(publishedParcelsUrl)).arrayBuffer());
    const p = await readScenarioParcels(oneChunk(body));
    expect(p.datasetVersion).toBe('fixture-0');
    expect(p.id).toHaveLength(p.count);
  });
});
