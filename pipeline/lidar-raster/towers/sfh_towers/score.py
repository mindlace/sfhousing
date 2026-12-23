"""The score: today's shape and the file's two on the same points, as numbers for the shape file
and as text, then where one of them is wrong."""

import math

import numpy as np
import shapely
from scipy import ndimage

from sfh_towers.measure import (
  STEP_M,
  WallsAndRoofs,
  height_map,
  past_support,
  section,
  section_mask,
)
from sfh_towers.raster import CELL_M, opened

SIDES = ('+x', '-x', '+y', '-y')
BANDS = 6
LEAST_PATCH_M2 = 4
MOST_PATCHES = 10


def _error(mean, median, near):
  """A wall or a roof error's three columns."""
  if np.isnan(mean):
    return f'{"no points":>19s}'
  return f'{mean:5.2f} / {median:.2f} m  {near:4.0f}%'


def _known(metres):
  """To 1 mm; None for a distance nothing measured."""
  return round(metres, 3) if math.isfinite(metres) else None


def score_numbers(cloud, footprint, meshes, errors):
  """What the pipeline keeps of a score; `errors` is what print_score gives. An error no point
  measured is None. The support past the footprint, and the share of silent wall, are each the
  worse of the file's shapes; None when no wall stands so far out."""
  past = [
    past_support(cloud.scored, footprint, m) for name, m in meshes.items() if name != 'today'
  ]
  past = [p for p in past if p is not None]
  return {
    'points': len(cloud.scored),
    'pastSupportM': _known(max(p.away_m for p in past)) if past else None,
    'pastSilentShare': round(max(p.silent for p in past), 2) if past else None,
    'versions': {
      name: {'wallM': _known(e.wall), 'roofM': _known(e.roof), 'triangles': len(meshes[name])}
      for name, e in errors.items()
    },
  }


def print_score(cloud, meshes, detail):
  """The table for every mesh, then plan, wall offsets and patches for the one named `detail`.
  Gives each mesh's errors."""
  measured = WallsAndRoofs(cloud)
  cell = cloud.grid.cell_area
  area = np.array([plan.sum() for plan in measured.plans]) * cell
  print(
    f'{len(measured.wall)} wall and {len(measured.roof)} roof points; '
    f'mean plan area {area.mean():.0f} m2'
  )
  print(
    '            wall mean/median  <1 m    roof mean/median  <1 m   '
    'surface >1.5 m from points   area err   outside   triangles'
  )
  wrong, errors = {}, {}
  for name, triangles in meshes.items():
    e = errors[name] = measured.errors(triangles)
    far = 'none' if np.isnan(e.surface_far) else f'{e.surface_far:.0f}%'
    drawn = [section_mask(cloud.grid, triangles, z) for z in measured.heights]
    outside = np.mean([(d & ~cloud.mask).sum() for d in drawn]) * cell
    drawn = [d & cloud.mask for d in drawn]
    differ = np.array([(d ^ p).sum() for d, p in zip(drawn, measured.plans)]) * cell
    wrong[name] = (np.array([d.sum() for d in drawn]) * cell, differ)
    print(
      f'  {name:9s} {_error(e.wall, e.wall_median, e.wall_near)}   '
      f'{_error(e.roof, e.roof_median, e.roof_near)}   {far:>13s}  '
      f'{100 * differ.mean() / area.mean():18.1f}%  {outside:6.0f} m2  {len(triangles):8d}'
    )
  if detail not in meshes:
    has_file = any(name != 'today' for name in meshes)
    print(f'the file has no {detail} shape' if has_file else 'no shape file yet: run towers new')
    return errors
  print(f'\nWhere {detail} differs from the points')
  _print_plan_areas(measured.heights, area, *wrong[detail])
  _print_wall_offsets(measured, meshes[detail])
  _print_patches(cloud, meshes[detail], area.mean() * (measured.heights[-1] + STEP_M / 2))
  return errors


def _print_plan_areas(heights, points, model, differ):
  print(
    'Plan area by height, m2 (LiDAR, model, difference; '
    'error = cells that disagree, % of mean plan area)'
  )
  size = max(1, round(len(heights) / 12))
  for first in range(0, len(heights), size):
    k = slice(first, first + size)
    low, high = heights[k][0] - STEP_M / 2, heights[k][-1] + STEP_M / 2
    of_points, of_model = points[k].mean(), model[k].mean()
    print(
      f'  z {low:5.0f} to {high:3.0f}:  {of_points:6.0f} {of_model:6.0f} '
      f'{of_model - of_points:+6.0f}   err {100 * differ[k].mean() / points.mean():4.1f}%'
    )


def _offsets(segments, xy):
  """Each point's distance from the nearest wall, + outside, and the side that wall faces."""
  walls = shapely.linestrings(segments)
  pairs, away = shapely.STRtree(walls).query_nearest(
    shapely.points(xy), all_matches=False, return_distance=True
  )
  start, end = segments[pairs[1], 0], segments[pairs[1], 1]
  along = (end - start) / np.hypot(*(end - start).T)[:, None]
  out = np.column_stack([along[:, 1], -along[:, 0]])
  sign = np.sign(((xy[pairs[0]] - start) * out).sum(1))
  facing_x = np.abs(out[:, 0]) >= np.abs(out[:, 1])
  side = np.where(facing_x, np.where(out[:, 0] > 0, 0, 1), np.where(out[:, 1] > 0, 2, 3))
  return away * sign, side


def _print_wall_offsets(measured, triangles):
  top = triangles[:, :, 2].max()
  bands = np.linspace(4.5, max(top, 6), BANDS + 1)
  found = [[[] for _ in SIDES] for _ in range(BANDS)]
  walls = measured.cloud.points[measured.on_wall]
  for z in measured.heights[measured.heights < top]:
    segments = section(triangles, z)
    segments = segments[np.hypot(*(segments[:, 1] - segments[:, 0]).T) > 0.05]
    near = walls[np.abs(walls[:, 2] - z) < 1, :2]
    near = near[:: max(1, len(near) // 4000)]
    if not len(segments) or not len(near):
      continue
    away, side = _offsets(segments, near)
    band = min(BANDS - 1, int(np.searchsorted(bands, z, 'right') - 1))
    for k in range(len(SIDES)):
      found[band][k].append(away[(side == k) & (np.abs(away) < 3)])
  print(
    '\nWalls: median offset of the points from the model by side, m '
    '(+ = points outside, model too small there; - = model too big; . = few points)'
  )
  print('  z range      ' + ''.join(f'{side:>8s}' for side in SIDES))
  for band in reversed(range(BANDS)):
    offsets = [np.concatenate(v) if v else np.zeros(0) for v in found[band]]
    print(
      f'  {bands[band]:4.0f} to {bands[band + 1]:4.0f} '
      + ''.join(f'{np.median(v):+8.2f}' if len(v) > 40 else '       .' for v in offsets)
    )


def _print_patches(cloud, triangles, volume):
  """The biggest places where the tops of the points and the model are over 1 m apart."""
  grid = cloud.grid
  model = height_map(grid, triangles)
  tops = np.where(cloud.mask, cloud.heights, 0)
  tops = np.where(tops < 2.5, 0, tops)
  patches = []
  for sign, kind in ((1, 'MISSING'), (-1, 'EXTRA')):
    labels, count = ndimage.label(opened(cloud.mask & (sign * (tops - model) > 1), 1.0))
    for label in range(1, count + 1):
      rows, columns = np.nonzero(labels == label)
      area = len(rows) * grid.cell_area
      if area < LEAST_PATCH_M2:
        continue
      of_points, of_model = tops[rows, columns], model[rows, columns]
      size = np.abs(of_points - of_model).sum() * grid.cell_area
      x = grid.x0 + np.percentile(columns, [2, 98]) * CELL_M
      y = grid.y0 + np.percentile(rows, [2, 98]) * CELL_M
      patches.append(
        (
          size,
          f'{kind:7s} {area:5.0f} m2, {size:6.0f} m3: LiDAR top {np.median(of_points):6.1f}, '
          f'model top {np.median(of_model):6.1f};  x {x[0]:6.1f} to {x[1]:6.1f}, '
          f'y {y[0]:6.1f} to {y[1]:6.1f}',
        )
      )
  print(
    '\nBiggest patches where the tops disagree by over 1 m '
    f'(100 m3 = {10000 / volume:.2f}% of the area error)'
  )
  for _, line in sorted(patches, reverse=True)[:MOST_PATCHES]:
    print('  ' + line)
  if not patches:
    print('  none')
