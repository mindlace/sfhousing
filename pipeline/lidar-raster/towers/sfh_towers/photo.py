"""The City's aerial photo of a building from above, turned into the file's frame. Reads
tile.sf.gov and nothing else."""

import io
import os
import urllib.error
import urllib.request
import uuid
from pathlib import Path

import matplotlib.pyplot as plt
import numpy as np
from PIL import Image

from sfh_lidar.rasterize import FROM_7131
from sfh_towers.draw import north, outline, rule, save

TILE_URL = 'https://tile.sf.gov/api/tiles/p{year}_rgb8cm/{zoom}/{x}/{y}'
USER_AGENT = 'tile-fetch/1.0'
ZOOM = 19
PIXEL_M = 0.1
HALF_WORLD_M = 20037508.342789244
TILE_M = 2 * HALF_WORLD_M / 2**ZOOM


def pixels_of(data):
  """The image's pixels; None when the bytes are not a whole image."""
  try:
    return np.asarray(Image.open(io.BytesIO(data)).convert('RGB'))
  except OSError:
    return None


def fetch_tile(year, x, y, folder):
  """The tile's pixels, kept in the folder once they are known to be an image; None where the City
  has no photo, which is asked again the next time."""
  path = Path(folder) / f'p{year}_{ZOOM}_{x}_{y}'
  kept = pixels_of(path.read_bytes()) if path.exists() else None
  if kept is not None:
    return kept
  address = TILE_URL.format(year=year, zoom=ZOOM, x=x, y=y)
  asked = urllib.request.Request(address, headers={'User-Agent': USER_AGENT})
  try:
    with urllib.request.urlopen(asked, timeout=60) as answer:
      data = answer.read()
  except urllib.error.HTTPError as error:
    if error.code != 404:
      raise
    return None
  pixels = pixels_of(data)
  if pixels is None:
    raise ValueError(f'{address} is not an image: try again later')
  path.parent.mkdir(parents=True, exist_ok=True)
  part = path.with_name(f'{path.name}.{uuid.uuid4().hex}')
  try:
    part.write_bytes(data)
    os.replace(part, path)
  finally:
    part.unlink(missing_ok=True)
  return pixels


def draw_photo(request, year, folder, path, margin=12.0):
  """The photo with the footprint on it; False when the City has none that year."""
  x0, y0, x1, y1 = request.footprint.bounds
  x0, y0, x1, y1 = x0 - margin, y0 - margin, x1 + margin, y1 + margin
  x, y = np.meshgrid(np.arange(x0, x1, PIXEL_M), np.arange(y1, y0, -PIXEL_M))
  # the photo stands where the survey does, before the building's shift
  surveyed = request.frame.to_map(np.column_stack([x.ravel(), y.ravel()])) + request.shift
  east, north_m = FROM_7131.transform(surveyed[:, 0], surveyed[:, 1])
  across, down = (east + HALF_WORLD_M) / TILE_M, (HALF_WORLD_M - north_m) / TILE_M
  tiles = np.floor(np.column_stack([across, down])).astype(int)
  image = np.full((x.size, 3), 255, np.uint8)
  found = False
  for tile_x, tile_y in np.unique(tiles, axis=0).tolist():
    pixels = fetch_tile(year, tile_x, tile_y, folder)
    if pixels is None:
      continue
    found = True
    here = (tiles[:, 0] == tile_x) & (tiles[:, 1] == tile_y)
    row = ((down[here] - tile_y) * pixels.shape[0]).astype(int)
    column = ((across[here] - tile_x) * pixels.shape[1]).astype(int)
    image[here] = pixels[row, column]
  if not found:
    print(f'the City has no {year} photo here')
    return False
  scale = 11 / max(x1 - x0, y1 - y0)
  figure, axes = plt.subplots(
    figsize=((x1 - x0) * scale + 0.6, (y1 - y0) * scale + 0.7), layout='constrained'
  )
  axes.imshow(image.reshape(*x.shape, 3), extent=(x0, x1, y0, y1))
  outline(axes, request.footprint, c='#39ff14', lw=1.6)
  rule(axes, 10, 10)
  axes.set_axisbelow(False)
  axes.grid(lw=0.4, c='w', alpha=0.35)
  axes.set_title(
    f'City and County of San Francisco aerial, p{year}_rgb8cm. Green: drawn footprint at ground.\n'
    'Tall roofs lean away from it in the photo; judge form here, not position.',
    fontsize=9,
  )
  north(axes, request.frame.angle, '#39ff14')
  save(figure, path)
  return True
