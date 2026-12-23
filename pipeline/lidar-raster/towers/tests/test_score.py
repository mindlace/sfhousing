from scenes import BOX, grown, points_on, triangles
from sfh_towers.points import polygon_of
from sfh_towers.raster import Cloud
from sfh_towers.score import print_score

FOOTPRINT = polygon_of([[(-10, -10), (10, -10), (10, 10), (-10, 10)]])


def test_an_error_no_point_measures_is_shown_as_unknown(capsys):
  points = points_on(BOX)
  cloud = Cloud(points[points[:, 2] == 50], FOOTPRINT)
  print_score(cloud, {'today': triangles(grown(BOX, 3))})
  out = capsys.readouterr().out
  [row] = [line for line in out.splitlines() if line.startswith('  today')]
  # the walls are 3 m out with nothing to say so; the roof is measured, and right
  assert row.split()[1:3] == ['no', 'points'] and row.split()[3] == '0.00'
  assert 'nan' not in out


def test_the_model_is_looked_into_when_there_is_one(capsys):
  cloud = Cloud(points_on(BOX), FOOTPRINT)
  print_score(cloud, {'today': triangles(BOX), 'model': triangles(BOX)})
  out = capsys.readouterr().out
  assert 'Where the model differs' in out and 'towers new' not in out
  print_score(cloud, {'today': triangles(BOX)})
  out = capsys.readouterr().out
  assert 'Where' not in out and 'towers new' in out
