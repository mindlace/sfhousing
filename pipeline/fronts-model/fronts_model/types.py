"""The likelihood of each front type for each house."""

import json

import numpy as np
from sklearn.ensemble import HistGradientBoostingClassifier
from sklearn.model_selection import GroupKFold

from .features import TYPES, Houses, near_shares

FOLDS = 4


def likelihoods(numbers, near, read, train, ask, near_ask) -> np.ndarray:
    """
    A model of the houses `train`, asked about the houses `ask`; a column a type of TYPES. A tenth of
    `train` only says when more rounds stop helping, which guesses better than all 150 rounds. That is
    asked for by name, as scikit-learn otherwise decides it by the number of houses. The tenth holds
    some of every type, so a type read only once teaches nothing.
    """
    kinds, count = np.unique(read[train], return_counts=True)
    taught = np.isin(read[train], kinds[count >= 2])
    train, near = train[taught], near[taught]
    model = HistGradientBoostingClassifier(
        max_iter=150,
        learning_rate=0.08,
        max_leaf_nodes=20,
        early_stopping=True,
        random_state=0,
    ).fit(np.hstack([numbers[train], near]), read[train])
    out = np.zeros((len(ask), len(TYPES)))
    columns = [TYPES.index(t) for t in model.classes_]
    out[:, columns] = model.predict_proba(np.hstack([numbers[ask], near_ask]))
    return out


def guess_types(houses: Houses) -> np.ndarray:
    """
    A row a house. An unread one is asked of a model of every reading. A read one is held out: it is
    asked of a model that saw no reading of its block, neither as an example nor among the
    neighbours of one, and its own neighbours are of other blocks, as every house's are.
    """
    numbers, read = houses.numbers, houses.read
    out = np.zeros((len(read), len(TYPES)))
    seen, unread = np.flatnonzero(read != ""), np.flatnonzero(read == "")
    near = near_shares(houses, read)
    if len(unread):
        out[unread] = likelihoods(numbers, near[seen], read, seen, unread, near[unread])
    for train, held in GroupKFold(FOLDS).split(seen, groups=houses.block[seen]):
        train, held = seen[train], seen[held]
        shown = read.copy()
        shown[held] = ""
        near_train = near_shares(houses, shown, train)
        out[held] = likelihoods(numbers, near_train, read, train, held, near[held])
    return out


def write_types(houses: Houses, path) -> None:
    out = guess_types(houses)
    with open(path, "w") as f:
        f.write(json.dumps({"types": TYPES}) + "\n")
        for bid, read, p in zip(houses.bid, houses.read, out):
            f.write(json.dumps({"bid": bid, "heldOut": bool(read), "p": p.tolist()}) + "\n")
