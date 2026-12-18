# Massing judge report

Source `building-boxes`, detail `flat-3.1m-20m2-tidy`, population `a56acd892912b3e28ed12794ba3651f4e29ca1dd891fa808c9857675b517fe3a`.

Telling apart is how often the judge tells a simulated building from the real one on the same lot: 0.50 is a coin toss, 1.00 always; lower is better. The headline is the plain mean of the four bands. Intervals are 95%, from resampling city blocks; a band on fewer than 100 pairs is marked wide.

## Telling apart

| Strategy | Band | Pairs | Blocks | Score | 95% interval | Skipped draws |
| --- | --- | ---: | ---: | ---: | --- | ---: |
| today | all bands | 4,448 | 1,593 | 0.99 | 0.99 to 0.99 | 0 |
| today | under 500 m² | 1,800 | 796 | 1.00 | 0.99 to 1.00 | 0 |
| today | 500 to 3,000 m² | 1,800 | 797 | 0.99 | 0.99 to 1.00 | 0 |
| today | 3,000 to 10,000 m² | 633 | 438 | 0.98 | 0.97 to 0.98 | 0 |
| today | 10,000 m² or more | 215 | 182 | 0.98 | 0.97 to 0.99 | 0 |
| refit | all bands | 4,448 | 1,593 | 0.72 | 0.70 to 0.73 | 0 |
| refit | under 500 m² | 1,800 | 796 | 0.79 | 0.77 to 0.80 | 0 |
| refit | 500 to 3,000 m² | 1,800 | 797 | 0.77 | 0.75 to 0.78 | 0 |
| refit | 3,000 to 10,000 m² | 633 | 438 | 0.68 | 0.66 to 0.71 | 0 |
| refit | 10,000 m² or more | 215 | 182 | 0.64 | 0.59 to 0.68 | 0 |
| pieces | all bands | 4,440 | 1,593 | 0.82 | 0.81 to 0.83 | 0 |
| pieces | under 500 m² | 1,794 | 795 | 0.81 | 0.79 to 0.83 | 0 |
| pieces | 500 to 3,000 m² | 1,798 | 797 | 0.82 | 0.80 to 0.83 | 0 |
| pieces | 3,000 to 10,000 m² | 633 | 438 | 0.82 | 0.79 to 0.84 | 0 |
| pieces | 10,000 m² or more | 215 | 182 | 0.83 | 0.79 to 0.87 | 0 |
| parts | all bands | 4,448 | 1,593 | 0.76 | 0.74 to 0.77 | 0 |
| parts | under 500 m² | 1,800 | 796 | 0.83 | 0.82 to 0.84 | 0 |
| parts | 500 to 3,000 m² | 1,800 | 797 | 0.80 | 0.78 to 0.82 | 0 |
| parts | 3,000 to 10,000 m² | 633 | 438 | 0.74 | 0.71 to 0.76 | 0 |
| parts | 10,000 m² or more | 215 | 182 | 0.66 | 0.62 to 0.71 | 0 |
| real against real | all bands | 2,228 | 788 | 0.51 | 0.48 to 0.54 | 0 |
| real against real | under 500 m² | 909 | 406 | 0.48 | 0.44 to 0.51 | 0 |
| real against real | 500 to 3,000 m² | 916 | 404 | 0.48 | 0.44 to 0.52 | 0 |
| real against real | 3,000 to 10,000 m² | 306 | 209 | 0.54 | 0.49 to 0.59 | 0 |
| real against real | 10,000 m² or more | 97 (wide) | 84 | 0.54 | 0.45 to 0.63 | 0 |

## Without size (floor area, height and density left out)

| Strategy | Band | Pairs | Blocks | Score | 95% interval | Skipped draws |
| --- | --- | ---: | ---: | ---: | --- | ---: |
| today | all bands | 4,448 | 1,593 | 0.98 | 0.98 to 0.99 | 0 |
| today | under 500 m² | 1,800 | 796 | 0.99 | 0.99 to 1.00 | 0 |
| today | 500 to 3,000 m² | 1,800 | 797 | 0.99 | 0.99 to 0.99 | 0 |
| today | 3,000 to 10,000 m² | 633 | 438 | 0.97 | 0.96 to 0.98 | 0 |
| today | 10,000 m² or more | 215 | 182 | 0.98 | 0.97 to 0.99 | 0 |
| refit | all bands | 4,448 | 1,593 | 0.66 | 0.64 to 0.67 | 0 |
| refit | under 500 m² | 1,800 | 796 | 0.70 | 0.69 to 0.72 | 0 |
| refit | 500 to 3,000 m² | 1,800 | 797 | 0.66 | 0.65 to 0.68 | 0 |
| refit | 3,000 to 10,000 m² | 633 | 438 | 0.63 | 0.60 to 0.66 | 0 |
| refit | 10,000 m² or more | 215 | 182 | 0.64 | 0.59 to 0.69 | 0 |
| pieces | all bands | 4,440 | 1,593 | 0.79 | 0.78 to 0.80 | 0 |
| pieces | under 500 m² | 1,794 | 795 | 0.75 | 0.73 to 0.77 | 0 |
| pieces | 500 to 3,000 m² | 1,798 | 797 | 0.77 | 0.76 to 0.79 | 0 |
| pieces | 3,000 to 10,000 m² | 633 | 438 | 0.79 | 0.77 to 0.82 | 0 |
| pieces | 10,000 m² or more | 215 | 182 | 0.83 | 0.80 to 0.87 | 0 |
| parts | all bands | 4,448 | 1,593 | 0.72 | 0.71 to 0.74 | 0 |
| parts | under 500 m² | 1,800 | 796 | 0.72 | 0.70 to 0.75 | 0 |
| parts | 500 to 3,000 m² | 1,800 | 797 | 0.77 | 0.75 to 0.78 | 0 |
| parts | 3,000 to 10,000 m² | 633 | 438 | 0.74 | 0.72 to 0.77 | 0 |
| parts | 10,000 m² or more | 215 | 182 | 0.65 | 0.60 to 0.70 | 0 |
| real against real | all bands | 2,228 | 788 | 0.50 | 0.48 to 0.53 | 0 |
| real against real | under 500 m² | 909 | 406 | 0.48 | 0.44 to 0.52 | 0 |
| real against real | 500 to 3,000 m² | 916 | 404 | 0.49 | 0.46 to 0.53 | 0 |
| real against real | 3,000 to 10,000 m² | 306 | 209 | 0.52 | 0.47 to 0.57 | 0 |
| real against real | 10,000 m² or more | 97 (wide) | 84 | 0.52 | 0.43 to 0.61 | 0 |

## By era

| Strategy | Era | Pairs | Blocks | Score | 95% interval | Skipped draws |
| --- | --- | ---: | ---: | ---: | --- | ---: |
| today | 1901 to 1945 | 1,528 | 649 | 0.99 | 0.99 to 0.99 | 0 |
| today | 1946 to 1989 | 1,443 | 707 | 0.99 | 0.99 to 1.00 | 0 |
| today | 1990 to 2022 | 1,477 | 790 | 0.99 | 0.99 to 0.99 | 0 |
| refit | 1901 to 1945 | 1,528 | 649 | 0.76 | 0.75 to 0.78 | 0 |
| refit | 1946 to 1989 | 1,443 | 707 | 0.76 | 0.74 to 0.78 | 0 |
| refit | 1990 to 2022 | 1,477 | 790 | 0.75 | 0.73 to 0.77 | 0 |
| pieces | 1901 to 1945 | 1,526 | 649 | 0.82 | 0.81 to 0.84 | 0 |
| pieces | 1946 to 1989 | 1,439 | 705 | 0.81 | 0.80 to 0.83 | 0 |
| pieces | 1990 to 2022 | 1,475 | 790 | 0.80 | 0.79 to 0.82 | 0 |
| parts | 1901 to 1945 | 1,528 | 649 | 0.79 | 0.78 to 0.81 | 0 |
| parts | 1946 to 1989 | 1,443 | 707 | 0.82 | 0.80 to 0.84 | 0 |
| parts | 1990 to 2022 | 1,477 | 790 | 0.78 | 0.76 to 0.80 | 0 |
| real against real | 1901 to 1945 | 755 | 330 | 0.50 | 0.46 to 0.53 | 0 |
| real against real | 1946 to 1989 | 704 | 342 | 0.47 | 0.43 to 0.51 | 0 |
| real against real | 1990 to 2022 | 769 | 404 | 0.51 | 0.48 to 0.55 | 0 |

## Variety, sameness nearby and odd buildings

Variety: the share of real buildings with a simulated one (of another block) no farther than their nearest real one. Sameness: the share of pairs within 200 m that are near copies. Odd: simulated buildings farther from every real one than 99% of real ones are from their own nearest.

| Strategy | Variety | 95% interval | Sameness, simulated | 95% interval | Sameness, real | 95% interval | Odd |
| --- | ---: | --- | ---: | --- | ---: | --- | ---: |
| today | 0.11 | 0.10 to 0.12 | 0.2% | 0.1% to 0.2% | 0.2% | 0.1% to 0.4% | 22 of 4,448 |
| refit | 0.37 | 0.36 to 0.39 | 0.1% | 0.0% to 0.1% | 0.2% | 0.1% to 0.4% | 78 of 4,448 |
| pieces | 0.34 | 0.32 to 0.35 | 0.2% | 0.1% to 0.3% | 0.2% | 0.1% to 0.4% | 134 of 4,440 |
| parts | 0.35 | 0.33 to 0.36 | 0.0% | 0.0% to 0.1% | 0.2% | 0.1% to 0.4% | 121 of 4,448 |
| real against real | 0.49 | 0.47 to 0.51 | 0.2% | 0.1% to 0.3% | 0.3% | 0.1% to 0.6% | 24 of 2,220 |

## What gives it away

**today**

- fills 100% of the simplest outline around it; real ones: fills 96% of the simplest outline around it (0.89)
- builds on 50% of the ground within 7 m of the street; real ones: builds on 80% of the ground within 7 m of the street (0.84)
- builds on 61% of the rear 30% of the lot; real ones: builds on 24% of the rear 30% of the lot (0.76)
- 0.8 stories shorter than its neighbours; real ones: 0.3 stories taller than its neighbours (0.74)
- rises to 2 stories; real ones: rises to 3 stories (0.74)

**refit**

- builds on 27% of the rear 30% of the lot; real ones: builds on 24% of the rear 30% of the lot (0.52)
- 0.5 stories taller than its neighbours; real ones: 0.3 stories taller than its neighbours (0.52)
- rises to 3 stories; real ones: rises to 3 stories (0.52)
- averages 3.0 stories where it is built; real ones: averages 3.0 stories where it is built (0.52)
- 1 m deeper than its neighbours; real ones: 0 m deeper than its neighbours (0.52)

**pieces**

- 1 m shallower than its neighbours; real ones: 0 m deeper than its neighbours (0.57)
- builds on 6% of the rear 30% of the lot; real ones: builds on 24% of the rear 30% of the lot (0.57)
- averages 3.0 stories where it is built; real ones: averages 3.0 stories where it is built (0.57)
- covers 56% of the lot; real ones: covers 62% of the lot (0.57)
- rises to 3 stories; real ones: rises to 3 stories (0.56)

**parts**

- rises to 4 stories; real ones: rises to 3 stories (0.64)
- averages 4.0 stories where it is built; real ones: averages 3.0 stories where it is built (0.64)
- 1 story taller than its neighbours; real ones: 0.3 stories taller than its neighbours (0.64)
- builds on 75% of the ground 7 to 14 m from the street; real ones: builds on 84% of the ground 7 to 14 m from the street (0.62)
- builds on 75% of the ground within 7 m of the street; real ones: builds on 80% of the ground within 7 m of the street (0.59)

**real against real**

- 0 m in front of its neighbours; real ones: 0 m in front of its neighbours (0.53)
- builds on 25% of the rear 30% of the lot; real ones: builds on 22% of the rear 30% of the lot (0.52)
- builds on 70% of the ground 14 to 21 m from the street; real ones: builds on 72% of the ground 14 to 21 m from the street (0.52)
- fills 95% of the simplest outline around it; real ones: fills 96% of the simplest outline around it (0.52)
- 0.3 stories taller than its neighbours; real ones: 0.2 stories taller than its neighbours (0.51)

## Guards

Real counts are the hidden real buildings of the lots that gave a building, under the same test. Lots that gave nothing, or whose solids the judge could not read, are dropped whole.

| Strategy | Lots | Gave nothing | Errors | Invalid | Unreadable | Foreign sources | Floor per home outside | Real | Near copies | Real | Neighbour copies | Real | Over 8 solids | Over 128 corners | Staircases | Real | Median ms | Slowest ms |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| today | 4,448 | 0 | 0 | 0 | 0 | 0 | 544 | 158 of 1,477 | 0 | 4 | 65 | 471 | 0 | 0 | 1 | 19,035 | 0.9 | 815.1 |
| refit | 4,448 | 0 | 0 | 0 | 0 | 0 | 591 | 158 of 1,477 | 2 | 4 | 27 | 471 | 72 | 447 | 13,351 | 19,035 | 1.0 | 124.6 |
| pieces | 4,448 | 8 | 0 | 1 | 0 | 0 | 574 | 158 of 1,475 | 3 | 4 | 30 | 470 | 99 | 233 | 5,815 | 19,021 | 2.2 | 813.3 |
| parts | 4,448 | 0 | 0 | 0 | 0 | 0 | 462 | 158 of 1,477 | 1 | 4 | 20 | 471 | 90 | 403 | 7,117 | 19,035 | 1.9 | 2125.1 |

Invalid lots of pieces by reason: overlapping solids 1.

No strategy is unfit.

## Comparisons

The first less the second in telling apart, over the same block draws. Two differ only when the interval leaves out zero.

| First | Second | Difference | 95% interval | Verdict |
| --- | --- | ---: | --- | --- |
| today | refit | 0.27 | 0.26 to 0.29 | second ahead |
| today | pieces | 0.17 | 0.16 to 0.18 | second ahead |
| today | parts | 0.23 | 0.22 to 0.25 | second ahead |
| refit | pieces | -0.10 | -0.12 to -0.08 | first ahead |
| refit | parts | -0.04 | -0.06 to -0.02 | first ahead |
| pieces | parts | 0.06 | 0.05 to 0.08 | second ahead |
| today | real against real | 0.48 | 0.45 to 0.51 | second ahead |
| refit | real against real | 0.21 | 0.18 to 0.24 | second ahead |
| pieces | real against real | 0.31 | 0.28 to 0.34 | second ahead |
| parts | real against real | 0.25 | 0.22 to 0.28 | second ahead |

## Comparisons over the bands from 500 m² up

The same comparisons over the three larger bands (500 to 3,000, 3,000 to 10,000 and 10,000 m² or more); the partner's blind pairs come from these bands. Each mean is the plain mean of the three bands.

| Strategy | Mean of the three bands | 95% interval |
| --- | ---: | --- |
| today | 0.99 | 0.98 to 0.99 |
| refit | 0.69 | 0.67 to 0.71 |
| pieces | 0.82 | 0.80 to 0.84 |
| parts | 0.73 | 0.71 to 0.75 |
| real against real | 0.52 | 0.48 to 0.55 |

| First | Second | Difference | 95% interval | Verdict |
| --- | --- | ---: | --- | --- |
| today | refit | 0.29 | 0.27 to 0.31 | second ahead |
| today | pieces | 0.16 | 0.15 to 0.18 | second ahead |
| today | parts | 0.25 | 0.23 to 0.27 | second ahead |
| refit | pieces | -0.13 | -0.15 to -0.11 | first ahead |
| refit | parts | -0.04 | -0.06 to -0.02 | first ahead |
| pieces | parts | 0.09 | 0.07 to 0.11 | second ahead |
| today | real against real | 0.47 | 0.43 to 0.50 | second ahead |
| refit | real against real | 0.18 | 0.14 to 0.22 | second ahead |
| pieces | real against real | 0.30 | 0.27 to 0.34 | second ahead |
| parts | real against real | 0.21 | 0.17 to 0.25 | second ahead |
