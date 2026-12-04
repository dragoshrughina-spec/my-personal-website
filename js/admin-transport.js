// Reuse the same command key if the response was lost in transit.
export async function sendCommand(url, options) {
  const headers = new Headers(options.headers);
  headers.set('Idempotency-Key', crypto.randomUUID());
  const request = { ...options, headers };
  try {
    return await fetch(url, request);
  } catch (error) {
    if (!(error instanceof TypeError)) throw error;
    return fetch(url, request);
  }
}
