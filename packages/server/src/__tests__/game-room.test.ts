import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createInitialState, type GameState } from "@party-monopoly/engine";
import { asMinigameId, asPlayerId, FDServer, S2C } from "@party-monopoly/types";
import { GameRoom } from "../GameRoom.js";

// GameRoom driven directly, without sockets: two seated fake clients that record
// what they're sent. The private fields are reached through this view of the room.
interface RoomInternals {
  game: GameState | null;
  seats: Map<string, ReturnType<typeof asPlayerId>>;
  started: boolean;
  partySim: unknown;
  clients: unknown[];
  startShowdown(): void;
  clearTimers(): void;
  forfeit(seat: ReturnType<typeof asPlayerId>): void;
  timeUp(): void;
}

const P0 = asPlayerId("p0");
const P1 = asPlayerId("p1");

function seatedRoom() {
  const room = new GameRoom();
  const view = room as unknown as RoomInternals;
  const sent: { to: string; type: string; message: unknown }[] = [];
  for (const [sessionId, seat] of [["a", P0], ["b", P1]] as const) {
    view.clients.push({
      sessionId,
      send: (type: string, message: unknown) => sent.push({ to: sessionId, type, message }),
    });
    view.seats.set(sessionId, seat);
  }
  vi.spyOn(room, "broadcast").mockImplementation(((type: string, message: unknown) => {
    for (const to of ["a", "b"]) sent.push({ to, type, message });
  }) as never);
  view.started = true;
  return { room, view, sent };
}

// p1 owes p0 rent on the last turn of a lap; `round` is the lap being played
function rentDuelState(round: number): GameState {
  const base = createInitialState({
    seed: 1,
    players: [
      { id: P0, name: "Ana", isAI: false },
      { id: P1, name: "Beto", isAI: false },
    ],
    tunables: { partyGames: ["floordrop"], partyRoundEveryLaps: 2 },
  });
  return {
    ...base,
    round,
    activePlayerIndex: 1,
    phase: "RENT_SHOWDOWN",
    lastRoll: [1, 2],
    pendingMinigame: {
      minigameId: asMinigameId("reflex-tap"),
      participants: [
        { playerId: P1, isAI: false },
        { playerId: P0, isAI: false },
      ],
      context: { reason: "RENT_SHOWDOWN", stakeData: { propertyId: 1, baseRent: 1000 } },
      config: {},
    } as GameState["pendingMinigame"],
  };
}

describe("a rent duel resolving", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(console, "log").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  // run the duel to its result; nobody taps, so it ends on the tap timeout
  function playDuel(view: RoomInternals) {
    view.startShowdown();
    for (let i = 0; i < 300 && view.game?.phase === "RENT_SHOWDOWN"; i++) vi.advanceTimersByTime(100);
  }

  it("starts the party round when the duel ends the lap, once the result has shown", () => {
    const { view, sent } = seatedRoom();
    view.game = rentDuelState(1);
    playDuel(view);

    expect(view.game.phase).toBe("PARTY_ROUND");
    expect(view.partySim).toBeNull();
    vi.advanceTimersByTime(2500);
    expect(view.partySim).not.toBeNull();
    expect(sent.filter((m) => m.type === FDServer.start).map((m) => m.to)).toEqual(["a", "b"]);
    // the client drops the party view on any board state, so the start must come last
    const last = sent.filter((m) => m.to === "a" && (m.type === S2C.state || m.type === FDServer.start)).at(-1);
    expect(last?.type).toBe(FDServer.start);
    view.clearTimers();
  });

  it("hands the turn on as usual when no party round is due", () => {
    const { view } = seatedRoom();
    view.game = rentDuelState(0);
    playDuel(view);
    vi.advanceTimersByTime(2500);

    expect(view.partySim).toBeNull();
    expect(view.game.pendingMinigame).toBeNull();
    expect(view.game.activePlayerIndex).toBe(0);
    view.clearTimers();
  });

  it("doesn't start the round if a player quits before it begins", () => {
    const { view } = seatedRoom();
    view.game = rentDuelState(1);
    playDuel(view);
    view.forfeit(P0);
    vi.advanceTimersByTime(5000);

    expect(view.game.phase).toBe("GAME_OVER");
    expect(view.partySim).toBeNull();
    view.clearTimers();
  });

  it("doesn't start the round if the clock runs out before it begins", () => {
    const { view } = seatedRoom();
    view.game = rentDuelState(1);
    playDuel(view);
    view.timeUp();
    vi.advanceTimersByTime(5000);

    expect(view.game.phase).toBe("GAME_OVER");
    expect(view.partySim).toBeNull();
    view.clearTimers();
  });
});
