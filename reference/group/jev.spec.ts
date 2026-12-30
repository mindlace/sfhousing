import { describe, expect, it } from 'vitest';
import { askWithLong, isRefusal, JEV_URL, JevError, jevAsk } from './jev';
import type { JevRequest } from './questions';

const KEY = 'test-key-not-real-0123456789';
const REQ: JevRequest = {
  model: 'jev-1.14.0',
  state: { earlier: { id: '2015-000453PRJ' }, later: { id: '201910073782' } },
  questions: { records_say: { type: 'noul', instructions: 'Do they say enough?' } }
};
const REPLY = {
  model: 'jev-1.14.0',
  answers: { records_say: { type: 'noul', noul: 0.9 } },
  usage: { input_tokens: 120, output_tokens: 3 }
};

interface Call {
  url: string;
  init: RequestInit;
}
type Step = Response | Error;

/** A fetch that records its calls and answers from a list, one step a call. */
function fakeFetch(steps: Step[]): { fetch: typeof fetch; calls: Call[] } {
  const calls: Call[] = [];
  const f = async (url: string | URL | Request, init?: RequestInit): Promise<Response> => {
    calls.push({ url: String(url), init: init ?? {} });
    const step = steps.shift();
    if (!step) throw new Error('fake fetch: no step left');
    if (step instanceof Error) throw step;
    return step;
  };
  return { fetch: f as typeof fetch, calls };
}
const json = (status: number, body: unknown, headers: Record<string, string> = {}): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers }
  });
const sleeper = () => {
  const waits: number[] = [];
  return { waits, sleep: async (ms: number) => void waits.push(ms) };
};

describe('jevAsk', () => {
  it('posts the model, the state and the questions with the generic client name', async () => {
    const { fetch, calls } = fakeFetch([json(200, REPLY)]);
    const ask = jevAsk({ key: KEY, fetch, sleep: sleeper().sleep });
    // A field beyond the three is never sent.
    const reply = await ask({ ...REQ, extra: 'reference/data' } as JevRequest);
    expect(reply).toEqual(REPLY);
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe(JEV_URL);
    expect(JEV_URL).toBe('https://api.typesafe.ai/v1/systemone');
    expect(calls[0].init.method).toBe('POST');
    const headers = calls[0].init.headers as Record<string, string>;
    expect(Object.keys(headers).sort()).toEqual(['authorization', 'content-type', 'user-agent']);
    expect(headers).toEqual({
      authorization: `Bearer ${KEY}`,
      'content-type': 'application/json',
      'user-agent': 'open-data-reader/1.0'
    });
    const body = JSON.parse(String(calls[0].init.body)) as Record<string, unknown>;
    expect(Object.keys(body).sort()).toEqual(['model', 'questions', 'state']);
    expect(body).toEqual({ model: REQ.model, state: REQ.state, questions: REQ.questions });
    expect(String(calls[0].url)).not.toContain('?');
  });

  it('waits as retry-after says on 429 and 529 and asks again, five times at most', async () => {
    const one = fakeFetch([
      json(429, { detail: 'slow down' }, { 'retry-after': '3' }),
      json(529, { detail: 'overloaded' }),
      new TypeError('fetch failed'),
      json(200, REPLY)
    ]);
    const s1 = sleeper();
    await expect(jevAsk({ key: KEY, fetch: one.fetch, sleep: s1.sleep })(REQ)).resolves.toEqual(
      REPLY
    );
    expect(one.calls).toHaveLength(4);
    expect(s1.waits).toEqual([3000, 2000, 4000]);

    const always = fakeFetch(Array.from({ length: 9 }, () => json(429, { detail: 'slow down' })));
    const s2 = sleeper();
    const err = await jevAsk({ key: KEY, fetch: always.fetch, sleep: s2.sleep })(REQ).catch(
      (e: unknown) => e
    );
    expect(err).toBeInstanceOf(JevError);
    expect((err as JevError).status).toBe(429);
    expect((err as JevError).message).toContain('slow down');
    expect(always.calls).toHaveLength(5);
    expect(s2.waits).toEqual([1000, 2000, 4000, 8000]);

    const down = fakeFetch(Array.from({ length: 9 }, () => new TypeError('fetch failed')));
    const s3 = sleeper();
    const net = await jevAsk({ key: KEY, fetch: down.fetch, sleep: s3.sleep })(REQ).catch(
      (e: unknown) => e
    );
    expect(net).toBeInstanceOf(JevError);
    expect((net as JevError).status).toBeNull();
    expect(down.calls).toHaveLength(5);
  });

  it('throws at once on 401 and 422 without asking again, and never puts the key in the message', async () => {
    for (const [status, body] of [
      [401, { detail: `Invalid API key ${KEY}` }],
      [
        422,
        {
          detail: [
            { loc: ['body', 'questions', 'relation'], msg: 'Field required', type: 'missing' }
          ]
        }
      ]
    ] as const) {
      const { fetch, calls } = fakeFetch([json(status, body), json(200, REPLY)]);
      const s = sleeper();
      const err = await jevAsk({ key: KEY, fetch, sleep: s.sleep })(REQ).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(JevError);
      const e = err as JevError;
      expect(e.status).toBe(status);
      expect(calls).toHaveLength(1);
      expect(s.waits).toEqual([]);
      expect(e.message).toContain(String(status));
      expect(e.message).not.toContain(KEY);
      expect(e.message).not.toContain('Bearer');
      expect(e.stack ?? '').not.toContain(KEY);
    }
    const { fetch } = fakeFetch([
      json(422, { detail: [{ loc: ['body'], msg: 'Field required' }] })
    ]);
    const e = (await jevAsk({ key: KEY, fetch, sleep: sleeper().sleep })(REQ).catch(
      (x: unknown) => x
    )) as JevError;
    expect(e.message).toContain('Field required');
    const { fetch: f401 } = fakeFetch([json(401, { detail: `Invalid API key ${KEY}` })]);
    const e401 = (await jevAsk({ key: KEY, fetch: f401, sleep: sleeper().sleep })(REQ).catch(
      (x: unknown) => x
    )) as JevError;
    expect(e401.message).toContain('Invalid API key');
  });

  it("prints no part of a request a refusal echoes: only the status, the detail's type and msg, or the body's length", async () => {
    const MARK = 'A PASSAGE MARKER';
    const refuse = async (res: Response) =>
      (await jevAsk({ key: KEY, fetch: fakeFetch([res]).fetch, sleep: sleeper().sleep })(REQ).catch(
        (x: unknown) => x
      )) as JevError;
    const listed = await refuse(
      json(422, {
        detail: [
          {
            type: 'string_too_long',
            loc: ['body', 'state', 'passage', MARK],
            msg: 'String should have at most 9 characters',
            input: `${MARK} ${'x'.repeat(500)}`,
            ctx: { echoed: MARK }
          }
        ]
      })
    );
    expect(listed.message).toContain('422');
    expect(listed.message).toContain('string_too_long');
    expect(listed.message).toContain('String should have at most 9 characters');
    expect(listed.message).not.toContain(MARK);
    const one = await refuse(json(400, { detail: { message: 'Too large', input: MARK } }));
    expect(one.message).toBe('Jev answered 400: Too large');
    // A short JSON body that names an input is still only its length.
    const echoed = await refuse(json(400, { input: MARK }));
    expect(echoed.message).toBe(
      `Jev answered 400: body of ${JSON.stringify({ input: MARK }).length} characters`
    );
    const nested = await refuse(json(400, { x: { loc: [MARK] } }));
    expect(nested.message).not.toContain(MARK);
    const raw = `<html>${MARK}${'y'.repeat(500)}</html>`;
    const html = await refuse(new Response(raw, { status: 502 }));
    expect(html.message).toBe(`Jev answered 502: body of ${raw.length} characters`);
    const text = await refuse(json(403, { detail: 'Forbidden' }));
    expect(text.message).toBe('Jev answered 403: Forbidden');
    const long = await refuse(json(422, { detail: [{ type: 't', msg: 'm'.repeat(400) }] }));
    expect(long.message.length).toBeLessThanOrEqual(300);
  });

  it("lets the service's own short answer through: a short plain body, and its top-level fields", async () => {
    const refuse = async (res: Response) =>
      (await jevAsk({ key: KEY, fetch: fakeFetch([res]).fetch, sleep: sleeper().sleep })(REQ).catch(
        (x: unknown) => x
      )) as JevError;
    const plain = 'Request exceeds the model context window limits';
    expect(plain).toHaveLength(47);
    const p = await refuse(new Response(plain, { status: 400 }));
    expect(p.message).toBe(`Jev answered 400: ${plain}`);
    const e = await refuse(json(400, { error: 'context_length_exceeded', input: 'MARK' }));
    expect(e.message).toBe('Jev answered 400: error: context_length_exceeded');
    const all = await refuse(
      json(400, { error: 'e', message: 'm', code: 'c', type: 't', detail: 'd', other: 'MARK' })
    );
    expect(all.message).toBe('Jev answered 400: d; error: e; message: m; code: c; type: t');
    const cut = await refuse(json(400, { error: 'z'.repeat(200) }));
    expect(cut.message).toBe(`Jev answered 400: error: ${'z'.repeat(120)}`);
    const marker = 'A MARKER IN A LONG BODY';
    const long = `${marker} ${'w'.repeat(500 - marker.length - 1)}`;
    expect(long).toHaveLength(500);
    const l = await refuse(new Response(long, { status: 400 }));
    expect(l.message).toBe('Jev answered 400: body of 500 characters');
  });

  it('stops on a 200 that is not JSON, saying so without the key', async () => {
    const { fetch, calls } = fakeFetch([new Response('<html>', { status: 200 })]);
    const err = await jevAsk({ key: KEY, fetch, sleep: sleeper().sleep })(REQ).catch(
      (e: unknown) => e
    );
    expect(err).toBeInstanceOf(JevError);
    expect((err as JevError).status).toBe(200);
    expect((err as JevError).message).not.toContain(KEY);
    expect(calls).toHaveLength(1);
  });

  it('asks again when the body cannot be read, like a network error, five times at most', async () => {
    /** A response whose headers came but whose body read fails. */
    const broken = (e: Error): Response =>
      ({
        status: 200,
        headers: new Headers(),
        text: () => Promise.reject(e)
      }) as unknown as Response;
    const timeout = (): Error =>
      new DOMException('The operation was aborted due to timeout', 'TimeoutError');
    const reset = (): Error => new TypeError('terminated');

    const one = fakeFetch([broken(reset()), broken(timeout()), json(200, REPLY)]);
    const s1 = sleeper();
    await expect(jevAsk({ key: KEY, fetch: one.fetch, sleep: s1.sleep })(REQ)).resolves.toEqual(
      REPLY
    );
    expect(one.calls).toHaveLength(3);
    expect(s1.waits).toEqual([1000, 2000]);

    for (const make of [reset, timeout]) {
      const all = fakeFetch(Array.from({ length: 9 }, () => broken(make())));
      const s = sleeper();
      const err = await jevAsk({ key: KEY, fetch: all.fetch, sleep: s.sleep })(REQ).catch(
        (e: unknown) => e
      );
      expect(err).toBeInstanceOf(JevError);
      const e = err as JevError;
      expect(e.status).toBeNull();
      expect(all.calls).toHaveLength(5);
      expect(s.waits).toEqual([1000, 2000, 4000, 8000]);
      expect(e.message).not.toContain(KEY);
      expect(e.message.toLowerCase()).not.toContain('authorization');
      expect(e.message).not.toContain('Bearer');
      expect(e.message).not.toContain('user-agent');
    }
  });
});

describe('an account with no credits', () => {
  it('is said in plain words, once and with no second try', async () => {
    let calls = 0;
    const ask = jevAsk({
      key: 'k',
      fetch: async () => {
        calls++;
        return new Response('{"detail":"add more"}', { status: 402 });
      }
    });
    await expect(ask({ model: 'm', state: '', questions: {} })).rejects.toThrow(
      "Jev's account has no credits: Jev answered 402: add more"
    );
    expect(calls).toBe(1);
  });
});

describe('isRefusal', () => {
  it('takes a 4xx but 429 as the one request refused, and nothing else', () => {
    expect(isRefusal(new JevError(400, 'x'))).toBe(true);
    expect(isRefusal(new JevError(422, 'x'))).toBe(true);
    expect(isRefusal(new JevError(429, 'x'))).toBe(false);
    // No credits: every request would be answered so.
    expect(isRefusal(new JevError(402, 'x'))).toBe(false);
    expect(isRefusal(new JevError(500, 'x'))).toBe(false);
    expect(isRefusal(new JevError(null, 'x'))).toBe(false);
    expect(isRefusal(new Error('x'))).toBe(false);
  });
});

describe('long context', () => {
  const header = (c: { init: RequestInit }): string | undefined =>
    (c.init.headers as Record<string, string>)['TypeSafe-Danger-Zone-Long-Context'];

  it('sends the long-context header only when asked to', async () => {
    const { fetch, calls } = fakeFetch([json(200, REPLY), json(200, REPLY)]);
    const ask = jevAsk({ key: KEY, fetch, sleep: sleeper().sleep });
    await ask(REQ);
    await ask(REQ, { long: true });
    expect(header(calls[0])).toBeUndefined();
    expect(header(calls[1])).toBe('true');
    // The same body either way.
    expect(calls[1].init.body).toBe(calls[0].init.body);
  });

  it('tells a refusal for size apart by a typed field, not by its message', async () => {
    const refuse = async (res: Response) =>
      (await jevAsk({ key: KEY, fetch: fakeFetch([res]).fetch, sleep: sleeper().sleep })(REQ).catch(
        (x: unknown) => x
      )) as JevError;
    const big = await refuse(json(400, { detail: { error_type: 'max_tokens_exceeded' } }));
    expect(big).toBeInstanceOf(JevError);
    expect(big.tooLong).toBe(true);
    expect(isRefusal(big)).toBe(true);
    const other = await refuse(json(400, { detail: { error_type: 'invalid_request' } }));
    expect(other.tooLong).toBe(false);
    const plain = await refuse(new Response('max_tokens_exceeded', { status: 400 }));
    expect(plain.tooLong).toBe(false);
    expect(new JevError(400, 'x').tooLong).toBe(false);
  });
});

describe('too long only on a 4xx', () => {
  const header = (c: { init: RequestInit }): string | undefined =>
    (c.init.headers as Record<string, string>)['TypeSafe-Danger-Zone-Long-Context'];
  const tooLongBody = { detail: { error_type: 'max_tokens_exceeded' } };

  it('does not take a 5xx or a 529 with the too-long body as too long, nor send it again long', async () => {
    const five = fakeFetch([json(500, tooLongBody)]);
    const ask5 = jevAsk({ key: KEY, fetch: five.fetch, sleep: sleeper().sleep });
    const e5 = (await askWithLong(ask5, REQ).catch((x: unknown) => x)) as JevError;
    expect(e5).toBeInstanceOf(JevError);
    expect(e5.status).toBe(500);
    expect(e5.tooLong).toBe(false);
    expect(isRefusal(e5)).toBe(false);
    expect(five.calls).toHaveLength(1);
    expect(five.calls.map(header)).toEqual([undefined]);

    // 529 is tried again as the service's overload, five times, never with the header.
    const busy = fakeFetch(Array.from({ length: 5 }, () => json(529, tooLongBody)));
    const ask529 = jevAsk({ key: KEY, fetch: busy.fetch, sleep: sleeper().sleep });
    const e529 = (await askWithLong(ask529, REQ).catch((x: unknown) => x)) as JevError;
    expect(e529.status).toBe(529);
    expect(e529.tooLong).toBe(false);
    expect(isRefusal(e529)).toBe(false);
    expect(busy.calls).toHaveLength(5);
    expect(busy.calls.every((c) => header(c) === undefined)).toBe(true);

    // The same body on a 400 is too long and is sent again with the header.
    const four = fakeFetch([json(400, tooLongBody), json(200, REPLY)]);
    const ask4 = jevAsk({ key: KEY, fetch: four.fetch, sleep: sleeper().sleep });
    const got = await askWithLong(ask4, REQ);
    expect(got.long).toBe(true);
    expect(four.calls.map(header)).toEqual([undefined, 'true']);
  });
});
