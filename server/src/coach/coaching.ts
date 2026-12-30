import { Chess } from "chess.js";
import { cpToWinPct } from "../chess/classifier.js";
import { createAnalysisEngine } from "../chess/engine.js";
import { hasBackRankSignature } from "../chess/phases.js";
import type { Audience, Classification, Language } from "../types.js";
import { pieceNames, ruPlural, ukPlural, verdictPhrase } from "./locales.js";
import { sanToNatural } from "./moves.js";
import { evaluationStateNatural } from "./facts-utils.js";
import { mistakeKind, missedInTrainer, playerMemory, weakestPhase, type MistakeKind, type PlayerMemory } from "./memory.js";
import { moveMotifs, positionFeatures, type MoveMotifs, type PieceRef } from "./tactics.js";
import { startCoachSpan } from "./traces.js";
import { drawnBy, pieceInList, storyFacts, storyText, tellStory, type Story } from "./story.js";

// What turns the coach from a narrator into a coach. For the move being
// explained it works out, before the LLM sees anything:
//   - WHY it was good or bad (what it allows, hangs, wins, stops),
//   - the opponent's best answer to it,
//   - the better move and the other good ones, each with what it achieves,
//   - a rule of thumb for that kind of mistake,
//   - how it fits the player's recent games (and the opening trainer),
//   - a concrete next step on the platform (a Learn lesson, puzzles).
// For a hint it works out where to look without giving the move away.
//
// All of it is deterministic — chess.js, Stockfish and the database — and
// rendered in the player's language. The LLM phrases and connects it; it
// never has to work anything out, which is what keeps small models honest.

// ─── Engine ─────────────────────────────────────────────────────────────────

/** Scores use the engine's side-to-move perspective. */
export interface EngineLine { cp: number | null; mate: number | null; pv: string[] }
/** Top `n` lines in the given position. */
export type CoachEngine = (fen: string, n: number) => Promise<EngineLine[] | null>;
/** Several positions in one go. See `stockfishLinesBatch` for why this exists. */
export type CoachEngineBatch = (reqs: { fen: string; n: number }[]) => Promise<(EngineLine[] | null)[]>;

const COACH_DEPTH = 12;
const COACH_ENGINE_TIMEOUT_MS = 6000;

/**
 * Evaluate every requested position on ONE engine process.
 *
 * Spawning the bundled Stockfish costs ~250 ms of UCI handshake and a 76 MB
 * image before it searches anything. explainCoaching wants two positions (the
 * one before the move and the one after), and asking for them as two separate
 * calls meant two concurrent children per explained move — twelve engine
 * startups for a game review with six key moments.
 *
 * Measured, this is not about latency: the two spawns did overlap, so one
 * explainCoaching takes about as long either way (~340 ms vs ~356 ms here). It
 * halves what the coach costs while it runs — one process and one core instead
 * of two — which is what matters on the small boxes this project targets, where
 * those children also competed with the long-lived analysis engine.
 *
 * The timeout is the budget for the whole batch. On expiry the positions that
 * did finish are returned and the rest come back null — partial facts still
 * coach better than none.
 */
const stockfishLinesBatch: CoachEngineBatch = async (reqs) => {
  if (!reqs.length) return [];
  const engine = createAnalysisEngine();
  const out: (EngineLine[] | null)[] = reqs.map(() => null);
  let timer: NodeJS.Timeout | undefined;
  try {
    const run = (async () => {
      await engine.start();
      await engine.setOption("Threads", "1");
      await engine.setOption("Hash", "16");
      for (const [i, req] of reqs.entries()) {
        const r = await engine.evaluateMulti(req.fen, COACH_DEPTH, req.n);
        out[i] = r.candidates.map((c) => ({ cp: c.cp, mate: c.mate, pv: c.pv }));
      }
    })();
    const timeout = new Promise<void>((res) => { timer = setTimeout(res, COACH_ENGINE_TIMEOUT_MS); });
    await Promise.race([run, timeout]);
    return out;
  } catch {
    // No engine (no Stockfish binary, hosted engine down): coach from
    // chess.js alone rather than not at all.
    return out;
  } finally {
    clearTimeout(timer);
    engine.quit().catch(() => {});
  }
};

const stockfishLines: CoachEngine = async (fen, n) => (await stockfishLinesBatch([{ fen, n }]))[0] ?? null;

let coachEngine: CoachEngine = stockfishLines;
let coachEngineBatch: CoachEngineBatch = stockfishLinesBatch;

export async function evaluateCoachPositions(positions: Parameters<CoachEngineBatch>[0]) {
  if (!positions.length) return [];
  const finishTrace = startCoachSpan("execute_tool stockfish", 1, () => ({
    "gen_ai.operation.name": "execute_tool",
    "gen_ai.tool.name": "stockfish",
    "gen_ai.tool.call.arguments": JSON.stringify({ positions, depth: COACH_DEPTH, timeout_ms: COACH_ENGINE_TIMEOUT_MS }),
  }));
  try {
    const lines = await coachEngineBatch(positions);
    finishTrace?.({ "gen_ai.tool.call.result": JSON.stringify(lines) }, lines.every((line) => !line?.length));
    return lines;
  } catch (error) {
    finishTrace?.({}, true);
    throw error;
  }
}

/** Swap the engine — tests use a scripted one. Returns the previous one. */
export function setCoachEngine(e: CoachEngine): CoachEngine {
  const prev = coachEngine;
  coachEngine = e;
  // Keep the batch path on whatever was injected: a scripted engine has no
  // spawn cost to amortise, and a test must never reach a real Stockfish.
  coachEngineBatch = e === stockfishLines
    ? stockfishLinesBatch
    : async (reqs) => {
        const out: (EngineLine[] | null)[] = [];
        for (const r of reqs) out.push(await e(r.fen, r.n));
        return out;
      };
  return prev;
}

export function uciToSan(fen: string, uci: string): string | null {
  try {
    const c = new Chess(fen);
    return c.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci.slice(4) || undefined }).san;
  } catch {
    return null;
  }
}

function uciLineToSan(fen: string, pv: string[]): string[] {
  const out: string[] = [];
  const c = new Chess(fen);
  for (const uci of pv) {
    try {
      out.push(c.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci.slice(4) || undefined }).san);
    } catch {
      break;
    }
  }
  return out;
}

/** What a move captured and where, or null when it captured nothing. */
function capture(move: { fen: string; san: string } | null | undefined): PieceRef | null {
  if (!move) return null;
  try {
    const m = new Chess(move.fen).move(move.san, { strict: false });
    return m.captured ? { type: m.captured, square: m.to } : null;
  } catch {
    return null;
  }
}

/** An engine line (UCI) in words, stopping at the first move that won't play.
 *  `label(ply)` names whose move each ply is. Without it a line of alternating
 *  moves reads as if one side had played them all: the coach handed the model
 *  "the opponent's best answer: ..., short castles, the knight from g8 to e7"
 *  for a line whose castling was the player's own move, and the model — doing
 *  nothing wrong — told the player their opponent had castled. */
export function naturalLine(fen: string, pv: string[], max: number, lang: Language, aud: Audience, label?: (ply: number) => string): string[] {
  const out: string[] = [];
  let pos = fen;
  for (const uci of pv.slice(0, max)) {
    const san = uciToSan(pos, uci);
    if (!san) break;
    const phrase = sanToNatural(san, pos, lang, aud);
    out.push(label ? `${label(out.length)} — ${phrase}` : phrase);
    const c = new Chess(pos);
    c.move(san);
    pos = c.fen();
  }
  return out;
}

export function cpForMover(line: EngineLine): number {
  return line.mate != null ? (line.mate > 0 ? 10000 : -10000) : (line.cp ?? 0);
}

// ─── Phrases ────────────────────────────────────────────────────────────────

interface Phrases {
  on: string;
  allowsMate: (m: string) => string;
  hangs: (p: string) => string;
  opponentReply: (m: string) => string;
  /** No concrete loss to point at — see the `why` block in explainCoaching. */
  nothingConcrete: string;
  /** A missed chance: the move was safe, the better one won something. */
  missedChance: string;
  /** How to name whose move each ply of an engine line is. */
  side: { you: string; opponent: string; white: string; black: string };
  reasons: {
    mate: string; stopsMate: string; threatensMate: string; check: string; castles: string; develops: string;
    wins: (p: string) => string; trades: (p: string) => string; fork: (ps: string) => string; saves: (p: string) => string; threatens: (p: string) => string;
  };
  quiet: string;
  takeaway: Record<MistakeKind | "positional", string>;
  kind: Record<MistakeKind, string>;
  pattern: (n: number, total: number, label: string) => string;
  weakPhase: (weak: string, wa: number, best: string, ba: number) => string;
  phase: Record<"opening" | "middlegame" | "endgame", string>;
  greatFinds: (n: number) => string;
  trainer: (n: number, m: string) => string;
  hint: {
    mateAvailable: string; mateThreat: string; inCheck: string;
    ourHanging: (ps: string) => string; theirHanging: (ps: string) => string;
    undeveloped: (ps: string) => string; notCastled: string; topIdea: (r: string) => string;
  };
}

const PHRASES: Record<Language, Phrases> = {
  en: {
    on: "on",
    allowsMate: (m) => `This move lets the opponent checkmate at once: ${m}.`,
    hangs: (p) => `Left unprotected after this move: ${p}. The opponent can win material.`,
    opponentReply: (m) => `The opponent's best answer and what follows: ${m}.`,
    nothingConcrete: "This move gives nothing away and allows no checkmate — it is simply weaker than the best move.",
    missedChance: "What matters here is not what this move did but what it missed: the better move below wins something.",
    side: { you: "you", opponent: "the opponent", white: "White", black: "Black" },
    reasons: {
      mate: "it is checkmate", stopsMate: "it stops the checkmate threat", threatensMate: "it threatens checkmate",
      check: "it gives check", castles: "it brings the king to safety", develops: "it develops a piece",
      wins: (p) => `it wins material (${p})`, fork: (ps) => `it attacks two pieces at once (${ps})`,
      trades: (p) => `it is a trade — the opponent takes back (${p})`,
      saves: (p) => `it rescues a threatened piece (${p})`, threatens: (p) => `it attacks a loose piece (${p})`,
    },
    quiet: "a quiet move that improves the position",
    takeaway: {
      allowed_mate: "Before every move, look at every check the opponent could give next, especially on the squares around your king.",
      hung_piece: "Before you let go of a piece, ask: after this move, what can the opponent capture, and is it defended?",
      missed_mate: "When the enemy king is short of squares, look at every check first: there may be mate.",
      missed_win: "When you are winning, look for the forcing move first: checks, captures, threats.",
      missed_tactic: "Look for pieces that are loose or can be attacked twice at once. That is where tactics hide.",
      positional: "Compare your move with the better one: what does each do for your pieces and your king?",
    },
    kind: {
      allowed_mate: "allowing a quick checkmate", hung_piece: "leaving a piece unprotected", missed_mate: "missing a checkmate",
      missed_win: "missing a win", missed_tactic: "missing a tactic",
    },
    pattern: (n, t, l) => `A pattern from your recent games (${n} of your last ${t}): ${l}.`,
    weakPhase: (w, _wa, b) => `Your weakest phase lately: ${w} — you play ${b} better.`,
    phase: { opening: "the opening", middlegame: "the middlegame", endgame: "the endgame" },
    greatFinds: (n) => `Your recent games have ${n} great or brilliant moves.`,
    trainer: (n, m) => `This exact position is in your opening trainer (missed ${n}×); the right move there is ${m}.`,
    hint: {
      mateAvailable: "There is a checkmate for you in this position.",
      mateThreat: "The opponent threatens checkmate on the next move.",
      inCheck: "Your king is in check.",
      ourHanging: (ps) => `Under attack and not safe: ${ps}.`,
      theirHanging: (ps) => `The opponent has a poorly defended piece: ${ps}.`,
      undeveloped: (ps) => `Still at home: ${ps}. Development comes first.`,
      notCastled: "Your king has not castled yet.",
      topIdea: (r) => `What the engine's best move does: ${r}.`,
    },
  },
  ar: {
    on: "على",
    allowsMate: (m) => `تسمح هذه النقلة للخصم بتنفيذ كش مات فورًا: ${m}.`,
    hangs: (p) => `قطع بقيت دون حماية بعد هذه النقلة: ${p}. يستطيع الخصم كسب قطع.`,
    opponentReply: (m) => `أفضل رد للخصم وما يليه: ${m}.`,
    nothingConcrete: "لا تخسر هذه النقلة قطعًا ولا تسمح بكش مات؛ لكنها أضعف من أفضل نقلة.",
    missedChance: "المهم هنا ما فوّتته النقلة: النقلة الأفضل أدناه تحقق مكسبًا.",
    side: { you: "أنت", opponent: "الخصم", white: "الأبيض", black: "الأسود" },
    reasons: {
      mate: "إنها كش مات", stopsMate: "توقف تهديد كش مات", threatensMate: "تهدد بكش مات",
      check: "تهدد الملك بكش", castles: "تنقل الملك إلى الأمان", develops: "تطور قطعة",
      wins: (p) => `تكسب قطعًا (${p})`, fork: (ps) => `تهاجم قطعتين في وقت واحد (${ps})`,
      trades: (p) => `تبادل للقطع — يسترد الخصم القطعة (${p})`,
      saves: (p) => `تنقذ قطعة مهددة (${p})`, threatens: (p) => `تهاجم قطعة غير محمية (${p})`,
    },
    quiet: "نقلة هادئة تحسن الوضعية",
    takeaway: {
      allowed_mate: "قبل كل نقلة، ابحث عن كل كش يمكن أن يوجهه الخصم، خاصة حول ملكك.",
      hung_piece: "قبل أن تترك القطعة، اسأل نفسك: ماذا يمكن للخصم أن يأخذ بعد هذه النقلة؟ وهل هو محمي؟",
      missed_mate: "عندما تضيق المربعات المتاحة لملك الخصم، افحص كل كش أولًا؛ قد تجد كش مات.",
      missed_win: "عندما تكون متفوقًا، ابحث عن النقلات الإجبارية أولًا: الكش والأخذ والتهديدات.",
      missed_tactic: "ابحث عن القطع غير المحمية أو التي يمكن مهاجمتها معًا؛ هنا تختبئ التكتيكات.",
      positional: "قارن نقلتك بالنقلة الأفضل: ماذا تفعل كل منهما لقطعك وملكك؟",
    },
    kind: {
      allowed_mate: "السماح بكش مات سريع", hung_piece: "ترك قطعة دون حماية", missed_mate: "تفويت كش مات",
      missed_win: "تفويت فوز", missed_tactic: "تفويت تكتيك",
    },
    pattern: (n, t, l) => `نمط في مبارياتك الأخيرة (${n} من آخر ${t}): ${l}.`,
    weakPhase: (w, _wa, b) => `أضعف مرحلة لديك مؤخرًا: ${w} — تلعب ${b} بصورة أفضل.`,
    phase: { opening: "الافتتاحية", middlegame: "وسط اللعب", endgame: "نهاية اللعب" },
    greatFinds: (n) => `في مبارياتك الأخيرة ${n} نقلة رائعة أو عبقرية.`,
    trainer: (n, m) => `هذه الوضعية موجودة في مدرب الافتتاحيات لديك (أخطأت فيها ${n} مرة)؛ النقلة الصحيحة هي ${m}.`,
    hint: {
      mateAvailable: "لديك فرصة كش مات في هذه الوضعية.",
      mateThreat: "يهدد الخصم بكش مات في النقلة التالية.",
      inCheck: "ملكك في وضع كش.",
      ourHanging: (ps) => `قطع مهددة وغير آمنة: ${ps}.`,
      theirHanging: (ps) => `لدى الخصم قطعة ضعيفة الحماية: ${ps}.`,
      undeveloped: (ps) => `قطع لا تزال في مكانها الابتدائي: ${ps}. طوّر القطع أولًا.`,
      notCastled: "لم يقم ملكك بالتبييت بعد.",
      topIdea: (r) => `ما تحققه أفضل نقلة للمحرك: ${r}.`,
    },
  },

  fa: {
    on: "در",
    allowsMate: (m) => `این حرکت به حریف اجازه می‌دهد فوراً مات کند: ${m}.`,
    hangs: (p) => `بعد از این حرکت بی‌دفاع ماند: ${p}. حریف می‌تواند مهره ببرد.`,
    opponentReply: (m) => `بهترین پاسخ حریف و ادامه‌اش: ${m}.`,
    nothingConcrete: "این حرکت چیزی از دست نمی‌دهد و اجازهٔ مات هم نمی‌دهد — فقط از بهترین حرکت ضعیف‌تر است.",
    missedChance: "مهم اینجا کاری نیست که این حرکت کرد، بلکه چیزی است که از دست داد: حرکت بهتر پایین چیزی می‌برد.",
    side: { you: "تو", opponent: "حریف", white: "سفید", black: "سیاه" },
    reasons: {
      mate: "این مات است", stopsMate: "تهدید مات را دفع می‌کند", threatensMate: "تهدید به مات می‌کند",
      check: "کیش می‌دهد", castles: "شاه را به جای امن می‌برد", develops: "یک مهره را گسترش می‌دهد",
      wins: (p) => `مهره می‌برد (${p})`, fork: (ps) => `هم‌زمان به دو مهره حمله می‌کند (${ps})`,
      trades: (p) => `یک تعویض است — حریف مهره را پس می‌گیرد (${p})`,
      saves: (p) => `مهرهٔ در خطر را نجات می‌دهد (${p})`, threatens: (p) => `به مهره‌ای که خوب دفاع نشده حمله می‌کند (${p})`,
    },
    quiet: "حرکتی آرام که موقعیت را بهتر می‌کند",
    takeaway: {
      allowed_mate: "قبل از هر حرکت، همهٔ کیش‌هایی را که حریف بعد از آن می‌تواند بدهد بررسی کن، مخصوصاً روی خانه‌های اطراف شاهت.",
      hung_piece: "قبل از اینکه مهره را رها کنی، از خودت بپرس: بعد از این حرکت حریف چه چیزی را می‌تواند بگیرد و آیا از آن دفاع شده؟",
      missed_mate: "وقتی شاه حریف خانهٔ کمی دارد، اول همهٔ کیش‌ها را بررسی کن: شاید مات باشد.",
      missed_win: "وقتی در حال بردن هستی، اول دنبال حرکت اجباری بگرد: کیش، گرفتن، تهدید.",
      missed_tactic: "دنبال مهره‌هایی بگرد که بی‌دفاع‌اند یا می‌شود هم‌زمان دو بار به آن‌ها حمله کرد. تاکتیک همان‌جا پنهان است.",
      positional: "حرکتت را با حرکت بهتر مقایسه کن: هر کدام برای مهره‌ها و شاهت چه می‌کند؟",
    },
    kind: {
      allowed_mate: "اجازه دادن به مات سریع", hung_piece: "بی‌دفاع گذاشتن مهره", missed_mate: "از دست دادن مات",
      missed_win: "از دست دادن برد", missed_tactic: "ندیدن تاکتیک",
    },
    pattern: (n, t, l) => `الگویی از بازی‌های اخیرت (${n} از ${t} بازی آخر): ${l}.`,
    weakPhase: (w, _wa, b) => `ضعیف‌ترین مرحلهٔ بازی‌ات در این اواخر: ${w} — ${b} را بهتر بازی می‌کنی.`,
    phase: { opening: "گشایش", middlegame: "وسط بازی", endgame: "آخر بازی" },
    greatFinds: (n) => `در بازی‌های اخیرت ${n} حرکت عالی یا درخشان داشته‌ای.`,
    trainer: (n, m) => `همین موقعیت در تمرین‌دهندهٔ گشایش تو هست (${n} بار اشتباه)؛ حرکت درست آنجا ${m} است.`,
    hint: {
      mateAvailable: "در این موقعیت برای تو یک مات وجود دارد.",
      mateThreat: "حریف تهدید می‌کند در حرکت بعد مات کند.",
      inCheck: "شاه تو کیش است.",
      ourHanging: (ps) => `زیر حمله و ناامن: ${ps}.`,
      theirHanging: (ps) => `حریف مهره‌ای دارد که خوب دفاع نشده: ${ps}.`,
      undeveloped: (ps) => `هنوز در خانهٔ اول: ${ps}. اول گسترش مهره‌ها.`,
      notCastled: "شاه تو هنوز قلعه نرفته است.",
      topIdea: (r) => `کاری که بهترین حرکت موتور انجام می‌دهد: ${r}.`,
    },
  },
  bg: {
    on: "на",
    allowsMate: (m) => `След този ход противникът дава мат веднага: ${m}.`,
    hangs: (p) => `Остава без защита след хода: ${p}. Противникът може да спечели материал.`,
    opponentReply: (m) => `Най-силният отговор на противника и продължението: ${m}.`,
    nothingConcrete: "Този ход не подарява нищо и не допуска мат — той просто е по-слаб от най-добрия.",
    missedChance: "Важното тук не е какво направи ходът, а какво пропусна: по-добрият ход по-долу печели нещо.",
    side: { you: "ти", opponent: "противникът", white: "белите", black: "черните" },
    reasons: {
      mate: "това е мат", stopsMate: "спира заплахата от мат", threatensMate: "заплашва мат",
      check: "дава шах", castles: "скрива царя на сигурно", develops: "развива фигура",
      wins: (p) => `печели материал (${p})`, fork: (ps) => `напада две фигури едновременно (${ps})`,
      trades: (p) => `това е размяна — противникът взема обратно (${p})`,
      saves: (p) => `спасява застрашена фигура (${p})`, threatens: (p) => `напада слабо защитена фигура (${p})`,
    },
    quiet: "тих ход, който подобрява позицията",
    takeaway: {
      allowed_mate: "Преди всеки ход провери всички шахове, които противникът може да даде след него, особено по полетата около царя ти.",
      hung_piece: "Преди да пуснеш фигурата, питай се: какво може да вземе противникът след този ход и защитено ли е?",
      missed_mate: "Когато противниковият цар е притиснат, провери първо всички шахове: може да има мат.",
      missed_win: "Когато печелиш, търси първо форсиращия ход: шахове, взимания, заплахи.",
      missed_tactic: "Търси незащитени фигури и такива, които могат да бъдат нападнати двойно. Там се крият тактиките.",
      positional: "Сравни хода си с по-добрия: какво прави всеки от тях за фигурите и царя ти?",
    },
    kind: {
      allowed_mate: "допуснат бърз мат", hung_piece: "оставена без защита фигура", missed_mate: "пропуснат мат",
      missed_win: "пропусната победа", missed_tactic: "пропусната тактика",
    },
    pattern: (n, t, l) => `Навик от последните ти партии (${n} от последните ${t}): ${l}.`,
    weakPhase: (w, _wa, b) => `Най-слабата ти фаза напоследък: ${w} — ${b} ти се получава по-добре.`,
    phase: { opening: "дебютът", middlegame: "мителшпилът", endgame: "ендшпилът" },
    greatFinds: (n) => `В последните ти партии има ${n} страхотни или брилянтни хода.`,
    trainer: (n, m) => `Тази позиция е в тренажора ти за дебюти (пропусната ${n} пъти); верният ход там е ${m}.`,
    hint: {
      mateAvailable: "В тази позиция имаш мат.",
      mateThreat: "Противникът заплашва мат със следващия ход.",
      inCheck: "Царят ти е в шах.",
      ourHanging: (ps) => `Под удар и без достатъчна защита: ${ps}.`,
      theirHanging: (ps) => `Противникът има слабо защитена фигура: ${ps}.`,
      undeveloped: (ps) => `Още неразвити: ${ps}. Развитието е първо.`,
      notCastled: "Царят ти още не е направил рокада.",
      topIdea: (r) => `Какво прави най-добрият ход според двигателя: ${r}.`,
    },
  },
  es: {
    on: "en",
    allowsMate: (m) => `Esta jugada permite al rival dar mate de inmediato: ${m}.`,
    hangs: (p) => `Queda sin protección tras esta jugada: ${p}. El rival puede ganar material.`,
    opponentReply: (m) => `La mejor respuesta del rival y la continuación: ${m}.`,
    nothingConcrete: "Esta jugada no regala nada ni permite mate: simplemente es más débil que la mejor.",
    missedChance: "Lo importante aquí no es lo que hizo esta jugada, sino lo que se perdió: la jugada mejor de abajo gana algo.",
    side: { you: "tú", opponent: "el rival", white: "las blancas", black: "las negras" },
    reasons: {
      mate: "es jaque mate", stopsMate: "detiene la amenaza de mate", threatensMate: "amenaza mate",
      check: "da jaque", castles: "pone al rey a salvo", develops: "desarrolla una pieza",
      wins: (p) => `gana material (${p})`, fork: (ps) => `ataca dos piezas a la vez (${ps})`,
      trades: (p) => `es un cambio: el rival recaptura (${p})`,
      saves: (p) => `salva una pieza amenazada (${p})`, threatens: (p) => `ataca una pieza mal defendida (${p})`,
    },
    quiet: "una jugada tranquila que mejora la posición",
    takeaway: {
      allowed_mate: "Antes de cada jugada, revisa todos los jaques que el rival podría dar después, sobre todo en las casillas junto a tu rey.",
      hung_piece: "Antes de soltar la pieza, pregúntate: tras esta jugada, ¿qué puede capturar el rival y está defendido?",
      missed_mate: "Cuando al rey rival le faltan casillas, revisa primero todos los jaques: puede haber mate.",
      missed_win: "Cuando vas ganando, busca primero la jugada forzante: jaques, capturas, amenazas.",
      missed_tactic: "Busca piezas sueltas o que se puedan atacar dos a la vez: ahí se esconden las tácticas.",
      positional: "Compara tu jugada con la mejor: ¿qué hace cada una por tus piezas y tu rey?",
    },
    kind: {
      allowed_mate: "permitir un mate rápido", hung_piece: "dejar una pieza sin protección", missed_mate: "no ver un mate",
      missed_win: "dejar escapar una victoria", missed_tactic: "no ver una táctica",
    },
    pattern: (n, t, l) => `Un patrón de tus partidas recientes (${n} de las últimas ${t}): ${l}.`,
    weakPhase: (w, _wa, b) => `Tu fase más débil últimamente: ${w}; ${b} te sale mejor.`,
    phase: { opening: "la apertura", middlegame: "el medio juego", endgame: "el final" },
    greatFinds: (n) => `En tus partidas recientes hay ${n} jugadas geniales o brillantes.`,
    trainer: (n, m) => `Esta posición está en tu entrenador de aperturas (fallada ${n} veces); la jugada correcta es ${m}.`,
    hint: {
      mateAvailable: "En esta posición tienes mate.",
      mateThreat: "El rival amenaza mate en la próxima jugada.",
      inCheck: "Tu rey está en jaque.",
      ourHanging: (ps) => `Atacadas y sin protección suficiente: ${ps}.`,
      theirHanging: (ps) => `El rival tiene una pieza mal defendida: ${ps}.`,
      undeveloped: (ps) => `Todavía sin desarrollar: ${ps}. El desarrollo va primero.`,
      notCastled: "Tu rey todavía no se ha enrocado.",
      topIdea: (r) => `Lo que consigue la mejor jugada según el motor: ${r}.`,
    },
  },
  de: {
    on: "auf",
    allowsMate: (m) => `Nach diesem Zug kann der Gegner sofort mattsetzen: ${m}.`,
    hangs: (p) => `Nach diesem Zug ungedeckt: ${p}. Der Gegner kann Material gewinnen.`,
    opponentReply: (m) => `Die beste Antwort des Gegners und die Fortsetzung: ${m}.`,
    nothingConcrete: "Dieser Zug verschenkt nichts und erlaubt kein Matt — er ist einfach schwächer als der beste Zug.",
    missedChance: "Wichtig ist hier nicht, was dieser Zug getan hat, sondern was er verpasst hat: Der bessere Zug unten gewinnt etwas.",
    side: { you: "du", opponent: "der Gegner", white: "Weiß", black: "Schwarz" },
    reasons: {
      mate: "das ist Matt", stopsMate: "er verhindert die Mattdrohung", threatensMate: "er droht Matt",
      check: "er gibt Schach", castles: "er bringt den König in Sicherheit", develops: "er entwickelt eine Figur",
      wins: (p) => `er gewinnt Material (${p})`, fork: (ps) => `er greift zwei Figuren gleichzeitig an (${ps})`,
      trades: (p) => `das ist ein Abtausch — der Gegner schlägt zurück (${p})`,
      saves: (p) => `er rettet eine bedrohte Figur (${p})`, threatens: (p) => `er greift eine schlecht gedeckte Figur an (${p})`,
    },
    quiet: "ein ruhiger Zug, der die Stellung verbessert",
    takeaway: {
      allowed_mate: "Prüfe vor jedem Zug alle Schachgebote, die der Gegner danach geben könnte, vor allem auf den Feldern um deinen König.",
      hung_piece: "Bevor du die Figur loslässt, frag dich: Was kann der Gegner nach diesem Zug schlagen, und ist es gedeckt?",
      missed_mate: "Wenn der gegnerische König wenig Felder hat, prüfe zuerst alle Schachgebote: Vielleicht ist es Matt.",
      missed_win: "Wenn du auf Gewinn stehst, such zuerst den forcierenden Zug: Schachs, Schlagzüge, Drohungen.",
      missed_tactic: "Such nach losen Figuren und nach Figuren, die man doppelt angreifen kann. Dort verstecken sich Taktiken.",
      positional: "Vergleich deinen Zug mit dem besseren: Was bewirkt jeder für deine Figuren und deinen König?",
    },
    kind: {
      allowed_mate: "schnelles Matt zugelassen", hung_piece: "Figur ungedeckt gelassen", missed_mate: "Matt übersehen",
      missed_win: "Gewinn verpasst", missed_tactic: "Taktik übersehen",
    },
    pattern: (n, t, l) => `Ein Muster aus deinen letzten Partien (${n} von ${t}): ${l}.`,
    weakPhase: (w, _wa, b) => `Deine schwächste Phase zuletzt: ${w} — ${b} gelingt dir besser.`,
    phase: { opening: "Eröffnung", middlegame: "Mittelspiel", endgame: "Endspiel" },
    greatFinds: (n) => `In deinen letzten Partien stehen ${n} großartige oder brillante Züge.`,
    trainer: (n, m) => `Diese Stellung steht in deinem Eröffnungstrainer (${n}× verpasst); richtig ist dort ${m}.`,
    hint: {
      mateAvailable: "In dieser Stellung hast du ein Matt.",
      mateThreat: "Der Gegner droht im nächsten Zug Matt.",
      inCheck: "Dein König steht im Schach.",
      ourHanging: (ps) => `Angegriffen und nicht ausreichend gedeckt: ${ps}.`,
      theirHanging: (ps) => `Der Gegner hat eine schlecht gedeckte Figur: ${ps}.`,
      undeveloped: (ps) => `Noch nicht entwickelt: ${ps}. Entwicklung geht vor.`,
      notCastled: "Dein König hat noch nicht rochiert.",
      topIdea: (r) => `Was der beste Zug der Engine bewirkt: ${r}.`,
    },
  },
  ru: {
    on: "на",
    allowsMate: (m) => `После этого хода соперник сразу ставит мат: ${m}.`,
    hangs: (p) => `После этого хода без защиты остаётся: ${p}. Соперник может выиграть материал.`,
    opponentReply: (m) => `Лучший ответ соперника и продолжение: ${m}.`,
    nothingConcrete: "Этот ход ничего не отдаёт и не допускает мата — он просто слабее лучшего.",
    missedChance: "Здесь важно не то, что сделал этот ход, а то, что он упустил: лучший ход ниже что-то выигрывает.",
    side: { you: "ты", opponent: "соперник", white: "белые", black: "чёрные" },
    reasons: {
      mate: "это мат", stopsMate: "он отражает угрозу мата", threatensMate: "он угрожает матом",
      check: "он объявляет шах", castles: "он уводит короля в безопасность", develops: "он развивает фигуру",
      wins: (p) => `он выигрывает материал (${p})`, fork: (ps) => `он нападает сразу на две фигуры (${ps})`,
      trades: (p) => `это размен — соперник берёт обратно (${p})`,
      saves: (p) => `он спасает фигуру под ударом (${p})`, threatens: (p) => `он нападает на плохо защищённую фигуру (${p})`,
    },
    quiet: "спокойный ход, улучшающий позицию",
    takeaway: {
      allowed_mate: "Перед каждым ходом проверь все шахи, которые соперник сможет дать после него, особенно на полях вокруг твоего короля.",
      hung_piece: "Прежде чем отпустить фигуру, спроси себя: что соперник сможет взять после этого хода и защищено ли это?",
      missed_mate: "Когда у короля соперника мало полей, сначала проверь все шахи: может быть мат.",
      missed_win: "Когда у тебя выигрыш, сначала ищи форсированный ход: шахи, взятия, угрозы.",
      missed_tactic: "Ищи незащищённые фигуры и те, что можно атаковать сразу дважды: там прячется тактика.",
      positional: "Сравни свой ход с лучшим: что каждый из них даёт твоим фигурам и королю?",
    },
    kind: {
      allowed_mate: "допущен быстрый мат", hung_piece: "фигура оставлена без защиты", missed_mate: "пропущен мат",
      missed_win: "упущен выигрыш", missed_tactic: "пропущена тактика",
    },
    pattern: (n, t, l) => `Закономерность из твоих последних партий (${n} из ${t}): ${l}.`,
    weakPhase: (w, _wa, b) => `Самая слабая фаза в последнее время: ${w} — ${b} получается лучше.`,
    phase: { opening: "дебют", middlegame: "миттельшпиль", endgame: "эндшпиль" },
    greatFinds: (n) => `В твоих последних партиях ${n} ${ruPlural(n, "отличный или блестящий ход", "отличных или блестящих хода", "отличных или блестящих ходов")}.`,
    trainer: (n, m) => `Эта позиция есть в твоём тренажёре дебютов (ошибок: ${n}); правильный ход там — ${m}.`,
    hint: {
      mateAvailable: "В этой позиции у тебя есть мат.",
      mateThreat: "Соперник угрожает матом следующим ходом.",
      inCheck: "Твоему королю объявлен шах.",
      ourHanging: (ps) => `Под ударом и без достаточной защиты: ${ps}.`,
      theirHanging: (ps) => `У соперника плохо защищённая фигура: ${ps}.`,
      undeveloped: (ps) => `Ещё не развиты: ${ps}. Сначала развитие.`,
      notCastled: "Твой король ещё не рокировался.",
      topIdea: (r) => `Что даёт лучший ход по мнению движка: ${r}.`,
    },
  },
  fr: {
    on: "en",
    allowsMate: (m) => `Ce coup permet à l'adversaire de mater tout de suite : ${m}.`,
    hangs: (p) => `Sans protection après ce coup : ${p}. L'adversaire peut gagner du matériel.`,
    opponentReply: (m) => `La meilleure réponse de l'adversaire et la suite : ${m}.`,
    nothingConcrete: "Ce coup ne donne rien et ne permet aucun mat : il est simplement moins bon que le meilleur coup.",
    missedChance: "L'important ici n'est pas ce que ce coup a fait, mais ce qu'il a manqué : le meilleur coup ci-dessous gagne quelque chose.",
    side: { you: "vous", opponent: "l'adversaire", white: "les Blancs", black: "les Noirs" },
    reasons: {
      mate: "c'est échec et mat", stopsMate: "il pare la menace de mat", threatensMate: "il menace mat",
      check: "il donne échec", castles: "il met le roi à l'abri", develops: "il développe une pièce",
      wins: (p) => `il gagne du matériel (${p})`, fork: (ps) => `il attaque deux pièces à la fois (${ps})`,
      trades: (p) => `c'est un échange : l'adversaire reprend (${p})`,
      saves: (p) => `il sauve une pièce menacée (${p})`, threatens: (p) => `il attaque une pièce mal défendue (${p})`,
    },
    quiet: "un coup tranquille qui améliore la position",
    takeaway: {
      allowed_mate: "Avant chaque coup, regardez tous les échecs que l'adversaire pourrait donner ensuite, surtout sur les cases autour de votre roi.",
      hung_piece: "Avant de lâcher la pièce, demandez-vous : après ce coup, que peut prendre l'adversaire, et est-ce défendu ?",
      missed_mate: "Quand le roi adverse manque de cases, regardez d'abord tous les échecs : il y a peut-être mat.",
      missed_win: "Quand vous êtes en train de gagner, cherchez d'abord le coup forçant : échecs, prises, menaces.",
      missed_tactic: "Cherchez les pièces non défendues ou attaquables deux fois à la fois : c'est là que se cachent les tactiques.",
      positional: "Comparez votre coup avec le meilleur : qu'apporte chacun à vos pièces et à votre roi ?",
    },
    kind: {
      allowed_mate: "laisser un mat rapide", hung_piece: "laisser une pièce sans protection", missed_mate: "manquer un mat",
      missed_win: "laisser filer un gain", missed_tactic: "manquer une tactique",
    },
    pattern: (n, t, l) => `Une habitude dans vos parties récentes (${n} des ${t} dernières) : ${l}.`,
    weakPhase: (w, _wa, b) => `Votre phase la plus faible ces derniers temps : ${w} — ${b} vous réussit mieux.`,
    phase: { opening: "l'ouverture", middlegame: "le milieu de partie", endgame: "la finale" },
    greatFinds: (n) => `Vos parties récentes comptent ${n} très bons coups ou coups brillants.`,
    trainer: (n, m) => `Cette position est dans votre entraîneur d'ouvertures (manquée ${n} fois) ; le bon coup y est : ${m}.`,
    hint: {
      mateAvailable: "Il y a un mat pour vous dans cette position.",
      mateThreat: "L'adversaire menace mat au prochain coup.",
      inCheck: "Votre roi est en échec.",
      ourHanging: (ps) => `Attaqué et pas assez défendu : ${ps}.`,
      theirHanging: (ps) => `L'adversaire a une pièce mal défendue : ${ps}.`,
      undeveloped: (ps) => `Encore sur leur case de départ : ${ps}. Le développement d'abord.`,
      notCastled: "Votre roi n'a pas encore roqué.",
      topIdea: (r) => `Ce que fait le meilleur coup du moteur : ${r}.`,
    },
  },
  uk: {
    on: "на",
    allowsMate: (m) => `Після цього ходу суперник одразу ставить мат: ${m}.`,
    hangs: (p) => `Після цього ходу без захисту залишається: ${p}. Суперник може виграти матеріал.`,
    opponentReply: (m) => `Найкраща відповідь суперника й продовження: ${m}.`,
    nothingConcrete: "Цей хід нічого не віддає й не допускає мату — він просто слабший за найкращий.",
    missedChance: "Тут важливо не те, що зробив цей хід, а те, що він пропустив: кращий хід нижче щось виграє.",
    side: { you: "ти", opponent: "суперник", white: "білі", black: "чорні" },
    reasons: {
      mate: "це мат", stopsMate: "він відбиває загрозу мату", threatensMate: "він загрожує матом",
      check: "він оголошує шах", castles: "він ховає короля в безпечне місце", develops: "він розвиває фігуру",
      wins: (p) => `він виграє матеріал (${p})`, fork: (ps) => `він нападає одразу на дві фігури (${ps})`,
      trades: (p) => `це розмін — суперник забирає назад (${p})`,
      saves: (p) => `він рятує фігуру під ударом (${p})`, threatens: (p) => `він нападає на слабко захищену фігуру (${p})`,
    },
    quiet: "спокійний хід, що покращує позицію",
    takeaway: {
      allowed_mate: "Перед кожним ходом перевір усі шахи, які суперник зможе дати після нього, особливо на полях навколо твого короля.",
      hung_piece: "Перш ніж відпустити фігуру, запитай себе: що суперник зможе забрати після цього ходу й чи захищено це?",
      missed_mate: "Коли у короля суперника мало полів, спершу перевір усі шахи: можливо, тут є мат.",
      missed_win: "Коли у тебе виграшна позиція, спершу шукай форсований хід: шахи, взяття, загрози.",
      missed_tactic: "Шукай незахищені фігури й ті, на які можна напасти одразу двічі: саме там ховається тактика.",
      positional: "Порівняй свій хід із кращим: що кожен із них дає твоїм фігурам і королю?",
    },
    kind: {
      allowed_mate: "допущено швидкий мат", hung_piece: "фігуру залишено без захисту", missed_mate: "пропущено мат",
      missed_win: "упущено виграш", missed_tactic: "пропущено тактику",
    },
    pattern: (n, t, l) => `Закономірність із твоїх останніх партій (${n} із ${t}): ${l}.`,
    weakPhase: (w, _wa, b) => `Найслабша фаза останнім часом: ${w} — ${b} виходить краще.`,
    phase: { opening: "дебют", middlegame: "мітельшпіль", endgame: "ендшпіль" },
    greatFinds: (n) => `У твоїх останніх партіях ${n} ${ukPlural(n, "чудовий або блискучий хід", "чудові або блискучі ходи", "чудових або блискучих ходів")}.`,
    trainer: (n, m) => `Ця позиція є у твоєму тренажері дебютів (помилок: ${n}); правильний хід там — ${m}.`,
    hint: {
      mateAvailable: "У цій позиції ти можеш поставити мат.",
      mateThreat: "Суперник загрожує матом наступним ходом.",
      inCheck: "Твоєму королю оголошено шах.",
      ourHanging: (ps) => `Під ударом і без достатнього захисту: ${ps}.`,
      theirHanging: (ps) => `У суперника є слабко захищена фігура: ${ps}.`,
      undeveloped: (ps) => `Ще не розвинені: ${ps}. Спершу розвиток.`,
      notCastled: "Твій король ще не зробив рокіровку.",
      topIdea: (r) => `Що дає найкращий хід на думку рушія: ${r}.`,
    },
  },
};

export const phrases = (lang: Language): Phrases => PHRASES[lang] ?? PHRASES.en;

function pieceLabel(p: PieceRef, lang: Language, audience: Audience): string {
  return `${pieceNames(lang, audience)[p.type.toUpperCase()]} ${phrases(lang).on} ${p.square}`;
}
const pieceList = (ps: PieceRef[], lang: Language, aud: Audience) => ps.map((p) => pieceLabel(p, lang, aud)).join(", ");

/** What a move achieves, most important first. Empty for a plain quiet move. */
export function moveReasons(m: MoveMotifs, lang: Language, aud: Audience): string[] {
  const r = phrases(lang).reasons;
  const out: string[] = [];
  if (m.mate) return [r.mate];
  if (m.stopsMate) out.push(r.stopsMate);
  if (m.fork.length) out.push(r.fork(pieceList(m.fork, lang, aud)));
  if (m.captured) {
    // Only an unpaid-for capture wins material. A trade is said to be a trade,
    // and a capture that loses material is no reason the move is good at all —
    // the engine's evaluation already covers that.
    const net = m.captureNet ?? 0;
    if (net > 0) out.push(r.wins(pieceLabel(m.captured, lang, aud)));
    else if (net === 0) out.push(r.trades(pieceLabel(m.captured, lang, aud)));
  }
  if (m.threatensMate) out.push(r.threatensMate);
  if (m.saves.length) out.push(r.saves(pieceLabel(m.saves[0]!, lang, aud)));
  if (!m.fork.length && m.threatens.length) out.push(r.threatens(pieceLabel(m.threatens[0]!, lang, aud)));
  if (m.castles) out.push(r.castles);
  if (m.develops) out.push(r.develops);
  if (m.check && !m.fork.length) out.push(r.check);
  return out.slice(0, 3);
}

// ─── Verdict tone ───────────────────────────────────────────────────────────

const BAD: Classification[] = ["inaccuracy", "mistake", "blunder", "miss"];
const PRAISE_WORTHY: Classification[] = ["brilliant", "great", "best", "excellent"];

/** "praise" — the coach may praise; "correct" — a mistake, no praise at all;
 *  "neutral" — fine, but nothing to celebrate. */
export function toneFor(c: Classification): "praise" | "correct" | "neutral" {
  if (BAD.includes(c)) return "correct";
  return PRAISE_WORTHY.includes(c) ? "praise" : "neutral";
}

// ─── Next steps on the platform ─────────────────────────────────────────────

export type CoachAction =
  | { kind: "learn"; lesson: string }
  | { kind: "train" };

const LESSON_FOR: Record<MistakeKind, string> = {
  allowed_mate: "mate-in-one",
  hung_piece: "hanging",
  missed_mate: "mate-in-one",
  missed_win: "hanging",
  missed_tactic: "fork",
};

function actionsFor(kind: MistakeKind | null, fenAfter: string | null): CoachAction[] {
  if (!kind) return [];
  let lesson = LESSON_FOR[kind];
  // A mate against a king boxed in on its back rank is the back-rank pattern.
  if (kind === "allowed_mate" && fenAfter) {
    const mover = fenAfter.split(" ")[1] === "w" ? "black" : "white";
    if (hasBackRankSignature(fenAfter, mover)) lesson = "back-rank";
  }
  return [{ kind: "learn", lesson }, { kind: "train" }];
}

// ─── Explain ────────────────────────────────────────────────────────────────

export interface ExplainCoachingInput {
  fen: string;
  played_san: string;
  best_san: string | null;
  classification: Classification;
  userId: number;
  /** Whether the move is the user's own (memory only applies to them). */
  ownMove: boolean;
  /** The player's colour, when the game is theirs: names the sides "you" and
   *  "the opponent" on the opponent's moves too. */
  playerColor?: "white" | "black" | null;
  /** Engine lines (SAN) the caller already has: from the position before the
   *  move, and after it. Without them the coach's own quick search is used. */
  best_pv?: string[];
  reply_pv?: string[];
  /** The move before this one, so that taking back is not told as a gain. */
  previous?: { fen: string; san: string } | null;
  /** Engine lines the caller has already searched, for the position before the
   *  move and the one after it, instead of a search of the coach's own. */
  engineLines?: (EngineLine[] | null)[];
  /** The coach plays the other side: the played-out lines say "I". */
  coachPlays?: boolean;
}

export function explainRequestCoaching(
  params: Omit<ExplainCoachingInput, "ownMove" | "userId" | "playerColor" | "best_pv"> & {
    user_perspective?: boolean; player_color?: "white" | "black" | null; pv_san?: string[];
  },
  userId: number,
  lang: Language,
  aud: Audience,
): Promise<ExplainCoaching> {
  return explainCoaching({
    ...params, userId, ownMove: params.user_perspective ?? false, playerColor: params.player_color, best_pv: params.pv_san,
  }, lang, aud);
}

export interface ExplainCoaching {
  facts: Record<string, unknown>;
  actions: CoachAction[];
  /** Filled in from the engine when the client didn't send them (Play). */
  eval_before_cp: number | null;
  eval_after_cp: number | null;
  mistakeKind: MistakeKind | null;
  bestSan: string | null;
  bestLine: EngineLine | undefined;
  /** What follows the move, and what would have followed the better one. */
  story: { played: Story | null; better: Story | null };
}

/** How to name the two sides in an engine line. "You" only for the player's
 *  own move — Game Review explains both sides' moves, and there the mover is
 *  named by colour. */
function sideLabels(input: ExplainCoachingInput, P: Phrases): { us: string; them: string } {
  if (input.ownMove) return { us: P.side.you, them: P.side.opponent };
  if (input.playerColor) return { us: P.side.opponent, them: P.side.you };
  const whiteMoved = (input.fen.split(" ")[1] ?? "w") === "w";
  return whiteMoved
    ? { us: P.side.white, them: P.side.black }
    : { us: P.side.black, them: P.side.white };
}

export async function explainCoaching(input: ExplainCoachingInput, lang: Language, aud: Audience): Promise<ExplainCoaching> {
  const P = phrases(lang);
  const nat = (san: string, fen: string) => sanToNatural(san, fen, lang, aud);
  const tone = toneFor(input.classification);
  const played = moveMotifs(input.fen, input.played_san);
  // Taking back is the second half of a trade, not a piece won.
  const lost = capture(input.previous);
  const takesBack = !!played?.captured && lost?.square === played.captured.square;
  if (takesBack) played!.captured = null;

  let fenAfter: string | null = null;
  try {
    const c = new Chess(input.fen);
    c.move(input.played_san, { strict: false });
    fenAfter = c.fen();
  } catch { /* leave null */ }

  // Both positions on one engine process — see stockfishLinesBatch. Asking for
  // them separately spawned a second Stockfish for a depth-12 single-line
  // search, which costs more to start than to run.
  const wantAfter = fenAfter !== null && !new Chess(fenAfter).isGameOver();
  const reqs = [{ fen: input.fen, n: 3 }];
  if (wantAfter) reqs.push({ fen: fenAfter!, n: 1 });
  const lines = input.engineLines ?? await evaluateCoachPositions(reqs);
  const before = lines[0] ?? null;
  const after = wantAfter ? lines[1] ?? null : null;

  const bestSan = input.best_san ?? (before?.[0]?.pv[0] ? uciToSan(input.fen, before[0].pv[0]) : null);
  const isBest = !bestSan || bestSan === input.played_san;
  const bestLine = before?.find((line) => line.pv[0] && uciToSan(input.fen, line.pv[0]) === bestSan);

  // How it goes on, played out: after this move, and after the better one.
  const mover = (input.fen.split(" ")[1] ?? "w") as "w" | "b";
  const player = input.ownMove ? mover : input.playerColor ? (input.playerColor === "white" ? "w" as const : "b" as const) : null;
  const forPlayer = (cpMover: number | null) => (cpMover === null || player === null ? null : player === mover ? cpMover : -cpMover);
  // Mate, stalemate or another draw: nothing follows, so there is no reply to
  // tell, and the coach has to hear that the game ended here.
  const over = !!fenAfter && (new Chess(fenAfter).isCheckmate() || drawnBy(new Chess(fenAfter)) !== null);
  const replyLine = over ? null : input.reply_pv?.length ? input.reply_pv : fenAfter && after?.[0] ? uciLineToSan(fenAfter, after[0].pv) : null;
  const betterLine = input.best_pv?.length && input.best_pv[0] === bestSan ? input.best_pv : bestLine ? uciLineToSan(input.fen, bestLine.pv) : null;
  const story = {
    played: replyLine || over ? tellStory({
      fen: input.fen, line: [input.played_san, ...(replyLine ?? [])], previous: input.previous, player, coachPlays: input.coachPlays,
      playerCp: forPlayer(after?.[0] ? -cpForMover(after[0]) : null),
    }, lang, aud) : null,
    better: betterLine && !isBest ? tellStory({
      fen: input.fen, line: betterLine, previous: input.previous, player, coachPlays: input.coachPlays, playerCp: forPlayer(bestLine ? cpForMover(bestLine) : null),
    }, lang, aud) : null,
  };

  // A piece can look unprotected and still cost nothing: a rook that has just
  // taken a rook and is taken back was traded. The played-out line knows.
  const costsNothing = !!story.played && story.played.gain[mover] >= 0;

  // WHY — concrete consequences of the move on the board.
  const why: string[] = [];
  if (played) {
    if (tone === "correct") {
      if (played.allowsMate) why.push(P.allowsMate(nat(played.allowsMate, fenAfter!)));
      else if (played.hangs.length && !costsNothing) why.push(P.hangs(pieceList(played.hangs.slice(0, 2), lang, aud)));
      // A quiet inaccuracy hangs nothing and allows no mate, and `why` came out
      // empty — but the TASK still asks the model to explain WHY, and a small
      // model fills that gap by inventing an undefended piece from the board
      // inventory. Saying there is nothing concrete is the honest answer.
      // With the line played out there is something concrete to say: how it ends.
      else if (story.played) why.push(storyText(lang).after(story.played.result));
      else why.push(input.classification === "miss" ? P.missedChance : P.nothingConcrete);
    } else {
      const reasons = takesBack ? [storyText(lang).takesBack(pieceInList(lost!.type, lang, aud))] : moveReasons(played, lang, aud);
      if (reasons.length) why.push(`${nat(input.played_san, input.fen)}: ${reasons.join("; ")}.`);
    }
  }

  // The opponent's best answer to the move and how it goes on, from the
  // engine — a few plies, so a loss that takes an exchange to show (not just
  // one capture) still has a concrete "why".
  let opponentReply: string | null = null;
  if (after?.[0] && fenAfter) {
    // fenAfter always has the opponent to move, so the even plies are theirs
    // and the odd ones are the player's own.
    const side = sideLabels(input, P);
    const line = naturalLine(fenAfter, after[0].pv, 3, lang, aud, (ply) => (ply % 2 === 0 ? side.them : side.us));
    if (line.length) opponentReply = P.opponentReply(line.join(", "));
  }

  // Better and alternative moves with what they achieve.
  const describe = (san: string) => {
    const m = moveMotifs(input.fen, san);
    if (m?.captured && lost?.square === m.captured.square) m.captured = null;
    const reasons = m ? moveReasons(m, lang, aud) : [];
    // "A quiet move that improves the position" says nothing; how the line
    // ends says it all.
    if (!reasons.length && san === bestSan && story.better) return nat(san, input.fen);
    return `${nat(san, input.fen)}: ${reasons.length ? reasons.join("; ") : P.quiet}`;
  };
  const betterMove = isBest ? null : describe(bestSan);

  const others: string[] = [];
  if (before && before.length > 1) {
    const top = cpForMover(before[0]!);
    for (const line of before.slice(1)) {
      const san = line.pv[0] ? uciToSan(input.fen, line.pv[0]) : null;
      if (!san || san === bestSan || san === input.played_san) continue;
      // Only moves that are nearly as good as the best one are alternatives.
      if (top - cpForMover(line) > 60) continue;
      others.push(describe(san));
    }
  }

  // The player's history: the same kind of mistake before, the weak phase,
  // strengths, and the opening trainer.
  const guess = input.ownMove && played ? mistakeKind({ fen_before: input.fen, san: input.played_san, best_move_san: bestSan, classification: input.classification }) : null;
  const kind = guess === "hung_piece" && costsNothing ? null : guess;
  const history: string[] = [];
  let memory: PlayerMemory | null = null;
  if (input.ownMove) {
    memory = playerMemory(input.userId);
    if (kind && memory.gamesReviewed >= 3 && memory.mistakeGames[kind] >= 2) {
      history.push(P.pattern(memory.mistakeGames[kind], memory.gamesReviewed, P.kind[kind]));
    }
    const wp = weakestPhase(memory);
    const phaseNow = positionFeatures(input.fen)?.phase;
    if (wp && tone === "correct" && wp.weak === phaseNow) {
      history.push(P.weakPhase(P.phase[wp.weak], wp.weakAcc, P.phase[wp.best], wp.bestAcc));
    }
    if ((input.classification === "great" || input.classification === "brilliant") && memory.greatFinds >= 2) {
      history.push(P.greatFinds(memory.greatFinds));
    }
    const trainer = missedInTrainer(input.userId, input.fen);
    if (trainer && trainer.expected_san !== input.played_san) {
      history.push(P.trainer(trainer.misses, nat(trainer.expected_san, input.fen)));
    }
  }

  // Evaluations from the engine, for callers that didn't send them.
  const evalBefore = before?.[0] ? whiteCp(before[0], input.fen) : null;
  const evalAfter = after?.[0] && fenAfter ? whiteCp(after[0], fenAfter) : null;

  return {
    facts: {
      tone,
      verdict: verdictPhrase(input.classification, lang),
      why,
      opponent_reply: tone === "correct" ? opponentReply : null,
      if_played: storyFacts(story.played),
      better_move: betterMove,
      if_better: storyFacts(story.better),
      other_good_moves: others,
      // "Compare your move with the better one" is only for when there is
      // nothing to show; the two played-out lines are that comparison.
      takeaway: tone !== "correct" ? null : kind ? P.takeaway[kind] : story.played ? null : P.takeaway.positional,
      player_history: history,
    },
    actions: tone === "correct" ? actionsFor(kind, fenAfter) : [],
    eval_before_cp: evalBefore,
    eval_after_cp: evalAfter,
    mistakeKind: kind,
    bestSan,
    bestLine,
    story,
  };
}

function whiteCp(line: EngineLine, fen: string): number {
  const cp = cpForMover(line);
  return fen.split(" ")[1] === "w" ? cp : -cp;
}

// ─── Hint ───────────────────────────────────────────────────────────────────

export async function hintCoaching(fen: string, userId: number, lang: Language, aud: Audience): Promise<{ facts: Record<string, unknown>; actions: CoachAction[] }> {
  const P = phrases(lang);
  const f = positionFeatures(fen);
  if (!f) return { facts: {}, actions: [] };
  const look: string[] = [];
  if (f.inCheck) look.push(P.hint.inCheck);
  if (f.mateAvailable) look.push(P.hint.mateAvailable);
  if (f.mateThreat) look.push(P.hint.mateThreat);
  if (f.ourHanging.length) look.push(P.hint.ourHanging(pieceList(f.ourHanging.slice(0, 2), lang, aud)));
  if (f.theirHanging.length) look.push(P.hint.theirHanging(pieceList(f.theirHanging.slice(0, 2), lang, aud)));
  if (f.undeveloped.length >= 2) look.push(P.hint.undeveloped(pieceList(f.undeveloped, lang, aud)));
  if (f.castling === "available" && f.phase !== "endgame" && Number(fen.split(" ")[5] ?? 1) >= 5) look.push(P.hint.notCastled);

  // What the best move achieves — never the move itself.
  const [lines] = await evaluateCoachPositions([{ fen, n: 1 }]);
  let idea: string | null = null;
  let state: string | null = null;
  if (lines?.[0]) {
    const san = lines[0].pv[0] ? uciToSan(fen, lines[0].pv[0]) : null;
    const m = san ? moveMotifs(fen, san) : null;
    if (m) {
      // A capture names its target, which gives the move away on its own.
      const reasons = moveReasons({ ...m, captured: null }, lang, aud).filter((r) => r !== P.reasons.mate);
      idea = P.hint.topIdea(reasons.length ? reasons.join("; ") : P.quiet);
    }
    const cp = cpForMover(lines[0]);
    state = evaluationStateNatural(cpToWinPct(cp), lang);
  }

  // One habit worth remembering in this phase.
  const memory = playerMemory(userId);
  const history: string[] = [];
  let topKind: MistakeKind | null = null;
  if (memory.gamesReviewed >= 3) {
    const [k, n] = (Object.entries(memory.mistakeGames) as [MistakeKind, number][]).sort((a, b) => b[1] - a[1])[0]!;
    if (n >= 2) {
      topKind = k;
      history.push(P.pattern(n, memory.gamesReviewed, P.kind[k]));
    }
    const wp = weakestPhase(memory);
    if (wp && wp.weak === f.phase) history.push(P.weakPhase(P.phase[wp.weak], wp.weakAcc, P.phase[wp.best], wp.bestAcc));
  }

  return {
    facts: {
      phase: P.phase[f.phase],
      evaluation_state: state,
      where_to_look: look,
      best_move_idea: idea,
      player_history: history,
      takeaway: topKind ? P.takeaway[topKind] : null,
    },
    actions: [],
  };
}

// ─── Guard ──────────────────────────────────────────────────────────────────

// The coach must never contradict the engine. The prompt says so, but a
// model can still open a blunder with "Great development…" (#37), so the
// answer is checked before anyone sees it.
const PRAISE: Record<Language, RegExp> = {
  ar: /(عبقري|رائع|ممتاز|أحسنت|لعب جيد|نقلة جيدة|نقلة قوية|مثالي)/u,
  fa: /(عالی|درخشان|آفرین|حرکت خوب|حرکت قوی|خوب بازی کرد|فوق[‌ ]?العاده|بی[‌ ]?نقص|هوشمندانه|محکم|کارت خوب بود|بسیار خوب|زیبا بود)/u,
  en: /\b(great|excellent|brilliant|well played|nicely|nice move|good move|strong move|solid|fantastic|superb|perfect|clever|well done)\b/i,
  // Comparatives are not praise: "по-добър ход" is "a better move" — the
  // mistake verdict itself says it.
  bg: /(страхотн|отличн|брилянтн|браво|(?<!по-)добър ход|добре изигран|(?<!по-)силен ход|солид|перфектн|чудесн|хубав ход|умен ход)/i,
  es: /(gran jugada|genial|excelente|brillante|bien jugad|buena jugada|jugada fuerte|sólid|perfect|estupend|bien hecho)/i,
  de: /(großartig|ausgezeichnet|brillant|gut gespielt|guter zug|starker zug|solide|perfekt|klasse zug|stark gespielt|gut gemacht|schöner zug)/i,
  ru: /(отличн|блестящ|прекрасн|молодец|хороший ход|(?<!более )сильный ход|здорово|великолепн|солидн|хорошо сыграно)/i,
  // "meilleur coup" and "coup plus fort" are comparatives — the mistake and
  // missed-win verdicts use them — so only the plain forms count as praise.
  fr: /(excellent|brillant|magnifique|superbe|formidable|g[ée]nial|bravo|bien jou[ée]|bien vu|bon coup|beau coup|joli coup|coup fort|solide|\bparfait)/i,
  uk: /(чудов|відмінн|блискуч|прекрасн|молодець|(?<!більш )(?<!помітно )хороший хід|(?<!більш )(?<!значно )сильний хід|надійн|ідеальн|супер|гарний хід|розумний хід|добре зіграно)/i,
};
const BLAME: Record<Language, RegExp> = {
  ar: /(خطأ|هفوة|فرصة ضائعة)/u,
  fa: /(اشتباه|بی[‌ ]?دقتی|خطا)/u,
  en: /\b(blunder|mistake|inaccura)/i,
  bg: /(грешк|блъндер|неточност|гаф)/i,
  es: /(error|imprecisi|fallo grave)/i,
  de: /(fehler|ungenauigkeit)/i,
  ru: /(ошибк|зевок|неточност)/i,
  fr: /(erreur|gaffe|bourde|impr[ée]cision|inexactitude)/i,
  uk: /(помилк|позіх|неточн)/i,
};

const firstSentence = (t: string) => t.trim().split(/(?<=[.!?…])\s/)[0] ?? t;

/** Why an answer contradicts the verdict, or null when it's consistent. */
export function contradiction(text: string, classification: Classification, lang: Language): string | null {
  const tone = toneFor(classification);
  if (tone === "correct") {
    const praise = PRAISE[lang] ?? PRAISE.en;
    // The opening sets the verdict the player hears; later sentences may
    // fairly call the *better* move strong, but not the one that was played.
    if (praise.test(firstSentence(lang === "ar" || lang === "fa" ? text.replace(/؟/g, "?") : text))) return "praise_for_mistake";
  } else if (BLAME[lang]?.test(text) || BLAME.en.test(text)) {
    return "blame_for_good_move";
  }
  return null;
}

/** A plain, correct answer built from FACTS alone — used when the model
 *  can't produce a consistent one. */
export function fallbackText(c: ExplainCoaching["facts"], lang: Language, opts: { verdict?: boolean } = {}): string {
  const verdict = String(c.verdict ?? "");
  const parts = opts.verdict === false ? [] : [verdict.charAt(0).toUpperCase() + verdict.slice(1) + "."];
  for (const w of (c.why as string[]) ?? []) parts.push(w);
  const T = storyText(lang);
  const ends = (f: unknown) => (f as { result: string } | null | undefined)?.result;
  if (ends(c.if_played)) {
    const after = T.after(ends(c.if_played)!);
    if (!parts.includes(after)) parts.push(after);
  }
  else if (c.opponent_reply) parts.push(String(c.opponent_reply));
  if (c.better_move) parts.push(`${betterWord(lang)} ${String(c.better_move)}.`);
  if (c.better_move && ends(c.if_better)) parts.push(T.then(ends(c.if_better)!));
  if (c.takeaway) parts.push(String(c.takeaway));
  return parts.join(" ");
}

function betterWord(lang: Language): string {
  return { en: "Better:", bg: "По-добре:", es: "Mejor:", de: "Besser:", ru: "Лучше:", fr: "Mieux :", uk: "Краще:", ar: "الأفضل:", fa: "بهتر:" }[lang] ?? "Better:";
}
