"""Made scenes for the tower tools' tests: a box in the file's frame, its triangles and points on
its walls and roof."""

import io
import json

import laspy
import numpy as np

from sfh_lidar.rasterize import EPT_URL, FROM_7131
from sfh_towers.points import Frame, Request, polygon_of

BOX = (-10.0, -10.0, 0.0, 10.0, 10.0, 50.0)
STEP = 0.3


def grown(box, by):
  """The box with its walls moved out, its floor and roof where they were."""
  x0, y0, z0, x1, y1, z1 = box
  return x0 - by, y0 - by, z0, x1 + by, y1 + by, z1


def triangles(box):
  """The box's twelve triangles, wound outward: (12, 3, 3)."""
  x0, y0, z0, x1, y1, z1 = box
  a, b, c, d = (x0, y0), (x1, y0), (x1, y1), (x0, y1)
  out = [
    [(*a, z0), (*c, z0), (*b, z0)],
    [(*a, z0), (*d, z0), (*c, z0)],
    [(*a, z1), (*b, z1), (*c, z1)],
    [(*a, z1), (*c, z1), (*d, z1)],
  ]
  for p, q in ((a, b), (b, c), (c, d), (d, a)):
    out += [[(*p, z0), (*q, z0), (*q, z1)], [(*p, z0), (*q, z1), (*p, z1)]]
  return np.array(out, float)


def points_on(box):
  """Points on the box's four walls and its roof, every STEP metres."""
  x0, y0, z0, x1, y1, z1 = box
  xs, ys = np.arange(x0, x1 + 1e-6, STEP), np.arange(y0, y1 + 1e-6, STEP)
  zs = np.arange(z0, z1, STEP)
  parts = [np.array([(x, y, z1) for x in xs for y in ys])]
  for y in (y0, y1):
    parts.append(np.array([(x, y, z) for x in xs for z in zs]))
  for x in (x0, x1):
    parts.append(np.array([(x, y, z) for y in ys for z in zs]))
  return np.concatenate(parts)


def with_strays(points, count):
  """The points and `count` lone ones, each metres from everything."""
  k = np.arange(count)
  return np.concatenate([points, np.column_stack([15 + 3.0 * k, np.full(count, 15.0), 5.0 * k])])


ORIGIN = (52815.0, 28415.0)
SHIFT = (0.4, -0.3)
GROUND_M = 7.5


def request(box=BOX, angle=30.0, meshes=None):
  """A building of the box's plan, turned `angle` degrees, with no neighbour."""
  x0, y0, _, x1, y1, _ = box
  return Request(
    bid='made',
    ground_m=GROUND_M,
    shift=SHIFT,
    frame=Frame(ORIGIN, angle),
    footprint=polygon_of([[(x0, y0), (x1, y0), (x1, y1), (x0, y1)]]),
    neighbours=[],
    meshes=meshes or {},
  )


def laz(request, points, classes):
  """Frame points as the survey holds them: EPSG:3857, above sea level, before the shift."""
  xy = request.frame.to_map(points[:, :2]) + np.array(request.shift)
  X, Y = FROM_7131.transform(xy[:, 0], xy[:, 1])
  header = laspy.LasHeader(point_format=6, version='1.4')
  header.scales = [0.001] * 3
  header.offsets = [np.floor(X.min()), np.floor(Y.min()), 0]
  las = laspy.LasData(header)
  las.x, las.y, las.z = X, Y, points[:, 2] + request.ground_m
  las.classification = np.asarray(classes, np.uint8)
  buffer = io.BytesIO()
  las.write(buffer, do_compress=True)
  return buffer.getvalue()


class FakeSurvey:
  """Stands in for urlopen: a point cloud of one node, and every address asked for."""

  def __init__(self, laz_bytes):
    half = 20037508.342789244
    base = EPT_URL.rsplit('/', 1)[0]
    meta = {
      'dataType': 'laszip',
      'srs': {'horizontal': '3857'},
      'bounds': [-half, -half, -half, half, half, half],
    }
    self.files = {
      EPT_URL: json.dumps(meta).encode(),
      f'{base}/ept-hierarchy/0-0-0-0.json': json.dumps({'0-0-0-0': 100}).encode(),
      f'{base}/ept-data/0-0-0-0.laz': laz_bytes,
    }
    self.asked = []

  def __call__(self, url, timeout=None):
    self.asked.append(url)
    return io.BytesIO(self.files[url])
