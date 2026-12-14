import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import type { HttpResponse } from '../../pipeline/lib/http';
import { canonicalJson } from '../../pipeline/lib/lock';
import { CannotRun } from '../lib/cannot-run';
import type { DerivedItem, Subject } from '../lib/claim';
import { USER_AGENT, type Fetcher } from '../lib/http';
import { repoRoot } from '../test/fixture';
import {
  checkItem,
  checkRequestHash,
  cityRowsDocument,
  currentCheck,
  fetchDocument,
  findingsCommand,
  FINDINGS_DIR,
  findingHash,
  findingRulings,
  importMultiphase,
  importWorked,
  madeForNow,
  passageHash,
  pdftotextOnPath,
  plainText,
  planChecks,
  readChecks,
  readFindings,
  readPassage,
  rulings,
  runChecks,
  supportRequest,
  textCheck,
  writeChecks,
  type CheckState,
  type Finding
} from './findings';
import { claim, kase, linkClaim, lot, permit } from './fixture';
import { MAX_REQUEST_CHARS, type Ask, type JevReply } from './jev';
import type { Policy } from './policy';
import { readQuestions, type JevRequest } from './questions';
import { recordView } from './state';
import { writeRepo } from './test-repo';
import { buildIndex, thingKey } from './things';
import type { Doc, WorkedCase } from './worked';

const dirs: string[] = [];
const temp = (): string => {
  const d = mkdtempSync(join(tmpdir(), 'findings-'));
  dirs.push(d);
  return d;
};
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

const Q = readQuestions(repoRoot);
const DAY = '2026-12-12';
const policy: Policy = {
  version: 2,
  recordsSay: 0.3,
  same: { relation: 0.8, sameWork: 0.5 },
  part: { relation: 0.9, sameWork: 0.5 },
  resumed: { relation: 0.9, sameBuilding: 0.75 },
  replaced: { relation: 0.7, sameBuilding: 0.25 },
  unrelated: { relation: 0.7 },
  refiling: 0.7,
  supports: 0.7,
  ownerNeedsSupport: false
};

const C1: Subject = { type: 'case', id: '2015-000453PRJ' };
const P1: Subject = { type: 'permit', id: '201910073782' };
const P2: Subject = { type: 'permit', id: '202001010001' };
const sha = (b: Buffer | string): string => createHash('sha256').update(b).digest('hex');

const DOC_BYTES = Buffer.from(
  '<html><head><style>p { color: red }</style><script>var x = "<p>no</p>";</script></head>' +
    '<body><p>the Project  would\nreplace the &ldquo;2006&rdquo; approval</p></body></html>'
);
const doc = (o: Partial<Doc> = {}): Doc => ({
  title: 'Motion 12345',
  publisher: 'San Francisco Planning',
  url: 'https://sfplanning.example/motion-12345.pdf',
  retrieved: DAY,
  sha256: sha(DOC_BYTES),
  text: null,
  ...o
});
const finding = (o: Partial<Finding> = {}): Finding => ({
  id: 'pass-1-a-1',
  kind: 'finding',
  records: [C1, P1],
  relation: 'same',
  document: doc(),
  quote: 'The project would replace the "2006" approval',
  by: 'agent',
  case: 'case:2015-000453PRJ',
  ...o
});

function writeFindings(root: string, rel: string, body: unknown): void {
  const path = join(root, FINDINGS_DIR, rel);
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, typeof body === 'string' ? body : JSON.stringify(body, null, 2));
}

const held = (...keys: string[]) => {
  const set = new Set(keys);
  return (k: string) => set.has(k);
};
const ALL = held('case:2015-000453PRJ', 'permit:201910073782', 'permit:202001010001');

const checksOf = (items: DerivedItem[]): Map<string, DerivedItem> =>
  new Map(items.map((i) => [i.id.slice('check#'.length), i]));
/** What a check must have been made for now: the supports version and a request per finding. */
const NOW = {
  supportsVersion: Q.supportsVersion,
  requestOf: (f: Finding): string => sha(`request ${findingHash(f)}`)
};

describe('readFindings', () => {
  it('refuses a finding with no document, and one with no quoted line, and reads the rest', () => {
    const root = temp();
    const noDoc = finding({ id: 'pass-1-a-2' }) as unknown as Record<string, unknown>;
    delete noDoc.document;
    const noQuote = finding({ id: 'pass-1-a-3' }) as unknown as Record<string, unknown>;
    delete noQuote.quote;
    writeFindings(root, 'pass-1/a.json', { entries: [finding(), noDoc, noQuote] });
    const { findings, searches, refused } = readFindings(root);
    expect(refused.map((r) => r.why)).toEqual(['no document', 'no quoted line']);
    expect(refused.map((r) => [r.file, r.id])).toEqual([
      ['reference/findings/pass-1/a.json', 'pass-1-a-2'],
      ['reference/findings/pass-1/a.json', 'pass-1-a-3']
    ]);
    expect(findings).toHaveLength(1);
    expect(findings[0]).toEqual(finding());
    expect(searches).toEqual([]);
  });

  it('refuses a hand-written ruling with no hash, and takes one with a document', () => {
    const root = temp();
    const noHash = finding({ id: 'owner-1', by: 'owner', document: doc({ sha256: null }) });
    const withDoc = finding({ id: 'owner-2', by: 'owner' });
    const multiphase = finding({ id: 'mp-1', by: 'multiphase', document: doc({ sha256: null }) });
    writeFindings(root, 'owner.json', { entries: [noHash, withDoc, multiphase] });
    const { findings, refused } = readFindings(root);
    expect(refused).toEqual([
      { file: 'reference/findings/owner.json', id: 'owner-1', why: 'the document has no hash' }
    ]);
    expect(findings.map((f) => f.id)).toEqual(['mp-1', 'owner-2']);
  });

  it('refuses two entries with one id', () => {
    const root = temp();
    writeFindings(root, 'a.json', { entries: [finding({ id: 'dup' })] });
    writeFindings(root, 'deep/b.json', {
      entries: [
        finding({ id: 'dup' }),
        {
          id: 'search-1',
          kind: 'search',
          records: [C1],
          looked: ['sfplanning.org'],
          asked: ['2015-000453PRJ motion'],
          day: DAY,
          by: 'agent',
          case: null
        }
      ]
    });
    const { findings, searches, refused } = readFindings(root);
    expect(findings).toEqual([]);
    expect(searches.map((s) => s.id)).toEqual(['search-1']);
    expect(refused).toEqual([
      { file: 'reference/findings/a.json', id: 'dup', why: 'the id is used twice' },
      { file: 'reference/findings/deep/b.json', id: 'dup', why: 'the id is used twice' }
    ]);
  });

  it('refuses a bad id, one record, a record twice, a long quote and a search with nowhere looked', () => {
    const root = temp();
    writeFindings(root, 'a.json', {
      entries: [
        finding({ id: 'Bad_Id' }),
        finding({ id: 'one', records: [C1] }),
        finding({ id: 'twice', records: [P1, { type: 'permit', id: '201910073782' }] }),
        finding({ id: 'long', quote: 'x'.repeat(301) }),
        finding({ id: 'ftp', document: doc({ url: 'ftp://example.org/a' }) }),
        {
          id: 's',
          kind: 'search',
          records: [C1],
          looked: [],
          asked: ['q'],
          day: DAY,
          by: 'agent',
          case: null
        }
      ]
    });
    const { findings, refused } = readFindings(root);
    expect(findings).toEqual([]);
    expect(refused.map((r) => r.id)).toEqual(['Bad_Id', 'one', 'twice', 'long', 'ftp', 's']);
  });

  it('refuses a finding of replaced, resumed or unrelated with more than two records', () => {
    const root = temp();
    const three = [C1, P1, P2];
    writeFindings(root, 'a.json', {
      entries: [
        finding({ id: 'replaced-3', relation: 'replaced', records: three }),
        finding({ id: 'resumed-3', relation: 'resumed', records: three }),
        finding({ id: 'unrelated-3', relation: 'unrelated', records: three }),
        finding({ id: 'replaced-2', relation: 'replaced' }),
        finding({ id: 'part-3', relation: 'part', records: three }),
        finding({ id: 'same-3', relation: 'same', records: three })
      ]
    });
    const { findings, refused } = readFindings(root);
    expect(refused.map((r) => r.id)).toEqual(['replaced-3', 'resumed-3', 'unrelated-3']);
    for (const r of refused) expect(r.why).toMatch(/two records/);
    expect(findings.map((f) => f.id)).toEqual(['part-3', 'replaced-2', 'same-3']);
  });

  it('cannot run on a file that is not JSON; reads nothing when the folder is absent', () => {
    expect(readFindings(temp())).toEqual({ findings: [], searches: [], refused: [] });
    const root = temp();
    writeFindings(root, 'a.json', '{ not json');
    expect(() => readFindings(root)).toThrow(CannotRun);
  });

  it('reads every committed findings file in the form', () => {
    expect(readFindings(repoRoot).refused).toEqual([]);
  });
});

describe('the text check', () => {
  it('finds a quoted line across line breaks, tags and curly quotes', () => {
    const bytes = Buffer.from('<p>the Project  would\nreplace the &ldquo;2006&rdquo; approval</p>');
    const f = finding({ document: doc({ sha256: sha(bytes) }) });
    expect(textCheck(f, (h) => (h === sha(bytes) ? bytes : null))).toBe('found');
    // Scripts and styles are not text.
    expect(plainText(DOC_BYTES)).not.toContain('color');
    expect(plainText(DOC_BYTES)).not.toContain('var x');
    expect(
      plainText(Buffer.from('a &amp; b &lt;c&gt; &quot;d&quot; &#39;e&#39;&nbsp;&#8212;&#x41;'))
    ).toBe('a & b <c> "d" \'e\' —A');
  });

  it('does not find a line the document does not hold; has no bytes for a PDF with no text', () => {
    const f = finding({ quote: 'the project was withdrawn' });
    expect(textCheck(f, () => DOC_BYTES)).toBe('not-found');
    const pdf = Buffer.from('%PDF-1.7 binary');
    expect(plainText(pdf)).toBeNull();
    expect(textCheck(finding(), () => pdf)).toBe('no-bytes');
    expect(textCheck(finding(), () => null)).toBe('no-bytes');
    expect(textCheck(finding({ document: doc({ sha256: null }) }), () => DOC_BYTES)).toBe(
      'no-bytes'
    );
    // A PDF's stored text is read in its place.
    const text = Buffer.from('The project would replace the “2006” approval.');
    const withText = finding({ document: doc({ sha256: sha(pdf), text: sha(text) }) });
    const bytesOf = (h: string) => (h === sha(pdf) ? pdf : h === sha(text) ? text : null);
    expect(textCheck(withText, bytesOf)).toBe('found');
  });

  const page = (html: string) => {
    const bytes = Buffer.from(`<html><body>${html}</body></html>`);
    return (quote: string) =>
      textCheck(finding({ quote, document: doc({ sha256: sha(bytes) }) }), (h) =>
        h === sha(bytes) ? bytes : null
      );
  };

  it('finds a line with a link before a comma', () => {
    const check = page('<p>along the <a href="/x">boulevard</a>, the project would rise</p>');
    expect(check('along the boulevard, the project would rise')).toBe('found');
  });

  it('finds a line with a tag inside a word', () => {
    const check = page('<p>homes on the 1<sup>st</sup> floor</p>');
    expect(check('homes on the 1st floor')).toBe('found');
  });

  it('still finds a line found before, and still does not find one the page does not hold', () => {
    const check = page('<p>the Project  would\nreplace the &ldquo;2006&rdquo; approval</p>');
    expect(check('The project would replace the "2006" approval')).toBe('found');
    expect(check('the project would replace the 2007 approval')).toBe('not-found');
    expect(check('the approval would replace the project')).toBe('not-found');
  });
});

describe('findingHash and checkItem', () => {
  it('hashes what the finding says, not who wrote it or where it was filed', () => {
    const h = findingHash(finding());
    expect(h).toMatch(/^[0-9a-f]{64}$/);
    expect(findingHash(finding({ by: 'owner', case: null, id: 'other' }))).toBe(h);
    expect(findingHash(finding({ quote: 'the project would replace' }))).not.toBe(h);
    expect(findingHash(finding({ relation: 'part' }))).not.toBe(h);
    expect(findingHash(finding({ document: doc({ url: 'https://example.org/b' }) }))).not.toBe(h);
  });

  it('records the check as a judgment of the finding', () => {
    const f = finding();
    const item = checkItem({ finding: f, text: 'found', supports: 0.9, q: Q, day: DAY });
    expect(item).toEqual({
      id: 'check#pass-1-a-1',
      origin: 'derived',
      about: C1,
      event: 'judgment',
      when: { day: DAY },
      rawWhen: null,
      implausible: null,
      figures: { supports: 0.9 },
      values: { finding: findingHash(f), text: 'found', model: Q.model },
      link: P1,
      rule: { id: 'check/finding', version: Q.supportsVersion },
      from: ['finding#pass-1-a-1']
    });
    // The request it was made for is kept with it.
    const withRequest = checkItem({
      finding: f,
      text: 'found',
      supports: 0.9,
      q: Q,
      day: DAY,
      request: 'b'.repeat(64)
    });
    expect(withRequest.values).toEqual({
      finding: findingHash(f),
      text: 'found',
      model: Q.model,
      request: 'b'.repeat(64)
    });
    expect(
      checkItem({ finding: f, text: 'not-found', supports: null, q: Q, day: DAY }).figures
    ).toEqual({});
  });

  it('writes the checks and reads them back by finding id', () => {
    const dataDir = temp();
    expect(readChecks(dataDir).size).toBe(0);
    const a = checkItem({ finding: finding(), text: 'found', supports: 0.9, q: Q, day: DAY });
    const b = checkItem({
      finding: finding({ id: 'pass-1-a-2' }),
      text: 'not-found',
      supports: null,
      q: Q,
      day: DAY
    });
    writeChecks(dataDir, [b, a]);
    expect(existsSync(join(dataDir, 'checks', 'all.ndjson.br'))).toBe(true);
    expect(existsSync(join(dataDir, 'checks', 'manifest.json'))).toBe(true);
    const back = readChecks(dataDir);
    expect([...back.keys()]).toEqual(['pass-1-a-1', 'pass-1-a-2']);
    expect(back.get('pass-1-a-1')).toEqual(a);
  });
});

describe('rulings', () => {
  const passed = (f: Finding, supports: number | null = 0.9) =>
    checkItem({ finding: f, text: 'found', supports, q: Q, day: DAY, request: NOW.requestOf(f) });

  it('gives a finding whose line is not in its document the standing text-not-found; it rules nothing', () => {
    const f = finding();
    const checks = checksOf([
      checkItem({ finding: f, text: 'not-found', supports: null, q: Q, day: DAY })
    ]);
    const r = rulings([f], checks, ALL, policy, NOW);
    expect(r.rulings).toEqual([]);
    expect(r.standings.map((s) => s.status)).toEqual(['text-not-found']);
  });

  it('lets a finding that passes both checks rule each pair of its records', () => {
    const f = finding({ records: [C1, P1, P2], relation: 'part' });
    const r = rulings([f], checksOf([passed(f)]), ALL, policy, NOW);
    expect(r.standings).toEqual([
      { finding: 'pass-1-a-1', status: 'counts', note: expect.any(String) }
    ]);
    expect(r.rulings).toEqual([
      { a: 'case:2015-000453PRJ', b: 'permit:201910073782', relation: 'part', finding: f.id },
      { a: 'case:2015-000453PRJ', b: 'permit:202001010001', relation: 'part', finding: f.id },
      { a: 'permit:201910073782', b: 'permit:202001010001', relation: 'part', finding: f.id }
    ]);
  });

  it("does not ask an owner's ruling for support, and does ask an agent's", () => {
    const owner = finding({ id: 'owner-1', by: 'owner' });
    const agent = finding({ id: 'agent-1', by: 'agent', records: [C1, P2] });
    const checks = checksOf([passed(owner, null), passed(agent, null)]);
    const r = rulings([owner, agent], checks, ALL, policy, NOW);
    expect(r.standings.map((s) => [s.finding, s.status])).toEqual([
      ['agent-1', 'not-supported'],
      ['owner-1', 'counts']
    ]);
    expect(r.rulings.map((x) => x.finding)).toEqual(['owner-1']);
    // With ownerNeedsSupport the owner's ruling needs it too; below the floor is not supported.
    const strict = rulings([owner], checks, ALL, { ...policy, ownerNeedsSupport: true }, NOW);
    expect(strict.standings.map((s) => s.status)).toEqual(['not-supported']);
    const low = rulings([agent], checksOf([passed(agent, 0.69)]), ALL, policy, NOW);
    expect(low.standings.map((s) => s.status)).toEqual(['not-supported']);
  });

  it('lets neither of two findings that disagree decide', () => {
    const f1 = finding({ id: 'f1', relation: 'resumed' });
    const f2 = finding({ id: 'f2', relation: 'replaced', records: [C1, P1, P2] });
    const r = rulings([f2, f1], checksOf([passed(f1), passed(f2)]), ALL, policy, NOW);
    expect(r.rulings).toEqual([]);
    expect(r.standings.map((s) => s.status)).toEqual(['conflict', 'conflict']);
  });

  it('rules a pair once, by the smallest id, when findings agree', () => {
    const f1 = finding({ id: 'b-1' });
    const f2 = finding({ id: 'a-1' });
    const r = rulings([f1, f2], checksOf([passed(f1), passed(f2)]), ALL, policy, NOW);
    expect(r.rulings).toEqual([
      { a: 'case:2015-000453PRJ', b: 'permit:201910073782', relation: 'same', finding: 'a-1' }
    ]);
    expect(r.standings.map((s) => s.status)).toEqual(['counts', 'counts']);
  });

  it('lists a finding about a record the evidence does not hold, and rules nothing from it', () => {
    const f = finding();
    const r = rulings([f], checksOf([passed(f)]), held('case:2015-000453PRJ'), policy, NOW);
    expect(r.rulings).toEqual([]);
    expect(r.standings).toEqual([
      {
        finding: f.id,
        status: 'unknown-record',
        note: expect.stringContaining('permit:201910073782')
      }
    ]);
  });

  it('holds a finding unchecked when it has no check, or its check is of another form of it', () => {
    const f = finding();
    const stale = passed(finding({ quote: 'the project would replace' }));
    expect(rulings([f], new Map(), ALL, policy, NOW).standings[0].status).toBe('unchecked');
    expect(rulings([f], checksOf([stale]), ALL, policy, NOW).standings[0].status).toBe('unchecked');
  });

  it("lets no owner's, agent's or worked finding rule when its document's bytes were not at hand", () => {
    const bare = (f: Finding, supports: number | null) =>
      checkItem({ finding: f, text: 'no-bytes', supports, q: Q, day: DAY });
    const owner = finding({ id: 'owner-1', by: 'owner' });
    const agent = finding({ id: 'agent-1', by: 'agent', records: [C1, P2] });
    const worked = finding({ id: 'worked-1', by: 'worked', records: [P1, P2] });
    const r = rulings(
      [owner, agent, worked],
      checksOf([bare(owner, null), bare(agent, 0.9), bare(worked, 0.9)]),
      ALL,
      policy,
      NOW
    );
    expect(r.rulings).toEqual([]);
    expect(r.standings.map((s) => [s.finding, s.status])).toEqual([
      ['agent-1', 'unchecked'],
      ['owner-1', 'unchecked'],
      ['worked-1', 'unchecked']
    ]);
    const noCheck = rulings([owner], new Map(), ALL, policy, NOW).standings[0].note;
    for (const s of r.standings) {
      expect(s.note).toMatch(/bytes/);
      expect(s.note).not.toBe(noCheck);
    }
  });

  it('never lets a phased note count on supports, however high; a found line still counts', () => {
    const mp = finding({ id: 'mp-1', by: 'multiphase', document: doc({ sha256: null }) });
    const low = finding({
      id: 'mp-2',
      by: 'multiphase',
      records: [C1, P2],
      document: doc({ sha256: null })
    });
    const agent = finding({ id: 'agent-1', by: 'agent', records: [C1, P2] });
    const note = (f: Finding, supports: number) =>
      checkItem({
        finding: f,
        text: 'no-bytes',
        supports,
        q: Q,
        day: DAY,
        request: NOW.requestOf(f)
      });
    const r = rulings(
      [mp, low, agent],
      checksOf([note(mp, 0.95), note(low, 0.3), passed(agent, 0.95)]),
      ALL,
      policy,
      NOW
    );
    expect(r.standings).toEqual([
      { finding: 'agent-1', status: 'counts', note: 'same, 1 pair' },
      {
        finding: 'mp-1',
        status: 'not-supported',
        note: 'a note about a document, with no bytes to check: it does not count'
      },
      { finding: 'mp-2', status: 'not-supported', note: 'supports 0.3 below 0.7' }
    ]);
    // Its relation joins nothing: only the finding with its line found rules.
    expect(r.rulings.map((x) => x.finding)).toEqual(['agent-1']);
  });

  it("prints a phased note's reason in findings list", async () => {
    const root = temp();
    const claims = [
      claim('datasf-planning-projects', kase('2015-000453PRJ'), 'filed', {
        values: { description: 'New building with 40 homes' }
      }),
      claim('datasf-permits-newcon', permit('201910073782'), 'filed', {
        values: { description: 'Erect a building' }
      })
    ];
    const dataDir = writeRepo(root, claims);
    const mp = finding({
      id: 'multiphase-a-1',
      by: 'multiphase',
      case: null,
      document: doc({ sha256: null })
    });
    writeFindings(root, 'multiphase.json', { entries: [mp] });
    const index = buildIndex(claims, new Map());
    writeChecks(dataDir, [
      checkItem({
        finding: mp,
        text: 'no-bytes',
        supports: 0.95,
        q: Q,
        day: DAY,
        request: checkRequestHash(mp, index, Q),
        passage: 'none'
      })
    ]);
    const out: string[] = [];
    const code = await findingsCommand({
      repoRoot: root,
      dataDir,
      rawDir: join(root, 'raw'),
      args: ['list'],
      http: { get: async () => ({ status: 500, body: new Uint8Array() }) } as unknown as Fetcher,
      out: (l) => void out.push(l),
      err: () => {}
    });
    expect(code).toBe(0);
    expect(out[0]).toBe(
      'multiphase-a-1 not-supported a note about a document, with no bytes to check: it does not count'
    );
  });

  it('holds a finding unchecked when its check was made under another supports version', () => {
    const f = finding();
    const older = checkItem({
      finding: f,
      text: 'found',
      supports: 0.9,
      q: { ...Q, supportsVersion: Q.supportsVersion - 1 },
      day: DAY,
      request: NOW.requestOf(f)
    });
    const r = rulings([f], checksOf([older]), ALL, policy, NOW);
    expect(r.rulings).toEqual([]);
    expect(r.standings.map((s) => s.status)).toEqual(['unchecked']);
  });

  it('holds a finding unchecked when its check was made for another request', () => {
    const f = finding();
    const other = checkItem({
      finding: f,
      text: 'found',
      supports: 0.9,
      q: Q,
      day: DAY,
      request: 'c'.repeat(64)
    });
    const r = rulings([f], checksOf([other]), ALL, policy, NOW);
    expect(r.rulings).toEqual([]);
    expect(r.standings.map((s) => s.status)).toEqual(['unchecked']);
  });

  it("lets an owner's finding count on its text check alone, whatever version or request its check had", () => {
    const owner = finding({ id: 'owner-1', by: 'owner' });
    const older = checkItem({
      finding: owner,
      text: 'found',
      supports: null,
      q: { ...Q, supportsVersion: Q.supportsVersion - 1 },
      day: DAY,
      request: 'c'.repeat(64)
    });
    const r = rulings([owner], checksOf([older]), ALL, policy, NOW);
    expect(r.standings.map((s) => s.status)).toEqual(['counts']);
    expect(r.rulings.map((x) => x.finding)).toEqual(['owner-1']);
    // When the policy asks support of the owner too, the version and the request apply to it.
    const strict = rulings(
      [owner],
      checksOf([older]),
      ALL,
      { ...policy, ownerNeedsSupport: true },
      NOW
    );
    expect(strict.standings.map((s) => s.status)).toEqual(['unchecked']);
  });
});

describe('supportRequest', () => {
  const index = buildIndex(
    [
      claim('datasf-planning-projects', kase('2015-000453PRJ'), 'filed', {
        day: '2015-03-01',
        values: { description: 'New building with 40 homes', address: '1 Example St' }
      }),
      linkClaim('datasf-planning-projects', kase('2015-000453PRJ'), lot('0001001'), 'blklot'),
      linkClaim('datasf-planning-projects', kase('2015-000453PRJ'), lot('0001002'), 'blklot'),
      claim('datasf-permits-newcon', permit('201910073782'), 'filed', {
        day: '2019-10-07',
        values: { description: 'Erect a building', streetNumber: '1', streetName: 'Example' }
      }),
      linkClaim('datasf-permits-newcon', permit('201910073782'), lot('0001001'), 'blklot')
    ],
    new Map()
  );
  const f = finding({ case: 'pass-1-case-w-0042' });
  const bytesOf = (h: string) => (h === sha(DOC_BYTES) ? DOC_BYTES : null);

  it("shows each record as a pair's side is shown, the sites they share, and the document's address and day", () => {
    const req = supportRequest(f, index, Q, null);
    expect(req.model).toBe(Q.model);
    expect(req.questions).toEqual({ supports: Q.questions.supports });
    expect(req.state.records).toEqual([
      recordView(index.things.get('case:2015-000453PRJ')!),
      recordView(index.things.get('permit:201910073782')!)
    ]);
    expect(req.state.document).toEqual({
      title: f.document.title,
      publisher: f.document.publisher,
      url: f.document.url,
      retrieved: f.document.retrieved
    });
    expect(req.state.shared_sites).toEqual(['0001001']);
    expect(req.state.passage).toBeNull();
    const relation = Q.questions.relation;
    if (relation.type !== 'choice') throw new Error('relation is a choice');
    expect(req.state.claimed).toBe('same');
    expect(req.state.meaning).toBe(relation.criteria.same);
    expect(Object.keys(req.state).sort()).toEqual([
      'claimed',
      'document',
      'meaning',
      'passage',
      'quote',
      'records',
      'shared_sites'
    ]);
    // Who wrote the finding, where it was filed and the document's hashes are not sent.
    const text = JSON.stringify(req);
    expect(text).not.toContain(f.document.sha256!);
    expect(text).not.toContain('agent');
    expect(text).not.toContain(f.case!);
    expect(text).not.toContain(f.id);
  });

  it('fails when a record of the finding is not held', () => {
    const missing = finding({ records: [C1, P2] });
    expect(() => supportRequest(missing, index, Q, null)).toThrow(/permit:202001010001/);
    expect(() => supportRequest(missing, index, Q, null)).not.toThrow(CannotRun);
  });

  it('carries the passage when the text is at hand, and none when it is not', () => {
    expect(readPassage(f, () => null)).toEqual({ bytes: false });
    expect(readPassage(finding({ document: doc({ sha256: null }) }), bytesOf)).toEqual({
      bytes: false
    });
    const read = readPassage(f, bytesOf);
    expect(read.bytes).toBe(true);
    const passage = read.bytes ? read.passage : null;
    expect(passage).not.toBeNull();
    expect(passage!.join(' ')).toContain('would');
    expect(supportRequest(f, index, Q, passage).state.passage).toEqual(passage);
    // A line the document does not hold has no passage; nor has a PDF with no text.
    expect(readPassage(finding({ quote: 'nothing of the kind' }), bytesOf)).toEqual({
      bytes: true,
      passage: null
    });
    const pdf = Buffer.from('%PDF-1.7 ...');
    expect(readPassage(finding({ document: doc({ sha256: sha(pdf) }) }), () => pdf)).toEqual({
      bytes: true,
      passage: null
    });
  });

  it("reads a PDF's passage from its text file", () => {
    const pdf = Buffer.from('%PDF-1.7 ...');
    const text = Buffer.from('Motion 12345\n\nThe project would replace the "2006" approval.');
    const g = finding({ document: doc({ sha256: sha(pdf), text: sha(text) }) });
    const read = readPassage(g, (h) => (h === sha(pdf) ? pdf : h === sha(text) ? text : null));
    expect(read).toEqual({ bytes: true, passage: [text.toString('utf8')] });
  });

  it('hashes the request without the passage, and the passage apart', () => {
    const h = checkRequestHash(f, index, Q);
    expect(h).toMatch(/^[0-9a-f]{64}$/);
    const bare = supportRequest(f, index, Q, null);
    expect(h).toBe(
      sha(canonicalJson({ model: Q.model, supports: Q.supportsVersion, state: bare.state }))
    );
    expect(checkRequestHash(f, index, { ...Q, supportsVersion: Q.supportsVersion + 1 })).not.toBe(
      h
    );
    // The same whatever the passage the request carries.
    expect(supportRequest(f, index, Q, ['a']).state.passage).toEqual(['a']);
    expect(checkRequestHash(f, index, Q)).toBe(h);
    expect(passageHash(['a'])).toMatch(/^[0-9a-f]{64}$/);
    expect(passageHash(['a'])).toBe(sha(canonicalJson(['a'])));
    expect(passageHash(['a'])).not.toBe(passageHash(['b']));
    expect(passageHash(null)).toBe('none');
  });

  it('commits no text of the passage in a check', () => {
    const item = checkItem({
      finding: f,
      text: 'found',
      supports: 0.8,
      q: Q,
      day: DAY,
      request: 'r',
      passage: passageHash(['A NEWS PARAGRAPH'])
    });
    expect(Object.keys(item.values).sort()).toEqual([
      'finding',
      'model',
      'passage',
      'request',
      'text'
    ]);
    expect(item.values.passage).toBe(passageHash(['A NEWS PARAGRAPH']));
    expect(JSON.stringify(item)).not.toContain('A NEWS PARAGRAPH');
  });

  const sendAll = async (g: Finding, bytes: (h: string) => Buffer | null) => {
    const p = planChecks({ findings: [g], checks: new Map(), index, q: Q, bytesOf: bytes });
    const sent: JevRequest[] = [];
    const ask: Ask = async (req) => {
      sent.push(req);
      return {
        model: req.model,
        answers: { supports: { type: 'noul', noul: 0.8 } },
        usage: { input_tokens: 10 }
      } as JevReply;
    };
    const r = await runChecks({ plan: p, index, ask, q: Q, today: DAY });
    return { plan: p, sent, items: r.items };
  };

  it("sends no passage of a row of the City's data: nothing about a person reaches Jev", async () => {
    const row = Buffer.from(
      JSON.stringify([
        {
          record_id: '2015-000453PRJ',
          applicant: 'Pat Applicantname',
          applicant_org: 'Applicant Org Name LLC',
          assigned_to_planner: 'Robin Plannername',
          plan_checked_by: 'Sam Checkername',
          contact_email: 'someone@example.com',
          building_permits: '201910073782',
          description: 'New building with 40 homes'
        }
      ])
    );
    const g = finding({
      document: doc({
        title: 'Planning record 2015-000453PRJ',
        publisher: 'DataSF',
        url: 'https://data.sfgov.org/resource/qvu5-m3a2.json?record_id=2015-000453PRJ',
        sha256: sha(row)
      }),
      quote: '"building_permits":"201910073782"'
    });
    const bytes = (h: string) => (h === sha(row) ? row : null);
    expect(textCheck(g, bytes)).toBe('found');
    expect(readPassage(g, bytes)).toEqual({ bytes: true, passage: null });
    const { plan, sent, items } = await sendAll(g, bytes);
    expect(plan.todo.map((t) => [t.text, t.passage])).toEqual([['found', null]]);
    expect(sent).toHaveLength(1);
    const text = JSON.stringify(sent);
    for (const v of [
      'Applicantname',
      'Applicant Org Name',
      'Plannername',
      'Checkername',
      'someone@example.com'
    ])
      expect(text).not.toContain(v);
    expect(items[0].values.passage).toBe('none');
    // A check made with no passage is kept as it is: the passage now is none too.
    const again = planChecks({
      findings: [g],
      checks: checksOf(items),
      index,
      q: Q,
      bytesOf: bytes
    });
    expect([again.todo.length, again.had]).toEqual([0, 1]);
  });

  it("takes a document as the City's rows by its exact hostname", () => {
    expect(cityRowsDocument('https://data.sfgov.org/resource/i98e-djp9.json')).toBe(true);
    expect(cityRowsDocument('https://DATA.SFGOV.ORG/d/x')).toBe(true);
    expect(cityRowsDocument('https://data.sfgov.org.example/x')).toBe(false);
    expect(cityRowsDocument('https://sfplanning.org/data.sfgov.org')).toBe(false);
    expect(cityRowsDocument('not an address')).toBe(false);
  });

  it("redacts e-mail addresses and telephone numbers in a prose document's passage, and hashes what it sends", async () => {
    const page = Buffer.from(
      '<html><body><h1>Staff report</h1><p>Staff contact: Jo Example, jo.example@sfgov.example,' +
        ' (415) 555-0123.</p><p>The project would replace the "2006" approval.</p>' +
        '<p>Call 415-555-0199 with questions.</p></body></html>'
    );
    const g = finding({ document: doc({ sha256: sha(page) }) });
    const bytes = (h: string) => (h === sha(page) ? page : null);
    const read = readPassage(g, bytes);
    expect(read.bytes).toBe(true);
    const passage = read.bytes ? read.passage : null;
    expect(passage).not.toBeNull();
    const joined = passage!.join('\n');
    expect(joined).toContain('would replace the "2006" approval');
    expect(joined).toContain('[email]');
    expect(joined).toContain('[phone]');
    const { sent, items } = await sendAll(g, bytes);
    const text = JSON.stringify(sent);
    for (const v of ['jo.example@sfgov.example', '555-0123', '555-0199'])
      expect(text).not.toContain(v);
    expect((sent[0].state as CheckState).passage).toEqual(passage);
    expect(items[0].values.passage).toBe(sha(canonicalJson(passage)));
  });

  it('sends the passage and records only its hash', async () => {
    const read = readPassage(f, bytesOf);
    const passage = read.bytes ? read.passage : null;
    const p = planChecks({ findings: [f], checks: new Map(), index, q: Q, bytesOf });
    expect(p.todo.map((t) => t.passage)).toEqual([passage]);
    const sent: JevRequest[] = [];
    const ask: Ask = async (req) => {
      sent.push(req);
      return {
        model: req.model,
        answers: { supports: { type: 'noul', noul: 0.8 } },
        usage: { input_tokens: 10 }
      } as JevReply;
    };
    const r = await runChecks({ plan: p, index, ask, q: Q, today: DAY });
    expect(sent.map((s) => (s.state as CheckState).passage)).toEqual([passage]);
    expect(r.items).toHaveLength(1);
    expect(r.items[0].values.request).toBe(checkRequestHash(f, index, Q));
    expect(r.items[0].values.passage).toBe(passageHash(passage));
    for (const piece of passage!) expect(JSON.stringify(r.items)).not.toContain(piece);
  });
});

describe('planChecks keeps a check only for the request it was made for', () => {
  const indexWith = (description: string) =>
    buildIndex(
      [
        claim('datasf-planning-projects', kase('2015-000453PRJ'), 'filed', {
          values: { description, address: '1 Example St' },
          key: 'c1'
        }),
        claim('datasf-permits-newcon', permit('201910073782'), 'filed', {
          values: { description: 'Erect a building' },
          key: 'p1'
        })
      ],
      new Map()
    );
  const index = indexWith('New building with 40 homes');
  const f = finding();
  const bytesOf = (h: string) => (h === sha(DOC_BYTES) ? DOC_BYTES : null);
  const read = readPassage(f, bytesOf);
  const passageNow = read.bytes ? read.passage : null;
  const made = (o: { q?: typeof Q; request?: string | undefined; passage?: string } = {}) =>
    checkItem({
      finding: f,
      text: 'found',
      supports: 0.9,
      q: o.q ?? Q,
      day: DAY,
      ...('request' in o ? { request: o.request } : { request: checkRequestHash(f, index, Q) }),
      passage: o.passage ?? passageHash(passageNow)
    });
  const plan = (check: DerivedItem, at = index, q = Q, bytes = bytesOf) =>
    planChecks({ findings: [f], checks: checksOf([check]), index: at, q, bytesOf: bytes });

  it('keeps a check that matches', () => {
    expect(passageNow).not.toBeNull();
    const check = made();
    const p = plan(check);
    expect(p.keep).toEqual([check]);
    expect(p.todo).toEqual([]);
    expect(p.had).toBe(1);
  });

  it('asks again a check made under another supports version', () => {
    const q2 = { ...Q, supportsVersion: Q.supportsVersion + 1 };
    const p = plan(made(), index, q2);
    expect(p.keep).toEqual([]);
    expect(p.todo.map((t) => t.finding.id)).toEqual([f.id]);
    expect(p.had).toBe(0);
  });

  it('asks again a check whose request differs from the one built now', () => {
    const p = plan(made(), indexWith('Nine stories with 120 homes'));
    expect(p.todo.map((t) => t.finding.id)).toEqual([f.id]);
    expect(p.had).toBe(0);
  });

  it('keeps a check made with a passage when the bytes are not here, and counts it in group', () => {
    const check = made({ passage: passageHash(['a passage read on another machine']) });
    const p = plan(check, index, Q, () => null);
    expect(p.keep).toEqual([check]);
    expect(p.todo).toEqual([]);
    expect(p.had).toBe(1);
    const r = rulings([f], checksOf([check]), ALL, policy, currentCheck(index, Q));
    expect(r.standings.map((s) => s.status)).toEqual(['counts']);
  });

  it('gives group, known and findings list one reading of the standings', () => {
    const good = made();
    const stale = made({ request: 'c'.repeat(64) });
    for (const check of [good, stale]) {
      const r = findingRulings({ findings: [f], checks: checksOf([check]), index, q: Q, policy });
      expect(r).toEqual(rulings([f], checksOf([check]), ALL, policy, currentCheck(index, Q)));
    }
    const one = (check: DerivedItem) =>
      findingRulings({ findings: [f], checks: checksOf([check]), index, q: Q, policy }).standings[0]
        .status;
    expect([one(good), one(stale)]).toEqual(['counts', 'unchecked']);
    expect(madeForNow(good, f, currentCheck(index, Q))).toBe(true);
    expect(madeForNow(stale, f, currentCheck(index, Q))).toBe(false);
  });

  it('asks again when the passage it would send now differs from the one checked', () => {
    const check = made({ passage: passageHash(['the passage as it was']) });
    const p = plan(check);
    expect(p.keep).toEqual([]);
    expect(p.had).toBe(0);
    expect(p.todo.map((t) => [t.finding.id, t.text, t.passage])).toEqual([
      [f.id, 'found', passageNow]
    ]);
    expect(p.todo[0].old).toBe(check);
    // A check made with no passage, where one is found now, is asked again too.
    expect(plan(made({ passage: 'none' })).todo).toHaveLength(1);
  });

  it('looks again for the line of a kept check that did not find it, when the bytes are here', () => {
    const notFound = (bytes: (h: string) => Buffer | null) =>
      planChecks({
        findings: [f],
        checks: checksOf([
          checkItem({
            finding: f,
            text: 'not-found',
            supports: null,
            q: Q,
            day: DAY,
            request: checkRequestHash(f, index, Q),
            passage: passageHash(null)
          })
        ]),
        index,
        q: Q,
        bytesOf: bytes
      });
    // The line is in the bytes now: checked again, found, and so asked.
    const now = notFound(bytesOf);
    expect(now.keep).toEqual([]);
    expect(now.todo.map((t) => [t.finding.id, t.text])).toEqual([[f.id, 'found']]);
    expect(now.todo[0].request).toBe(checkRequestHash(f, index, Q));
    expect(now.todo[0].passage).toEqual(passageNow);
    // Still not in them, or no bytes: the check is kept as it is and nothing is asked.
    const other = Buffer.from('<p>nothing of the kind</p>');
    expect(notFound(() => other).todo).toEqual([]);
    expect(notFound(() => other).had).toBe(1);
    expect(notFound(() => null).todo).toEqual([]);
    expect(notFound(() => null).keep).toHaveLength(1);
  });

  it('sets apart a finding whose request is over the size, keeps no check of it, and group holds it unchecked', () => {
    const big = indexWith('New building with 40 homes. '.repeat(18_000));
    const chars = JSON.stringify(supportRequest(f, big, Q, passageNow)).length;
    expect(chars).toBeGreaterThan(MAX_REQUEST_CHARS);
    const old = made();
    const p = plan(old, big);
    expect(p.todo).toEqual([]);
    expect(p.keep).toEqual([]);
    expect(p.had).toBe(0);
    expect(p.tooLarge).toEqual([{ finding: f.id, chars }]);
    // A line not found sends nothing, so its size does not matter.
    const missing = finding({ quote: 'nothing of the kind' });
    const q = planChecks({ findings: [missing], checks: new Map(), index: big, q: Q, bytesOf });
    expect([q.todo.map((t) => t.text), q.tooLarge]).toEqual([['not-found'], []]);
    const r = rulings([f], checksOf(p.keep), ALL, policy, currentCheck(big, Q));
    expect(r.standings.map((s) => s.status)).toEqual(['unchecked']);
    expect(plan(old).tooLarge).toEqual([]);
  });

  it('asks again a check with no request kept', () => {
    const p = plan(made({ request: undefined }));
    expect(p.todo.map((t) => t.finding.id)).toEqual([f.id]);
    expect(p.todo[0].old).not.toBeNull();
  });
});

describe('importMultiphase and importWorked', () => {
  it('reads a phase that names a permit as a finding of a part, and no other phase', () => {
    const fact = (url: string) => ({
      url,
      retrieved: '2026-10-16',
      locator: 'Phase 1 p.4: ' + 'y'.repeat(400)
    });
    const file = {
      schema: 1,
      projects: [
        {
          caseNo: '2014.1370PRX',
          label: 'Parkmerced',
          phases: [
            {
              name: 'Phase 1, Subphase A',
              facts: {
                blklots: fact('https://default.sfplanning.org/b.pdf'),
                affordable: fact('https://x.org/a')
              },
              separateRef: { dataset: 'datasf-permits', id: '201510230640', key: 'bpa_no' }
            },
            {
              name: 'Phase 1, Subphase B',
              facts: { units: fact('https://default.sfplanning.org/u.pdf') },
              separateRef: { dataset: 'datasf-pipeline', id: '2015-0001', key: 'project_id' }
            },
            { name: 'Phase 2', facts: { units: fact('https://default.sfplanning.org/u.pdf') } },
            {
              name: 'Phase 3 (no fact)',
              facts: {},
              separateRef: { dataset: 'datasf-permits', id: '201510230641', key: 'bpa_no' }
            }
          ]
        }
      ]
    };
    const out = importMultiphase(file);
    expect(out).toEqual([
      {
        id: 'multiphase-2014-1370prx-201510230640',
        kind: 'finding',
        records: [
          { type: 'case', id: '2014.1370PRX' },
          { type: 'permit', id: '201510230640' }
        ],
        relation: 'part',
        document: {
          title: 'Parkmerced, Phase 1, Subphase A',
          publisher: 'default.sfplanning.org',
          url: 'https://default.sfplanning.org/b.pdf',
          retrieved: '2026-10-16',
          sha256: null,
          text: null
        },
        quote: ('Phase 1 p.4: ' + 'y'.repeat(400)).slice(0, 300),
        by: 'multiphase',
        case: null
      }
    ]);
    // What it writes is in the form.
    const root = temp();
    writeFindings(root, 'multiphase.json', { entries: out });
    expect(readFindings(root)).toEqual({ findings: out, searches: [], refused: [] });
    expect(() => importMultiphase({ schema: 2, projects: [] })).toThrow(CannotRun);
  });

  it("reads a worked case's relations as findings, one a relation", () => {
    const c: WorkedCase = {
      id: 'w-0001',
      title: '1 Example St',
      why: 'why',
      written: DAY,
      records: [C1, P1, P2],
      projects: [[C1, P1], [P2]],
      relations: [
        { a: C1, b: P1, relation: 'same', document: doc(), quote: 'the permit for the project' },
        { a: C1, b: P2, relation: 'replaced', document: doc(), quote: 'a new design' }
      ],
      status: 'holds',
      note: null
    };
    const out = importWorked(c);
    expect(out.map((f) => [f.id, f.records.map(thingKey), f.relation, f.by, f.case])).toEqual([
      [
        'worked-w-0001-1',
        ['case:2015-000453PRJ', 'permit:201910073782'],
        'same',
        'worked',
        'w-0001'
      ],
      [
        'worked-w-0001-2',
        ['case:2015-000453PRJ', 'permit:202001010001'],
        'replaced',
        'worked',
        'w-0001'
      ]
    ]);
    expect(out[0].document).toEqual(doc());
    expect(out[1].quote).toBe('a new design');
  });
});

describe('fetchDocument', () => {
  function fake(responses: Record<string, HttpResponse>) {
    const urls: string[] = [];
    const http: Fetcher = {
      get: async (url) => {
        urls.push(url);
        return responses[url] ?? { status: 404, headers: new Headers(), body: new Uint8Array() };
      },
      download: async () => {
        throw new Error('not used');
      }
    };
    return { http, urls };
  }
  const ok = (body: Buffer): HttpResponse => ({ status: 200, headers: new Headers(), body });

  it('fetches with the generic client name and stores the bytes under their hash', async () => {
    expect(USER_AGENT).toBe('open-data-reader/1.0');
    const rawDir = temp();
    const url = 'https://sfplanning.example/motion.html';
    const { http, urls } = fake({ [url]: ok(DOC_BYTES) });
    const got = await fetchDocument({ url, rawDir, http });
    expect(urls).toEqual([url]);
    expect(got).toEqual({ sha256: sha(DOC_BYTES), path: join(rawDir, sha(DOC_BYTES)), text: null });
    expect(readFileSync(got.path)).toEqual(DOC_BYTES);
  });

  it("stores a PDF's text beside it, and fails on a status that is not 200", async () => {
    const rawDir = temp();
    const pdf = Buffer.from('%PDF-1.7 not really');
    const text = Buffer.from('The project would replace the 2006 approval\n');
    const url = 'https://sfplanning.example/motion.pdf';
    const { http } = fake({ [url]: ok(pdf) });
    const seen: string[] = [];
    const got = await fetchDocument({
      url,
      rawDir,
      http,
      pdftotext: (path) => {
        seen.push(path);
        return text;
      }
    });
    expect(seen).toEqual([join(rawDir, sha(pdf))]);
    expect(got).toEqual({ sha256: sha(pdf), path: join(rawDir, sha(pdf)), text: sha(text) });
    expect(readFileSync(join(rawDir, sha(text)))).toEqual(text);
    // No text from the tool: none recorded.
    const none = await fetchDocument({ url, rawDir, http, pdftotext: () => null });
    expect(none.text).toBeNull();
    await expect(
      fetchDocument({ url: 'https://sfplanning.example/gone', rawDir, http })
    ).rejects.toThrow(/404/);
  });
});

describe('pdftotextOnPath', () => {
  type Run = NonNullable<Parameters<typeof pdftotextOnPath>[1]>['run'];
  const failing = (code: string): Run =>
    (() => {
      throw Object.assign(new Error(`spawnSync pdftotext ${code}`), { code });
    }) as unknown as Run;

  it('bounds the tool at 64 MiB of text and 60 seconds, without a shell', () => {
    const calls: unknown[][] = [];
    const run = ((...args: unknown[]) => {
      calls.push(args);
      return Buffer.from('text');
    }) as unknown as Run;
    expect(pdftotextOnPath('/raw/abc', { run })).toEqual(Buffer.from('text'));
    expect(calls).toHaveLength(1);
    const [file, args, opts] = calls[0] as [string, string[], Record<string, unknown>];
    expect(file).toBe('pdftotext');
    expect(args).toEqual(['-layout', '/raw/abc', '-']);
    expect(opts.maxBuffer).toBe(64 * 1024 * 1024);
    expect(opts.timeout).toBe(60_000);
    expect(opts.shell).toBeUndefined();
  });

  it('keeps no text and says so when the tool runs too long or prints too much', () => {
    for (const code of ['ETIMEDOUT', 'ENOBUFS']) {
      const said: string[] = [];
      expect(
        pdftotextOnPath('/raw/abc', { run: failing(code), warn: (l) => said.push(l) })
      ).toBeNull();
      expect(said).toHaveLength(1);
      expect(said[0]).toMatch(/no text kept/);
    }
    // The program is not on the PATH: no text, nothing said.
    const said: string[] = [];
    expect(
      pdftotextOnPath('/raw/abc', { run: failing('ENOENT'), warn: (l) => said.push(l) })
    ).toBeNull();
    expect(said).toEqual([]);
  });

  it('still fetches and stores a PDF when the tool gives up on its text', async () => {
    const rawDir = temp();
    const pdf = Buffer.from('%PDF-1.7 hostile');
    const url = 'https://sfplanning.example/big.pdf';
    const http: Fetcher = {
      get: async () => ({ status: 200, headers: new Headers(), body: pdf }),
      download: async () => {
        throw new Error('not used');
      }
    };
    const said: string[] = [];
    const got = await fetchDocument({
      url,
      rawDir,
      http,
      pdftotext: (p) => pdftotextOnPath(p, { run: failing('ETIMEDOUT'), warn: (l) => said.push(l) })
    });
    expect(got).toEqual({ sha256: sha(pdf), path: join(rawDir, sha(pdf)), text: null });
    expect(said).toHaveLength(1);
  });
});
