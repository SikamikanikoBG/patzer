import { Chess, type Move } from "chess.js";
import { cpToWinPct } from "../chess/classifier.js";
import type { Audience, Language } from "../types.js";
import { evaluateCoachPositions, explainCoaching, fallbackText, naturalLine, type EngineLine } from "./coaching.js";
import type { ExplainParams } from "./explain.js";
import { evaluationStateNatural } from "./facts-utils.js";
import { pvToNaturalSan, sanToNatural } from "./moves.js";

const SAN_TOKEN = /(?<![\p{L}\p{N}])(?:[O0]-[O0](?:-[O0])?|[KQRBN](?:[a-h][1-8]?|[1-8])?x?[a-h][1-8]|(?:[a-h]x)?[a-h][1-8](?:=?[QRBN])?)[+#]?(?![\p{L}\p{N}])/gu;

const wording = {
  en: { white: "White", black: "Black", illegal: "That move isn't legal here.", unavailable: "I don't have an engine line for that move.", line: "Engine line" },
  bg: { white: "Белите", black: "Черните", illegal: "Този ход не е позволен в тази позиция.", unavailable: "Нямам вариант от двигателя за този ход.", line: "Вариант на двигателя" },
  es: { white: "Blancas", black: "Negras", illegal: "Esa jugada no es legal aquí.", unavailable: "No tengo una variante del motor para esa jugada.", line: "Variante del motor" },
  de: { white: "Weiß", black: "Schwarz", illegal: "Dieser Zug ist hier nicht erlaubt.", unavailable: "Für diesen Zug habe ich keine Engine-Variante.", line: "Engine-Variante" },
  ru: { white: "Белые", black: "Чёрные", illegal: "В этой позиции такой ход невозможен.", unavailable: "У меня нет варианта движка для этого хода.", line: "Вариант движка" },
  fr: { white: "Les blancs", black: "Les noirs", illegal: "Ce coup n’est pas légal dans cette position.", unavailable: "Je n’ai pas de variante du moteur pour ce coup.", line: "Variante du moteur" },
  uk: { white: "Білі", black: "Чорні", illegal: "У цій позиції такий хід неможливий.", unavailable: "Я не маю варіанта рушія для цього ходу.", line: "Варіант рушія" },
  ar: { white: "الأبيض", black: "الأسود", illegal: "هذه النقلة غير قانونية هنا.", unavailable: "ليست لدي متابعة من المحرّك لهذه النقلة.", line: "متابعة المحرّك" },
} satisfies Record<Language, { white: string; black: string; illegal: string; unavailable: string; line: string }>;

function readMove(fen: string, san: string): Move | null {
  try {
    return new Chess(fen).move(san.replaceAll("0", "O"), { strict: true });
  } catch {
    return null;
  }
}

function terminalLine(board: Chess): EngineLine | null {
  if (board.isCheckmate()) return { cp: null, mate: board.turn() === "w" ? -1 : 1, pv: [] };
  if (board.isDraw()) return { cp: 0, mate: null, pv: [] };
  return null;
}

export async function followupCoaching(params: ExplainParams, question: string, userId: number, lang: Language, aud: Audience) {
  const { fen, played_san, best_san, classification } = params;
  const moverIsWhite = new Chess(fen).turn() === "w";
  const coaching = await explainCoaching({
    fen, played_san, best_san, classification, userId, ownMove: params.user_perspective ?? false,
  }, lang, aud);
  const labels = wording[lang];
  const side = (ply: number) => ((ply % 2 === 0) === moverIsWhite ? labels.white : labels.black);

  const named = new Map<string, Move | null>();
  for (const token of question.matchAll(SAN_TOKEN)) {
    const move = readMove(fen, token[0]);
    named.set(move?.san ?? token[0], move);
  }
  const best = coaching.bestSan ? readMove(fen, coaching.bestSan) : null;
  const suppliedPv = params.pv_san ?? [];
  const suppliedBest = suppliedPv[0] ? readMove(fen, suppliedPv[0])?.san : undefined;
  const suppliedLine = suppliedBest && suppliedBest === best?.san
    ? pvToNaturalSan(suppliedPv, fen, lang, aud, 8).map((move, ply) => `${side(ply)} — ${move}`)
    : [];

  const positions = new Map<string, EngineLine | null>();
  for (const move of named.values()) {
    if (!move) continue;
    if (move.san === best?.san && coaching.bestLine) {
      positions.set(move.after, { ...coaching.bestLine, pv: coaching.bestLine.pv.slice(1) });
    } else {
      positions.set(move.after, terminalLine(new Chess(move.after)));
    }
  }
  // Play may supply neither a PV nor a best move seen in this depth's top
  // lines. In that case search after the explained best move as well.
  if (best && !coaching.bestLine && (positions.size || suppliedLine.length === 0)) {
    positions.set(best.after, terminalLine(new Chess(best.after)));
  }
  const toSearch = [...positions].filter(([, line]) => !line).map(([fen]) => ({ fen, n: 1 }));
  const lines = await evaluateCoachPositions(toSearch);
  toSearch.forEach(({ fen }, i) => positions.set(fen, lines[i]?.[0] ?? null));

  const bestReply = best ? positions.get(best.after) : null;
  const bestScore = coaching.bestLine ?? bestReply;
  const enginePv = coaching.bestLine
    ? naturalLine(fen, coaching.bestLine.pv, 8, lang, aud, side)
    : best && bestReply
      ? [`${side(0)} — ${sanToNatural(best.san, fen, lang, aud)}`, ...naturalLine(best.after, bestReply.pv, 7, lang, aud, (ply) => side(ply + 1))]
      : [];
  const principalVariation = suppliedLine.length >= enginePv.length ? suppliedLine : enginePv;
  const moverScore = (score: number) => moverIsWhite ? score : -score;
  const winPctForMover = (line: EngineLine | null | undefined) => {
    if (line?.mate != null) return moverScore(line.mate) > 0 ? 100 : 0;
    return line?.cp != null ? cpToWinPct(moverScore(line.cp)) : null;
  };
  const bestWinPct = winPctForMover(bestScore);
  const namedMoves = [...named].map(([san, move]) => {
    const analysis = move ? positions.get(move.after) : null;
    const replies = move && analysis ? naturalLine(move.after, analysis.pv, 4, lang, aud, (ply) => side(ply + 1)) : [];
    const winPct = winPctForMover(analysis);
    return {
      san,
      legal: !!move,
      natural: move ? sanToNatural(move.san, fen, lang, aud) : null,
      evaluation: winPct === null ? null : evaluationStateNatural(winPct, lang),
      mate_for_mover: analysis?.mate == null ? null : moverScore(analysis.mate),
      centipawn_change_vs_best: analysis?.cp != null && bestScore?.cp != null ? moverScore(analysis.cp - bestScore.cp) : null,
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

export function followupFallback(facts: Awaited<ReturnType<typeof followupCoaching>>, lang: Language): string {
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
