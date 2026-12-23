"""The request the pipeline writes for a building, and the building's LiDAR points.

A request is `request.json`: bid, groundM, shift [dx, dy], frame {origin, angle}, footprint and
neighbours' rings in EPSG:7131 metres (read even-odd), and meshes by name, each a sibling file of
little-endian float64 triangle corners, nine a triangle, already in the frame. Everything here is
in the frame: metres from its origin, +x turned `angle` degrees anticlockwise from east, z above
the building's ground.
"""

import json
import os
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from functools import reduce
from pathlib import Path

import laspy
import numpy as np
import shapely
from scipy.spatial import cKDTree

from sfh_lidar.ept import Ept
from sfh_lidar.rasterize import EPT_URL, NOISE, TO_7131, _bbox_3857

EPT_CACHE = Path.home() / '.cache' / 'sfhousing' / 'ept'
FETCHES = 8  # node downloads in parallel
REACH_M = 12.0  # points this near the footprint are read

# A point with fewer points about it (itself among them) is a stray: an echo off glass, a bird, a
# rail. Heights count a third, as the beams leave a wall's rows farther apart than its columns.
STRAY_HEIGHT_SCALE = 0.33
STRAY_RADIUS_M = 0.7
STRAY_LEAST_POINTS = 14


@dataclass(frozen=True)
class Frame:
  """The file's frame: an origin in EPSG:7131 and a turn in degrees."""

  origin: tuple[float, float]
  angle: float

  def _turn(self):
    c, s = np.cos(np.radians(self.angle)), np.sin(np.radians(self.angle))
    return np.array([[c, -s], [s, c]])

  def to_local(self, xy):
    return (np.asarray(xy, float) - self.origin) @ self._turn()

  def to_map(self, xy):
    return np.asarray(xy, float) @ self._turn().T + self.origin


@dataclass(frozen=True)
class Neighbour:
  bid: str
  footprint: shapely.Geometry
  top_m: float


@dataclass(frozen=True)
class Request:
  bid: str
  ground_m: float
  shift: tuple[float, float]
  frame: Frame
  footprint: shapely.Geometry
  neighbours: list[Neighbour]
  meshes: dict[str, np.ndarray]  # (triangles, 3, 3) by name: today, model

  @staticmethod
  def load(path):
    path = Path(path)
    data = json.loads(path.read_text())
    frame = Frame(tuple(data['frame']['origin']), data['frame']['angle'])

    def local(rings):
      return polygon_of([frame.to_local(ring) for ring in rings])

    return Request(
      bid=data['bid'],
      ground_m=data['groundM'],
      shift=tuple(data['shift']),
      frame=frame,
      footprint=local(data['footprint']),
      neighbours=[Neighbour(n['bid'], local(n['rings']), n['topM']) for n in data['neighbours']],
      meshes={
        name: np.fromfile(path.parent / file, '<f8').reshape(-1, 3, 3)
        for name, file in data['meshes'].items()
      },
    )


def polygon_of(rings):
  """The ground of rings read even-odd: a ring inside another is a hole in it."""
  parts = [shapely.make_valid(shapely.Polygon(ring)) for ring in rings if len(ring) >= 3]
  return reduce(shapely.symmetric_difference, parts, shapely.Polygon())


def building_points(request, cache=EPT_CACHE):
  """The survey's points within REACH_M of the footprint, noise left out: (n, 3) in the frame."""
  points, noise = survey_points(request, cache)
  return points[~noise]


def survey_points(request, cache=EPT_CACHE):
  """The survey's points within REACH_M of the footprint, (n, 3) in the frame, and whether the
  survey calls each noise.

  Nodes the cache lacks are downloaded into it. The points are moved by the building's
  registration shift, onto the footprint as it is drawn."""
  ground = request.footprint.buffer(REACH_M)
  corners = shapely.get_coordinates(shapely.envelope(ground))
  moved = request.frame.to_map(shapely.get_coordinates(ground)) + request.shift
  source = Ept(EPT_URL, os.fspath(cache))
  box = _bbox_3857((*moved.min(0), *moved.max(0)))
  keys = [key for key, _ in source.nodes_for(box)]
  shapely.prepare(ground)
  found = [np.zeros((0, 4))]
  with ThreadPoolExecutor(FETCHES) as pool:
    for path in pool.map(source.node_path, keys):  # downloads run ahead; reads stay in order
      las = laspy.read(path)
      x, y = np.asarray(las.x), np.asarray(las.y)
      take = (x >= box[0]) & (x <= box[2]) & (y >= box[1]) & (y <= box[3])
      if not take.any():
        continue
      surveyed = np.column_stack(TO_7131.transform(x[take], y[take]))
      xy = request.frame.to_local(surveyed - request.shift)
      near = ((xy >= corners.min(0)) & (xy <= corners.max(0))).all(1)
      near[near] = shapely.contains_xy(ground, xy[near])
      z = np.asarray(las.z)[take][near] - request.ground_m
      noise = np.isin(np.asarray(las.classification)[take][near], NOISE)
      found.append(np.column_stack([xy[near], z, noise]))
  points = np.concatenate(found)
  return points[:, :3], points[:, 3] > 0


def not_stray(points):
  """Per point: whether enough others stand about it."""
  if not len(points):
    return np.zeros(0, bool)
  scaled = np.asarray(points) * [1, 1, STRAY_HEIGHT_SCALE]
  about = cKDTree(scaled).query_ball_point(scaled, STRAY_RADIUS_M, workers=-1, return_length=True)
  return about >= STRAY_LEAST_POINTS


def without_strays(points):
  return points[not_stray(points)]
