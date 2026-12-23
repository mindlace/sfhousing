"""Keeps these tests out of a run of the project above, whose environment lacks shapely."""

from pathlib import Path


def pytest_ignore_collect(collection_path, config):
  return True if config.rootpath != Path(__file__).parent else None
