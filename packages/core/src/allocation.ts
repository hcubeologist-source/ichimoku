import { sizePlan, type Sizing, type TradePlan } from './tradeplan';

export interface AllocConfig {
  capital: number;
  riskPct: number;
  maxPositionPct: number;
  maxPositions: number; // 5
  maxPerSector: number; // 2
  maxSectorPct: number; // 35
  cashReservePct: number; // 10
  maxOpenRiskPct: number; // 3
}
export const DEFAULT_ALLOC: AllocConfig = { capital: 500_000, riskPct: 0.75, maxPositionPct: 20, maxPositions: 5, maxPerSector: 2, maxSectorPct: 35, cashReservePct: 10, maxOpenRiskPct: 3 };

export interface Holding {
  sym: string;
  sector?: string;
  /** Rupee value currently deployed and rupees at risk to the stop. */
  value: number;
  riskRs: number;
}
export interface AllocLine {
  plan: TradePlan;
  size: Sizing;
  sector: string | null;
}
export interface AllocResult {
  lines: AllocLine[];
  skipped: { sym: string; reason: string }[];
  deployed: number;
  cash: number;
  openRiskPct: number;
}

/**
 * Greedy by plan rank over BUY SETUPs only. Respects: max positions (incl. holdings), per-sector count and %, a cash
 * reserve, and a cap on total open risk. Sector is optional (not in Upstox's instrument master): when unknown the
 * sector limits are not applied and that is stated in the UI.
 */
export function allocate(plans: readonly TradePlan[], holdings: readonly Holding[], cfg: AllocConfig = DEFAULT_ALLOC, sectorOf: (sym: string) => string | null = () => null): AllocResult {
  const lines: AllocLine[] = [];
  const skipped: AllocResult['skipped'] = [];
  const held = new Set(holdings.map((h) => h.sym));
  let deployed = holdings.reduce((s, h) => s + h.value, 0);
  let risk = holdings.reduce((s, h) => s + h.riskRs, 0);
  const investable = cfg.capital * (1 - cfg.cashReservePct / 100);
  const sectorVal = new Map<string, number>();
  const sectorCnt = new Map<string, number>();
  for (const h of holdings) if (h.sector) {
    sectorVal.set(h.sector, (sectorVal.get(h.sector) ?? 0) + h.value);
    sectorCnt.set(h.sector, (sectorCnt.get(h.sector) ?? 0) + 1);
  }
  let positions = holdings.length;

  for (const p of [...plans].filter((x) => x.verdict === 'BUY_SETUP').sort((a, b) => b.rank - a.rank)) {
    const skip = (reason: string) => void skipped.push({ sym: p.sym, reason });
    if (held.has(p.sym)) { skip('already held'); continue; }
    if (positions >= cfg.maxPositions) { skip(`max ${cfg.maxPositions} positions`); continue; }
    const sector = sectorOf(p.sym);
    if (sector && (sectorCnt.get(sector) ?? 0) >= cfg.maxPerSector) { skip(`max ${cfg.maxPerSector} per sector (${sector})`); continue; }
    let size = sizePlan(p, cfg);
    const room = investable - deployed;
    if (size.amount > room) size = sizePlan({ ...p }, { ...cfg, maxPositionPct: Math.max(0, (room / cfg.capital) * 100) });
    const riskRs = size.stopLossRs; // positive rupees lost at the stop, incl. charges
    if (size.qty <= 0) { skip('no room under cash reserve / liquidity cap'); continue; }
    if (((risk + riskRs) / cfg.capital) * 100 > cfg.maxOpenRiskPct) { skip(`would exceed ${cfg.maxOpenRiskPct}% total open risk`); continue; }
    if (sector && ((sectorVal.get(sector) ?? 0) + size.amount) / cfg.capital * 100 > cfg.maxSectorPct) { skip(`would exceed ${cfg.maxSectorPct}% in ${sector}`); continue; }
    lines.push({ plan: p, size, sector });
    deployed += size.amount;
    risk += riskRs;
    positions++;
    if (sector) {
      sectorVal.set(sector, (sectorVal.get(sector) ?? 0) + size.amount);
      sectorCnt.set(sector, (sectorCnt.get(sector) ?? 0) + 1);
    }
  }
  return { lines, skipped, deployed, cash: cfg.capital - deployed, openRiskPct: (risk / cfg.capital) * 100 };
}
