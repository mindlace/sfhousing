// Runs the pinned Python that measures and draws a tower (pipeline/lidar-raster/towers, a uv
// project of its own). Modelling time only: solids and build never need it.
import path from 'node:path';
import { run as realRun, type RunResult } from '../exec.js';
import { LIDAR_PROJECT } from '../lidar/python.js';

/** The uv project: pyproject.toml, uv.lock and the sfh_towers package. */
export const TOWERS_PROJECT = path.join(LIDAR_PROJECT, 'towers');

/** The project's virtualenv, under pipeline/.cache, which the code hash leaves out. */
export const TOWERS_VENV = path.join(import.meta.dirname, '..', '..', '.cache', 'towers-venv');

/**
 * `uv run --project TOWERS_PROJECT --frozen <args>`, with no __pycache__ written under pipeline/.
 * PYTHONPATH holds this project and the one above it, whose sfh_lidar it reads without installing.
 */
export function towersRun(
  args: string[],
  deps: { run: typeof realRun } = { run: realRun }
): Promise<RunResult> {
  return deps.run('uv', ['run', '--project', TOWERS_PROJECT, '--frozen', ...args], {
    env: {
      UV_PROJECT_ENVIRONMENT: TOWERS_VENV,
      PYTHONDONTWRITEBYTECODE: '1',
      PYTHONPATH: [TOWERS_PROJECT, LIDAR_PROJECT].join(path.delimiter)
    }
  });
}
