"""
`python -m fronts_model <command> --model <json> [--houses <csv>] [--out <jsonl>]`: CSV in
(features.COLUMNS), JSON lines out in the same order. pipeline/lib/fronts/python.ts writes the one
and reads the other. The model file is described in model.py.

check: exits 1, saying why, when the model cannot be used by this code.
types: a first line {"types": [...]}, then {"bid", "p"} a house.
fields: {"bid", <field>: [[value, likelihood], ...]} a house, the likeliest first.
fit-types: writes a new model of the types and, as `types` does, the likelihoods of each read house
from models that never saw its block.
fit-fields: adds the fields to that model, from the type each house was given.
"""

import argparse
import sys

from .features import read_houses
from .fields import fit_fields, guess_fields
from .model import ModelProblem, load_model
from .types import fit_model, guess_types, hold_out, write_types

COMMANDS = ["check", "types", "fields", "fit-types", "fit-fields"]


def main(argv: list[str] | None = None) -> None:
    parser = argparse.ArgumentParser(prog="fronts_model")
    parser.add_argument("command", choices=COMMANDS)
    parser.add_argument("--model", required=True)
    parser.add_argument("--houses")
    parser.add_argument("--out")
    args = parser.parse_args(argv)
    try:
        model = None if args.command == "fit-types" else load_model(args.model)
    except ModelProblem as problem:
        sys.exit(str(problem))
    if args.command == "check":
        return
    houses = read_houses(args.houses)
    if args.command == "types":
        guess_types(houses, model, args.out)
    elif args.command == "fields":
        guess_fields(houses, model, args.out)
    elif args.command == "fit-fields":
        fit_fields(houses.sorted(), model)
        model.save(args.model)
    else:
        houses = houses.sorted()
        model = fit_model(houses)
        model.save(args.model)
        write_types(hold_out(houses, model), args.out)


if __name__ == "__main__":
    main()
