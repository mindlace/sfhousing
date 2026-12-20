"""Decode roofer's CityJSON solids into each footprint's own frame, one JSON line a building.

  python -m sfh_lidar.roofjson --in <roofer out dir> --candidates <ndjson> --lod 2.2|1.3
    --out <ndjson>

Roofer ran on footprints moved by +shift onto the LiDAR, with each building's ground_m as its
terrain height. Each vertex here has the shift taken off and ground_m subtracted, so a solid stands
on the drawn footprint with z in metres above the building's ground. A line:

  { bid, mode, force_lod11, pointcloud_unusable, rmse_m, planes,
    faces: [{ surface, rings: [[[x7131, y7131, zM], ...], ...],
              lng_lat: [[[lng, lat], ...], ...] }] }

Surfaces (wall, roof, ground) come from the CityJSON semantics; coordinates are rounded to 1 mm
and lng/lat to 1e-8. Faces are ordered by their least vertex and each ring starts at its least
vertex, keeping its direction, so the same solid gives the same line whatever order roofer wrote
it in. Features sharing an id are one building. A building roofer wrote with no solid of the LoD
has a line with no faces (its mode says why); a candidate roofer did not write has no line.
"""

import argparse
import glob
import json
import os
import sys

from pyproj import Transformer

TO_4326 = Transformer.from_crs('EPSG:7131', 'EPSG:4326', always_xy=True)

SURFACES = {'GroundSurface': 'ground', 'RoofSurface': 'roof', 'WallSurface': 'wall'}


def _surface(semantic, ring):
  """wall, roof or ground: the semantic's type, else the ring's facing (its Newell normal)."""
  kind = SURFACES.get((semantic or {}).get('type', ''))
  if kind:
    return kind
  if (semantic or {}).get('type', '').endswith('WallSurface'):
    return 'wall'
  nx = ny = nz = 0.0
  for (ax, ay, az), (bx, by, bz) in zip(ring, ring[1:] + ring[:1]):
    nx += (ay - by) * (az + bz)
    ny += (az - bz) * (ax + bx)
    nz += (ax - bx) * (ay + by)
  length = (nx * nx + ny * ny + nz * nz) ** 0.5
  if length == 0 or abs(nz) < 0.1 * length:
    return 'wall'
  return 'roof' if nz > 0 else 'ground'


def _from_least(ring):
  """The ring started at its least vertex, its direction kept."""
  k = min(range(len(ring)), key=lambda i: ring[i])
  return ring[k:] + ring[:k]


def _mm(v):
  return round(v, 3) + 0.0


def _attributes(features):
  """The Building's attributes: the first object of the building that carries roofer's."""
  for f in features:
    for obj in f.get('CityObjects', {}).values():
      attrs = obj.get('attributes') or {}
      if 'rf_extrusion_mode' in attrs:
        return attrs
  return {}


def decode(header, features, candidate, lod='2.2'):
  """One building's line from roofer's header (its transform) and every feature with its id."""
  scale = header['transform']['scale']
  translate = header['transform']['translate']
  dx, dy, ground = candidate['shiftDx'], candidate['shiftDy'], candidate['groundM']
  faces = []
  for f in features:
    vertices = f.get('vertices', [])

    def point(i, vertices=vertices):
      vx, vy, vz = vertices[i]
      x = vx * scale[0] + translate[0] - dx
      y = vy * scale[1] + translate[1] - dy
      z = vz * scale[2] + translate[2] - ground
      return [_mm(x), _mm(y), _mm(z)]

    for obj in f.get('CityObjects', {}).values():
      for geometry in obj.get('geometry') or []:
        if geometry.get('type') != 'Solid' or str(geometry.get('lod')) != lod:
          continue
        semantics = geometry.get('semantics') or {}
        surfaces = semantics.get('surfaces', [])
        values = semantics.get('values') or []
        for s, shell in enumerate(geometry['boundaries']):
          for k, face in enumerate(shell):
            rings = [_from_least([point(i) for i in ring]) for ring in face]
            index = values[s][k] if s < len(values) and k < len(values[s]) else None
            semantic = surfaces[index] if index is not None and index < len(surfaces) else None
            faces.append({'surface': _surface(semantic, rings[0]), 'rings': rings})
  faces.sort(key=lambda face: (min(face['rings'][0]), face['rings'], face['surface']))
  for face in faces:
    face['lng_lat'] = [
      [[round(v, 8) + 0.0 for v in TO_4326.transform(x, y)] for x, y, _ in ring]
      for ring in face['rings']
    ]
  attrs = _attributes(features)
  rmse = attrs.get('rf_rmse_lod22' if lod == '2.2' else 'rf_rmse_lod13')
  planes = attrs.get('rf_roof_planes')
  return {
    'bid': candidate['bid'],
    'mode': attrs.get('rf_extrusion_mode', 'standard'),
    'force_lod11': bool(attrs.get('rf_force_lod11', False)),
    'pointcloud_unusable': bool(attrs.get('rf_pointcloud_unusable', False)),
    'rmse_m': None if rmse is None else float(rmse),
    'planes': 0 if planes is None else int(planes),
    'faces': faces,
  }


def read_roofer(folder):
  """(header, {id: [features]}) of every `*.city.jsonl` in the folder, in name order."""
  header, by_id = None, {}
  for path in sorted(glob.glob(os.path.join(folder, '*.city.jsonl'))):
    with open(path) as f:
      for line in f:
        if not line.strip():
          continue
        obj = json.loads(line)
        if obj.get('type') == 'CityJSON':
          header = header or obj
        elif obj.get('type') == 'CityJSONFeature':
          by_id.setdefault(str(obj.get('id')), []).append(obj)
  return header, by_id


def main(argv=None):
  ap = argparse.ArgumentParser(
    prog='python -m sfh_lidar.roofjson', description=__doc__.split('\n')[0]
  )
  ap.add_argument('--in', dest='folder', required=True, help="roofer's output folder")
  ap.add_argument('--candidates', required=True, help='NDJSON of the roof-fit candidates')
  ap.add_argument('--lod', required=True, choices=['2.2', '1.3'])
  ap.add_argument('--out', required=True)
  args = ap.parse_args(argv)
  with open(args.candidates) as f:
    candidates = [json.loads(line) for line in f if line.strip()]
  header, by_id = read_roofer(args.folder)
  tmp = f'{args.out}.tmp'
  with open(tmp, 'w') as out:
    if header is not None:
      for c in sorted(candidates, key=lambda c: c['bid']):
        features = by_id.get(c['bid'])
        if features:
          line = decode(header, features, c, args.lod)
          out.write(json.dumps(line, separators=(',', ':')) + '\n')
  os.replace(tmp, args.out)
  return 0


if __name__ == '__main__':
  from sfh_lidar import roofjson as _self

  sys.exit(_self.main())
