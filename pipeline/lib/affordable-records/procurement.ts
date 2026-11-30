/**
 * MOHCD's printed procurement sources, one line per value: `call` for a named funding call, `site`
 * for a development agreement, public land or a dedicated site. Each names the report and page it
 * was first seen on. A value not in the table fails the build; Task 11 adds the rest.
 */
export const PROCUREMENT: Readonly<Record<string, { origin: 'call' | 'site'; firstSeen: string }>> =
  {
    '2018 RFQ': { origin: 'call', firstSeen: 'AH_Report-Q1_2024-FINAL.pdf p. 3' },
    '2007 Family NOFA': { origin: 'call', firstSeen: 'AH_Report-Q1_2024-FINAL.pdf p. 3' },
    '2016 GO Bond NOFA': { origin: 'call', firstSeen: 'AH_Report-Q1_2024-FINAL.pdf p. 3' },
    'Development Agreement': { origin: 'site', firstSeen: 'AH_Report-Q1_2024-FINAL.pdf p. 3' }
  };
