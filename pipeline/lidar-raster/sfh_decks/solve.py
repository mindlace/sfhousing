"""The heights of all runs at once, by least squares."""

import numpy as np
import scipy.sparse as sparse
from scipy.sparse.linalg import spsolve

OVER_M = 4.0  # the second difference is taken over this
TIE = 100.0  # what makes two stations one height
LEVEL = 1e-4  # so that a stretch with no reading past it stays level
ROUNDS = 4
OUTLIER_M = 0.4  # a reading further off than this counts for less in the next round


class Rows:
  def __init__(self):
    self.columns, self.values, self.wanted, self.weights, self.is_reading = [], [], [], [], []

  def add(self, columns, values, wanted, weights, is_reading=False):
    """Rows of one shape: `columns` and `values` n by their terms, the rest n or one number."""
    n = len(columns)
    self.columns.append(np.asarray(columns, int))
    self.values.append(np.broadcast_to(values, np.shape(columns)).astype(float))
    self.wanted.append(np.broadcast_to(wanted, n).astype(float))
    self.weights.append(np.broadcast_to(weights, n).astype(float))
    self.is_reading.append(np.full(n, is_reading))

  def matrix(self, unknown_of, unknowns):
    counts = np.concatenate([np.full(len(c), c.shape[1]) for c in self.columns])
    row = np.repeat(np.arange(len(counts)), counts)
    column = unknown_of[np.concatenate([c.ravel() for c in self.columns])]
    values = np.concatenate([v.ravel() for v in self.values])
    return sparse.csr_matrix((values, (row, column)), shape=(len(counts), unknowns))


def one_unknown(n, same):
  """The unknown each of n stations is, the stations of a pair in `same` being one."""
  ones = np.ones(len(same))
  pairs = np.reshape(np.array(same, int), (-1, 2)).T
  _, unknown_of = sparse.csgraph.connected_components(
    sparse.csr_matrix((ones, pairs), shape=(n, n)), directed=False
  )
  return unknown_of


def add_bends(rows, triples, before, after, weight):
  """Three stations in a row, `before` and `after` metres apart, should lie on one grade."""
  apart = (before > 0.05) & (after > 0.05)
  triples, before, after = triples[apart], before[apart], after[apart]
  scale = 2 * OVER_M / (before + after)
  terms = np.column_stack([scale / before, -scale / before - scale / after, scale / after])
  rows.add(triples, terms, 0, weight)


def solve(rows, unknown_of):
  """The height of each station. Rows with no reading in reach would leave it at 0: the caller
  gives every run one."""
  unknowns = unknown_of.max() + 1
  matrix = rows.matrix(unknown_of, unknowns)
  wanted, given = np.concatenate(rows.wanted), np.concatenate(rows.weights)
  is_reading = np.concatenate(rows.is_reading)
  weights = given
  for _ in range(ROUNDS):
    normal = matrix.T @ sparse.diags_array(weights) @ matrix + 1e-9 * sparse.eye_array(unknowns)
    found = spsolve(normal.tocsc(), matrix.T @ (weights * wanted))
    off = np.abs(matrix @ found - wanted)
    weights = np.where(is_reading, given / np.maximum(1, off / OUTLIER_M) ** 2, given)
  return found[unknown_of]
