"""The ground under decks, on 60 x 60 m of 1 m cells (row 0 = south, NaN = no point)."""

import json

import numpy as np
import pytest
from scipy.interpolate import griddata

from sfh_ground.compose import add_unseen_decks
from sfh_ground.refill import lay_street, refill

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
  out, decks = refill(ground, deck, filled, 2.0, 4, 2, 0.1)
  assert np.abs(out[STREET] - GRADE[STREET]).max() <= 0.1
  assert [d['rule'] for d in decks] == ['grade']
  assert np.array_equal(filled, before)

  (record,) = decks
  x, y = record['cell']
  assert 28 <= x <= 31 and 28 <= y <= 31
  assert (SHADED & STREET).sum() <= record['cells'] < SHADED.sum()
  assert 3 <= record['lowRim'] < record['rim']
  change = (out - filled)[SHADED]
  assert record['changeM'] == change[np.abs(change).argmax()] < -2
  assert json.loads(json.dumps(record)) == record


def test_a_measured_cell_is_never_changed():
  ground, deck, _ = crossing()
  ground[30, 28:32] = 21.0  # points that reached the street under the deck
  filled = tile_fill(ground)
  out, _ = refill(ground, deck, filled, 2.0, 4, 2, 0.1)
  assert np.array_equal(out[np.isfinite(ground)], filled[np.isfinite(ground)])
  assert not np.array_equal(out, filled)


def test_a_deck_lying_on_the_ground_digs_no_pit():
  ground = np.where(SHADED, np.nan, GRADE)
  deck = np.where(DECK, GRADE + 0.3, np.nan)
  filled = tile_fill(ground)
  out, decks = refill(ground, deck, filled, 2.0, 4, 2, 0.1)
  assert np.array_equal(out, filled)
  assert [(d['rule'], d['cells'], d['changeM']) for d in decks] == [('as-measured', 0, 0.0)]


def test_a_ditch_at_one_corner_does_not_lower_the_deck():
  shape = (30, 60)
  deck = np.full(shape, np.nan)
  deck[10:20, 10:50] = 20.3
  ground = np.where(np.isfinite(deck), np.nan, 20.0)
  ground[8, 8:11] = 17.5  # 3 cells, within 2 of the deck
  filled = np.where(np.isnan(ground), 20.0, ground)
  out, decks = refill(ground, deck, filled, 2.0, 4, 2, 0.1)
  assert np.array_equal(out, filled)
  (record,) = decks
  assert (record['rule'], record['cells'], record['lowRim']) == ('as-measured', 0, 3)
  assert record['rim'] == 14 * 44 - 10 * 40


def test_an_approach_keeps_its_ground_where_the_deck_leaves_it():
  shape = (30, 60)
  deck = np.full(shape, np.nan)
  deck[10:20, 10:50] = 30.3
  level = np.where(np.arange(60) < 30, 30.0, 22.0) * np.ones(shape)
  ground = np.where(np.isfinite(deck), np.nan, level)
  # the tiles' fill: the east half has a ridge running out from the approach
  filled = np.where(np.isfinite(deck) & (level < 25), 26.0, level)
  out, decks = refill(ground, deck, filled, 2.0, 4, 2, 0.1)
  assert np.array_equal(out[:, :30], level[:, :30])
  assert np.abs(out - level).max() < 1e-9
  assert [(d['rule'], d['cells']) for d in decks] == [('grade', 200)]


def test_the_share_of_low_rim_decides():
  ground, deck, filled = crossing()
  (record,) = refill(ground, deck, filled, 2.0, 4, 2, 0.1)[1]
  share = record['lowRim'] / record['rim']
  rules = [refill(ground, deck, filled, 2.0, 4, 2, s)[1][0]['rule'] for s in (share, share + 0.01)]
  assert rules == ['grade', 'as-measured']


def test_a_rim_needs_a_width():
  with pytest.raises(ValueError, match='rim_cells'):
    refill(*crossing(), 2.0, 4, 0, 0.1)


def test_unmeasured_ground_away_from_a_deck_is_left_alone():
  ground, deck, _ = crossing()
  gap = (ROW >= 26) & (ROW < 34) & (COL >= 55)  # 20 m from the deck
  beside = (ROW >= 28) & (ROW < 32) & (COL == 38)  # within 4 m, but measured ground between
  ground[gap | beside] = np.nan
  filled = tile_fill(ground)
  filled[gap | beside] = 35.0
  out, decks = refill(ground, deck, filled, 2.0, 4, 2, 0.1)
  assert np.array_equal(out[gap | beside], filled[gap | beside])
  assert len(decks) == 1


def test_a_deck_across_a_tile_seam_is_one_deck():
  whole = crossing()
  halves = [a[:, :30] for a in whole], [a[:, 30:] for a in whole]
  joined = [np.hstack(pair) for pair in zip(*halves)]
  out, decks = refill(*joined, 2.0, 4, 2, 0.1)
  assert len(decks) == 1
  assert np.abs(out[STREET] - GRADE[STREET]).max() <= 0.1


def test_each_deck_has_its_own_record_and_rule():
  ground, deck, filled = crossing()
  ground = np.hstack([ground, np.where(SHADED, np.nan, GRADE)])
  deck = np.hstack([deck, np.where(DECK, GRADE + 0.3, np.nan)])
  filled = np.hstack([filled, tile_fill(ground[:, N:])])
  out, decks = refill(ground, deck, filled, 2.0, 4, 2, 0.1)
  assert [d['rule'] for d in decks] == ['grade', 'as-measured']
  assert decks[0]['cell'][0] < N <= decks[1]['cell'][0]
  assert np.array_equal(out[:, N:], filled[:, N:])


def test_low_ground_in_one_line_gives_the_nearest_height():
  ground, deck, _ = crossing()
  ground[STREET & ((ROW != 30) | (COL >= 23))] = np.nan  # one row of street, west of the deck
  out, decks = refill(ground, deck, tile_fill(np.where(STREET, GRADE, 29.0)), 2.0, 4, 2, 0.0)
  assert decks[0]['rule'] == 'grade'
  assert out[30, 30] == pytest.approx(ground[30, 22])


def test_a_deck_over_water_records_a_finite_change():
  ground, deck, filled = crossing()
  filled[SHADED] = np.nan
  out, decks = refill(ground, deck, filled, 2.0, 4, 2, 0.1)
  assert np.isfinite(out[STREET]).all()
  assert decks[0]['changeM'] == 0.0


LINE = np.array([(30, 20, 30, 5, 5), (30, 40, 30, 5, 5)], float)  # along the middle of DECK


def everywhere(x, y):
  return np.ones(len(x), bool)


def test_a_line_with_no_deck_points_is_filled_under():
  ground, marked, filled = crossing()
  bare = np.full_like(marked, np.nan)
  deck = add_unseen_decks(bare, [LINE], everywhere)
  assert np.array_equal(deck, marked, equal_nan=True)
  assert np.isnan(bare).all()
  assert refill(ground, bare, filled, 2.0, 4, 2, 0.1)[1] == []
  out, decks = refill(ground, deck, filled, 2.0, 4, 2, 0.1)
  assert [d['rule'] for d in decks] == ['grade']
  assert np.abs(out[STREET] - GRADE[STREET]).max() <= 0.1


def test_an_unseen_deck_has_its_lines_own_heights_and_widths():
  # north, then east; 2 m to the left and 4 to the right, climbing 1 in 10
  line = np.array([(20, 10, 20, 2, 4), (20, 30, 22, 2, 4), (50, 30, 25, 2, 4)], float)
  deck = add_unseen_decks(np.full((N, N), np.nan), [line], everywhere)
  assert np.flatnonzero(np.isfinite(deck[15])).tolist() == list(range(18, 24))
  assert np.flatnonzero(np.isfinite(deck[:, 40])).tolist() == list(range(26, 32))
  assert np.allclose(deck[15, 18:24], 20.55)
  assert np.allclose(deck[26:32, 40], 24.05)
  assert np.isnan(deck[:10]).all() and np.isnan(deck[:, 50:]).all()  # square at its ends
  over = add_unseen_decks(np.full((N, N), np.nan), [line, line + [0, 0, 5, 0, 0]], everywhere)
  assert np.allclose(over[15, 18:24], 25.55)  # of two lines the higher, as with deck points


def test_a_line_over_marked_deck_points_changes_nothing():
  _, marked, _ = crossing()
  assert np.array_equal(add_unseen_decks(marked, [LINE], everywhere), marked, equal_nan=True)
  sparse = np.where((ROW % 20 == 10) & (COL == 27), 30.4, np.nan)  # rows 10, 30 and 50
  long = np.array([(30, 0, 30, 5, 5), (30, 60, 30, 5, 5)], float)
  assert np.array_equal(add_unseen_decks(sparse, [long], everywhere), sparse, equal_nan=True)


def test_a_line_is_unseen_past_10_m_from_its_deck_points():
  deck = np.full((N, N), np.nan)
  deck[10, 27] = 30.4
  deck[40, 40] = 30.4  # beside the line, not under it
  long = np.array([(30, 0, 30, 5, 5), (30, 60, 30, 5, 5)], float)
  out = add_unseen_decks(deck, [long], everywhere)
  assert np.flatnonzero(np.isfinite(out[:, 30])).tolist() == list(range(21, 60))


def test_a_line_past_the_survey_changes_nothing():
  bare = np.full((N, N), np.nan)
  assert np.isnan(add_unseen_decks(bare, [LINE], lambda x, y: np.zeros(len(x), bool))).all()
  half = add_unseen_decks(bare, [LINE], lambda x, y: y < 30)
  assert np.array_equal(np.isfinite(half), DECK & (ROW < 30))


def test_a_street_laid_by_hand_is_straight_between_its_measured_ends_and_only_its_width():
  # an embankment at 18 m over a street that is measured at its two ends only
  along = (COL + 0.5 - 10) / 40
  grade = 9 - 1.5 * along
  ground = np.where((np.abs(ROW - 29.5) < 8) & ((COL < 14) | (COL >= 46)), grade, np.nan)
  ground[30, 11] = 14.0  # a wall's foot: a median does not follow it
  surface = np.full((N, N), 18.0)
  out, ends = lay_street(surface, ground, (10, 30), (50, 30), 12)
  assert ends == pytest.approx((9.0, 7.5), abs=0.05)
  street = (ROW >= 24) & (ROW < 36) & (COL >= 10) & (COL < 50)
  assert np.abs(out - grade)[street].max() <= 0.05
  assert (out[~street] == 18.0).all()
  assert (surface == 18.0).all()
  with pytest.raises(ValueError, match='no measured ground within 3 m'):
    lay_street(surface, np.where(COL < 30, ground, np.nan), (10, 30), (50, 30), 12)
