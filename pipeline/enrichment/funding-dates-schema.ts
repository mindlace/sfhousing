/** F2: where a funding date or opening amount comes from. */
export interface SourceCite {
  label: string;
  url: string;
  page: string;
  retrieved: string;
}

export interface SourceDates {
  arrives: { month: number; day: number; cite: SourceCite };
  opening: { dollars: number; method: string; tier: 0 | 1 | 2; cite: SourceCite } | null;
  ends: { basis: 'date' | 'total' | 'none'; cite: SourceCite };
}

export interface FundingDatesFile {
  sources: Record<string, SourceDates>;
}
