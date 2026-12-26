"""What the Python tools answer of a building, kept so that their replacement can be held to it.
Goes when they do.

  python golden.py <request.json> <out dir>   the points, noise flags, numbers and printed texts
  python golden.py --ept-box <out dir>        a made survey of one node and what was read of it
  python golden.py --drafts <out file> <dir>...  the first drafts, from the points such runs kept
  python golden.py --outlines <out file>      made masks and their outlines
"""

import io
import json
import sys
import tempfile
from contextlib import redirect_stdout
from pathlib import Path

import numpy as np
import shapely
from scipy import ndimage

from sfh_lidar.rasterize import EPT_URL
from sfh_towers import score
from sfh_towers.cli import cloud_from
from sfh_towers.points import Request, survey_points
from sfh_towers.profile import (
  best_angle,
  longest_side_angle,
  print_profile,
  print_walls,
  turned,
)
from sfh_towers.raster import GRID_MARGIN_M, Cloud, Grid

PROFILE_STEP_M = 6.0
WALLS_FROM, WALLS_TO = 0.3, 0.6  # of the cloud's top
EPT_BOX_ANGLE = 30.0


def printed(run):
  """What `run` printed, and what it returned."""
  text = io.StringIO()
  with redirect_stdout(text):
    result = run()
  return text.getvalue(), result


def unrounded_numbers(cloud, points, request, errors):
  """score_numbers with every digit: its rounding is turned off for this one call."""
  score.round = lambda value, digits=None: float(value)
  try:
    return score.score_numbers(cloud, points, request, errors)
  finally:
    del score.round


def building(request_path, out):
  request = Request.load(request_path)
  points, noise = survey_points(request)
  cloud = cloud_from(request, points[~noise])
  points.astype('<f8').tofile(out / 'points.f64')
  noise.astype('u1').tofile(out / 'noise.u8')
  profile, _ = printed(lambda: print_profile(request, cloud, PROFILE_STEP_M))
  (out / 'profile.txt').write_text(profile)
  walls, _ = printed(lambda: print_walls(cloud, WALLS_FROM * cloud.top, WALLS_TO * cloud.top))
  (out / 'walls.txt').write_text(walls)
  table, errors = printed(lambda: score.print_score(cloud, request.meshes))
  numbers = unrounded_numbers(cloud, points, request, errors)
  (out / 'numbers.json').write_text(json.dumps(numbers, allow_nan=False) + '\n')
  # written last: a folder that has it is whole
  (out / 'score.txt').write_text(table)


def draft(folder):
  """What cli.py's `angle` prints, from the points kept in the file's frame."""
  request = Request.load(folder / 'request.json')
  points = np.fromfile(folder / 'points.f64', '<f8').reshape(-1, 3)
  points = points[np.fromfile(folder / 'noise.u8', 'u1') == 0]
  grounds = [request.footprint, *(n.footprint for n in request.neighbours)]

  def turn(points, grounds, degrees):
    points = np.column_stack([turned(points[:, :2], degrees), points[:, 2]])
    return points, [shapely.transform(g, lambda xy: turned(xy, degrees)) for g in grounds]

  points, (own, *others) = turn(points, grounds, -request.frame.angle)
  best = best_angle(points, longest_side_angle(own), own, others)
  points, (own, *others) = turn(points, [own, *others], best)
  cloud = Cloud(points, own, others)
  plan = cloud.grid.outline(cloud.plan(min(10, cloud.top / 2)), 0.35)
  ground = own if plan.is_empty else plan
  bounds = [round(float(v), 1) for v in ground.bounds]
  return {'angle': best, 'topM': round(cloud.top, 1), 'bounds': bounds}


def drafts(out, folders):
  lines = [f' "{folder.name}": {json.dumps(draft(folder))}' for folder in folders]
  out.write_text('{\n' + ',\n'.join(lines) + '\n}\n')


def outlines(out, count=6, seed=11):
  """Blots with holes, on a grid whose places are whole eighths: there no sum is rounded."""
  random = np.random.default_rng(seed)
  start = 0.125 + GRID_MARGIN_M
  grid = Grid((start, start, start, start))
  lines = []
  for k in range(count):
    shape = random.integers(12, 44), random.integers(12, 60)
    noise = ndimage.gaussian_filter(random.normal(size=shape), random.choice([1.0, 1.6, 3.0]))
    mask = noise > random.choice([-0.05, 0, 0.05])
    tolerance = [0.5, 0.35, 0.5, 1.5, 0.5, 0.0][k % 6]
    polygons = shapely.get_parts(grid.outline(mask, tolerance))
    rings = [ring for p in polygons for ring in (p.exterior, *p.interiors)]
    case = {
      'tolerance': tolerance,
      'mask': [''.join('#' if cell else '.' for cell in row) for row in mask],
      'rings': [shapely.get_coordinates(ring).tolist() for ring in rings],
    }
    lines.append(json.dumps(case, separators=(',', ':')))
  out.write_text('[\n' + ',\n'.join(lines) + '\n]\n')


def ept_box(out):
  """The tests' box, turned, as a survey of one node, laid out as the shared cache holds one."""
  sys.path.insert(0, str(Path(__file__).parent / 'tests'))
  import scenes

  made = scenes.request(angle=EPT_BOX_ANGLE)
  on_box = scenes.points_on(scenes.BOX)[::50]
  # noise above the roof (7, 18), ground within and past 12 m of the walls, and past a corner
  extra = [
    ((0, 0, 60), 7),
    ((3, -4, 65), 7),
    ((0, 0, 70), 18),
    ((-6, 5, 75), 18),
    ((21.5, 0, 3), 1),
    ((22.5, 0, 3), 1),
    ((0, -21.5, 1), 2),
    ((0, -22.5, 1), 2),
    ((-30, 0, 4), 1),
    ((0, 40, 2), 2),
    ((18, 18, 3), 1),
    ((19, 19, 3), 1),
  ]
  points = np.concatenate([on_box, np.array([p for p, _ in extra], float)])
  classes = np.concatenate([np.ones(len(on_box)), [c for _, c in extra]])
  fake = scenes.FakeSurvey(scenes.laz(made, points, classes))

  base = EPT_URL.rsplit('/', 1)[0]
  hierarchy = f'{base}/ept-hierarchy/0-0-0-0.json'
  fake.files[hierarchy] = json.dumps({'0-0-0-0': len(points)}).encode()
  for name, url in (
    ('ept.json', EPT_URL),
    ('h/0-0-0-0.json', hierarchy),
    ('n/0-0-0-0.laz', f'{base}/ept-data/0-0-0-0.laz'),
  ):
    (out / name).parent.mkdir(parents=True, exist_ok=True)
    (out / name).write_bytes(fake.files[url])

  x0, y0, x1, y1 = made.footprint.bounds
  ring = made.frame.to_map(np.array([(x0, y0), (x1, y0), (x1, y1), (x0, y1)]))
  asked = {
    'bid': made.bid,
    'groundM': made.ground_m,
    'shift': list(made.shift),
    'frame': {'crs': 'EPSG:7131', 'origin': list(made.frame.origin), 'angle': made.frame.angle},
    'footprint': [ring.tolist()],
    'neighbours': [],
    'meshes': {},
  }
  # read from the request as written, and from the files alone: every one of them is in the cache
  with tempfile.TemporaryDirectory() as scratch:
    path = Path(scratch) / 'request.json'
    path.write_text(json.dumps(asked))
    read, noise = survey_points(Request.load(path), out)
  expected = {'request': asked, 'points': read.tolist(), 'noise': noise.tolist()}
  (out / 'expected.json').write_text(json.dumps(expected, allow_nan=False) + '\n')
  print(f'ept-box: {len(points)} points made, {len(read)} read, {int(noise.sum())} noise')


def main(args):
  first, out, *folders = args
  out = Path(out)
  if first == '--drafts':
    return drafts(out, [Path(folder) for folder in folders])
  if first == '--outlines':
    return outlines(out)
  out.mkdir(parents=True, exist_ok=True)
  if first == '--ept-box':
    ept_box(out)
  else:
    building(Path(first), out)


if __name__ == '__main__':
  main(sys.argv[1:])
