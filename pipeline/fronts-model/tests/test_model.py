"""The guess model on a made-up town: ten blocks in a row, the older ones to the west."""

import csv
import json
import math
import random

import numpy as np
import pytest

from fronts_model.__main__ import main
from fronts_model.features import COLUMNS, FIELDS, TYPES, Readings, near_shares, read_houses
from fronts_model.model import Classifier, load_model

OLD, NEW = "FCB", "PB"


def town(per_block=40):
    rng = random.Random(1)
    rows = []
    for block in range(10):
        for i in range(per_block):
            old = rng.random() < 0.9 - 0.08 * block
            read = rng.random() < 0.7
            kind = OLD if old else NEW
            rows.append(
                {
                    "bid": f"b{block}-{i:02d}",
                    "block": f"{block:04d}",
                    "x": 100 * block + 4 * i,
                    "y": rng.choice([0, 30]),
                    "year": "" if i == 3 else (1908 if old else 1948) + rng.randrange(6),
                    "width": 7.6,
                    "setback": round(rng.random(), 2),
                    "use": "" if i == 5 else rng.choice(["SRES", "MRES"]),
                    "units": rng.choice(["", 1, 2]),
                    "roof": (11 if old else 7) + rng.random(),
                    "top": (12 if old else 8) + rng.random(),
                    "pitched": rng.choice([0, 0, 1]),
                    "area": 110 + rng.randrange(20),
                    "read": kind if read else "",
                    "type": kind,
                    "floors": rng.choice(["", 3]) if read and old else 2 if read else "",
                    "roofEdge": ("cornice" if old else "plain") if read else "",
                    "bay": ("angled" if old else "none") if read else "",
                    "bays": (1 if old else 0) if read else "",
                    "doorSide": rng.choice(["left", "right"]) if read else "",
                    "doorLevel": ("upper" if old else "ground") if read else "",
                    "entry": "recessed" if read else "",
                    "stair": ("straight" if old else "none") if read else "",
                    "garage": "single" if read else "",
                    "shop": "n" if read else "",
                    "overhang": "n" if read else "",
                    "tone": rng.choice(["light", "mid", "dark"]) if read else "",
                }
            )
    return rows


def town_alike():
    """Houses all alike, so that only the readings near a house say what it is."""
    alike = {"year": 1920, "setback": 0, "use": "", "units": "", "roof": 9, "top": 9, "pitched": 0}
    return [{**r, **alike, "area": 100} for r in town()]


def write(path, rows):
    with open(path, "w", newline="") as f:
        out = csv.DictWriter(f, COLUMNS)
        out.writeheader()
        out.writerows(rows)
    return path


def run(command, rows, folder, name="out", model=None):
    """What a command answers for the houses, from a model of them unless another is given."""
    model = model or fitted(rows, folder, name)
    houses, out = write(folder / f"{name}.csv", rows), folder / f"{name}.jsonl"
    main([command, "--model", str(model), "--houses", str(houses), "--out", str(out)])
    return out


def fitted(rows, folder, name="fit"):
    """A model of the houses, its file, with the held-out answers beside it."""
    houses, model = write(folder / f"{name}.fit.csv", rows), folder / f"{name}.model.json"
    given = ["--model", str(model), "--houses", str(houses)]
    main(["fit-types", *given, "--out", str(folder / f"{name}.held.jsonl")])
    main(["fit-fields", *given])
    return model


def lines(path):
    return [json.loads(line) for line in path.read_text().splitlines()]


@pytest.mark.parametrize("command", ["types", "fields"])
def test_two_runs_give_the_same_bytes(tmp_path, command):
    rows = town()
    assert (
        run(command, rows, tmp_path, "one").read_bytes()
        == run(command, rows, tmp_path, "two").read_bytes()
    )


def held_out(rows, folder, name):
    fitted(rows, folder, name)
    header, *got = lines(folder / f"{name}.held.jsonl")
    assert header == {"types": TYPES}
    return {r["bid"]: r["p"] for r in got}


def test_a_blocks_own_readings_do_not_reach_its_held_out_rows(tmp_path):
    rows = town_alike()
    before = held_out(rows, tmp_path, "before")
    assert set(before) == {r["bid"] for r in rows if r["read"]}
    changed = [
        {**r, "read": {OLD: NEW, NEW: OLD}[r["read"]]} if r["block"] == "0004" and r["read"] else r
        for r in rows
    ]
    after = held_out(changed, tmp_path, "after")
    own = [bid for bid in before if bid.startswith("b4-")]
    assert len(own) > 10
    assert {b: before[b] for b in own} == {b: after[b] for b in own}
    assert any(before[b] != after[b] for b in before if b not in own)


@pytest.mark.parametrize("command", ["types", "fields"])
def test_the_order_of_the_houses_changes_no_answer(tmp_path, command):
    rows = town()
    shuffled = random.Random(2).sample(rows, len(rows))
    model, other = fitted(rows, tmp_path, "one"), fitted(shuffled, tmp_path, "two")
    assert model.read_bytes() == other.read_bytes()
    one = lines(run(command, rows, tmp_path, "a", model))
    two = lines(run(command, shuffled, tmp_path, "b", model))
    assert sorted(two, key=json.dumps) == sorted(one, key=json.dumps)


@pytest.mark.parametrize("command", ["types", "fields"])
def test_a_house_keeps_its_guess_when_others_change(tmp_path, command):
    rows = town_alike()
    model = fitted(rows, tmp_path)
    before = {r["bid"]: r for r in lines(run(command, rows, tmp_path, "a", model)) if "bid" in r}
    # a read house moves, another is read as another type, one is new and one is gone
    changed = [dict(r) for r in rows[1:]]
    read = [r for r in changed if r["read"]]
    read[5].update(x=read[5]["x"] + 40, year=1960, use="NEW")
    read[9].update(read=NEW if read[9]["read"] == OLD else OLD, floors=5)
    changed.append({**rows[3], "bid": "another", "year": 1999})
    after = {r["bid"]: r for r in lines(run(command, changed, tmp_path, "b", model)) if "bid" in r}
    touched = {read[5]["bid"], "another"}
    kept = set(after) - touched
    assert len(kept) == len(rows) - 2
    assert {b: after[b] for b in kept} == {b: before[b] for b in kept}


def test_the_file_guesses_as_the_model_it_was_made_of(monkeypatch, tmp_path):
    made = []
    of = Classifier.of
    monkeypatch.setattr(Classifier, "of", lambda model: made.append(model) or of(model))
    rows = town()
    # three types, some fields of two values and some of three, and facts that are not known
    for k, r in enumerate(rows):
        if r["read"] and k % 7 == 0:
            r["read"], r["units"], r["area"] = "MR", "", 200
    file = fitted(rows, tmp_path)
    model = load_model(file)
    facts = np.random.default_rng(3).uniform(0, 1, (400, 40)) * 40
    facts[facts > 36] = np.nan
    facts[::3, 0] = 1908
    asked = [(model.types, made[0])]
    # the four after the first are held-out models
    in_file = [c for c in model.fields.values() if c.trees]
    asked += list(zip(in_file, made[5:], strict=True))
    assert {len(c.values) for c, _ in asked} >= {2, 3}
    for classifier, fit in asked:
        some = facts[:, : fit.n_features_in_]
        assert classifier.values == [str(v) for v in fit.classes_]
        np.testing.assert_allclose(
            classifier.likelihoods(some), fit.predict_proba(some), rtol=0, atol=1e-12
        )
    model.save(tmp_path / "again.json")
    assert (tmp_path / "again.json").read_bytes() == file.read_bytes()


def test_a_model_that_is_missing_or_of_other_features_is_refused(tmp_path):
    def why(path):
        with pytest.raises(SystemExit) as stop:
            main(["check", "--model", str(path)])
        return stop.value.code

    file = fitted(town(), tmp_path)
    main(["check", "--model", str(file)])
    assert why(tmp_path / "none.json").startswith(f"no guess model at {tmp_path}/none.json: run ")
    whole = json.loads(file.read_text())
    other = tmp_path / "other.json"
    whole["facts"]["numbers"].reverse()
    other.write_text(json.dumps(whole))
    assert why(other) == (
        "the guess model was fitted on other features than this code has (numbers):"
        " run npm run pipeline -- fronts --refit"
    )
    other.write_text(json.dumps({**whole, "schema": "fronts-guess/0"}))
    assert "fronts-guess/0, not fronts-guess/1" in why(other)
    other.write_text(file.read_text()[:-100])
    assert "is no JSON" in why(other)


def test_types_gives_each_house_likelihoods_that_sum_to_one(tmp_path):
    rows = town()
    header, *got = lines(run("types", rows, tmp_path))
    assert header == {"types": TYPES}
    assert [r["bid"] for r in got] == [r["bid"] for r in rows]
    for r in got:
        assert len(r["p"]) == len(TYPES)
        assert math.fsum(r["p"]) == pytest.approx(1, abs=1e-9)
        assert r["p"][TYPES.index("CO")] == 0  # never read in this town


def test_types_follow_the_year_and_the_height(tmp_path):
    rows = town()
    _, *got = lines(run("types", rows, tmp_path))
    right = [TYPES[int(np.argmax(g["p"]))] == r["type"] for g, r in zip(got, rows)]
    assert np.mean(right) > 0.95


def test_fields_lists_the_likeliest_first_and_fills_unread_houses(tmp_path):
    rows = town()
    got = lines(run("fields", rows, tmp_path))
    assert [g["bid"] for g in got] == [r["bid"] for r in rows]
    for g, r in zip(got, rows):
        for guesses in (v for k, v in g.items() if k != "bid"):
            shares = [p for _, p in guesses]
            assert shares == sorted(shares, reverse=True)
            assert sum(shares) == pytest.approx(1, abs=0.001)
        assert g["entry"] == [["recessed", 1.0]]  # the only one read
        assert g["bay"][0][0] == ("angled" if r["type"] == OLD else "none")
        assert {v for v, _ in g["floors"]} <= {"2", "3"}


def test_a_value_seldom_read_is_not_guessed(tmp_path):
    rows = town()
    first = next(r for r in rows if r["floors"] == 3)
    first["floors"] = 9
    got = lines(run("fields", rows, tmp_path))
    assert all(v != "9" for g in got for v, _ in g["floors"])


def test_a_type_read_only_once_does_not_fail_the_run(tmp_path):
    rows = town()
    next(r for r in rows if r["read"])["read"] = "CO"
    _, *got = lines(run("types", rows, tmp_path))
    assert len(got) == len(rows)
    assert all(g["p"][TYPES.index("CO")] == 0 for g in got)


@pytest.mark.parametrize("read", ["", OLD])
def test_a_house_with_every_fact_missing_still_gets_its_guesses(tmp_path, read):
    rows = town()
    bare = {c: "" for c in COLUMNS}
    rows[7] = {**bare, "bid": "bare", "block": "0000", "x": 28, "y": 0, "read": read, "type": OLD}
    p = lines(run("types", rows, tmp_path, "types"))[1 + 7]["p"]
    assert np.isfinite(p).all() and math.fsum(p) == pytest.approx(1, abs=1e-9)
    guess = lines(run("fields", rows, tmp_path, "fields"))[7]
    assert guess["bid"] == "bare"
    for field in FIELDS:
        shares = [share for _, share in guess[field]]
        assert np.isfinite(shares).all() and sum(shares) == pytest.approx(1, abs=0.001)


def test_near_shares_weigh_the_nearest_readings_of_other_blocks(tmp_path):
    def house(bid, block, x, year, read):
        return {**town(1)[0], "bid": bid, "block": block, "x": x, "y": 0, "year": year, "read": read}

    rows = [
        house("a", "1", 0, 1920, ""),
        house("own", "1", 1, 1920, "GB"),
        house("near", "2", 30, 1920, "MR"),
        house("older", "2", 60, 1908, "SS"),
    ]
    houses = read_houses(write(tmp_path / "h.csv", rows))
    shares = near_shares(houses, Readings.of(houses, 0), 0)[0]
    near, older = math.exp(-30 / 150) + 1e-3, math.exp(-60 / 150) * math.exp(-1) + 1e-3
    assert shares[TYPES.index("GB")] == 0
    assert shares[TYPES.index("MR")] == pytest.approx(near / (near + older), abs=1e-4)
    assert shares[TYPES.index("SS")] == pytest.approx(older / (near + older), abs=1e-4)


def test_near_shares_look_past_a_block_full_of_readings(tmp_path):
    rows = town(120)
    for r in rows:
        r["read"] = OLD if r["block"] == "0000" else NEW
    houses = read_houses(write(tmp_path / "h.csv", rows))
    shares = near_shares(houses, Readings.of(houses, 0), 0)
    assert shares.sum(axis=1) == pytest.approx(1, abs=1e-3)
    assert (shares[houses.block == "0000"][:, TYPES.index(NEW)] == 1).all()


def test_a_reading_of_an_unknown_type_is_refused(tmp_path):
    rows = town()
    rows[0]["read"] = "XX"
    with pytest.raises(ValueError, match="XX"):
        run("types", rows, tmp_path)
