"""Roofer's CityJSON decoded into the footprint's frame, one line a building."""

import json

from scenes import gable_cityjson, half_gables_cityjson

from sfh_lidar.roofjson import TO_4326, decode, main

CAND = {'bid': 'b1', 'shiftDx': 1.2, 'shiftDy': -0.4, 'groundM': 20.0}


def xs(d):
  return [p[0] for f in d['faces'] for r in f['rings'] for p in r]


def ys(d):
  return [p[1] for f in d['faces'] for r in f['rings'] for p in r]


def zs(d):
  return [p[2] for f in d['faces'] for r in f['rings'] for p in r]


def test_a_shifted_footprints_solid_lands_on_the_unshifted_footprint():
  d = decode(*gable_cityjson(), CAND)
  assert (min(xs(d)), max(xs(d)), min(ys(d)), max(ys(d))) == (0.0, 10.0, 0.0, 8.0)


def test_subtracts_ground_m_from_every_z():
  d = decode(*gable_cityjson(), CAND)
  assert (min(zs(d)), max(zs(d))) == (0.0, 9.0)


def test_decodes_the_same_solid_from_permuted_faces():
  assert decode(*gable_cityjson(), CAND) == decode(*gable_cityjson(permuted=True), CAND)


def test_reads_mode_and_attributes():
  d = decode(*gable_cityjson(), CAND)
  assert (d['mode'], d['force_lod11'], d['rmse_m'], d['planes']) == ('standard', False, 0.12, 2)


def test_two_features_with_one_id_are_one_solid():
  # Each half of the gable, cut along its ridge, is closed by a wall on the cut: 2 x 6 faces.
  d = decode(*half_gables_cityjson(), CAND)
  assert d['bid'] == 'b1' and len(d['faces']) == 12


def test_lng_lat_is_the_7131_point_transformed():
  d = decode(*gable_cityjson(), CAND)
  x, y, _ = d['faces'][0]['rings'][0][0]
  lng, lat = TO_4326.transform(x, y)
  assert d['faces'][0]['lng_lat'][0][0] == [round(lng, 8), round(lat, 8)]


def test_surfaces_come_from_the_semantics():
  d = decode(*gable_cityjson(), CAND)
  assert sorted(f['surface'] for f in d['faces']) == ['ground'] + ['roof'] * 2 + ['wall'] * 4


def test_the_command_writes_a_line_for_each_candidate_roofer_reconstructed(tmp_path):
  header, features = gable_cityjson()
  roofer_out = tmp_path / 'roofer'
  roofer_out.mkdir()
  (roofer_out / '0_0.city.jsonl').write_text(
    '\n'.join(json.dumps(x) for x in [header, *features]) + '\n'
  )
  cands = tmp_path / 'c.ndjson'
  cands.write_text(json.dumps(CAND) + '\n' + json.dumps({**CAND, 'bid': 'b2'}) + '\n')
  out = tmp_path / 'fits.ndjson'
  args = ['--in', str(roofer_out), '--candidates', str(cands), '--lod', '2.2', '--out', str(out)]
  assert main(args) == 0
  lines = [json.loads(line) for line in out.read_text().splitlines()]
  assert [line['bid'] for line in lines] == ['b1']
  assert main([*args[:-3], '1.3', '--out', str(out)]) == 0
  assert [json.loads(line)['faces'] for line in out.read_text().splitlines()] == [[]]
