// Safe transfer of internal room invitation links across hosted Supabase Auth.
// Strictly allowlists internal paths, games, UUIDs and 6-digit codes.
// Never accepts arbitrary URLs/origins, never auto-joins, and never mixes with password recovery.
import { isRoomCode, isRoomUuid, parseJoinHash } from './friend-session.js';
import { socialText as t } from './social-locale.js';

export const AUTH_INVITE_STORAGE_KEY = 'dragos.authInviteReturn.v1';
export const INVITE_RETURN_TTL_MS = 10 * 60 * 1000;

export const INVITE_RETURN_ROUTES = Object.freeze([
  Object.freeze({ tag: 'games', path: 'tic-tac-toe.html', game: 'xo' }),
  Object.freeze({ tag: 'friends', path: 'friends.html', game: 'xo' }),
  Object.freeze({ tag: 'battleship', path: 'battleship.html', game: 'battleship' }),
  Object.freeze({ tag: 'chess', path: 'chess.html', game: 'chess' }),
]);

const ROUTE_BY_TAG = new Map(INVITE_RETURN_ROUTES.map(r => [r.tag, r]));
const FORBIDDEN_REDIRECT_PARAMS = new Set([
  'next', 'redirect', 'redirect_to', 'redirectto', 'return', 'returnto', 'return_to',
  'url', 'target', 'dest', 'destination', 'goto', 'continue', 'callback',
]);

// Direct friend invitations contain no join code. Battleship has exactly one
// private room ID; the other games issue an independent invitation ID as well.
const exactId = id => typeof id === 'string' && id.length === 36 && isRoomUuid(id);
export function directRoomQuery(tag, roomId, inviteId = null) {
  if (!exactId(roomId) || !['games','chess','battleship'].includes(tag)) return null;
  if (tag === 'battleship' ? inviteId !== null : !exactId(inviteId)) return null;
  return '?room='+roomId.toLowerCase()+(inviteId?'&invite='+inviteId.toLowerCase():'');
}
export function readDirectRoom(tag, search, hash) {
  if (hash || typeof search !== 'string' || search.length > 90) return null;
  const [roomPart,invitePart,...extra]=search.split('&');
  if (extra.length || !roomPart.startsWith('?room=') || (invitePart!==undefined&&!invitePart.startsWith('invite='))) return null;
  const roomId=roomPart.slice(6).toLowerCase(), inviteId=invitePart===undefined?null:invitePart.slice(7).toLowerCase();
  const canonical=directRoomQuery(tag,roomId,inviteId);
  return canonical && canonical===search.toLowerCase() ? {kind:'direct',roomId,inviteId} : null;
}
export function directFragment(link) {
  return '#direct='+link.roomId+(link.inviteId?'.'+link.inviteId:'');
}
export function gameAccountHref(tag,search,hash) {
  const direct=readDirectRoom(tag,search,hash);
  const fragment=direct ? directFragment(direct) : hash;
  if (!direct && search && search!=='?from='+tag) return null;
  if (!direct && !fragment?.startsWith('#join=')) return null;
  const checked=parseAccountInvite('?from='+tag,fragment);
  return checked?.status==='ok' ? 'account.html?from='+tag+fragment : null;
}

export function withinInviteLifetime(createdAt, expiresAt, now = Date.now()) {
  if (!Number.isFinite(createdAt) || !Number.isFinite(expiresAt) || !Number.isFinite(now)) return false;
  if (expiresAt <= createdAt || (expiresAt - createdAt) > INVITE_RETURN_TTL_MS) return false;
  return now >= createdAt && now < expiresAt;
}

export function gameDisplayName(game) {
  if (game === 'xo') return t('Крестики-нолики', 'Tic-Tac-Toe');
  if (game === 'battleship') return t('Морской бой', 'Battleship');
  if (game === 'chess') return t('Шахматы', 'Chess');
  return t('Игра', 'Game');
}

export function isRecoveryContext(search = '', hash = '') {
  const qs = typeof search === 'string' ? search : '';
  const hs = typeof hash === 'string' ? hash : '';
  try {
    const sp = new URLSearchParams(qs.startsWith('?') ? qs.slice(1) : qs);
    if (sp.get('flow') === 'recovery' || sp.get('type') === 'recovery') return true;
    const fp = new URLSearchParams(hs.startsWith('#') ? hs.slice(1) : hs);
    if (fp.get('type') === 'recovery' || fp.get('flow') === 'recovery') return true;
  } catch {
    return false;
  }
  return false;
}

/**
 * Parse an incoming invite return on account.html.
 * Accepted canonical format: ?from=<tag>#join=<game>.<uuid>.<6digits>
 * Returns:
 *   null                           — normal account visit (no invite / no redirect attempt)
 *   { status: 'recovery_blocked' } — password recovery context (must never mix with invites)
 *   { status: 'invalid', reason }  — tampered, open-redirect, mismatched or malformed invite
 *   { status: 'ok', invite }       — strictly validated pending invite object
 */
export function parseAccountInvite(search, hash, now = Date.now()) {
  const rawSearch = typeof search === 'string' ? search : '';
  const rawHash = typeof hash === 'string' ? hash : '';

  if (isRecoveryContext(rawSearch, rawHash)) {
    return { status: 'recovery_blocked' };
  }

  const sp = new URLSearchParams(rawSearch.startsWith('?') ? rawSearch.slice(1) : rawSearch);
  const paramKeys = [...sp.keys()];
  const hasForbiddenRedirect = paramKeys.some(k => FORBIDDEN_REDIRECT_PARAMS.has(k.toLowerCase()));
  const hasFrom = sp.has('from');
  const hasJoinHash = rawHash.startsWith('#join=');

  if (hasForbiddenRedirect) {
    return { status: 'invalid', reason: 'FORBIDDEN_REDIRECT' };
  }
  if (!hasFrom && !hasJoinHash && !rawHash.startsWith('#direct=')) {
    return null;
  }
  // Exact canonical ?from=<tag> without duplicates, encodings or extra params.
  const tagValues = sp.getAll('from');
  if (tagValues.length !== 1 || paramKeys.length !== 1) {
    return { status: 'invalid', reason: 'INVALID_ROUTE' };
  }
  const route = ROUTE_BY_TAG.get(tagValues[0]);
  if (!route || rawSearch !== '?from=' + route.tag) {
    return { status: 'invalid', reason: 'INVALID_ROUTE' };
  }
  if (rawHash.startsWith('#direct=')) {
    const parts=rawHash.slice(8).split('.');
    const roomId=parts[0],inviteId=parts.length===2?parts[1]:null;
    if (parts.length>2 || !directRoomQuery(route.tag,roomId,inviteId)) return {status:'invalid',reason:'INVALID_LINK'};
    return {status:'ok',invite:{v:1,tag:route.tag,path:route.path,game:route.game,kind:'direct',
      roomId:roomId.toLowerCase(),inviteId:inviteId?.toLowerCase()??null,
      createdAt:now,expiresAt:now+INVITE_RETURN_TTL_MS,boundUserId:null}};
  }
  if (!hasJoinHash || rawHash.length > 64) {
    return { status: 'invalid', reason: 'INVALID_LINK' };
  }
  const parsed = parseJoinHash(rawHash);
  if (!parsed?.ok || parsed.game !== route.game || parsed.roomId.length !== 36) {
    return { status: 'invalid', reason: 'INVALID_LINK' };
  }
  if (rawHash.toLowerCase() !== `#join=${route.game}.${parsed.roomId}.${parsed.code}`) {
    return { status: 'invalid', reason: 'INVALID_LINK' };
  }

  return {
    status: 'ok',
    invite: {
      v: 1,
      tag: route.tag,
      path: route.path,
      game: route.game,
      roomId: parsed.roomId,
      code: parsed.code,
      createdAt: now,
      expiresAt: now + INVITE_RETURN_TTL_MS,
      boundUserId: null,
    },
  };
}

export function validateStoredInvite(raw, now = Date.now(), expectedUserId = undefined) {
  if (!raw || typeof raw !== 'object' || raw.v !== 1) {
    return { ok: false, reason: 'INVALID' };
  }
  const route = ROUTE_BY_TAG.get(raw.tag);
  // Normalize unexpired v1 bookmarks saved before the catalog split.
  const legacyXO = raw.tag === 'games' && raw.path === 'games.html';
  if (!route || (!legacyXO && raw.path !== route.path) || raw.game !== route.game) {
    return { ok: false, reason: 'INVALID' };
  }
  if (typeof raw.roomId !== 'string' || raw.roomId.length !== 36 || !isRoomUuid(raw.roomId)) {
    return { ok: false, reason: 'INVALID' };
  }
  const direct = raw.kind === 'direct';
  if (direct ? ('code' in raw || !('inviteId' in raw) || !directRoomQuery(raw.tag,raw.roomId,raw.inviteId))
             : ('kind' in raw || 'inviteId' in raw || typeof raw.code !== 'string' || !isRoomCode(raw.code))) {
    return { ok: false, reason: 'INVALID' };
  }
  if (raw.boundUserId !== null && (typeof raw.boundUserId !== 'string' || !raw.boundUserId.trim())) {
    return { ok: false, reason: 'INVALID' };
  }
  if (!withinInviteLifetime(raw.createdAt, raw.expiresAt, now)) {
    return { ok: false, reason: 'EXPIRED' };
  }
  if (expectedUserId !== undefined && raw.boundUserId !== null && raw.boundUserId !== expectedUserId) {
    return { ok: false, reason: 'ACCOUNT_MISMATCH' };
  }
  return {
    ok: true,
    invite: {
      v: 1,
      tag: route.tag,
      path: route.path,
      game: route.game,
      roomId: raw.roomId.toLowerCase(),
      ...(direct ? {kind:'direct',inviteId:raw.inviteId?.toLowerCase()??null} : {code:raw.code}),
      createdAt: raw.createdAt,
      expiresAt: raw.expiresAt,
      boundUserId: raw.boundUserId,
    },
  };
}

export function buildSafeInviteDestination(invite, now = Date.now(), expectedUserId = undefined) {
  const checked = validateStoredInvite(invite, now, expectedUserId);
  if (!checked.ok) return null;
  const { path, game, roomId, code } = checked.invite;
  // Relative allowlisted path only — guaranteed same-origin, zero open-redirect surface.
  if (!/^(?:tic-tac-toe|friends|battleship|chess)\.html$/.test(path)) return null;
  if (checked.invite.kind==='direct') return path+directRoomQuery(checked.invite.tag,roomId,checked.invite.inviteId);
  return `${path}#join=${game}.${roomId}.${code}`;
}

export function savePendingInvite(storage, invite) {
  if (!storage || !invite) return false;
  try {
    storage.setItem(AUTH_INVITE_STORAGE_KEY, JSON.stringify(invite));
    return true;
  } catch {
    return false;
  }
}

export function clearPendingInvite(storage) {
  if (!storage) return;
  try {
    storage.removeItem(AUTH_INVITE_STORAGE_KEY);
  } catch {
    // Storage disabled or unavailable.
  }
}

export function loadPendingInvite(storage, now = Date.now(), expectedUserId = undefined) {
  if (!storage) return { ok: false, reason: 'EMPTY' };
  let raw;
  try {
    raw = storage.getItem(AUTH_INVITE_STORAGE_KEY);
  } catch {
    return { ok: false, reason: 'EMPTY' };
  }
  if (!raw) return { ok: false, reason: 'EMPTY' };
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    clearPendingInvite(storage);
    return { ok: false, reason: 'INVALID' };
  }
  const checked = validateStoredInvite(parsed, now, expectedUserId);
  if (!checked.ok) {
    clearPendingInvite(storage);
    return checked;
  }
  return checked;
}

export function bindPendingInviteToUser(storage, userId, now = Date.now()) {
  if (!userId || typeof userId !== 'string') return { ok: false, reason: 'EMPTY' };
  const loaded = loadPendingInvite(storage, now, userId);
  if (!loaded.ok) return loaded;
  if (loaded.invite.boundUserId === null) {
    const bound = { ...loaded.invite, boundUserId: userId };
    savePendingInvite(storage, bound);
    return { ok: true, invite: bound };
  }
  return loaded;
}

export function scrubInviteParamsFromUrl(win = globalThis.window) {
  if (!win?.location || !win?.history?.replaceState) return false;
  const url = new URL(win.location.href);
  let changed = false;
  for (const key of ['from', ...FORBIDDEN_REDIRECT_PARAMS]) {
    if (url.searchParams.has(key)) {
      url.searchParams.delete(key);
      changed = true;
    }
  }
  if (url.hash.startsWith('#join=') || url.hash.startsWith('#direct=')) {
    url.hash = '';
    changed = true;
  }
  if (!changed) return false;
  try {
    win.history.replaceState(win.history.state, '', url.pathname + url.search + url.hash);
    return true;
  } catch {
    return false;
  }
}

export function formatShortRoomId(roomId) {
  if (typeof roomId !== 'string' || roomId.length < 12) return '';
  return `${roomId.slice(0, 8)}…${roomId.slice(-4)}`;
}

export function formatRemainingMinutes(expiresAt, now = Date.now()) {
  const remainingMs = Math.max(0, expiresAt - now);
  const mins = Math.max(1, Math.ceil(remainingMs / 60000));
  return t(`≈ ${mins} мин`, `~${mins} min`);
}

export function inviteNoticeText(reason) {
  if (reason === 'EXPIRED') {
    return t(
      'Срок действия ссылки приглашения истёк. Попроси друга отправить новую ссылку.',
      'This invitation link has expired. Ask your friend for a new link.'
    );
  }
  if (reason === 'ACCOUNT_MISMATCH') {
    return t(
      'Приглашение было очищено при смене аккаунта. Открой ссылку снова, если хочешь присоединиться этим аккаунтом.',
      'Pending invitation was cleared after switching accounts. Open the link again to join with this account.'
    );
  }
  if (reason === 'FORBIDDEN_REDIRECT') {
    return t(
      'Недопустимый адрес перенаправления отклонён из соображений безопасности.',
      'Untrusted redirect destination was blocked for security.'
    );
  }
  return t(
    'Ссылка приглашения недействительна или повреждена.',
    'This invitation link is invalid or incomplete.'
  );
}
