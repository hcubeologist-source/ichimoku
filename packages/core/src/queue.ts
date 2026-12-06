/**
 * Priority request queue with sliding-window rate limits, retries with jitter, per-request timeouts,
 * and a bounded wait so callers get an explicit "rate-limited" error instead of an endless spinner.
 * Clock and sleep are injectable so it is fully testable.
 */

export const Priority = { LIVE: 0, SELECTED: 1, BACKFILL: 2 } as const;
export type PriorityLevel = (typeof Priority)[keyof typeof Priority];

export interface RateWindow {
  max: number;
  perMs: number;
}

/** Upstox standard limits: 50/s, 500/min, 2000 per 30 min. */
export const UPSTOX_LIMITS: RateWindow[] = [
  { max: 50, perMs: 1_000 },
  { max: 500, perMs: 60_000 },
  { max: 2_000, perMs: 1_800_000 },
];

export class HttpError extends Error {
  constructor(
    public status: number,
    message: string,
    public retryAfterMs?: number,
  ) {
    super(message);
  }
}
export class RateLimitedError extends Error {
  constructor(public waitMs: number) {
    super(`rate-limited: would wait ${Math.round(waitMs / 1000)}s`);
  }
}
export class TimeoutError extends Error {
  constructor(label: string) {
    super(`timeout: ${label}`);
  }
}

export interface QueueOptions {
  limits?: RateWindow[];
  timeoutMs?: number;
  maxRetries?: number;
  baseBackoffMs?: number;
  /** Fraction of every window background work may use, leaving headroom for live quotes. */
  backfillShare?: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  random?: () => number;
}

export interface EnqueueOptions {
  priority?: PriorityLevel;
  label?: string;
  /** Reject with RateLimitedError if the earliest start is further away than this. */
  maxWaitMs?: number;
}

interface Job {
  run: (signal: AbortSignal) => Promise<unknown>;
  resolve: (v: unknown) => void;
  reject: (e: unknown) => void;
  priority: PriorityLevel;
  label: string;
  seq: number;
  attempt: number;
  notBefore: number;
}

export type QueueState = 'ready' | 'queued' | 'rate-limited';

export class RequestQueue {
  private o: Required<Omit<QueueOptions, 'limits'>> & { limits: RateWindow[] };
  private jobs: Job[] = [];
  private sent: number[] = []; // start times within the longest window
  private seq = 0;
  private pumping = false;
  private penaltyUntil = 0;
  stats = { ok: 0, failed: 0, retried: 0 };

  constructor(opts: QueueOptions = {}) {
    this.o = {
      limits: opts.limits ?? UPSTOX_LIMITS,
      timeoutMs: opts.timeoutMs ?? 10_000,
      maxRetries: opts.maxRetries ?? 3,
      baseBackoffMs: opts.baseBackoffMs ?? 500,
      backfillShare: opts.backfillShare ?? 0.8,
      now: opts.now ?? Date.now,
      sleep: opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms))),
      random: opts.random ?? Math.random,
    };
  }

  get pending() {
    return this.jobs.length;
  }

  /** Earliest time a job of this priority could start, given the windows. */
  private earliest(priority: PriorityLevel, at: number): number {
    const share = priority === Priority.BACKFILL ? this.o.backfillShare : 1;
    let t = Math.max(at, this.penaltyUntil);
    for (const w of this.o.limits) {
      const cap = Math.max(1, Math.floor(w.max * share));
      const inWin = this.sent.filter((s) => s > t - w.perMs);
      if (inWin.length >= cap) t = Math.max(t, inWin[inWin.length - cap]! + w.perMs);
    }
    return t;
  }

  state(): QueueState {
    if (this.jobs.length === 0) return 'ready';
    const now = this.o.now();
    return this.earliest(Priority.LIVE, now) > now ? 'rate-limited' : 'queued';
  }

  enqueue<T>(run: (signal: AbortSignal) => Promise<T>, opts: EnqueueOptions = {}): Promise<T> {
    const priority = opts.priority ?? Priority.SELECTED;
    const now = this.o.now();
    if (opts.maxWaitMs !== undefined) {
      const wait = this.backlogWait(priority, now);
      if (wait > opts.maxWaitMs) return Promise.reject(new RateLimitedError(wait));
    }
    return new Promise<T>((resolve, reject) => {
      this.jobs.push({
        run,
        resolve: resolve as (v: unknown) => void,
        reject,
        priority,
        label: opts.label ?? 'request',
        seq: this.seq++,
        attempt: 0,
        notBefore: 0,
      });
      void this.pump();
    });
  }

  private queuedAhead(priority: PriorityLevel) {
    return this.jobs.filter((j) => j.priority <= priority).length;
  }

  /** Rough wait caused by jobs queued ahead of a new one, using the tightest window's rate. */
  private backlogWait(priority: PriorityLevel, now: number): number {
    const ahead = this.queuedAhead(priority);
    const perJob = Math.max(...this.o.limits.map((w) => w.perMs / w.max));
    return ahead * perJob + (this.earliest(priority, now) - now);
  }

  private async pump() {
    if (this.pumping) return;
    this.pumping = true;
    try {
      while (this.jobs.length) {
        const now = this.o.now();
        // pick best eligible job: lowest priority number, then FIFO
        let best: Job | undefined;
        let soonest = Infinity;
        for (const j of this.jobs) {
          const start = Math.max(this.earliest(j.priority, now), j.notBefore);
          soonest = Math.min(soonest, start);
          if (start <= now && (!best || j.priority < best.priority || (j.priority === best.priority && j.seq < best.seq))) best = j;
        }
        if (!best) {
          await this.o.sleep(Math.max(1, soonest - now));
          continue;
        }
        this.jobs.splice(this.jobs.indexOf(best), 1);
        const t = this.o.now();
        this.sent.push(t);
        const horizon = Math.max(...this.o.limits.map((w) => w.perMs));
        this.sent = this.sent.filter((s) => s > t - horizon);
        void this.execute(best);
        await Promise.resolve(); // let others progress; windows, not concurrency, bound throughput
      }
    } finally {
      this.pumping = false;
    }
  }

  private async execute(job: Job) {
    const ctl = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const timeout = new Promise<never>((_, rej) => {
        timer = setTimeout(() => {
          ctl.abort();
          rej(new TimeoutError(job.label));
        }, this.o.timeoutMs);
      });
      const v = await Promise.race([job.run(ctl.signal), timeout]);
      this.stats.ok++;
      job.resolve(v);
    } catch (e) {
      const retryable =
        e instanceof TimeoutError || (e instanceof HttpError ? e.status === 429 || e.status >= 500 : e instanceof TypeError /* network */);
      if (retryable && job.attempt < this.o.maxRetries) {
        job.attempt++;
        this.stats.retried++;
        const backoff = this.o.baseBackoffMs * 2 ** (job.attempt - 1);
        const jitter = backoff * (0.5 + this.o.random());
        const wait = e instanceof HttpError && e.retryAfterMs ? Math.max(e.retryAfterMs, jitter) : jitter;
        if (e instanceof HttpError && e.status === 429) this.penaltyUntil = Math.max(this.penaltyUntil, this.o.now() + wait);
        job.notBefore = this.o.now() + wait;
        this.jobs.push(job);
        void this.pump();
      } else {
        this.stats.failed++;
        job.reject(e);
      }
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
}
