"""Every point of the 2023 USGS scan within 75 m of the Golden Gate Bridge's line, all classes, as
float32 (u, v, z) triples in the bridge's frame (GG "Frame"; z NAVD88 metres). `points.py <out>`."""
import os
import sys
from concurrent.futures import ThreadPoolExecutor

# run with -I, which leaves out PYTHONPATH
sys.path.insert(
  0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '../../pipeline/lidar-raster')
)
import laspy
import numpy as np
from pyproj import Transformer
from sfh_lidar.ept import Ept

URL = 'https://s3-us-west-2.amazonaws.com/usgs-lidar-public/CA_SanFrancisco_1_B23/ept.json'
CACHE = os.path.expanduser('~/.cache/sfhousing/ept')
FRAME = '+proj=aeqd +lat_0=37.8197541 +lon_0=-122.4785486 +ellps=WGS84'
# the axis runs to a bearing of 354.7053
TURN = np.radians(95.2947)
REACH = 75
# the road's line from the south approach to the north one, degrees
LINE = [
  (-122.47652, 37.80805),
  (-122.47775, 37.8128),
  (-122.4779, 37.8140),
  (-122.47922, 37.8255),
  (-122.4800, 37.8305),
  (-122.4808, 37.8323),
]


def turn(x, y):
  return x * np.cos(TURN) + y * np.sin(TURN), -x * np.sin(TURN) + y * np.cos(TURN)


def unturn(u, v):
  return u * np.cos(TURN) - v * np.sin(TURN), u * np.sin(TURN) + v * np.cos(TURN)


def off_line(line, u, v):
  """How far each point is from the line."""
  far = np.full(len(u), np.inf)
  for a, b in zip(line[:-1], line[1:]):
    w = b - a
    s = np.clip(((u - a[0]) * w[0] + (v - a[1]) * w[1]) / (w @ w), 0, 1)
    far = np.minimum(far, np.hypot(u - a[0] - s * w[0], v - a[1] - s * w[1]))
  return far


def main(out):
  scan = Ept(URL, CACHE)
  from_scan = Transformer.from_crs('EPSG:3857', FRAME, always_xy=True)
  to_scan = Transformer.from_crs(FRAME, 'EPSG:3857', always_xy=True)
  from_degrees = Transformer.from_crs('EPSG:4326', FRAME, always_xy=True)
  line = np.array([turn(*from_degrees.transform(*p)) for p in LINE])

  nodes = set()
  for a, b in zip(line[:-1], line[1:]):
    for s in np.linspace(0, 1, max(2, int(np.hypot(*(b - a)) / 60) + 1)):
      x, y = unturn(*(a + s * (b - a)))
      X, Y = to_scan.transform([x - REACH - 30, x + REACH + 30], [y - REACH - 30, y + REACH + 30])
      nodes |= {key for key, _ in scan.nodes_for((X[0], Y[0], X[1], Y[1]))}

  def read(key):
    las = laspy.read(scan.node_path(key))
    u, v = turn(*from_scan.transform(np.asarray(las.x), np.asarray(las.y)))
    near = off_line(line, u, v) < REACH
    return np.c_[u[near], v[near], np.asarray(las.z)[near]].astype('<f4')

  count = 0
  part = f'{out}.part.{os.getpid()}'
  with ThreadPoolExecutor(8) as pool, open(part, 'wb') as f:
    for rows in pool.map(read, sorted(nodes)):
      count += len(rows)
      f.write(rows.tobytes())
  os.replace(part, out)
  print(count)


main(sys.argv[1])
