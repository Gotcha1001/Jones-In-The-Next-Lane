"use client";

import { Briefcase, Clock, DollarSign, PiggyBank } from "lucide-react";
import {
  ECONOMY_PHASES,
  formatPct,
  pctFromNormal,
  type PhaseTone,
} from "@/lib/game/data/economy";
import { energyStatus } from "@/lib/game/engine";
import type { EconomyPoint } from "@/lib/game/validators";
import { PlayerAvatar } from "../PlayerAvatar";
import { useGame } from "./GameContext";
import { Stat } from "./ui";
import { useEconomy } from "@/hooks/useEconomy";

// Inline style on purpose: html[data-glow="off"] strips any [style*="text-shadow"]
const GLOW_TEXT = {
  textShadow:
    "0 0 10px color-mix(in oklab, var(--accent-400) 70%, transparent)",
} as const;

export function PlayersStrip() {
  const { core } = useGame();
  return (
    <div className="flex gap-2 overflow-x-auto p-1">
      {core.players.map((p) => {
        const active = p.seat === core.currentSeat;
        return (
          <div
            key={p.seat}
            className={`flex min-w-[150px] items-center gap-2 rounded-xl border p-2 transition ${
              active
                ? "border-cyan-400 bg-cyan-500/10 shadow-[0_0_16px_-4px_color-mix(in_oklab,var(--accent-400)_60%,transparent)]"
                : "border-cyan-400/20 bg-card opacity-80"
            }`}
          >
            <PlayerAvatar src={p.avatar} name={p.name} size={36} />
            <div className="min-w-0 text-xs">
              <p
                className={`truncate font-semibold ${active ? "text-cyan-300" : ""}`}
                style={active ? GLOW_TEXT : undefined}
              >
                {p.name}
                {active && " 🎲"}
              </p>
              <p className="text-cyan-200/70">
                Wk {p.week} ·{" "}
                <span className="text-cyan-300">
                  ${Math.round(p.cash).toLocaleString()}
                </span>
              </p>
            </div>
          </div>
        );
      })}
    </div>
  );
}

export function StatsPanel() {
  const { player, core } = useGame();
  const tired = energyStatus(player.energy);
  return (
    <div className="accent-card rounded-2xl bg-card p-4">
      <div className="mb-3 flex items-center gap-3">
        <PlayerAvatar src={player.avatar} name={player.name} size={48} />
        <div>
          <p className="font-bold text-cyan-300" style={GLOW_TEXT}>
            {player.name}
          </p>
          <p className="flex items-center gap-1 text-xs text-cyan-200/70">
            <Briefcase size={12} className="text-cyan-400" />{" "}
            {player.jobTitle ?? "Unemployed"}
          </p>
        </div>
        <div className="ml-auto text-right text-xs text-cyan-200/70">
          <p>Week {player.week}</p>
          <p>Round {core.round}</p>
        </div>
      </div>
      <div className="mb-3 grid grid-cols-2 gap-2 text-sm">
        <p className="flex items-center gap-1">
          <DollarSign size={14} className="text-cyan-400" />{" "}
          <strong className="text-cyan-300">
            {player.cash.toLocaleString(undefined, {
              maximumFractionDigits: 2,
            })}
          </strong>
        </p>
        <p className="flex items-center gap-1">
          <PiggyBank size={14} className="text-fuchsia-400" />{" "}
          <strong className="text-fuchsia-300">
            {player.bankAccount.savings.toLocaleString()}
          </strong>
        </p>
      </div>
      {/* Bars keep their own colours on purpose: they're how you tell six stats apart */}
      <div className="space-y-2">
        <Stat
          label="Time used"
          value={100 - player.timeLeft}
          max={100}
          color="bg-sky-500"
        />
        <Stat
          label="Happiness"
          value={player.happiness}
          max={100}
          color="bg-pink-500"
        />
        <Stat
          label="Health"
          value={player.relationship.health}
          max={100}
          color="bg-red-500"
        />
        <Stat
          label="Energy"
          value={player.energy}
          max={100}
          color="bg-amber-400"
        />
        {tired && (
          <p className="text-[11px] text-amber-300">
            {tired.label}: -{tired.penaltyPct}% pay and study gains. Eat or rest
            to recover.
          </p>
        )}
        <Stat
          label="Education"
          value={player.education}
          max={100}
          color="bg-blue-500"
        />
        <Stat
          label="Experience"
          value={player.experience}
          max={100}
          color="bg-purple-500"
        />
      </div>
      <p className="mt-3 flex items-center gap-1 text-[11px] text-cyan-300/70">
        <Clock size={11} /> Possessions:{" "}
        {player.possessions.length ? player.possessions.join(", ") : "none yet"}
      </p>
    </div>
  );
}

const TONE_BADGE: Record<PhaseTone, string> = {
  good: "border-emerald-400/50 bg-emerald-500/10 text-emerald-300",
  bad: "border-rose-400/50 bg-rose-500/10 text-rose-300",
  warn: "border-amber-400/50 bg-amber-500/10 text-amber-300",
  neutral: "border-cyan-400/40 bg-cyan-500/10 text-cyan-300",
};

/** Cost of living vs. wages over the last rounds, with a dashed "normal" line. */
function EconomySparkline({ history }: { history: readonly EconomyPoint[] }) {
  if (history.length < 2) return null;
  const W = 220;
  const H = 56;
  const PAD = 4;
  const values = history.flatMap((h) => [h.price, h.wage]).concat([1]);
  const lo = Math.min(...values) - 0.05;
  const hi = Math.max(...values) + 0.05;
  const x = (i: number): number =>
    PAD + (i / (history.length - 1)) * (W - PAD * 2);
  const y = (v: number): number =>
    H - PAD - ((v - lo) / (hi - lo)) * (H - PAD * 2);
  const line = (pick: (h: EconomyPoint) => number): string =>
    history
      .map(
        (h, i) =>
          `${i === 0 ? "M" : "L"}${x(i).toFixed(1)},${y(pick(h)).toFixed(1)}`,
      )
      .join(" ");
  return (
    <svg
      viewBox={`0 0 ${W} ${H}`}
      className="h-14 w-full"
      role="img"
      aria-label="Prices and wages over recent rounds"
    >
      <line
        x1={PAD}
        x2={W - PAD}
        y1={y(1)}
        y2={y(1)}
        stroke="currentColor"
        strokeOpacity={0.25}
        strokeDasharray="3 3"
      />
      <path
        d={line((h) => h.price)}
        fill="none"
        stroke="#fb7185"
        strokeWidth={2}
        strokeLinejoin="round"
      />
      <path
        d={line((h) => h.wage)}
        fill="none"
        stroke="#34d399"
        strokeWidth={2}
        strokeLinejoin="round"
      />
    </svg>
  );
}

function Arrow({ pct }: { pct: number }) {
  if (Math.abs(pct) < 0.1) return <span className="text-cyan-200/60">▬</span>;
  return pct > 0 ? (
    <span className="text-emerald-400">▲</span>
  ) : (
    <span className="text-rose-400">▼</span>
  );
}

/** The shared economy: today's cost of living and wages, and where they're heading. */
export function EconomyPanel() {
  const { eco } = useEconomy();
  const def = ECONOMY_PHASES[eco.phase];
  const pricePct = pctFromNormal(eco.priceIndex);
  const wagePct = pctFromNormal(eco.wageIndex);
  // What one pay packet buys compared with the start of the game.
  const buyingPower = Math.round((eco.wageIndex / eco.priceIndex) * 100);
  return (
    <div className="accent-card rounded-2xl bg-card p-4">
      <div className="mb-2 flex items-center justify-between gap-2">
        <p className="font-mono text-[11px] font-bold uppercase tracking-[0.25em] text-cyan-300">
          Economy
        </p>
        <span
          className={`rounded-full border px-2 py-0.5 text-[11px] font-semibold ${TONE_BADGE[def.tone]}`}
        >
          {def.emoji} {def.label}
        </span>
      </div>
      <p className="mb-3 text-[11px] leading-snug text-cyan-100/70">
        {def.summary}
      </p>
      <div className="grid grid-cols-2 gap-2 text-xs">
        <div className="rounded-lg border border-rose-400/30 bg-rose-500/5 p-2">
          <p className="text-[10px] uppercase tracking-wider text-rose-200/70">
            Prices
          </p>
          <p className="font-mono text-sm font-bold text-rose-300">
            {formatPct(pricePct)}
          </p>
          <p className="text-[10px] text-cyan-100/60">
            <Arrow pct={eco.priceChange} /> {formatPct(eco.priceChange, 1)} last
            round
          </p>
        </div>
        <div className="rounded-lg border border-emerald-400/30 bg-emerald-500/5 p-2">
          <p className="text-[10px] uppercase tracking-wider text-emerald-200/70">
            Wages
          </p>
          <p className="font-mono text-sm font-bold text-emerald-300">
            {formatPct(wagePct)}
          </p>
          <p className="text-[10px] text-cyan-100/60">
            <Arrow pct={eco.wageChange} /> {formatPct(eco.wageChange, 1)} last
            round
          </p>
        </div>
      </div>
      <div className="mt-2 text-cyan-200/60">
        <EconomySparkline history={eco.history} />
        <p className="flex items-center justify-between text-[10px]">
          <span>
            <span className="text-rose-400">━</span> prices{" "}
            <span className="ml-1 text-emerald-400">━</span> wages
          </span>
          <span>
            Pay buys{" "}
            <strong
              className={
                buyingPower >= 100 ? "text-emerald-300" : "text-rose-300"
              }
            >
              {buyingPower}%
            </strong>{" "}
            of normal
          </span>
        </p>
      </div>
    </div>
  );
}
