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

// Infer guaranteed water only from a complete, publicly observed sunk hull.
// Feed this function the shots against one board, never hidden ship layouts.
// Markers are display-only; they must never become actual shots or statistics.
export function shotMarkers(shots) {
  const marks = new Map();
  const occupied = new Set();
  const pending = [];
  function neighbours(index, diagonal) {
    const x = index % 10, y = Math.floor(index / 10);
    const result = [];
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      if ((!dx && !dy) || (!diagonal && dx && dy)) continue;
      const nx = x + dx, ny = y + dy;
      if (nx >= 0 && nx < 10 && ny >= 0 && ny < 10) result.push(ny * 10 + nx);
    }
    return result;
  }
  for (const {x, y, outcome} of shots) {
    if (!Number.isInteger(x) || !Number.isInteger(y) || x < 0 || x > 9 || y < 0 || y > 9 ||
        !['hit', 'sunk', 'miss'].includes(outcome)) continue;
    const index = y * 10 + x;
    marks.set(index, outcome);
    if (outcome === 'hit' || outcome === 'sunk') occupied.add(index);
    if (outcome === 'sunk') pending.push(index);
  }
  // Distinct legal ships cannot touch orthogonally or diagonally. Flood only
  // orthogonal public hit cells connected to a server-confirmed sunk cell.
  const sunk = new Set(pending);
  while (pending.length) {
    const index = pending.pop();
    marks.set(index, 'sunk');
    for (const next of neighbours(index, false)) {
      if (occupied.has(next) && !sunk.has(next)) {
        sunk.add(next);
        pending.push(next);
      }
    }
  }
  for (const index of sunk) for (const next of neighbours(index, true)) {
    if (!marks.has(next)) marks.set(next, 'watermark');
  }
  return marks;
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
