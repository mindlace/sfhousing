"""What the Python tools answer of a building, kept so that their replacement can be held to it.
Goes when they do.

  python golden.py <request.json> <out dir>   the points, noise flags, numbers and printed texts
  python golden.py --ept-box <out dir>        a made survey of one node and what was read of it
"""

import io
import json
import sys
import tempfile
from contextlib import redirect_stdout
from pathlib import Path

import numpy as np

from sfh_lidar.rasterize import EPT_URL
from sfh_towers import score
from sfh_towers.cli import cloud_from
from sfh_towers.points import Request, survey_points
from sfh_towers.profile import print_profile, print_walls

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
  first, out = args
  out = Path(out)
  out.mkdir(parents=True, exist_ok=True)
  if first == '--ept-box':
    ept_box(out)
  else:
    building(Path(first), out)


if __name__ == '__main__':
  main(sys.argv[1:])
