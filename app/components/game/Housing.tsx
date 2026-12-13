"use client";

import { useState } from "react";
import {
  apartmentTiers,
  homeActivities,
  isEnrolled,
  SUBJECTS,
  subjectLevel,
  subjectTuition,
  tierFromRent,
  tierOrder,
  upgradeFee,
} from "@/lib/game/data/services";
import type { HomeActivity } from "@/lib/game/validators";
import { currentRent, RENT_INTERVAL_WEEKS } from "@/lib/game/engine";
import { pawnValue, shopItems } from "@/lib/game/data/items";
import { datingOptions } from "@/lib/game/data/dating";
import { PlayerAvatar } from "../PlayerAvatar";
import { useGame } from "./GameContext";
import { ActionButton, ScreenCard } from "./ui";
import { Price, PriceNote, useEconomy } from "../../../hooks/useEconomy";
import ActivityModal, { type ActivityInfo } from "./ActivityModal";

const ROW =
  "accent-card flex items-center justify-between rounded-xl p-3 transition hover:border-cyan-400/70 hover:shadow-[0_0_14px_var(--accent-400)]";
const TIER =
  "accent-card rounded-xl p-3 transition hover:border-cyan-400/70 hover:shadow-[0_0_14px_var(--accent-400)]";
const TIER_CURRENT =
  "accent-card rounded-xl border-cyan-400 p-3 shadow-[0_0_18px_var(--accent-400)]";
const NAME = "font-medium text-white";
const META = "text-xs text-cyan-300/80";

/* Which home activities open the video pop-up ("meditate" has no video). */
const ACTIVITY_KIND: Partial<Record<HomeActivity, ActivityInfo["kind"]>> = {
  tv: "tv",
  games: "games",
  meditate: "meditate",
};

export function RentalOffice() {
  const { player } = useGame();
  const { eco, price } = useEconomy();
  const { rental } = player;
  // `rentAmount` is the tier's base rent; what you owe floats with prices.
  const rentNow = currentRent(rental.rentAmount, eco);
  const current = rental.hasApartment ? tierFromRent(rental.rentAmount) : null;
  const weeksSince =
    rental.lastPaidWeek !== null ? player.week - rental.lastPaidWeek : 0;
  const nextDue = Math.max(0, RENT_INTERVAL_WEEKS - weeksSince);

  return (
    <ScreenCard
      title="Rental Office"
      subtitle="Rent an apartment, upgrade it, and pay your rent on time. Rent, deposits and fees follow the cost of living."
    >
      <PriceNote />
      {rental.hasApartment ? (
        <p
          className={`mb-3 text-sm ${
            rental.rentDue ? "font-semibold text-red-500" : "text-cyan-100"
          }`}
        >
          {rental.rentDue
            ? `⚠️ Rent of $${rentNow} is overdue — 20% of wages are garnished.`
            : `Your rent is $${rentNow}/month. Next payment due in ${nextDue} week(s).`}
        </p>
      ) : (
        <p className="mb-3 text-sm text-cyan-300/80">
          You don&apos;t have an apartment yet.
        </p>
      )}

      <div className="grid gap-2 sm:grid-cols-3">
        {tierOrder.map((tier) => {
          const t = apartmentTiers[tier];
          const isCurrent = current === tier;
          const below =
            current !== null &&
            tierOrder.indexOf(tier) < tierOrder.indexOf(current);
          const cost = current === null ? t.deposit : upgradeFee(current, tier);
          return (
            <div key={tier} className={isCurrent ? TIER_CURRENT : TIER}>
              <p className="font-semibold text-white">{t.label}</p>
              <p className={META}>
                <Price base={t.rentAmount} />
                /month ·{" "}
                {current === null ? (
                  <>
                    <Price base={t.deposit} /> deposit
                  </>
                ) : (
                  <>
                    <Price base={cost} /> upgrade
                  </>
                )}
              </p>
              <div className="mt-2">
                {current === null ? (
                  <ActionButton
                    action={{ type: "rentApartment", tier }}
                    disabled={player.cash < price(t.deposit)}
                  >
                    Rent
                  </ActionButton>
                ) : isCurrent ? (
                  <span className="accent-gradient-text text-xs font-semibold">
                    Current home
                  </span>
                ) : (
                  <ActionButton
                    action={{ type: "upgradeApartment", tier }}
                    disabled={below || player.cash < price(cost)}
                  >
                    Upgrade
                  </ActionButton>
                )}
              </div>
            </div>
          );
        })}
      </div>

      {rental.hasApartment && (
        <div className="mt-4">
          <ActionButton
            action={{ type: "payRent" }}
            disabled={player.cash < rentNow}
          >
            Pay rent (${rentNow})
          </ActionButton>
        </div>
      )}
    </ScreenCard>
  );
}

export function Apartment() {
  const { player } = useGame();
  const { price } = useEconomy();
  const [activity, setActivity] = useState<ActivityInfo | null>(null);
  // Pure, monotonic session id (replaces Date.now(), which React forbids in render).
  const [sessionCount, setSessionCount] = useState(0);
  const [pawning, setPawning] = useState<string | null>(null);

  if (!player.rental.hasApartment) {
    return (
      <ScreenCard
        title="Apartment"
        subtitle="You need to rent an apartment first! Visit the Rental Office."
      >
        <span />
      </ScreenCard>
    );
  }
  const activities = Object.keys(homeActivities) as HomeActivity[];
  const rel = player.relationship;
  const partner =
    rel.isDating && rel.partnerId !== null
      ? datingOptions.find((d) => d.id === rel.partnerId)
      : undefined;
  // Everything bought except food (food is eaten, so it isn't on display).
  const belongings = shopItems.filter(
    (i) => !i.food && player.possessions.includes(i.name),
  );

  const openActivity = (a: HomeActivity): void => {
    const kind = ACTIVITY_KIND[a];
    if (!kind) return;
    const at = sessionCount + 1;
    setSessionCount(at);
    setActivity({
      playerName: player.name,
      playerAvatar: player.avatar,
      isBot: false,
      kind,
      label: homeActivities[a].name,
      happiness: homeActivities[a].happiness,
      time: homeActivities[a].time,
      at,
    });
  };

  return (
    <ScreenCard
      title="Your apartment"
      subtitle="Rest, relax, or study at home."
    >
      <div className="flex flex-wrap gap-2">
        <ActionButton
          action={{ type: "sleep" }}
          disabled={player.happiness >= 100 && player.energy >= 100}
        >
          😴 Rest (30⏱, +10 😊, +25 ⚡)
        </ActionButton>
        {activities.map((a) => (
          // Capture phase: opens the pop-up, then the button's own click
          // still runs and performs the game action.
          <span key={a} onClickCapture={() => openActivity(a)}>
            <ActionButton
              action={{ type: "homeActivity", activity: a }}
              variant="outline"
            >
              {homeActivities[a].name} ({homeActivities[a].time}⏱)
            </ActionButton>
          </span>
        ))}
      </div>
      <h4 className="accent-gradient-text mb-2 mt-4 text-sm font-semibold">
        Study at home (15⏱ per hour)
      </h4>
      <div className="grid gap-2 sm:grid-cols-2">
        {SUBJECTS.map((s) => (
          <div key={s.id} className={ROW}>
            <div>
              <p className="text-sm font-medium text-white">{s.name}</p>
              <p className={META}>
                Level {subjectLevel(player.subjects, s.id)}/100
              </p>
            </div>
            {isEnrolled(player, s.id) ? (
              <ActionButton
                action={{ type: "studySubject", subject: s.id, hours: 1 }}
                variant="outline"
                disabled={subjectLevel(player.subjects, s.id) >= 100}
              >
                Study
              </ActionButton>
            ) : (
              <ActionButton
                action={{ type: "enrollSubject", subject: s.id }}
                disabled={player.cash < price(subjectTuition(s.id))}
                title="Pay tuition once to unlock this subject"
              >
                Register <Price base={subjectTuition(s.id)} />
              </ActionButton>
            )}
          </div>
        ))}
      </div>

      {/* ── Partner ─────────────────────────────────────────────── */}
      <h4 className="accent-gradient-text mb-2 mt-5 text-sm font-semibold">
        Your partner
      </h4>
      {partner ? (
        <div className="cy-card flex flex-col gap-3 p-4 sm:flex-row sm:items-center">
          <div className="flex min-w-0 flex-1 items-center gap-3">
            <div className="shrink-0 overflow-hidden rounded-full border-2 border-cyan-400/80 shadow-[0_0_16px_color-mix(in_oklab,var(--accent-400)_65%,transparent)]">
              <PlayerAvatar src={partner.image} name={partner.name} size={64} />
            </div>
            <div className="min-w-0 flex-1">
              <p className="truncate text-base font-bold text-white">
                {partner.name}
              </p>
              <p className="text-xs text-cyan-100/70">
                {partner.personality} · {rel.dateCount} date(s) so far
              </p>
              <div className="mt-2 grid grid-cols-2 gap-3">
                {(
                  [
                    ["Health", rel.health],
                    ["Happiness", rel.happiness],
                  ] as const
                ).map(([label, value]) => (
                  <div key={label}>
                    <div className="mb-1 flex justify-between">
                      <span className="cy-label">{label}</span>
                      <span className="font-mono text-xs text-cyan-100">
                        {value}/100
                      </span>
                    </div>
                    <div className="cy-meter" style={{ height: 4 }}>
                      <div
                        className="cy-meter-fill"
                        style={{
                          width: `${Math.max(0, Math.min(100, value))}%`,
                        }}
                      />
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            <ActionButton
              action={{ type: "goOnDate", personId: partner.id }}
              disabled={player.cash < price(partner.datePrice)}
            >
              Date (<Price base={partner.datePrice} />)
            </ActionButton>
            <ActionButton action={{ type: "breakUp" }} variant="destructive">
              Break up
            </ActionButton>
          </div>
        </div>
      ) : (
        <p className="text-sm text-cyan-300/80">
          You&apos;re single. To start dating someone new, visit the Dating
          Office.
        </p>
      )}

      {/* ── Belongings ──────────────────────────────────────────── */}
      <h4 className="accent-gradient-text mb-1 mt-5 text-sm font-semibold">
        Your belongings
      </h4>
      <p className="mb-2 text-xs text-cyan-300/70">
        Tap an item to pawn it. The pawn broker pays 75% of what you paid.
      </p>
      {belongings.length ? (
        <div className="grid grid-cols-3 gap-2 sm:grid-cols-4 md:grid-cols-6">
          {belongings.map((item) => {
            const selected = pawning === item.name;
            return (
              <div
                key={item.name}
                className={`accent-card flex flex-col items-center rounded-xl p-2 text-center transition ${
                  selected ? "ring-2 ring-amber-300/80" : ""
                }`}
                title={item.name}
              >
                <button
                  type="button"
                  onClick={() => setPawning(selected ? null : item.name)}
                  aria-pressed={selected}
                  aria-label={`Pawn ${item.name}`}
                  className="flex cursor-pointer flex-col items-center"
                >
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={item.image}
                    alt={item.name}
                    width={64}
                    height={64}
                    loading="lazy"
                    className="h-16 w-16 rounded-lg object-cover"
                  />
                  <span className="mt-1 text-[11px] font-medium text-white">
                    {item.name}
                  </span>
                  <span className="text-[10px] text-amber-300/90">
                    Pawn ${pawnValue(item, player.paid?.[item.name])}
                  </span>
                </button>
                {selected && (
                  <div className="mt-2 flex w-full flex-col gap-1">
                    {/* No click wrapper here: unmounting this button on click
                        would cancel the action. The tile vanishes on success. */}
                    <ActionButton
                      action={{ type: "sellItem", itemName: item.name }}
                      className="w-full"
                      title={`Sell for $${pawnValue(item, player.paid?.[item.name])} (you paid $${player.paid?.[item.name] ?? item.price})`}
                    >
                      Pawn for ${pawnValue(item, player.paid?.[item.name])}
                    </ActionButton>
                    <button
                      type="button"
                      onClick={() => setPawning(null)}
                      className="cursor-pointer text-[10px] text-muted-foreground hover:text-white"
                    >
                      Cancel
                    </button>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      ) : (
        <p className="text-sm text-cyan-300/80">
          Nothing yet. Buy items at the Shopping Mall to fill your home.
        </p>
      )}

      <ActivityModal info={activity} onClose={() => setActivity(null)} />
    </ScreenCard>
  );
}
