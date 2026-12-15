// Both SDK listeners are synchronous. Credentials are fetched only for the current identity.
export function watchChatIdentity(client, subscribeOwner, ownerId, onChange) {
  let owner, member, current;
  function update() {
    if (owner === undefined || member === undefined) return;
    const firebase = owner?.uid === ownerId ? owner : null;
    const id = firebase ? null : member;
    if (current && current.firebase === firebase && current.id === id) return;
    current?.abort.abort();
    const abort = new AbortController();
    current = { firebase, id, abort };
    const token = firebase || id ? async () => {
      abort.signal.throwIfAborted();
      let value;
      if (firebase) {
        value = await firebase.getIdToken();
      } else {
        const result = await client.auth.getSession();
        const session = result.data?.session;
        if (!result.error && session?.user?.id === id) value = session.access_token;
      }
      abort.signal.throwIfAborted();
      if (!value) throw Error('AUTH_REQUIRED');
      return value;
    } : null;
    onChange({ token, signal:abort.signal });
  }
  const stopOwner = subscribeOwner(user => {
    owner = user || null;
    update();
  });
  const { data } = client.auth.onAuthStateChange((event, session) => {
    member = event === 'SIGNED_OUT' ? null : session?.user?.id || null;
    update();
  });
  return () => {
    current?.abort.abort();
    data?.subscription?.unsubscribe();
    stopOwner?.();
  };
}
