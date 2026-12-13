import { USER_AGENT } from '../lib/http';
import type { JevRequest } from './questions';

export const JEV_URL = 'https://api.typesafe.ai/v1/systemone';

/** A request longer than this, as JSON, is not sent (Jev takes 64,000 tokens a request). */
export const MAX_REQUEST_CHARS = 200_000;

/** An answer as kept: a score's `probabilities` are keyed by level number ('0', '1', ...). */
export type JevAnswer =
  | { type: 'noul'; noul: number }
  | { type: 'choice'; choice: string; confidence: number; probabilities: Record<string, number> }
  | { type: 'score'; score: number; confidence: number; probabilities: Record<string, number> };
export interface JevReply {
  model: string;
  answers: Record<string, unknown>;
  usage: { input_tokens: number };
}
export type Ask = (req: JevRequest) => Promise<JevReply>;

/** The service could not be reached or refused: the run stops. status null for a network error. */
export class JevError extends Error {
  status: number | null;
  constructor(status: number | null, message: string) {
    super(message);
    this.name = 'JevError';
    this.status = status;
  }
}

const TRIES = 5;
const RETRIED = new Set([429, 529]);
/** The whole request, body included; a timeout is tried again like a network error. */
const TIMEOUT_MS = 120_000;
/** The most a `retry-after` is obeyed for. */
const MAX_WAIT_MS = 120_000;
const MESSAGE_CUT = 300;

const realSleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** `retry-after` in seconds, as milliseconds; null when absent or not a number of seconds. */
function retryAfter(res: Response): number | null {
  const v = res.headers.get('retry-after');
  if (v === null || !/^\d+(\.\d+)?$/.test(v.trim())) return null;
  return Math.min(MAX_WAIT_MS, Math.round(Number(v) * 1000));
}

/**
 * What a refusal may print of the service's error body, which can echo the request (a passage
 * included): `detail` when it is a string; when it is an object or a list of objects, only each
 * one's `type` and `msg` (or `message`) where they are strings; otherwise only the body's length.
 * Never a field named `input`, never the raw body.
 */
function detailOf(text: string): string {
  const length = `body of ${text.length} characters`;
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return length;
  }
  const d = (body as { detail?: unknown } | null)?.detail;
  if (typeof d === 'string') return d;
  const items = Array.isArray(d) ? d : d && typeof d === 'object' ? [d] : [];
  const said = items
    .map((e: unknown) => {
      if (!e || typeof e !== 'object') return '';
      const o = e as { type?: unknown; msg?: unknown; message?: unknown };
      const msg =
        typeof o.msg === 'string' ? o.msg : typeof o.message === 'string' ? o.message : null;
      return [typeof o.type === 'string' ? o.type : null, msg].filter((x) => x !== null).join(': ');
    })
    .filter((x) => x !== '');
  return said.length > 0 ? said.join('; ') : length;
}

/** Plain HTTP. 429, 529 and a network error are tried 5 times, waiting 1, 2, 4, 8 seconds or what
 *  `retry-after` says; any other status that is not 200 throws at once. */
export function jevAsk(o: {
  key: string;
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
}): Ask {
  const doFetch = o.fetch ?? fetch;
  const sleep = o.sleep ?? realSleep;
  const scrub = (s: string): string =>
    (o.key ? s.split(o.key).join('[key]') : s).slice(0, MESSAGE_CUT);
  return async (req) => {
    // Only these three fields, whatever else the object holds.
    const body = JSON.stringify({ model: req.model, state: req.state, questions: req.questions });
    let last: JevError | null = null;
    for (let n = 0; n < TRIES; n++) {
      let res: Response;
      let text: string;
      // The body is read inside the retried try: a timeout or a reset while it is read is a
      // network error like any other.
      try {
        res = await doFetch(JEV_URL, {
          method: 'POST',
          headers: {
            authorization: `Bearer ${o.key}`,
            'content-type': 'application/json',
            'user-agent': USER_AGENT
          },
          body,
          signal: AbortSignal.timeout(TIMEOUT_MS)
        });
        text = await res.text();
      } catch (e) {
        last = new JevError(null, scrub(`Jev could not be reached: ${(e as Error).message}`));
        if (n < TRIES - 1) await sleep(1000 * 2 ** n);
        continue;
      }
      if (res.status === 200) {
        try {
          return JSON.parse(text) as JevReply;
        } catch {
          throw new JevError(200, 'Jev answered 200 with a body that is not JSON');
        }
      }
      last = new JevError(res.status, scrub(`Jev answered ${res.status}: ${detailOf(text)}`));
      if (!RETRIED.has(res.status)) throw last;
      if (n < TRIES - 1) await sleep(retryAfter(res) ?? 1000 * 2 ** n);
    }
    throw last!;
  };
}
