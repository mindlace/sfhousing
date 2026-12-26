"""
The fitted guess model as a file: JSON that holds all a guess needs, so that a house's guess changes
only when the house does or the file is made anew. Its parts:

- `facts`: what a house's numbers are, in order, and how near readings count (features.facts_now);
  the file is refused by code that means something else by them;
- `uses`: the assessor's use codes in the order of their numbers; a code not among them is unknown;
- `middleYear`: the year a house without one counts as when readings near it are weighed;
- `readings`: the readings as they were at the fit: a column each of block, x, y, year and type;
- `types`: a classifier of the types;
- `fields`: a classifier a field, given the type.

A classifier is `values`, the `start` of each value's score, and `trees`: in rounds, as many trees a
round as there are scores (one for two values). A tree is its nodes, each before those under it and
the left one first: a number is a leaf, `[fact, most, unknown]` sends a house to the left when its
fact is at most `most` (null for any that is known) or, when it is unknown, if `unknown` is 1.
"""

import json

import numpy as np
from sklearn.ensemble import HistGradientBoostingClassifier
from sklearn.ensemble._hist_gradient_boosting.common import PREDICTOR_RECORD_DTYPE, X_DTYPE
from sklearn.ensemble._hist_gradient_boosting.predictor import TreePredictor

from .features import Readings, facts_now

SCHEMA = "fronts-guess/1"
REFIT = "run npm run pipeline -- fronts --refit"
# Splits lie between facts, which have 4 places at most: these keep each on its side.
SPLIT_PLACES = 6
NO_BITSETS = np.zeros((0, 8), dtype=np.uint32)


class ModelProblem(Exception):
    """The file cannot be used, in words for whoever runs the command."""


class Classifier:
    def __init__(self, values, start=(), trees=()):
        self.values = [str(v) for v in values]
        self.start = [float(s) for s in start]
        self.trees = list(trees)
        self._predictors = [predictor_of(t) for t in self.trees]

    @classmethod
    def of(cls, model: HistGradientBoostingClassifier) -> "Classifier":
        trees = [listed(p.nodes) for one_round in model._predictors for p in one_round]
        return cls(model.classes_, model._baseline_prediction.ravel(), trees)

    def likelihoods(self, facts: np.ndarray) -> np.ndarray:
        """A row a house, a column a value."""
        if len(self.values) == 1:
            return np.ones((len(facts), 1))
        facts = np.ascontiguousarray(facts, dtype=X_DTYPE)
        scores = np.tile(np.array(self.start), (len(facts), 1))
        no_map = np.zeros(facts.shape[1], dtype=np.uint32)
        for k, tree in enumerate(self._predictors):
            scores[:, k % len(self.start)] += tree.predict(facts, NO_BITSETS, no_map, 1)
        if len(self.start) == 1:
            scores = np.hstack([np.zeros_like(scores), scores])
        p = np.exp(scores - scores.max(axis=1, keepdims=True))
        return p / p.sum(axis=1, keepdims=True)

    def as_json(self) -> dict:
        return {"values": self.values, "start": self.start, "trees": self.trees}


def listed(nodes: np.ndarray, at: int = 0) -> list:
    """The nodes of a scikit-learn tree as the file has them, from the one at `at` down."""
    node = nodes[at]
    if node["is_leaf"]:
        return [float(node["value"])]
    most = float(node["num_threshold"])
    split = [
        int(node["feature_idx"]),
        None if np.isinf(most) else round(most, SPLIT_PLACES),
        int(node["missing_go_to_left"]),
    ]
    return [split, *listed(nodes, int(node["left"])), *listed(nodes, int(node["right"]))]


def predictor_of(tree: list) -> TreePredictor:
    nodes = np.zeros(len(tree), dtype=PREDICTOR_RECORD_DTYPE)
    # the splits whose right side is still to come
    waiting: list[int] = []
    for k, node in enumerate(tree):
        if isinstance(node, list):
            fact, most, unknown = node
            nodes[k]["feature_idx"] = fact
            nodes[k]["num_threshold"] = np.inf if most is None else most
            nodes[k]["missing_go_to_left"] = unknown
            nodes[k]["left"] = k + 1
            waiting.append(k)
        else:
            nodes[k]["is_leaf"] = 1
            nodes[k]["value"] = node
            if waiting:
                nodes[waiting.pop()]["right"] = k + 1
    return TreePredictor(nodes, NO_BITSETS, NO_BITSETS)


class GuessModel:
    def __init__(self, uses, middle_year, readings: Readings, types, fields=None):
        self.uses = list(uses)
        self.middle_year = middle_year
        self.readings = readings
        self.types = types
        self.fields = fields or {}

    def save(self, path) -> None:
        whole = {
            "schema": SCHEMA,
            "facts": facts_now(),
            "uses": self.uses,
            "middleYear": self.middle_year,
            "readings": self.readings.as_json(),
            "types": self.types.as_json(),
            "fields": {name: c.as_json() for name, c in self.fields.items()},
        }
        with open(path, "w") as f:
            json.dump(whole, f, allow_nan=False)


def load_model(path) -> GuessModel:
    """The model of the file; ModelProblem when it is not there or is not one for this code."""
    try:
        with open(path) as f:
            whole = json.load(f)
    except FileNotFoundError:
        raise ModelProblem(f"no guess model at {path}: {REFIT}") from None
    except ValueError as e:
        raise ModelProblem(f"{path} is no JSON ({e}): {REFIT}") from None
    if whole.get("schema") != SCHEMA:
        raise ModelProblem(f"{path} is a {whole.get('schema')}, not {SCHEMA}: {REFIT}")
    now = facts_now()
    apart = [k for k in now if whole["facts"].get(k) != now[k]]
    if apart:
        raise ModelProblem(
            f"the guess model was fitted on other features than this code has"
            f" ({', '.join(apart)}): {REFIT}"
        )

    def classifier(c):
        return Classifier(c["values"], c["start"], c["trees"])

    return GuessModel(
        whole["uses"],
        whole["middleYear"],
        Readings.from_json(whole["readings"]),
        classifier(whole["types"]),
        {name: classifier(c) for name, c in whole["fields"].items()},
    )
