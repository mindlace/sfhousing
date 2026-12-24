"""The houses as numbers: what the City and the boxes say of each, and the types read near it."""

import csv
from dataclasses import dataclass

import numpy as np
from scipy.spatial import cKDTree

# FRONT_TYPES of pipeline/fronts-config.ts, then OT, which a reading can be and a front cannot.
TYPES = "GB CT FC FCB SH DH MR SS OG PB MB AP CO CR OT".split()
FIELDS = "floors roof bay bays doorSide doorLevel entry stair garage shop overhang tone".split()
NUMBERS = "year width setback units roof top pitched area".split()
# `read` is the type that was read, `type` the one the house was drawn (for `fields`); a field's
# column holds what was read, and the street roof edge is `roofEdge`, as `roof` is a height. Empty
# is not known.
COLUMNS = (
    "bid block x y year width setback use units roof top pitched area read type floors roofEdge "
    "bay bays doorSide doorLevel entry stair garage shop overhang tone"
).split()

NEAREST = 25
NEAR_M = 150
NEAR_YEARS = 12
LEAST_WEIGHT = 1e-3


@dataclass
class Houses:
    bid: list[str]
    block: np.ndarray
    place: np.ndarray
    # With no unknowns: a house without a year counts as the middle one.
    year: np.ndarray
    numbers: np.ndarray
    read: np.ndarray
    type: np.ndarray
    fields: dict[str, np.ndarray]


def read_houses(path) -> Houses:
    with open(path, newline="") as f:
        rows = list(csv.DictReader(f))

    def text(column):
        return np.array([r[column] for r in rows], dtype=str)

    def number(column):
        return np.array([float(r[column]) if r[column] != "" else np.nan for r in rows])

    for column in ("read", "type"):
        unknown = sorted(set(text(column)) - {*TYPES, ""})
        if unknown:
            raise ValueError(f"{path}: unknown {column} {', '.join(unknown)}")
    use = np.unique(text("use"), return_inverse=True)[1].astype(float)
    year = number("year")
    known = year[~np.isnan(year)]
    return Houses(
        bid=[r["bid"] for r in rows],
        block=text("block"),
        place=np.column_stack([number("x"), number("y")]),
        year=np.where(np.isnan(year), np.median(known) if len(known) else 0, year),
        numbers=np.column_stack([*(number(c) for c in NUMBERS), use]),
        read=text("read"),
        type=text("type"),
        fields={f: text("roofEdge" if f == "roof" else f) for f in FIELDS},
    )


def near_shares(houses: Houses, read: np.ndarray, at: np.ndarray | None = None) -> np.ndarray:
    """
    For each house of `at` (all by default), the share of each type among the 25 nearest readings
    outside its own block, the nearer in place and in year counting more. `read` is the type read of
    each house, '' for one that is not to be seen.
    """
    at = np.arange(len(houses.bid)) if at is None else at
    seen = np.flatnonzero(read != "")
    shares = np.zeros((len(at), len(TYPES)))
    if not len(seen):
        return shares
    kind = np.array([TYPES.index(t) for t in read[seen]])
    blocks, block = np.unique(houses.block, return_inverse=True)
    # Enough to find 25 others past a block's own.
    reach = min(len(seen), NEAREST + np.bincount(block[seen], minlength=len(blocks)).max())
    tree = cKDTree(houses.place[seen])
    for start in range(0, len(at), 10_000):
        some = at[start : start + 10_000]
        far, which = tree.query(houses.place[some], k=np.arange(1, reach + 1))
        other = block[seen][which] != block[some][:, None]
        counted = other & (np.cumsum(other, axis=1) <= NEAREST)
        apart = np.abs(houses.year[seen][which] - houses.year[some][:, None])
        weight = np.exp(-far / NEAR_M) * np.exp(-apart / NEAR_YEARS) + LEAST_WEIGHT
        rows = np.broadcast_to(np.arange(len(some))[:, None], which.shape)
        np.add.at(shares, (start + rows[counted], kind[which][counted]), weight[counted])
    return shares / np.maximum(shares.sum(axis=1, keepdims=True), 1e-9)
