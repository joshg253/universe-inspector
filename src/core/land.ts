// The land one settlement lives on: what is left of each resource and what its granary holds, moved on once a year. Pure arithmetic
// (no draws; the caller brings the year's harvest luck). All rates are stand-ins.

/** 0..3 each, as the surroundings rate them at the start. */
export interface LandRating {
  soil: number;
  timber: number;
  stone: number;
  ore: number;
  fish: number;
  water: number;
}

/** What the settlement does with its land in one year: heads now and at the start, and standing workplaces of each kind. */
export interface LandUse {
  people: number;
  start: number;
  farms: number;
  mills: number;
  quarries: number;
  mines: number;
  docks: number;
}

export const STOCKS = ['soil', 'timber', 'stone', 'ore', 'fish'] as const;
export type Stock = (typeof STOCKS)[number];

/** A stock below this share has nothing left worth working. */
export const SPENT = 0.05;

/** Heads (as a share of the start, plus farms) each soil rating carries without wearing. */
const SOIL_HOLDS = [0, 0.85, 1.2, 1.55];
const PER_FARM = 0.1; // added pressure of each farm past what the soil has room for (one per rating point)
const SOIL_WEAR = 0.01; // share lost per year per unit of pressure past what it holds
const SOIL_REST = 0.004; // share of the gap won back per year
const CUT = 0.006; // timber one mill takes per year, on ground rated 1
const WOOD_GROWTH = 0.022;
const CATCH = 0.008; // fish one dock takes
const FISH_GROWTH = 0.032;
const QUARRIED = 0.001;
const MINED = 0.0012;
/** The granary holds at most this many years of food; a settlement starts with half of one. */
const STORE_MAX = 1;
const SURPLUS = 1.1; // an ordinary harvest on unworn land, per head it has to feed

export class Land {
  readonly stock: Record<Stock, number> = { soil: 1, timber: 1, stone: 1, ore: 1, fish: 1 };
  /** Years of food laid by. */
  store = 0.5;
  /** Whether the last year ran short with the granary empty. */
  famine = false;

  /** `share` is the part of its surroundings this settlement has to itself (1: no neighbor uses any of it). */
  constructor(
    readonly rating: LandRating,
    share = 1,
  ) {
    this.share = Math.max(0.01, share);
  }

  private readonly share: number;

  /** What the resource rates now, 0..3. */
  level(k: Stock): number {
    return this.rating[k] * this.stock[k];
  }

  /** What the surroundings give now against what they gave at the start, 0..1; food counts double. */
  livelihood(): number {
    const r = this.rating;
    const other = r.timber + r.stone + r.ore;
    const food = this.foodWeight();
    if (other + food === 0) return 1;
    const left = r.timber * this.stock.timber + r.stone * this.stock.stone + r.ore * this.stock.ore;
    return (left + 2 * food * this.foodFraction()) / (other + 2 * food);
  }

  /** The same for food alone: soil, fish and water (which never runs out). */
  foodFraction(): number {
    const whole = this.foodWeight();
    if (whole === 0) return 1;
    const r = this.rating;
    return (0.5 * r.soil * this.stock.soil + 0.3 * r.fish * this.stock.fish + 0.2 * r.water) / whole;
  }

  private foodWeight(): number {
    return 0.5 * this.rating.soil + 0.3 * this.rating.fish + 0.2 * this.rating.water;
  }

  /** One year of use; `harvest` is the year's luck, 1 ordinary. */
  year(use: LandUse, harvest: number): void {
    const s = this.stock;
    const r = this.rating;
    const s0 = this.share;
    if (r.soil > 0) {
      const pressure = use.people / Math.max(1, use.start) + PER_FARM * Math.max(0, Math.min(2, use.farms - r.soil));
      const over = use.people > 0 ? Math.max(0, pressure - SOIL_HOLDS[r.soil]! * s0) : 0;
      s.soil = clamp(s.soil - SOIL_WEAR * over * s.soil + SOIL_REST * (1 - s.soil));
    }
    // Wood and fish grow back fastest at half stock; a little seed stock drifts in even when they are gone.
    const renew = (left: number, rating: number, takers: number, take: number, grow: number) =>
      rating > 0 ? clamp(left + grow * (left + 0.05) * (1 - left) - (take * Math.min(takers, rating + 1)) / (rating * s0)) : left;
    s.timber = renew(s.timber, r.timber, use.mills, CUT, WOOD_GROWTH);
    s.fish = renew(s.fish, r.fish, use.docks, CATCH, FISH_GROWTH);
    if (r.stone > 0) s.stone = clamp(s.stone - (QUARRIED * Math.min(use.quarries, r.stone + 1)) / (r.stone * s0));
    if (r.ore > 0) s.ore = clamp(s.ore - (MINED * Math.min(use.mines, r.ore + 1)) / (r.ore * s0));

    // The granary takes the year's surplus or gives up what is short, in years of food.
    // Crowding past what the land carries is left to births and arrivals, so a town never eats more than its land can give in an
    // ordinary year: only a run of bad harvests empties the store.
    const food = this.foodFraction();
    const balance = SURPLUS * food * harvest - Math.min(food, use.people / Math.max(1, use.start));
    this.famine = this.store + balance < 0;
    this.store = Math.max(0, Math.min(STORE_MAX, this.store + balance));
  }
}

const clamp = (v: number): number => Math.max(0, Math.min(1, v));
