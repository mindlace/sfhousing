import { askWithLong, isRefusal, JevError, MAX_REFUSED, type Ask, type JevReply } from './jev';
import { BadReply } from './judgments';
import type { JevRequest } from './questions';

export interface PoolJob {
  label: string;
  request: JevRequest;
  chars: number;
}
export interface PoolResult<R> {
  done: R[];
  unread: number;
  refused: { label: string; chars: number; message: string }[];
  long: { label: string; chars: number }[];
  stopped: boolean;
  failed: string | null;
  tokens: number;
}

/**
 * Asks each job, `concurrency` at once, as `judge()` did: a job refused as too long is sent once
 * more in long context (`askWithLong`) and named in `long`; a refusal (`isRefusal`) is named in
 * `refused` and passed over until more than `MAX_REFUSED`, which sets `stopped` and asks no more;
 * any other `JevError` stops new requests, waits for those in flight and sets `failed`; a reply
 * `read` cannot read (it throws `BadReply`) is counted in `unread`. `save(done)` is called every
 * `saveEvery` answers and once at the end; an unexpected error is rethrown after that last save.
 * `read` turns a reply into the result to keep.
 */
export async function askPool<J extends PoolJob, R>(o: {
  jobs: J[];
  ask: Ask;
  concurrency: number;
  read: (job: J, reply: JevReply, long: boolean) => R;
  save?: (done: R[]) => void;
  saveEvery: number;
}): Promise<PoolResult<R>> {
  const done: R[] = [];
  let unread = 0;
  let tokens = 0;
  let failed: string | null = null;
  let unexpected: unknown = null;
  const refused: PoolResult<R>['refused'] = [];
  const long: PoolResult<R>['long'] = [];
  let stopped = false;
  let next = 0;

  const one = async (job: J): Promise<void> => {
    try {
      const { reply, long: wasLong } = await askWithLong(o.ask, job.request);
      const used = reply?.usage?.input_tokens;
      if (typeof used === 'number' && Number.isFinite(used)) tokens += used;
      done.push(o.read(job, reply, wasLong));
      if (wasLong) long.push({ label: job.label, chars: job.chars });
      if (done.length % o.saveEvery === 0) o.save?.(done);
    } catch (e) {
      if (e instanceof BadReply) unread++;
      else if (isRefusal(e)) {
        refused.push({ label: job.label, chars: job.chars, message: e.message });
        if (refused.length > MAX_REFUSED) stopped = true;
      } else if (e instanceof JevError) failed ??= e.message;
      else unexpected ??= e;
    }
  };
  const worker = async (): Promise<void> => {
    while (failed === null && unexpected === null && !stopped && next < o.jobs.length)
      await one(o.jobs[next++]);
  };
  await Promise.all(Array.from({ length: Math.min(o.concurrency, o.jobs.length) }, worker));
  // What was answered is paid for: it is saved before an unexpected error leaves.
  o.save?.(done);
  if (unexpected !== null) throw unexpected;
  return { done, unread, refused, long, stopped, failed, tokens };
}
