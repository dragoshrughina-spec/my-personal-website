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
