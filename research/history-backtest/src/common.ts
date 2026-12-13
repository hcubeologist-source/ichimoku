import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Candle } from '../../../packages/core/src/index';

/** Run everything from the repo root: paths below are relative to it. */
export const ROOT = process.cwd();
export const HIST = process.env.HIST_DIR ?? 'D:/Github/day-trader-india/data/history5m';
export const OUT = join(ROOT, 'research', 'history-backtest', 'out');
export const DAILY = join(OUT, 'daily');

/** Exchange-traded funds and commodity funds are not stocks the site scans. Real stocks such as SKYGOLD / SILVERTUC stay. */
const ETF_NAMES = new Set([
  'GOLD1', 'GOLDADD', 'GOLDCASE', 'HDFCGOLD', 'SBIGOLD', 'TATAGOLD', 'PVTBANKADD', 'SBINIFTY50', 'MAFANG', 'MON100',
  'SILVER', 'SILVER1', 'SILVERADD', 'SILVERAG', 'SILVERAXIS', 'SILVERBEES', 'SILVERBETA', 'SILVERCASE', 'SILVERIETF', 'HDFCSILVER', 'SBISILVER',
]);
export const isFund = (sym: string) => /BEES|ETF|^LIQUID/.test(sym) || ETF_NAMES.has(sym);

/** Folder RELIANCE_NS -> NSE symbol RELIANCE (folder names already keep & and -, e.g. M&M, BAJAJ-AUTO). */
export const symOf = (folder: string) => folder.replace(/_NS$/, '');

export function universe(): { all: string[]; excluded: string[] } {
  const names = readdirSync(HIST).filter((d) => d.endsWith('_NS')).map(symOf).sort();
  return { all: names.filter((s) => !isFund(s)), excluded: names.filter(isFund) };
}

export const istDate = (epochSec: number) => new Date((epochSec + 19800) * 1000).toISOString().slice(0, 10);

export function loadDaily(sym: string): Candle[] {
  const rows = JSON.parse(readFileSync(join(DAILY, `${sym}.json`), 'utf8')) as [string, number, number, number, number, number][];
  return rows.map(([date, open, high, low, close, volume]) => ({ date, open, high, low, close, volume }));
}

export function shardArg(): [number, number] {
  const [k, n] = (process.argv[2] ?? '0/1').split('/').map(Number);
  return [k ?? 0, n ?? 1];
}

/** One completed trade, as recorded by the plans stage. Rupee figures are for the Rs 500-risk position. */
export interface Rec {
  sym: string;
  planDate: string;
  fillDate: string;
  exitDate: string;
  score: number;
  band: string;
  fill: number;
  stop: number;
  qty: number;
  stopPct: number;
  netRs: number;
  grossRs: number;
  chargesRs: number;
  netR: number;
  grossR: number;
  netPct: number;
  grossPct: number;
  days: number;
  outcome: string;
  t1: boolean;
  notional: number;
}

export interface Acc {
  n: number;
  wins: number;
  sumNetR: number;
  sumGrossR: number;
  sumNetPct: number;
}
export const newAcc = (): Acc => ({ n: 0, wins: 0, sumNetR: 0, sumGrossR: 0, sumNetPct: 0 });
