import io
import urllib.error

import numpy as np
import pytest
from PIL import Image

from sfh_towers import photo


def png(colour):
  buffer = io.BytesIO()
  Image.new('RGB', (4, 4), colour).save(buffer, 'PNG')
  return buffer.getvalue()


class FakeCity:
  """Stands in for urlopen: gives its answers in turn, an HTTP status or a body."""

  def __init__(self, monkeypatch, *answers):
    self.answers = list(answers)
    monkeypatch.setattr(photo.urllib.request, 'urlopen', self)

  def __call__(self, asked, timeout=None):
    answer = self.answers.pop(0)
    if isinstance(answer, int):
      raise urllib.error.HTTPError(asked.full_url, answer, 'made', {}, None)
    return io.BytesIO(answer)


def noise():
  """An image that does not pack small, so a reply cut short lacks some of it."""
  buffer = io.BytesIO()
  pixels = np.random.default_rng(1).integers(0, 256, (64, 64, 3), np.uint8)
  Image.fromarray(pixels).save(buffer, 'PNG')
  return buffer.getvalue()


def fetch(folder):
  return photo.fetch_tile('2023', 1, 2, folder)


def test_a_tile_is_fetched_once(monkeypatch, tmp_path):
  FakeCity(monkeypatch, png('red'))
  assert np.array_equal(fetch(tmp_path), fetch(tmp_path))
  assert len(list(tmp_path.iterdir())) == 1


@pytest.mark.parametrize(
  'answer', [b'<html>try later</html>', noise()[:6000]], ids=['a page', 'half an image']
)
def test_a_reply_that_is_no_image_is_not_kept(monkeypatch, tmp_path, answer):
  FakeCity(monkeypatch, answer, png('red'))
  with pytest.raises(ValueError, match='not an image'):
    fetch(tmp_path)
  assert list(tmp_path.iterdir()) == []
  assert fetch(tmp_path)[0, 0].tolist() == [255, 0, 0]


def test_a_missing_tile_is_asked_for_again(monkeypatch, tmp_path):
  FakeCity(monkeypatch, 404, png('red'))
  assert fetch(tmp_path) is None
  assert fetch(tmp_path) is not None


def test_a_broken_tile_in_the_folder_is_fetched_again(monkeypatch, tmp_path):
  FakeCity(monkeypatch, png('red'), png('blue'))
  fetch(tmp_path)
  [kept] = tmp_path.iterdir()
  kept.write_bytes(b'')
  assert fetch(tmp_path)[0, 0].tolist() == [0, 0, 255]
