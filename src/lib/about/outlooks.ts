// About's costs and values over time: the cost parts' shares and the outlooks with their sources.
import type { Calibration } from '$lib/timelapse/types';

export interface AboutOutlookRow {
  label: string;
  line: string;
  isDefault: boolean;
  sources: { label: string; url: string }[];
}

const percent = (x: number) => Math.round(x * 100);

/** Each part's share of cost per home across the prototypes: "48–50%", or "49%" when equal. */
export function partShares(cal: Calibration): { label: string; text: string }[] {
  const parts = cal.choice?.parts;
  if (!parts) return [];
  const rows = Object.values(parts.shares);
  return parts.parts.map((p, i) => {
    const values = rows.map((r) => percent(r[i] ?? 0));
    const lo = Math.min(...values);
    const hi = Math.max(...values);
    return { label: p.label, text: lo === hi ? `${lo}%` : `${lo}–${hi}%` };
  });
}

/** One row per outlook; the sources of its sizes and dates, each one once. */
export function outlookRows(cal: Calibration): AboutOutlookRow[] {
  const set = cal.outlooks;
  if (!set) return [];
  return set.outlooks.map((o) => {
    const seen = new Set<string>();
    const sources: { label: string; url: string }[] = [];
    for (const c of o.changes) {
      for (const p of [c.size, c.date]) {
        // The provenance's label, linked to its first source; an assumption has no link.
        const url = p?.sources[0]?.url;
        if (!p || !url || seen.has(url)) continue;
        seen.add(url);
        sources.push({ label: p.label, url });
      }
    }
    return { label: o.label, line: o.line, isDefault: o.id === set.default, sources };
  });
}
