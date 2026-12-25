import { Chess, type Color, type PieceSymbol } from "chess.js";
import { cpToWinPct } from "../chess/classifier.js";
import type { Audience, Language } from "../types.js";
import { evaluationStateNatural } from "./facts-utils.js";
import { deForm, frForm, pieceNames, ruForm, ruPlural, ukForm, ukPlural } from "./locales.js";
import { sanToNatural } from "./moves.js";
import { VALUE } from "./tactics.js";

// What actually happens after a move. The coach used to look one ply ahead, so
// a move that loses a knight three moves later was "simply weaker than the best
// move", and a plain rook trade was told as "the opponent won material". Here an
// engine line is played out to a point where nothing is left to take back, and
// the coach is told how it ends: who took what, or mate. The same line is what
// Game Review plays on the board, so the words and the pieces always agree.

/** The longest line worth showing to a player, in plies … */
const MAX_PLIES = 6;
/** … unless pieces are still being taken at that point. */
const MAX_PLIES_IN_EXCHANGE = 12;

export interface StoryMove {
  san: string;
  from: string;
  to: string;
  /** Position after the move. */
  fen: string;
  /** Who plays it: "you", "the opponent", or the colour in someone else's game. */
  who: string;
  /** The move in words. */
  text: string;
}

export interface Story {
  /** Position the line starts from. */
  fen: string;
  moves: StoryMove[];
  /** How it ends, as a clause without a full stop. */
  result: string;
  /** What each colour is ahead by at the end, in pawns; mate counts as a king. */
  gain: Record<Color, number>;
}

/** "me" is the coach, when it plays the other side (see tryMove.ts). */
type Side = "you" | "opponent" | "me" | "white" | "black";

interface StoryText {
  side: Record<Side, string>;
  /** "you take a knight" */
  takes: Record<Side, (pieces: string) => string>;
  mates: Record<Side, string>;
  but: string;
  and: string;
  even: string;
  nothing: string;
  /** Where that leaves the player, from evaluationStateNatural. */
  state: (s: string) => string;
  after: (result: string) => string;
  then: (result: string) => string;
  /** The move takes back what the other side has just captured. */
  takesBack: (piece: string) => string;
  pawns: (n: number) => string;
}

const TEXT: Record<Language, StoryText> = {
  en: {
    side: { you: "you", opponent: "the opponent", me: "I", white: "White", black: "Black" },
    takes: {
      you: (p) => `you win ${p}`, opponent: (p) => `the opponent wins ${p}`,
      me: (p) => `I win ${p}`,
      white: (p) => `White wins ${p}`, black: (p) => `Black wins ${p}`,
    },
    mates: { you: "you give checkmate", me: "I give checkmate", opponent: "the opponent gives checkmate", white: "White gives checkmate", black: "Black gives checkmate" },
    but: ", and in return ", and: " and ",
    even: "the pieces are traded evenly", nothing: "nobody loses a piece right away",
    state: (s) => `your position is then: ${s}`,
    after: (r) => `What happens next: ${r}.`, then: (r) => `Then ${r}.`,
    takesBack: (p) => `this takes back: the other side had just captured ${p}`, pawns: (n) => `${n} pawns`,
  },
  bg: {
    side: { you: "ти", opponent: "противникът", me: "аз", white: "белите", black: "черните" },
    takes: {
      you: (p) => `ти печелиш ${p}`, opponent: (p) => `противникът ти взема ${p}`,
      me: (p) => `аз ти вземам ${p}`,
      white: (p) => `белите печелят ${p}`, black: (p) => `черните печелят ${p}`,
    },
    mates: { you: "ти даваш мат", me: "аз давам мат", opponent: "противникът дава мат", white: "белите дават мат", black: "черните дават мат" },
    but: ", а в замяна ", and: " и ",
    even: "фигурите се разменят поравно", nothing: "никой не губи фигура веднага",
    state: (s) => `положението за теб е ${s}`,
    after: (r) => `Ето какво става нататък: ${r}.`, then: (r) => `Тогава ${r}.`,
    takesBack: (p) => `това е взимане обратно: другата страна току-що взе ${p}`, pawns: (n) => `${n} пешки`,
  },
  es: {
    side: { you: "tú", opponent: "el rival", me: "yo", white: "las blancas", black: "las negras" },
    takes: {
      you: (p) => `ganas ${p}`, opponent: (p) => `el rival te gana ${p}`,
      me: (p) => `yo te gano ${p}`,
      white: (p) => `las blancas ganan ${p}`, black: (p) => `las negras ganan ${p}`,
    },
    mates: { you: "das jaque mate", me: "yo doy jaque mate", opponent: "el rival da jaque mate", white: "las blancas dan jaque mate", black: "las negras dan jaque mate" },
    but: ", y a cambio ", and: " y ",
    even: "las piezas se cambian por igual", nothing: "nadie pierde una pieza enseguida",
    state: (s) => `tu posición queda: ${s}`,
    after: (r) => `Lo que pasa después: ${r}.`, then: (r) => `Entonces ${r}.`,
    takesBack: (p) => `esto recaptura: el otro bando acababa de capturar ${p}`, pawns: (n) => `${n} peones`,
  },
  de: {
    side: { you: "du", opponent: "der Gegner", me: "ich", white: "Weiß", black: "Schwarz" },
    takes: {
      you: (p) => `du gewinnst ${p}`, opponent: (p) => `der Gegner gewinnt ${p}`,
      me: (p) => `ich gewinne ${p}`,
      white: (p) => `Weiß gewinnt ${p}`, black: (p) => `Schwarz gewinnt ${p}`,
    },
    mates: { you: "du setzt matt", me: "ich setze matt", opponent: "der Gegner setzt matt", white: "Weiß setzt matt", black: "Schwarz setzt matt" },
    but: ", und im Gegenzug: ", and: " und ",
    even: "die Figuren werden gleichwertig getauscht", nothing: "niemand verliert sofort eine Figur",
    state: (s) => `deine Stellung ist dann ${s}`,
    after: (r) => `So geht es weiter: ${r}.`, then: (r) => `Danach: ${r}.`,
    takesBack: (p) => `das ist ein Zurückschlagen: Die andere Seite hatte gerade ${p} geschlagen`, pawns: (n) => `${n} Bauern`,
  },
  ru: {
    side: { you: "ты", opponent: "соперник", me: "я", white: "белые", black: "чёрные" },
    takes: {
      you: (p) => `ты выигрываешь ${p}`, opponent: (p) => `соперник забирает у тебя ${p}`,
      me: (p) => `я забираю у тебя ${p}`,
      white: (p) => `белые выигрывают ${p}`, black: (p) => `чёрные выигрывают ${p}`,
    },
    mates: { you: "ты ставишь мат", me: "я ставлю мат", opponent: "соперник ставит мат", white: "белые ставят мат", black: "чёрные ставят мат" },
    but: ", а взамен ", and: " и ",
    even: "фигуры размениваются поровну", nothing: "никто сразу не теряет фигуру",
    state: (s) => `итог для тебя: ${s}`,
    after: (r) => `Вот что будет дальше: ${r}.`, then: (r) => `Тогда ${r}.`,
    takesBack: (p) => `это взятие в ответ: другая сторона только что забрала ${p}`, pawns: (n) => `${n} ${ruPlural(n, "пешка", "пешки", "пешек")}`,
  },
  fr: {
    side: { you: "vous", opponent: "l'adversaire", me: "moi", white: "les Blancs", black: "les Noirs" },
    takes: {
      you: (p) => `vous gagnez ${p}`, opponent: (p) => `l'adversaire vous prend ${p}`,
      me: (p) => `je vous prends ${p}`,
      white: (p) => `les Blancs gagnent ${p}`, black: (p) => `les Noirs gagnent ${p}`,
    },
    mates: { you: "vous faites échec et mat", me: "je fais échec et mat", opponent: "l'adversaire fait échec et mat", white: "les Blancs font échec et mat", black: "les Noirs font échec et mat" },
    but: ", et en échange ", and: " et ",
    even: "les pièces s'échangent à égalité", nothing: "personne ne perd de pièce tout de suite",
    state: (s) => `bilan pour vous : ${s}`,
    after: (r) => `Voici la suite : ${r}.`, then: (r) => `Ensuite, ${r}.`,
    takesBack: (p) => `c'est une reprise : l'autre camp venait de prendre ${p}`, pawns: (n) => `${n} pions`,
  },
  uk: {
    side: { you: "ти", opponent: "суперник", me: "я", white: "білі", black: "чорні" },
    takes: {
      you: (p) => `ти виграєш ${p}`, opponent: (p) => `суперник забирає в тебе ${p}`,
      me: (p) => `я забираю в тебе ${p}`,
      white: (p) => `білі виграють ${p}`, black: (p) => `чорні виграють ${p}`,
    },
    mates: { you: "ти ставиш мат", me: "я ставлю мат", opponent: "суперник ставить мат", white: "білі ставлять мат", black: "чорні ставлять мат" },
    but: ", а натомість ", and: " і ",
    even: "фігури розмінюються порівну", nothing: "ніхто одразу не втрачає фігуру",
    state: (s) => `підсумок для тебе: ${s}`,
    after: (r) => `Ось що буде далі: ${r}.`, then: (r) => `Тоді ${r}.`,
    takesBack: (p) => `це взяття у відповідь: інша сторона щойно забрала ${p}`, pawns: (n) => `${n} ${ukPlural(n, "пішак", "пішаки", "пішаків")}`,
  },
  ar: {
    side: { you: "أنت", opponent: "الخصم", me: "أنا", white: "الأبيض", black: "الأسود" },
    takes: {
      you: (p) => `تكسب أنت ${p}`, opponent: (p) => `يكسب الخصم منك ${p}`,
      me: (p) => `أكسب أنا منك ${p}`,
      white: (p) => `يكسب الأبيض ${p}`, black: (p) => `يكسب الأسود ${p}`,
    },
    mates: { you: "تنفذ أنت كش مات", me: "أنفذ أنا كش مات", opponent: "ينفذ الخصم كش مات", white: "ينفذ الأبيض كش مات", black: "ينفذ الأسود كش مات" },
    but: "، وفي المقابل ", and: " و",
    even: "يتم تبادل القطع بالتساوي", nothing: "لا يخسر أحد قطعة فورًا",
    state: (s) => `وضعك بعدها: ${s}`,
    after: (r) => `هذا ما يحدث بعد ذلك: ${r}.`, then: (r) => `عندها ${r}.`,
    takesBack: (p) => `هذا استرداد: كان الطرف الآخر قد أخذ للتو ${p}`, pawns: (n) => `${n} بيادق`,
  },
  fa: {
    side: { you: "تو", opponent: "حریف", me: "من", white: "سفید", black: "سیاه" },
    takes: {
      you: (p) => `تو ${p} می‌بری`, opponent: (p) => `حریف از تو ${p} می‌برد`,
      me: (p) => `من از تو ${p} می‌برم`,
      white: (p) => `سفید ${p} می‌برد`, black: (p) => `سیاه ${p} می‌برد`,
    },
    mates: { you: "تو مات می‌کنی", me: "من مات می‌کنم", opponent: "حریف مات می‌کند", white: "سفید مات می‌کند", black: "سیاه مات می‌کند" },
    but: "، و در عوض ", and: " و ",
    even: "مهره‌ها برابر تعویض می‌شوند", nothing: "هیچ‌کس فوراً مهره‌ای از دست نمی‌دهد",
    state: (s) => `وضعیت تو بعد از آن: ${s}`,
    after: (r) => `ادامه‌اش این می‌شود: ${r}.`, then: (r) => `آن وقت ${r}.`,
    takesBack: (p) => `این پس گرفتن است: طرف مقابل تازه ${p} گرفته بود`, pawns: (n) => `${n} سرباز`,
  },
};

export const storyText = (lang: Language): StoryText => TEXT[lang] ?? TEXT.en;

/** One piece as the object of a sentence: "a knight", "коня", "einen Turm". */
export function pieceInList(type: PieceSymbol, lang: Language, aud: Audience): string {
  const name = pieceNames(lang, aud)[type.toUpperCase()]!;
  if (lang === "de") return deForm(name, "einAkk");
  if (lang === "fr") return frForm(name, "indef");
  if (lang === "ru") return ruForm(name, "acc");
  if (lang === "uk") return ukForm(name, "acc");
  if (lang === "en") return `a ${name}`;
  return name;
}

function pieceList(types: PieceSymbol[], lang: Language, aud: Audience): string {
  const counts = new Map<PieceSymbol, number>();
  for (const type of [...types].sort((a, b) => VALUE[b] - VALUE[a])) counts.set(type, (counts.get(type) ?? 0) + 1);
  const parts = [...counts].map(([type, n]) => (
    n === 1 ? pieceInList(type, lang, aud) : type === "p" ? storyText(lang).pawns(n) : `${pieceInList(type, lang, aud)} (×${n})`
  ));
  const last = parts.pop()!;
  return parts.length ? parts.join(", ") + storyText(lang).and + last : last;
}

/** Take out what was traded like for like (a bishop counts as a knight), so
 *  only what one side is really ahead by is left. */
export function netCaptures(a: PieceSymbol[], b: PieceSymbol[]): [PieceSymbol[], PieceSymbol[]] {
  const left = [...a];
  const right = [...b];
  const cancel = (same: (x: PieceSymbol, y: PieceSymbol) => boolean) => {
    for (let i = left.length - 1; i >= 0; i--) {
      const j = right.findIndex((y) => same(left[i]!, y));
      if (j < 0) continue;
      left.splice(i, 1);
      right.splice(j, 1);
    }
  };
  cancel((x, y) => x === y);
  cancel((x, y) => VALUE[x] === VALUE[y]);
  return [left, right];
}

export interface StoryInput {
  fen: string;
  /** The line in SAN, starting with the move being explained. */
  line: string[];
  /** The move played just before, when known: if it captured something, the
   *  line starts in the middle of a trade and taking back is not a gain. */
  previous?: { fen: string; san: string } | null;
  /** The player's colour, or null in someone else's game. */
  player: Color | null;
  /** Engine score of the line for the player, in centipawns. */
  playerCp?: number | null;
  /** The coach plays the other side, so it says "I", not "the opponent". */
  coachPlays?: boolean;
}

/** Play the line out and say how it ends. Null when nothing in it can be played. */
export function tellStory(input: StoryInput, lang: Language, aud: Audience): Story | null {
  const T = storyText(lang);
  let board: Chess;
  try {
    board = new Chess(input.fen);
  } catch {
    return null;
  }
  const sideOf = (c: Color): Side => (input.player === null ? (c === "w" ? "white" : "black") : c === input.player ? "you" : input.coachPlays ? "me" : "opponent");

  const moves: (StoryMove & { color: Color; captured?: PieceSymbol; settled: boolean })[] = [];
  for (const san of input.line.slice(0, MAX_PLIES_IN_EXCHANGE)) {
    if (moves.length >= MAX_PLIES && moves.at(-1)!.settled && !san.includes("x")) break;
    const before = board.fen();
    try {
      const m = board.move(san, { strict: false });
      moves.push({
        san: m.san, from: m.from, to: m.to, fen: board.fen(), who: T.side[sideOf(m.color)], text: sanToNatural(m.san, before, lang, aud),
        color: m.color, ...(m.captured ? { captured: m.captured } : {}),
        // Counting right after a capture that can be taken back would call the
        // first half of a trade a win. A check has to be answered first, too.
        settled: board.isCheckmate() || (!board.inCheck() && !(m.captured && board.attackers(m.to, board.turn()).length > 0)),
      });
    } catch {
      break;
    }
  }
  // Stop at the last settled position. A line with none ends in the middle of
  // something, and then nothing certain can be said about it.
  while (moves.length && !moves[moves.length - 1]!.settled) moves.pop();
  if (!moves.length) return null;

  const taken: Record<Color, PieceSymbol[]> = { w: [], b: [] };
  if (input.previous) {
    try {
      const m = new Chess(input.previous.fen).move(input.previous.san, { strict: false });
      if (m.captured && m.to === moves[0]!.to && moves[0]!.captured) taken[m.color].push(m.captured);
    } catch { /* not a legal move there: ignore it */ }
  }
  for (const m of moves) if (m.captured) taken[m.color].push(m.captured);

  const last = moves[moves.length - 1]!;
  const first: Color = input.player ?? "w";
  const second: Color = first === "w" ? "b" : "w";
  const sum = (types: PieceSymbol[]) => types.reduce((n, t) => n + VALUE[t], 0);
  const lead = sum(taken.w) - sum(taken.b);
  const gain: Record<Color, number> = { w: lead, b: lead === 0 ? 0 : -lead };
  let result: string;
  if (last.san.endsWith("#")) {
    result = T.mates[sideOf(last.color)];
    gain[last.color] = VALUE.k;
    gain[last.color === "w" ? "b" : "w"] = -VALUE.k;
  } else {
    const [a, b] = netCaptures(taken[first], taken[second]);
    const clause = (c: Color, types: PieceSymbol[]) => (types.length ? T.takes[sideOf(c)](pieceList(types, lang, aud)) : null);
    // The bigger gain first: it is what the line is about.
    const clauses = (sum(a) >= sum(b) ? [clause(first, a), clause(second, b)] : [clause(second, b), clause(first, a)]).filter(Boolean);
    result = clauses.length ? clauses.join(T.but) : taken.w.length ? T.even : T.nothing;
    if (input.player !== null && input.playerCp != null) {
      result += `; ${T.state(evaluationStateNatural(cpToWinPct(input.playerCp), lang))}`;
    }
  }
  return {
    fen: input.fen,
    moves: moves.map(({ san, from, to, fen, who, text }) => ({ san, from, to, fen, who, text })),
    result,
    gain,
  };
}

/** The story as FACTS for the model: the moves in order, and how it ends. */
export function storyFacts(story: Story | null): { moves: string[]; result: string } | null {
  return story && { moves: story.moves.map((m) => `${m.who} — ${m.text}`), result: story.result };
}
