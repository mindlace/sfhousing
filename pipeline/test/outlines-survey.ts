// A survey for the outlines' code over a window that a test makes, with a folder of its own for
// what is kept: two surveys of two tests share nothing.
import { keeperFor } from '../lib/kept';
import type { NamedLidar } from '../lib/lidar-named';
import type { LidarMosaic } from '../lib/lidar/mosaic';
import type { Survey } from '../lib/outlines/kept';

/** `window` stands for the whole survey, so no tile is named. `use` is given it, then it is gone. */
export async function withSurvey<T>(
  window: LidarMosaic['window'],
  use: (survey: Survey) => Promise<T>
): Promise<T> {
  const lidar: NamedLidar = { touched: () => [], only: () => ({ window }) as LidarMosaic };
  const keeper = keeperFor({ keptDir: null, out: () => {} });
  try {
    return await use({ lidar, keeper, code: 'test' });
  } finally {
    keeper.close();
  }
}
