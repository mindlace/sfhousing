"""The ground under decks, on 60 x 60 m of 1 m cells (row 0 = south, NaN = no point)."""

import json

import numpy as np
import pytest
from scipy.interpolate import griddata

from sfh_ground.refill import refill

N = 60
ROW, COL = np.mgrid[0:N, 0:N]
GRADE = 22.0 - COL / 20  # a street falling 1 in 20 eastward
STREET = (ROW >= 24) & (ROW < 36)
DECK = (ROW >= 20) & (ROW < 40) & (COL >= 25) & (COL < 35)
SHADED = (ROW >= 20) & (ROW < 40) & (COL >= 23) & (COL < 37)  # the deck and 2 m beside it


def tile_fill(ground):
  """The fill the LiDAR tiles have: linear over every measured cell, nearest past them."""
  have = np.isfinite(ground)
  at, z = np.argwhere(have), ground[have]
  out = griddata(at, z, (ROW, COL), method='linear')
  return np.where(np.isnan(out), griddata(at, z, (ROW, COL), method='nearest'), out)


def crossing():
  """(ground, deck, filled): the street, embankments at 29 on both sides, a deck at 30 over it."""
  ground = np.where(STREET, GRADE, 29.0)
  ground[SHADED] = np.nan
  deck = np.where(DECK, 30.0, np.nan)
  return ground, deck, tile_fill(ground)


def test_street_under_a_deck_runs_at_a_straight_grade():
  ground, deck, filled = crossing()
  assert np.abs(filled - GRADE)[STREET].max() > 2  # the ridge the tiles have
  before = filled.copy()
  out, decks = refill(ground, deck, filled, 2.0, 4, 2)
  assert np.abs(out[STREET] - GRADE[STREET]).max() <= 0.1
  assert [d['rule'] for d in decks] == ['grade']
  assert np.array_equal(filled, before)

  (record,) = decks
  x, y = record['cell']
  assert 28 <= x <= 31 and 28 <= y <= 31
  assert record['cells'] == SHADED.sum()
  change = (out - filled)[SHADED]
  assert record['changeM'] == change[np.abs(change).argmax()] < -2
  assert json.loads(json.dumps(record)) == record


def test_a_measured_cell_is_never_changed():
  ground, deck, _ = crossing()
  ground[30, 28:32] = 21.0  # points that reached the street under the deck
  filled = tile_fill(ground)
  out, _ = refill(ground, deck, filled, 2.0, 4, 2)
  assert np.array_equal(out[np.isfinite(ground)], filled[np.isfinite(ground)])
  assert not np.array_equal(out, filled)


def test_a_deck_lying_on_the_ground_digs_no_pit():
  ground = np.where(SHADED, np.nan, GRADE)
  deck = np.where(DECK, GRADE + 0.3, np.nan)
  filled = tile_fill(ground)
  out, decks = refill(ground, deck, filled, 2.0, 4, 2)
  assert np.array_equal(out, filled)
  assert [(d['rule'], d['cells'], d['changeM']) for d in decks] == [('as-measured', 0, 0.0)]


def test_unmeasured_ground_away_from_a_deck_is_left_alone():
  ground, deck, _ = crossing()
  gap = (ROW >= 26) & (ROW < 34) & (COL >= 55)  # 20 m from the deck
  beside = (ROW >= 28) & (ROW < 32) & (COL == 38)  # within 4 m, but measured ground between
  ground[gap | beside] = np.nan
  filled = tile_fill(ground)
  filled[gap | beside] = 35.0
  out, decks = refill(ground, deck, filled, 2.0, 4, 2)
  assert np.array_equal(out[gap | beside], filled[gap | beside])
  assert len(decks) == 1


def test_a_deck_across_a_tile_seam_is_one_deck():
  whole = crossing()
  halves = [a[:, :30] for a in whole], [a[:, 30:] for a in whole]
  joined = [np.hstack(pair) for pair in zip(*halves)]
  out, decks = refill(*joined, 2.0, 4, 2)
  assert len(decks) == 1
  assert np.abs(out[STREET] - GRADE[STREET]).max() <= 0.1


def test_each_deck_has_its_own_record_and_rule():
  ground, deck, filled = crossing()
  ground = np.hstack([ground, np.where(SHADED, np.nan, GRADE)])
  deck = np.hstack([deck, np.where(DECK, GRADE + 0.3, np.nan)])
  filled = np.hstack([filled, tile_fill(ground[:, N:])])
  out, decks = refill(ground, deck, filled, 2.0, 4, 2)
  assert [d['rule'] for d in decks] == ['grade', 'as-measured']
  assert decks[0]['cell'][0] < N <= decks[1]['cell'][0]
  assert np.array_equal(out[:, N:], filled[:, N:])


def test_low_ground_in_one_line_gives_the_nearest_height():
  ground, deck, _ = crossing()
  ground[STREET & ((ROW != 30) | (COL >= 23))] = np.nan  # one row of street, west of the deck
  out, decks = refill(ground, deck, tile_fill(np.where(STREET, GRADE, 29.0)), 2.0, 4, 2)
  assert decks[0]['rule'] == 'grade'
  assert out[30, 30] == pytest.approx(ground[30, 22])


def test_a_deck_over_water_records_a_finite_change():
  ground, deck, filled = crossing()
  filled[SHADED] = np.nan
  out, decks = refill(ground, deck, filled, 2.0, 4, 2)
  assert np.isfinite(out).all()
  assert decks[0]['changeM'] == 0.0
