import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createInitialState, type GameState } from "@party-monopoly/engine";
import { ADClient, ADServer, asMinigameId, asPlayerId, FDServer, S2C, type ADStart } from "@party-monopoly/types";
import type { ArenaDuelSim } from "../ArenaDuelSim.js";
import { GameRoom } from "../GameRoom.js";

// GameRoom driven directly, without sockets: two seated fake clients that record
// what they're sent. The private fields are reached through this view of the room.
interface FakeClient {
  sessionId: string;
  send: (type: string, message: unknown) => void;
}

interface RoomInternals {
  game: GameState | null;
  seats: Map<string, ReturnType<typeof asPlayerId>>;
  started: boolean;
  partySim: { fighters: { isBot: boolean }[] } | null;
  duelSim: ArenaDuelSim | null;
  clients: FakeClient[];
  onMessageHandlers: Record<string, { callback: (client: FakeClient, message: unknown) => void }>;
  sendSnapshot(client: FakeClient): void;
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
      minigameId: asMinigameId("rent-duel"),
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

  // run the duel to its result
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

describe("leaving and returning during a minigame", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(console, "log").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  // drop client "b" the way a closed socket does, and hand back the switch that
  // either reconnects them or lets their window run out
  function drop(room: GameRoom, view: RoomInternals) {
    const client = view.clients.find((c) => c.sessionId === "b")!;
    let back!: (c: unknown) => void;
    let expire!: () => void;
    vi.spyOn(room, "allowReconnection").mockReturnValue(
      new Promise((resolve, reject) => {
        back = resolve;
        expire = () => reject(new Error("window over"));
      }) as never,
    );
    view.clients.splice(view.clients.indexOf(client), 1);
    const left = room.onLeave(client as never, false);
    return {
      expire: async () => {
        expire();
        await left;
      },
      reconnect: async () => {
        view.clients.push(client);
        back(client);
        await left;
        return client;
      },
    };
  }

  it("bots a dropped duellist and gives the fighter back on return", async () => {
    const { room, view, sent } = seatedRoom();
    view.game = rentDuelState(0);
    view.startShowdown();
    const input = (dx: number) => view.onMessageHandlers[ADClient.input]!.callback(view.clients.find((c) => c.sessionId === "b")!, { dx, dy: 0 });
    room.onCreate(undefined); // registers the message handlers
    input(1);
    const payer = view.duelSim!.sides[0]; // "b" holds p1, who landed on p0's property
    expect(payer).toMatchObject({ isBot: false, input: { dx: 1 } });

    const conn = drop(room, view);
    expect(payer.isBot).toBe(true);

    const client = await conn.reconnect();
    expect(payer).toMatchObject({ isBot: false, input: { dx: 0, dy: 0 } });
    sent.length = 0;
    view.sendSnapshot(client);
    expect(sent.map((m) => m.type)).toEqual([S2C.state, ADServer.start]);
    expect((sent[1]!.message as ADStart).you).toBe(0);
    input(-1);
    expect(payer.input.dx).toBe(-1);
    view.clearTimers();
  });

  it("puts a returning player back into the party round", async () => {
    const { room, view, sent } = seatedRoom();
    view.game = rentDuelState(1);
    playToParty(view);
    const conn = drop(room, view);
    expect(view.partySim!.fighters[1]!.isBot).toBe(true);

    const client = await conn.reconnect();
    expect(view.partySim!.fighters[1]!.isBot).toBe(false);
    sent.length = 0;
    view.sendSnapshot(client);
    expect(sent.map((m) => m.type)).toEqual([S2C.state, FDServer.start]);
    view.clearTimers();
  });

  it("starts a party round with a bot for a player who is away", () => {
    const { room, view } = seatedRoom();
    view.game = rentDuelState(1);
    drop(room, view);
    playToParty(view);
    expect(view.partySim!.fighters.slice(0, 2).map((f) => f.isBot)).toEqual([false, true]);
    view.clearTimers();
  });

  it("forfeits a player whose window runs out mid-duel", async () => {
    const { room, view } = seatedRoom();
    view.game = rentDuelState(0);
    view.startShowdown();
    await drop(room, view).expire();
    expect(view.game.phase).toBe("GAME_OVER");
    expect(view.duelSim).toBeNull();
    view.clearTimers();
  });

  it("stops the duel when the clock ends the game", () => {
    const { view } = seatedRoom();
    view.game = rentDuelState(0);
    view.startShowdown();
    vi.advanceTimersByTime(3000);
    view.timeUp();
    expect(view.game.phase).toBe("GAME_OVER");
    expect(view.duelSim).toBeNull();
    view.clearTimers();
  });

  function playToParty(view: RoomInternals) {
    view.startShowdown();
    for (let i = 0; i < 400 && !view.partySim; i++) vi.advanceTimersByTime(50);
    expect(view.partySim).not.toBeNull();
  }
});
