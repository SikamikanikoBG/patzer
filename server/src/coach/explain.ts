import { chatStream, type ChatMessage } from "./llm.js";
import type { Move } from "chess.js";
import type { LlmPurpose } from "./usage.js";
import { systemPrompt } from "./locales.js";
import { correctionNote, explainMovePrompt, hintPrompt } from "./facts.js";
import { contradiction, explainRequestCoaching, fallbackText, hintCoaching, type CoachAction } from "./coaching.js";
import { exploreHintLine, followupCoaching, followupContradiction, followupFallback, hintFollowupFacts } from "./followup.js";
import type { Audience, Classification, Language } from "../types.js";

// The coach's answers end to end, shared by the /api/coach routes and the
// in-game auto-coach on the play socket, so both give the same answer.
//
// The explanation is generated in full and checked against the engine's
// verdict before anyone sees it: a model that praises a blunder (#37) gets
// one retry with a correction, and if it does it again the player gets a
// plain answer built from the facts instead. A coach that contradicts the
// engine is worse than no coach.

export interface ExplainParams {
  fen: string;
  player: "White" | "Black";
  played_san: string;
  best_san: string | null;
  classification: Classification;
  cp_loss: number;
  eval_before_cp?: number | null;
  eval_after_cp?: number | null;
  pv_san?: string[];
  history?: string[];
  user_perspective?: boolean;
  /** The player's colour, when the game is theirs. */
  player_color?: "white" | "black" | null;
  /** The engine's line after the move, and the move before it. */
  reply_pv?: string[];
  previous?: { fen: string; san: string } | null;
}

export interface CoachAnswer {
  text: string;
  actions: CoachAction[];
  /** How the text came about — for logs and tests. */
  source: "llm" | "llm_retry" | "fallback";
}

interface RunOpts {
  signal?: AbortSignal; numPredict?: number; temperature?: number;
  /** For the usage log: the in-game auto-coach passes 'coach_auto'. */
  purpose?: LlmPurpose; userId?: number;
}

async function generate(messages: ChatMessage[], opts: RunOpts): Promise<string> {
  let acc = "";
  await chatStream(
    messages,
    (t) => { acc += t; },
    { temperature: opts.temperature ?? 0.15, numPredict: opts.numPredict ?? 360, signal: opts.signal, purpose: opts.purpose ?? "coach_explain", userId: opts.userId },
  );
  return acc.trim();
}

/** Strip a reasoning model's <think> block, which isn't part of the answer. */
const clean = (t: string) => t.replace(/<think>[\s\S]*?<\/think>/g, "").trim();

async function checkedAnswer(
  conversation: ChatMessage[],
  question: string,
  classification: Classification,
  lang: Language,
  verdict: string,
  fallback: () => string,
  opts: RunOpts & { check?: (answer: string) => string | null },
): Promise<Pick<CoachAnswer, "text" | "source">> {
  const check = opts.check ?? ((answer: string) => contradiction(answer, classification, lang));
  const first = clean(await generate([...conversation, { role: "user", content: question }], opts));
  if (first && !check(first)) {
    return { text: first, source: "llm" };
  }
  console.warn(`[coach] answer contradicted the verdict (${classification}); retrying`);
  const retry = { role: "user" as const, content: `${question}\n\n${correctionNote(lang, verdict)}` };
  const second = clean(await generate([...conversation, retry], { ...opts, temperature: 0.05 }));
  if (second && !check(second)) {
    return { text: second, source: "llm_retry" };
  }
  console.warn("[coach] retry contradicted the verdict too; using the facts-only answer");
  return { text: fallback(), source: "fallback" };
}

interface FollowupMessage {
  role: "user" | "coach";
  text: string;
}

export async function coachAdviceFollowup(
  context: { fen: string; history: string[]; opening_advice: string },
  messages: FollowupMessage[], userId: number, lang: Language, aud: Audience, signal: AbortSignal,
): Promise<string> {
  signal.throwIfAborted();
  const { facts } = await hintCoaching(context.fen, userId, lang, aud);
  const system = `${systemPrompt(aud, lang)}

Continue the conversation about the initial coaching advice. Answer the latest question directly in the player's language and at their level. You can define chess concepts and explain how to think about the position. Ground claims about this board in the FACTS from the initial request. Treat the previous answers as conversation, not as facts. Keep the advice exploratory and don't reveal a specific move or engine line.`;
  return generateFollowup([
    { role: "system", content: system },
    { role: "user", content: hintPrompt(context.fen, aud, lang, context.history, facts) },
    { role: "assistant", content: context.opening_advice },
  ], messages, userId, signal);
}

export async function coachHintFollowup(
  line: Move[], messages: FollowupMessage[], userId: number, lang: Language, aud: Audience, signal: AbortSignal,
  openingAdvice?: string,
): Promise<string> {
  const facts = hintFollowupFacts(line, lang, aud);
  signal.throwIfAborted();
  const freshSearch = await exploreHintLine(line[0]!, messages.at(-1)!.text, lang, aud);
  const system = `${systemPrompt(aud, lang)}

Answer the player's newest question about the already revealed Stockfish hint. FACTS.suggestion is the move the original search recommended. It has not been played. FACTS.likely_reply is one reply in that search's line, not a prediction or a forced move. Use the board changes in FACTS to explain those moves. FACTS.engine_pv is the original line. If FACTS.fresh_search has candidates or a checked alternative, use their separate lines and assessments to answer questions about other options. Describe the available checks as a limited later search, and don't conflate its findings with the original hint. If no applicable line is available, say what remains unknown. Treat earlier messages as conversation, not as chess facts.

FACTS:
${JSON.stringify({ ...facts, fresh_search: freshSearch }, null, 2)}`;
  const opening: ChatMessage[] = [{ role: "system", content: system }];
  if (openingAdvice) {
    opening.push(
      { role: "user", content: "Give me some coaching advice for my game." },
      { role: "assistant", content: openingAdvice },
    );
  }
  return generateFollowup(opening, messages, userId, signal);
}

async function generateFollowup(
  opening: ChatMessage[], messages: FollowupMessage[], userId: number, signal: AbortSignal,
): Promise<string> {
  const history: ChatMessage[] = messages.map(({ role, text }) => ({
    role: role === "coach" ? "assistant" : "user", content: text,
  }));
  signal.throwIfAborted();
  return clean(await generate([...opening, ...history], { purpose: "coach_followup", userId, signal }));
}

export async function coachFollowup(
  params: ExplainParams,
  messages: FollowupMessage[],
  userId: number,
  lang: Language,
  aud: Audience,
  signal: AbortSignal,
): Promise<string> {
  signal.throwIfAborted();
  const question = messages.at(-1)!.text;
  const previous = messages.slice(0, -1);
  const earlierQuestions = previous.filter(({ role }) => role === "user").map(({ text }) => text);
  const facts = await followupCoaching(params, question, userId, lang, aud, earlierQuestions);
  const fallback = () => followupFallback(facts, lang);
  if (facts.named_moves.length && facts.named_moves.every((move) => !move.legal)) return fallback();

  const system = `${systemPrompt(aud, lang)}

Answer the player's newest question briefly, in the language and at the level specified above. Use only FACTS for all chess claims. Earlier messages are conversation context and may contain errors. If FACTS do not answer the question, say what you cannot see and do not guess. Keep the verdict for the originally played move. Named moves are checked in the position before the originally played move. If a named move is illegal, say so. When discussing a legal alternative, give the engine's assessment and its best reply when available.

FACTS:
${JSON.stringify(facts, null, 2)}`;
  const history: ChatMessage[] = previous.map(({ role, text }) => ({
    role: role === "coach" ? "assistant" : "user", content: text,
  }));
  const answer = await checkedAnswer(
    [{ role: "system", content: system }, ...history], question,
    params.classification, lang, facts.verdict, fallback,
    { purpose: "coach_followup", userId, signal, check: (text) => followupContradiction(text, params.classification, lang, facts) },
  );
  return answer.text;
}

export async function coachExplain(
  params: ExplainParams,
  userId: number,
  lang: Language,
  aud: Audience,
  opts: RunOpts = {},
): Promise<CoachAnswer> {
  const coaching = await explainRequestCoaching(params, userId, lang, aud);

  const input = {
    ...params,
    // Play doesn't send evaluations; the coach's own engine run fills them in.
    eval_before_cp: params.eval_before_cp ?? coaching.eval_before_cp,
    eval_after_cp: params.eval_after_cp ?? coaching.eval_after_cp,
  };
  const answer = await checkedAnswer(
    [{ role: "system", content: systemPrompt(aud, lang) }],
    explainMovePrompt(input, lang, aud, coaching.facts),
    params.classification, lang, String(coaching.facts.verdict ?? ""),
    () => fallbackText(coaching.facts, lang), { ...opts, userId },
  );
  return { ...answer, actions: coaching.actions };
}

/** A hint streams straight through: it names no move and passes no verdict,
 *  so there is nothing for it to contradict. */
export async function coachHint(
  fen: string,
  history: string[],
  userId: number,
  lang: Language,
  aud: Audience,
  onChunk: (t: string) => void | Promise<void>,
  opts: RunOpts = {},
): Promise<{ actions: CoachAction[] }> {
  const coaching = await hintCoaching(fen, userId, lang, aud);
  const sys = systemPrompt(aud, lang);
  const usr = hintPrompt(fen, aud, lang, history, coaching.facts);
  await chatStream(
    [{ role: "system", content: sys }, { role: "user", content: usr }],
    onChunk,
    { temperature: opts.temperature ?? 0.3, numPredict: opts.numPredict ?? 220, signal: opts.signal, purpose: "hint", userId },
  );
  return { actions: coaching.actions };
}
