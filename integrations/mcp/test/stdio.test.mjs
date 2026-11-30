import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';

const entry = fileURLToPath(new URL('../dist/stdio.js', import.meta.url));
const game = { id: 42, pgn: '1. e4 e5', white: 'alice', black: 'bob' };
const review = { summary: 'White developed quickly.' };
const login = 'POST /api/auth/login';

async function connect(t, { loginStatus = 200, alwaysUnauthorized = false } = {}) {
  const calls = [];
  let loginCount = 0;
  let expireSession = false;
  const api = createServer(async (req, res) => {
    const call = `${req.method} ${req.url}`;
    calls.push(call);
    const json = (body, status = 200) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(body));
    };

    if (call === login) {
      let body = '';
      for await (const chunk of req) body += chunk;
      if (body !== JSON.stringify({ username: 'alice', password: 'local-password' }) ||
          req.headers['x-requested-with'] !== 'patzer') {
        return json({ error: 'bad_login_request' }, 400);
      }
      if (loginStatus !== 200) return json({ error: 'private upstream error' }, loginStatus);
      loginCount++;
      res.setHeader('Set-Cookie', [
        'unrelated=proxy-cookie; Path=/',
        `chess_session=session-${loginCount}; Path=/; HttpOnly`,
      ]);
      return json({ user: { id: 1, username: 'alice' } });
    }

    if (alwaysUnauthorized || req.headers.cookie !== `chess_session=session-${loginCount}` ||
        (expireSession && loginCount === 1)) {
      return json({ error: 'unauthorized' }, 401);
    }
    switch (call) {
      case 'GET /api/games':
      case 'GET /api/games?limit=3':
        return json({ games: [game] });
      case 'GET /api/games/42':
        return json({ game, analysis: null, analysis_stale: false });
      case 'GET /api/games/42/review':
        return json({ review });
      case 'GET /api/games/43/review':
        return json({ review: null });
      case 'GET /api/games/44/review':
        return json({ review: null, stale: true });
      default:
        return json({ error: 'not_found' }, 404);
    }
  });
  api.listen(0, '127.0.0.1');
  await once(api, 'listening');

  const client = new Client({ name: 'patzer-test', version: '1.0.0' });
  t.after(async () => {
    await client.close();
    await new Promise((resolve) => api.close(resolve));
  });
  await client.connect(new StdioClientTransport({
    command: process.execPath,
    args: [entry],
    env: {
      PATZER_URL: `http://127.0.0.1:${api.address().port}`,
      PATZER_USERNAME: 'alice',
      PATZER_PASSWORD: 'local-password',
    },
  }), { timeout: 5_000 });

  return {
    client,
    calls,
    expire() { expireSession = true; },
    call: (name, args = {}) => client.callTool({ name, arguments: args }),
  };
}

function parse(result) {
  assert.ok(!result.isError, JSON.stringify(result));
  return JSON.parse(result.content[0].text);
}

test('discovers only read-only tools without signing in', async (t) => {
  const { client, calls } = await connect(t);
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map((tool) => tool.name).sort(), ['get_game', 'get_game_review', 'list_games']);
  assert.ok(tools.every((tool) => tool.annotations.readOnlyHint));
  assert.deepEqual(calls, []);
});

test('reads games and existing reviews over the account session', async (t) => {
  const { call, calls } = await connect(t);
  assert.deepEqual(parse(await call('list_games')), { games: [game] });
  assert.deepEqual(parse(await call('list_games', { limit: 3 })), { games: [game] });
  assert.deepEqual(parse(await call('get_game', { game_id: 42 })), { game, analysis: null, analysis_stale: false });
  assert.deepEqual(parse(await call('get_game_review', { game_id: 42 })), { review });
  assert.deepEqual(parse(await call('get_game_review', { game_id: 43 })), { review: null });
  assert.deepEqual(parse(await call('get_game_review', { game_id: 44 })), { review: null, stale: true });
  const missing = await call('get_game_review', { game_id: 45 });
  assert.equal(missing.isError, true);
  assert.match(missing.content[0].text, /HTTP 404/);
  assert.deepEqual(calls, [
    login, 'GET /api/games', 'GET /api/games?limit=3', 'GET /api/games/42', 'GET /api/games/42/review',
    'GET /api/games/43/review', 'GET /api/games/44/review', 'GET /api/games/45/review',
  ]);
});

test('rejects invalid arguments and unregistered tools before calling Patzer', async (t) => {
  const { call, calls } = await connect(t);
  for (const [name, args] of [
    ['list_games', { limit: 201 }],
    ['get_game', { game_id: '42' }],
    ['get_game_review', { game_id: 42, generate: true }],
    ['generate_game_review', { game_id: 42 }],
  ]) {
    const outcome = await call(name, args).catch((error) => error);
    assert.ok(outcome.isError || outcome.code === -32602);
  }
  assert.deepEqual(calls, []);
});

test('refreshes an expired session once for concurrent reads', async (t) => {
  const { call, calls, expire } = await connect(t);
  parse(await call('list_games'));
  expire();
  const results = await Promise.all([
    call('get_game', { game_id: 42 }),
    call('get_game_review', { game_id: 42 }),
  ]);
  assert.deepEqual(results.map(parse), [{ game, analysis: null, analysis_stale: false }, { review }]);
  assert.equal(calls.filter((call) => call === login).length, 2);
});

test('stops after one retry if Patzer keeps rejecting the session', async (t) => {
  const { call, calls } = await connect(t, { alwaysUnauthorized: true });
  const result = await call('list_games');
  assert.equal(result.isError, true);
  assert.match(result.content[0].text, /HTTP 401/);
  assert.deepEqual(calls, [login, 'GET /api/games', login, 'GET /api/games']);
});

test('reports a failed login without forwarding the response body', async (t) => {
  const { call, calls } = await connect(t, { loginStatus: 401 });
  const result = await call('list_games');
  assert.equal(result.isError, true);
  assert.equal(result.content[0].text, 'Patzer login failed (HTTP 401).');
  assert.deepEqual(calls, [login]);
});
