import { Chess } from "chess.js";
import {
  classifyByWpDrop, cpLossForPly, cpToWinPct, normalizeEval, refineClassification, winDropForPly,
} from "../chess/classifier.js";
import type { Audience, Classification, Language } from "../types.js";
import { cpForMover, evaluateCoachPositions, explainCoaching, toneFor, uciToSan } from "./coaching.js";
import { evaluationStateNatural } from "./facts-utils.js";
import { sanToNatural } from "./moves.js";
import { storyText, type Story } from "./story.js";

// "Try it yourself": you play any move from a position and the coach, playing
// the other side, says what it thinks of it and answers on the board: "Bad
// idea. I play: the knight takes the pawn on e4. I win a pawn." Everything
// comes from the engine and the played-out line, not from a language model, so
// it is quick, works without one, and never invents a threat.

/** A win-chance rule in the classifier asks for the ply; past the opening. */
const PAST_BOOK_PLY = 99;
/** Losing this much (in pawns) after taking something was bait. */
const TRAP_LOSS = 2;

export interface PlayedMove { san: string; from: string; to: string; fen: string }

export interface TryResult {
  /** The move you tried. */
  move: PlayedMove;
  classification: Classification;
  /** What the move cost, in centipawns for the side that played it (0 for the best move). */
  cp_loss: number;
  /** What the coach says about it. */
  text: string;
  /** The coach's answer, to be played on the board. Null when the game is over. */
  reply: PlayedMove | null;
  /** Set when your move ended the game. */
  over: "checkmate" | "draw" | null;
  /** White's view of the position after your move. */
  eval_cp: number;
  mate: number | null;
  /** The better move, when there was one. */
  best_san: string | null;
  /** What your move leads to, and what the better one would have led to. */
  story: { played: Story | null; better: Story | null };
}

type Verdict = Exclude<Classification, "book">;

interface TryText {
  verdict: Record<Verdict, string>;
  /** You took something and it is simply taken back. */
  guarded: string;
  trap: string;
  /** The coach's answer: "I play: the knight takes the pawn on e4." */
  reply: (move: string) => string;
  /** You have given checkmate. */
  mate: string;
  draw: string;
}

const TEXT: Record<Language, TryText> = {
  en: {
    verdict: {
      brilliant: "Wow, I didn't see that coming! Brilliant.", great: "Great find! That was the only good move.",
      best: "Exactly, that's the best move.", excellent: "Strong move.", good: "That works.", forced: "That was the only legal move.",
      inaccuracy: "Hmm, there was something better.", mistake: "That's not a good idea.", blunder: "Ouch, that's a big mistake!",
      miss: "You let a big chance go.",
    },
    guarded: "That one was protected.",
    trap: "It's a trap, and you walked right into it.",
    reply: (m) => `I play: ${m}.`, mate: "Checkmate! You got me.", draw: "And that's a draw.",
  },
  bg: {
    verdict: {
      brilliant: "Леле, това не го очаквах! Блестящо.", great: "Страхотно! Това беше единственият добър ход.",
      best: "Точно така, това е най-добрият ход.", excellent: "Силен ход.", good: "Става.", forced: "Това беше единственият възможен ход.",
      inaccuracy: "Хм, имаше нещо по-добро.", mistake: "Това не е добра идея.", blunder: "Ох, това е голяма грешка!",
      miss: "Изпускаш голям шанс.",
    },
    guarded: "Това беше защитено.",
    trap: "Това е капан и ти влезе право в него.",
    reply: (m) => `Аз играя: ${m}.`, mate: "Мат! Победи ме.", draw: "И така става реми.",
  },
  es: {
    verdict: {
      brilliant: "¡Vaya, esa no la esperaba! Brillante.", great: "¡Muy bien visto! Era la única jugada buena.",
      best: "Exacto, esa es la mejor jugada.", excellent: "Jugada fuerte.", good: "Eso vale.", forced: "Era la única jugada legal.",
      inaccuracy: "Mmm, había algo mejor.", mistake: "Eso no es buena idea.", blunder: "¡Uy, eso es un error grave!",
      miss: "Dejas escapar una gran ocasión.",
    },
    guarded: "Esa pieza estaba defendida.",
    trap: "Es una trampa y has caído de lleno.",
    reply: (m) => `Yo juego: ${m}.`, mate: "¡Jaque mate! Me has ganado.", draw: "Y así queda en tablas.",
  },
  de: {
    verdict: {
      brilliant: "Wow, damit habe ich nicht gerechnet! Brillant.", great: "Stark gesehen! Das war der einzige gute Zug.",
      best: "Genau, das ist der beste Zug.", excellent: "Ein starker Zug.", good: "Das geht.", forced: "Das war der einzige erlaubte Zug.",
      inaccuracy: "Hm, da gab es etwas Besseres.", mistake: "Das ist keine gute Idee.", blunder: "Autsch, das ist ein grober Fehler!",
      miss: "Du lässt eine große Chance liegen.",
    },
    guarded: "Das war gedeckt.",
    trap: "Das ist eine Falle, und du bist mitten hineingetappt.",
    reply: (m) => `Ich spiele: ${m}.`, mate: "Schachmatt! Du hast mich erwischt.", draw: "Und damit ist es remis.",
  },
  ru: {
    verdict: {
      brilliant: "Ого, такого я не ждал! Блестяще.", great: "Отлично! Это был единственный хороший ход.",
      best: "Именно, это лучший ход.", excellent: "Сильный ход.", good: "Годится.", forced: "Это был единственный возможный ход.",
      inaccuracy: "Хм, было кое-что получше.", mistake: "Это плохая идея.", blunder: "Ой, это грубая ошибка!",
      miss: "Ты упускаешь большой шанс.",
    },
    guarded: "Это было под защитой.",
    trap: "Это ловушка, и ты идёшь прямо в неё.",
    reply: (m) => `Я играю: ${m}.`, mate: "Мат! Твоя победа.", draw: "И это ничья.",
  },
  fr: {
    verdict: {
      brilliant: "Oh, je ne l'avais pas vu venir ! Brillant.", great: "Bien vu ! C'était le seul bon coup.",
      best: "Exactement, c'est le meilleur coup.", excellent: "Un coup fort.", good: "Ça se joue.", forced: "C'était le seul coup possible.",
      inaccuracy: "Hmm, il y avait mieux.", mistake: "Ce n'est pas une bonne idée.", blunder: "Aïe, c'est une grosse erreur !",
      miss: "Vous laissez passer une belle occasion.",
    },
    guarded: "C'était protégé.",
    trap: "C'est un piège, et vous êtes en plein dedans.",
    reply: (m) => `Je joue : ${m}.`, mate: "Échec et mat ! Vous m'avez battu.", draw: "Et voilà, partie nulle.",
  },
  uk: {
    verdict: {
      brilliant: "Ого, такого я не чекав! Блискуче.", great: "Чудово! Це був єдиний хороший хід.",
      best: "Саме так, це найкращий хід.", excellent: "Сильний хід.", good: "Годиться.", forced: "Це був єдиний можливий хід.",
      inaccuracy: "Хм, було щось краще.", mistake: "Це погана ідея.", blunder: "Ой, це груба помилка!",
      miss: "Ти втрачаєш великий шанс.",
    },
    guarded: "Це було під захистом.",
    trap: "Це пастка, і ти йдеш просто в неї.",
    reply: (m) => `Я граю: ${m}.`, mate: "Мат! Твоя перемога.", draw: "І це нічия.",
  },
  ar: {
    verdict: {
      brilliant: "رائع، لم أتوقع ذلك! نقلة مبهرة.", great: "أحسنت! كانت هذه النقلة الجيدة الوحيدة.",
      best: "بالضبط، هذه أفضل نقلة.", excellent: "نقلة قوية.", good: "لا بأس بها.", forced: "كانت هذه النقلة الوحيدة الممكنة.",
      inaccuracy: "همم، كان هناك ما هو أفضل.", mistake: "هذه ليست فكرة جيدة.", blunder: "آه، هذا خطأ فادح!",
      miss: "هنا تضيع فرصة كبيرة.",
    },
    guarded: "كانت القطعة محمية.",
    trap: "هذا فخ، وهذه النقلة تقع فيه تمامًا.",
    reply: (m) => `ألعب أنا: ${m}.`, mate: "كش مات! هذا فوز لك.", draw: "وهكذا تنتهي بالتعادل.",
  },
  fa: {
    verdict: {
      brilliant: "وای، انتظارش را نداشتم! درخشان بود.", great: "عالی دیدی! این تنها حرکت خوب بود.",
      best: "دقیقاً، بهترین حرکت همین است.", excellent: "حرکت قوی‌ای است.", good: "بد نیست.", forced: "این تنها حرکت ممکن بود.",
      inaccuracy: "هوم، حرکت بهتری هم بود.", mistake: "این فکر خوبی نیست.", blunder: "آخ، این اشتباه بزرگی است!",
      miss: "یک فرصت بزرگ را از دست می‌دهی.",
    },
    guarded: "آن مهره محافظت شده بود.",
    trap: "این تله است و تو درست رفتی داخلش.",
    reply: (m) => `من بازی می‌کنم: ${m}.`, mate: "کیش و مات! مرا بردی.", draw: "و بازی مساوی می‌شود.",
  },
};

export const tryText = (lang: Language): TryText => TEXT[lang] ?? TEXT.en;

export interface TryInput {
  fen: string;
  /** The move, as the board sends it: "e2e4", "e7e8q". */
  uci: string;
  /** The move before, when there was one: taking back is not a gain. */
  previous?: { fen: string; san: string } | null;
  userId: number;
}

function play(fen: string, uci: string): (PlayedMove & { captured: boolean; board: Chess }) | null {
  try {
    const board = new Chess(fen);
    // A promotion sent without its piece means a queen.
    const m = board.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci.slice(4) || "q" });
    return { san: m.san, from: m.from, to: m.to, fen: board.fen(), captured: !!m.captured, board };
  } catch {
    return null;
  }
}

const bare = ({ san, from, to, fen }: PlayedMove): PlayedMove => ({ san, from, to, fen });

/** Null: the move isn't legal there. Throws when there is no engine to judge it. */
export async function tryMove(input: TryInput, lang: Language, aud: Audience): Promise<TryResult | null> {
  const T = tryText(lang);
  const tried = play(input.fen, input.uci);
  if (!tried) return null;
  const mover = new Chess(input.fen).turn();
  const none = { reply: null, best_san: null, story: { played: null, better: null }, mate: null };

  if (tried.board.isCheckmate()) {
    return { ...none, move: bare(tried), classification: "best", cp_loss: 0, text: T.mate, over: "checkmate", eval_cp: mover === "w" ? 10000 : -10000 };
  }

  const over = tried.board.isGameOver();
  const [before, after] = await evaluateCoachPositions([{ fen: input.fen, n: 3 }, ...(over ? [] : [{ fen: tried.fen, n: 1 }])]);
  if (!before?.length || (!over && !after?.length)) throw new Error("engine_unavailable");

  const cpBefore = cpForMover(before[0]!);
  const cpAfter = over ? 0 : -cpForMover(after![0]!);
  const bestSan = before[0]!.pv[0] ? uciToSan(input.fen, before[0]!.pv[0]) : null;
  const isBest = bestSan === tried.san;
  const cpLoss = isBest ? 0 : cpLossForPly(cpBefore, cpAfter);
  const drop = isBest ? 0 : winDropForPly(cpBefore, cpAfter, cpToWinPct(cpBefore), cpToWinPct(cpAfter));
  const classification = refineClassification({
    base: classifyByWpDrop(drop, cpLoss, isBest),
    isBest, cpLoss, fenBefore: input.fen, fenAfter: tried.fen,
    sideToMove: mover === "w" ? "white" : "black",
    playerEvalBeforeCp: cpBefore, playerEvalAfterCp: cpAfter,
    ply: PAST_BOOK_PLY, inBook: false,
    legalMoveCount: new Chess(input.fen).moves().length,
    candidatePlayerCps: before.map(cpForMover),
    pvAfterPlayed: after?.[0]?.pv,
  });
  const verdict = T.verdict[classification as Verdict];

  if (over) {
    return { ...none, move: bare(tried), classification, cp_loss: cpLoss, text: `${verdict} ${T.draw}`, over: "draw", eval_cp: 0, best_san: isBest ? null : bestSan };
  }

  const { facts, story } = await explainCoaching({
    fen: input.fen, played_san: tried.san, best_san: bestSan, classification,
    userId: input.userId, ownMove: true, previous: input.previous,
    engineLines: [before, after!], coachPlays: true,
  }, lang, aud);

  const reply = after![0]!.pv[0] ? play(tried.fen, after![0]!.pv[0]) : null;
  const replyMates = !!reply?.board.isCheckmate();
  const gain = story.played?.gain[mover] ?? 0;
  const bad = toneFor(classification) === "correct";
  // Taking something (or running into mate a few moves later) and paying for
  // it is what a player calls a trap.
  const mated = !!story.played?.moves.at(-1)?.san.endsWith("#") && gain < 0 && !replyMates;
  // Up in material but worse off all the same: the count alone would sound like
  // good news, so only say where it leaves you.
  const misleading = gain > 0 && cpAfter < -50;
  const trap = bad && (mated || (tried.captured && (gain <= -TRAP_LOSS || misleading)));
  const takenBack = !misleading && !!reply?.captured && reply.to === tried.to;

  const parts = [verdict];
  if (trap) parts.push(takenBack ? T.guarded : T.trap);
  // What a good move does: "the knight to e5: it attacks the queen."
  if (!bad) parts.push(...((facts.why as string[]).map((w) => w.charAt(0).toUpperCase() + w.slice(1))));
  if (reply) parts.push(T.reply(sanToNatural(reply.san, tried.fen, lang, aud)));
  if (story.played && !replyMates && (bad || gain !== 0)) {
    const S = storyText(lang);
    parts.push(S.after(misleading ? S.state(evaluationStateNatural(cpToWinPct(cpAfter), lang)) : story.played.result));
  }

  const line = after![0]!;
  return {
    move: bare(tried),
    classification,
    cp_loss: cpLoss,
    text: parts.join(" "),
    reply: reply && bare(reply),
    over: null,
    eval_cp: normalizeEval(line.cp, line.mate, tried.board.turn()),
    mate: line.mate == null ? null : tried.board.turn() === "w" ? line.mate : -line.mate,
    best_san: isBest ? null : bestSan,
    story,
  };
}
