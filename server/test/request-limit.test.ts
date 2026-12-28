import { describe, expect, it } from 'vitest';
import { Hono } from 'hono';
import { MAX_REQUEST_BYTES, requestLimit } from '../src/requestLimit.js';

const app = new Hono();
app.use('/api/*', requestLimit);
app.post('/api/*', async (c) => c.json({ got: (await c.req.text()).length }));

const post = (path: string, body: string | ReadableStream, headers: Record<string, string> = {}) =>
  app.request(path, { method: 'POST', body, headers, duplex: 'half' } as RequestInit);
const big = 'x'.repeat(MAX_REQUEST_BYTES + 1);

describe('the size of a request', () => {
  it('lets normal ones through whole', async () => {
    expect(await (await post('/api/auth/login', 'x'.repeat(5000))).json()).toEqual({ got: 5000 });
  });

  it('refuses one that says it is too large, without reading it', async () => {
    let read = 0;
    const body = new ReadableStream({ pull(ctl) { read++; ctl.enqueue(new Uint8Array(65_536)); } }, { highWaterMark: 0 });
    const res = await post('/api/auth/login', body, { 'Content-Length': '16000000' });
    expect(res.status).toBe(413);
    expect(await res.json()).toEqual({ error: 'too_large' });
    expect(read).toBe(0);
  });

  it('stops reading one that does not say its size', async () => {
    let sent = 0;
    const endless = new ReadableStream({ pull(ctl) { sent += 65_536; ctl.enqueue(new Uint8Array(65_536)); } }, { highWaterMark: 0 });
    expect((await post('/api/auth/login', endless)).status).toBe(413);
    expect(sent).toBeLessThan(MAX_REQUEST_BYTES * 1.2);
  });

  it('leaves the PGN import to its own limit', async () => {
    expect((await post('/api/games/import/pgn', big)).status).toBe(200);
    expect((await post('/api/games/import/pgn/', big)).status).toBe(413);
  });
});
