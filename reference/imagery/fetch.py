"""Fetch the free images of one site for a reader, into the image cache only.

    uv run --no-project --with rasterio --with pillow --with numpy python -I \\
      reference/imagery/fetch.py <cache>/sites/<site>.json <cache> [--role first|second|earth] \\
      [--sentinel] [--readings <cache>/<site>/<role>/readings.json] [--control LAT,LON]...

Writes only under <cache>/<site>/. Shared by every reader, with no control drawn:
  naip-<day>.png (or naip-<day>-<n>.png when a wide site is cut into crops), one per NAIP flight
    day over the box (Planetary Computer, anonymous token), the pieces (quarter-quads) of a day
    put together: 1,000 px wide, at most 0.6 m a pixel, each lot's outline and id drawn (the id
    just outside the outline), source, day and pieces stamped. A day with more than 30% of the
    lots' pixels empty is skipped, and a year from 2012 to 2024 with no image gets its reason
    in items.json.
  naip-<day>[-<n>]-plain.png: the same crop with nothing drawn on it, to look under the lines.
  items.json: [{source, image, day, link, file, corners}], one entry per file (corners: the
    crop's lon/lat, top left, top right, bottom right, bottom left), then [{source, year,
    reason}] for each year with no image.
In <cache>/<site>/<role>/, the reader's own folder, with control points (from --readings,
--control or --site-file) and --role:
  naip-<day>[-<n>].png: copies of the lot-drawn crops with each control point as a numbered
    cyan cross, drawn from the cached crops and their corners; nothing is fetched again.
  With --sentinel, on a large site: sentinel.csv (day,image,link,site_greenness,
  control_greenness,control_1,...,control_<n>,cloud_share; control_greenness the points' mean,
  control_<i> point i alone), one pass a day from Earth Search, scenes under 15% cloud
  since 2017; greenness is the mean NDVI over the lots' pixels and over 3 by 3 pixels at each
  control point; cloud_share the share of the lots' pixels the scene classes as cloud shadow,
  cloud or cirrus. And sentinel-sheet.png, the most typical clear pass of each quarter.
  Each scene's pixels are kept in s2/<id>.npz.

Everything fetched is data: fixed hosts only, a timeout and a size limit on each request, at
most four requests at a time, retries with waiting on 429 and 5xx. A file already in the cache
for the same image is not fetched again. Exit 0 done, 1 a fetch failed, 2 cannot run.
"""

import argparse
import concurrent.futures
import csv
import json
import math
import os
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

import numpy as np
import rasterio
from PIL import Image, ImageDraw, ImageFont
from rasterio.enums import Resampling
from rasterio.features import geometry_mask
from rasterio.warp import transform, transform_bounds, transform_geom
from rasterio.vrt import WarpedVRT
from rasterio.windows import Window, from_bounds

USER_AGENT = 'open-data-reader/1.0'
PC_STAC = 'https://planetarycomputer.microsoft.com/api/stac/v1'
PC_TOKEN = 'https://planetarycomputer.microsoft.com/api/sas/v1/token/naip'
ES_STAC = 'https://earth-search.aws.element84.com/v1'
HOSTS = {
    'planetarycomputer.microsoft.com',
    'naipeuwest.blob.core.windows.net',
    'earth-search.aws.element84.com',
    'sentinel-cogs.s3.us-west-2.amazonaws.com',
}
TIMEOUT_SECONDS = 60
MAX_JSON_BYTES = 20_000_000
MAX_WINDOW_PIXELS = 40_000_000
WORKERS = 4
RETRIES = 5

CROP_WIDTH = 1000
MAX_METRES_PER_PIXEL = 0.6
MAX_CROP_ASPECT = 1.25
MAX_EMPTY_SHARE = 0.3
NAIP_YEARS = (2012, 2014, 2016, 2018, 2020, 2022, 2024)
MAX_PAGES = 200
S2_START = '2017-01-01T00:00:00Z'
S2_MAX_SCENE_CLOUD = 15
S2_BANDS = ('red', 'green', 'blue', 'nir', 'scl')
S2_CLOUD_CLASSES = (3, 8, 9, 10)
S2_MAX_NODATA_SHARE = 0.1
CONTROL_MARGIN_METRES = 40
SHEET_TILE = 300
SHEET_COLUMNS = 6
SHEET_MAX_CLOUD = 0.05

GDAL_ENV = dict(
    AWS_NO_SIGN_REQUEST='YES',
    GDAL_DISABLE_READDIR_ON_OPEN='EMPTY_DIR',
    CPL_VSIL_CURL_ALLOWED_EXTENSIONS='.tif',
    GDAL_HTTP_USERAGENT=USER_AGENT,
    GDAL_HTTP_TIMEOUT=str(TIMEOUT_SECONDS),
    GDAL_HTTP_MAX_RETRY=str(RETRIES),
    GDAL_HTTP_RETRY_DELAY='3',
    GDAL_HTTP_RETRY_CODES='429,500,502,503,504',
)


class CannotRun(Exception):
    pass


def checked_url(url):
    parts = urllib.parse.urlsplit(url)
    if parts.scheme != 'https' or parts.hostname not in HOSTS:
        raise CannotRun(f'refused host: {parts.scheme}://{parts.hostname}')
    return url


def http_json(url, body=None):
    """GET, or POST `body`, as JSON; retries with waiting on 429, 5xx and network faults."""
    checked_url(url)
    data = None if body is None else json.dumps(body).encode()
    headers = {'user-agent': USER_AGENT, 'accept': 'application/json'}
    if data is not None:
        headers['content-type'] = 'application/json'
    for attempt in range(RETRIES + 1):
        request = urllib.request.Request(url, data=data, headers=headers)
        try:
            with urllib.request.urlopen(request, timeout=TIMEOUT_SECONDS) as response:
                checked_url(response.geturl())
                raw = response.read(MAX_JSON_BYTES + 1)
                if len(raw) > MAX_JSON_BYTES:
                    raise CannotRun(f'{url}: over {MAX_JSON_BYTES} bytes')
                return json.loads(raw)
        except urllib.error.HTTPError as e:
            if attempt == RETRIES or not (e.code == 429 or e.code >= 500):
                raise
            wait = e.headers.get('retry-after')
            time.sleep(min(float(wait), 120) if wait and wait.isdigit() else 2 ** (attempt + 1))
        except urllib.error.URLError:
            if attempt == RETRIES:
                raise
            time.sleep(2 ** (attempt + 1))
    raise CannotRun(f'{url}: no answer')


def stac_search(root, body):
    """Every feature of a STAC search, following next links on the same host."""
    features, url = [], f'{root}/search'
    seen = set()
    while True:
        key = (url, json.dumps(body, sort_keys=True))
        if key in seen or len(seen) >= MAX_PAGES:
            raise CannotRun(f'{root}: the search repeats its pages')
        seen.add(key)
        page = http_json(url, body)
        features += page.get('features', [])
        following = [link for link in page.get('links', []) if link.get('rel') == 'next']
        if not following or not page.get('features'):
            return features
        url = checked_url(following[0]['href'])
        if following[0].get('method', 'GET').upper() == 'POST':
            body = following[0].get('body', body)
        else:
            body = None


def read_json_file(path):
    with open(path, encoding='utf8') as f:
        return json.load(f)


def write_json_file(path, value):
    tmp = f'{path}.tmp'
    with open(tmp, 'w', encoding='utf8') as f:
        json.dump(value, f, indent=1)
        f.write('\n')
    os.replace(tmp, path)


def font(size):
    try:
        return ImageFont.load_default(size=size)
    except TypeError:
        return ImageFont.load_default()


# ---------------------------------------------------------------- drawing


def lot_rings(site):
    """[(lot, [[(lon, lat), ...], ...])] for each lot's rings."""
    out = []
    for feature in site['outlines']['features']:
        rings = [
            [(x, y) for x, y in ring]
            for polygon in feature['geometry']['coordinates']
            for ring in polygon
        ]
        out.append((feature['properties']['lot'], rings))
    return out


def to_pixels(points, crs, inverse_transform, scale, offset=(0, 0)):
    """Lon/lat points to pixels of an image: raster CRS, raster pixel, then crop pixel."""
    xs, ys = transform('EPSG:4326', crs, [p[0] for p in points], [p[1] for p in points])
    out = []
    for x, y in zip(xs, ys):
        col, row = inverse_transform * (x, y)
        out.append(((col - offset[0]) * scale, (row - offset[1]) * scale))
    return out


LABEL_GAPS = (3, 12, 28, 48)
LABEL_SAMPLES = 32
LEADER_FROM = 6


def ring_samples(ring, count):
    """`count` points spread along a closed ring's perimeter."""
    edges = [(ring[i], ring[(i + 1) % len(ring)]) for i in range(len(ring))]
    lengths = [math.dist(a, b) for a, b in edges]
    total = sum(lengths)
    if total == 0:
        return [ring[0]]
    out, walked, edge = [], 0.0, 0
    for k in range(count):
        target = total * k / count
        while walked + lengths[edge] < target:
            walked += lengths[edge]
            edge += 1
        (ax, ay), (bx, by) = edges[edge]
        t = (target - walked) / lengths[edge] if lengths[edge] else 0
        out.append((ax + t * (bx - ax), ay + t * (by - ay)))
    return out


def place_label(size, text_size, ring, lots_mask, taken):
    """The label's box just outside its lot: the spot beside the outline that covers the least
    of any lot's ground, then of the labels already placed, then lies nearest. Returns the box
    and the outline point it belongs to."""
    width, height = size
    text_width, text_height = text_size
    cx = sum(p[0] for p in ring) / len(ring)
    cy = sum(p[1] for p in ring) / len(ring)
    best = None
    for gap in LABEL_GAPS:
        for px, py in ring_samples(ring, LABEL_SAMPLES):
            dx, dy = px - cx, py - cy
            norm = math.hypot(dx, dy) or 1
            dx, dy = dx / norm, dy / norm
            left = px + dx * (text_width / 2 + gap) - text_width / 2
            top = py + dy * (text_height / 2 + gap) - text_height / 2
            box = (round(left), round(top), round(left + text_width), round(top + text_height))
            if box[0] < 0 or box[1] < 0 or box[2] > width or box[3] > height:
                continue
            ground = int(lots_mask[box[1] : box[3], box[0] : box[2]].sum())
            labels = int(taken[box[1] : box[3], box[0] : box[2]].sum())
            score = (ground, labels, gap)
            if best is None or score < best[0]:
                best = (score, box, (px, py))
        if best is not None and best[0][:2] == (0, 0):
            break
    return (best[1], best[2]) if best else (None, None)


def draw_lots(image, site, crs, inverse_transform, scale, offset, label_size, width):
    """Each lot's outline, and with `label_size` its id just outside the outline (a thin leader
    where it sits away from it), so no lot's ground is covered by a label where room allows."""
    draw = ImageDraw.Draw(image)
    lots = []
    for lot, rings in lot_rings(site):
        pixels = [to_pixels(r, crs, inverse_transform, scale, offset) for r in rings]
        lots.append((lot, [p for p in pixels if len(p) > 1]))
    for _, rings in lots:
        for ring in rings:
            draw.line(ring + [ring[0]], fill='black', width=width + 2)
            draw.line(ring + [ring[0]], fill='yellow', width=width)
    if label_size <= 0:
        return
    label = font(label_size)
    mask_image = Image.new('L', image.size, 0)
    mask_draw = ImageDraw.Draw(mask_image)
    for _, rings in lots:
        for ring in rings:
            if len(ring) > 2:
                mask_draw.polygon(ring, fill=1, outline=1)
    lots_mask = np.array(mask_image, dtype=bool)
    taken = np.zeros_like(lots_mask)
    for lot, rings in sorted(lots, key=lambda item: item[0]):
        if not rings:
            continue
        ring = max(rings, key=len)
        left, top, right, bottom = draw.textbbox((0, 0), lot, font=label, stroke_width=2)
        box, anchor = place_label(image.size, (right - left, bottom - top), ring, lots_mask, taken)
        if box is None:
            continue
        taken[box[1] : box[3], box[0] : box[2]] = True
        nearest = (min(max(anchor[0], box[0]), box[2]), min(max(anchor[1], box[1]), box[3]))
        if math.dist(nearest, anchor) > LEADER_FROM:
            draw.line([anchor, nearest], fill='black', width=3)
            draw.line([anchor, nearest], fill='yellow', width=1)
        draw.text(
            (box[0] - left, box[1] - top),
            lot,
            fill='yellow',
            font=label,
            stroke_width=2,
            stroke_fill='black',
        )


def draw_crosses(image, points, size):
    """A cyan cross, numbered, at each pixel point."""
    draw = ImageDraw.Draw(image)
    for i, (cx, cy) in enumerate(points, start=1):
        for colour, width in (('black', 4), ('cyan', 2)):
            draw.line([(cx - size, cy), (cx + size, cy)], fill=colour, width=width)
            draw.line([(cx, cy - size), (cx, cy + size)], fill=colour, width=width)
        if size >= 6:
            draw.text(
                (cx + size + 2, cy),
                f'control {i}',
                fill='cyan',
                font=font(14),
                anchor='lm',
                stroke_width=2,
                stroke_fill='black',
            )


def draw_control(image, control, crs, inverse_transform, scale, offset, size):
    points = [
        to_pixels([(lon, lat)], crs, inverse_transform, scale, offset)[0] for lat, lon in control
    ]
    draw_crosses(image, points, size)


def corner_pixel(corners, width, height, lon, lat):
    """The pixel of a lon/lat on a crop, inverting the brief's bilinear formula over its
    corners (top left, top right, bottom right, bottom left) by Newton's method."""
    (x0, y0), (x1, y1), (x2, y2), (x3, y3) = corners
    u = v = 0.5
    for _ in range(20):
        fx = x0 * (1 - u) * (1 - v) + x1 * u * (1 - v) + x2 * u * v + x3 * (1 - u) * v - lon
        fy = y0 * (1 - u) * (1 - v) + y1 * u * (1 - v) + y2 * u * v + y3 * (1 - u) * v - lat
        dxu = (x1 - x0) * (1 - v) + (x2 - x3) * v
        dxv = (x3 - x0) * (1 - u) + (x2 - x1) * u
        dyu = (y1 - y0) * (1 - v) + (y2 - y3) * v
        dyv = (y3 - y0) * (1 - u) + (y2 - y1) * u
        det = dxu * dyv - dxv * dyu
        if det == 0:
            break
        u -= (fx * dyv - fy * dxv) / det
        v -= (fy * dxu - fx * dyu) / det
    return u * width, v * height


def cross_crops(out_dir, role_dir, control):
    """Copies of the cached lot-drawn crops with the role's control crosses, in the role's own
    folder; nothing is fetched. The shared crops are never drawn on."""
    items_path = os.path.join(out_dir, 'items.json')
    if not os.path.exists(items_path):
        raise CannotRun('no items.json: fetch the aerial photos first')
    entries = read_json_file(items_path)
    drawn = [e for e in entries if e.get('file') and not e['file'].endswith('-plain.png')]
    lacking = [e['file'] for e in drawn if 'corners' not in e]
    if lacking:
        raise CannotRun(
            f'{len(lacking)} crops have no corners ({lacking[0]} first): '
            'remove items.json and the crops, and fetch the aerial photos again'
        )
    count = 0
    for entry in drawn:
        name = entry['file']
        with Image.open(os.path.join(out_dir, name)) as source:
            crop = source.convert('RGB')
        points = [
            corner_pixel(entry['corners'], crop.width, crop.height, lon, lat)
            for lat, lon in control
        ]
        draw_crosses(crop, points, 10)
        crop.save(os.path.join(role_dir, name))
        inside = sum(0 <= x < crop.width and 0 <= y < crop.height for x, y in points)
        count += 1
        print(f'crossed {name}: {inside} of {len(points)} control points on the crop')
    print(f'{count} crossed crops')
    return 0


def stamp(image, text, size):
    draw = ImageDraw.Draw(image)
    draw.text((8, 6), text, fill='white', font=font(size), stroke_width=3, stroke_fill='black')


def scale_bar(image, metres_per_pixel):
    draw = ImageDraw.Draw(image)
    metres = 20
    length = metres / metres_per_pixel
    x0, y = 12, image.height - 16
    draw.line([(x0, y), (x0 + length, y)], fill='black', width=6)
    draw.line([(x0, y), (x0 + length, y)], fill='white', width=3)
    draw.text(
        (x0 + length + 6, y),
        f'{metres} m',
        fill='white',
        font=font(14),
        anchor='lm',
        stroke_width=2,
        stroke_fill='black',
    )


# ---------------------------------------------------------------- NAIP


def crops(width_metres, height_metres):
    """Columns and rows of crops: none wider than 1,000 px at 0.6 m, none much taller."""
    columns = max(1, math.ceil(width_metres / (CROP_WIDTH * MAX_METRES_PER_PIXEL)))
    crop_width = width_metres / columns
    rows = max(1, math.ceil(height_metres / (crop_width * MAX_CROP_ASPECT)))
    return columns, rows


def signed(feature, token):
    """The item's image on its fixed host, with the token joined to any query it has."""
    href = checked_url(feature['assets']['image']['href'])
    return f'{href}{"&" if "?" in href else "?"}{token}'


def lot_pixels(site, crs, grid, shape):
    """The pixels of a grid inside the site's lots (all touched when no centre is)."""
    geoms = [transform_geom('EPSG:4326', crs, f['geometry']) for f in site['outlines']['features']]
    mask = geometry_mask(geoms, out_shape=shape, transform=grid, invert=True)
    if not mask.any():
        mask = geometry_mask(geoms, out_shape=shape, transform=grid, invert=True, all_touched=True)
    return mask


def read_day(features, token, site):
    """The pieces of one flight day put together over the box, on the first piece's own pixel
    grid: each read through a warped view of that grid, a pixel taken from the first piece that
    has it. Returns (pixels, grid, crs, pieces used, share of the lots' pixels left empty)."""
    with rasterio.open(signed(features[0], token)) as raster:
        crs, origin = raster.crs, raster.transform
    resolution = abs(origin.a)
    west, south, east, north = transform_bounds('EPSG:4326', crs, *site['bbox'])
    # Snap the box out to the first piece's pixel edges, so it is read with no resampling.
    west = origin.c + math.floor((west - origin.c) / resolution) * resolution
    north = origin.f - math.floor((origin.f - north) / resolution) * resolution
    width = math.ceil((east - west) / resolution)
    height = math.ceil((north - south) / resolution)
    if width * height > MAX_WINDOW_PIXELS:
        raise CannotRun(f'{features[0]["id"]}: window of {width * height} px')
    grid = rasterio.transform.from_origin(west, north, resolution, resolution)
    pixels = np.zeros((3, height, width), dtype=np.uint8)
    used = []
    for feature in features:
        filled = pixels.any(axis=0)
        if filled.all():
            break
        with rasterio.open(signed(feature, token)) as raster:
            with WarpedVRT(
                raster,
                crs=crs,
                transform=grid,
                width=width,
                height=height,
                resampling=Resampling.nearest,
            ) as view:
                part = view.read([1, 2, 3])
        new = part.any(axis=0) & ~filled
        if new.any():
            pixels[:, new] = part[:, new]
            used.append(feature)
    mask = lot_pixels(site, crs, grid, (height, width))
    empty = float((~pixels.any(axis=0))[mask].mean()) if mask.any() else 1.0
    return pixels, grid, crs, used, empty


def corners_of(grid, crs, box):
    """The lon/lat of a crop's corners: top left, top right, bottom right, bottom left."""
    left, top, right, bottom = box
    pixels = ((left, top), (right, top), (right, bottom), (left, bottom))
    points = [grid * (x, y) for x, y in pixels]
    lons, lats = transform(crs, 'EPSG:4326', [p[0] for p in points], [p[1] for p in points])
    return [[round(lon, 7), round(lat, 7)] for lon, lat in zip(lons, lats)]


def render_day(pixels, grid, crs, site, day, image):
    """The crops of one day's pixels: [(file name, picture, corners)], each drawn crop followed
    by its plain twin."""
    _, height_px, width_px = pixels.shape
    resolution = abs(grid.a)
    columns, rows = crops(width_px * resolution, height_px * resolution)
    whole = Image.fromarray(np.ascontiguousarray(pixels.transpose(1, 2, 0)))
    inverse = ~grid
    metres_per_pixel = (width_px * resolution / columns) / CROP_WIDTH
    files = []
    for row in range(rows):
        for column in range(columns):
            left, right = width_px * column / columns, width_px * (column + 1) / columns
            top, bottom = height_px * row / rows, height_px * (row + 1) / rows
            scale = CROP_WIDTH / (right - left)
            size = (CROP_WIDTH, max(1, round((bottom - top) * scale)))
            crop = whole.resize(size, Image.LANCZOS, box=(left, top, right, bottom))
            plain = crop.copy()
            draw_lots(crop, site, crs, inverse, scale, (left, top), 18, 3)
            part = '' if rows * columns == 1 else f' crop {row * columns + column + 1}'
            stamp(crop, f'NAIP {day}  {image}{part}', 20)
            scale_bar(crop, metres_per_pixel)
            name = (
                f'naip-{day}.png'
                if rows * columns == 1
                else f'naip-{day}-{row * columns + column + 1}.png'
            )
            corners = corners_of(grid, crs, (left, top, right, bottom))
            files.append((name, crop, corners))
            files.append((name.replace('.png', '-plain.png'), plain, corners))
    return files


def fetch_naip(site, out_dir):
    """Every NAIP day over the box, the pieces of a day put together; each year from 2012 to
    2024 with no image gets a reason in items.json."""
    items_path = os.path.join(out_dir, 'items.json')
    items = read_json_file(items_path) if os.path.exists(items_path) else []
    known_empty = {}
    for entry in items:
        if 'reason' in entry:
            for day, share in entry.get('emptyDays', {}).items():
                known_empty[day] = share
    files = [e for e in items if 'file' in e]
    features = stac_search(PC_STAC, {'collections': ['naip'], 'bbox': site['bbox'], 'limit': 100})
    by_day = {}
    for feature in features:
        by_day.setdefault(feature['properties']['datetime'][:10], []).append(feature)
    token = None
    failed = 0
    empty_days, failed_days = {}, {}
    for day in sorted(by_day):
        done = [e for e in files if e['day'] == day]
        names = {e['file'] for e in done}
        whole = all(f.replace('.png', '-plain.png') in names for f in names if '-plain' not in f)
        if done and whole and all(os.path.exists(os.path.join(out_dir, f)) for f in names):
            print(f'naip {day} cached {done[0]["image"]}')
            continue
        if day in known_empty:
            empty_days[day] = known_empty[day]
            print(f'skip naip {day}: {known_empty[day]:.0%} of the lots empty (known)')
            continue
        if token is None:
            token = http_json(PC_TOKEN)['token']
        pieces = sorted(by_day[day], key=lambda f: f['id'])
        try:
            with rasterio.Env(**GDAL_ENV):
                pixels, grid, crs, used, empty = read_day(pieces, token, site)
        except (rasterio.errors.RasterioError, CannotRun, OSError) as e:
            print(f'fail naip {day}: {str(e)[:120]}')
            failed_days[day] = str(e)[:120]
            failed += 1
            continue
        if empty > MAX_EMPTY_SHARE or not used:
            ids = ', '.join(f['id'] for f in pieces)
            print(f'skip naip {day} ({ids}): {empty:.0%} of the lots empty')
            empty_days[day] = round(empty, 3)
            continue
        image = '+'.join(f['id'] for f in used)
        link = f'{PC_STAC}/collections/naip/items/{used[0]["id"]}'
        files = [e for e in files if e['day'] != day]
        for name, picture, corners in render_day(pixels, grid, crs, site, day, image):
            picture.save(os.path.join(out_dir, name))
            files.append(
                {
                    'source': 'naip',
                    'image': image,
                    'day': day,
                    'link': link,
                    'file': name,
                    'corners': corners,
                }
            )
            print(f'naip {day} {image} {name} {picture.width}x{picture.height}')
    years = {int(e['day'][:4]) for e in files}
    missing = []
    for year in NAIP_YEARS:
        if year in years:
            continue
        tried = sorted(d for d in by_day if d.startswith(str(year)))
        reasons = [
            f'{d}: {empty_days[d]:.0%} of the lots empty' if d in empty_days
            else f'{d}: fetch failed ({failed_days.get(d, "unknown")})'
            for d in tried
        ]
        reason = '; '.join(reasons) if reasons else 'no NAIP item over the box'
        entry = {'source': 'naip', 'year': year, 'reason': reason}
        if any(d in empty_days for d in tried):
            entry['emptyDays'] = {d: empty_days[d] for d in tried if d in empty_days}
        missing.append(entry)
        print(f'no naip {year}: {reason}')
    files.sort(key=lambda e: (e['day'], e['file']))
    write_json_file(items_path, files + missing)
    return failed


# ---------------------------------------------------------------- Sentinel-2


def outward_window(bounds, raster_transform):
    window = from_bounds(*bounds, raster_transform)
    col0, row0 = math.floor(window.col_off), math.floor(window.row_off)
    col1 = math.ceil(window.col_off + window.width)
    row1 = math.ceil(window.row_off + window.height)
    return Window(col0, row0, col1 - col0, row1 - row0)


def read_scene(feature, read_box, s2_dir):
    """One scene's pixels over the read box, from its cache file or the network."""
    path = os.path.join(s2_dir, f'{feature["id"]}.npz')
    if os.path.exists(path):
        with np.load(path, allow_pickle=False) as kept:
            return {k: kept[k] for k in kept.files}
    day = feature['properties']['datetime'][:10]
    out = {}
    with rasterio.Env(**GDAL_ENV):
        with rasterio.open(checked_url(feature['assets']['red']['href'])) as red:
            crs = red.crs
            window = outward_window(transform_bounds('EPSG:4326', crs, *read_box), red.transform)
            if window.width * window.height > MAX_WINDOW_PIXELS:
                raise CannotRun(f'{feature["id"]}: window too large')
            grid = red.window_transform(window)
            shape = (int(window.height), int(window.width))
            bounds = rasterio.windows.bounds(window, red.transform)
            out['red'] = red.read(1, window=window, boundless=True, fill_value=0)
        for band in S2_BANDS[1:]:
            with rasterio.open(checked_url(feature['assets'][band]['href'])) as raster:
                if raster.crs != crs:
                    raise CannotRun(f'{feature["id"]}: {band} in another CRS')
                band_window = from_bounds(*bounds, raster.transform)
                out[band] = raster.read(
                    1,
                    window=band_window,
                    out_shape=shape,
                    boundless=True,
                    fill_value=0,
                    resampling=Resampling.nearest,
                )
    applied = feature['properties'].get('earthsearch:boa_offset_applied', False)
    out['offset'] = np.array(0 if applied or day < '2022-01-25' else -1000)
    out['transform'] = np.array(list(grid)[:6], dtype=float)
    out['crs'] = np.array(crs.to_wkt())
    np.savez_compressed(path, **out)
    return out


def scene_values(scene, site, control):
    """(site greenness, control greenness (the points' mean), cloud share, no-data share,
    reflectance, grid, crs, each control point's greenness)."""
    grid = rasterio.Affine(*scene['transform'].tolist())
    crs = rasterio.crs.CRS.from_wkt(str(scene['crs']))
    offset = float(scene['offset'])
    reflectance = {
        band: (scene[band].astype(float) + offset) / 10_000
        for band in ('red', 'green', 'blue', 'nir')
    }
    nir, red = reflectance['nir'], reflectance['red']
    with np.errstate(divide='ignore', invalid='ignore'):
        ndvi = np.where(nir + red > 0, (nir - red) / (nir + red), np.nan)
    shape = red.shape
    mask = lot_pixels(site, crs, grid, shape)
    scl = scene['scl'][mask]
    nodata = float(((scl == 0) | (scene['red'][mask] == 0)).mean())
    cloud = float(np.isin(scl, S2_CLOUD_CLASSES).mean())
    site_greenness = float(np.nanmean(ndvi[mask])) if np.isfinite(ndvi[mask]).any() else math.nan
    inverse = ~grid
    controls = []
    xs, ys = transform('EPSG:4326', crs, [p[1] for p in control], [p[0] for p in control])
    for x, y in zip(xs, ys):
        col, row = (int(math.floor(v)) for v in inverse * (x, y))
        if not (1 <= row < shape[0] - 1 and 1 <= col < shape[1] - 1):
            raise CannotRun('a control point is outside the read box')
        block = ndvi[row - 1 : row + 2, col - 1 : col + 2]
        controls.append(float(np.nanmean(block)) if np.isfinite(block).any() else math.nan)
    mean = float(np.mean(controls))
    return site_greenness, mean, cloud, nodata, reflectance, grid, crs, controls


def read_box_of(site, control):
    west, south, east, north = site['bbox']
    latitude = (south + north) / 2
    pad_lat = CONTROL_MARGIN_METRES / 111_195
    pad_lon = pad_lat / math.cos(math.radians(latitude))
    for lat, lon in control:
        west, east = min(west, lon - pad_lon), max(east, lon + pad_lon)
        south, north = min(south, lat - pad_lat), max(north, lat + pad_lat)
    return [west, south, east, north]


def sheet_tile(reflectance, grid, crs, site, control, text):
    rgb = np.stack([reflectance[b] for b in ('red', 'green', 'blue')], axis=-1)
    rgb = (np.clip(rgb / 0.3, 0, 1) ** 0.7 * 255).astype('uint8')
    image = Image.fromarray(rgb)
    scale = SHEET_TILE / image.width
    image = image.resize((SHEET_TILE, max(1, round(image.height * scale))), Image.NEAREST)
    draw_lots(image, site, crs, ~grid, scale, (0, 0), 0, 1)
    draw_control(image, control, crs, ~grid, scale, (0, 0), 4)
    stamp(image, text, 14)
    return image


def day_order(row):
    _, image, site_greenness, control_greenness, cloud, _, _ = row
    possible = -1 <= site_greenness <= 1 and -1 <= control_greenness <= 1
    return (not possible, cloud, image)


def fetch_sentinel(site, control, out_dir):
    """Greenness over the site and the control, written into the role's folder `out_dir`."""
    s2_dir = os.path.join(out_dir, 's2')
    os.makedirs(s2_dir, exist_ok=True)
    read_box = read_box_of(site, control)
    features = stac_search(
        ES_STAC,
        {
            'collections': ['sentinel-2-l2a'],
            'bbox': read_box,
            'datetime': f'{S2_START}/..',
            'limit': 200,
            'query': {'eo:cloud_cover': {'lt': S2_MAX_SCENE_CLOUD}},
        },
    )
    print(f'sentinel-2 {len(features)} scenes under {S2_MAX_SCENE_CLOUD}% cloud')
    failed = 0

    def one(feature):
        hosts = {urllib.parse.urlsplit(feature['assets'][b]['href']).hostname for b in S2_BANDS}
        if not hosts <= HOSTS:
            print(f'skip sentinel-2 {feature["id"]}: its files are not on a fixed host')
            return feature, False
        try:
            return feature, read_scene(feature, read_box, s2_dir)
        except (rasterio.errors.RasterioError, CannotRun, KeyError, OSError) as e:
            print(f'fail sentinel-2 {feature["id"]}: {str(e)[:120]}')
            return feature, None

    with concurrent.futures.ThreadPoolExecutor(WORKERS) as pool:
        results = list(pool.map(one, features))
    by_day = {}
    for feature, scene in results:
        if scene is None:
            failed += 1
            continue
        if scene is False:
            continue
        day = feature['properties']['datetime'][:10]
        values = scene_values(scene, site, control)
        site_greenness, control_greenness, cloud, nodata = values[:4]
        if nodata > S2_MAX_NODATA_SHARE or not math.isfinite(site_greenness):
            print(f'skip sentinel-2 {feature["id"]}: {nodata:.0%} of the site has no data')
            continue
        if not math.isfinite(control_greenness):
            print(f'skip sentinel-2 {feature["id"]}: no data at the control')
            continue
        row = (day, feature['id'], site_greenness, control_greenness, cloud, values[4:7], values[7])
        # A day with only a faulty scene (NDVI outside -1 to 1, as the offset taken twice off
        # Sentinel-2C's early scenes gives) is written as measured: imagery greenness drops it.
        # Nothing is corrected by guess.
        # Of two scenes of one day (Earth Search keeps reprocessed copies, and S2C flew beside
        # S2A in late 2024), the one whose NDVI can be real, then the clearer, then the first id.
        was = by_day.get(day)
        if was is None or day_order(row) < day_order(was):
            by_day[day] = row
    rows = [by_day[d] for d in sorted(by_day)]
    with open(os.path.join(out_dir, 'sentinel.csv'), 'w', newline='', encoding='utf8') as f:
        writer = csv.writer(f, lineterminator='\n')
        points = [f'control_{i}' for i in range(1, len(control) + 1)]
        writer.writerow(
            ['day', 'image', 'link', 'site_greenness', 'control_greenness', *points, 'cloud_share']
        )
        for day, image, site_greenness, control_greenness, cloud, _, each in rows:
            link = f'{ES_STAC}/collections/sentinel-2-l2a/items/{image}'
            numbers = (site_greenness, control_greenness, *each, cloud)
            writer.writerow([day, image, link, *(f'{n:.4f}' for n in numbers)])
    by_quarter = {}
    for row in rows:
        by_quarter.setdefault((row[0][:4], (int(row[0][5:7]) - 1) // 3 + 1), []).append(row)
    tiles = []
    for key in sorted(by_quarter):
        # The quarter's most typical clear pass: control nearest the quarter's median, so a
        # hazy or smoky pass the scene's cloud mask misses is not the one shown.
        clear = [r for r in by_quarter[key] if r[4] <= SHEET_MAX_CLOUD] or by_quarter[key]
        middle = float(np.median([r[3] for r in clear]))
        chosen = min(clear, key=lambda r: (abs(r[3] - middle), r[4], r[0]))
        day, _, site_greenness, control_greenness, cloud, (reflectance, grid, crs), _ = chosen
        ratio = site_greenness / control_greenness if control_greenness > 0 else math.nan
        text = f'{day} r{ratio:.2f} c{cloud:.0%}'
        tiles.append(sheet_tile(reflectance, grid, crs, site, control, text))
    if tiles:
        height = max(t.height for t in tiles)
        sheet_rows = math.ceil(len(tiles) / SHEET_COLUMNS)
        sheet = Image.new('RGB', (SHEET_TILE * SHEET_COLUMNS, height * sheet_rows))
        for i, tile in enumerate(tiles):
            sheet.paste(tile, (SHEET_TILE * (i % SHEET_COLUMNS), height * (i // SHEET_COLUMNS)))
        sheet.save(os.path.join(out_dir, 'sentinel-sheet.png'))
        print(f'sentinel-sheet.png {len(tiles)} quarters {sheet.width}x{sheet.height}')
    print(f'sentinel.csv {len(rows)} days')
    return failed


# ---------------------------------------------------------------- command


def control_points(args):
    points = []
    for text in args.control or []:
        match = re.fullmatch(r'\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*', text)
        if not match:
            raise CannotRun(f'--control takes LAT,LON, not {text}')
        points.append((float(match.group(1)), float(match.group(2))))
    for path in (args.site_file, args.readings):
        if path:
            for point in read_json_file(path).get('control') or []:
                points.append((float(point['lat']), float(point['lon'])))
    return points


def main(argv):
    parser = argparse.ArgumentParser(description='Fetch the free images of one site.')
    parser.add_argument('site_cache', help='<cache>/sites/<site>.json, from imagery prepare')
    parser.add_argument('cache', help='the image cache; only <cache>/<site>/ is written')
    parser.add_argument('--sentinel', action='store_true', help='also Sentinel-2 greenness')
    parser.add_argument('--control', action='append', help='a control point, LAT,LON')
    parser.add_argument('--site-file', help='a site file whose control is read')
    parser.add_argument('--readings', help="a reader's readings file whose control is read")
    parser.add_argument(
        '--role',
        choices=['first', 'second', 'earth'],
        help="the reader's role: its crossed crops and Sentinel-2 go into <cache>/<site>/<role>/",
    )
    args = parser.parse_args(argv)
    try:
        site = read_json_file(args.site_cache)
        if not re.fullmatch(r'[0-9A-Za-z]+', str(site.get('site', ''))):
            raise CannotRun(f'{args.site_cache}: no site id')
        bbox = site.get('bbox')
        if not (isinstance(bbox, list) and len(bbox) == 4):
            raise CannotRun(f'{args.site_cache}: no bbox')
        control = control_points(args)
        if args.sentinel and not site.get('large'):
            raise CannotRun(f'{site["site"]} is not a large site: no Sentinel-2')
        if args.sentinel and not control:
            raise CannotRun('Sentinel-2 needs control points: --control or --readings')
        if (args.sentinel or control) and not args.role:
            raise CannotRun('control points and Sentinel-2 need --role first|second|earth')
        out_dir = os.path.join(os.path.realpath(args.cache), site['site'])
        os.makedirs(out_dir, exist_ok=True)
        role_dir = os.path.join(out_dir, args.role) if args.role else None
        if role_dir:
            os.makedirs(role_dir, exist_ok=True)
    except (CannotRun, OSError, ValueError) as e:
        print(e, file=sys.stderr)
        return 2
    failed = 0
    phases = [('naip', lambda: fetch_naip(site, out_dir))]
    if control:
        phases.append(('crosses', lambda: cross_crops(out_dir, role_dir, control)))
    if args.sentinel:
        phases.append(('sentinel-2', lambda: fetch_sentinel(site, control, role_dir)))
    for name, phase in phases:
        try:
            failed += phase()
        except (
            urllib.error.URLError,
            CannotRun,
            OSError,
            ValueError,
            KeyError,
            rasterio.errors.RasterioError,
        ) as e:
            print(f'fail {name}: {str(e)[:200]}')
            failed += 1
    return 1 if failed else 0


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
