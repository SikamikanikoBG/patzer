// Chess.com public API client. The API is unauthenticated but requires a User-Agent.

const UA = 'patzer/3.1 (+https://github.com/SikamikanikoBG/patzer)';

export const MAX_IMPORT_GAMES = 1_000;
const MAX_IMPORT_ARCHIVES = 36;
const MAX_IMPORT_DURATION_MS = 45_000;

// Chess.com usernames are 3–25 chars; we extend slightly for historical grandfathered handles.
const USERNAME_RE = /^[A-Za-z0-9_-]{2,40}$/;
function assertValidUsername(u: string): void {
  if (!USERNAME_RE.test(u)) throw new Error('invalid_username');
}

// Archive URLs come back from chess.com itself, but defense in depth: confirm
// each is on api.chess.com/pub/ before we GET it. Prevents an SSRF-style pivot
// if the archive list is ever influenced by an attacker.
function assertChessComUrl(u: string): void {
  let parsed: URL;
  try { parsed = new URL(u); } catch { throw new Error('invalid_url'); }
  if (parsed.protocol !== 'https:' || parsed.host !== 'api.chess.com' || !parsed.pathname.startsWith('/pub/')) {
    throw new Error('invalid_url');
  }
}

interface Archive { url: string }
interface ArchivesResponse { archives: string[] }

export interface ChessComGame {
  url: string;
  pgn: string;
  time_control: string;
  end_time: number;
  rated: boolean;
  time_class: string;
  rules: string;
  white: { username: string; rating: number; result: string };
  black: { username: string; rating: number; result: string };
}

interface MonthlyArchive { games: ChessComGame[] }

async function get(url: string, deadline?: number): Promise<unknown> {
  // Keep each request short, and give an "All" import one shared time budget.
  const left = deadline === undefined ? Infinity : deadline - Date.now();
  const timeout = Math.min(15_000, left);
  if (timeout <= 0) throw new Error('import_deadline_exceeded');
  let res: Response;
  try {
    res = await fetch(url, {
      headers: { 'User-Agent': UA, Accept: 'application/json' },
      signal: AbortSignal.timeout(timeout),
    });
  } catch (error) {
    // The timer can fire a millisecond before the clock reaches the deadline.
    if (Date.now() >= (deadline ?? Infinity) || (left <= 15_000 && (error as Error).name === 'TimeoutError')) throw new Error('import_deadline_exceeded');
    throw error;
  }
  if (res.status === 404) throw new Error('not_found');
  if (!res.ok) throw new Error(`chesscom_${res.status}`);
  return res.json();
}

export async function getPlayer(username: string): Promise<{ username: string; avatar?: string; country?: string } | null> {
  try {
    assertValidUsername(username);
    const data = (await get(`https://api.chess.com/pub/player/${encodeURIComponent(username)}`)) as Record<string, unknown>;
    return {
      username: String(data.username ?? username),
      avatar: typeof data.avatar === 'string' ? data.avatar : undefined,
      country: typeof data.country === 'string' ? data.country : undefined,
    };
  } catch {
    return null;
  }
}

export async function listArchives(username: string, deadline?: number): Promise<string[]> {
  assertValidUsername(username);
  const data = (await get(`https://api.chess.com/pub/player/${encodeURIComponent(username)}/games/archives`, deadline)) as ArchivesResponse;
  return (data.archives ?? []).filter((u) => {
    try { assertChessComUrl(u); return true; } catch { return false; }
  });
}

export async function getMonth(archiveUrl: string, deadline?: number): Promise<ChessComGame[]> {
  assertChessComUrl(archiveUrl);
  const data = (await get(archiveUrl, deadline)) as MonthlyArchive;
  return data.games ?? [];
}

// Fetch the most recent N games in archive order. "All" is deliberately bounded:
// at most 1,000 games, the latest 36 monthly archives, and 45 seconds of network time.
export async function fetchRecentGames(username: string, limit: number | 'all'): Promise<ChessComGame[]> {
  assertValidUsername(username);
  const all = limit === 'all';
  const target = all ? MAX_IMPORT_GAMES : limit;
  const deadline = all ? Date.now() + MAX_IMPORT_DURATION_MS : undefined;
  let archives: string[];
  try {
    archives = await listArchives(username, deadline);
  } catch (error) {
    if (deadline !== undefined && (error as Error).message === 'import_deadline_exceeded') return [];
    throw error;
  }
  const selectedArchives = all ? archives.slice(-MAX_IMPORT_ARCHIVES) : archives;
  const out: ChessComGame[] = [];
  for (let i = selectedArchives.length - 1; i >= 0 && out.length < target; i--) {
    if (deadline !== undefined && Date.now() >= deadline) break;
    const url = selectedArchives[i];
    if (!url) continue;
    let games: ChessComGame[];
    try {
      games = await getMonth(url, deadline);
    } catch (error) {
      if (deadline !== undefined && (error as Error).message === 'import_deadline_exceeded') break;
      throw error;
    }
    // Skip variants — we only analyze standard chess; importing king-of-the-hill
    // games and feeding them to a standard-chess classifier produces nonsense.
    const standard = games.filter((g) => g.rules === 'chess');
    standard.sort((a, b) => b.end_time - a.end_time);
    for (const g of standard) {
      out.push(g);
      if (out.length >= target) break;
    }
  }
  return out;
}
