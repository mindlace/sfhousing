import { describe, expect, it } from 'vitest';
import { roofsGrade, type GradeCounts } from '../steps/roofs-grade';

/** GradeCounts with tiles named from 101_50 upward, each scored 0.9. */
function counts(c: {
  offsets: number[][];
  wrongly: number;
  nir: number;
  raster: number;
}): GradeCounts {
  const onPlane = 10000;
  return {
    photoOffsets: c.offsets.map(([eastM, northM], i) => ({
      tile: `${101 + i}_50`,
      eastM,
      northM,
      score: 0.9
    })),
    wronglyRemoved: { onPlane, removed: Math.round(c.wrongly * onPlane) },
    canopyLeft: {
      raster: { count: c.raster, kept: 50000 },
      nir: { count: c.nir, kept: 49000 },
      none: { count: c.raster * 3, kept: 60000 }
    }
  };
}

/** roofsGrade on these counts (nothing fitted or streamed); its printed lines joined. */
async function grade(c: GradeCounts, o: { json?: boolean } = {}): Promise<string> {
  const lines: string[] = [];
  const code = await roofsGrade({
    lockPath: '/nonexistent/sources.lock.json',
    rawDir: '/nonexistent/raw',
    byName: false,
    repoRoot: '/nonexistent',
    json: o.json,
    runFits: async () => ({ fitted: { raster: 7880, nir: 7900 }, args: [] }),
    runGrade: async () => c,
    out: (l) => lines.push(l),
    err: () => {}
  });
  expect(code).toBe(0);
  return lines.join('\n');
}

describe('roofs grade', () => {
  it('meets the bars and sets nothing itself', async () => {
    const out = await grade(
      counts({ offsets: Array(10).fill([0.3, 0]), wrongly: 0.01, nir: 10, raster: 100 })
    );
    expect(out).toContain('grade.bars_met 1');
    expect(out).toContain('grade.canopy_decrease_vs_raster 0.90');
  });

  it('holds the photo offset to its 90th percentile, not its median', async () => {
    const offsets = [...Array(8).fill([0.1, 0]), [1, 0], [-1, 0]];
    const out = await grade(counts({ offsets, wrongly: 0.01, nir: 10, raster: 100 }));
    expect(out).toContain('grade.photo_offset.p90_m 1.00');
    expect(out).toContain('grade.bars_met 0');
    expect(out).toContain('grade.missed photo offset');
  });

  it('misses on wrongly removed roof and on canopy left', async () => {
    expect(
      await grade(
        counts({ offsets: Array(10).fill([0.3, 0]), wrongly: 0.03, nir: 10, raster: 100 })
      )
    ).toContain('grade.missed wrongly removed');
    expect(
      await grade(
        counts({ offsets: Array(10).fill([0.3, 0]), wrongly: 0.01, nir: 30, raster: 100 })
      )
    ).toContain('grade.missed canopy left');
  });

  it("carries every tile's vector with --json", async () => {
    const j = JSON.parse(
      await grade(counts({ offsets: [[0.25, -0.125]], wrongly: 0, nir: 0, raster: 1 }), {
        json: true
      })
    );
    expect(j.photoOffsets).toEqual([{ tile: '101_50', eastM: 0.25, northM: -0.125, score: 0.9 }]);
  });
});
