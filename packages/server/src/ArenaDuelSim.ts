import { AD_HALFX, AD_HALFZ, type ADCoinSnap, type ADSnapshot } from "@party-monopoly/types";

// Authoritative simulation of the Rent Showdown duel: two players scramble for
// coins in a small arena, most coins wins. Ported from the hotseat ArenaDuel so
// the numbers feel identical; the difference is that the server owns it, because
// a client-reported score is just a number a tampered client can pick.
//
// Deliberately mirrors FloorDropSim: construct, setInput, update(dt), snapshot(),
// `over`. GameRoom drives both the same way.

const MOVE = 6.2; // units/sec
const PICKUP = 0.72; // how close counts as grabbing a coin
const COIN_CAP = 6;
const SPAWN_EVERY = 0.55;
const STEP = 0.05; // longest single step, so nobody skips over a coin
const MAX_CATCHUP = 0.5; // a longer stall than this is dropped rather than replayed
const BOT_REACT = 0.12; // bot re-picks its target this often

interface Duellist {
  x: number;
  z: number;
  score: number;
  isBot: boolean;
  input: { dx: number; dy: number };
  botT: number;
}

interface Coin {
  x: number;
  z: number;
  active: boolean;
}

export class ArenaDuelSim {
  readonly sides: [Duellist, Duellist];
  private coins: Coin[] = [];
  private spawnT = 0.4;
  private elapsed = 0;
  private countdown: number;
  private duration: number;
  private random: () => number;
  over = false;

  constructor(opts: { countdownSec: number; durationSec: number; bots?: readonly boolean[]; random?: () => number }) {
    this.random = opts.random ?? Math.random;
    this.countdown = opts.countdownSec;
    this.duration = opts.durationSec;
    const mk = (x: number, isBot: boolean): Duellist => ({ x, z: 0, score: 0, isBot, input: { dx: 0, dy: 0 }, botT: 0 });
    this.sides = [mk(-AD_HALFX * 0.6, opts.bots?.[0] ?? false), mk(AD_HALFX * 0.6, opts.bots?.[1] ?? false)];
    for (let i = 0; i < COIN_CAP + 2; i++) this.coins.push({ x: 0, z: 0, active: false });
  }

  setInput(seat: number, dx: number, dy: number): void {
    const d = this.sides[seat];
    if (d && !d.isBot) d.input = { dx: Math.sign(dx), dy: Math.sign(dy) };
  }

  /** a player who left hands their side to the AI, so the duel still resolves */
  makeBot(seat: number): void {
    const d = this.sides[seat];
    if (d) d.isBot = true;
  }
  takeOver(seat: number): void {
    const d = this.sides[seat];
    if (d) {
      d.isBot = false;
      d.input = { dx: 0, dy: 0 };
    }
  }

  /** 0 = payer, 1 = owner. A tie goes to the payer, matching the old duel's draw rule. */
  get winner(): 0 | 1 {
    return this.sides[0].score >= this.sides[1].score ? 0 : 1;
  }
  get score(): [number, number] {
    return [this.sides[0].score, this.sides[1].score];
  }

  // A busy server ticks late; catch up in small steps so the duel still takes as
  // long as its clock says.
  update(dt: number): void {
    for (let left = Math.min(dt, MAX_CATCHUP); left > 1e-6 && !this.over; left -= STEP) this.step(Math.min(STEP, left));
  }

  private step(dt: number): void {

    // countdown first: nobody moves, no coins
    if (this.countdown > 0) {
      this.countdown -= dt;
      return;
    }

    this.elapsed += dt;
    this.spawnT -= dt;
    if (this.spawnT <= 0 && this.coins.filter((c) => c.active).length < COIN_CAP) {
      this.spawnT = SPAWN_EVERY;
      this.spawn();
    }

    for (const d of this.sides) {
      if (d.isBot) this.botAim(d, dt);
      const len = Math.hypot(d.input.dx, d.input.dy);
      if (len > 0) {
        d.x += (d.input.dx / len) * MOVE * dt;
        d.z += (d.input.dy / len) * MOVE * dt;
        d.x = Math.max(-AD_HALFX + 0.5, Math.min(AD_HALFX - 0.5, d.x));
        d.z = Math.max(-AD_HALFZ + 0.5, Math.min(AD_HALFZ - 0.5, d.z));
      }
    }

    // with both in reach the closer one gets the coin; level, it's a coin toss
    for (const c of this.coins) {
      if (!c.active) continue;
      const [a, b] = this.sides.map((d) => Math.hypot(c.x - d.x, c.z - d.z)) as [number, number];
      if (Math.min(a, b) >= PICKUP) continue;
      c.active = false;
      const first = a === b ? this.random() < 0.5 : a < b;
      this.sides[first ? 0 : 1].score++;
    }

    if (this.elapsed >= this.duration) this.over = true;
  }

  private spawn(): void {
    const c = this.coins.find((k) => !k.active);
    if (!c) return;
    c.x = (this.random() - 0.5) * (AD_HALFX * 2 - 1.4);
    c.z = (this.random() - 0.5) * (AD_HALFZ * 2 - 1.4);
    c.active = true;
  }

  // head for the nearest coin, re-deciding a few times a second so it doesn't
  // jitter between two equidistant ones
  private botAim(d: Duellist, dt: number): void {
    d.botT -= dt;
    if (d.botT > 0) return;
    d.botT = BOT_REACT;
    let best: Coin | null = null;
    let bd = Infinity;
    for (const c of this.coins) {
      if (!c.active) continue;
      const dist = Math.hypot(c.x - d.x, c.z - d.z);
      if (dist < bd) {
        bd = dist;
        best = c;
      }
    }
    if (!best) {
      d.input = { dx: 0, dy: 0 };
      return;
    }
    d.input = { dx: Math.sign(best.x - d.x), dy: Math.sign(best.z - d.z) };
  }

  snapshot(): ADSnapshot {
    const coins: ADCoinSnap[] = [];
    for (const c of this.coins) if (c.active) coins.push({ x: round2(c.x), z: round2(c.z) });
    return {
      pos: this.sides.map((d) => [round2(d.x), round2(d.z)] as const),
      score: [this.sides[0].score, this.sides[1].score],
      coins,
      // negative while counting in, so the client can show "3… 2… 1…"
      time: this.countdown > 0 ? -this.countdown : Math.max(0, this.duration - this.elapsed),
    };
  }
}

// snapshots go out 20×/sec to every client; two decimals is plenty for a 12-unit arena
const round2 = (n: number): number => Math.round(n * 100) / 100;
