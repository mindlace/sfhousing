"""The likelihood of each front type for each house."""

import json

import numpy as np
from sklearn.ensemble import HistGradientBoostingClassifier
from sklearn.model_selection import GroupKFold

from .features import TYPES, Houses, Readings, middle_year, near_shares, numbers_of
from .model import Classifier, GuessModel

FOLDS = 4


def fit_types(facts: np.ndarray, read: np.ndarray) -> Classifier:
    """
    A tenth of the houses only says when more rounds stop helping, which guesses better than all 150
    rounds. That is asked for by name, as scikit-learn otherwise decides it by the number of houses.
    The tenth holds some of every type, so a type read only once teaches nothing.
    """
    kinds, count = np.unique(read, return_counts=True)
    taught = np.isin(read, kinds[count >= 2])
    model = HistGradientBoostingClassifier(
        max_iter=150,
        learning_rate=0.08,
        max_leaf_nodes=20,
        early_stopping=True,
        random_state=0,
    ).fit(facts[taught], read[taught])
    return Classifier.of(model)


def by_type(types: Classifier, facts: np.ndarray) -> np.ndarray:
    """A row a house, a column a type of TYPES."""
    out = np.zeros((len(facts), len(TYPES)))
    out[:, [TYPES.index(t) for t in types.values]] = types.likelihoods(facts)
    return out


def fit_model(houses: Houses) -> GuessModel:
    """The model of every reading, without its fields."""
    uses = np.unique(houses.use).tolist()
    year = middle_year(houses)
    readings = Readings.of(houses, year)
    seen = np.flatnonzero(houses.read != "")
    if not len(seen):
        raise ValueError("no house was read: there is nothing to fit the guesses to")
    facts = np.hstack([numbers_of(houses, uses), near_shares(houses, readings, year)])
    return GuessModel(uses, year, readings, fit_types(facts[seen], houses.read[seen]))


def hold_out(houses: Houses, model: GuessModel) -> dict[str, np.ndarray]:
    """
    The likelihoods of each read house from a model that saw no reading of its block, neither as an
    example nor among the neighbours of one; its own neighbours are of other blocks, as every
    house's are.
    """
    numbers = numbers_of(houses, model.uses)
    seen = np.flatnonzero(houses.read != "")
    near = near_shares(houses, model.readings, model.middle_year)
    out = {}
    for train, held in GroupKFold(FOLDS).split(seen, groups=houses.block[seen]):
        train, held = seen[train], seen[held]
        shown = model.readings.outside(np.unique(houses.block[held]))
        near_train = near_shares(houses, shown, model.middle_year)[train]
        types = fit_types(np.hstack([numbers[train], near_train]), houses.read[train])
        p = by_type(types, np.hstack([numbers[held], near[held]]))
        out.update(zip([houses.bid[k] for k in held], p))
    return out


def write_types(p_of: dict[str, np.ndarray], path) -> None:
    with open(path, "w") as f:
        f.write(json.dumps({"types": TYPES}) + "\n")
        for bid, p in p_of.items():
            f.write(json.dumps({"bid": bid, "p": p.tolist()}) + "\n")


def guess_types(houses: Houses, model: GuessModel, path) -> None:
    near = near_shares(houses, model.readings, model.middle_year)
    p = by_type(model.types, np.hstack([numbers_of(houses, model.uses), near]))
    write_types(dict(zip(houses.bid, p)), path)
