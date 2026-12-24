"""Guesses the front of each unread house from the photo readings of others."""

import os

# Before scikit-learn loads OpenMP: sums over several threads depend on how many there are.
os.environ.setdefault("OMP_NUM_THREADS", "1")
