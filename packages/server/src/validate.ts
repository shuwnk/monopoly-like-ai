import type { GameState } from "@party-monopoly/engine";
import type { ReflexInput } from "@party-monopoly/minigame-harness";
import type { ClientAction, ClientActionType, FDInput, PlayerId } from "@party-monopoly/types";

// Pure gatekeeper: is this player allowed to send this action right now? The
// reducer is the source of truth for what an action *does*, but it silently
// no-ops illegal input. Online we want to reject instead, so we mirror the
// reducer's phase/turn guards here and unit-test them without a live room.
export function isLegalAction(state: GameState, playerId: PlayerId, action: ClientActionType): boolean {
  if (state.phase === "GAME_OVER" || state.phase === "RENT_SHOWDOWN") return false;

  const active = state.players[state.activePlayerIndex];
  // every player action below is taken on your own turn
  if (!active || active.id !== playerId || active.bankrupt) return false;

  switch (action) {
    case "ROLL_DICE":
    case "PAY_JAIL_FINE":
      return state.phase === "AWAITING_ROLL";
    // give up either on your own turn or when facing a debt you can't/won't cover
    case "DECLARE_BANKRUPT":
      return state.phase === "AWAITING_ROLL" || state.phase === "AWAITING_DEBT_PAYMENT";
    case "BUY_PROPERTY":
    case "DECLINE_BUY":
      return state.phase === "AWAITING_BUY_DECISION";
    case "END_TURN":
      return state.phase === "TURN_END";
    // building is offered only when you land on a stall you can improve (the
    // reducer enforces ownership, cost, and the build-level gate on top of this)
    case "BUILD_HOUSE":
    case "DECLINE_BUILD":
      return state.phase === "AWAITING_BUILD_DECISION";
    // sell voluntarily on your turn, or to service a debt; auto-sell only in debt
    case "SELL_TILE":
      return state.phase === "AWAITING_ROLL" || state.phase === "AWAITING_DEBT_PAYMENT";
    case "AUTO_SELL":
      return state.phase === "AWAITING_DEBT_PAYMENT";
    case "SELECT_WORLD_CUP_TILE":
      return state.phase === "AWAITING_WORLD_CUP";
    case "SELECT_AIRPORT_TILE":
      return state.phase === "AWAITING_AIRPORT";
  }
}

// Client messages arrive as whatever was put on the socket; the message types only
// describe what our own client sends. Each parser returns null for anything else.

// a Record so that adding a ClientActionType without listing it here fails to compile
const ACTION_TYPES: Record<ClientActionType, true> = {
  ROLL_DICE: true,
  BUY_PROPERTY: true,
  DECLINE_BUY: true,
  PAY_JAIL_FINE: true,
  END_TURN: true,
  DECLARE_BANKRUPT: true,
  BUILD_HOUSE: true,
  DECLINE_BUILD: true,
  SELL_TILE: true,
  AUTO_SELL: true,
  SELECT_WORLD_CUP_TILE: true,
  SELECT_AIRPORT_TILE: true,
};

function fields(raw: unknown): Record<string, unknown> {
  return typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>) : {};
}

export function parseAction(raw: unknown): ClientAction | null {
  const { type, squareId } = fields(fields(raw).action);
  if (typeof type !== "string" || !Object.hasOwn(ACTION_TYPES, type)) return null;
  const known = type as ClientActionType;
  if (squareId === undefined || squareId === null) return { type: known };
  return Number.isInteger(squareId) ? { type: known, squareId: squareId as number } : null;
}

export function parseTap(raw: unknown): ReflexInput | null {
  const { reactionMs, falseStart } = fields(raw);
  if (typeof falseStart !== "boolean") return null;
  if (reactionMs !== null && !Number.isFinite(reactionMs)) return null;
  return { reactionMs: reactionMs as number | null, falseStart };
}

// Direction only. A NaN let through here would stick to the fighter's position.
export function parseMove(raw: unknown): FDInput | null {
  const { dx, dy } = fields(raw);
  if (!Number.isFinite(dx) || !Number.isFinite(dy)) return null;
  return { dx: Math.sign(dx as number), dy: Math.sign(dy as number) };
}
