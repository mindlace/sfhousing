"""The guess model on a made-up town: ten blocks in a row, the older ones to the west."""

import csv
import json
import math
import random

import numpy as np
import pytest

from fronts_model.__main__ import main
from fronts_model.features import COLUMNS, FIELDS, TYPES, near_shares, read_houses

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


def write(path, rows):
    with open(path, "w", newline="") as f:
        out = csv.DictWriter(f, COLUMNS)
        out.writeheader()
        out.writerows(rows)
    return path


def run(command, rows, folder, name="out"):
    houses, out = write(folder / f"{name}.csv", rows), folder / f"{name}.jsonl"
    main([command, "--houses", str(houses), "--out", str(out)])
    return out


def lines(path):
    return [json.loads(line) for line in path.read_text().splitlines()]


@pytest.mark.parametrize("command", ["types", "fields"])
def test_two_runs_give_the_same_bytes(tmp_path, command):
    rows = town()
    assert (
        run(command, rows, tmp_path, "one").read_bytes()
        == run(command, rows, tmp_path, "two").read_bytes()
    )


def held_out(path):
    return {r["bid"]: r["p"] for r in lines(path)[1:] if r["heldOut"]}


def test_a_blocks_own_readings_do_not_reach_its_held_out_rows(tmp_path):
    # Houses all alike, so that only the readings near a house say what it is.
    alike = {"year": 1920, "setback": 0, "use": "", "units": "", "roof": 9, "top": 9, "pitched": 0}
    rows = [{**r, **alike, "area": 100} for r in town()]
    before = held_out(run("types", rows, tmp_path, "before"))
    changed = [
        {**r, "read": {OLD: NEW, NEW: OLD}[r["read"]]} if r["block"] == "0004" and r["read"] else r
        for r in rows
    ]
    after = held_out(run("types", changed, tmp_path, "after"))
    own = [bid for bid in before if bid.startswith("b4-")]
    assert len(own) > 10
    assert {b: before[b] for b in own} == {b: after[b] for b in own}
    assert any(before[b] != after[b] for b in before if b not in own)


def test_types_gives_each_house_likelihoods_that_sum_to_one(tmp_path):
    rows = town()
    header, *got = lines(run("types", rows, tmp_path))
    assert header == {"types": TYPES}
    assert [r["bid"] for r in got] == [r["bid"] for r in rows]
    assert [r["heldOut"] for r in got] == [r["read"] != "" for r in rows]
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
    shares = near_shares(houses, houses.read)[0]
    near, older = math.exp(-30 / 150) + 1e-3, math.exp(-60 / 150) * math.exp(-1) + 1e-3
    assert shares[TYPES.index("GB")] == 0
    assert shares[TYPES.index("MR")] == pytest.approx(near / (near + older))
    assert shares[TYPES.index("SS")] == pytest.approx(older / (near + older))


def test_near_shares_look_past_a_block_full_of_readings(tmp_path):
    rows = town(120)
    for r in rows:
        r["read"] = OLD if r["block"] == "0000" else NEW
    houses = read_houses(write(tmp_path / "h.csv", rows))
    shares = near_shares(houses, houses.read)
    assert shares.sum(axis=1) == pytest.approx(1)
    assert (shares[houses.block == "0000"][:, TYPES.index(NEW)] == 1).all()


def test_a_reading_of_an_unknown_type_is_refused(tmp_path):
    rows = town()
    rows[0]["read"] = "XX"
    with pytest.raises(ValueError, match="XX"):
        run("types", rows, tmp_path)
