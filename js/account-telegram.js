// Authenticated My Profile Telegram identity-link card.
// Optional for registration, not a login method, phone consent separate & unchecked,
// zero secrets/IDs/raw phones in DOM, storage, or console.
import { policyTestHarness } from './policy-state.js';
import { getLanguage, LANGUAGE_EVENT, LANGUAGE_KEY } from './social-locale.js';
import {
  consumeTelegramCallback,
  createTelegramClient,
  formatTelegramDate,
  normalizeTelegramLang,
  resolveTelegramConfig,
  telegramCopy,
  telegramErrorMessage,
} from './telegram-link.js';

function detectInitialLanguage() {
  try {
    const saved = globalThis.localStorage?.getItem(LANGUAGE_KEY);
    if (saved === 'ru' || saved === 'en') return saved;
  } catch {
    // Storage may be disabled.
  }
  const nav = globalThis.navigator?.language || '';
  if (/^ro(?:-|$)/i.test(nav)) return 'ro';
  return normalizeTelegramLang(getLanguage());
}

export function bindAccountTelegram(
  client,
  {
    root = typeof document !== 'undefined' ? document.getElementById('accountTelegram') : null,
    transport = null,
    navigate = url => globalThis.location.assign(url),
    onGuestNotice = null,
    onLinkChanged = null,
    now = () => Date.now(),
  } = {}
) {
  if (!root) {
    return {
      setSession() {},
      refresh() {},
      destroy() {},
    };
  }

  const demoHarness = policyTestHarness();
  const config = demoHarness ? null : resolveTelegramConfig(client);
  const api = transport || createTelegramClient(config || {});

  const langSelect = root.querySelector('[data-telegram-lang]');
  const statusBadge = root.querySelector('[data-telegram-badge]');
  const statusLine = root.querySelector('[data-telegram-status]');
  const feedbackLine = root.querySelector('[data-telegram-feedback]');
  const detailsList = root.querySelector('[data-telegram-details]');
  const handleValue = root.querySelector('[data-telegram-handle]');
  const phoneValue = root.querySelector('[data-telegram-phone]');
  const linkedAtValue = root.querySelector('[data-telegram-linked-at]');
  const linkPanel = root.querySelector('[data-telegram-link-panel]');
  const privacyLink = root.querySelector('[data-telegram-privacy-link]');
  const linkButton = root.querySelector('[data-telegram-link]');
  const linkedActions = root.querySelector('[data-telegram-linked-actions]');
  const replaceButton = root.querySelector('[data-telegram-replace]');
  const phoneButton = root.querySelector('[data-telegram-verify-phone]');
  const unlinkButton = root.querySelector('[data-telegram-unlink]');
  const retryButton = root.querySelector('[data-telegram-retry]');
  const replaceConfirmPanel = root.querySelector('[data-telegram-confirm="replace"]');
  const replaceConfirmSubmit = root.querySelector('[data-telegram-confirm-replace]');
  const replaceConfirmCancel = root.querySelector('[data-telegram-cancel-replace]');
  const phoneConfirmPanel = root.querySelector('[data-telegram-confirm="phone"]');
  const phoneConfirmSubmit = root.querySelector('[data-telegram-confirm-phone]');
  const phoneConfirmCancel = root.querySelector('[data-telegram-cancel-phone]');
  const unlinkConfirmPanel = root.querySelector('[data-telegram-confirm="unlink"]');
  const unlinkConfirmSubmit = root.querySelector('[data-telegram-confirm-unlink]');
  const unlinkConfirmCancel = root.querySelector('[data-telegram-cancel-unlink]');

  // Immediately consume and wipe any early-scrubbed OIDC callback from memory.
  let pendingCallback = consumeTelegramCallback();
  let language = detectInitialLanguage();
  let manualLanguage = false;
  let session = null;
  let generation = 0;
  let phase = 'idle'; // idle | loading | ready | disabled | redirecting | finishing | unlinking | expired | error
  let enabled = false;
  let link = null;
  let confirmMode = null; // null | 'replace' | 'phone' | 'unlink'
  let feedbackKind = null; // null | 'success' | 'error'
  let feedbackCode = null;
  let pendingTimer = null;
  let pendingExpiresAt = 0;
  let destroyed = false;

  function clearPendingTimer() {
    if (pendingTimer !== null) {
      clearTimeout(pendingTimer);
      pendingTimer = null;
    }
    pendingExpiresAt = 0;
  }

  function resetPrivateState() {
    clearPendingTimer();
    phase = 'idle';
    enabled = false;
    link = null;
    confirmMode = null;
    feedbackKind = null;
    feedbackCode = null;
    if (handleValue) handleValue.textContent = '';
    if (phoneValue) phoneValue.textContent = '';
    if (linkedAtValue) linkedAtValue.textContent = '';
    if (statusLine) statusLine.textContent = '';
    if (feedbackLine) {
      feedbackLine.textContent = '';
      feedbackLine.hidden = true;
      delete feedbackLine.dataset.state;
    }
  }

  function scheduleExpiryCheck(expiresAtIso, epoch, actorId) {
    clearPendingTimer();
    const ts = Date.parse(expiresAtIso);
    if (!Number.isFinite(ts)) return;
    pendingExpiresAt = ts;
    const delay = Math.max(0, Math.min(ts - now(), 600_000));
    pendingTimer = setTimeout(() => {
      pendingTimer = null;
      if (destroyed || epoch !== generation || session?.user?.id !== actorId) return;
      if (phase === 'redirecting') {
        phase = 'expired';
        feedbackKind = 'error';
        feedbackCode = 'PENDING_EXPIRED';
        render();
      }
    }, delay);
  }

  function operationBusy() {
    return ['loading', 'redirecting', 'finishing', 'unlinking'].includes(phase);
  }

  function render() {
    const copy = telegramCopy(language);
    root.lang = language;
    if (langSelect) {
      langSelect.value = language;
      langSelect.setAttribute('aria-label', copy.languageLabel);
    }

    for (const node of root.querySelectorAll('[data-telegram-copy]')) {
      const key = node.dataset.telegramCopy;
      if (key && typeof copy[key] === 'string') {
        node.textContent = copy[key];
      }
    }

    if (privacyLink) privacyLink.setAttribute('href', 'legal/' + language + '.html#privacy');

    const signedIn = Boolean(session?.user?.id);
    root.hidden = !signedIn;
    if (!signedIn) {
      root.setAttribute('aria-busy', 'false');
      return;
    }

    const busy = operationBusy();
    root.setAttribute('aria-busy', String(busy));
    root.dataset.telegramPhase = phase;

    let badgeText = copy.badgeNotLinked;
    let badgeState = 'not-linked';
    let primaryStatus = copy.statusNotLinked;

    if (phase === 'loading') {
      badgeText = copy.badgePending;
      badgeState = 'pending';
      primaryStatus = copy.statusLoading;
    } else if (phase === 'redirecting') {
      badgeText = copy.badgePending;
      badgeState = 'pending';
      primaryStatus = copy.statusRedirecting;
    } else if (phase === 'finishing') {
      badgeText = copy.badgePending;
      badgeState = 'pending';
      primaryStatus = copy.statusFinishing;
    } else if (phase === 'unlinking') {
      badgeText = copy.badgePending;
      badgeState = 'pending';
      primaryStatus = copy.statusUnlinking;
    } else if (phase === 'disabled') {
      badgeText = copy.badgeDisabled;
      badgeState = 'disabled';
      primaryStatus = copy.statusDisabled;
    } else if (phase === 'expired') {
      badgeText = link ? copy.badgeLinked : copy.badgeError;
      badgeState = link ? 'linked' : 'error';
      primaryStatus = link ? copy.statusLinked : copy.statusExpired;
    } else if (phase === 'error') {
      badgeText = link ? copy.badgeLinked : copy.badgeError;
      badgeState = link ? 'linked' : 'error';
      primaryStatus = link ? copy.statusLinked : copy.errors.UNAVAILABLE;
    } else if (link) {
      badgeText = copy.badgeLinked;
      badgeState = 'linked';
      primaryStatus = enabled ? copy.statusLinked : copy.statusDisabledLinked;
    } else if (!enabled) {
      badgeText = copy.badgeDisabled;
      badgeState = 'disabled';
      primaryStatus = copy.statusDisabled;
    }

    if (statusBadge) {
      statusBadge.textContent = badgeText;
      statusBadge.dataset.state = badgeState;
    }
    if (statusLine) {
      statusLine.textContent = primaryStatus;
    }

    if (feedbackLine) {
      let msg = '';
      if (feedbackKind === 'success' && feedbackCode === 'LINKED_SUCCESS') {
        msg = copy.linkedSuccess;
      } else if (feedbackKind === 'success' && feedbackCode === 'UNLINKED_SUCCESS') {
        msg = copy.unlinkedSuccess;
      } else if (feedbackKind === 'error' && feedbackCode) {
        msg = telegramErrorMessage(feedbackCode, language);
      }
      feedbackLine.textContent = msg;
      feedbackLine.hidden = !msg;
      if (msg) feedbackLine.dataset.state = feedbackKind || 'info';
      else delete feedbackLine.dataset.state;
    }

    const showDetails = Boolean(link) && phase !== 'loading';
    if (detailsList) detailsList.hidden = !showDetails;
    if (showDetails && link) {
      if (handleValue) {
        handleValue.textContent = link.username ? '@' + link.username : copy.handleFallback;
      }
      if (phoneValue) {
        phoneValue.textContent =
          link.phoneVerified && link.phoneMasked
            ? link.phoneMasked + copy.phoneVerifiedSuffix
            : copy.phoneNotShared;
      }
      if (linkedAtValue) {
        linkedAtValue.textContent = formatTelegramDate(link.linkedAt, language);
      }
    } else {
      if (handleValue) handleValue.textContent = '';
      if (phoneValue) phoneValue.textContent = '';
      if (linkedAtValue) linkedAtValue.textContent = '';
    }

    const canStartNew = !busy && enabled && !link && (phase === 'ready' || phase === 'expired' || phase === 'error');
    if (linkPanel) linkPanel.hidden = !canStartNew;
    if (linkButton) {
      linkButton.disabled = busy || !canStartNew;
      linkButton.textContent = phase === 'expired' ? copy.startAgainButton : copy.linkButton;
    }

    const showLinkedActions = Boolean(link) && !busy && phase !== 'loading' && confirmMode === null;
    if (linkedActions) linkedActions.hidden = !showLinkedActions;
    if (replaceButton) {
      replaceButton.hidden = !enabled;
      replaceButton.disabled = busy || !enabled;
    }
    if (phoneButton) {
      phoneButton.hidden = !enabled;
      phoneButton.disabled = !showLinkedActions || !enabled;
      phoneButton.textContent = link?.phoneVerified ? copy.phoneUpdateButton : copy.phoneVerifyButton;
    }
    if (unlinkButton) {
      unlinkButton.hidden = !link;
      unlinkButton.disabled = busy || !link;
    }

    const showReplaceConfirm = Boolean(link) && enabled && confirmMode === 'replace';
    if (replaceConfirmPanel) replaceConfirmPanel.hidden = !showReplaceConfirm;
    if (replaceConfirmSubmit) replaceConfirmSubmit.disabled = busy || !showReplaceConfirm;
    if (replaceConfirmCancel) replaceConfirmCancel.disabled = busy;

    const showPhoneConfirm = Boolean(link) && enabled && confirmMode === 'phone';
    if (phoneConfirmPanel) phoneConfirmPanel.hidden = !showPhoneConfirm;
    if (phoneConfirmSubmit) phoneConfirmSubmit.disabled = busy || !showPhoneConfirm;
    if (phoneConfirmCancel) phoneConfirmCancel.disabled = busy;

    const showUnlinkConfirm = Boolean(link) && confirmMode === 'unlink';
    if (unlinkConfirmPanel) unlinkConfirmPanel.hidden = !showUnlinkConfirm;
    if (unlinkConfirmSubmit) unlinkConfirmSubmit.disabled = busy || !showUnlinkConfirm;
    if (unlinkConfirmCancel) unlinkConfirmCancel.disabled = busy;

    const showRetry =
      api.configured &&
      !busy &&
      (phase === 'error' || phase === 'disabled' || (phase === 'ready' && !enabled && !link));
    if (retryButton) {
      retryButton.hidden = !showRetry;
      retryButton.disabled = busy;
    }
  }

  function isCurrent(epoch, actorId) {
    return !destroyed && epoch === generation && session?.user?.id === actorId;
  }

  async function refreshStatus({ preserveFeedback = false } = {}) {
    if (!session?.user?.id) return;
    const currentSession = session;
    const actorId = currentSession.user.id;
    const epoch = ++generation;
    clearPendingTimer();
    confirmMode = null;
    if (!preserveFeedback) {
      feedbackKind = null;
      feedbackCode = null;
    }
    if (!api.configured) {
      enabled = false;
      link = null;
      phase = 'disabled';
      render();
      return;
    }
    phase = 'loading';
    render();
    const result = await api.request('status', { token: currentSession.access_token });
    if (!isCurrent(epoch, actorId)) return;
    if (result.ok) {
      enabled = result.enabled;
      link = result.link;
      phase = !result.enabled && !result.link ? 'disabled' : 'ready';
    } else if (result.error === 'DISABLED') {
      enabled = false;
      link = null;
      phase = 'disabled';
      if (!preserveFeedback) {
        feedbackKind = null;
        feedbackCode = null;
      }
    } else {
      enabled = false;
      link = null;
      phase = 'error';
      if (!preserveFeedback) {
        feedbackKind = 'error';
        feedbackCode = result.error;
      }
    }
    render();
  }

  async function finishCallback(callbackData) {
    if (!session?.user?.id || !callbackData) return;
    const currentSession = session;
    const actorId = currentSession.user.id;
    const epoch = ++generation;
    clearPendingTimer();
    confirmMode = null;
    feedbackKind = null;
    feedbackCode = null;

    if (!api.configured) {
      enabled = false;
      link = null;
      phase = 'disabled';
      render();
      return;
    }

    phase = 'finishing';
    render();
    const result = await api.request('finish', {
      token: currentSession.access_token,
      params: { code: callbackData.code, state: callbackData.state },
    });
    if (!isCurrent(epoch, actorId)) return;

    if (result.ok) {
      enabled = result.enabled;
      link = result.link;
      phase = 'ready';
      feedbackKind = 'success';
      feedbackCode = 'LINKED_SUCCESS';
      render();
      onLinkChanged?.();
      return;
    }

    feedbackKind = 'error';
    feedbackCode = result.error;

    if (result.error === 'DISABLED') {
      enabled = false;
      link = null;
      phase = 'disabled';
      render();
      return;
    }
    if (result.error === 'UNAUTHORIZED' || result.error === 'NOT_ELIGIBLE' || result.error === 'UNAVAILABLE') {
      enabled = false;
      link = null;
      phase = 'error';
      render();
      return;
    }

    // Refresh truthful server status (e.g. a failed replacement keeps the previous link).
    const statusResult = await api.request('status', { token: session.access_token });
    if (!isCurrent(epoch, actorId)) return;
    if (statusResult.ok) {
      enabled = statusResult.enabled;
      link = statusResult.link;
      if (result.error === 'STATE_EXPIRED') {
        phase = 'expired';
      } else if (result.error === 'ALREADY_LINKED' && statusResult.link && statusResult.enabled) {
        phase = 'ready';
        confirmMode = 'replace';
      } else {
        phase = !statusResult.enabled && !statusResult.link ? 'disabled' : 'ready';
      }
    } else {
      phase = result.error === 'STATE_EXPIRED' ? 'expired' : 'error';
    }
    render();
  }

  async function startLinking(mode = 'link') {
    if (destroyed || !session?.user?.id || !api.configured || !enabled || operationBusy()) return;
    if (mode === 'link') {
      if (link || confirmMode !== null || !['ready', 'expired', 'error'].includes(phase)) return;
    } else if (!link || !['replace', 'phone'].includes(mode) || confirmMode !== mode) {
      return;
    }
    // Ordinary linking and ordinary replacement never request phone scope.
    // Only a separate affirmative confirmation for a currently linked actor
    // can request phone consent; no checkbox or general-terms state is read.
    const replace = mode !== 'link';
    const phoneConsent = mode === 'phone';
    const currentSession = session;
    const actorId = currentSession.user.id;
    const epoch = ++generation;

    clearPendingTimer();
    feedbackKind = null;
    feedbackCode = null;
    phase = 'redirecting';
    render();

    const result = await api.request('start', {
      token: currentSession.access_token,
      params: { phoneConsent, replace },
    });
    if (!isCurrent(epoch, actorId)) return;


    if (result.ok) {
      confirmMode = null;
      scheduleExpiryCheck(result.expiresAt, epoch, actorId);
      render();
      try {
        navigate(result.authorizationUrl);
      } catch {
        if (!isCurrent(epoch, actorId)) return;
        clearPendingTimer();
        phase = 'error';
        feedbackKind = 'error';
        feedbackCode = 'UNAVAILABLE';
        render();
      }
      return;
    }

    if (result.error === 'DISABLED') {
      enabled = false;
      confirmMode = null;
      phase = link ? 'ready' : 'disabled';
      feedbackKind = 'error';
      feedbackCode = 'DISABLED';
      render();
      return;
    }

    if (result.error === 'ALREADY_LINKED') {
      feedbackKind = 'error';
      feedbackCode = 'ALREADY_LINKED';
      const statusResult = await api.request('status', { token: session.access_token });
      if (!isCurrent(epoch, actorId)) return;
      if (statusResult.ok) {
        enabled = statusResult.enabled;
        link = statusResult.link;
        phase = 'ready';
        confirmMode = statusResult.link && statusResult.enabled ? 'replace' : null;
      } else {
        phase = 'error';
      }
      render();
      return;
    }

    confirmMode = null;
    phase = link ? 'ready' : 'error';
    feedbackKind = 'error';
    feedbackCode = result.error;
    render();
  }

  async function confirmUnlink() {
    if (destroyed || !session?.user?.id || !api.configured || !link || confirmMode !== 'unlink' || operationBusy()) return;
    const currentSession = session;
    const actorId = currentSession.user.id;
    const epoch = ++generation;

    clearPendingTimer();
    feedbackKind = null;
    feedbackCode = null;
    phase = 'unlinking';
    render();

    const result = await api.request('unlink', {
      token: currentSession.access_token,
      params: { confirm: true },
    });
    if (!isCurrent(epoch, actorId)) return;

    if (result.ok) {
      enabled = result.enabled;
      link = result.link;
      confirmMode = null;
      phase = !result.enabled && !result.link ? 'disabled' : 'ready';
      feedbackKind = 'success';
      feedbackCode = 'UNLINKED_SUCCESS';
      render();
      onLinkChanged?.();
      return;
    }

    confirmMode = null;
    phase = link ? 'ready' : 'error';
    feedbackKind = 'error';
    feedbackCode = result.error;
    render();
  }

  function setSession(nextSession) {
    const next = nextSession?.user?.id ? nextSession : null;
    const previousId = session?.user?.id || null;
    const nextId = next?.user?.id || null;
    const actorChanged = previousId !== nextId;

    session = next;
    // Supabase emits same-user TOKEN_REFRESHED/SIGNED_IN events during
    // requests and on focus. Preserve that operation's epoch; the next
    // request will use the refreshed token. Actor changes and sign-out
    // still invalidate all outstanding responses immediately.
    if (actorChanged || !next) generation++;

    if (!next) {
      resetPrivateState();
      if (pendingCallback) {
        const cb = pendingCallback;
        pendingCallback = null;
        const noticeCode = cb.kind === 'denied' ? 'CALLBACK_DENIED' : 'CALLBACK_SIGNED_OUT';
        onGuestNotice?.(telegramErrorMessage(noticeCode, language));
      }
      render();
      return;
    }

    if (actorChanged) {
      resetPrivateState();
    }

    if (pendingCallback) {
      const cb = pendingCallback;
      pendingCallback = null;
      if (cb.kind === 'callback') {
        void finishCallback(cb);
        return;
      }
      feedbackKind = 'error';
      feedbackCode = cb.kind === 'denied' ? 'CALLBACK_DENIED' : 'CALLBACK_INVALID';
      void refreshStatus({ preserveFeedback: true });
      return;
    }

    if (actorChanged || phase === 'idle') {
      void refreshStatus();
    } else {
      render();
    }
  }

  const confirmationButtons = {
    replace: [replaceButton, replaceConfirmSubmit],
    phone: [phoneButton, phoneConfirmSubmit],
    unlink: [unlinkButton, unlinkConfirmSubmit],
  };

  function openConfirmation(mode) {
    if (destroyed || !session?.user?.id || !api.configured || !link || operationBusy() ||
        confirmMode !== null || (mode !== 'unlink' && !enabled)) return;
    confirmMode = mode;
    feedbackKind = null;
    feedbackCode = null;
    render();
    confirmationButtons[mode][1]?.focus();
  }

  function cancelConfirmation(mode) {
    if (confirmMode !== mode || operationBusy()) return;
    confirmMode = null;
    render();
    confirmationButtons[mode][0]?.focus();
  }

  linkButton?.addEventListener('click', () => { void startLinking('link'); });
  replaceButton?.addEventListener('click', () => openConfirmation('replace'));
  replaceConfirmSubmit?.addEventListener('click', () => { void startLinking('replace'); });
  replaceConfirmCancel?.addEventListener('click', () => cancelConfirmation('replace'));
  phoneButton?.addEventListener('click', () => openConfirmation('phone'));
  phoneConfirmSubmit?.addEventListener('click', () => { void startLinking('phone'); });
  phoneConfirmCancel?.addEventListener('click', () => cancelConfirmation('phone'));
  unlinkButton?.addEventListener('click', () => openConfirmation('unlink'));
  unlinkConfirmSubmit?.addEventListener('click', () => { void confirmUnlink(); });
  unlinkConfirmCancel?.addEventListener('click', () => cancelConfirmation('unlink'));
  retryButton?.addEventListener('click', () => { if (!operationBusy()) void refreshStatus(); });

  root.addEventListener('keydown', event => {
    if (event.key === 'Escape' && confirmMode !== null && !operationBusy()) {
      event.preventDefault();
      cancelConfirmation(confirmMode);
    }
  });

  langSelect?.addEventListener('change', () => {
    manualLanguage = true;
    language = normalizeTelegramLang(langSelect.value);
    render();
  });

  const onLanguageEvent = () => {
    if (!manualLanguage) {
      language = normalizeTelegramLang(getLanguage());
      render();
    }
  };
  const policySelect = typeof document !== 'undefined' ? document.querySelector('#accountPolicy select') : null;
  const onPolicyLanguageChange = () => {
    if (!manualLanguage && policySelect) {
      language = normalizeTelegramLang(policySelect.value);
      render();
    }
  };
  const onPageShow = event => {
    if (event.persisted && session?.user?.id && phase === 'redirecting') {
      if (pendingExpiresAt && now() >= pendingExpiresAt) {
        clearPendingTimer();
        phase = 'expired';
        feedbackKind = 'error';
        feedbackCode = 'PENDING_EXPIRED';
        render();
      } else {
        void refreshStatus();
      }
    }
  };

  window.addEventListener(LANGUAGE_EVENT, onLanguageEvent);
  policySelect?.addEventListener('change', onPolicyLanguageChange);
  window.addEventListener('pageshow', onPageShow);

  render();

  return {
    setSession,
    refresh: () => refreshStatus(),
    destroy() {
      destroyed = true;
      generation++;
      clearPendingTimer();
      window.removeEventListener(LANGUAGE_EVENT, onLanguageEvent);
      policySelect?.removeEventListener('change', onPolicyLanguageChange);
      window.removeEventListener('pageshow', onPageShow);
    },
  };
}
