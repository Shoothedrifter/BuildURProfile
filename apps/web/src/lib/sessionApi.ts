let cachedToken: string | null = null;
let pendingToken: Promise<string> | null = null;

export function csrfToken(refresh = false): Promise<string> {
  if (refresh) cachedToken = null;
  if (cachedToken) return Promise.resolve(cachedToken);
  pendingToken ??= fetch("/api/session", { credentials: "same-origin" }).then(async (response) => {
    if (!response.ok) throw new Error("无法建立安全会话。");
    const session = await response.json() as { csrfToken: string };
    cachedToken = session.csrfToken;
    return session.csrfToken;
  }).finally(() => { pendingToken = null; });
  return pendingToken;
}
