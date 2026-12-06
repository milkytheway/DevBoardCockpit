import { describe, it, expect, vi } from 'vitest';
import { PollScheduler } from '../../src/main/tags/scheduler';
import { RoundTripQueue } from '../../src/main/hal/round-trip-queue';
import type { BoardPack } from '../../src/main/tags/schema';

/**
 * The polling scheduler (contract `docs/spec/02-board-pack.md` §1.2).
 *
 * The two things the contract asks for:
 *
 * | Contract | Here |
 * |---|---|
 * | a poll group samples with its own `interval_ms` | one timer per group |
 * | a sample that **missed its period because it gave way → the period is skipped, it is not made up** | while it waits in the queue, the period counts as missed as soon as it arrives |
 *
 * Why "it is not made up" matters so much:
 *
 * Contract §1.2.1: "making it up would render the difference window of
 * `/proc/stat` meaningless" — how much time passed between the two samples
 * decides which span of time that percentage talks about. Making one up means
 * **taking a difference from three seconds ago as a reading of one second**,
 * and **it looks like a number but it is wrong**.
 */

/** A fake clock that can be advanced by hand */
class FakeClock {
  private current = 0;
  private nextHandle = 1;
  private timers: { fn: () => void; at: number; handle: number }[] = [];

  now = (): number => this.current;

  setTimer = (fn: () => void, ms: number): unknown => {
    const handle = this.nextHandle++;
    this.timers.push({ fn, at: this.current + ms, handle });
    return handle;
  };

  clearTimer = (handle: unknown): void => {
    this.timers = this.timers.filter((t) => t.handle !== handle);
  };

  /** Advances to the target and fires the timers that come due on the way */
  advanceTo(target: number): void {
    for (;;) {
      const due = this.timers
        .filter((t) => t.at <= target)
        .sort((a, b) => a.at - b.at)[0];
      if (due === undefined) break;
      this.current = due.at;
      this.timers = this.timers.filter((t) => t !== due);
      due.fn();
    }
    this.current = target;
  }

  get time(): number {
    return this.current;
  }
}

/**
 * One macrotask hop: by the time this resolves, everything queued behind a
 * promise has run (the queue pump, the `ran` bookkeeping). The scheduler's
 * timers are injected, so a real timer here never fires one of them.
 */
function settle(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

const PACK: BoardPack = {
  apiVersion: 'devboard/v1',
  kind: 'BoardPack',
  id: 'tiny',
  name: 'minimal pack',
  version: '1.0.0',
  requires: { transports: ['adb'], capabilities: ['exec'] },
  poll_groups: [{ id: 'fast', interval_ms: 1000, readers: ['cpu'] }],
  readers: [],
  custom: [],
  actions: [],
};

/** Two groups, like on the real board: one fast, one "rare" that carries the identity (`interval_ms: 30000`) */
const PACK_TWO_GROUPS: BoardPack = {
  ...PACK,
  id: 'tiny-two',
  poll_groups: [
    { id: 'fast', interval_ms: 1000, readers: ['cpu'] },
    { id: 'rare', interval_ms: 30000, readers: ['identity'] },
  ],
};

describe('PollScheduler · it is driven by the interval_ms', () => {
  it('after start() the group is sampled once **immediately**, then once per period', async () => {
    const clock = new FakeClock();
    const sampler = { sampleGroup: vi.fn(async () => {}) };
    const queue = new RoundTripQueue();
    const scheduler = new PollScheduler(PACK, sampler, queue, {
      now: clock.now,
      setTimer: clock.setTimer,
      clearTimer: clock.clearTimer,
    });

    scheduler.start();
    // → The first sample does not wait a full period (N10) — it goes out
    //   while scheduling starts, before any timer has fired.
    expect(sampler.sampleGroup).toHaveBeenCalledTimes(1);
    expect(sampler.sampleGroup).toHaveBeenCalledWith('fast');
    await settle();
    expect(scheduler.ran.get('fast')).toBe(1);

    clock.advanceTo(1000);
    expect(sampler.sampleGroup).toHaveBeenCalledTimes(2);
    await settle();
    expect(scheduler.ran.get('fast')).toBe(2);
  });

  it('after stop() there is no more sampling', async () => {
    const clock = new FakeClock();
    const sampler = { sampleGroup: vi.fn(async () => {}) };
    const scheduler = new PollScheduler(PACK, sampler, new RoundTripQueue(), {
      now: clock.now,
      setTimer: clock.setTimer,
      clearTimer: clock.clearTimer,
    });

    scheduler.start();
    await settle(); // the immediate first tick
    clock.advanceTo(1000);
    expect(sampler.sampleGroup).toHaveBeenCalledTimes(2);

    scheduler.stop();
    clock.advanceTo(5000);
    expect(sampler.sampleGroup).toHaveBeenCalledTimes(2);
  });

  it('**it never calls sampleGroup directly** — everything goes through the queue (P3)', async () => {
    const clock = new FakeClock();
    const sampler = { sampleGroup: vi.fn(async () => {}) };
    const queue = new RoundTripQueue();

    // **The queue is occupied first**: an action that never comes back
    let release!: () => void;
    const blocked = new Promise<void>((resolve) => {
      release = resolve;
    });
    void queue.run('action-verify', () => blocked);

    const scheduler = new PollScheduler(PACK, sampler, queue, {
      now: clock.now,
      setTimer: clock.setTimer,
      clearTimer: clock.clearTimer,
    });
    scheduler.start();
    clock.advanceTo(1000);
    await Promise.resolve();
    await Promise.resolve();

    // The queue is occupied → **the sample has to wait** (called directly it would
// have run long ago)
    expect(sampler.sampleGroup).not.toHaveBeenCalled();

    release();
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    expect(sampler.sampleGroup).toHaveBeenCalled();
  });
});

describe('PollScheduler · it skips the period and does not make it up', () => {
  it('while the queue is occupied, every missed period **records one skip** and **is not made up**', async () => {
    const clock = new FakeClock();
    const sampler = { sampleGroup: vi.fn(async () => {}) };
    const queue = new RoundTripQueue();

    // The queue is occupied first: an action that never comes back
    let release!: () => void;
    const blocked = new Promise<void>((resolve) => {
      release = resolve;
    });
    void queue.run('action-verify', () => blocked);

    const scheduler = new PollScheduler(PACK, sampler, queue, {
      now: clock.now,
      setTimer: clock.setTimer,
      clearTimer: clock.clearTimer,
    });
    scheduler.start();

    clock.advanceTo(1000); // Period 1: the sample is queued
    clock.advanceTo(2000); // Period 2: missed
    clock.advanceTo(3000); // Period 3: missed

    // **It does not pile up**: the queue holds at most one sample
    expect(queue.pending).toBe(1);
    expect(scheduler.skipped).toBeGreaterThanOrEqual(2);

    // The action is let through → the queued sample gets the turn
    release();
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();

    // The sample was **not** made up (it has already missed its period)
    expect(sampler.sampleGroup).not.toHaveBeenCalled();
  });

  it('after a missed period, **the next period samples as usual**', async () => {
    const clock = new FakeClock();
    const sampler = { sampleGroup: vi.fn(async () => {}) };
    const queue = new RoundTripQueue();

    let release!: () => void;
    const blocked = new Promise<void>((resolve) => {
      release = resolve;
    });
    void queue.run('action-verify', () => blocked);

    const scheduler = new PollScheduler(PACK, sampler, queue, {
      now: clock.now,
      setTimer: clock.setTimer,
      clearTimer: clock.clearTimer,
    });
    scheduler.start();

    clock.advanceTo(1000);
    clock.advanceTo(2000);
    release();
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();

    // The next period: the sampling resumes
    clock.advanceTo(4000);
    await Promise.resolve();
    await Promise.resolve();
    expect(sampler.sampleGroup).toHaveBeenCalled();
  });
});

/**
 * **The first sample does not wait a full period** (review N10, measured on
 * the real board on 2026-12-05).
 *
 * The "rare" group carries the board identity with `interval_ms: 30000` —
 * armed with a full period, the board-identity card showed 「waiting for the
 * first sample」 for the first 30 s although the connection was up within
 * 3 s.
 *
 * → On `start()` every group ticks once **immediately**, through the normal
 *   `onTick` path (so the queue and the give-way logic stay as they are),
 *   and only then the periodic timer is armed.
 * → The same after a `stop()` / `start()` — a reconnect samples at once
 *   again.
 * → The guard against piling up stays: a group whose previous tick is still
 *   queued does not run twice.
 */
describe('PollScheduler · the first sample does not wait a full period (N10)', () => {
  /** How many times this group id was sampled so far */
  const callsFor = (sampler: { sampleGroup: { mock: { calls: unknown[][] } } }, id: string): number =>
    sampler.sampleGroup.mock.calls.filter((args) => args[0] === id).length;

  it('after start() every group has been sampled once **before any timer fires**', async () => {
    const clock = new FakeClock();
    const sampler = { sampleGroup: vi.fn(async () => {}) };
    const scheduler = new PollScheduler(PACK_TWO_GROUPS, sampler, new RoundTripQueue(), {
      now: clock.now,
      setTimer: clock.setTimer,
      clearTimer: clock.clearTimer,
    });

    scheduler.start();
    // → The first sample went out **inside `start()`** — the clock has not
    //   moved, no timer has fired. (The two groups go one after another
    //   through the queue, so the count is read after a settle hop.)
    expect(clock.time).toBe(0);
    expect(sampler.sampleGroup).toHaveBeenCalled();

    await settle();
    // → Still no timer has fired (the clock has not moved) — and every
    //   group has been sampled once.
    expect(clock.time).toBe(0);
    expect(sampler.sampleGroup).toHaveBeenCalledTimes(2);
    expect(sampler.sampleGroup).toHaveBeenCalledWith('fast');
    expect(sampler.sampleGroup).toHaveBeenCalledWith('rare');
    expect(scheduler.ran.get('fast')).toBe(1);
    expect(scheduler.ran.get('rare')).toBe(1);
  });

  it('the next tick of a group comes exactly `intervalMs` after the first', async () => {
    const clock = new FakeClock();
    const sampler = { sampleGroup: vi.fn(async () => {}) };
    const scheduler = new PollScheduler(PACK_TWO_GROUPS, sampler, new RoundTripQueue(), {
      now: clock.now,
      setTimer: clock.setTimer,
      clearTimer: clock.clearTimer,
    });

    scheduler.start();
    await settle();
    expect(callsFor(sampler, 'rare')).toBe(1);

    clock.advanceTo(1000);
    // → The fast group (1000) ticks again at first + 1000 …
    expect(callsFor(sampler, 'fast')).toBe(2);
    // → … the rare group does not — its period is 30000.
    expect(callsFor(sampler, 'rare')).toBe(1);

    clock.advanceTo(29999);
    expect(callsFor(sampler, 'rare')).toBe(1);
    clock.advanceTo(30000);
    // → The ticks of one `advanceTo` go through the queue one after another
    //   (across microtasks) — count after they have all gone through.
    await settle();
    expect(callsFor(sampler, 'rare')).toBe(2);
    expect(scheduler.ran.get('rare')).toBe(2);
  });

  it('after stop() / start() the first tick is immediate again', async () => {
    const clock = new FakeClock();
    const sampler = { sampleGroup: vi.fn(async () => {}) };
    const scheduler = new PollScheduler(PACK, sampler, new RoundTripQueue(), {
      now: clock.now,
      setTimer: clock.setTimer,
      clearTimer: clock.clearTimer,
    });

    scheduler.start(); // tick 1 — immediate
    await settle();
    clock.advanceTo(1000); // tick 2 — the regular cadence
    await settle(); // the round trip of tick 2 is over (the `queued` guard has been released)
    expect(sampler.sampleGroup).toHaveBeenCalledTimes(2);

    scheduler.stop();
    scheduler.start(); // tick 3 — immediate again, at the same clock moment
    expect(sampler.sampleGroup).toHaveBeenCalledTimes(3);
    await settle();

    clock.advanceTo(2000); // tick 4 — one full period after the restart
    expect(sampler.sampleGroup).toHaveBeenCalledTimes(4);
  });

  it('a group still does not run twice while its previous tick is queued', async () => {
    const clock = new FakeClock();
    const sampler = { sampleGroup: vi.fn(async () => {}) };
    const queue = new RoundTripQueue();

    // The queue is occupied first: an action that never comes back
    let release!: () => void;
    const blocked = new Promise<void>((resolve) => {
      release = resolve;
    });
    void queue.run('action-verify', () => blocked);

    const scheduler = new PollScheduler(PACK, sampler, queue, {
      now: clock.now,
      setTimer: clock.setTimer,
      clearTimer: clock.clearTimer,
    });

    scheduler.start(); // the immediate first tick: the sample is queued behind the action
    clock.advanceTo(1000); // the second tick: the previous one has not come back → skip

    // → **Nothing piles up**: the queue still holds the one sample.
    expect(queue.pending).toBe(1);
    expect(scheduler.skipped).toBeGreaterThanOrEqual(1);

    release();
    await settle();
    // → The queued sample ran — exactly once.
    expect(sampler.sampleGroup).toHaveBeenCalledTimes(1);
    expect(queue.pending).toBe(0);
  });
});
