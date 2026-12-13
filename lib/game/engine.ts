/**
 * lib/game/engine.ts
 * ─────────────────────────────────────────────────────────────────────────────
 * Pure, side-effect-free rules engine for Jones in the Fast Lane.
 *
 * This replaces the old `gameReducer.js` + the logic that used to be scattered
 * across every React component. It is imported by the Convex mutations (which
 * are the only place game state is written) and by the UI (read-only helpers
 * such as `evaluateGoals` and `canAfford`).
 *
 * Nothing here touches the database, `Date.now()` or `Math.random()` directly:
 * time and randomness are injected so the engine is deterministic & testable.
 */
import { findJob, jobs } from "./data/jobs";
import { findItem, pawnValue } from "./data/items";
import { findDatingOption } from "./data/dating";
import { FREE_TRAVEL_CHANCE, locations, TRAVEL_TIME } from "./data/locations";
import { pickRandomEvent } from "./data/randomEvents";
import type { EventStat } from "./data/randomEvents";
import {
  createEconomy,
  describeEconomyMove,
  getEconomy,
  interestMultiplier,
  scalePrice,
  scaleWage,
  stepEconomy,
  stockDriftFor,
} from "./data/economy";
import {
  apartmentTiers,
  healingServices,
  HEALING_TIME,
  homeActivities,
  CORE_SUBJECT_IDS,
  INITIAL_STOCKS,
  leisureActivities,
  MEAL_TIME,
  meals,
  subjectLevel,
  subjectName,
  subjectTuition,
  isEnrolled,
  tierFromRent,
  tierOrder,
  upgradeFee,
} from "./data/services";
import type {
  Economy,
  EconomyNews,
  GameAction,
  GameCore,
  Goals,
  LocationId,
  PlayerState,
  Stock,
  SubjectId,
} from "./validators";

// ── Constants ───────────────────────────────────────────────────────────────
export const STARTING_CASH = 200;
export const WEEK_LENGTH = 100;
/**
 * Base weekly savings interest (2 %), so it stays a small bonus next to wages.
 * The bank raises it in hot economies and cuts it in recessions
 * (see `interestMultiplier`).
 */
export const INTEREST_RATE = 0.02;
/**
 * Most interest one weekly collection can pay at normal prices (hit at $1,250
 * saved). The cap floats with the cost of living.
 */
export const MAX_WEEKLY_INTEREST = 25;
export const RENT_INTERVAL_WEEKS = 4;
export const MAX_LOG_ENTRIES = 40;
/** Time units one "shift" takes (and pays one `job.salary` for). */
export const SHIFT_TIME = 15;
/** Time units one job application takes (so spamming Apply isn't free). */
export const APPLY_TIME = 5;
/** How many experience points short you can be and still get an interview. */
export const EXP_MARGIN = 10;
/** Most reliability strikes (weeks with a job but no shift worked) tracked. */
export const MAX_MISSED_SHIFTS = 4;

/** Forgot to eat all week: the doctor charges this much (or all your cash)… */
export const DOCTOR_BILL = 50;
/** …and the visit eats this much of next week's time. */
export const DOCTOR_TIME_LOST = 20;
/** Health lost when you skip eating for a whole week (a big hit on purpose). */
export const MISSED_MEAL_HEALTH_LOSS = 30;
/** The Health goal: keep relationship.health at or above this. */
export const HEALTH_GOAL = 80;
/** Happiness gained from a good rest at the apartment. */
export const SLEEP_HAPPINESS = 10;

// ── Energy ──────────────────────────────────────────────────────────────────
// Energy is what makes meal quality matter. Working and studying burn it,
// food, sleep and a new week restore it, and when it runs low you earn less
// and learn less.
/** Energy burned by one shift of work (SHIFT_TIME units). */
export const WORK_ENERGY_COST = 5;
/** Energy burned per hour studying at the university. */
export const STUDY_ENERGY_COST_PER_HOUR = 1;
/** Energy burned by a study session at home. */
export const HOME_STUDY_ENERGY_COST = 2;
/** Energy restored by resting at the apartment. */
export const SLEEP_ENERGY = 25;
/** Energy recovered for free when a new week begins. */
export const WEEKLY_ENERGY_RECOVERY = 15;
/** Energy lost when you skip eating for the whole week. */
export const MISSED_MEAL_ENERGY_LOSS = 20;
/** Below this you are tired… */
export const TIRED_BELOW = 60;
/** …and below this you are exhausted. */
export const EXHAUSTED_BELOW = 30;
/** Pay and study multiplier while tired. */
export const TIRED_FACTOR = 0.85;
/** Pay and study multiplier while exhausted. */
export const EXHAUSTED_FACTOR = 0.7;

/** Multiplier applied to wages and study gains for a given energy level. */
export function energyFactor(energy: number): number {
  if (energy < EXHAUSTED_BELOW) return EXHAUSTED_FACTOR;
  if (energy < TIRED_BELOW) return TIRED_FACTOR;
  return 1;
}

/** Short label for the player's energy level (null when fully fit). */
export function energyStatus(
  energy: number,
): { label: string; penaltyPct: number } | null {
  const factor = energyFactor(energy);
  if (factor === 1) return null;
  const penaltyPct = Math.round((1 - factor) * 100);
  return {
    label: energy < EXHAUSTED_BELOW ? "Exhausted" : "Tired",
    penaltyPct,
  };
}

function tiredNote(energy: number): string {
  const s = energyStatus(energy);
  return s ? ` (${s.label.toLowerCase()}: -${s.penaltyPct}%)` : "";
}

export const DEFAULT_GOALS: Goals = {
  cash: 10000,
  education: 80,
  happiness: 90,
  winningJobs: [
    // Core careers
    "Executive",
    "Engineer",
    "Startup Founder",
    "Investor",
    // Specialist careers (the top job of each specialist subject)
    "Surgeon",
    "Judge",
    "Chief Scientist",
    "Creative Director",
  ],
};

// ── Small helpers ───────────────────────────────────────────────────────────
const clamp = (n: number, min: number, max: number): number =>
  Math.max(min, Math.min(max, n));
const round2 = (n: number): number => Math.round(n * 100) / 100;

/** `record` without `key` (used to forget the price paid for a pawned item). */
function withoutKey(
  record: Readonly<Record<string, number>> | undefined,
  key: string,
): Record<string, number> {
  const next: Record<string, number> = {};
  for (const [k, v] of Object.entries(record ?? {})) {
    if (k !== key) next[k] = v;
  }
  return next;
}

// ── Economy-aware money helpers (shared by the engine, the bot and the UI) ──
/** The savings rate the bank pays right now. */
export function currentInterestRate(eco?: Economy): number {
  return INTEREST_RATE * interestMultiplier(eco);
}

/** The most one weekly interest collection can pay right now. */
export function currentInterestCap(eco?: Economy): number {
  return scalePrice(MAX_WEEKLY_INTEREST, eco);
}

/** Interest a weekly collection pays on `savings` right now. */
export function weeklyInterest(savings: number, eco?: Economy): number {
  return Math.min(
    Math.floor(savings * currentInterestRate(eco)),
    currentInterestCap(eco),
  );
}

/** The rent due right now. The stored `rentAmount` is the tier's base rent. */
export function currentRent(rentAmount: number, eco?: Economy): number {
  return scalePrice(rentAmount, eco);
}

function setAt<T>(arr: readonly T[], index: number, value: T): T[] {
  return arr.map((item, i) => (i === index ? value : item));
}

/** Education = average of the four CORE subjects. Specialist subjects
 *  (medicine, law, science, design) only unlock jobs; they don't dilute it. */
export function averageEducation(p: PlayerState): number {
  const levels = CORE_SUBJECT_IDS.map((id) => p.subjects[id]);
  return Math.floor(levels.reduce((s, l) => s + l, 0) / levels.length);
}

// ── Construction ────────────────────────────────────────────────────────────
export interface NewPlayerInput {
  readonly name: string;
  readonly avatar: string;
  readonly goals?: Goals;
}

export function createPlayer(seat: number, input: NewPlayerInput): PlayerState {
  return {
    seat,
    name: input.name,
    avatar: input.avatar,
    cash: STARTING_CASH,
    subjects: {
      engineering: 0,
      computerScience: 0,
      business: 0,
      liberalArts: 0,
      medicine: 0,
      law: 0,
      science: 0,
      design: 0,
    },
    experience: 0,
    rental: {
      hasApartment: false,
      lastPaidWeek: null,
      rentAmount: apartmentTiers.basic.rentAmount,
      rentDue: false,
      missedPayments: 0,
    },
    bankAccount: { savings: 0, lastInterestWeek: null },
    relationship: {
      isDating: false,
      partnerId: null,
      dateCount: 0,
      happiness: 0,
      health: 80,
    },
    shares: [],
    education: 0,
    happiness: 70,
    energy: 100,
    ateThisWeek: false,
    workedThisWeek: false,
    missedShifts: 0,
    jobAttempts: [],
    jobTitle: null,
    enrolled: [],
    possessions: [],
    location: "apartment",
    week: 1,
    timeLeft: WEEK_LENGTH,
    goals: input.goals ?? DEFAULT_GOALS,
  };
}

export function createGame(players: readonly NewPlayerInput[]): GameCore {
  return {
    status: "active",
    players: players.map((p, i) => createPlayer(i, p)),
    currentSeat: 0,
    round: 1,
    market: INITIAL_STOCKS.map((s) => ({ ...s })),
    economy: createEconomy(1),
    log: [],
    lastEvent: null,
    winnerSeat: null,
  };
}

// ── Goals ───────────────────────────────────────────────────────────────────
export interface GoalProgress {
  readonly cash: { current: number; target: number; achieved: boolean };
  readonly job: {
    current: string;
    target: readonly string[];
    achieved: boolean;
  };
  readonly luxury: { current: string; achieved: boolean };
  readonly health: { current: number; target: number; achieved: boolean };
  readonly happiness: { current: number; target: number; achieved: boolean };
  readonly education: { current: number; target: number; achieved: boolean };
  readonly subjects: { achieved: boolean };
  readonly achieved: boolean;
}

export function evaluateGoals(p: PlayerState): GoalProgress {
  const g = p.goals;
  const hasWinningJob =
    p.jobTitle !== null && g.winningJobs.includes(p.jobTitle);
  const hasLuxury =
    p.rental.hasApartment &&
    p.rental.rentAmount === apartmentTiers.luxury.rentAmount;
  const hasGoodHealth = p.relationship.health >= HEALTH_GOAL;
  const hasHappiness = p.happiness >= g.happiness;
  const avgEdu = averageEducation(p);
  const hasEdu = avgEdu >= g.education;
  const hasSubjects = g.winningJobs.some((title) => {
    const job = findJob(title);
    if (!job) return false;
    return (
      Object.entries(job.requiredSubjects) as [SubjectId, number][]
    ).every(([subject, level]) => subjectLevel(p.subjects, subject) >= level);
  });
  const hasCash = p.cash >= g.cash;
  return {
    cash: { current: p.cash, target: g.cash, achieved: hasCash },
    job: {
      current: p.jobTitle ?? "None",
      target: g.winningJobs,
      achieved: hasWinningJob,
    },
    luxury: {
      current: hasLuxury ? "Luxury Apartment" : "Not Luxury",
      achieved: hasLuxury,
    },
    health: {
      current: p.relationship.health,
      target: HEALTH_GOAL,
      achieved: hasGoodHealth,
    },
    happiness: {
      current: p.happiness,
      target: g.happiness,
      achieved: hasHappiness,
    },
    education: { current: avgEdu, target: g.education, achieved: hasEdu },
    subjects: { achieved: hasSubjects },
    achieved:
      hasCash &&
      hasWinningJob &&
      hasLuxury &&
      hasGoodHealth &&
      hasHappiness &&
      hasEdu &&
      hasSubjects,
  };
}

// ── Single-player action handlers ───────────────────────────────────────────
type Fail = { readonly ok: false; readonly error: string };
type Applied = {
  readonly ok: true;
  readonly player: PlayerState;
  readonly message: string;
  /** Time units consumed by the action (0 for free actions). */
  readonly time: number;
  /** Optional market change (buying/selling does not move prices; reserved). */
};
type HandlerResult = Applied | Fail;

const fail = (error: string): Fail => ({ ok: false, error });
const done = (player: PlayerState, message: string, time = 0): Applied => ({
  ok: true,
  player,
  message,
  time,
});

/** Which location each action must be performed at. `null` = anywhere. */
const REQUIRED_LOCATION: Record<GameAction["type"], LocationId | null> = {
  moveTo: null,
  endTurn: null,
  openPlace: null,
  closePlace: null,
  sleep: "apartment",
  homeActivity: "apartment",
  enrollSubject: null, // university or apartment (checked in handler)
  studySubject: null, // university or apartment (checked in handler)
  work: "workplace",
  workRest: "workplace",
  applyJob: "employmentOffice",
  buyItem: "mall",
  sellItem: "apartment",
  buyMeal: "fastFood",
  healing: "healingCentre",
  leisure: "leisureCenter",
  rentApartment: "rentoffice",
  upgradeApartment: "rentoffice",
  payRent: "rentoffice",
  deposit: "bank",
  withdraw: "bank",
  collectInterest: "bank",
  buyShares: "bank",
  sellShares: "bank",
  startDating: "datingOffice",
  goOnDate: null, // datingOffice or apartment (checked in handler)
  breakUp: null, // datingOffice or apartment (checked in handler)
};

/** Dates and break-ups can happen at the Dating Office or at your own apartment. */
function canManageRelationship(p: PlayerState): boolean {
  return (
    p.location === "datingOffice" ||
    (p.location === "apartment" && p.rental.hasApartment)
  );
}

function applyAction(
  p: PlayerState,
  action: GameAction,
  market: readonly Stock[],
  eco: Economy,
  rng: () => number,
): HandlerResult {
  const required = REQUIRED_LOCATION[action.type];
  if (required && p.location !== required) {
    return fail(
      `You need to be at the ${locations[required].name} to do that.`,
    );
  }

  switch (action.type) {
    case "moveTo": {
      if (action.locationId === p.location) return fail("You're already here.");
      const name = locations[action.locationId].name;
      // Sometimes the trip is free (a lift, a shortcut…): no time is spent.
      if (rng() < FREE_TRAVEL_CHANCE)
        return done(
          { ...p, location: action.locationId },
          `You got a quick lift to the ${name} — no time lost!`,
          0,
        );
      // Not enough time left to get anywhere: the leftover time runs out,
      // the week ends and the player is sent home (job or no job).
      if (p.timeLeft < TRAVEL_TIME)
        return done(
          p,
          "You ran out of time before you could get there.",
          p.timeLeft,
        );
      return done(
        { ...p, location: action.locationId },
        `You travelled to the ${locations[action.locationId].name}.`,
        TRAVEL_TIME,
      );
    }

    case "openPlace":
    case "closePlace":
      return done(p, "", 0); // handled in performAction

    case "endTurn":
      return done(p, `${p.name} ended the week early.`, p.timeLeft);

    case "sleep": {
      if (!p.rental.hasApartment)
        return fail(
          "You need to rent an apartment first! Visit the Rental Office.",
        );
      if (p.happiness >= 100 && p.energy >= 100)
        return fail("You're already fully rested and as happy as can be!");
      return done(
        {
          ...p,
          happiness: clamp(p.happiness + SLEEP_HAPPINESS, 0, 100),
          energy: clamp(p.energy + SLEEP_ENERGY, 0, 100),
        },
        `You had a good rest: +${SLEEP_HAPPINESS} happiness, +${SLEEP_ENERGY} energy.`,
        30,
      );
    }

    case "homeActivity": {
      if (!p.rental.hasApartment)
        return fail("You need to rent an apartment first!");
      const def = homeActivities[action.activity];
      return done(
        {
          ...p,
          happiness: clamp(p.happiness + def.happiness, 0, 100),
        },
        `${def.name}: +${def.happiness} happiness.`,
        def.time,
      );
    }

    case "enrollSubject": {
      const atUni = p.location === "university";
      const atHome = p.location === "apartment" && p.rental.hasApartment;
      if (!atUni && !atHome)
        return fail(
          "Register at the University, or at home in your apartment.",
        );
      const name = subjectName(action.subject);
      if (isEnrolled(p, action.subject))
        return fail(`You're already registered for ${name}.`);
      // Tuition floats with the cost of living.
      const fee = scalePrice(subjectTuition(action.subject), eco);
      if (p.cash < fee)
        return fail(
          `${name} tuition is $${fee} and you only have $${Math.floor(p.cash)}.`,
        );
      return done(
        {
          ...p,
          cash: p.cash - fee,
          enrolled: [...(p.enrolled ?? []), action.subject],
        },
        `You paid $${fee} tuition and registered for ${name}.`,
      );
    }

    case "studySubject": {
      const atUni = p.location === "university";
      const atHome = p.location === "apartment" && p.rental.hasApartment;
      if (!atUni && !atHome)
        return fail("Study at the University, or at home in your apartment.");
      if (!isEnrolled(p, action.subject))
        return fail(
          `Register and pay tuition ($${scalePrice(subjectTuition(action.subject), eco)}) for ${subjectName(action.subject)} before studying it.`,
        );
      const hours = atHome ? 1 : Math.floor(action.hours);
      if (hours < 1 || hours > 10) return fail("Study between 1 and 10 hours.");
      const current = subjectLevel(p.subjects, action.subject);
      if (current >= 100) return fail("You've already mastered that subject!");
      // Tired students learn less.
      const gain = Math.floor(
        2 * hours * (1 + current / 100) * energyFactor(p.energy),
      );
      const energyCost = atHome
        ? HOME_STUDY_ENERGY_COST
        : hours * STUDY_ENERGY_COST_PER_HOUR;
      const subjects = {
        ...p.subjects,
        [action.subject]: Math.min(current + gain, 100),
      };
      const next: PlayerState = {
        ...p,
        subjects,
        energy: clamp(p.energy - energyCost, 0, 100),
      };
      return done(
        { ...next, education: averageEducation(next) },
        `You studied ${subjectName(action.subject)} and gained ${gain} points${tiredNote(p.energy)}!`,
        atHome ? 15 : hours,
      );
    }

    case "work": {
      const job = p.jobTitle ? findJob(p.jobTitle) : undefined;
      if (!job) return fail("You need to get a job first!");
      // Pay floats with the economy; tired workers earn less.
      let salary = Math.round(
        scaleWage(job.salary, eco) * energyFactor(p.energy),
      );
      let garnish = "";
      if (p.rental.hasApartment && p.rental.rentDue) {
        const cut = Math.floor(salary * 0.2);
        salary -= cut;
        garnish = ` Wages garnished: $${cut} due to overdue rent.`;
      }
      return done(
        {
          ...p,
          cash: p.cash + salary,
          experience: Math.min(p.experience + 2, 100),
          workedThisWeek: true,
          energy: clamp(p.energy - WORK_ENERGY_COST, 0, 100),
        },
        `You worked as ${job.title} and earned $${salary}${tiredNote(p.energy)}!${garnish}`,
        15,
      );
    }

    case "workRest": {
      const job = p.jobTitle ? findJob(p.jobTitle) : undefined;
      if (!job) return fail("You need to get a job first!");
      if (p.timeLeft <= 0) return fail("There's no time left this week.");
      // A "shift" is SHIFT_TIME units; the rest of the week pays pro rata.
      const shifts = p.timeLeft / SHIFT_TIME;
      let salary = Math.round(
        scaleWage(job.salary, eco) * shifts * energyFactor(p.energy),
      );
      let garnish = "";
      if (p.rental.hasApartment && p.rental.rentDue) {
        const cut = Math.floor(salary * 0.2);
        salary -= cut;
        garnish = ` Wages garnished: $${cut} due to overdue rent.`;
      }
      return done(
        {
          ...p,
          cash: p.cash + salary,
          experience: Math.min(p.experience + Math.round(shifts * 2), 100),
          workedThisWeek: true,
          energy: clamp(
            p.energy - Math.round(shifts * WORK_ENERGY_COST),
            0,
            100,
          ),
        },
        `You worked the rest of the week as ${job.title} and earned $${salary}${tiredNote(p.energy)}!${garnish}`,
        p.timeLeft,
      );
    }

    case "applyJob": {
      const job = findJob(action.jobTitle);
      if (!job) return fail("That job doesn't exist.");
      if (p.jobTitle === job.title)
        return fail(`You already work as a ${job.title}.`);
      // Qualifications (education) are a hard requirement: no amount of
      // persistence replaces the knowledge.
      const missing = (
        Object.entries(job.requiredSubjects) as [SubjectId, number][]
      )
        .filter(([s, level]) => subjectLevel(p.subjects, s) < level)
        .map(
          ([s, level]) =>
            `${subjectName(s)}: ${subjectLevel(p.subjects, s)}/${level}`,
        );
      if (missing.length)
        return fail(
          `You don't meet the subject requirements: ${missing.join(", ")}`,
        );
      const odds = applicationOdds(p, job.title);
      if (!odds)
        return fail(
          `Not enough experience: ${job.title} needs ${job.expReq} (you have ${p.experience}). Work some shifts first.`,
        );
      const others = (p.jobAttempts ?? []).filter((a) => a.title !== job.title);
      if (odds.guaranteed || rng() < odds.chance) {
        return done(
          { ...p, jobTitle: job.title, jobAttempts: others },
          odds.tries > 0
            ? `🎉 Your persistence paid off! You got the ${job.title} job!`
            : `Congratulations! You got the ${job.title} job!`,
          APPLY_TIME,
        );
      }
      // Rejected: pick the most believable reason, remember the attempt.
      let reason = "There are no openings for that position right now.";
      if (odds.expGap > 0 && rng() < 0.5)
        reason = "They want a bit more work experience.";
      else if (odds.strikes > 0 && rng() < 0.5)
        reason =
          "Your record shows missed shifts, so they hesitated to take a risk on you.";
      return done(
        {
          ...p,
          jobAttempts: [...others, { title: job.title, tries: odds.tries + 1 }],
        },
        `❌ ${job.title} application rejected: ${reason} Keep applying — persistence improves your chances!`,
        APPLY_TIME,
      );
    }

    case "buyItem": {
      const item = findItem(action.itemName);
      if (!item) return fail("That item doesn't exist.");
      if (p.possessions.includes(item.name))
        return fail(`You already own ${item.name}.`);
      const price = scalePrice(item.price, eco);
      if (p.cash < price)
        return fail(`You don't have enough money to buy ${item.name}.`);
      return done(
        {
          ...p,
          cash: round2(p.cash - price),
          possessions: [...p.possessions, item.name],
          // Remember what it cost: the pawn broker pays a share of THIS.
          paid: { ...(p.paid ?? {}), [item.name]: price },
          happiness: item.happiness
            ? Math.min(p.happiness + item.happiness, 100)
            : p.happiness,
        },
        `You bought ${item.name} for $${price}!`,
      );
    }

    case "sellItem": {
      const item = findItem(action.itemName);
      if (!item || item.food) return fail("You can't pawn that.");
      if (!p.possessions.includes(item.name))
        return fail(`You don't own ${item.name}.`);
      const paidPrice = p.paid?.[item.name] ?? item.price;
      const offer = pawnValue(item, p.paid?.[item.name]);
      return done(
        {
          ...p,
          cash: round2(p.cash + offer),
          possessions: p.possessions.filter((n) => n !== item.name),
          paid: withoutKey(p.paid, item.name),
          // Hand back the happiness it gave you, so buy/pawn can't be farmed.
          happiness: item.happiness
            ? Math.max(p.happiness - item.happiness, 0)
            : p.happiness,
        },
        `You pawned ${item.name} for $${offer} (you paid $${paidPrice}).` +
          (item.happiness ? ` -${item.happiness} happiness.` : ""),
      );
    }

    case "buyMeal": {
      const meal = meals.find((m) => m.id === action.mealId);
      if (!meal) return fail("That meal doesn't exist.");
      const mealPrice = scalePrice(meal.price, eco);
      if (p.cash < mealPrice)
        return fail("You don't have enough cash for that meal.");
      // Only the first meal of the week changes your health (so you can't
      // farm health with cheap seconds); every meal restores energy.
      const firstMeal = p.ateThisWeek !== true;
      const healthChange = firstMeal ? meal.health : 0;
      const healthText =
        healthChange !== 0
          ? `, ${healthChange > 0 ? "+" : ""}${healthChange} health`
          : "";
      return done(
        {
          ...p,
          cash: round2(p.cash - mealPrice),
          energy: clamp(p.energy + meal.energy, 0, 100),
          happiness: Math.min(p.happiness + meal.happiness, 100),
          relationship: {
            ...p.relationship,
            health: clamp(p.relationship.health + healthChange, 0, 100),
          },
          ateThisWeek: true,
        },
        `You enjoyed a ${meal.name}: +${meal.energy} energy, +${meal.happiness} happiness${healthText}.${
          firstMeal
            ? " You've eaten for the week!"
            : " (Already ate this week: no health change.)"
        }`,
        MEAL_TIME,
      );
    }

    case "healing": {
      const svc = healingServices.find((s) => s.id === action.serviceId);
      if (!svc) return fail("That service doesn't exist.");
      const svcPrice = scalePrice(svc.price, eco);
      if (p.cash < svcPrice)
        return fail("You don't have enough cash for that service.");
      return done(
        {
          ...p,
          cash: round2(p.cash - svcPrice),
          happiness: Math.min(p.happiness + svc.happiness, 100),
          relationship: {
            ...p.relationship,
            health: Math.min(p.relationship.health + svc.health, 100),
          },
        },
        `${svc.name}: health +${svc.health}, happiness +${svc.happiness}.`,
        HEALING_TIME,
      );
    }

    case "leisure": {
      const act = leisureActivities[action.activity];
      const leisureCost = scalePrice(act.cost, eco);
      if (p.cash < leisureCost)
        return fail(`You don't have enough cash for ${act.name}.`);
      return done(
        {
          ...p,
          cash: round2(p.cash - leisureCost),
          happiness: Math.min(p.happiness + act.happiness, 100),
        },
        `You enjoyed ${act.name} and gained ${act.happiness} happiness!`,
        act.time,
      );
    }

    case "rentApartment": {
      if (p.rental.hasApartment)
        return fail("You already have an apartment — upgrade it instead.");
      const tier = apartmentTiers[action.tier];
      const deposit = scalePrice(tier.deposit, eco);
      if (p.cash < deposit)
        return fail(`You need $${deposit} for the deposit.`);
      return done(
        {
          ...p,
          cash: p.cash - deposit,
          rental: {
            ...p.rental,
            hasApartment: true,
            lastPaidWeek: p.week,
            rentAmount: tier.rentAmount,
            rentDue: false,
            missedPayments: 0,
          },
        },
        `You rented a ${action.tier} apartment for $${currentRent(tier.rentAmount, eco)}/month with a $${deposit} deposit.`,
        15,
      );
    }

    case "upgradeApartment": {
      if (!p.rental.hasApartment)
        return fail("You don't have an apartment to upgrade.");
      const current = tierFromRent(p.rental.rentAmount);
      if (tierOrder.indexOf(action.tier) <= tierOrder.indexOf(current)) {
        return fail("You can only upgrade to a better apartment.");
      }
      const fee = scalePrice(upgradeFee(current, action.tier), eco);
      if (p.cash < fee) return fail(`You need $${fee} for the upgrade fee.`);
      return done(
        {
          ...p,
          cash: p.cash - fee,
          rental: {
            ...p.rental,
            lastPaidWeek: p.week,
            rentAmount: apartmentTiers[action.tier].rentAmount,
            rentDue: false,
          },
        },
        `You upgraded to a ${action.tier} apartment! New rent is $${currentRent(apartmentTiers[action.tier].rentAmount, eco)}/month.`,
        15,
      );
    }

    case "payRent": {
      if (!p.rental.hasApartment)
        return fail("You don't have an apartment to pay rent for.");
      const weeksSince =
        p.rental.lastPaidWeek !== null ? p.week - p.rental.lastPaidWeek : 0;
      if (!p.rental.rentDue && weeksSince < RENT_INTERVAL_WEEKS) {
        return fail("You've already paid your rent for this month!");
      }
      // Rent is indexed to the cost of living: you pay today's rate.
      const rentNow = currentRent(p.rental.rentAmount, eco);
      if (p.cash < rentNow)
        return fail(`You need $${rentNow} to pay the rent.`);
      return done(
        {
          ...p,
          cash: p.cash - rentNow,
          rental: {
            ...p.rental,
            lastPaidWeek: p.week,
            rentDue: false,
            missedPayments: 0,
          },
        },
        `You paid your rent of $${rentNow}.`,
        5,
      );
    }

    case "deposit": {
      const amount = Math.floor(action.amount);
      if (amount <= 0) return fail("Enter an amount greater than zero.");
      if (p.cash < amount)
        return fail("You don't have enough cash to deposit that amount.");
      return done(
        {
          ...p,
          cash: p.cash - amount,
          bankAccount: {
            ...p.bankAccount,
            savings: p.bankAccount.savings + amount,
          },
        },
        `Deposited $${amount} into your savings account.`,
        5,
      );
    }

    case "withdraw": {
      const amount = Math.floor(action.amount);
      if (amount <= 0) return fail("Enter an amount greater than zero.");
      if (p.bankAccount.savings < amount)
        return fail("You don't have enough savings to withdraw that amount.");
      return done(
        {
          ...p,
          cash: p.cash + amount,
          bankAccount: {
            ...p.bankAccount,
            savings: p.bankAccount.savings - amount,
          },
        },
        `Withdrew $${amount} from your savings account.`,
        5,
      );
    }

    case "collectInterest": {
      // The original allowed unlimited collections (an exploit). Now once per week.
      if (p.bankAccount.lastInterestWeek === p.week) {
        return fail("You've already collected interest this week.");
      }
      // The bank's rate (and cap) follow the economy.
      const interest = weeklyInterest(p.bankAccount.savings, eco);
      return done(
        {
          ...p,
          bankAccount: {
            savings: p.bankAccount.savings + interest,
            lastInterestWeek: p.week,
          },
        },
        `You earned $${interest} in interest!`,
        5,
      );
    }

    case "buyShares": {
      const amount = Math.floor(action.amount);
      if (amount < 1) return fail("Buy at least 1 share.");
      const stock = market.find((s) => s.id === action.shareId);
      if (!stock) return fail("Unknown stock.");
      const cost = round2(stock.price * amount);
      if (p.cash < cost)
        return fail("You don't have enough cash to buy these shares.");
      const existing = p.shares.find((s) => s.id === stock.id);
      const shares = existing
        ? p.shares.map((s) =>
            s.id === stock.id ? { ...s, owned: s.owned + amount } : s,
          )
        : [...p.shares, { id: stock.id, owned: amount }];
      return done(
        { ...p, cash: round2(p.cash - cost), shares },
        `You bought ${amount} shares of ${stock.name} for $${cost.toFixed(2)}.`,
        5,
      );
    }

    case "sellShares": {
      const amount = Math.floor(action.amount);
      if (amount < 1) return fail("Sell at least 1 share.");
      const stock = market.find((s) => s.id === action.shareId);
      const holding = p.shares.find((s) => s.id === action.shareId);
      if (!stock || !holding || holding.owned < amount)
        return fail("You don't own enough shares to sell.");
      const value = round2(stock.price * amount);
      const shares = p.shares
        .map((s) => (s.id === stock.id ? { ...s, owned: s.owned - amount } : s))
        .filter((s) => s.owned > 0);
      return done(
        { ...p, cash: round2(p.cash + value), shares },
        `You sold ${amount} shares of ${stock.name} for $${value.toFixed(2)}.`,
        5,
      );
    }

    case "startDating": {
      if (p.relationship.isDating) return fail("You need to break up first.");
      const person = findDatingOption(action.personId);
      if (!person) return fail("That person doesn't exist.");
      return done(
        {
          ...p,
          relationship: {
            ...p.relationship,
            isDating: true,
            partnerId: person.id,
            dateCount: 1,
            happiness: 30,
          },
        },
        `You've started dating ${person.name}!`,
        15,
      );
    }

    case "goOnDate": {
      if (!canManageRelationship(p))
        return fail("Go on dates from your apartment or the Dating Office.");
      const person = findDatingOption(action.personId);
      if (
        !p.relationship.isDating ||
        !person ||
        p.relationship.partnerId !== person.id
      ) {
        return fail("You can only go on dates with your partner.");
      }
      const datePrice = scalePrice(person.datePrice, eco);
      if (p.cash < datePrice)
        return fail("You don't have enough cash for this date.");
      return done(
        {
          ...p,
          cash: p.cash - datePrice,
          happiness: Math.min(p.happiness + person.happinessBoost, 100),
          relationship: {
            ...p.relationship,
            dateCount: p.relationship.dateCount + 1,
            happiness: Math.min(p.relationship.happiness + 15, 100),
            health: Math.min(p.relationship.health + person.healthBoost, 100),
          },
        },
        `You had a wonderful date with ${person.name}!`,
        20,
      );
    }

    case "breakUp": {
      if (!canManageRelationship(p))
        return fail("Break up from your apartment or the Dating Office.");
      if (!p.relationship.isDating) return fail("You're not dating anyone.");
      const partner =
        p.relationship.partnerId !== null
          ? findDatingOption(p.relationship.partnerId)
          : undefined;
      return done(
        {
          ...p,
          happiness: Math.max(p.happiness - 15, 0),
          relationship: {
            ...p.relationship,
            isDating: false,
            partnerId: null,
            dateCount: 0,
            happiness: 0,
          },
        },
        `You broke up with ${partner?.name ?? "your partner"}. It's for the best, but it still hurts.`,
        10,
      );
    }
  }
}

// ── Week rollover (what USE_TIME did when time ran out) ─────────────────────
function applyEventEffects(
  p: PlayerState,
  effects: Partial<Record<EventStat, number>>,
): PlayerState {
  const next = { ...p };
  for (const [stat, change] of Object.entries(effects) as [
    EventStat,
    number,
  ][]) {
    switch (stat) {
      case "cash":
        next.cash = Math.max(0, next.cash + change);
        break;
      case "happiness":
        next.happiness = clamp(next.happiness + change, 0, 100);
        break;
      case "energy":
        next.energy = clamp(next.energy + change, 0, 100);
        break;
      case "health":
        // Health lives on `relationship` (it is also what the goal checks).
        next.relationship = {
          ...next.relationship,
          health: clamp(next.relationship.health + change, 0, 100),
        };
        break;
      case "education":
        next.education = clamp(next.education + change, 0, 100);
        break;
      case "experience":
        next.experience = clamp(next.experience + change, 0, 100);
        break;
    }
  }
  return next;
}

/**
 * Per-stock volatility (the ± range of a normal round, in %). Higher = riskier.
 * Keyed by stock id so the stored Stock shape (and Convex schema) is unchanged.
 */
const STOCK_VOLATILITY: Record<number, number> = {
  1: 18, // TechCorp    - high risk
  2: 22, // GreenEnergy - highest risk
  3: 8, //  MegaRetail  - stable
  4: 10, // HealthPlus  - defensive
  5: 15, // DataSec     - moderate-high
};
const DEFAULT_VOLATILITY = 12;

/** Chance per round of a market-wide shock. */
const CRASH_CHANCE = 0.06;
const BOOM_CHANCE = 0.06;

export type MarketEvent = "crash" | "boom" | null;

/** Roughly bell-shaped, zero-mean sample in (-1, 1) (average of 3 uniforms). */
function symmetricNoise(rng: () => number): number {
  return ((rng() + rng() + rng()) / 3) * 2 - 1;
}

function updateMarket(
  market: readonly Stock[],
  rng: () => number,
  /** Extra % every stock drifts this round (the economy's mood). */
  drift = 0,
): { market: Stock[]; event: MarketEvent } {
  const roll = rng();
  const event: MarketEvent =
    roll < CRASH_CHANCE
      ? "crash"
      : roll < CRASH_CHANCE + BOOM_CHANCE
        ? "boom"
        : null;
  // Shock size 15-30 %, scaled up for volatile stocks and down for stable ones.
  const shockBase = 15 + rng() * 15;

  const next = market.map((s) => {
    const vol = STOCK_VOLATILITY[s.id] ?? DEFAULT_VOLATILITY;
    let changePercent = symmetricNoise(rng) * vol + drift; // economy-driven drift
    if (event) {
      const shock = shockBase * (vol / DEFAULT_VOLATILITY);
      changePercent += event === "crash" ? -shock : shock;
    }
    // Can never lose more than 90 % in one round.
    changePercent = Math.max(changePercent, -90);
    const price = Math.max(
      5,
      round2(s.price + round2((s.price * changePercent) / 100)),
    );
    return { ...s, price, change: round2(changePercent) };
  });
  return { market: next, event };
}

// ── Public entry point ──────────────────────────────────────────────────────
export type ActionOutcome =
  | {
      readonly ok: true;
      readonly core: GameCore;
      readonly message: string;
      /** True when this action used up the week and a new one began. */
      readonly weekEnded: boolean;
    }
  | { readonly ok: false; readonly error: string };

function pushLog(
  core: GameCore,
  seat: number,
  text: string,
  now: number,
): GameCore {
  const log = [...core.log, { seat, text, at: now }].slice(-MAX_LOG_ENTRIES);
  return { ...core, log };
}

/**
 * Run one action for `seat`. The caller is responsible for verifying that the
 * authenticated user is allowed to act for that seat.
 */
export function performAction(
  core: GameCore,
  seat: number,
  action: GameAction,
  rng: () => number,
  now: number,
): ActionOutcome {
  if (core.status !== "active")
    return { ok: false, error: "This game is over." };
  if (seat !== core.currentSeat)
    return { ok: false, error: "It's not your turn." };
  const player = core.players[seat];
  if (!player) return { ok: false, error: "Unknown player." };

  // Opening / closing a place modal costs nothing and is shared with every
  // player so they all see the same screen as the active player.
  if (action.type === "openPlace") {
    if (action.locationId !== player.location)
      return { ok: false, error: "You're not at that place." };
    return {
      ok: true,
      core: {
        ...core,
        openPlace: { place: action.locationId, seat, at: now },
        ui: {},
      },
      message: "",
      weekEnded: false,
    };
  }
  if (action.type === "closePlace") {
    return {
      ok: true,
      core: { ...core, openPlace: null, ui: {} },
      message: "",
      weekEnded: false,
    };
  }

  const result = applyAction(
    player,
    action,
    core.market,
    getEconomy(core),
    rng,
  );
  if (!result.ok) return { ok: false, error: result.error };

  let next: GameCore = {
    ...core,
    players: setAt(core.players, seat, result.player),
    // Walking away leaves the place; anything else keeps it open.
    openPlace: action.type === "moveTo" ? null : (core.openPlace ?? null),
    ui: action.type === "moveTo" ? {} : (core.ui ?? {}),
  };
  let message = result.message;
  next = pushLog(next, seat, result.message, now);

  // Win check right after the action (before the week may roll over).
  if (evaluateGoals(result.player).achieved) {
    next = {
      ...next,
      status: "finished",
      winnerSeat: seat,
      log: [
        ...next.log,
        {
          seat,
          text: `🎉 ${result.player.name} reached every goal and won the game!`,
          at: now,
        },
      ].slice(-MAX_LOG_ENTRIES),
    };
    return {
      ok: true,
      core: {
        ...next,
        openPlace: null,
        ui: {},
        lastNotice: {
          seat,
          kind: "success",
          text: `🎉 ${result.player.name} won the game!`,
          at: now,
        },
      },
      message: `🎉 ${result.player.name} won the game!`,
      weekEnded: false,
    };
  }

  // Spend time; the week rolls over only when every last unit is used.
  // (Free actions, e.g. a lucky trip, spend nothing.)
  let weekEnded = false;
  if (result.time > 0) {
    const timeLeft = result.player.timeLeft - result.time;
    if (timeLeft > 0) {
      next = {
        ...next,
        players: setAt(next.players, seat, { ...result.player, timeLeft }),
      };
    } else {
      const rolled = rollWeek(next, seat, rng, now);
      next = rolled.core;
      message = `${message} ${rolled.summary}`.trim();
      weekEnded = true;
    }
  }
  // Everyone gets the same toast the acting player sees.
  next = {
    ...next,
    openPlace: weekEnded ? null : (next.openPlace ?? null),
    ui: weekEnded ? {} : (next.ui ?? {}),
    lastNotice: {
      seat,
      kind: weekEnded ? "weekEnd" : "success",
      text: message,
      at: now,
    },
  };
  return { ok: true, core: next, message, weekEnded };
}

function rollWeek(
  core: GameCore,
  seat: number,
  rng: () => number,
  now: number,
): { core: GameCore; summary: string } {
  const before = core.players[seat];
  let p: PlayerState = {
    ...before,
    week: before.week + 1,
    timeLeft: WEEK_LENGTH,
    // Every new week starts at home (the apartment / the place you rent).
    location: "apartment",
    ateThisWeek: false,
    workedThisWeek: false,
    // A new week brings a little free recovery; food and sleep do the rest.
    energy: clamp(before.energy + WEEKLY_ENERGY_RECOVERY, 0, 100),
    happiness: before.happiness > 50 ? before.happiness - 5 : before.happiness,
  };
  let summary = `Week ${p.week} begins for ${p.name}.`;
  if (p.location !== before.location)
    summary += " You headed home for the weekend.";
  let next: GameCore = core;

  // Reliability: a week with a job but no shift worked is a strike on your
  // record (hurts job applications); a week of solid work forgives one.
  // (`=== false` so old saves without the flag get a pass.)
  if (before.jobTitle && before.workedThisWeek === false) {
    const strikes = Math.min((before.missedShifts ?? 0) + 1, MAX_MISSED_SHIFTS);
    p = { ...p, missedShifts: strikes };
    summary += ` You didn't work a single shift as ${before.jobTitle} — that goes on your record (${strikes} strike${strikes === 1 ? "" : "s"}).`;
    next = pushLog(
      next,
      seat,
      `${p.name} skipped work all week (reliability strikes: ${strikes}).`,
      now,
    );
  } else if (before.workedThisWeek && (before.missedShifts ?? 0) > 0) {
    p = { ...p, missedShifts: (before.missedShifts ?? 0) - 1 };
  }

  // Forgot to eat all week? The doctor sends a bill and takes some of the
  // new week's time. (`=== false` so old saves without the flag get a pass.)
  // Skipping meals also tanks your health, dramatically.
  let doctor:
    | { cost: number; timeLost: number; healthLost: number }
    | undefined;
  if (before.ateThisWeek === false) {
    // The doctor's bill follows the cost of living.
    const cost = Math.min(scalePrice(DOCTOR_BILL, getEconomy(next)), p.cash);
    const healthBefore = p.relationship.health;
    const healthAfter = clamp(healthBefore - MISSED_MEAL_HEALTH_LOSS, 0, 100);
    const energyBefore = p.energy;
    const energyAfter = clamp(energyBefore - MISSED_MEAL_ENERGY_LOSS, 0, 100);
    p = {
      ...p,
      cash: round2(p.cash - cost),
      timeLeft: WEEK_LENGTH - DOCTOR_TIME_LOST,
      energy: energyAfter,
      relationship: { ...p.relationship, health: healthAfter },
    };
    const healthLost = healthBefore - healthAfter;
    const energyLost = energyBefore - energyAfter;
    doctor = { cost, timeLost: DOCTOR_TIME_LOST, healthLost };
    summary += ` You forgot to eat! Doctor's bill: $${cost}, ${DOCTOR_TIME_LOST} time units lost, -${healthLost} health and -${energyLost} energy.`;
    next = pushLog(
      next,
      seat,
      `${p.name} forgot to eat this week: doctor's bill $${cost}, -${DOCTOR_TIME_LOST} time, -${healthLost} health, -${energyLost} energy.`,
      now,
    );
  }

  {
    const ev = pickRandomEvent(p, rng);
    const healthBeforeEvent = p.relationship.health;
    p = applyEventEffects(p, ev.effects);
    // Actual change after clamping to 0–100 (0 when the event didn't touch it).
    const healthChange = p.relationship.health - healthBeforeEvent;
    next = {
      ...next,
      lastEvent: {
        seat,
        eventId: ev.id,
        title: ev.title,
        description: ev.description,
        at: now,
        ...(doctor ? { doctor } : {}),
        ...(healthChange !== 0 ? { healthChange } : {}),
      },
    };
    const healthNote =
      healthChange !== 0
        ? ` (${healthChange > 0 ? "+" : ""}${healthChange} health)`
        : "";
    summary += ` ${ev.title}: ${ev.description}${healthNote}`;
    next = pushLog(
      next,
      seat,
      `${ev.title}: ${ev.description}${healthNote}`,
      now,
    );
  }

  if (p.rental.hasApartment) {
    const weeksSince =
      p.rental.lastPaidWeek !== null ? p.week - p.rental.lastPaidWeek : 0;
    if (weeksSince >= RENT_INTERVAL_WEEKS) {
      p = {
        ...p,
        rental: {
          ...p.rental,
          rentDue: true,
          missedPayments: p.rental.missedPayments + 1,
        },
        happiness: Math.max(p.happiness - 10, 0),
      };
      summary += " Your rent is due!";
      next = pushLog(next, seat, `${p.name}'s rent is due.`, now);
    }
  }

  const players = setAt(next.players, seat, p);
  const total = players.length;
  const nextSeat = total > 1 ? (seat + 1) % total : seat;
  let round = next.round;
  let market = next.market;
  let economy = getEconomy(next);
  let economyNews: EconomyNews | null = null;
  if (nextSeat <= seat) {
    // Everyone has had their week → a round passes. The economy lurches (a
    // new phase, a shock or just a drift in prices and wages) and the stock
    // market moves with it.
    round += 1;
    const stepped = stepEconomy(economy, round, rng);
    economy = stepped.economy;
    economyNews = stepped.news;
    if (economyNews) {
      const headline = `📰 ${economyNews.title} ${economyNews.text} ${describeEconomyMove(
        economyNews.priceChange,
        economyNews.wageChange,
      )}`;
      next = pushLog(next, seat, headline, now);
      summary += ` 📰 ${economyNews.title} ${describeEconomyMove(
        economyNews.priceChange,
        economyNews.wageChange,
      )}`;
    } else if (
      Math.abs(economy.priceChange) >= 1 ||
      Math.abs(economy.wageChange) >= 1
    ) {
      next = pushLog(
        next,
        seat,
        `📊 ${describeEconomyMove(economy.priceChange, economy.wageChange)}`,
        now,
      );
    }
    const result = updateMarket(market, rng, stockDriftFor(economy));
    market = result.market;
    if (result.event === "crash")
      next = pushLog(
        next,
        seat,
        "📉 Market crash! Stock prices plunged this round.",
        now,
      );
    else if (result.event === "boom")
      next = pushLog(
        next,
        seat,
        "📈 Market boom! Stock prices surged this round.",
        now,
      );
  }
  if (total > 1) summary += ` ${players[nextSeat].name}'s turn!`;

  next = {
    ...next,
    players,
    currentSeat: nextSeat,
    round,
    market,
    economy,
    // The weekend recap carries the economy's headline (if there was one).
    lastEvent:
      economyNews && next.lastEvent
        ? { ...next.lastEvent, news: economyNews }
        : next.lastEvent,
  };
  // Winner might emerge from a favourable random event.
  if (evaluateGoals(p).achieved) {
    next = {
      ...next,
      status: "finished",
      winnerSeat: seat,
      log: [
        ...next.log,
        {
          seat,
          text: `🎉 ${p.name} reached every goal and won the game!`,
          at: now,
        },
      ].slice(-MAX_LOG_ENTRIES),
    };
  }
  return { core: next, summary };
}

// ── Read-only helpers for the UI ────────────────────────────────────────────
export function jobIsAvailable(p: PlayerState, title: string): boolean {
  const job = findJob(title);
  if (!job) return false;
  if (job.expReq - p.experience > EXP_MARGIN) return false;
  return (Object.entries(job.requiredSubjects) as [SubjectId, number][]).every(
    ([s, level]) => subjectLevel(p.subjects, s) >= level,
  );
}

/**
 * Odds of landing `title` if you apply now, or `null` when you are too far
 * below the experience requirement for them to even consider you.
 * Experience gaps, a record of missed shifts and bad luck ("no openings")
 * all lower the chance; every failed attempt raises it, and enough
 * persistence guarantees the job (as long as the education is there).
 */
export function applicationOdds(
  p: PlayerState,
  title: string,
): {
  chance: number;
  guaranteed: boolean;
  expGap: number;
  strikes: number;
  tries: number;
} | null {
  const job = findJob(title);
  if (!job) return null;
  const expGap = Math.max(0, job.expReq - p.experience);
  if (expGap > EXP_MARGIN) return null;
  const strikes = p.missedShifts ?? 0;
  const tries =
    (p.jobAttempts ?? []).find((a) => a.title === title)?.tries ?? 0;
  const chance = clamp(
    0.8 - expGap * 0.03 - strikes * 0.12 + tries * 0.2,
    0.05,
    0.95,
  );
  const guaranteed = tries >= 3 + Math.min(strikes, 2);
  return { chance, guaranteed, expGap, strikes, tries };
}

/** Jobs worth showing by default (within reach), as the original filter did. */
export function jobsWithinReach(p: PlayerState): typeof jobs {
  return jobs.filter((job) => {
    if (job.expReq === 0 && Object.keys(job.requiredSubjects).length === 0)
      return true;
    if (job.expReq > p.experience + 30) return false;
    return (
      Object.entries(job.requiredSubjects) as [SubjectId, number][]
    ).every(([s, level]) => level <= subjectLevel(p.subjects, s) + 20);
  });
}
