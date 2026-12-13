"use client";

import { useGame } from "@/app/components/game/GameContext";
/**
 * Client-side window onto the shared economy (see lib/game/data/economy.ts).
 *
 *   const { price, wage } = useEconomy();
 *   price(shopItem.price)   // what it costs TODAY
 *
 * The server always charges the same numbers (the engine reads the same
 * economy from the game state), so what the UI shows is what you pay.
 */
import {
  formatPct,
  getEconomy,
  pctFromNormal,
  priceMood,
  scalePrice,
  scaleWage,
} from "@/lib/game/data/economy";
import type { Economy } from "@/lib/game/validators";

export interface EconomyApi {
  readonly eco: Economy;
  /** Today's price for something that normally costs `base`. */
  readonly price: (base: number) => number;
  /** Today's pay for a salary that is normally `base`. */
  readonly wage: (base: number) => number;
}

export function useEconomy(): EconomyApi {
  const { core } = useGame();
  const eco = getEconomy(core);
  return {
    eco,
    price: (base) => scalePrice(base, eco),
    wage: (base) => scaleWage(base, eco),
  };
}

/**
 * A price tag. At normal prices it is just "$40"; when the economy has moved
 * it shows today's price (green when cheaper, red when dearer) with the normal
 * price struck through beside it.
 */
export function Price({ base }: { base: number }) {
  const { price } = useEconomy();
  const now = price(base);
  if (now === base) return <>${now.toLocaleString()}</>;
  const cheaper = now < base;
  return (
    <>
      <span className={cheaper ? "text-emerald-300" : "text-rose-300"}>
        ${now.toLocaleString()}
      </span>{" "}
      <s className="text-[10px] opacity-50">${base.toLocaleString()}</s>
    </>
  );
}

/** A salary tag: green when pay is above normal, red when below. */
export function Wage({ base }: { base: number }) {
  const { wage } = useEconomy();
  const now = wage(base);
  if (now === base) return <>${now.toLocaleString()}</>;
  const higher = now > base;
  return (
    <>
      <span className={higher ? "text-emerald-300" : "text-rose-300"}>
        ${now.toLocaleString()}
      </span>{" "}
      <s className="text-[10px] opacity-50">${base.toLocaleString()}</s>
    </>
  );
}

/**
 * A one-line banner for shop and office screens: how today's prices (and,
 * with `showWages`, pay) compare with normal. Renders nothing when the economy
 * is close to normal so calm stretches stay uncluttered.
 */
export function PriceNote({
  showPrices = true,
  showWages = false,
}: {
  showPrices?: boolean;
  showWages?: boolean;
}) {
  const { eco } = useEconomy();
  const pricePct = pctFromNormal(eco.priceIndex);
  const wagePct = pctFromNormal(eco.wageIndex);
  const pricesMoved = showPrices && Math.abs(pricePct) >= 4;
  const wagesMoved = showWages && Math.abs(wagePct) >= 4;
  if (!pricesMoved && !wagesMoved) return null;
  const mood = priceMood(eco);
  const bad = pricesMoved ? mood.tone === "pricey" : wagePct < 0;

  return (
    <p
      className={`mb-3 rounded-lg border px-3 py-2 text-xs ${
        bad
          ? "border-rose-400/40 bg-rose-500/10 text-rose-200"
          : "border-emerald-400/40 bg-emerald-500/10 text-emerald-200"
      }`}
    >
      {pricesMoved && (
        <span>
          {mood.tone === "pricey" ? "🔥" : "🏷️"} {mood.label}:{" "}
          <strong>{formatPct(pricePct)}</strong> vs. normal.{" "}
        </span>
      )}
      {showWages && wagesMoved && (
        <span>
          {wagePct < 0 ? "📉" : "📈"} Wages are{" "}
          <strong>{formatPct(wagePct)}</strong> vs. normal.
        </span>
      )}
    </p>
  );
}
