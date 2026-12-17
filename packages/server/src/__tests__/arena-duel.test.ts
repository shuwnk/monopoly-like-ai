import { describe, expect, it } from "vitest";
import { AD_HALFX, AD_HALFZ } from "@party-monopoly/types";
import { ArenaDuelSim } from "../ArenaDuelSim.js";

// small deterministic generator so a failing run can be repeated
function seeded(seed: number): () => number {
  let s = seed;
  return () => {
    s = (s * 1664525 + 1013904223) % 4294967296;
    return s / 4294967296;
  };
}

function play(sim: ArenaDuelSim, dt = 0.05): number {
  let t = 0;
  for (; !sim.over && t < 60; t += dt) sim.update(dt);
  return t;
}

const bots = (seed: number) => new ArenaDuelSim({ countdownSec: 2, durationSec: 10, bots: [true, true], random: seeded(seed) });

describe("arena duel", () => {
  it("holds everyone still through the countdown", () => {
    const sim = new ArenaDuelSim({ countdownSec: 2, durationSec: 10 });
    const from = sim.sides[0].x;
    sim.setInput(0, 1, 0);
    for (let i = 0; i < 30; i++) sim.update(0.05);
    expect(sim.sides[0].x).toBe(from);
    expect(sim.snapshot().time).toBeLessThan(0);
  });

  it("takes as long as it says, even when the server ticks late", () => {
    expect(play(bots(1), 0.05)).toBeCloseTo(12, 0);
    expect(play(bots(1), 0.2)).toBeCloseTo(12, 0);
  });

  it("keeps a player who never lets go inside the arena", () => {
    const sim = new ArenaDuelSim({ countdownSec: 0, durationSec: 10 });
    sim.setInput(0, 1, 1);
    play(sim);
    expect(Math.abs(sim.sides[0].x)).toBeLessThan(AD_HALFX);
    expect(Math.abs(sim.sides[0].z)).toBeLessThan(AD_HALFZ);
  });

  it("gives a contested coin to whoever is closer, whichever side they play", () => {
    for (const closer of [0, 1] as const) {
      const sim = new ArenaDuelSim({ countdownSec: 0, durationSec: 10, random: () => 0.5 }); // coins land dead centre
      sim.sides[closer].x = 0.2;
      sim.sides[closer === 0 ? 1 : 0].x = -0.5;
      for (let i = 0; i < 9; i++) sim.update(0.05);
      expect(sim.score[closer]).toBe(1);
      expect(sim.score[closer === 0 ? 1 : 0]).toBe(0);
    }
  });

  it("is even between two equal bots, apart from ties going to the payer", () => {
    let payer = 0;
    let owner = 0;
    for (let seed = 1; seed <= 2000; seed++) {
      const sim = bots(seed * 7919);
      play(sim);
      if (sim.score[0] > sim.score[1]) payer++;
      else if (sim.score[1] > sim.score[0]) owner++;
    }
    expect(payer / (payer + owner)).toBeGreaterThan(0.46);
    expect(payer / (payer + owner)).toBeLessThan(0.54);
  });
});
