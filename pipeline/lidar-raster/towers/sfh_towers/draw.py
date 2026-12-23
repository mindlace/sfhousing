"""Pictures of the points and the shapes: slices, sides, roof and 3d."""

import matplotlib

matplotlib.use('Agg')

import matplotlib.pyplot as plt
import numpy as np
import shapely
from matplotlib.ticker import MultipleLocator

from sfh_towers.measure import barycentric, height_map, normals, section, shadow

MODEL = '#d0021b'
POINTS, FAR_POINTS, OTHER_POINTS = '#1f4e9c', '#e8a33d', '.75'
FOOTPRINT, NEIGHBOUR = '#2a9d3a', '#8e44ad'
SHARP_DEG = 12
VIEWS = ((30, 45, 'high, like the map'), (210, 45, 'high, from behind'), (-35, 14, 'low'))
VIEW_WIDTH = 430  # pixels
VIEW_HEIGHT = 760
SURFACE = np.array([0.86, 0.84, 0.8])
NOTHING = 1e9  # the depth where no triangle is drawn


def save(figure, path):
  figure.savefig(path, dpi=100)
  plt.close(figure)
  print(path)


def north(axes, angle, colour='k'):
  bearing = np.radians(90 - angle)
  tail = 0.93 - 0.07 * np.array([np.cos(bearing), np.sin(bearing)])
  axes.annotate(
    'N',
    xy=(0.93, 0.93),
    xytext=tail,
    xycoords='axes fraction',
    arrowprops={'arrowstyle': '-|>', 'lw': 1.5, 'color': colour},
    color=colour,
    ha='center',
    va='center',
    fontsize=9,
  )


def rule(axes, x=5, y=5):
  """Equal scales and grid lines every x and y metres, with metre lines between 5 m ones."""
  axes.set_aspect('equal')
  axes.xaxis.set_major_locator(MultipleLocator(x))
  axes.yaxis.set_major_locator(MultipleLocator(y))
  axes.set_axisbelow(True)
  axes.grid(lw=0.5, c='.8')
  axes.tick_params(labelsize=8)
  if x == 5 and y == 5:
    axes.xaxis.set_minor_locator(MultipleLocator(1))
    axes.yaxis.set_minor_locator(MultipleLocator(1))
    axes.grid(which='minor', lw=0.25, c='.93')


def outline(axes, ground, **style):
  for polygon in shapely.get_parts(ground):
    if polygon.geom_type != 'Polygon':
      continue
    for ring in (polygon.exterior, *polygon.interiors):
      axes.plot(*np.array(ring.coords).T, **style)


def sharp_edges(triangles):
  """The mesh's edges where its surface turns by more than SHARP_DEG, and its open ones."""
  corners, index = np.unique(
    np.round(triangles.reshape(-1, 3), 3), axis=0, return_inverse=True
  )
  index = index.reshape(-1, 3)
  normal = normals(triangles)
  normal /= np.maximum(np.linalg.norm(normal, axis=1), 1e-12)[:, None]
  edges = np.sort(np.concatenate([index[:, [0, 1]], index[:, [1, 2]], index[:, [2, 0]]]), 1)
  of = np.tile(np.arange(len(index)), 3)
  order = np.lexsort(edges.T)
  edges, of = edges[order], of[order]
  same = (edges[1:] == edges[:-1]).all(1)
  paired = np.zeros(len(edges), bool)
  paired[1:] |= same
  paired[:-1] |= same
  k = np.flatnonzero(same)
  turn = np.abs((normal[of[k]] * normal[of[k + 1]]).sum(1))
  k = k[turn < np.cos(np.radians(SHARP_DEG))]
  return corners[np.concatenate([edges[k], edges[~paired]])]


def draw_slices(request, cloud, model, heights, path, half=1.0):
  """The points near each height, the outlines on the ground and the model's cut."""
  columns = min(3, len(heights))
  rows = -(-len(heights) // columns)
  x0, y0, x1, y1 = cloud.reach.bounds
  width, height = x1 - x0 + 20, y1 - y0 + 20
  scale = (6.2 if max(width, height) < 70 else 7.5) / max(width, height)
  figure, grid = plt.subplots(
    rows,
    columns,
    figsize=(columns * (width * scale + 0.6), rows * (height * scale + 0.7)),
    squeeze=False,
    layout='constrained',
  )
  for axes in grid.flat[len(heights) :]:
    axes.axis('off')
  for axes, z in zip(grid.flat, heights):
    near = np.abs(cloud.points[:, 2] - z) < half
    points, inside = cloud.points[near], cloud.inside[near]
    axes.scatter(points[~inside, 0], points[~inside, 1], s=1, c=OTHER_POINTS, lw=0)
    axes.scatter(points[inside, 0], points[inside, 1], s=2.5, c=POINTS, lw=0)
    for n in request.neighbours:
      outline(axes, n.footprint, c=NEIGHBOUR, lw=1, ls=':')
    outline(axes, request.footprint, c=FOOTPRINT, lw=1, ls='--')
    if model is not None:
      for segment in section(model, z):
        axes.plot(*segment.T, c=MODEL, lw=1.5)
    rule(axes)
    axes.set_xlim(x0 - 10, x1 + 10)
    axes.set_ylim(y0 - 10, y1 + 10)
    axes.set_title(f'z = {z:g} m (points within {half:g} m)', fontsize=10)
    north(axes, request.frame.angle)
  figure.suptitle(
    'blue LiDAR, grey past the outline, green footprint, purple neighbours'
    + (', red model' if model is not None else ''),
    fontsize=11,
  )
  save(figure, path)


def draw_roof(request, cloud, model, path, above=None):
  """Heights from above, and the points less the model."""
  low = above or 0
  tops = np.where(cloud.mask & (cloud.heights > 0), cloud.heights, np.nan)
  x0, y0, x1, y1 = cloud.reach.bounds
  count = 1 if model is None else 2
  width, height = x1 - x0 + 4, y1 - y0 + 4
  scale = 9 / max(width, height)
  figure, grid = plt.subplots(
    1,
    count,
    figsize=(count * (width * scale + 1.2), height * scale + 0.8),
    squeeze=False,
    layout='constrained',
  )
  for k, axes in enumerate(grid[0]):
    where = {'origin': 'lower', 'extent': cloud.grid.extent}
    if k == 0:
      shown = np.where(tops >= low, tops, np.nan)
      image = axes.imshow(shown, cmap='nipy_spectral', vmin=low, vmax=cloud.top + 0.5, **where)
      only = f' (only above {low:g})' if low else ''
      axes.set_title(f'height of the highest point, m{only}', fontsize=10)
    else:
      apart = tops - height_map(cloud.grid, model)
      image = axes.imshow(apart, cmap='RdBu_r', vmin=-6, vmax=6, **where)
      axes.set_title('LiDAR minus model, m (red: model too low, blue: too high)', fontsize=10)
    if model is not None:
      for edge in sharp_edges(model):
        if np.hypot(*(edge[1, :2] - edge[0, :2])) > 0.05:
          axes.plot(edge[:, 0], edge[:, 1], c='k' if k else 'w', lw=0.7)
    figure.colorbar(image, ax=axes, shrink=0.8)
    rule(axes)
    axes.set_axisbelow(False)
    axes.set_xlim(x0 - 2, x1 + 2)
    axes.set_ylim(y0 - 2, y1 + 2)
    north(axes, request.frame.angle)
  save(figure, path)


def draw_sides(cloud, model, path):
  """Two elevations, the nearer half of the points over the far half."""
  points = cloud.points[cloud.inside & (cloud.points[:, 2] > -1)]
  points = points[:: max(1, len(points) // 250_000)]
  x0, y0, x1, y1 = cloud.reach.bounds
  top = max(points[:, 2].max(), 30) + 5
  figure, pair = plt.subplots(
    1,
    2,
    figsize=(min(18, 2.2 + (x1 - x0 + y1 - y0 + 20) * 13 / top), 14),
    layout='constrained',
    gridspec_kw={'width_ratios': [x1 - x0 + 10, y1 - y0 + 10]},
  )
  views = ((0, 1, 'from -y (x across)', 1, (x0, x1)), (1, 0, 'from +x (y across)', -1, (y0, y1)))
  for axes, (across, away, title, facing, ends) in zip(pair, views):
    middle = np.median(points[:, away])
    near = (points[:, away] - middle) * facing < 0
    axes.scatter(points[~near, across], points[~near, 2], s=0.4, c=FAR_POINTS, lw=0)
    axes.scatter(points[near, across], points[near, 2], s=0.4, c=POINTS, lw=0)
    if model is not None:
      for edge in sharp_edges(model):
        axes.plot(edge[:, across], edge[:, 2], c=MODEL, lw=0.5, alpha=0.6)
      outline(axes, shadow(model[:, :, [across, 2]]), c=MODEL, lw=1.6)
    rule(axes, 10 if x1 - x0 > 25 else 5, 10)
    axes.xaxis.set_minor_locator(MultipleLocator(5))
    axes.grid(which='minor', axis='x', lw=0.3, c='.9')
    axes.set_xlim(ends[0] - 5, ends[1] + 5)
    axes.set_ylim(-3, top)
    axes.set_title(f'{title}\nblue nearer half, orange far half', fontsize=10)
  save(figure, path)


class Camera:
  """A level projection: bearing and height in degrees, pixels a metre, the picture's middle."""

  def __init__(self, bearing, tilt, scale, size, middle):
    a, e = np.radians(bearing), np.radians(tilt)
    self.right = np.array([np.cos(a), np.sin(a), 0])
    self.forward = np.array([-np.sin(a) * np.cos(e), np.cos(a) * np.cos(e), -np.sin(e)])
    self.up = np.cross(self.right, self.forward)
    self.scale, self.middle = scale, middle
    self.height, self.width = size

  def pixels(self, places):
    """x, y and depth."""
    from_middle = places - self.middle
    x = self.width / 2 + from_middle @ self.right * self.scale
    y = self.height / 2 - from_middle @ self.up * self.scale
    return np.stack([x, y, from_middle @ self.forward], -1)

  @property
  def light(self):
    light = -0.35 * self.right - 0.75 * self.forward * [1, 1, 0] + [0, 0, 0.75]
    return light / np.linalg.norm(light)


def render_points(points, camera):
  """The points coloured by height, the nearest on top."""
  image = np.ones((camera.height, camera.width, 3))
  at = camera.pixels(points)
  x, y = at[:, 0].astype(int), at[:, 1].astype(int)
  shown = (x >= 0) & (x < camera.width) & (y >= 0) & (y < camera.height)
  x, y, depth, z = x[shown], y[shown], at[shown, 2], points[shown, 2]
  order = np.argsort(-depth)
  colour = plt.cm.viridis((z - z.min()) / max(np.ptp(z), 1e-9))[:, :3]
  image[y[order], x[order]] = colour[order]
  return image


def render_mesh(triangles, camera):
  """The mesh in flat grey, lit from the left, with its edges darkened."""
  size = (camera.height, camera.width)
  depth, image, facing = np.full(size, NOTHING), np.ones((*size, 3)), np.zeros((*size, 3))
  normal = normals(triangles)
  length = np.linalg.norm(normal, axis=1)
  whole = length > 1e-6
  normal = normal[whole] / length[whole, None]
  for corners, n in zip(camera.pixels(triangles[whole]), normal):
    if n @ camera.forward > 0:
      continue  # faces away
    low, high = np.floor(corners[:, :2].min(0)), np.ceil(corners[:, :2].max(0))
    x0, y0 = np.maximum(low, 0).astype(int)
    x1, y1 = np.minimum(high, [camera.width - 1, camera.height - 1]).astype(int)
    doubled = np.linalg.det(corners[1:, :2] - corners[0, :2])
    if x1 < x0 or y1 < y0 or abs(doubled) < 1e-9:
      continue
    at_x, at_y = np.meshgrid(np.arange(x0, x1 + 1) + 0.5, np.arange(y0, y1 + 1) + 0.5)
    a, b, c = barycentric(corners[:, 0], corners[:, 1], at_x, at_y)
    here = (slice(y0, y1 + 1), slice(x0, x1 + 1))
    away = a * corners[0, 2] + b * corners[1, 2] + c * corners[2, 2]
    seen = (a >= -1e-6) & (b >= -1e-6) & (c >= -1e-6) & (away < depth[here])
    depth[here][seen] = away[seen]
    facing[here][seen] = n
    image[here][seen] = SURFACE * (0.45 + 0.6 * max(0, n @ camera.light))
  edge = np.zeros(size, bool)
  solid = np.where(depth == NOTHING, 1e4, depth)
  for axis in (0, 1):
    turns = np.abs(np.diff(facing, axis=axis)).sum(-1) > 0.12
    steps = np.abs(np.diff(solid, axis=axis)) > 4
    edge[: size[0] - (axis == 0), : size[1] - (axis == 1)] |= turns | steps
  image[edge] *= 0.5
  return np.clip(image, 0, 1)


def draw_3d(cloud, meshes, path):
  """The points and every shape, from three sides."""
  x0, y0, x1, y1 = cloud.reach.bounds
  top = max([cloud.top, *(m[:, :, 2].max() for m in meshes.values())])
  across = np.hypot(x1 - x0, y1 - y0)
  middle = np.array([(x0 + x1) / 2, (y0 + y1) / 2, top / 2])
  points = cloud.points[cloud.inside & (cloud.points[:, 2] > 0)]
  points = points[:: max(1, len(points) // 400_000)]
  rows = []
  for bearing, tilt, _ in VIEWS:
    e = np.radians(tilt)
    needed = top * np.cos(e) + across * np.sin(e)
    scale = min(VIEW_WIDTH / (across * 1.04), VIEW_HEIGHT / needed)
    camera = Camera(bearing, tilt, scale, (int(needed * scale * 1.05), VIEW_WIDTH), middle)
    rows.append([render_points(points, camera)] + [render_mesh(m, camera) for m in meshes.values()])
  titles = ['LiDAR points', *(f'{name}, {len(m)} triangles' for name, m in meshes.items())]
  heights = [row[0].shape[0] for row in rows]
  figure, grid = plt.subplots(
    len(rows),
    len(titles),
    figsize=(len(titles) * VIEW_WIDTH / 100, sum(heights) / 100 + 1),
    gridspec_kw={'height_ratios': heights},
    squeeze=False,
    layout='constrained',
  )
  for i, row in enumerate(rows):
    for j, image in enumerate(row):
      grid[i, j].imshow(image)
      grid[i, j].axis('off')
      lines = ([titles[j]] if i == 0 else []) + ([VIEWS[i][2]] if j == 0 else [])
      grid[i, j].set_title('\n'.join(lines), fontsize=11)
  save(figure, path)


def picture_heights(cloud):
  """Six heights from the foot to the top."""
  return [round(z, 1) for z in np.linspace(max(3, cloud.top * 0.03), cloud.top * 0.97, 6)]
