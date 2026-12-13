/**
 * lib/game/data/economy.ts
 * ─────────────────────────────────────────────────────────────────────────────
 * The living economy of Jones in the Next Lane.
 *
 * Two shared numbers drive everything:
 *   • priceIndex – multiplies the cost of EVERYTHING (shops, meals, rent,
 *                  tuition, dates, the doctor…). 1.00 = the normal price list.
 *   • wageIndex  – multiplies every SALARY. 1.00 = the normal pay.
 *
 * They move once per round (after every player has had their week) through a
 * small set of "phases". A phase begins with a sudden jolt, runs for a few
 * rounds, then hands over to another phase, so the economy keeps surprising
 * you:
 *
 *   stable ─► recession ─► recovery ─► boom ─► INFLATION ─► correction ─► …
 *
 *   recession  wages and prices both fall, wages faster (cash is king, but
 *              you earn less)
 *   inflation  prices jump overnight, wages lag behind (cash melts)
 *   boom       wages race ahead of prices (the best time to work)
 *
 * On top of the phases, random one-off SHOCKS (supply crunch, price war, hiring
 * freeze, pay-rise wave) can hit in any phase.
 *
 * Pure & deterministic: randomness is injected, nothing here touches the DB.
 */
import type {
  Economy,
  EconomyNews,
  EconomyPhase,
  EconomyPoint,
} from "../validators";

// ── Tuning ──────────────────────────────────────────────────────────────────
export const PRICE_INDEX_MIN = 0.5;
export const PRICE_INDEX_MAX = 3;
export const WAGE_INDEX_MIN = 0.55;
export const WAGE_INDEX_MAX = 2.5;
/** Most history points kept for the sparkline. */
export const ECONOMY_HISTORY_LENGTH = 16;
/** Chance per round (outside a phase change) of a one-off shock. */
export const SHOCK_CHANCE = 0.12;
/** The first rounds are calm so new players can learn the ropes. */
export const OPENING_CALM_ROUNDS = 3;
/**
 * Pull back toward "normal": the further an index has strayed from 1, the more
 * of a nudge (max ±MEAN_REVERSION_CAP %) the next round gives it back. Keeps
 * the economy swinging around the starting price list instead of running away.
 */
const MEAN_REVERSION_STRENGTH = 10;
const MEAN_REVERSION_CAP = 4;

type Range = readonly [number, number];
export type PhaseTone = "good" | "bad" | "warn" | "neutral";

export interface PhaseDef {
  readonly label: string;
  readonly emoji: string;
  readonly tone: PhaseTone;
  /** Headline when the phase begins. */
  readonly onsetTitle: string;
  /** Plain-English description (HUD & rules page). */
  readonly summary: string;
  /** Rounds the phase lasts (inclusive range, hidden from players). */
  readonly duration: Range;
  /** Per-round drift of prices / wages, in %. */
  readonly priceDrift: Range;
  readonly wageDrift: Range;
  /** One-off extra jolt on the very first round of the phase, in %. */
  readonly entryPrice?: Range;
  readonly entryWage?: Range;
  /** Multiplier on the bank's savings rate (central bank cuts / hikes). */
  readonly interestMult: number;
  /** Extra % the stock market drifts each round in this phase. */
  readonly stockDrift: number;
  readonly headlines: readonly string[];
  /** What can come next, with weights. */
  readonly next: readonly (readonly [EconomyPhase, number])[];
}

export const ECONOMY_PHASES: Record<EconomyPhase, PhaseDef> = {
  stable: {
    label: "Steady",
    emoji: "⚖️",
    tone: "neutral",
    onsetTitle: "Things settle down",
    summary: "Prices and wages barely move.",
    duration: [3, 6],
    priceDrift: [-1.5, 2],
    wageDrift: [-1, 2],
    interestMult: 1,
    stockDrift: 0,
    headlines: [
      "The dust settles: prices and pay hold steady for now.",
      "Analysts call the economy 'boringly healthy'. Enjoy it while it lasts.",
    ],
    next: [
      ["recession", 25],
      ["inflation", 20],
      ["boom", 25],
      ["stable", 30],
    ],
  },
  recession: {
    label: "Recession",
    emoji: "📉",
    tone: "bad",
    onsetTitle: "Recession hits!",
    summary:
      "Employers slash pay and shops cut prices, but wages fall faster than prices.",
    duration: [3, 5],
    priceDrift: [-6, -2],
    wageDrift: [-12, -5],
    entryPrice: [-8, -4],
    entryWage: [-6, -3],
    interestMult: 0.5,
    stockDrift: -3,
    headlines: [
      "Factories shut overnight. Pay is slashed across the city, and shelves get cheaper.",
      "Markets panic: employers cut wages and shops slash prices to stay afloat.",
      "Layoffs everywhere. Everything is on sale, but fewer people can afford it.",
    ],
    next: [
      ["recovery", 70],
      ["inflation", 30],
    ],
  },
  recovery: {
    label: "Recovery",
    emoji: "🌱",
    tone: "good",
    onsetTitle: "The economy wakes up",
    summary: "Wages climb back faster than prices.",
    duration: [2, 4],
    priceDrift: [0, 3],
    wageDrift: [2, 6],
    interestMult: 0.75,
    stockDrift: 2,
    headlines: [
      "Hiring picks up and pay packets start to grow again.",
      "Confidence returns: employers raise wages, prices creep up gently.",
    ],
    next: [
      ["stable", 40],
      ["boom", 40],
      ["inflation", 20],
    ],
  },
  boom: {
    label: "Boom",
    emoji: "🚀",
    tone: "good",
    onsetTitle: "Boom time!",
    summary: "Wages surge and prices rise more slowly: a great time to work.",
    duration: [2, 4],
    priceDrift: [2, 5],
    wageDrift: [4, 9],
    entryWage: [3, 6],
    interestMult: 1.25,
    stockDrift: 3,
    headlines: [
      "Hiring frenzy! Employers bid up wages to win workers.",
      "Everyone is spending and everyone is hiring. Pay rises are the talk of the town.",
    ],
    next: [
      ["inflation", 45],
      ["stable", 25],
      ["recession", 30],
    ],
  },
  inflation: {
    label: "Inflation surge",
    emoji: "🔥",
    tone: "bad",
    onsetTitle: "Prices skyrocket!",
    summary:
      "Prices jump overnight and keep climbing while pay lags far behind.",
    duration: [2, 4],
    priceDrift: [6, 12],
    wageDrift: [1, 4],
    entryPrice: [12, 25],
    interestMult: 1.5,
    stockDrift: -1,
    headlines: [
      "Prices spike overnight! Every shop reprices while paychecks lag behind.",
      "Supply chains snap: the cost of living leaps and wages cannot keep up.",
      "Shopkeepers rip down the old price tags. Everything costs more today.",
    ],
    next: [
      ["correction", 60],
      ["recession", 40],
    ],
  },
  correction: {
    label: "Cooling off",
    emoji: "🧊",
    tone: "warn",
    onsetTitle: "The bubble cools",
    summary:
      "Interest rates bite and prices ease off their highs while pay stalls.",
    duration: [2, 3],
    priceDrift: [-8, -3],
    wageDrift: [-3, 1],
    interestMult: 1.5,
    stockDrift: -1,
    headlines: [
      "The central bank hikes rates hard: prices ease off their highs.",
      "Demand cools. Shops cut prices but employers freeze pay.",
    ],
    next: [
      ["stable", 60],
      ["recession", 25],
      ["recovery", 15],
    ],
  },
};

// ── Random one-off shocks ───────────────────────────────────────────────────
interface ShockDef {
  readonly title: string;
  readonly text: string;
  readonly price?: Range;
  readonly wage?: Range;
}
const SHOCKS: readonly ShockDef[] = [
  {
    title: "Supply crunch!",
    text: "A shipping disaster empties the shelves and prices jump overnight.",
    price: [8, 15],
  },
  {
    title: "Price war!",
    text: "The big retailers slash prices to win customers. Bargains everywhere.",
    price: [-12, -6],
  },
  {
    title: "Hiring freeze",
    text: "Employers tighten their belts and quietly cut pay.",
    wage: [-8, -5],
  },
  {
    title: "Pay-rise wave",
    text: "Unions win big: salaries jump across the city.",
    wage: [5, 8],
  },
];

// ── Construction ────────────────────────────────────────────────────────────
export function createEconomy(round = 1): Economy {
  return {
    phase: "stable",
    roundsLeft: OPENING_CALM_ROUNDS,
    priceIndex: 1,
    wageIndex: 1,
    priceChange: 0,
    wageChange: 0,
    history: [{ round, price: 1, wage: 1 }],
  };
}

/** The game's economy, or a steady one for saves made before it existed. */
export function getEconomy(core: {
  readonly economy?: Economy | undefined;
  readonly round?: number;
}): Economy {
  return core.economy ?? createEconomy(core.round ?? 1);
}

// ── Reading the economy (prices, wages, rates) ──────────────────────────────
/** What `base` costs right now. Free things stay free; nothing costs < $1. */
export function scalePrice(base: number, eco?: Economy): number {
  if (base <= 0) return base;
  return Math.max(1, Math.round(base * (eco?.priceIndex ?? 1)));
}

/** What a salary of `base` pays right now. */
export function scaleWage(base: number, eco?: Economy): number {
  if (base <= 0) return base;
  return Math.max(1, Math.round(base * (eco?.wageIndex ?? 1)));
}

/** Multiplier on the bank's savings rate in the current phase. */
export function interestMultiplier(eco?: Economy): number {
  return eco ? ECONOMY_PHASES[eco.phase].interestMult : 1;
}

/** Stock-market drift (in %) for the current phase. */
export function stockDriftFor(eco?: Economy): number {
  return eco ? ECONOMY_PHASES[eco.phase].stockDrift : 0;
}

/** "+23%" / "-8%" / "0%" relative to normal (1.00). */
export function pctFromNormal(index: number): number {
  return Math.round((index - 1) * 100);
}

export function formatPct(pct: number, digits = 0): string {
  const rounded = Number(pct.toFixed(digits));
  return `${rounded > 0 ? "+" : ""}${rounded.toFixed(digits)}%`;
}

/** How shoppers would describe today's prices. */
export function priceMood(eco?: Economy): {
  label: string;
  tone: "cheap" | "normal" | "pricey";
} {
  const pct = pctFromNormal(eco?.priceIndex ?? 1);
  if (pct <= -15) return { label: "Bargain prices", tone: "cheap" };
  if (pct <= -4) return { label: "Cheaper than usual", tone: "cheap" };
  if (pct >= 40) return { label: "Extremely expensive", tone: "pricey" };
  if (pct >= 15) return { label: "Very expensive", tone: "pricey" };
  if (pct >= 4) return { label: "Pricier than usual", tone: "pricey" };
  return { label: "Normal prices", tone: "normal" };
}

// ── Stepping the economy ────────────────────────────────────────────────────
const clamp = (n: number, min: number, max: number): number =>
  Math.max(min, Math.min(max, n));
const between = (rng: () => number, [lo, hi]: Range): number =>
  lo + rng() * (hi - lo);
const betweenInt = (rng: () => number, [lo, hi]: Range): number =>
  lo + Math.floor(rng() * (hi - lo + 1));
const round3 = (n: number): number => Math.round(n * 1000) / 1000;
const round1 = (n: number): number => Math.round(n * 10) / 10;
const pick = <T>(rng: () => number, arr: readonly T[]): T =>
  arr[Math.min(arr.length - 1, Math.floor(rng() * arr.length))];

function pickNextPhase(current: EconomyPhase, rng: () => number): EconomyPhase {
  const options = ECONOMY_PHASES[current].next;
  const total = options.reduce((s, [, w]) => s + w, 0);
  let roll = rng() * total;
  for (const [phase, weight] of options) {
    roll -= weight;
    if (roll < 0) return phase;
  }
  return options[options.length - 1][0];
}

export interface EconomyStep {
  readonly economy: Economy;
  /** Set when a new phase began or a shock hit this round. */
  readonly news: EconomyNews | null;
  readonly phaseChanged: boolean;
}

/**
 * Advance the economy by one round. `round` is the round that is STARTING.
 * Call it exactly once per round.
 */
export function stepEconomy(
  eco: Economy,
  round: number,
  rng: () => number,
): EconomyStep {
  let phase = eco.phase;
  let roundsLeft = eco.roundsLeft - 1;
  let phaseChanged = false;
  if (roundsLeft <= 0) {
    phase = pickNextPhase(eco.phase, rng);
    roundsLeft = betweenInt(rng, ECONOMY_PHASES[phase].duration);
    phaseChanged = true;
  }
  const def = ECONOMY_PHASES[phase];

  // Base drift for the round, plus the sudden jolt when a phase begins.
  let priceMove = between(rng, def.priceDrift);
  let wageMove = between(rng, def.wageDrift);
  if (phaseChanged) {
    if (def.entryPrice) priceMove += between(rng, def.entryPrice);
    if (def.entryWage) wageMove += between(rng, def.entryWage);
  }

  // A random one-off shock can land in any round that isn't already a jolt.
  let shock: ShockDef | null = null;
  if (!phaseChanged && rng() < SHOCK_CHANCE) {
    shock = pick(rng, SHOCKS);
    if (shock.price) priceMove += between(rng, shock.price);
    if (shock.wage) wageMove += between(rng, shock.wage);
  }

  // Gentle pull back toward normal so the swings never run away for good.
  priceMove += clamp(
    (1 - eco.priceIndex) * MEAN_REVERSION_STRENGTH,
    -MEAN_REVERSION_CAP,
    MEAN_REVERSION_CAP,
  );
  wageMove += clamp(
    (1 - eco.wageIndex) * MEAN_REVERSION_STRENGTH,
    -MEAN_REVERSION_CAP,
    MEAN_REVERSION_CAP,
  );

  const priceIndex = round3(
    clamp(
      eco.priceIndex * (1 + priceMove / 100),
      PRICE_INDEX_MIN,
      PRICE_INDEX_MAX,
    ),
  );
  const wageIndex = round3(
    clamp(eco.wageIndex * (1 + wageMove / 100), WAGE_INDEX_MIN, WAGE_INDEX_MAX),
  );
  const priceChange = round1((priceIndex / eco.priceIndex - 1) * 100);
  const wageChange = round1((wageIndex / eco.wageIndex - 1) * 100);

  const point: EconomyPoint = { round, price: priceIndex, wage: wageIndex };
  const economy: Economy = {
    phase,
    roundsLeft,
    priceIndex,
    wageIndex,
    priceChange,
    wageChange,
    history: [...eco.history, point].slice(-ECONOMY_HISTORY_LENGTH),
  };

  let news: EconomyNews | null = null;
  if (phaseChanged) {
    news = {
      kind: "phase",
      phase,
      title: def.onsetTitle,
      text: pick(rng, def.headlines),
      priceChange,
      wageChange,
    };
  } else if (shock) {
    news = {
      kind: "shock",
      phase,
      title: shock.title,
      text: shock.text,
      priceChange,
      wageChange,
    };
  }
  return { economy, news, phaseChanged };
}

/** One-line summary used in the activity log. */
export function describeEconomyMove(
  priceChange: number,
  wageChange: number,
): string {
  return `Prices ${formatPct(priceChange, 1)}, wages ${formatPct(wageChange, 1)}.`;
}
