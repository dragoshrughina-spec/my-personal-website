// Admin account detail card for masked Telegram link status.
// Never auto-fetches, never assumes client-side role authorization,
// never displays telegramId or raw phone numbers, and has no reveal action.
import { getLanguage } from './social-locale.js';
import {
  createTelegramClient,
  formatTelegramDate,
  isUuid,
  normalizeTelegramLang,
  resolveTelegramConfig,
  telegramCopy,
  telegramErrorMessage,
} from './telegram-link.js';

function makeNode(doc, tag, text) {
  const el = doc.createElement(tag);
  if (text !== undefined) el.textContent = String(text);
  return el;
}

export function createAdminTelegramCard({
  userId,
  getActor,
  isCurrent = () => true,
  client = null,
  transport = null,
  lang = null,
  doc = globalThis.document,
} = {}) {
  const language = normalizeTelegramLang(lang || getLanguage());
  const copy = telegramCopy(language).admin;
  const config = transport ? null : resolveTelegramConfig(client);
  const api = transport || createTelegramClient(config || {});

  const section = doc.createElement('section');
  section.className = 'admin-telegram-card';
  section.dataset.adminTelegram = '';
  section.lang = language;

  const heading = makeNode(doc, 'h4', copy.heading);
  const note = makeNode(doc, 'p', copy.note);
  note.className = 'admin-telegram-note';

  const checkButton = makeNode(doc, 'button', copy.checkButton);
  checkButton.type = 'button';
  checkButton.className = 'again';
  checkButton.dataset.adminTelegramCheck = '';

  const statusLine = makeNode(doc, 'p', api.configured ? copy.idle : copy.disabled);
  statusLine.setAttribute('role', 'status');
  statusLine.setAttribute('aria-live', 'polite');
  statusLine.dataset.adminTelegramStatus = '';

  const detailsBox = doc.createElement('div');
  detailsBox.dataset.adminTelegramResult = '';
  detailsBox.hidden = true;

  section.append(heading, note, checkButton, statusLine, detailsBox);

  let seq = 0;
  let cleared = false;

  function clear() {
    cleared = true;
    seq++;
    detailsBox.replaceChildren();
    detailsBox.hidden = true;
    statusLine.textContent = '';
    checkButton.disabled = true;
  }

  function renderMaskedDetails(link) {
    detailsBox.replaceChildren();
    if (!link) {
      detailsBox.hidden = true;
      return;
    }
    const dl = doc.createElement('dl');
    const entries = [
      [copy.labelStatus, copy.linked],
      [copy.labelHandle, link.username ? '@' + link.username : copy.handleFallback],
      [copy.labelPhone, link.phoneVerified && link.phoneMasked ? link.phoneMasked : copy.phoneFallback],
      [copy.labelLinkedAt, formatTelegramDate(link.linkedAt, language)],
    ];
    for (const [label, value] of entries) {
      dl.append(makeNode(doc, 'dt', label), makeNode(doc, 'dd', value));
    }
    detailsBox.append(dl);
    detailsBox.hidden = false;
  }

  async function resolveToken(actor) {
    if (!actor) return null;
    if (typeof actor.getIdToken === 'function') {
      try {
        const token = await actor.getIdToken();
        return typeof token === 'string' && token.trim() ? token.trim() : null;
      } catch {
        return null;
      }
    }
    if (typeof actor.access_token === 'string' && actor.access_token.trim()) {
      return actor.access_token.trim();
    }
    return null;
  }

  checkButton.addEventListener('click', async () => {
    if (cleared || checkButton.disabled || !isCurrent() || !section.isConnected) return;
    const epoch = ++seq;
    detailsBox.replaceChildren();
    detailsBox.hidden = true;

    if (!api.configured) {
      statusLine.textContent = copy.disabled;
      return;
    }
    if (!isUuid(userId)) {
      statusLine.textContent = telegramErrorMessage('INVALID', language);
      return;
    }

    const actor = typeof getActor === 'function' ? getActor() : null;
    checkButton.disabled = true;
    section.setAttribute('aria-busy', 'true');
    statusLine.textContent = copy.loading;

    try {
      const token = await resolveToken(actor);
      if (cleared || epoch !== seq || !isCurrent() || !section.isConnected) return;
      if (!token) {
        statusLine.textContent = copy.denied;
        return;
      }
      const result = await api.request('admin-status', {
        token,
        params: { userId },
      });
      if (cleared || epoch !== seq || !isCurrent() || !section.isConnected) return;

      if (result.ok) {
        checkButton.textContent = copy.refreshButton;
        if (result.link) {
          statusLine.textContent = result.enabled ? copy.linked : copy.linked + ' ' + copy.linkedDisabledHint;
          renderMaskedDetails(result.link);
        } else {
          statusLine.textContent = result.enabled ? copy.notLinked : copy.notLinked + ' ' + copy.linkedDisabledHint;
          detailsBox.replaceChildren();
          detailsBox.hidden = true;
        }
        return;
      }

      detailsBox.replaceChildren();
      detailsBox.hidden = true;
      if (result.error === 'UNAUTHORIZED' || result.error === 'NOT_ELIGIBLE') {
        statusLine.textContent = copy.denied;
      } else if (result.error === 'DISABLED') {
        statusLine.textContent = copy.disabled;
      } else {
        statusLine.textContent = telegramErrorMessage(result.error, language) || copy.errorFallback;
      }
    } catch {
      if (cleared || epoch !== seq || !isCurrent() || !section.isConnected) return;
      detailsBox.replaceChildren();
      detailsBox.hidden = true;
      statusLine.textContent = copy.errorFallback;
    } finally {
      if (!cleared && epoch === seq && isCurrent() && section.isConnected) {
        checkButton.disabled = false;
        section.setAttribute('aria-busy', 'false');
      }
    }
  });

  if (!api.configured) {
    checkButton.disabled = true;
  }

  return { element: section, clear };
}
