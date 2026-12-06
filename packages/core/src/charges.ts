/**
 * Indian equity DELIVERY charges. Defaults follow published NSE/Upstox rates but ARE CONFIGURABLE and should be
 * checked against Upstox's Brokerage Details API before trusting rupee-exact numbers.
 */
export interface ChargeConfig {
  brokerageFlat: number; // Rs per executed order cap
  brokeragePct: number; // fraction of value; brokerage = min(flat, pct * value)
  sttPct: number; // delivery: both sides
  exchangePct: number; // NSE transaction charge
  sebiPct: number; // Rs 10 per crore
  gstPct: number; // on brokerage + exchange + SEBI
  stampBuyPct: number; // buy side only
  dpSell: number; // depository charge per scrip per sell day, incl. GST
}

export const DEFAULT_CHARGES: ChargeConfig = {
  brokerageFlat: 20,
  brokeragePct: 0.025,
  sttPct: 0.001,
  exchangePct: 0.0000297,
  sebiPct: 0.000001,
  gstPct: 0.18,
  stampBuyPct: 0.00015,
  dpSell: 18.5,
};

export function sideCharges(side: 'BUY' | 'SELL', value: number, c: ChargeConfig = DEFAULT_CHARGES): number {
  if (value <= 0) return 0;
  const brokerage = Math.min(c.brokerageFlat, c.brokeragePct * value);
  const exchange = c.exchangePct * value;
  const sebi = c.sebiPct * value;
  const gst = c.gstPct * (brokerage + exchange + sebi);
  const stt = c.sttPct * value;
  const stamp = side === 'BUY' ? c.stampBuyPct * value : 0;
  const dp = side === 'SELL' ? c.dpSell : 0;
  return brokerage + exchange + sebi + gst + stt + stamp + dp;
}

export const roundTripCharges = (qty: number, entry: number, exit: number, c: ChargeConfig = DEFAULT_CHARGES) =>
  sideCharges('BUY', qty * entry, c) + sideCharges('SELL', qty * exit, c);
