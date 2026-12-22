// Placement feedback for the local draft only. The server validates the final
// fleet and resolves all shots, including those in games against the bot.
export const FLEET = Object.freeze([4, 3, 3, 2, 2, 2, 1, 1, 1, 1]);

// Keep off-board coordinates for previews. Never clip a ship to make it fit.
export function cells(ship) {
  if (!ship || typeof ship !== 'object' || Array.isArray(ship)) return [];
  const { x, y, length, axis } = ship;
  if (!Number.isInteger(x) || !Number.isInteger(y) || !FLEET.includes(length) ||
      (axis !== 'H' && axis !== 'V')) return [];
  return Array.from({ length }, (_, i) => ({
    x: x + (axis === 'H' ? i : 0),
    y: y + (axis === 'V' ? i : 0)
  }));
}

function validDraft(ships) {
  const remaining = [...FLEET];
  const occupied = [];
  for (const ship of ships) {
    const decks = cells(ship);
    const index = remaining.indexOf(decks.length);
    if (index === -1) return false;
    remaining.splice(index, 1);
    for (const { x, y } of decks) {
      if (x < 0 || x > 9 || y < 0 || y > 9) return false;
      if (occupied.some(p => Math.abs(p.x - x) <= 1 && Math.abs(p.y - y) <= 1)) return false;
    }
    occupied.push(...decks);
  }
  return true;
}

export function canPlace(ships, ship) {
  return Array.isArray(ships) && ships.length < FLEET.length && validDraft([...ships, ship]);
}

export function validFleet(ships) {
  return Array.isArray(ships) && ships.length === FLEET.length && validDraft(ships);
}

// Test a move or rotation without the ship colliding with its old position.
export function relocate(ships, index, ship) {
  if (!Array.isArray(ships) || ships.length > FLEET.length || !Number.isInteger(index) ||
      index < 0 || index >= ships.length || ships[index]?.length !== ship?.length) return null;
  const next = [...ships];
  next[index] = ship;
  return validDraft(next) ? next : null;
}

const UUID_RE = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
export const DRAFT_STORAGE_KEY = 'dragos.battleship.draft.v1';

export function isRoomId(value) {
  return typeof value === 'string' && UUID_RE.test(value.trim());
}

export function sanitizeDraft(ships) {
  if (!Array.isArray(ships) || ships.length > FLEET.length) return null;
  const clean = [];
  for (const ship of ships) {
    if (!ship || typeof ship !== 'object' || Array.isArray(ship)) return null;
    const { x, y, length, axis } = ship;
    if (!Number.isInteger(x) || !Number.isInteger(y) || !FLEET.includes(length) || (axis !== 'H' && axis !== 'V')) {
      return null;
    }
    clean.push({ x, y, length, axis });
  }
  return validDraft(clean) ? clean : null;
}

export function clearRoomDraft(storage) {
  try { storage?.removeItem(DRAFT_STORAGE_KEY); } catch { /* ignore unavailable storage */ }
}

export function saveRoomDraft(storage, actorId, roomId, ships) {
  if (!storage) return false;
  if (!isRoomId(actorId) || !isRoomId(roomId)) {
    clearRoomDraft(storage);
    return false;
  }
  const clean = sanitizeDraft(ships);
  if (!clean || !clean.length) {
    clearRoomDraft(storage);
    return false;
  }
  try {
    storage.setItem(DRAFT_STORAGE_KEY, JSON.stringify({
      v: 1,
      actor: actorId.trim().toLowerCase(),
      room: roomId.trim().toLowerCase(),
      ships: clean,
    }));
    return true;
  } catch {
    return false;
  }
}

export function clearForeignDraft(storage, actorId) {
  if (!storage) return;
  if (!isRoomId(actorId)) {
    clearRoomDraft(storage);
    return;
  }
  try {
    const raw = storage.getItem(DRAFT_STORAGE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw);
    if (parsed?.v !== 1 || parsed.actor !== actorId.trim().toLowerCase()) {
      clearRoomDraft(storage);
    }
  } catch {
    clearRoomDraft(storage);
  }
}

export function loadRoomDraft(storage, actorId, roomId) {
  if (!storage || !isRoomId(actorId) || !isRoomId(roomId)) return null;
  try {
    const raw = storage.getItem(DRAFT_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    const expectedActor = actorId.trim().toLowerCase();
    const expectedRoom = roomId.trim().toLowerCase();
    if (parsed?.v !== 1 || parsed.actor !== expectedActor) {
      clearRoomDraft(storage);
      return null;
    }
    if (parsed.room !== expectedRoom) return null;
    const clean = sanitizeDraft(parsed.ships);
    if (!clean || !clean.length) {
      clearRoomDraft(storage);
      return null;
    }
    return clean;
  } catch {
    clearRoomDraft(storage);
    return null;
  }
}
