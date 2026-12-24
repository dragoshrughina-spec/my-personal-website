// Runs synchronously in <head> before external stylesheets or module scripts.
// Extracts Telegram OIDC callback parameters into a one-shot in-memory slot
// and scrubs them from the URL via history.replaceState before any network call.
(function scrubTelegramCallback() {
  try {
    var loc = globalThis.location;
    var hist = globalThis.history;
    if (!loc || typeof loc.href !== 'string') return;
    var url = new URL(loc.href);
    if (url.searchParams.get('telegram') !== 'callback') return;

    var hasError = url.searchParams.has('error') ||
      url.searchParams.has('error_description') ||
      url.searchParams.has('error_code');
    var code = url.searchParams.get('code');
    var state = url.searchParams.get('state');

    var payload;
    if (hasError) {
      // Never retain or forward provider error_description.
      payload = { kind: 'denied' };
    } else if (
      typeof state === 'string' && /^[A-Za-z0-9_-]{43}$/.test(state) &&
      typeof code === 'string' && code.length >= 1 && code.length <= 2048 && !/[^\x21-\x7e]/.test(code)
    ) {
      payload = { kind: 'callback', code: code, state: state };
    } else {
      payload = { kind: 'invalid' };
    }

    var slot = Symbol.for('dsv.telegram.callback.v1');
    var consumed = false;
    var holder = payload;
    payload = null;
    code = null;
    state = null;

    Object.defineProperty(globalThis, slot, {
      configurable: true,
      enumerable: false,
      writable: true,
      value: function takeTelegramCallback() {
        if (consumed) return null;
        consumed = true;
        var out = holder;
        holder = null;
        try { delete globalThis[slot]; } catch {}
        return out;
      },
    });

    var removeKeys = ['telegram', 'code', 'state', 'error', 'error_description', 'error_code', 'error_uri', 'iss'];
    for (var i = 0; i < removeKeys.length; i++) {
      url.searchParams.delete(removeKeys[i]);
    }
    var clean = url.pathname + url.search + url.hash;
    if (hist && typeof hist.replaceState === 'function') {
      hist.replaceState(hist.state, '', clean);
    }
  } catch {
    // Fail closed: never block page load or expose callback parameters.
  }
})();
