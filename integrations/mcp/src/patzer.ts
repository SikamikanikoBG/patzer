const SESSION_COOKIE = 'chess_session=';
const LOOPBACK_HOSTS = ['localhost', '127.0.0.1', '[::1]'];

export function createPatzerClient(env: NodeJS.ProcessEnv) {
  const username = env.PATZER_USERNAME;
  const password = env.PATZER_PASSWORD;
  if (!username || !password) {
    throw new Error('Set PATZER_USERNAME and PATZER_PASSWORD.');
  }

  const invalidUrl = 'PATZER_URL must be a Patzer origin without credentials, a path, a query or a fragment.';
  let baseUrl: URL;
  try {
    baseUrl = new URL(env.PATZER_URL ?? 'http://127.0.0.1:8800');
  } catch {
    throw new Error(invalidUrl);
  }
  if (baseUrl.username || baseUrl.password || baseUrl.pathname !== '/' || baseUrl.search || baseUrl.hash) {
    throw new Error(invalidUrl);
  }
  if (baseUrl.protocol !== 'https:' && !(baseUrl.protocol === 'http:' && LOOPBACK_HOSTS.includes(baseUrl.hostname))) {
    throw new Error('PATZER_URL requires HTTPS unless Patzer is on loopback.');
  }

  let session: string | undefined;
  let signingIn: Promise<string> | undefined;

  async function request(path: string, init: RequestInit) {
    try {
      return await fetch(new URL(path, baseUrl), {
        ...init,
        redirect: 'error',
        signal: AbortSignal.timeout(15_000),
      });
    } catch {
      throw new Error('Patzer request failed. Check PATZER_URL and that Patzer is reachable.');
    }
  }

  async function login() {
    const response = await request('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'patzer' },
      body: JSON.stringify({ username, password }),
    });
    await response.body?.cancel();
    if (!response.ok) throw new Error(`Patzer login failed (HTTP ${response.status}).`);

    const cookie = response.headers.getSetCookie()
      .map((header) => header.split(';', 1)[0])
      .find((pair) => pair.startsWith(SESSION_COOKIE) && pair.length > SESSION_COOKIE.length);
    if (!cookie) throw new Error('Patzer login did not return a session cookie.');
    session = cookie;
    return cookie;
  }

  async function getSession() {
    if (session) return session;
    // Concurrent tool calls share the login, including after a session expires.
    signingIn ??= login().finally(() => { signingIn = undefined; });
    return signingIn;
  }

  async function get(path: string): Promise<unknown> {
    const cookie = await getSession();
    let response = await request(path, { headers: { Cookie: cookie } });
    if (response.status === 401) {
      if (session === cookie) session = undefined;
      await response.body?.cancel();
      response = await request(path, { headers: { Cookie: await getSession() } });
    }
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error(`Patzer request failed (HTTP ${response.status}).`);
    }
    return response.json().catch(() => {
      throw new Error('Patzer did not return a JSON response.');
    });
  }

  return {
    listGames: (limit?: number) => get(limit === undefined ? '/api/games' : `/api/games?limit=${limit}`),
    getGame: (id: number) => get(`/api/games/${id}`),
    getGameReview: (id: number) => get(`/api/games/${id}/review`),
  };
}
