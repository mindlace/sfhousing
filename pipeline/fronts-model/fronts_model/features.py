"""The houses as numbers: what the City and the boxes say of each, and the types read near it."""

import csv
from dataclasses import dataclass, fields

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
# Facts are taken to these decimals, the numbers and then the shares: a difference in the last bits
# between two machines is then none, and the model's file is short.
NUMBER_PLACES = 3
SHARE_PLACES = 4


def facts_now() -> dict:
    """What the numbers of a house are, in order: a fitted model holds for no others."""
    return {
        "types": TYPES,
        "fields": FIELDS,
        "numbers": [*NUMBERS, "use"],
        "near": [NEAREST, NEAR_M, NEAR_YEARS, LEAST_WEIGHT],
        "places": [NUMBER_PLACES, SHARE_PLACES],
    }


@dataclass
class Houses:
    bid: list[str]
    block: np.ndarray
    place: np.ndarray
    # NaN for one that is not known
    year: np.ndarray
    use: np.ndarray
    numbers: np.ndarray
    read: np.ndarray
    type: np.ndarray
    fields: dict[str, np.ndarray]

    def sorted(self) -> "Houses":
        """In the order of their ids: a fit sums and parts the houses as they come."""
        order = np.argsort(np.array(self.bid), kind="stable")
        columns = {f.name: getattr(self, f.name) for f in fields(self)}
        columns["bid"] = [self.bid[k] for k in order]
        columns["fields"] = {f: v[order] for f, v in self.fields.items()}
        return Houses(
            **{n: v[order] if isinstance(v, np.ndarray) else v for n, v in columns.items()}
        )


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
    return Houses(
        bid=[r["bid"] for r in rows],
        block=text("block"),
        place=np.column_stack([number("x"), number("y")]).round(NUMBER_PLACES),
        year=number("year"),
        use=text("use"),
        numbers=np.column_stack([number(c) for c in NUMBERS]).round(NUMBER_PLACES),
        read=text("read"),
        type=text("type"),
        fields={f: text("roofEdge" if f == "roof" else f) for f in FIELDS},
    )


def middle_year(houses: Houses) -> float:
    known = houses.year[~np.isnan(houses.year)]
    return float(np.median(known)) if len(known) else 0.0


def numbers_of(houses: Houses, uses: list[str]) -> np.ndarray:
    """What is known of each house itself; a use that is not among `uses` is not known."""
    at = {use: float(k) for k, use in enumerate(uses)}
    use = [at.get(u, np.nan) for u in houses.use]
    return np.column_stack([houses.numbers, use])


@dataclass
class Readings:
    """The houses read: where, when built and what type."""

    block: np.ndarray
    place: np.ndarray
    year: np.ndarray
    type: np.ndarray

    @classmethod
    def of(cls, houses: Houses, year_unknown: float) -> "Readings":
        read = houses.read != ""
        year = np.where(np.isnan(houses.year), year_unknown, houses.year)
        return cls(houses.block[read], houses.place[read], year[read], houses.read[read])

    def outside(self, blocks: np.ndarray) -> "Readings":
        """Those of no block named."""
        kept = ~np.isin(self.block, blocks)
        return Readings(self.block[kept], self.place[kept], self.year[kept], self.type[kept])

    def as_json(self) -> dict:
        x, y = self.place.T
        columns = {"x": x, "y": y, "year": self.year}
        return {
            "block": self.block.tolist(),
            **{name: values.tolist() for name, values in columns.items()},
            "type": self.type.tolist(),
        }

    @classmethod
    def from_json(cls, columns: dict) -> "Readings":
        number = [np.array(columns[c], dtype=float) for c in ("x", "y", "year")]
        text = [np.array(columns[c], dtype=str) for c in ("block", "type")]
        return cls(text[0], np.column_stack(number[:2]), number[2], text[1])


def near_shares(houses: Houses, seen: Readings, year_unknown: float) -> np.ndarray:
    """
    For each house, the share of each type among the 25 nearest of the readings `seen` outside its
    own block, the nearer in place and in year counting more.
    """
    shares = np.zeros((len(houses.bid), len(TYPES)))
    if not len(seen.type):
        return shares
    kind = np.array([TYPES.index(t) for t in seen.type])
    _, count = np.unique(seen.block, return_counts=True)
    year = np.where(np.isnan(houses.year), year_unknown, houses.year)
    # Enough to find 25 others past a block's own.
    reach = min(len(kind), NEAREST + count.max())
    tree = cKDTree(seen.place)
    for start in range(0, len(shares), 10_000):
        some = slice(start, start + 10_000)
        far, which = tree.query(houses.place[some], k=np.arange(1, reach + 1))
        other = seen.block[which] != houses.block[some][:, None]
        counted = other & (np.cumsum(other, axis=1) <= NEAREST)
        apart = np.abs(seen.year[which] - year[some][:, None])
        weight = np.exp(-far / NEAR_M) * np.exp(-apart / NEAR_YEARS) + LEAST_WEIGHT
        rows = np.broadcast_to(np.arange(len(which))[:, None], which.shape)
        np.add.at(shares, (start + rows[counted], kind[which][counted]), weight[counted])
    return (shares / np.maximum(shares.sum(axis=1, keepdims=True), 1e-9)).round(SHARE_PLACES)
