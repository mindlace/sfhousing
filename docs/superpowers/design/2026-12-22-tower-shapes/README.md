# Tower shapes: the stage 3 pilot

Eight towers modelled by hand in two versions, for stage 3 of `docs/superpowers/specs/2026-12-19-realistic-lot-meshes-design.html` ("Addendum: hand-made towers"). Pilot material: nothing in the app or the pipeline reads it.

- `shapes/<lot>.plain.json`, `shapes/<lot>.detailed.json`: the shapes, format `sfh-shape/0` (described in `kit/README.md`). `0240003.windows.json` is a trial with recessed windows, not chosen: they flicker when small.
- `kit/`: the scripts used to profile, draw, check and score a shape, kept as a record. They ran from a scratch folder and are not runnable as they stand: they need the repository's root in `SFH_REPO`, the pipeline's raw cache and point extracts (`extract.py`) that are not committed.
- `fig/`: pictures of the pilot.
