import { AsyncLocalStorage } from 'node:async_hooks';
import { randomBytes } from 'node:crypto';
import { db } from '../db.js';
import type { AuthedUser } from '../types.js';

type Attributes = Record<string, string | number | boolean | undefined>;
type Attribute = {
  key: string;
  value: { stringValue: string } | { intValue: string } | { doubleValue: number } | { boolValue: boolean };
};
interface Span {
  traceId: string;
  spanId: string;
  parentSpanId?: string;
  name: string;
  kind: number;
  flags: number;
  startTimeUnixNano: string;
  endTimeUnixNano: string;
  attributes: Attribute[];
  status?: { code: number };
}

const scope = new AsyncLocalStorage<{ root: Span; spans: Span[] }>();
const RETAINED_TURNS = 200;
const RESOURCE = { attributes: encode({ 'service.name': 'patzer' }) };
const INSTRUMENTATION = { name: 'patzer.coach' };

const insert = db.prepare('INSERT INTO coach_traces (user_id, payload) VALUES (?, ?)');
const deleteAll = db.prepare('DELETE FROM coach_traces WHERE user_id = ?');
const pruneAge = db.prepare('DELETE FROM coach_traces WHERE created_at < unixepoch() - 30 * 86400');
const pruneCount = db.prepare(`DELETE FROM coach_traces WHERE user_id = ? AND id < (
  SELECT id FROM coach_traces WHERE user_id = ? ORDER BY id DESC LIMIT 1 OFFSET ?
)`);
const selectTraces = db.prepare('SELECT payload FROM coach_traces WHERE user_id = ? AND created_at >= unixepoch() - 30 * 86400 ORDER BY id');
const captureEnabled = db.prepare('SELECT coach_trace_enabled AS enabled FROM profiles WHERE user_id = ?');
// How often each player's traces were deleted, so a turn that began before a
// deletion isn't stored after it, even if capture is back on by then.
const deletions = new Map<number, number>();
const deletionCount = (userId: number) => deletions.get(userId) ?? 0;
const persist = db.transaction((userId: number, spans: Span[], deletionsAtStart: number) => {
  if (deletionCount(userId) !== deletionsAtStart) return;
  // A settings change while a model request is in flight takes effect before writing.
  if (!(captureEnabled.get(userId) as { enabled: number } | undefined)?.enabled) return;
  insert.run(userId, JSON.stringify(otlp(spans)));
  pruneAge.run();
  pruneCount.run(userId, userId, RETAINED_TURNS - 1);
});

function pruneExpired() {
  try { pruneAge.run(); } catch { console.warn('[coach] Could not prune expired traces'); }
}

/** Delete expired traces now and every hour. Called once, by the server entrypoint. */
export function startCoachTracePruning() {
  pruneExpired();
  setInterval(pruneExpired, 60 * 60 * 1000).unref();
}

/** Delete everything stored for a player, including turns still running: those are dropped when they finish. */
export function deleteCoachTraces(userId: number) {
  deletions.set(userId, deletionCount(userId) + 1);
  deleteAll.run(userId);
}

function otlp(spans: Span[]) {
  return { resourceSpans: [{ resource: RESOURCE, scopeSpans: [{ scope: INSTRUMENTATION, spans }] }] };
}

export function exportCoachTraces(userId: number) {
  const rows = selectTraces.all(userId) as { payload: string }[];
  return otlp(rows.flatMap(({ payload }) => (JSON.parse(payload) as ReturnType<typeof otlp>).resourceSpans[0]!.scopeSpans[0]!.spans));
}

function encode(attributes: Attributes): Attribute[] {
  return Object.entries(attributes).flatMap(([key, raw]): Attribute[] => {
    if (raw === undefined) return [];
    if (typeof raw === 'string') return [{ key, value: { stringValue: raw } }];
    if (typeof raw === 'boolean') return [{ key, value: { boolValue: raw } }];
    return [{ key, value: Number.isSafeInteger(raw) ? { intValue: String(raw) } : { doubleValue: raw } }];
  });
}

const unixNano = () => (BigInt(Date.now()) * 1_000_000n).toString();

function newSpan(name: string, kind: number, attributes: Attributes, parent?: Span): Span {
  return {
    traceId: parent?.traceId ?? randomBytes(16).toString('hex'),
    spanId: randomBytes(8).toString('hex'),
    ...(parent && { parentSpanId: parent.spanId }),
    name,
    kind,
    flags: 1,
    startTimeUnixNano: unixNano(),
    endTimeUnixNano: '',
    attributes: encode(attributes),
  };
}

export function startCoachSpan(name: string, kind: number, attributes: () => Attributes) {
  const trace = scope.getStore();
  if (!trace) return undefined;
  const span = newSpan(name, kind, attributes(), trace.root);
  return (fields: Attributes, failed = false) => {
    span.endTimeUnixNano = unixNano();
    span.attributes.push(...encode(fields));
    if (failed) span.status = { code: 2 };
    trace.spans.push(span);
  };
}

export function coachTraceMessages(messages: { role: string; content: string }[], finishReason?: string) {
  return JSON.stringify(messages.map(({ role, content }) => ({
    role, parts: [{ type: 'text', content: content.slice(0, role === 'system' ? 24_000 : 12_000) }],
    ...(finishReason && { finish_reason: finishReason }),
  })));
}

export function visibleCoachText(text: string) {
  return text.replace(/<think>[\s\S]*?(?:<\/think>|$)/gi, '').trim();
}

export function traceCoachReply(text: string) {
  const trace = scope.getStore();
  if (trace) {
    trace.root.attributes.push(...encode({
      'gen_ai.output.messages': coachTraceMessages([{ role: 'assistant', content: visibleCoachText(text) }]),
    }));
  }
}

export async function withCoachTrace<T>(
  user: AuthedUser, conversation: string | undefined, mode: string, attrs: Attributes, run: () => Promise<T>,
): Promise<T> {
  if (!conversation || !user.profile.coach_trace_enabled) return run();
  const root = newSpan('invoke_agent Patzer Coach', 1, {
    'gen_ai.operation.name': 'invoke_agent',
    'gen_ai.agent.name': 'Patzer Coach',
    'gen_ai.conversation.id': conversation,
    'patzer.coach.mode': mode,
    ...attrs,
  });
  const spans = [root];
  const deletionsAtStart = deletionCount(user.id);
  try {
    return await scope.run({ root, spans }, run);
  } catch (error) {
    root.status = { code: 2 };
    throw error;
  } finally {
    root.endTimeUnixNano = unixNano();
    try { persist(user.id, spans, deletionsAtStart); } catch { console.warn('[coach] Could not store trace'); }
  }
}
