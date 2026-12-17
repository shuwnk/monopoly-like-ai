import type { PlayerLook } from "./look.js";

// Wire protocol for the Rent Showdown's coin-grab duel. Same shape as Floor
// Drop: the server owns the simulation and ticks it, clients send a movement
// vector and render snapshots.
//
// This replaced the reflex tap duel, which only needed one number from each
// client. A real-time duel cannot be adjudicated from self-reported results, so
// it has to be simulated server-side for the same reason the party round is.

// arena half-extents, shared so the client renders exactly what the server sims
export const AD_HALFX = 6;
export const AD_HALFZ = 4;

// client -> server
export const ADClient = {
  input: "ad:input", // movement intent changed
} as const;

// server -> client
export const ADServer = {
  start: "ad:start", // duel beginning: your side + who's playing + the stakes
  snap: "ad:snap", // per-tick world snapshot
  over: "ad:over", // final scores
} as const;

export interface ADInput {
  readonly dx: number; // -1 | 0 | 1
  readonly dy: number;
}

export interface ADSide {
  readonly seat: 0 | 1; // 0 = payer (the lander), 1 = owner
  readonly name: string;
  readonly look: PlayerLook;
}

export interface ADStart {
  /** which side this recipient plays, or -1 when they're only watching */
  readonly you: 0 | 1 | -1;
  readonly sides: readonly [ADSide, ADSide];
  readonly baseRent: number;
  readonly propertyName: string;
  readonly countdownSec: number;
  readonly durationSec: number;
}

export interface ADCoinSnap {
  readonly x: number;
  readonly z: number;
}

export interface ADSnapshot {
  /** [x, z] per side, index 0 = payer */
  readonly pos: readonly (readonly [number, number])[];
  readonly score: readonly [number, number];
  readonly coins: readonly ADCoinSnap[];
  /** seconds left in the duel; negative during the countdown */
  readonly time: number;
}

export interface ADOver {
  readonly score: readonly [number, number];
  /** 0 = payer won, 1 = owner won. Ties go to the payer, as the old duel did. */
  readonly winner: 0 | 1;
}
