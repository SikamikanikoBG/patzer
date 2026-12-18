import { Chess, SQUARES, type Move } from "chess.js";
import { cpToWinPct } from "../chess/classifier.js";
import type { Audience, Classification, Language } from "../types.js";
import { contradiction, evaluateCoachPositions, explainRequestCoaching, fallbackText, naturalLine, type EngineLine } from "./coaching.js";
import type { ExplainParams } from "./explain.js";
import { evaluationStateNatural } from "./facts-utils.js";
import { sanToNatural } from "./moves.js";
import { moveMotifs } from "./tactics.js";

const SAN_TOKEN = /(?<![\p{L}\p{N}])(?:[O0]-[O0](?:-[O0])?|[KQRBN](?:[a-h][1-8]?|[1-8])?x?[a-h][1-8]|(?:[a-h]x)?[a-h][1-8](?:=?[QRBN])?)[+#]?(?![\p{L}\p{N}])/gu;
const BARE_SQUARE = /^[a-h][1-8]$/;

const pawnMoveCues: Record<Language, RegExp> = {
  en: /\b(?:what if|move|play(?:ed)?|after|instead)\b/i,
  bg: /ами ако|ход|игра|след|вместо/iu,
  es: /y si|jugad[ao]|jugar|después|en vez/iu,
  de: /was (?:wäre|wenn)|zug|spiel|nach|statt/iu,
  ru: /что если|ход|сыгра|после|вместо/iu,
  fr: /et si|coup|jou[ée]|après|à la place/iu,
  uk: /що якби|хід|зігра|після|замість/iu,
  ar: /ماذا لو|نقلة|لعب|بعد|بدل/u,
  fa: /اگر|حرکت|بازی|بعد|به[‌ ]جای/u,
};

const squareCues: Record<Language, RegExp> = {
  en: /\b(?:on|at|from|square)\s*$/i,
  bg: /(?:на|от|поле)\s*$/iu,
  es: /\b(?:en|desde|casilla)\s*$/iu,
  de: /\b(?:auf|von|feld)\s*$/iu,
  ru: /(?:на|с|поле)\s*$/iu,
  fr: /\b(?:sur|depuis|case)\s*$/iu,
  uk: /(?:на|з|полі)\s*$/iu,
  ar: /(?:على|في|من|المربع)\s*$/u,
  fa: /(?:روی|در|از|خانهٔ?)\s*$/u,
};

const wording = {
  en: { white: "White", black: "Black", illegal: "That move isn't legal here.", unavailable: "I don't have an engine line for that move.", line: "Engine line" },
  bg: { white: "Белите", black: "Черните", illegal: "Този ход не е позволен в тази позиция.", unavailable: "Нямам вариант от двигателя за този ход.", line: "Вариант на двигателя" },
  es: { white: "Blancas", black: "Negras", illegal: "Esa jugada no es legal aquí.", unavailable: "No tengo una variante del motor para esa jugada.", line: "Variante del motor" },
  de: { white: "Weiß", black: "Schwarz", illegal: "Dieser Zug ist hier nicht erlaubt.", unavailable: "Für diesen Zug habe ich keine Engine-Variante.", line: "Engine-Variante" },
  ru: { white: "Белые", black: "Чёрные", illegal: "В этой позиции такой ход невозможен.", unavailable: "У меня нет варианта движка для этого хода.", line: "Вариант движка" },
  fr: { white: "Les blancs", black: "Les noirs", illegal: "Ce coup n’est pas légal dans cette position.", unavailable: "Je n’ai pas de variante du moteur pour ce coup.", line: "Variante du moteur" },
  uk: { white: "Білі", black: "Чорні", illegal: "У цій позиції такий хід неможливий.", unavailable: "Я не маю варіанта рушія для цього ходу.", line: "Варіант рушія" },
  ar: { white: "الأبيض", black: "الأسود", illegal: "هذه النقلة غير قانونية هنا.", unavailable: "ليست لدي متابعة من المحرّك لهذه النقلة.", line: "متابعة المحرّك" },
  fa: { white: "سفید", black: "سیاه", illegal: "این حرکت در این وضعیت مجاز نیست.", unavailable: "موتور برای این حرکت دنباله‌ای ندارد.", line: "دنبالهٔ موتور" },
} satisfies Record<Language, { white: string; black: string; illegal: string; unavailable: string; line: string }>;

export function replayHintLine(fen: string, san: string[]): Move[] | null {
  try {
    const board = new Chess(fen);
    return san.map((move) => board.move(move, { strict: true }));
  } catch {
    return null;
  }
}

const CENTER = ["d4", "d5", "e4", "e5"] as const;

export function hintFollowupFacts(line: Move[], lang: Language, aud: Audience) {
  const engineLine = line.map((move) => ({
    side: move.color === "w" ? wording[lang].white : wording[lang].black,
    san: move.san,
    move_in_words: sanToNatural(move.san, move.before, lang, aud),
  }));
  const firstMoves = line.slice(0, 2).map((move) => {
    const before = new Chess(move.before);
    const after = new Chess(move.after);
    const openedBishopDiagonals = before.board().flat()
      .filter((piece) => piece?.type === "b" && piece.color === move.color && piece.square !== move.from)
      .flatMap((bishop) => {
        if (!bishop) return [];
        const squares = SQUARES.filter((square) =>
          after.get(square)?.color !== move.color &&
          after.attackers(square, move.color).includes(bishop.square) &&
          (before.get(square)?.color === move.color || !before.attackers(square, move.color).includes(bishop.square)));
        return squares.length ? [{ bishop: bishop.square, new_squares: squares }] : [];
      });
    return {
      san: move.san,
      from: move.from,
      to: move.to,
      occupies_center: CENTER.some((square) => square === move.to),
      central_squares_attacked_by_moved_piece: CENTER.filter((square) => after.attackers(square, move.color).includes(move.to)),
      opened_bishop_diagonals: openedBishopDiagonals,
      motifs: moveMotifs(move.before, move.san),
    };
  });
  return {
    suggestion: firstMoves[0],
    likely_reply: firstMoves[1] ?? null,
    engine_pv: engineLine,
  };
}

function readMove(fen: string, san: string): Move | null {
  try {
    return new Chess(fen).move(san.replaceAll("0", "O"), { strict: true });
  } catch {
    return null;
  }
}

function proposedMoves(fen: string, question: string, lang: Language): Map<string, Move | null> {
  const moves = new Map<string, Move | null>();
  for (const token of question.matchAll(SAN_TOKEN)) {
    const san = token[0];
    const bare = BARE_SQUARE.test(san);
    if (bare && squareCues[lang].test(question.slice(0, token.index))) continue;
    const move = readMove(fen, san);
    // A bare coordinate may describe an occupied square. Treat it as an
    // attempted illegal pawn move only when the question signals that intent.
    if (!move && bare && !pawnMoveCues[lang].test(question) && question.trim().replace(/[?؟.!]+$/, "") !== san) {
      continue;
    }
    moves.set(move?.san ?? san, move);
  }
  return moves;
}

const explorationCues: Record<Language, RegExp> = {
  en: /\b(explor\w*|alternatives?|compar\w*|other (?:moves?|lines?|options?)|what if|instead|(?:go|dig) deeper|(?:tell|show) me more)\b/iu,
  bg: /проучи|разгледай|сравни|алтернатив|други ходове|ами ако/iu,
  es: /explor|alternativ|compar|otras jugadas|otras líneas|y si/iu,
  de: /erkund|vertief|alternativ|vergleich|andere züge|was wäre wenn/iu,
  ru: /изучи|подробнее|альтернатив|сравни|другие ходы|что если/iu,
  fr: /explor|alternativ|compar|autres coups|approfond|et si/iu,
  uk: /дослід|детальніше|альтернатив|порівняй|інші ходи|що якби/iu,
  ar: /استكشف|تعمق|بدائل|قارن|نقلات أخرى|ماذا لو/u,
  fa: /بررسی|بیشتر|مقایسه|جایگزین|حرکت[‌ ]های دیگر|اگر/u,
};

/** A fresh, bounded search only when the player asks for more than the displayed line. */
export async function exploreHintLine(hint: Move, question: string, lang: Language, aud: Audience) {
  const fen = hint.before;
  const alternative = [...proposedMoves(fen, question, lang).values()].find((move) => move && move.san !== hint.san);
  if (!alternative && !explorationCues[lang].test(question)) return undefined;

  const [top, checked] = await evaluateCoachPositions([{ fen, n: 3 }, ...(alternative ? [{ fen: alternative.after, n: 1 }] : [])]);
  const labels = wording[lang];
  const side = (ply: number) => ((ply % 2 === 0) === (hint.color === "w") ? labels.white : labels.black);
  const moverEvaluation = (line: EngineLine) => {
    const winPct = line.mate != null ? (line.mate > 0 ? 100 : 0) : line.cp != null ? cpToWinPct(line.cp) : null;
    return winPct === null ? null : evaluationStateNatural(winPct, lang);
  };
  return {
    candidates: (top ?? []).map((line) => ({
      evaluation_for_player: moverEvaluation(line),
      continuation: naturalLine(fen, line.pv, 6, lang, aud, side),
    })).filter((line) => line.continuation.length),
    requested_alternative: alternative ? {
      move: sanToNatural(alternative.san, fen, lang, aud),
      evaluation_for_player: checked?.[0] ? moverEvaluation(flipScorePerspective(checked[0])) : null,
      continuation: checked?.[0] ? naturalLine(alternative.after, checked[0].pv, 5, lang, aud, (ply) => side(ply + 1)) : [],
    } : null,
  };
}

function terminalLine(board: Chess): EngineLine | null {
  if (board.isCheckmate()) return { cp: null, mate: 0, pv: [] };
  if (board.isDraw()) return { cp: 0, mate: null, pv: [] };
  return null;
}

function flipScorePerspective(line: EngineLine): EngineLine {
  return {
    ...line,
    cp: line.cp === null ? null : -line.cp,
    mate: line.mate === null ? null : line.mate === 0 ? 1 : -line.mate,
  };
}

export async function followupCoaching(
  params: ExplainParams, question: string, userId: number, lang: Language, aud: Audience, earlierQuestions: string[] = [],
) {
  const { fen, played_san } = params;
  const moverIsWhite = new Chess(fen).turn() === "w";
  const coaching = await explainRequestCoaching(params, userId, lang, aud);
  const labels = wording[lang];
  const side = (ply: number) => ((ply % 2 === 0) === moverIsWhite ? labels.white : labels.black);

  let named = proposedMoves(fen, question, lang);
  if (!named.size) {
    for (const earlier of [...earlierQuestions].reverse()) {
      const mentioned = proposedMoves(fen, earlier, lang);
      const legal = [...mentioned].filter(([, move]) => move !== null);
      if (legal.length) {
        named = new Map(legal);
        break;
      }
    }
  }
  const best = coaching.bestSan ? readMove(fen, coaching.bestSan) : null;

  const positions = new Map<string, EngineLine | null>();
  for (const move of named.values()) {
    if (!move) continue;
    if (move.san === best?.san && coaching.bestLine) {
      positions.set(move.after, { ...flipScorePerspective(coaching.bestLine), pv: coaching.bestLine.pv.slice(1) });
    } else {
      positions.set(move.after, terminalLine(new Chess(move.after)));
    }
  }
  // The explained best move may miss this search's top lines. Search its
  // reply separately so the continuation still comes from the engine.
  if (best && !coaching.bestLine && !positions.has(best.after)) {
    positions.set(best.after, terminalLine(new Chess(best.after)));
  }
  const toSearch = [...positions].filter(([, line]) => !line).map(([fen]) => ({ fen, n: 1 }));
  const lines = await evaluateCoachPositions(toSearch);
  toSearch.forEach(({ fen }, i) => positions.set(fen, lines[i]?.[0] ?? null));

  const bestReply = best ? positions.get(best.after) : null;
  const bestScore = coaching.bestLine ?? (bestReply ? flipScorePerspective(bestReply) : null);
  const principalVariation = coaching.bestLine
    ? naturalLine(fen, coaching.bestLine.pv, 8, lang, aud, side)
    : best && bestReply
      ? [`${side(0)} — ${sanToNatural(best.san, fen, lang, aud)}`, ...naturalLine(best.after, bestReply.pv, 7, lang, aud, (ply) => side(ply + 1))]
      : [];
  const winPctForMover = (line: EngineLine | null | undefined) => {
    if (line?.mate != null) return line.mate > 0 ? 100 : 0;
    return line?.cp != null ? cpToWinPct(line.cp) : null;
  };
  const bestWinPct = winPctForMover(bestScore);
  const namedMoves = [...named].map(([san, move]) => {
    const analysis = move ? positions.get(move.after) : null;
    const replies = move && analysis ? naturalLine(move.after, analysis.pv, 4, lang, aud, (ply) => side(ply + 1)) : [];
    const score = analysis ? flipScorePerspective(analysis) : null;
    const winPct = winPctForMover(score);
    return {
      san,
      legal: !!move,
      natural: move ? sanToNatural(move.san, fen, lang, aud) : null,
      evaluation: winPct === null ? null : evaluationStateNatural(winPct, lang),
      mate_for_mover: score?.mate ?? null,
      centipawn_change_vs_best: score?.cp != null && bestScore?.cp != null ? score.cp - bestScore.cp : null,
      win_pct_point_change_vs_best: winPct !== null && bestWinPct !== null ? Math.round(winPct - bestWinPct) : null,
      best_reply: replies[0] ?? null,
      continuation: replies.slice(1),
    };
  });
  return {
    ...coaching.facts,
    verdict: String(coaching.facts.verdict),
    played_san,
    best_san: best?.san ?? null,
    principal_variation: principalVariation,
    named_moves: namedMoves,
  };
}

type FollowupFacts = Awaited<ReturnType<typeof followupCoaching>>;

export function followupContradiction(text: string, classification: Classification, lang: Language, facts: FollowupFacts) {
  const sanWithoutCheck = (san: string) => san.replace(/[+#]$/, "");
  const played = sanWithoutCheck(facts.played_san);
  const alternatives = new Set([facts.best_san ?? "", ...facts.named_moves.filter(({ legal }) => legal).map(({ san }) => san)].map(sanWithoutCheck));
  const sentences = text.trim().split(/(?<=[.!?…؟])\s+|\n+/u);
  for (const [index, sentence] of sentences.entries()) {
    const moves = [...sentence.matchAll(SAN_TOKEN)].map(([san]) => sanWithoutCheck(san));
    // A follow-up can lead with the alternative and return to the verdict
    // later. Apply the original verdict only to the move it describes.
    const aboutPlayedMove = moves.includes(played) || (index === 0 && !moves.some((san) => alternatives.has(san)));
    if (!aboutPlayedMove) continue;
    const conflict = contradiction(sentence, classification, lang);
    if (conflict) return conflict;
  }
  return null;
}

export function followupFallback(facts: FollowupFacts, lang: Language): string {
  const labels = wording[lang];
  if (facts.named_moves.length) {
    return facts.named_moves.map((move) => {
      if (!move.legal) return `${move.san} — ${labels.illegal}`;
      if (!move.evaluation) return `${move.san} — ${labels.unavailable}`;
      const line = [move.best_reply, ...move.continuation].filter(Boolean).join(", ");
      return `${move.san} — ${move.evaluation}.${line ? ` ${labels.line}: ${line}.` : ""}`;
    }).join(" ");
  }
  const plain = fallbackText(facts, lang);
  const line = facts.principal_variation.join(", ");
  return line ? `${plain} ${labels.line}: ${line}.` : plain;
}
