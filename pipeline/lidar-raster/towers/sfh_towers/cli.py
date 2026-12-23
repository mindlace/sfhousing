"""The Python half of `npm run pipeline -- towers`.

  python -m sfh_towers.cli <command> --request <request.json> [--cache <ept dir>] [options]

Commands: angle (JSON: the best turn, the top and the plan's bounds, for a file's first draft),
profile, walls, photo, score, look. Pictures go beside the request.
"""

import argparse
import json
from pathlib import Path

import numpy as np
import shapely

from sfh_towers.points import EPT_CACHE, Request, building_points
from sfh_towers.profile import best_angle, longest_side_angle, print_profile, print_walls, turned
from sfh_towers.raster import Cloud


def cloud_of(request, cache):
  """The building's points; its ground takes in the plans of the file's shapes."""
  from sfh_towers.measure import plan_outline

  outlines = [plan_outline(m) for name, m in request.meshes.items() if name != 'today']
  points = building_points(request, cache)
  if not len(points):
    raise SystemExit(f'{request.bid}: the survey has no points here')
  return Cloud(points, request.footprint, [n.footprint for n in request.neighbours], outlines)


def angle(request, args):
  """The request's frame is turned 0 degrees: only its origin is settled yet."""
  points = building_points(request, args.cache)
  if not len(points):
    raise SystemExit(f'{request.bid}: the survey has no points here')
  own, others = request.footprint, [n.footprint for n in request.neighbours]
  best = best_angle(points, longest_side_angle(own), own, others)
  points = np.column_stack([turned(points[:, :2], best), points[:, 2]])
  own, *others = [shapely.transform(g, lambda xy: turned(xy, best)) for g in (own, *others)]
  cloud = Cloud(points, own, others)
  plan = cloud.grid.outline(cloud.plan(min(10, cloud.top / 2)), 0.35)
  ground = own if plan.is_empty else plan
  bounds = [round(v, 1) for v in ground.bounds]
  print(json.dumps({'angle': best, 'topM': round(cloud.top, 1), 'bounds': bounds}))


def profile(request, args):
  print_profile(request, cloud_of(request, args.cache), args.step)


def walls(request, args):
  cloud = cloud_of(request, args.cache)
  print_walls(cloud, args.z0, args.z1, args.turn, args.tol, args.all)


def photo(request, args):
  from sfh_towers.photo import draw_photo

  folder = args.request.parent
  drawn = [
    draw_photo(request, year, folder / 'tiles', folder / f'photo-{year}.png', args.margin)
    for year in args.year
  ]
  return 0 if any(drawn) else 1


def score(request, args):
  from sfh_towers.score import print_score, score_numbers

  cloud = cloud_of(request, args.cache)
  errors = print_score(cloud, request.meshes, args.version)
  if args.scores:
    numbers = score_numbers(cloud, request.footprint, request.meshes, errors)
    args.scores.write_text(json.dumps(numbers, allow_nan=False))


def look(request, args):
  from sfh_towers import draw

  cloud = cloud_of(request, args.cache)
  model = request.meshes.get(args.version)
  folder = args.request.parent
  every = args.what == 'all'
  if every or args.what == 'slices':
    heights = args.z or draw.picture_heights(cloud)
    draw.draw_slices(request, cloud, model, heights, folder / 'slices.png', args.half)
  if every or args.what == 'sides':
    draw.draw_sides(cloud, model, folder / 'sides.png')
  if every or args.what == 'roof':
    draw.draw_roof(request, cloud, model, folder / 'roof.png', args.above)
  if every or args.what == '3d':
    draw.draw_3d(cloud, request.meshes, folder / '3d.png')


def year(text):
  if not (len(text) == 4 and text.isdigit()):
    raise argparse.ArgumentTypeError(f'{text} is not a year')
  return text


def parser():
  p = argparse.ArgumentParser(prog='towers')
  commands = p.add_subparsers(dest='command', required=True)

  def command(run, help):
    c = commands.add_parser(run.__name__, help=help)
    c.add_argument('--request', type=Path, required=True, help=argparse.SUPPRESS)
    c.add_argument('--cache', type=Path, default=EPT_CACHE, help=argparse.SUPPRESS)
    c.set_defaults(run=run)
    return c

  def with_version(c):
    c.add_argument('--version', choices=['plain', 'detailed'], default='detailed')
    return c

  command(angle, 'the frame of a building with no file yet')
  c = command(profile, 'plan area and extents by height, roof heights')
  c.add_argument('--step', type=float, default=6)
  c = command(walls, 'where the straight walls are between two heights, and the outline there')
  c.add_argument('z0', type=float)
  c.add_argument('z1', type=float)
  c.add_argument('--turn', type=float, default=0, help='look along axes turned by these degrees')
  c.add_argument('--tol', type=float, default=0.5, help="how far the outline's edges may move, m")
  c.add_argument('--all', action='store_true', help='count points well inside the outline too')
  c = command(photo, "the City's aerial from above")
  c.add_argument('--year', type=year, nargs='+', default=['2023'])
  c.add_argument('--margin', type=float, default=12)
  c = with_version(command(score, 'score today and both shapes, and say where one is wrong'))
  c.add_argument('--scores', type=Path, help='write the numbers to this file too')
  c = with_version(command(look, 'draw the points and the shapes'))
  c.add_argument(
    'what', nargs='?', default='all', choices=['all', 'slices', 'sides', 'roof', '3d']
  )
  c.add_argument('--z', type=float, nargs='+', help='slices: the heights')
  c.add_argument('--half', type=float, default=1.0, help='slices: metres of points each way')
  c.add_argument('--above', type=float, help='roof: colour only heights above this')
  return p


def main():
  args = parser().parse_args()
  return args.run(Request.load(args.request), args) or 0


if __name__ == '__main__':
  raise SystemExit(main())
