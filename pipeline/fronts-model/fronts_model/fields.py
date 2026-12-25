"""What each house's front holds, given its type: floors, roof edge, bay, door and the rest."""

import json

import numpy as np
from sklearn.ensemble import HistGradientBoostingClassifier

from .features import FIELDS, TYPES, Houses, near_shares

# A value read less often than this is not guessed: too few to learn from, such as nine floors.
LEAST_READINGS = 60
# Likelihoods are written to this many places, and those that come to 0 left out.
PLACES = 4


def guess_field(facts: np.ndarray, value: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """The values a field can take, and a row of their likelihoods for each house."""
    values, count = np.unique(value[value != ""], return_counts=True)
    if not len(values):
        raise ValueError("a field with no readings cannot be guessed")
    often = values[count >= LEAST_READINGS]
    if len(often) == 0:
        often = values[[count.argmax()]]
    if len(often) == 1:
        return often, np.ones((len(value), 1))
    known = np.isin(value, often)
    # Stopping early is asked for by name, as in types.py: fields differ in how many readings they
    # have.
    model = HistGradientBoostingClassifier(
        max_iter=80,
        learning_rate=0.1,
        max_leaf_nodes=16,
        early_stopping=True,
        random_state=0,
    ).fit(facts[known], value[known])
    return model.classes_, model.predict_proba(facts)


def write_fields(houses: Houses, path) -> None:
    untyped = [bid for bid, kind in zip(houses.bid, houses.type) if kind == ""]
    if untyped:
        raise ValueError(f"no type for {len(untyped)} houses, the first {untyped[0]}")
    of_type = (houses.type[:, None] == np.array(TYPES)).astype(float)
    facts = np.hstack([houses.numbers, near_shares(houses, houses.read), of_type])
    guesses = {field: guess_field(facts, houses.fields[field]) for field in FIELDS}
    with open(path, "w") as f:
        for i, bid in enumerate(houses.bid):
            row = {"bid": bid}
            for field, (values, p) in guesses.items():
                order = np.argsort(-p[i], kind="stable")
                listed = [[str(values[k]), round(float(p[i, k]), PLACES)] for k in order]
                row[field] = [guess for guess in listed if guess[1] > 0]
            f.write(json.dumps(row) + "\n")
