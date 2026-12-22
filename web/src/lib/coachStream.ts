/** A next step supplied by the server, so it always points to a real feature. */
export type CoachAction = { kind: 'learn'; lesson: string } | { kind: 'train' };

export class CoachStreamError extends Error {
  constructor(readonly status?: number) {
    super(status ? `HTTP ${status}` : 'Coach stream failed');
  }
}

export function parseSseBlock(block: string): { event: string; data: string } {
  let event = 'message';
  const data: string[] = [];
  for (const line of block.split('\n')) {
    if (line.startsWith('event:')) event = line.slice(6).trim();
    // Strip only the SSE separator space so token-leading spaces survive.
    else if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''));
  }
  return { event, data: data.join('\n') };
}

export async function readCoachStream(
  url: string, body: Record<string, unknown>, signal: AbortSignal,
  handlers: { onText?: (text: string) => void; onActions?: (actions: CoachAction[]) => void } = {},
): Promise<string> {
  const res = await fetch(url, {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'patzer' },
    body: JSON.stringify(body),
    signal,
  });
  if (!res.ok || !res.body) throw new CoachStreamError(res.status);

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let text = '';
  let complete = false;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      signal.throwIfAborted();
      buffer += decoder.decode(value, { stream: true });
      let end;
      while ((end = buffer.indexOf('\n\n')) >= 0) {
        const { event, data } = parseSseBlock(buffer.slice(0, end));
        buffer = buffer.slice(end + 2);
        if (event === 'message') {
          text += data;
          handlers.onText?.(text);
        } else if (event === 'actions') {
          try { handlers.onActions?.(JSON.parse(data) as CoachAction[]); } catch { /* ignore malformed actions */ }
        } else if (event === 'error') {
          throw new CoachStreamError();
        } else if (event === 'done') {
          complete = true;
        }
      }
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
  if (!complete) throw new CoachStreamError();
  return text;
}
