"""Every point of the 2023 USGS scan near a bridge, all classes, as float32 (u, v, z) triples in the
bridge's own frame (z NAVD88 metres). `points.py <request.json> <out>`; the request is
{ at, turnDeg, line, reachM }: the frame's origin in degrees (lng, lat), how far u is turned from
east, and the line in degrees with the metres to either side of it that are read."""
import json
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


def turned(x, y, by):
  return x * np.cos(by) + y * np.sin(by), -x * np.sin(by) + y * np.cos(by)


def off_line(line, u, v):
  """How far each point is from the line."""
  far = np.full(len(u), np.inf)
  for a, b in zip(line[:-1], line[1:]):
    w = b - a
    s = np.clip(((u - a[0]) * w[0] + (v - a[1]) * w[1]) / (w @ w), 0, 1)
    far = np.minimum(far, np.hypot(u - a[0] - s * w[0], v - a[1] - s * w[1]))
  return far


def main(request, out):
  with open(request) as f:
    asked = json.load(f)
  (lng, lat), reach = asked['at'], asked['reachM']
  by = np.radians(asked['turnDeg'])
  frame = f'+proj=aeqd +lat_0={lat} +lon_0={lng} +ellps=WGS84'
  scan = Ept(URL, CACHE)
  from_scan = Transformer.from_crs('EPSG:3857', frame, always_xy=True)
  to_scan = Transformer.from_crs(frame, 'EPSG:3857', always_xy=True)
  from_degrees = Transformer.from_crs('EPSG:4326', frame, always_xy=True)
  line = np.array([turned(*from_degrees.transform(*p), by) for p in asked['line']])

  nodes = set()
  for a, b in zip(line[:-1], line[1:]):
    for s in np.linspace(0, 1, max(2, int(np.hypot(*(b - a)) / 60) + 1)):
      x, y = turned(*(a + s * (b - a)), -by)
      X, Y = to_scan.transform([x - reach - 30, x + reach + 30], [y - reach - 30, y + reach + 30])
      nodes |= {key for key, _ in scan.nodes_for((X[0], Y[0], X[1], Y[1]))}

  def read(key):
    las = laspy.read(scan.node_path(key))
    u, v = turned(*from_scan.transform(np.asarray(las.x), np.asarray(las.y)), by)
    near = off_line(line, u, v) < reach
    return np.c_[u[near], v[near], np.asarray(las.z)[near]].astype('<f4')

  count = 0
  part = f'{out}.part.{os.getpid()}'
  with ThreadPoolExecutor(8) as pool, open(part, 'wb') as f:
    for rows in pool.map(read, sorted(nodes)):
      count += len(rows)
      f.write(rows.tobytes())
  os.replace(part, out)
  print(count)


main(*sys.argv[1:])
