// About's costs and values over time: the cost parts' shares and the outlooks with their sources.
import { provenanceName } from '$lib/timeline/outlook-view';
import type { Calibration, Provenance } from '$lib/timelapse/types';

export interface AboutOutlookRow {
  label: string;
  line: string;
  isDefault: boolean;
  sources: AboutSource[];
}

/** A provenance: linked when it has a source, text otherwise; always with its tier. */
export interface AboutSource {
  label: string;
  url: string | null;
  tier: Provenance['tier'];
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
    const sources: AboutSource[] = [];
    for (const c of o.changes) {
      for (const p of [c.size, c.date]) {
        if (!p) continue;
        const label = provenanceName(p);
        const url = p.sources[0]?.url ?? null;
        const key = `${label}\n${url}`;
        if (seen.has(key)) continue;
        seen.add(key);
        sources.push({ label, url, tier: p.tier });
      }
    }
    return { label: o.label, line: o.line, isDefault: o.id === set.default, sources };
  });
}
