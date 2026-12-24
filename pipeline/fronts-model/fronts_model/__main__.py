"""
`python -m fronts_model types|fields --houses <csv> --out <jsonl>`: CSV in (features.COLUMNS), JSON
lines out in the same order. pipeline/lib/fronts/python.ts writes the one and reads the other.

types: a first line {"types": [...]}, then {"bid", "heldOut", "p"} a house. A read house's row is
held out: from a model and neighbours that never saw its block.
fields: {"bid", <field>: [[value, likelihood], ...]} a house, the likeliest first.
"""

import argparse

from .features import read_houses
from .fields import write_fields
from .types import write_types


def main(argv: list[str] | None = None) -> None:
    parser = argparse.ArgumentParser(prog="fronts_model")
    parser.add_argument("command", choices=["types", "fields"])
    parser.add_argument("--houses", required=True)
    parser.add_argument("--out", required=True)
    args = parser.parse_args(argv)
    write = {"types": write_types, "fields": write_fields}[args.command]
    write(read_houses(args.houses), args.out)


if __name__ == "__main__":
    main()
