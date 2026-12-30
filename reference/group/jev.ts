import { USER_AGENT } from '../lib/http';
import type { JevRequest } from './questions';

export const JEV_URL = 'https://api.typesafe.ai/v1/systemone';

/**
 * A request longer than this, as JSON, is not sent. The service's own limits are in tokens: 64k
 * for the request and 32k for the state with one question; long context
 * (`LONG_CONTEXT_HEADER`) raises both to 262k. No token counter is documented, so the service's
 * refusal is the only exact test: a request over the default limits is refused and sent again in
 * long context. This guard is a backstop under the long-context limit (262k tokens at about two
 * characters a token), and nothing below it is left out for size.
 */
export const MAX_REQUEST_CHARS = 500_000;

/** The header that asks for the service's long-context mode; a request that fits the default
 *  limits behaves the same with or without it. */
export const LONG_CONTEXT_HEADER = 'TypeSafe-Danger-Zone-Long-Context';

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
/** `long`: send in long context (`LONG_CONTEXT_HEADER`). */
export type Ask = (req: JevRequest, o?: { long?: boolean }) => Promise<JevReply>;

/** The service could not be reached or refused: the run stops. status null for a network error. */
export class JevError extends Error {
  status: number | null;
  /** The service refused the request as too long for its limits (`max_tokens_exceeded`). */
  tooLong: boolean;
  constructor(status: number | null, message: string, tooLong = false) {
    super(message);
    this.name = 'JevError';
    this.status = status;
    this.tooLong = tooLong;
  }
}

/** Whether an error body is the service's refusal for size: `detail.error_type` is
 *  `max_tokens_exceeded`. */
function tooLongBody(text: string): boolean {
  try {
    const d = (JSON.parse(text) as { detail?: unknown } | null)?.detail;
    return (
      !!d &&
      typeof d === 'object' &&
      (d as { error_type?: unknown }).error_type === 'max_tokens_exceeded'
    );
  } catch {
    return false;
  }
}

/** The account's credits are used up: every request would be answered so. */
const NO_CREDITS = 402;

/** A refusal of the one request (a 4xx other than 429, which is the run's rate and is retried, and
 *  402): the run goes on without it. */
export function isRefusal(e: unknown): e is JevError {
  return (
    e instanceof JevError &&
    e.status !== null &&
    e.status >= 400 &&
    e.status < 500 &&
    e.status !== 429 &&
    e.status !== NO_CREDITS
  );
}

/** More requests refused than this in one run stop it: something is wrong with every request. */
export const MAX_REFUSED = 100;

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

/** The most of one field of the service's answer, or of a plain body, a refusal prints. */
const FIELD_CUT = 120;
const TOP_FIELDS = ['error', 'message', 'code', 'type'] as const;

/** Whether a field named `input` or `loc` is anywhere in v. */
function echoes(v: unknown): boolean {
  if (Array.isArray(v)) return v.some(echoes);
  if (v === null || typeof v !== 'object') return false;
  return Object.entries(v).some(([k, x]) => k === 'input' || k === 'loc' || echoes(x));
}

/**
 * What a refusal may print of the service's error body, which can echo the request (a passage
 * included): `detail` when it is a string; when it is an object or a list of objects, only each
 * one's `type` and `msg` (or `message`) where they are strings; the body's top-level string fields
 * `error`, `message`, `code` and `type`, each cut at 120 characters. With none of those, the body
 * itself when it is at most 120 characters and holds no field named `input` or `loc`; otherwise
 * only its length.
 */
function detailOf(text: string): string {
  const fallback = (body: unknown): string =>
    text.length <= FIELD_CUT && !echoes(body) ? text : `body of ${text.length} characters`;
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return fallback(null);
  }
  if (body === null || typeof body !== 'object' || Array.isArray(body)) return fallback(body);
  const o = body as Record<string, unknown>;
  const said: string[] = [];
  const d = o.detail;
  if (typeof d === 'string') said.push(d);
  const items = Array.isArray(d) ? d : d && typeof d === 'object' ? [d] : [];
  for (const e of items) {
    if (!e || typeof e !== 'object') continue;
    const x = e as { type?: unknown; msg?: unknown; message?: unknown };
    const msg =
      typeof x.msg === 'string' ? x.msg : typeof x.message === 'string' ? x.message : null;
    const line = [typeof x.type === 'string' ? x.type : null, msg]
      .filter((y) => y !== null)
      .join(': ');
    if (line !== '') said.push(line);
  }
  for (const k of TOP_FIELDS) {
    const v = o[k];
    if (typeof v === 'string') said.push(`${k}: ${v.slice(0, FIELD_CUT)}`);
  }
  return said.length > 0 ? said.join('; ') : fallback(body);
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
  return async (req, opts) => {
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
            'user-agent': USER_AGENT,
            ...(opts?.long ? { [LONG_CONTEXT_HEADER]: 'true' } : {})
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
      last = new JevError(
        res.status,
        scrub(
          (res.status === NO_CREDITS ? "Jev's account has no credits: " : '') +
            `Jev answered ${res.status}: ${detailOf(text)}`
        ),
        res.status >= 400 && res.status < 500 && tooLongBody(text)
      );
      if (!RETRIED.has(res.status)) throw last;
      if (n < TRIES - 1) await sleep(retryAfter(res) ?? 1000 * 2 ** n);
    }
    throw last!;
  };
}

/**
 * Sends `req`; when the service refuses it as too long, sends it once more in long context.
 * `long` says whether the answer came from the long send. Any other error, and any error of the
 * long send, is thrown as it is.
 */
export async function askWithLong(
  ask: Ask,
  req: JevRequest
): Promise<{ reply: JevReply; long: boolean }> {
  try {
    return { reply: await ask(req), long: false };
  } catch (e) {
    if (!(e instanceof JevError) || !e.tooLong) throw e;
  }
  return { reply: await ask(req, { long: true }), long: true };
}
