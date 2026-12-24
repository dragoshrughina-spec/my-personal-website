// Core Telegram identity-link client helpers, validators, and RU/EN/RO wording.
// Privacy boundary: never persist or expose raw phone numbers, Telegram IDs,
// auth codes, states, tokens, or authorization URLs in DOM, storage, or logs.

export const TELEGRAM_CALLBACK_SYMBOL = Symbol.for('dsv.telegram.callback.v1');
export const TELEGRAM_CALLBACK_BLOCKED_SYMBOL = Symbol.for('dsv.telegram.callback.blocked.v1');

export const TELEGRAM_ERROR_CODES = Object.freeze([
  'DISABLED',
  'UNAUTHORIZED',
  'NOT_ELIGIBLE',
  'INVALID',
  'STATE_EXPIRED',
  'TELEGRAM_UNAVAILABLE',
  'ALREADY_LINKED',
  'UPSTREAM',
  'UNAVAILABLE',
  'RATE_LIMITED',
]);

const ERROR_CODE_SET = new Set(TELEGRAM_ERROR_CODES);
const B64URL43 = /^[A-Za-z0-9_-]{43}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TELEGRAM_ID_RE = /^[1-9][0-9]{0,19}$/;
const TELEGRAM_USERNAME_RE = /^[A-Za-z0-9_]{1,32}$/;
const MASKED_PHONE_RE = /^••••[0-9]{4}$/;
const PRINTABLE_ASCII_RE = /^[\x21-\x7e]{1,2048}$/;

const PROVIDER_PROTOCOL = 'https:';
const PROVIDER_HOST = 'oauth.telegram.org';
const PROVIDER_PATH = '/auth';

// Match the Edge authorizationUrl() contract, not an open OAuth redirect.
const AUTH_QUERY_KEYS = [
  'client_id', 'redirect_uri', 'response_type', 'scope',
  'state', 'nonce', 'code_challenge', 'code_challenge_method',
];

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isValidIsoDate(value) {
  return typeof value === 'string' && value.length <= 64 && Number.isFinite(Date.parse(value));
}

export function isUuid(value) {
  return typeof value === 'string' && UUID_RE.test(value);
}

export function isValidTelegramCode(value) {
  return typeof value === 'string' && PRINTABLE_ASCII_RE.test(value);
}

export function isValidTelegramState(value) {
  return typeof value === 'string' && B64URL43.test(value);
}

export function isTelegramCallbackLocation(loc = globalThis.location) {
  try { return new URL(loc.href).searchParams.getAll('telegram').includes('callback'); }
  catch { return false; }
}

export function isUnsafeTelegramCallback(targetGlobal = globalThis, loc = targetGlobal?.location) {
  return Boolean(targetGlobal?.[TELEGRAM_CALLBACK_BLOCKED_SYMBOL]) || isTelegramCallbackLocation(loc);
}

export function extractAndScrubTelegramCallback(
  loc = globalThis.location,
  hist = globalThis.history,
  targetGlobal = globalThis
) {
  if (!isTelegramCallbackLocation(loc)) return null;
  const url = new URL(loc.href);
  const clean = url.pathname;
  const code = url.searchParams.get('code');
  const state = url.searchParams.get('state');
  const hasError = ['error', 'error_description', 'error_code'].some(key=>url.searchParams.has(key));

  let result;
  if (hasError) {
    result = { kind: 'denied' };
  } else if (
    ['telegram', 'code', 'state'].every(key => url.searchParams.getAll(key).length === 1) &&
    isValidTelegramState(state) && isValidTelegramCode(code)
  ) {
    result = { kind: 'callback', code, state };
  } else {
    result = { kind: 'invalid' };
  }

  try {
    if (typeof hist?.replaceState !== 'function') throw Error('SCRUB_UNAVAILABLE');
    hist.replaceState(hist.state, '', clean);
    if (new URL(loc.href).href !== new URL(clean, url.origin).href) throw Error('SCRUB_INCOMPLETE');
    return result;
  } catch {
    // Never return the code from a URL that hasn't been scrubbed.
    if (loc === targetGlobal?.location) targetGlobal[TELEGRAM_CALLBACK_BLOCKED_SYMBOL] = true;
    result = null;
    try { loc.replace(clean); } catch {}
    return { kind: 'invalid' };
  }
}

export function consumeTelegramCallback(
  targetGlobal = globalThis,
  loc = targetGlobal?.location,
  hist = targetGlobal?.history
) {
  if (targetGlobal?.[TELEGRAM_CALLBACK_BLOCKED_SYMBOL]) return null;
  if (targetGlobal && typeof targetGlobal[TELEGRAM_CALLBACK_SYMBOL] === 'function') {
    try {
      const taken = targetGlobal[TELEGRAM_CALLBACK_SYMBOL]();
      if (taken && !isTelegramCallbackLocation(loc)) return taken;
    } catch {
      // Fall through to URL inspection.
    }
  }
  return extractAndScrubTelegramCallback(loc, hist, targetGlobal);
}

export function validateTelegramAuthUrl(raw, {
  origin = globalThis.location?.origin,
  phoneConsent = false,
} = {}) {
  if (typeof raw !== 'string' || !raw || raw.length > 4096 || typeof origin !== 'string') return null;
  let url, expectedOrigin;
  try {
    url = new URL(raw);
    expectedOrigin = new URL(origin);
  } catch {
    return null;
  }
  // The real Edge accepts only one HTTPS origin. Exact HTTP loopback is
  // allowed here exclusively for the local synthetic browser fixture.
  const loopback = expectedOrigin.protocol === 'http:' &&
    ['127.0.0.1', 'localhost'].includes(expectedOrigin.hostname);
  if (expectedOrigin.origin !== origin || (expectedOrigin.protocol !== 'https:' && !loopback)) return null;
  if (url.protocol !== PROVIDER_PROTOCOL) return null;
  if (url.hostname !== PROVIDER_HOST || url.port !== '') return null;
  if (url.origin !== PROVIDER_PROTOCOL + '//' + PROVIDER_HOST) return null;
  if (url.pathname !== PROVIDER_PATH) return null;
  if (url.username || url.password || url.hash) return null;

  const q = url.searchParams;
  if ([...q.keys()].length !== AUTH_QUERY_KEYS.length ||
    !AUTH_QUERY_KEYS.every(key=>q.getAll(key).length===1)) return null;
  if (q.get('response_type') !== 'code') return null;
  if (!/^[1-9][0-9]{0,31}$/.test(q.get('client_id') || '')) return null;
  if (q.get('redirect_uri') !== origin + '/account.html?telegram=callback') return null;
  if (q.get('scope') !== (phoneConsent === true ? 'openid profile phone' : 'openid profile')) return null;
  if (!isValidTelegramState(q.get('state')) || !B64URL43.test(q.get('nonce') || '') ||
    !B64URL43.test(q.get('code_challenge') || '') || q.get('code_challenge_method') !== 'S256') return null;
  return url.href;
}

// Validates backend link shape and projects ONLY non-sensitive UI fields.
// telegramId is validated for contract integrity and then explicitly omitted
// so numeric Telegram IDs are never placed in UI state, DOM, storage, or logs.
export function sanitizeTelegramLink(raw) {
  if (raw === null) return null;
  if (!isPlainObject(raw)) return undefined;
  const validId = raw.telegramId === null || (typeof raw.telegramId === 'string' && TELEGRAM_ID_RE.test(raw.telegramId));
  const validUser = raw.username === null || (typeof raw.username === 'string' && TELEGRAM_USERNAME_RE.test(raw.username));
  const validPhone = raw.phoneMasked === null || (typeof raw.phoneMasked === 'string' && MASKED_PHONE_RE.test(raw.phoneMasked));
  const validVerified = typeof raw.phoneVerified === 'boolean' && raw.phoneVerified === (raw.phoneMasked !== null);
  if (!validId || !validUser || !validPhone || !validVerified || !isValidIsoDate(raw.linkedAt)) {
    return undefined;
  }
  return Object.freeze({
    username: raw.username,
    phoneVerified: raw.phoneVerified,
    phoneMasked: raw.phoneMasked,
    linkedAt: raw.linkedAt,
  });
}

export function normalizeTelegramErrorCode(code, httpStatus = 0) {
  if (typeof code === 'string' && ERROR_CODE_SET.has(code)) return code;
  if (httpStatus === 401) return 'UNAUTHORIZED';
  if (httpStatus === 403) return 'NOT_ELIGIBLE';
  if (httpStatus === 429) return 'RATE_LIMITED';
  if (httpStatus === 502) return 'UPSTREAM';
  if (httpStatus === 503) return 'UNAVAILABLE';
  return 'UNAVAILABLE';
}

export function buildTelegramRequestBody(action, params = {}) {
  switch (action) {
    case 'status':
      return { action: 'status' };
    case 'start':
      return {
        action: 'start',
        phoneConsent: params?.phoneConsent === true,
        replace: params?.replace === true,
      };
    case 'finish': {
      if (!isValidTelegramCode(params?.code) || !isValidTelegramState(params?.state)) return null;
      return { action: 'finish', code: params.code, state: params.state };
    }
    case 'unlink': {
      if (params?.confirm !== true) return null;
      return { action: 'unlink', confirm: true };
    }
    case 'admin-status': {
      if (!isUuid(params?.userId)) return null;
      return { action: 'admin-status', userId: params.userId };
    }
    default:
      return null;
  }
}

export function parseTelegramResponse(action, httpStatus, payload, {
  origin = globalThis.location?.origin, phoneConsent = false, now = Date.now(),
} = {}) {
  if (!isPlainObject(payload)) {
    return { ok: false, error: normalizeTelegramErrorCode(null, httpStatus) };
  }
  if (payload.ok === false) {
    return { ok: false, error: normalizeTelegramErrorCode(payload.error, httpStatus) };
  }
  if (httpStatus < 200 || httpStatus >= 300 || payload.ok !== true) {
    return { ok: false, error: normalizeTelegramErrorCode(payload.error, httpStatus) };
  }
  if (action === 'start') {
    const safeUrl = validateTelegramAuthUrl(payload.authorizationUrl, { origin, phoneConsent });
    if (!safeUrl || !isValidIsoDate(payload.expiresAt) || Date.parse(payload.expiresAt) <= now) {
      return { ok: false, error: 'UNAVAILABLE' };
    }
    return { ok: true, authorizationUrl: safeUrl, expiresAt: payload.expiresAt };
  }
  if (['status', 'finish', 'unlink', 'admin-status'].includes(action)) {
    if (typeof payload.enabled !== 'boolean') {
      return { ok: false, error: 'UNAVAILABLE' };
    }
    const link = sanitizeTelegramLink(payload.link);
    if (link === undefined) {
      return { ok: false, error: 'UNAVAILABLE' };
    }
    return { ok: true, enabled: payload.enabled, link };
  }
  return { ok: false, error: 'INVALID' };
}

export function resolveTelegramConfig(client) {
  const baseUrl = typeof client?.supabaseUrl === 'string' ? client.supabaseUrl.trim().replace(/\/+$/, '') : '';
  const apiKey = typeof client?.supabaseKey === 'string' ? client.supabaseKey.trim() : '';
  if (!baseUrl || !apiKey) return null;
  try {
    const url = new URL(baseUrl + '/functions/v1/telegram-link');
    const isLoopback = url.protocol === 'http:' && (url.hostname === '127.0.0.1' || url.hostname === 'localhost');
    if (url.protocol !== PROVIDER_PROTOCOL && !isLoopback) return null;
    if (url.search || url.hash || url.username || url.password) return null;
    return { endpoint: url.href, apiKey };
  } catch {
    return null;
  }
}

export function createTelegramClient({ endpoint = null, apiKey = null, fetchImpl = null } = {}) {
  const requester = typeof fetchImpl === 'function'
    ? fetchImpl
    : (typeof globalThis.fetch === 'function' ? globalThis.fetch.bind(globalThis) : null);

  let safeEndpoint = null;
  if (typeof endpoint === 'string' && endpoint) {
    try {
      const parsed = new URL(endpoint);
      const isLoopback = parsed.protocol === 'http:' && (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost');
      if ((parsed.protocol === PROVIDER_PROTOCOL || isLoopback) && !parsed.search && !parsed.hash && !parsed.username && !parsed.password) {
        safeEndpoint = parsed.href;
      }
    } catch {
      safeEndpoint = null;
    }
  }
  const configured = Boolean(safeEndpoint && typeof apiKey === 'string' && apiKey.trim() && requester);

  return {
    configured,
    async request(action, { token, params = {}, signal } = {}) {
      if (!configured) {
        return { ok: false, error: 'DISABLED', noNetwork: true };
      }
      if (typeof token !== 'string' || !token.trim()) {
        return { ok: false, error: 'UNAUTHORIZED' };
      }
      const body = buildTelegramRequestBody(action, params);
      if (!body) {
        return { ok: false, error: 'INVALID' };
      }
      try {
        const response = await requester(safeEndpoint, {
          method: 'POST',
          cache: 'no-store',
          redirect: 'error',
          referrerPolicy: 'no-referrer',
          credentials: 'omit',
          signal,
          headers: {
            Authorization: 'Bearer ' + token.trim(),
            apikey: apiKey.trim(),
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(body),
        });
        let payload = null;
        try {
          payload = await response.json();
        } catch {
          payload = null;
        }
        return parseTelegramResponse(action, response.status, payload, { phoneConsent: body.phoneConsent });
      } catch {
        return { ok: false, error: 'UNAVAILABLE' };
      }
    },
  };
}

export const TELEGRAM_COPY = Object.freeze({
  ru: Object.freeze({
    heading: 'Telegram',
    languageLabel: 'Язык блока Telegram',
    intro: 'Привязка Telegram необязательна для регистрации и не добавляет новый способ входа. Она нужна только для игр и записи в «Мой чатик» — гости могут просматривать открытые страницы без привязки.',
    statusLoading: 'Проверяем статус Telegram…',
    statusRedirecting: 'Подготавливаем безопасный переход в Telegram…',
    statusFinishing: 'Завершаем привязку Telegram…',
    statusUnlinking: 'Отвязываем Telegram…',
    statusDisabled: 'Привязка Telegram сейчас отключена.',
    statusDisabledLinked: 'Новые привязки и замена сейчас отключены, но текущую связь можно проверить или отвязать.',
    statusNotLinked: 'Telegram не привязан.',
    statusLinked: 'Telegram привязан.',
    statusExpired: 'Попытка авторизации истекла. Начни новую привязку, если нужно.',
    badgeLinked: 'Привязан',
    badgeNotLinked: 'Не привязан',
    badgeDisabled: 'Отключено',
    badgePending: 'Ожидание',
    badgeError: 'Ошибка',
    labelHandle: 'Аккаунт Telegram',
    handleFallback: 'Привязан (без @username)',
    labelPhone: 'Телефон (маска)',
    phoneNotShared: 'Не передан (необязательно)',
    phoneVerifiedSuffix: ' · подтверждён Telegram',
    labelLinkedAt: 'Дата привязки',
    profileDataNote: 'При подключении Telegram сайту будут доступны данные вашего профиля. Номер телефона не запрашивается.',
    profileDataLink: 'Подробнее в политике конфиденциальности.',
    phoneVerifyButton: 'Подтвердить номер',
    phoneUpdateButton: 'Обновить подтверждение номера',
    phoneConfirmTitle: 'Подтвердить номер через Telegram',
    phoneConfirmCopy: 'Номер не нужен для игр и чата. Если Telegram подтвердит номер, сайт сохранит только маску последних 4 цифр и факт проверки. Полный номер не хранится.',
    phoneConfirmReplacement: 'Нужно заново авторизоваться в Telegram. Выбор другого аккаунта заменит привязку; отмена сохранит текущую связь и маску.',
    phoneConfirmSubmit: 'Подтвердить номер и перейти',
    linkButton: 'Привязать Telegram',
    replaceButton: 'Заменить Telegram',
    unlinkButton: 'Отвязать Telegram',
    retryButton: 'Проверить снова',
    startAgainButton: 'Начать заново',
    replaceConfirmTitle: 'Подтверди замену Telegram',
    replaceConfirmCopy: 'При успешной замене прежняя маска номера удаляется; новый номер не запрашивается. Если отменить авторизацию, просрочить попытку или выбрать недоступный Telegram, текущая привязка и маска сохранятся.',
    replaceConfirmSubmit: 'Подтвердить замену и перейти в Telegram',
    unlinkConfirmTitle: 'Подтверди отвязку Telegram',
    unlinkConfirmCopy: 'Отвязка уберёт связь Telegram и незавершённые попытки. Обычный вход, друзья, профиль и статистика сохранятся; до новой привязки могут быть недоступны игры и запись в «Мой чатик».',
    unlinkConfirmSubmit: 'Подтвердить отвязку',
    cancelButton: 'Отмена',
    linkedSuccess: 'Telegram успешно привязан к твоему аккаунту.',
    unlinkedSuccess: 'Telegram отвязан. Вход, профиль и друзья сохранены.',
    callbackDenied: 'Авторизация Telegram отменена. Изменения не внесены; при желании начни заново.',
    callbackInvalid: 'Ответ Telegram повреждён или неполный. Начни новую попытку привязки.',
    callbackSignedOut: 'Не удалось завершить привязку Telegram: нужно войти в нужный аккаунт и начать привязку заново.',
    errors: Object.freeze({
      DISABLED: 'Привязка Telegram сейчас отключена на сервере.',
      UNAUTHORIZED: 'Сессия недействительна. Войди в нужный аккаунт и попробуй снова.',
      NOT_ELIGIBLE: 'Для привязки Telegram нужен действующий аккаунт с подтверждённой почтой.',
      INVALID: 'Некорректный запрос. Начни новую попытку привязки.',
      STATE_EXPIRED: 'Попытка привязки истекла, уже использована или заменена. Начни заново.',
      TELEGRAM_UNAVAILABLE: 'Этот аккаунт Telegram нельзя привязать. Попробуй другой или начни заново.',
      ALREADY_LINKED: 'К этому аккаунту уже привязан Telegram. Подтверди замену, если хочешь привязать другой.',
      UPSTREAM: 'Не удалось подтвердить ответ Telegram. Начни новую попытку.',
      UNAVAILABLE: 'Сервис привязки Telegram временно недоступен. Попробуй позже.',
      RATE_LIMITED: 'Слишком частые попытки. Подожди не менее 3 секунд и начни заново.',
    }),
    admin: Object.freeze({
      heading: 'Telegram (маскированные данные)',
      note: 'Данные запрашиваются только по нажатию кнопки. Сервер проверяет право accounts.telegram.read или статус владельца и записывает запрос в журнал аудита. Полный номер не хранится и не раскрывается.',
      checkButton: 'Запросить статус Telegram',
      refreshButton: 'Обновить статус Telegram',
      idle: 'Статус Telegram ещё не запрашивался для этой карточки.',
      loading: 'Запрашиваем статус Telegram…',
      disabled: 'Сервис привязки Telegram отключён или недоступен в этом окружении.',
      denied: 'Сервер отклонил запрос. Требуется подтверждённый владелец или право accounts.telegram.read.',
      notLinked: 'Telegram не привязан.',
      linked: 'Telegram привязан.',
      linkedDisabledHint: 'Новые привязки сейчас отключены на сервере.',
      labelStatus: 'Статус связи',
      labelHandle: 'Telegram @username',
      handleFallback: 'Не указан',
      labelPhone: 'Телефон Telegram (маска)',
      phoneFallback: 'Не передан / не подтверждён',
      labelLinkedAt: 'Привязан',
      errorFallback: 'Не удалось получить статус Telegram. Попробуй позже.',
    }),
  }),
  en: Object.freeze({
    heading: 'Telegram',
    languageLabel: 'Telegram section language',
    intro: 'Linking Telegram is optional for registration and does not add a new sign-in method. It is required only to play games and write in public chat — guests remain browse-only.',
    statusLoading: 'Checking Telegram status…',
    statusRedirecting: 'Preparing secure redirect to Telegram…',
    statusFinishing: 'Completing Telegram link…',
    statusUnlinking: 'Unlinking Telegram…',
    statusDisabled: 'Telegram linking is currently disabled.',
    statusDisabledLinked: 'New links and replacements are currently disabled, while viewing or unlinking your current link remains available.',
    statusNotLinked: 'Telegram is not linked.',
    statusLinked: 'Telegram is linked.',
    statusExpired: 'The authorization attempt expired. Start a new attempt if needed.',
    badgeLinked: 'Linked',
    badgeNotLinked: 'Not linked',
    badgeDisabled: 'Disabled',
    badgePending: 'Pending',
    badgeError: 'Error',
    labelHandle: 'Telegram account',
    handleFallback: 'Linked (no @username)',
    labelPhone: 'Masked phone',
    phoneNotShared: 'Not shared (optional)',
    phoneVerifiedSuffix: ' · verified by Telegram',
    labelLinkedAt: 'Linked on',
    profileDataNote: 'When you connect Telegram, the site can access your profile data. Your phone number is not requested.',
    profileDataLink: 'Learn more in the privacy notice.',
    phoneVerifyButton: 'Verify phone number',
    phoneUpdateButton: 'Update phone verification',
    phoneConfirmTitle: 'Verify your number through Telegram',
    phoneConfirmCopy: 'Games and chat do not require a phone number. If Telegram verifies it, the site stores only the masked last 4 digits and verification status. The full number is never stored.',
    phoneConfirmReplacement: 'You will authorize Telegram again. Choosing another account replaces your link; cancelling keeps the current link and mask.',
    phoneConfirmSubmit: 'Verify phone and continue',
    linkButton: 'Link Telegram',
    replaceButton: 'Replace Telegram',
    unlinkButton: 'Unlink Telegram',
    retryButton: 'Check again',
    startAgainButton: 'Start again',
    replaceConfirmTitle: 'Confirm Telegram replacement',
    replaceConfirmCopy: 'A successful replacement removes the previous phone mask; no new number is requested. Cancelling, letting authorization expire or choosing an unavailable Telegram account keeps your current link and mask intact.',
    replaceConfirmSubmit: 'Confirm replacement and open Telegram',
    unlinkConfirmTitle: 'Confirm Telegram unlink',
    unlinkConfirmCopy: 'Unlinking removes the Telegram link and any pending attempts. Regular sign-in, friends, profile, and stats remain intact; games and public chat writing may require linking again.',
    unlinkConfirmSubmit: 'Confirm unlink',
    cancelButton: 'Cancel',
    linkedSuccess: 'Telegram is now linked to your account.',
    unlinkedSuccess: 'Telegram has been unlinked. Sign-in, profile, and friends remain intact.',
    callbackDenied: 'Telegram authorization was cancelled. No changes were made; you can start again.',
    callbackInvalid: 'The Telegram response was incomplete or invalid. Start a new linking attempt.',
    callbackSignedOut: 'Could not complete Telegram linking because you are signed out. Sign in to the right account and start again.',
    errors: Object.freeze({
      DISABLED: 'Telegram linking is currently disabled on the server.',
      UNAUTHORIZED: 'Session is not authorized. Sign in to the right account and try again.',
      NOT_ELIGIBLE: 'An active account with a confirmed email is required to link Telegram.',
      INVALID: 'Invalid request. Start a new linking attempt.',
      STATE_EXPIRED: 'This linking attempt expired, was already used, or was replaced. Start a new attempt.',
      TELEGRAM_UNAVAILABLE: 'This Telegram account cannot be linked. Try another or start again.',
      ALREADY_LINKED: 'A Telegram account is already linked. Confirm replacement if you want to switch.',
      UPSTREAM: 'Could not verify Telegram response. Start a new attempt.',
      UNAVAILABLE: 'Telegram linking is temporarily unavailable. Try again later.',
      RATE_LIMITED: 'Too many attempts. Wait at least 3 seconds and start again.',
    }),
    admin: Object.freeze({
      heading: 'Telegram (masked info only)',
      note: 'Requested only after an explicit click. The server checks accounts.telegram.read or verified owner access and writes an audit log entry. No full phone number is stored or revealed.',
      checkButton: 'Check Telegram status',
      refreshButton: 'Refresh Telegram status',
      idle: 'Telegram status has not been requested for this account.',
      loading: 'Checking Telegram status…',
      disabled: 'Telegram status service is disabled or unavailable in this environment.',
      denied: 'Access denied by server. Requires verified owner or accounts.telegram.read permission.',
      notLinked: 'Telegram is not linked.',
      linked: 'Telegram is linked.',
      linkedDisabledHint: 'New linking is currently disabled on the server.',
      labelStatus: 'Link status',
      labelHandle: 'Telegram @username',
      handleFallback: 'Not set',
      labelPhone: 'Telegram phone (masked)',
      phoneFallback: 'Not shared / unverified',
      labelLinkedAt: 'Linked at',
      errorFallback: 'Could not check Telegram status. Try again later.',
    }),
  }),
  ro: Object.freeze({
    heading: 'Telegram',
    languageLabel: 'Limba secțiunii Telegram',
    intro: 'Conectarea Telegram este opțională la înregistrare și nu adaugă o metodă nouă de autentificare. Este necesară doar pentru jocuri și pentru a scrie în chatul public — oaspeții pot doar răsfoi paginile publice.',
    statusLoading: 'Se verifică starea Telegram…',
    statusRedirecting: 'Se pregătește redirecționarea sigură către Telegram…',
    statusFinishing: 'Se finalizează conectarea Telegram…',
    statusUnlinking: 'Se deconectează Telegram…',
    statusDisabled: 'Conectarea Telegram este dezactivată momentan.',
    statusDisabledLinked: 'Conectările noi și înlocuirea sunt dezactivate momentan, dar legătura actuală poate fi verificată sau deconectată.',
    statusNotLinked: 'Telegram nu este conectat.',
    statusLinked: 'Telegram este conectat.',
    statusExpired: 'Încercarea de autorizare a expirat. Începe o nouă conectare dacă dorești.',
    badgeLinked: 'Conectat',
    badgeNotLinked: 'Neconectat',
    badgeDisabled: 'Dezactivat',
    badgePending: 'În așteptare',
    badgeError: 'Eroare',
    labelHandle: 'Cont Telegram',
    handleFallback: 'Conectat (fără @username)',
    labelPhone: 'Telefon mascat',
    phoneNotShared: 'Netransmis (opțional)',
    phoneVerifiedSuffix: ' · verificat de Telegram',
    labelLinkedAt: 'Conectat la',
    profileDataNote: 'Când conectezi Telegram, site-ul va avea acces la datele profilului tău. Numărul de telefon nu este solicitat.',
    profileDataLink: 'Detalii în politica de confidențialitate.',
    phoneVerifyButton: 'Verifică numărul de telefon',
    phoneUpdateButton: 'Actualizează verificarea numărului',
    phoneConfirmTitle: 'Verifică numărul prin Telegram',
    phoneConfirmCopy: 'Jocurile și chatul nu necesită un număr de telefon. Dacă Telegram îl verifică, site-ul salvează doar ultimele 4 cifre mascate și starea verificării. Numărul complet nu este stocat.',
    phoneConfirmReplacement: 'Trebuie să autorizezi din nou Telegram. Alegerea altui cont înlocuiește legătura; anularea păstrează legătura actuală și masca.',
    phoneConfirmSubmit: 'Confirmă numărul și continuă',
    linkButton: 'Conectează Telegram',
    replaceButton: 'Înlocuiește Telegram',
    unlinkButton: 'Deconectează Telegram',
    retryButton: 'Verifică din nou',
    startAgainButton: 'Începe din nou',
    replaceConfirmTitle: 'Confirmă înlocuirea Telegram',
    replaceConfirmCopy: 'O înlocuire reușită elimină masca anterioară; nu se solicită un număr nou. Dacă anulezi autorizarea, expiră încercarea sau alegi un cont Telegram indisponibil, legătura actuală și masca rămân intacte.',
    replaceConfirmSubmit: 'Confirmă înlocuirea și deschide Telegram',
    unlinkConfirmTitle: 'Confirmă deconectarea Telegram',
    unlinkConfirmCopy: 'Deconectarea elimină legătura Telegram și încercările nefinalizate. Autentificarea obișnuită, prietenii, profilul și statisticile rămân intacte; jocurile și mesajele în chatul public pot necesita o nouă conectare.',
    unlinkConfirmSubmit: 'Confirmă deconectarea',
    cancelButton: 'Anulează',
    linkedSuccess: 'Telegram a fost conectat la contul tău.',
    unlinkedSuccess: 'Telegram a fost deconectat. Autentificarea, profilul și prietenii au rămas intacți.',
    callbackDenied: 'Autorizarea Telegram a fost anulată. Nu s-au făcut modificări; poți începe din nou.',
    callbackInvalid: 'Răspunsul Telegram este incomplet sau invalid. Începe o nouă încercare.',
    callbackSignedOut: 'Nu s-a putut finaliza conectarea Telegram deoarece nu ești autentificat. Autentifică-te în contul corect și începe din nou.',
    errors: Object.freeze({
      DISABLED: 'Conectarea Telegram este dezactivată momentan pe server.',
      UNAUTHORIZED: 'Sesiune neautorizată. Autentifică-te în contul corect și încearcă din nou.',
      NOT_ELIGIBLE: 'Este necesar un cont activ cu adresa de email confirmată.',
      INVALID: 'Cerere invalidă. Începe o nouă încercare de conectare.',
      STATE_EXPIRED: 'Încercarea a expirat, a fost deja folosită sau înlocuită. Începe din nou.',
      TELEGRAM_UNAVAILABLE: 'Acest cont Telegram nu poate fi conectat. Încearcă altul sau reia.',
      ALREADY_LINKED: 'Există deja un cont Telegram conectat. Confirmă înlocuirea dacă dorești să îl schimbi.',
      UPSTREAM: 'Nu s-a putut confirma răspunsul Telegram. Începe o nouă încercare.',
      UNAVAILABLE: 'Serviciul de conectare Telegram este temporar indisponibil. Încearcă mai târziu.',
      RATE_LIMITED: 'Prea multe încercări. Așteaptă cel puțin 3 secunde și începe din nou.',
    }),
    admin: Object.freeze({
      heading: 'Telegram (doar date mascate)',
      note: 'Se solicită doar la apăsarea explicită a butonului. Serverul verifică permisiunea accounts.telegram.read sau statutul de proprietar și înregistrează accesul în jurnalul de audit. Numărul complet nu este stocat sau afișat.',
      checkButton: 'Verifică starea Telegram',
      refreshButton: 'Reîmprospătează starea Telegram',
      idle: 'Starea Telegram nu a fost solicitată încă pentru acest cont.',
      loading: 'Se verifică starea Telegram…',
      disabled: 'Serviciul Telegram este dezactivat sau indisponibil în acest mediu.',
      denied: 'Acces respins de server. Necesită proprietar verificat sau permisiunea accounts.telegram.read.',
      notLinked: 'Telegram nu este conectat.',
      linked: 'Telegram este conectat.',
      linkedDisabledHint: 'Conectările noi sunt dezactivate momentan pe server.',
      labelStatus: 'Stare conectare',
      labelHandle: 'Telegram @username',
      handleFallback: 'Nespecificat',
      labelPhone: 'Telefon Telegram (mascat)',
      phoneFallback: 'Netransmis / neverificat',
      labelLinkedAt: 'Conectat la',
      errorFallback: 'Nu s-a putut verifica starea Telegram. Încearcă mai târziu.',
    }),
  }),
});

export function normalizeTelegramLang(lang) {
  if (lang === 'en' || lang === 'ro' || lang === 'ru') return lang;
  if (typeof lang === 'string') {
    const lower = lang.toLowerCase();
    if (lower.startsWith('en')) return 'en';
    if (lower.startsWith('ro')) return 'ro';
  }
  return 'ru';
}

export function telegramCopy(lang) {
  return TELEGRAM_COPY[normalizeTelegramLang(lang)];
}

export function telegramErrorMessage(code, lang) {
  const copy = telegramCopy(lang);
  if (code === 'CALLBACK_DENIED') return copy.callbackDenied;
  if (code === 'CALLBACK_INVALID') return copy.callbackInvalid;
  if (code === 'CALLBACK_SIGNED_OUT') return copy.callbackSignedOut;
  if (code === 'PENDING_EXPIRED') return copy.statusExpired;
  return copy.errors[code] || copy.errors.UNAVAILABLE;
}

export function formatTelegramDate(iso, lang) {
  if (!isValidIsoDate(iso)) return '—';
  const locale = normalizeTelegramLang(lang) === 'en' ? 'en-US' : normalizeTelegramLang(lang) === 'ro' ? 'ro-RO' : 'ru-RU';
  try {
    return new Date(iso).toLocaleString(locale, { dateStyle: 'medium', timeStyle: 'short' });
  } catch {
    return iso.slice(0, 16).replace('T', ' ');
  }
}
