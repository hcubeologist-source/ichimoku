/**
 * One explanation per metric, shown behind every ⓘ button in the web app and returned by the MCP tool
 * `explain_metrics`, so a person and an AI agent read the same definition. `how` says exactly how the number is
 * computed; `use` says how to act on it. Keep these in step with the code they describe.
 */
import { EXTENDED_PCT, START_RULES } from './momentum';

export interface MetricInfo {
  label: string;
  /** One line: what the number is. */
  what: string;
  /** How it is calculated, with the real thresholds. */
  how: string;
  /** How to read it when deciding. */
  use: string;
}

export const GLOSSARY = {
  stock: {
    label: 'Stock',
    what: 'Symbol, size (Large, Mid, Small) and liquidity. Hover a symbol for the company name.',
    how: 'Size comes from NSE’s official index lists, refreshed after each half-yearly rebalance: Nifty 100 = Large, Nifty Midcap 150 = Mid, everything else Small (ETFs and funds are Small). Liquidity: a ◐ marks Okay (Rs 5-20 crore traded a day) and ○ marks Poor (below Rs 5 crore); no mark means Good.',
    use: 'Poor liquidity means wide spreads and slippage: the trade plans never allow it. Sorting this column orders by traded value.',
  },
  price: {
    label: 'Price · today',
    what: 'Last traded price and the change from the previous session’s close.',
    how: 'Live quotes for the whole scan are fetched once for everyone (about every 10 seconds) and shared, so prices on every page agree. Change = price − previous close. Outside market hours it is the last close.',
    use: 'A big day move is not a signal on its own; check the stage and volume first.',
  },
  score: {
    label: 'Ichimoku score',
    what: 'Trend quality from −7 (strong downtrend) to +7 (strong uptrend).',
    how: 'Five weighted conditions: price above the cloud +2 (below −2); Tenkan above Kijun +2 (below −1); future cloud green +1 (red −1); volume above 1.2× normal +1 (1.0-1.2× +½); price within 0-6% of Kijun +1. Shown in whole points. During market hours the live score is computed from the current price (provisional until the 15:30 close); the score at the last close is shown under it. Sorting uses the number you see.',
    use: '6-7 strong, 4-5 watch, 2-3 building, below 2 no long trade. A live score that jumps above the close score is an early sign of momentum.',
  },
  stage: {
    label: 'Stage',
    what: 'Where the stock is in its move: early, mid or late.',
    how: `Starting: conditions held for the first time on the last close, or the score rose 3+ points in 5 sessions, or live momentum is starting today (marked ⚡). Fresh: confirmed on two closes, 2-5 sessions old. Pullback: older trend back within 0-2% of Kijun. Trending: older trend 2-${EXTENDED_PCT}% from Kijun. Extended: more than ${EXTENDED_PCT}% from Kijun. Building: leaning but not confirmed. Sorting orders early stages first.`,
    use: 'Starting and Fresh are where moves begin; Pullback is a low-risk re-entry; Extended is late (the stop is far, do not chase).',
  },
  momentum: {
    label: 'Momentum (5d)',
    what: 'How many score points the stock gained or lost over the last 5 sessions.',
    how: 'Score at the last close minus the score 5 sessions earlier, from the daily snapshot. During the session the live score is used for today.',
    use: '+3 or more means a trend is forming quickly: the earliest point to look at a stock. A high score with 0 change is an established trend.',
  },
  volume: {
    label: 'Volume',
    what: 'Volume compared with a normal day (RVOL).',
    how: 'During the session: today’s volume so far, projected to a full day (volume is front-loaded, so the projection uses a t^0.7 curve), divided by the 20-session average. After the close: the last session’s RVOL. Early in the session the projection is noisy.',
    use: 'Above 1.5× confirms a move; a breakout on below-normal volume often fails.',
  },
  start: {
    label: 'Momentum starting (live)',
    what: 'Stocks whose trend is turning right now, before the move has run.',
    how: `During market hours, from the live price: price broke through the cloud today, or the live score is ${START_RULES.minScore}+ and ${START_RULES.minLift}+ points above the last close, or a Starting setup extends today. Only when volume is at least ${START_RULES.minRvol}× normal, today’s move is between ${START_RULES.minDayPct}% and ${START_RULES.maxDayPct}% (moving, but not already spent), price is within ${EXTENDED_PCT}% of Kijun and liquidity is not poor. Mirror rules for downtrends.`,
    use: 'An early alert, not a confirmed signal: it can fail by the close. Wait for the close to confirm, or size small and use the stop.',
  },
  upside: {
    label: 'Upside · by',
    what: 'How far this stock typically ran after its own past signals, and by when.',
    how: 'From a backtest of every past signal on this stock (about 4 years): the average best high reached after entry before the stop or a 10-session time exit, shrunk towards the average of all stocks so a few lucky trades do not inflate it. The date counts trading sessions from the last close.',
    use: 'An average of best highs, not a target that will be hit. Compare it with Risk.',
  },
  risk: {
    label: 'Risk',
    what: 'Distance from the price to the stop, in %.',
    how: 'Stop = just under Kijun (−0.3%) or 1.75× ATR below the price, whichever is tighter; the trade plan’s own stop when a plan exists. Never closer than one ATR (a normal day’s range) and 1%, because a tighter stop is hit by noise.',
    use: 'Your position size should make this loss acceptable. Lower is better for the same upside.',
  },
  rr: {
    label: 'Reward : risk',
    what: 'Upside divided by risk.',
    how: 'Upside % ÷ Risk %. 2× means the typical gain is twice the loss at the stop.',
    use: 'Prefer 1.5× and above. Below 1× the stop is further than the typical gain.',
  },
  win: {
    label: 'Win chance',
    what: 'How often this stock’s past signals worked.',
    how: 'Share of past signals that reached +5% before hitting the stop, shrunk towards all stocks. The sample size is in the tooltip.',
    use: 'Above 40% is good for this system. Combine with Reward: a 30% win rate needs a big reward to pay.',
  },
  rank: {
    label: 'Score',
    what: 'Overall setup score 0-100: which stocks deserve attention first. (Not the same as the Ichimoku 0-7 trend score, which is one part of it.)',
    how: 'Ichimoku score (up to 30) + confirmed (15) + close to Kijun (up to 15) + size and liquidity (up to 15, large heavily traded names most) + relative volume (up to 10) + fresh setup (up to 10) + score rising fast (5) − extended (10). Poor liquidity −30. Bearish stocks get 0. Click a score to see its parts.',
    use: 'The default order. A good first pass; then sort by any column.',
  },
  since: {
    label: 'Since signal',
    what: 'Move since the current setup started.',
    how: 'Price now vs the close on the day all the trend conditions first held (the setup start).',
    use: 'A large gain since the signal means you are late to the move.',
  },
  // F&O
  play: {
    label: 'How to play',
    what: 'Buy options, sell options or trade futures.',
    how: 'Buy options: you pay a premium for a call (up) or put (down); risk is limited to the premium, but the move must come before expiry, so early-stage setups with momentum suit it best. Sell options: you collect a premium on a strike beyond the stop; you win if price stays on the right side until expiry, so established trends with a wide cushion suit it best; losses are open-ended. Futures: one lot moves rupee for rupee with the stock; stop and target are the stock levels.',
    use: 'Pick the play that matches your view and your risk appetite, then pick the direction.',
  },
  fit: {
    label: 'Fit',
    what: 'How well the setup suits the chosen play, 0-100.',
    how: 'Buying options: stage (Starting 30, Fresh 25, Pullback 15, Trending 10) + win chance (up to 25) + reward:risk (up to 20) + the typical move fitting inside expiry (10) + volume (10) + liquidity (5). Selling options: confirmed trend (25) + established, 3+ sessions (10) + not extended (10) + cushion to the strike (up to 25, in ATRs) + time decay, 15 sessions or less to expiry (10) + win chance (up to 20); extended −20. Futures: as buying options. The parts are in the tooltip.',
    use: 'The default order on the F&O page. 60+ is a good fit, below 40 is weak.',
  },
  strike: {
    label: 'Strike',
    what: 'The option strike the idea uses.',
    how: 'Buying: the at-the-money strike (nearest listed strike to the price). Selling: the first listed strike beyond the stop (below it for puts, above it for calls), so price must break the stop before the option goes in the money.',
    use: 'Check the premium and open interest in the option chain (expand the row) before trading.',
  },
  cushion: {
    label: 'Cushion',
    what: 'How far price can move against a sold option before it is in the money.',
    how: 'Distance from the price to the sold strike, in % and in ATRs (normal daily ranges).',
    use: 'Above 2 ATR is comfortable, below 1 ATR is tight. The strike sits beyond the trend’s stop.',
  },
  expiry: {
    label: 'Expiry',
    what: 'The contract month used and the trading sessions left.',
    how: 'Near month, unless the typical move comes after its expiry (buyers, futures) or fewer than 3 sessions are left (sellers): then the next month. Lot sizes come from the exchange contract and can differ by month.',
    use: 'Option buyers need time; option sellers benefit from time decay close to expiry.',
  },
  lot: {
    label: 'Per lot',
    what: 'Rupee figures for one lot.',
    how: 'Contract value = price × lot size. Futures risk = value × risk %; reward = value × upside %. For options, the premium per lot is shown in the option chain when available. Margin is set by the exchange and your broker (often 15-25% of contract value for futures and option selling).',
    use: 'Size so the loss at the stop is a small part of your capital. A stop does not protect against a gap.',
  },
  premium: {
    label: 'Premium',
    what: 'Live option price from the option chain.',
    how: 'Last traded price, bid/ask, open interest and IV from Upstox’s option chain for that strike and expiry. PoP (probability of profit) is Upstox’s estimate. Per lot = premium × lot size.',
    use: 'Buyers lose at most the premium; sellers keep it only if price stays beyond the strike. Avoid strikes with low open interest or a wide spread.',
  },
} satisfies Record<string, MetricInfo>;

export type MetricId = keyof typeof GLOSSARY;
