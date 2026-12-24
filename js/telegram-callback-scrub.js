// Runs synchronously in <head>, before application modules. Only release an
// OIDC callback once its address has actually been scrubbed. On failure, drop
// the callback and replace the document with a clean account URL instead.
(function scrubTelegramCallback() {
  var block = Symbol.for('dsv.telegram.callback.blocked.v1');
  var slot = Symbol.for('dsv.telegram.callback.v1');
  var loc, clean;
  try {
    loc = globalThis.location;
    var hist = globalThis.history;
    if (!loc || typeof loc.href !== 'string') return;
    var url = new URL(loc.href);
    if (!url.searchParams.getAll('telegram').includes('callback')) return;
    globalThis[block] = true;

    var hasError = url.searchParams.has('error') ||
      url.searchParams.has('error_description') ||
      url.searchParams.has('error_code');
    var code = url.searchParams.get('code');
    var state = url.searchParams.get('state');

    var payload;
    if (hasError) {
      payload = { kind: 'denied' };
    } else if (
      url.searchParams.getAll('telegram').length === 1 &&
      url.searchParams.getAll('code').length === 1 &&
      url.searchParams.getAll('state').length === 1 &&
      typeof state === 'string' && /^[A-Za-z0-9_-]{43}$/.test(state) &&
      typeof code === 'string' && code.length >= 1 && code.length <= 2048 && !/[^\x21-\x7e]/.test(code)
    ) {
      payload = { kind: 'callback', code: code, state: state };
    } else {
      payload = { kind: 'invalid' };
    }

    // The Edge redirect is exclusively /account.html?telegram=callback.
    // Don't let extra query/fragment data enter a different Auth flow.
    clean = url.pathname;
    var cleanHref = new URL(clean, url.origin).href;
    if (!hist || typeof hist.replaceState !== 'function') throw Error('SCRUB_UNAVAILABLE');
    hist.replaceState(hist.state, '', clean);
    if (new URL(loc.href).href !== cleanHref) throw Error('SCRUB_INCOMPLETE');

    var holder = payload;
    payload = code = state = null;
    Object.defineProperty(globalThis, slot, {
      configurable: true,
      enumerable: false,
      writable: true,
      value: function takeTelegramCallback() {
        var out = holder;
        holder = null;
        try { delete globalThis[slot]; } catch {}
        return out;
      },
    });
    delete globalThis[block];
  } catch {
    // This document stays blocked even if replacement navigation is pending
    // or restricted. In particular, Supabase must never process this code.
    try { delete globalThis[slot]; } catch {}
    if (clean) {
      try { loc.replace(clean); } catch {}
    }
  }
})();
