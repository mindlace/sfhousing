import json

import numpy as np
import pytest

from scenes import BOX, FakeSurvey, laz, points_on, request, triangles, with_strays
from sfh_lidar import ept
from sfh_towers.points import Request, building_points, without_strays


def survey(monkeypatch, made, points, classes):
  fake = FakeSurvey(laz(made, points, classes))
  monkeypatch.setattr(ept.urllib.request, 'urlopen', fake)
  return fake


def test_stray_points_are_dropped():
  assert len(without_strays(with_strays(points_on(BOX), 20))) == len(points_on(BOX))


def test_a_missing_node_is_fetched_once(monkeypatch, tmp_path):
  made = request()
  points = points_on(BOX)[::50]
  fake = survey(monkeypatch, made, points, np.ones(len(points)))
  building_points(made, tmp_path)
  assert sum(url.endswith('.laz') for url in fake.asked) == 1
  fake.asked.clear()
  assert len(building_points(made, tmp_path)) == len(points)
  assert fake.asked == []


def test_points_come_back_in_the_frame_of_the_file(monkeypatch, tmp_path):
  made = request()
  points = points_on(BOX)[::50]
  survey(monkeypatch, made, points, np.ones(len(points)))
  assert np.abs(building_points(made, tmp_path) - points).max() < 0.005


def test_noise_and_points_past_twelve_metres_are_dropped(monkeypatch, tmp_path):
  made = request()
  points = np.array([(0, 0, 50), (0, 0, 60), (0, 0, 70), (21.5, 0, 3), (22.5, 0, 3)], float)
  survey(monkeypatch, made, points, [1, 7, 18, 1, 2])
  read = building_points(made, tmp_path)
  assert sorted(np.round(read[:, 2]).tolist()) == [3, 50]
  assert read[:, 0].max() == pytest.approx(21.5, abs=0.01)


def test_a_request_is_read_into_the_frame(tmp_path):
  made = request()
  ring = made.frame.to_map(np.array([(-10, -10), (10, -10), (10, 10), (-10, 10)], float))
  hole = made.frame.to_map(np.array([(-2, -2), (2, -2), (2, 2), (-2, 2)], float))
  triangles(BOX).astype('<f8').tofile(tmp_path / 'today.bin')
  (tmp_path / 'request.json').write_text(
    json.dumps(
      {
        'bid': 'made',
        'groundM': 7.5,
        'shift': [0.4, -0.3],
        'frame': {'crs': 'EPSG:7131', 'origin': list(made.frame.origin), 'angle': 30.0},
        'footprint': [ring.tolist(), hole.tolist()],
        'neighbours': [{'bid': 'next', 'rings': [(ring + 40).tolist()], 'topM': 12.5}],
        'meshes': {'today': 'today.bin'},
      }
    )
  )
  read = Request.load(tmp_path / 'request.json')
  assert read.footprint.area == pytest.approx(400 - 16)
  assert read.footprint.bounds == pytest.approx((-10, -10, 10, 10))
  assert (read.neighbours[0].bid, read.neighbours[0].top_m) == ('next', 12.5)
  assert np.array_equal(read.meshes['today'], triangles(BOX))
