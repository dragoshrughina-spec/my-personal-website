// Bound received bytes independently of optional HTTP metadata. This reader
// grows one buffer instead of retaining a separate allocation for each chunk.
type Result = {status: 200; bytes: Uint8Array<ArrayBuffer>} | {status: 400 | 413};
export async function limitedBody(request: Request, limit: number): Promise<Result> {
  if (Number(request.headers.get("Content-Length")) > limit) {
    void request.body?.cancel().catch(() => {});
    return {status: 413};
  }
  if (!request.body) return {status: 400};
  const reader = request.body.getReader();
  let bytes = new Uint8Array(0), used = 0;
  try {
    while (true) {
      const {value, done} = await reader.read();
      if (done) return {status: 200, bytes: bytes.subarray(0, used)};
      if (value.byteLength > limit - used) {
        void reader.cancel().catch(() => {});
        return {status: 413};
      }
      const end = used + value.byteLength;
      if (end > bytes.length) {
        const next = new Uint8Array(Math.min(limit, Math.max(1024, end, 2 * bytes.length)));
        next.set(bytes.subarray(0, used));
        bytes = next;
      }
      bytes.set(value, used);
      used = end;
    }
  } catch { return {status: 400}; }
  finally { reader.releaseLock(); }
}

export async function readJson(request: Request, maxLength: number) {
  const type = request.headers.get("Content-Type")?.split(";")[0]?.trim().toLowerCase();
  if (type !== "application/json") return null;
  const result = await limitedBody(request, maxLength * 4);
  if (result.status !== 200) return null;
  const text = new TextDecoder().decode(result.bytes);
  if (text.length > maxLength) return null;
  try { return JSON.parse(text); } catch { return null; }
}
