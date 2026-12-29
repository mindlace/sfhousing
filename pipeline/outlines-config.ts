/** The rules that choose between the City's and Overture's building outlines. */
export const OUTLINES = {
  /**
   * A City piece under this does not count. Its area is measured in EPSG:7131 after ST_MakeValid:
   * the keys of `outlines/answers.tsv` were made so, and another measure can miss an answer.
   */
  smallCityM2: 10
} as const;
