import { describe, expect, it } from 'vitest';
import {
  failureOf,
  growth,
  misses,
  percentile,
  readFootprints,
  readHeap,
  readJobs,
  readProcesses,
  readShellTime,
  readStatus,
  readSwap,
  roundsOf,
  type Call,
  type Result
} from './assay-agents';

const FILES = Array.from({ length: 40 }, (_, i) => `b${i}`);
const take = (seed: number, agent: number, count: number, pauseS = 48) => {
  const rounds = roundsOf(FILES, { seed, agent, pauseS });
  return Array.from({ length: count }, () => rounds.next());
};

describe('the rounds of an agent', () => {
  it('are the same for the same seed and differ by agent and by seed', () => {
    expect(take(1, 0, 20)).toEqual(take(1, 0, 20));
    expect(take(1, 1, 20)).not.toEqual(take(1, 0, 20));
    expect(take(2, 0, 20)).not.toEqual(take(1, 0, 20));
  });

  it('draw every building as often, and pause as long as asked on average', () => {
    const rounds = take(1, 0, 20_000);
    for (const file of FILES) {
      const drawn = rounds.filter(({ building }) => building === file).length;
      expect(drawn).toBeGreaterThan(400);
      expect(drawn).toBeLessThan(600);
    }
    const pauses = rounds.map(({ pauseS }) => pauseS).sort((a, b) => a - b);
    expect(pauses.reduce((sum, v) => sum + v, 0) / pauses.length).toBeCloseTo(48, -0.5);
    // an exponential one: its median is the mean times ln 2
    expect(percentile(pauses, 0.5)).toBeCloseTo(48 * Math.LN2, -0.5);
    expect(pauses[0]).toBeGreaterThanOrEqual(0);
    expect(Number.isFinite(pauses.at(-1))).toBe(true);
  });

  it('are a try, and in their shares a look, an ask or a profile of the same building', () => {
    const rounds = take(1, 0, 20_000);
    const share = (command: string | undefined) =>
      rounds.filter(({ also }) => also?.[0] === command).length / rounds.length;
    expect(share('look')).toBeCloseTo(0.4, 1);
    expect(share('ask')).toBeCloseTo(0.25, 1);
    expect(share('profile')).toBeCloseTo(0.1, 1);
    expect(share(undefined)).toBeCloseTo(0.25, 1);
    for (const { building, also } of rounds) if (also) expect(also[1]).toBe(building);
  });
});

describe('the numbers', () => {
  it('gives the value that so large a share is at or under', () => {
    expect(percentile([4, 1, 3, 2], 0.5)).toBe(2);
    expect(percentile([4, 1, 3, 2], 0.95)).toBe(4);
    expect(percentile([7], 0.5)).toBe(7);
    expect(percentile([], 0.5)).toBeUndefined();
  });

  it('holds the last fifth of the minutes against the second, and says nothing of a short run', () => {
    expect(growth([1, 2, 3, 4])).toBeUndefined();
    expect(growth([9, 100, 100, 100, 150])).toEqual({ from: 100, to: 150, grows: true });
    expect(growth([9, 100, 300, 100, 105])).toEqual({ from: 100, to: 105, grows: false });
  });
});

describe('what the system tells', () => {
  it('reads ps', () => {
    const said = `  344     1   9808   7:10.23 /System/Library/A Folder/fseventsd
45455 45000 512000 234:54.62 /Users/a/.cache/sfhousing/assayer/0123456789abcdef/assay\n`;
    expect(readProcesses(said)).toEqual([
      {
        pid: 344,
        parent: 1,
        rss: 9808 * 1024,
        cpuS: 430.23,
        command: '/System/Library/A Folder/fseventsd'
      },
      {
        pid: 45455,
        parent: 45000,
        rss: 512000 * 1024,
        cpuS: 14094.62,
        command: '/Users/a/.cache/sfhousing/assayer/0123456789abcdef/assay'
      }
    ]);
  });

  it('reads the swap that is used', () => {
    const said = 'vm.swapusage: total = 2048.00M  used = 676.44M  free = 1371.56M  (encrypted)\n';
    expect(readSwap(said)).toBeCloseTo(676.44 * 2 ** 20, 0);
    expect(readSwap('vm.swapusage: total = 0.00M  used = 0.00M  free = 0.00M')).toBe(0);
    expect(() => readSwap('nothing')).toThrow(/swap/);
  });

  it('reads the footprint of each process, and its peak', () => {
    const said = `======================================================================
assay [101]: 64-bit    Footprint: 2818456 B (16384 bytes per page)
======================================================================

      Dirty         Clean   Reclaimable    Regions    Category
        ---           ---           ---        ---    ---
  1196032 B           0 B           0 B          5    Malloc Small

Auxiliary data:
    phys_footprint: 2818456 B
    phys_footprint_peak: 3000000 B

======================================================================
node [102]: 64-bit    Footprint: 500 B (16384 bytes per page)
======================================================================
Auxiliary data:
    phys_footprint: 500 B
    phys_footprint_peak: 700 B

======================================================================
Summary Footprint: 2818956 B
======================================================================
`;
    expect(readFootprints(said)).toEqual(
      new Map([
        [101, { now: 2818456, peak: 3000000 }],
        [102, { now: 500, peak: 700 }]
      ])
    );
  });

  it('reads what of the heap is in use, and what is let go and kept', () => {
    const said = `REGION TYPE                        SIZE     SIZE     SIZE     SIZE     SIZE     SIZE     SIZE    COUNT (non-coalesced)
Malloc Guard Page                 3104K       0K       0K       0K       0K       0K       0K        4         see MALLOC ZONE table below
Malloc Large                      1.2G     1.1G     1.0G     512K       0K       0K       0K       48         see MALLOC ZONE table below
Malloc Large (empty)             179.8M   138.0M   138.0M       2M       0K       0K       0K       43         see MALLOC ZONE table below
Malloc Small                      76.0M    59.4M    57.5M       0K       0K       0K       0K       21         see MALLOC ZONE table below
Malloc Small (empty)              52.0M    41.3M    33.0M       0K       0K       0K       0K       13         see MALLOC ZONE table below
Stack                             38.4M     544K     544K       0K       0K       0K       0K       16
TOTAL                            387.8G   732.1M   420.6M       0K       0K      16K       0K     2102
`;
    const mib = 2 ** 20;
    expect(readHeap(said)).toEqual({ held: 1024 * mib + 58 * mib, kept: 173 * mib });
    expect(readHeap('nothing')).toBeUndefined();
  });

  it('reads the time of a shell and what it ran', () => {
    expect(readShellTime('0m0.001s 0m0.002s\n1m0.500s 0m0.010s\n')).toBeCloseTo(60.513, 6);
  });
});

describe('what the assayer tells', () => {
  const line =
    "0123456789abcdef  pid 45455  4300 MB with 3 workers  6 running  14 waiting  700 done  longest wait 3 s  61 buildings' evidence, 998 MB  idle 0 min";

  it("reads the line of this worktree's server", () => {
    expect(readStatus(`${line}\n${line.replace('45455', '7')}  (this worktree's)\n`)).toEqual({
      version: '0123456789abcdef',
      pid: 7,
      running: 6,
      waiting: 14,
      done: 700,
      longestWaitS: 3,
      buildings: 61,
      evidenceBytes: 998e6
    });
    expect(readStatus(`${line}\n`)).toBeUndefined();
    expect(readStatus('no server is running\n')).toBeUndefined();
    // a line that it cannot read is no sign that there is none
    expect(() => readStatus("0123456789abcdef  does not answer  (this worktree's)")).toThrow();
  });

  it('reads the jobs in its log', () => {
    const said = `0123456789abcdef listens, pid 7
job try 4d399567: code 0, 24.10 s: line 0.50, worker wait 0.25, worker 23.00, points 1.20, measuring 0.10, drawing 0.05
no worker: something
job list: code 2, 0.10 s: line 0.00, worker wait 0.00, worker 0.10, points 0.00, measuring 0.00, drawing 0.00
`;
    expect(readJobs(said)).toEqual([
      {
        command: 'try',
        building: '4d399567',
        code: 0,
        seconds: 24.1,
        stages: {
          line: 0.5,
          'worker wait': 0.25,
          worker: 23,
          points: 1.2,
          measuring: 0.1,
          drawing: 0.05
        }
      },
      expect.objectContaining({ command: 'list', building: '', code: 2 })
    ]);
  });
});

describe('a call', () => {
  const call: Call = { code: 0, signal: null, err: '', timedOut: false };

  it('has an answer when the model has a fault or the survey no point', () => {
    expect(failureOf(call)).toBeUndefined();
    expect(failureOf({ ...call, code: 1 })).toBeUndefined();
    const none = { ...call, code: 2, err: 'b1: no survey evidence (LiDAR)\n' };
    expect(failureOf(none)).toBeUndefined();
  });

  it('has none after a crash, a limit or a lost server', () => {
    expect(failureOf({ ...call, code: null, signal: 'SIGKILL' })).toMatch(/SIGKILL/);
    expect(failureOf({ ...call, code: null, timedOut: true })).toMatch(/no answer in/);
    expect(failureOf({ ...call, code: 2, err: 'waiting\nthe server ended\n' })).toBe(
      'exit 2: the server ended'
    );
    // the fault is told, but the points were not read
    const err = 'not measured: the reading of the points broke off\n';
    expect(failureOf({ ...call, code: 1, err })).toMatch(/not measured/);
  });
});

describe('the pass rule', () => {
  const good: Result = {
    trySeconds: [0.4, 0.5, 9],
    freeShare: 0.6,
    swapStart: 100,
    swapMost: 100,
    treeMost: 4.4e9,
    failed: 0,
    serversLost: 0
  };
  const of = (over: Partial<Result>) => misses({ ...good, ...over });

  it('takes a run within every limit', () => {
    expect(misses(good)).toEqual([]);
  });

  it('names each limit that is passed', () => {
    expect(of({ trySeconds: [3, 3, 3] })).toEqual([expect.stringMatching(/median/)]);
    expect(of({ trySeconds: [1, 1, 10] })).toEqual([expect.stringMatching(/95th/)]);
    expect(of({ freeShare: 0.49 })).toEqual([expect.stringMatching(/cores/)]);
    expect(of({ swapMost: 101 })).toEqual([expect.stringMatching(/swap/)]);
    expect(of({ treeMost: 4.5e9 })).toEqual([expect.stringMatching(/4\.5 GB/)]);
    expect(of({ failed: 1 })).toEqual([expect.stringMatching(/1 .*no answer/)]);
    expect(of({ serversLost: 1 })).toEqual([expect.stringMatching(/server/)]);
    expect(of({ trySeconds: [] })).toEqual([expect.stringMatching(/no try/)]);
  });
});
