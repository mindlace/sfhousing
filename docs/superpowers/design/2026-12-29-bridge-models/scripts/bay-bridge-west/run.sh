#!/bin/sh
export UV_PROJECT_ENVIRONMENT=/private/tmp/claude-501/s/805967594008/scratchpad/bbw/venv PYTHONDONTWRITEBYTECODE=1
exec uv run --project /Users/mindlace/Projects/sfhousing/.claude/worktrees/bridge-models/pipeline/lidar-raster --frozen --with matplotlib --with duckdb python -I "$@"
