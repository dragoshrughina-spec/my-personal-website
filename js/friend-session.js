// One synchronous auth observer per shared Supabase client. Never retain a JWT.
// A generation is an object, so even A -> B -> A invalidates the original intent.
const states = new WeakMap();
const denied = () => Object.assign(new Error('AUTH_REQUIRED'), { code: 'AUTH_REQUIRED' });

export function observeFriendsAuth(client, listener) {
  if (!client?.auth?.onAuthStateChange) throw denied();
  let state = states.get(client);
  if (!state) {
    state = { current: null, initialized: false, listeners: new Set() };
    const result = client.auth.onAuthStateChange((event, session) => {
      const id = event === 'SIGNED_OUT' ? null : session?.user?.id || null;
      const previous = state.current;
      if (!id || previous?.id !== id) {
        state.current = id ? { id, abort: new AbortController() } : null;
        previous?.abort.abort();
      }
      state.initialized = true;
      for (const notify of state.listeners) notify(event, session);
    });
    state.subscription = result?.data?.subscription ?? result?.subscription ?? result;
    states.set(client, state);
  }
  if (!listener) return;
  state.listeners.add(listener);
  if (state.initialized) {
    const user = state.current ? { id: state.current.id } : null;
    listener('INITIAL_SESSION', user ? { user } : null);
  }
  return {
    unsubscribe() {
      if (!state.listeners.delete(listener) || state.listeners.size) return;
      states.delete(client);
      state.current?.abort.abort();
      state.subscription?.unsubscribe?.();
    },
  };
}

// Called synchronously by each click handler, before its first await.
// The server still validates the JWT and determines the actor with auth.uid().
export async function friendsRpc(client, name, args, signal) {
  const state = states.get(client);
  const intent = state?.current;
  if (!intent || signal?.aborted) throw denied();
  const authSignal = intent.abort.signal;
  const pending = signal ? AbortSignal.any([authSignal, signal]) : authSignal;
  let cancel;
  const cancelled = new Promise((_, reject) => {
    cancel = () => reject(authSignal.aborted ? denied() : pending.reason);
    pending.addEventListener('abort', cancel, { once: true });
  });
  try {
    const result = await Promise.race([client.auth.getSession(), cancelled]);
    const session = result?.data?.session;
    if (result?.error || session?.user?.id !== intent.id || state.current !== intent || authSignal.aborted) {
      throw denied();
    }
    pending.throwIfAborted();
    const query = client.rpc(name, args);
    // PostgREST builders start fetch lazily. Bind this request to the checked
    // token so a later SDK lookup cannot substitute the next account's JWT.
    if (session.access_token) query.setHeader('Authorization', 'Bearer ' + session.access_token);
    if (query.abortSignal) query.abortSignal(pending);
    const response = await Promise.race([query, cancelled]);
    if (state.current !== intent || authSignal.aborted) throw denied();
    pending.throwIfAborted();
    return response;
  } finally {
    pending.removeEventListener('abort', cancel);
  }
}
