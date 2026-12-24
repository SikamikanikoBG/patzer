// Per-game written Game Review — chess.com Game Report parity.
// Composes Stockfish analysis + ECO + key moments + AI prose into a single
// structured document. Each LLM call is small (< 1.5k tokens) so weak local
// models (gemma2:2b, qwen2.5:3b) reliably hold the JSON schema.
//
// v2 (chess.com parity pass):
// - Slot-fills each prose field into {title, what_happened, why_it_matters,
//   what_to_learn} instead of asking for "3-4 sentences of analysis". The
//   slot-fill cuts hallucination dramatically on small models — see
//   .claude/specs/coach.md §9.5.
// - Renders moves natural-language in the requested LANGUAGE (Bulgarian
//   reviews no longer leak English piece names). Spec bug §9.2.
// - Persona/Hard-Rules system prompt comes from prompts.ts and is woven into
//   the JSON_HARD block as a single numbered rule list (R10 is "respond in
//   JSON"). Spec §9.7, §9.8.
//
// v4 (whose move, and something to say):
// - Every move in FACTS says who played it. A key moment that was the
//   opponent's move is described as the opponent's — what it gave the player
//   and whether they took the chance — never as "you played …".
// - Key moments get the coach's deterministic facts (coaching.ts): what the
//   move allowed, the best answer to it, the better move and what it does.
// - The summary gets the story of the game instead of bare numbers: the
//   result, the turning point, the player's costliest moves with the better
//   ones, their best finds, the opponent's gifts, the weakest phase. The task
//   forbids re-stating accuracy/Elo (the page already shows them).
//
// Pipeline (all calls are batched through the orchestrator below; emit
// `progress` events as each step finishes so the UI can render a stepper):
//   1. opening_lookup       — local, instant
//   2. phase:opening prose  — Ollama JSON
//   3. phase:middlegame     — Ollama JSON
//   4. phase:endgame        — Ollama JSON
//   5. moment:i for each    — Ollama JSON (3–5 calls)
//   6. summary              — Ollama JSON (skill_assessment + summary + opening_prose)
//
// Output is cached in `analyses.prose_json`, keyed by (scoring_version,
// prose_version, language, audience). Re-runs only when one of those changes.

import { chatJsonRetry } from './llm.js';
import { systemPrompt, sanToNatural, verdictPhrase, boardPiecesNatural } from './prompts.js';
import { explainCoaching, fallbackText } from './coaching.js';
import { storyText } from './story.js';
import { cpToWinPct } from '../chess/classifier.js';
import type { AnalysisResult, AnalyzedMove, Audience, Classification, GamePhase, KeyMomentSummary, Language } from '../types.js';

// Bump on every output-shape or prompt change so cached prose at the old
// version is invalidated.
// v2 = chess.com parity pass.
// v3 = anti-hallucination FACTS pass: piece inventory + win-prob in key moments.
// v4 = whose move it was; coaching facts in key moments; a summary with content.
// v5 = no numbers anywhere (R12); fallbacks explain from the coach's facts.
// v6 = key moments tell what follows the move and the better one, played out
//      to the end; everyday words instead of chess-report phrases.
export const REVIEW_PROSE_VERSION = 6;

// JSON-mode rule append-on. R10 in the consolidated 10-rule scheme. We use
// "R10:" numbering to extend prompts.ts's existing rule block cleanly.
//
// Every language-dependent string in this file lives in REVIEW_TEXT so adding
// a language is one table entry (same pattern as prompts.ts).
interface ReviewText {
  jsonHard: string;
  perspective: string;
  /** How FACTS names the mover: the player ("you") or their opponent. */
  you: string;
  opponent: string;
  result: Record<'win' | 'loss' | 'draw', string>;
  phase: Record<GamePhase, string>;
  keyMoment: string;
  taskPhase: (phase: string) => string;
  taskMomentOwn: string;
  taskMomentOpponent: string;
  taskSummary: string;
  // Used when the model can't answer. Built from the deterministic facts and
  // never from numbers: "the cost was 6.2 pawns" teaches a beginner nothing.
  fallbackPhaseClean: (phase: string) => string;
  fallbackPhaseCostly: (phase: string, move: number, played: string, better: string | null) => string;
  fallbackMomentOpponent: (move: number, verdict: string) => string;
  fallbackTurn: (move: number, by: string, played: string, verdict: string) => string;
  fallbackFix: (move: number, played: string, better: string) => string;
  fallbackClean: string;
  fallbackHabit: string;
  fallbackOpening: (name: string) => string;
}

const MOMENT_SCHEMA = `Schema: { "title": string, "what_happened": string, "why_it_matters": string, "what_to_learn": string }`;

// How the coach talks, added after every review TASK. Written because the
// reviews said true but empty things ("a small inaccuracy that improves
// nothing") and read like a list of squares.
const VOICE: Record<Language, string> = {
  en: `HOW TO TALK: like a friend sitting next to the player at the board. Short, everyday sentences. Say what happens to the pieces: who takes what, which piece is left alone, where the king has to run. Name a square only when the sentence is unclear without it, and never as "from … to …": say "the queen comes close to the king", not "the queen from c2 to h7". Forbidden filler: "inaccuracy", "weaker move", "improves the position", "activity", "initiative", "loses significantly".`,
  bg: `КАК ДА ГОВОРИШ: като приятел, който седи до играча на дъската. Кратки, всекидневни изречения на правилен български, с членуване ("дамата", "коня ти"). Кажи какво се случва с фигурите: кой какво взема, коя фигура остава сама, накъде трябва да бяга царят. Споменавай поле само ако без него не се разбира, и никога като "от … на …": кажи "дамата влиза до царя", а не "дама от c2 на h7". Забранени празни приказки: "неточност", "по-слаб ход", "подобрява позицията", "активност", "инициатива", "губи значително".`,
  es: `CÓMO HABLAR: como un amigo sentado junto al jugador ante el tablero. Frases cortas y cotidianas. Di qué les pasa a las piezas: quién captura qué, qué pieza se queda sola, adónde tiene que huir el rey. Nombra una casilla solo si sin ella no se entiende, y nunca como "de … a …": di "la dama se acerca al rey", no "la dama de c2 a h7". Relleno prohibido: "imprecisión", "jugada más débil", "mejora la posición", "actividad", "iniciativa".`,
  de: `SO SPRICHST DU: wie ein Freund, der neben dem Spieler am Brett sitzt. Kurze, alltägliche Sätze. Sag, was mit den Figuren passiert: wer was schlägt, welche Figur allein bleibt, wohin der König laufen muss. Nenne ein Feld nur, wenn der Satz sonst unklar ist, und nie als "von … nach …": sag "die Dame kommt an den König heran", nicht "die Dame von c2 nach h7". Verbotene Floskeln: "Ungenauigkeit", "schwächerer Zug", "verbessert die Stellung", "Aktivität", "Initiative".`,
  ru: `КАК ГОВОРИТЬ: как друг, который сидит рядом с игроком за доской. Короткие, повседневные предложения. Скажи, что происходит с фигурами: кто что забирает, какая фигура остаётся одна, куда приходится бежать королю. Называй поле, только если без него непонятно, и никогда в виде "с … на …": скажи "ферзь подходит к королю", а не "ферзь с c2 на h7". Запрещённые пустые слова: "неточность", "более слабый ход", "улучшает позицию", "активность", "инициатива".`,
  fr: `COMMENT PARLER : comme un ami assis à côté du joueur devant l'échiquier, toujours en le vouvoyant. Des phrases courtes, de tous les jours. Dites ce qui arrive aux pièces : qui prend quoi, quelle pièce reste seule, où le roi doit fuir. Ne nommez une case que si la phrase n'est pas claire sans elle, et jamais sous la forme « de … à … » : dites « la dame s'approche du roi », pas « la dame de c2 à h7 ». Remplissage interdit : « imprécision », « coup plus faible », « améliore la position », « activité », « initiative ».`,
  uk: `ЯК ГОВОРИТИ: як друг, що сидить поруч із гравцем за дошкою. Короткі, буденні речення. Скажи, що відбувається з фігурами: хто що забирає, яка фігура лишається сама, куди доводиться тікати королю. Називай поле, лише якщо без нього незрозуміло, і ніколи у вигляді "з … на …": скажи "ферзь підходить до короля", а не "ферзь з c2 на h7". Заборонені порожні слова: "неточність", "слабший хід", "покращує позицію", "активність", "ініціатива".`,
  ar: `كيف تتحدث: كصديق يجلس بجانب اللاعب أمام الرقعة. جمل قصيرة ويومية. قل ما يحدث للقطع: من يأخذ ماذا، وأي قطعة تبقى وحدها، وإلى أين يهرب الملك. لا تذكر مربعًا إلا إذا كانت الجملة غير واضحة بدونه، ولا تكتب أبدًا "من … إلى …": قل "تقترب الملكة من الملك". عبارات فارغة ممنوعة: "عدم دقة"، "نقلة أضعف"، "تحسن الوضعية"، "النشاط"، "المبادرة".`,
  fa: `چطور حرف بزنی: مثل دوستی که کنار بازیکن پای صفحه نشسته است. جمله‌های کوتاه و روزمره. بگو چه بر سر مهره‌ها می‌آید: چه کسی چه چیزی را می‌گیرد، کدام مهره تنها می‌ماند، شاه باید به کجا فرار کند. خانه را فقط وقتی نام ببر که جمله بدون آن روشن نیست، و هرگز به شکل «از … به …»: بگو «وزیر به شاه نزدیک می‌شود». حرف‌های توخالی ممنوع: «بی‌دقتی»، «حرکت ضعیف‌تر»، «موقعیت را بهتر می‌کند»، «فعالیت»، «ابتکار عمل».`,
};

// The two scenarios of a key moment. "result" is worked out from the played-out
// line; without this the model turned a rook trade into "won material".
const SCENARIOS: Record<Language, string> = {
  en: `THE TWO SCENARIOS: FACTS.moment.if_played is how the game goes on after this move, move by move, and "result" is how it ends. FACTS.moment.if_better is the same for the better move. In what_happened tell the first scenario as a little story, in why_it_matters the second. About pieces won or lost say ONLY what "result" says: if it says the pieces are traded or nobody loses a piece, never claim that a piece was lost, won or left unprotected. Never swap who wins and who loses: if "result" says "you win a pawn", the player WINS a pawn, even when it is the opponent's better move — then the player simply wins less.`,
  bg: `ДВАТА СЦЕНАРИЯ: FACTS.moment.if_played е как продължава играта след този ход, ход по ход, а "result" е как свършва. FACTS.moment.if_better е същото за по-добрия ход. В what_happened разкажи първия сценарий като малка история, а в why_it_matters — втория. За спечелени и загубени фигури казвай САМО това, което пише в "result": ако там пише, че фигурите се разменят или че никой не губи фигура, никога не твърди, че е загубена, спечелена или оставена без защита фигура. Никога не разменяй кой печели и кой губи: ако в "result" пише „ти печелиш пешка“, играчът ПЕЧЕЛИ пешка, дори това да е по-добрият ход на противника — тогава играчът просто печели по-малко.`,
  es: `LOS DOS ESCENARIOS: FACTS.moment.if_played es cómo sigue la partida tras esta jugada, paso a paso, y "result" es cómo acaba. FACTS.moment.if_better es lo mismo para la jugada mejor. En what_happened cuenta el primer escenario como una pequeña historia, en why_it_matters el segundo. Sobre piezas ganadas o perdidas di SOLO lo que dice "result": si dice que se cambian o que nadie pierde una pieza, nunca afirmes que una pieza se perdió, se ganó o quedó sin protección. Nunca cambies quién gana y quién pierde: si "result" dice que tú ganas un peón, el jugador GANA un peón, aunque sea la jugada mejor del rival; entonces simplemente gana menos.`,
  de: `DIE ZWEI SZENARIEN: FACTS.moment.if_played zeigt Zug für Zug, wie es nach diesem Zug weitergeht, und "result", wie es endet. FACTS.moment.if_better ist dasselbe für den besseren Zug. Erzähl in what_happened das erste Szenario als kleine Geschichte, in why_it_matters das zweite. Über gewonnene oder verlorene Figuren sag NUR, was in "result" steht: Steht dort, dass getauscht wird oder niemand eine Figur verliert, behaupte nie, eine Figur sei verloren, gewonnen oder ungedeckt. Vertausche nie, wer gewinnt und wer verliert: Steht in "result", dass du einen Bauern gewinnst, dann GEWINNT der Spieler einen Bauern, auch beim besseren Zug des Gegners — er gewinnt dann nur weniger.`,
  ru: `ДВА СЦЕНАРИЯ: FACTS.moment.if_played — как игра идёт дальше после этого хода, ход за ходом, а "result" — чем всё кончается. FACTS.moment.if_better — то же для лучшего хода. В what_happened расскажи первый сценарий как маленькую историю, в why_it_matters — второй. О выигранных и потерянных фигурах говори ТОЛЬКО то, что написано в "result": если там размен или никто не теряет фигуру, никогда не утверждай, что фигура потеряна, выиграна или осталась без защиты. Никогда не меняй местами, кто выигрывает и кто теряет: если в "result" сказано, что ты выигрываешь пешку, игрок ВЫИГРЫВАЕТ пешку, даже если это лучший ход соперника, — просто выигрывает меньше.`,
  fr: `LES DEUX SCÉNARIOS : FACTS.moment.if_played montre comment la partie continue après ce coup, coup par coup, et "result" comment cela finit. FACTS.moment.if_better est la même chose pour le meilleur coup. Dans what_happened, racontez le premier scénario comme une petite histoire, dans why_it_matters le second. Sur les pièces gagnées ou perdues, dites SEULEMENT ce que dit "result" : s'il parle d'échange ou dit que personne ne perd de pièce, n'affirmez jamais qu'une pièce est perdue, gagnée ou sans protection. N'inversez jamais qui gagne et qui perd : si "result" dit que vous gagnez un pion, le joueur GAGNE un pion, même avec le meilleur coup de l'adversaire ; il gagne simplement moins.`,
  uk: `ДВА СЦЕНАРІЇ: FACTS.moment.if_played — як гра йде далі після цього ходу, хід за ходом, а "result" — чим усе закінчується. FACTS.moment.if_better — те саме для кращого ходу. У what_happened розкажи перший сценарій як маленьку історію, у why_it_matters — другий. Про виграні й втрачені фігури кажи ЛИШЕ те, що написано в "result": якщо там розмін або ніхто не втрачає фігуру, ніколи не стверджуй, що фігуру втрачено, виграно чи лишено без захисту. Ніколи не міняй місцями, хто виграє і хто втрачає: якщо в "result" сказано, що ти виграєш пішака, гравець ВИГРАЄ пішака, навіть якщо це кращий хід суперника, — просто виграє менше.`,
  ar: `السيناريوهان: يبيّن FACTS.moment.if_played كيف تستمر المباراة بعد هذه النقلة خطوة بخطوة، و"result" كيف تنتهي. وFACTS.moment.if_better هو الشيء نفسه للنقلة الأفضل. احكِ السيناريو الأول كقصة قصيرة في what_happened، والثاني في why_it_matters. عن القطع المكتسبة أو المفقودة قل فقط ما ورد في "result": إذا ذكر تبادلًا أو أن أحدًا لا يخسر قطعة، فلا تدّعِ أبدًا أن قطعة ضاعت أو كُسبت أو بقيت دون حماية. لا تعكس أبدًا من يكسب ومن يخسر: إذا ذكر "result" أنك تكسب بيدقًا فاللاعب يكسب بيدقًا، حتى لو كانت هذه نقلة الخصم الأفضل؛ عندها يكسب أقل فقط.`,
  fa: `دو سناریو: FACTS.moment.if_played نشان می‌دهد بازی بعد از این حرکت، حرکت به حرکت، چطور ادامه پیدا می‌کند و "result" پایان آن است. FACTS.moment.if_better همان چیز برای حرکت بهتر است. در what_happened سناریوی اول را مثل یک داستان کوتاه تعریف کن و در why_it_matters دومی را. دربارهٔ مهره‌های برده یا باخته فقط همان را بگو که در "result" آمده: اگر آنجا تعویض است یا هیچ‌کس مهره‌ای از دست نمی‌دهد، هرگز ادعا نکن که مهره‌ای از دست رفته، برده شده یا بی‌دفاع مانده است. هرگز جای برنده و بازنده را عوض نکن: اگر در "result" آمده که تو یک سرباز می‌بری، بازیکن یک سرباز می‌برد، حتی اگر حرکت بهترِ حریف باشد؛ در آن صورت فقط کمتر می‌برد.`,
};

const REVIEW_TEXT: Record<Language, ReviewText> = {
  en: {
    jsonHard: `\n\nR10. Reply with EXACTLY ONE JSON object matching the schema in TASK. No prose outside the JSON. No markdown fences. No extra keys.`,
    perspective: 'you',
    you: 'you',
    opponent: 'the opponent',
    result: { win: 'you won', loss: 'you lost', draw: 'draw' },
    phase: { opening: 'opening', middlegame: 'middlegame', endgame: 'endgame' },
    keyMoment: 'Key moment',
    taskPhase: (phase) => `TASK: Describe how the player played the ${phase}, in 2-4 sentences, addressing them as "you".
- Moves in FACTS.moves with "by": "you" are the player's; "by": "the opponent" are the opponent's. Never call an opponent's move the player's.
- Name the concrete moves from FACTS.moves that mattered (in words, as given) and what they did — the good ones and the costly ones.
- End with one concrete thing to do better in this phase, based on FACTS.
- Do not repeat the accuracy number; the player already sees it.
Never mention missing data, FACTS or the engine — if there is little to say, say less.
Schema: { "prose": string }`,
    taskMomentOwn: `TASK: This key moment was the PLAYER's own move ("you"). Coach it. Slots:
- title: ≤6 words, no period at the end.
- what_happened: 1-2 sentences — what you played and what it did or allowed, using FACTS.moment.why and FACTS.moment.best_reply.
- why_it_matters: 1-2 sentences — the better move from FACTS.moment.better_move and what it would have achieved (or, for a good move, why it worked).
- what_to_learn: 1 sentence — the takeaway (FACTS.moment.takeaway if present).
${MOMENT_SCHEMA}`,
    taskMomentOpponent: `TASK: This key moment was the OPPONENT's move, not the player's. Never write "you played" about it. Slots:
- title: ≤6 words, no period at the end, about the opponent's move.
- what_happened: 1-2 sentences — what the opponent did and what it lets you do (FACTS.moment.if_played), and whether your real answer (FACTS.moment.your_answer) used it.
- why_it_matters: 1-2 sentences — what the OPPONENT should have played instead (FACTS.moment.better_move is their move, never yours) and what would have happened to you then (FACTS.moment.if_better).
- what_to_learn: 1 sentence — what to look for when the opponent does this.
${MOMENT_SCHEMA}`,
    taskSummary: `TASK: Write the coach's summary of this game for the player ("you"). Tell the story with the concrete facts:
- how the game was decided — FACTS.turning_point, naming the move in words and who played it;
- one thing you did well (FACTS.your_best_moves) and the most important thing to fix (FACTS.your_costliest_moves, with the better move);
- if FACTS.opponent_gifts is not empty, whether you used those chances.
Do NOT restate accuracy percentages, Elo or the classification counts — the player already sees them. No empty phrases like "control the tempo" or "fight for the initiative" unless FACTS backs them up.
Never mention missing data, FACTS or the engine — if there is little to say, say less.
Schema: { "summary": string (3-5 sentences), "skill_assessment": string (1 sentence: what this game shows about your level and the one habit that would lift it), "opening_prose": string (≤2 sentences on the opening) }`,
    fallbackPhaseClean: (phase) => `No serious mistakes in the ${phase}.`,
    fallbackPhaseCostly: (phase, n, played, better) => `In the ${phase}, the costly move was ${played} on move ${n}${better ? `; better was ${better}` : ''}.`,
    fallbackMomentOpponent: (move, verdict) => `On move ${move} the opponent played ${verdict}.`,
    fallbackTurn: (n, by, played, verdict) => `The game turned on move ${n} (${by}): ${played} — ${verdict}.`,
    fallbackFix: (n, played, better) => `The most important thing to fix: ${played} on move ${n} — better was ${better}.`,
    fallbackClean: 'No big mistakes from you in this game — keep checking every move like this.',
    fallbackHabit: 'The habit that helps most: before every move, check what the opponent can capture and every check they can give.',
    fallbackOpening: (name) => `You opened with ${name} — a solid choice.`,
  },
  ar: {
    jsonHard: `\n\nR10. أجب بكائن JSON واحد فقط مطابق للمخطط في TASK. لا نص خارج الكائن ولا Markdown ولا مفاتيح إضافية.`,
    perspective: 'أنت', you: 'أنت', opponent: 'الخصم',
    result: { win: 'لقد فزت', loss: 'لقد خسرت', draw: 'تعادل' },
    phase: { opening: 'الافتتاحية', middlegame: 'وسط اللعب', endgame: 'نهاية اللعب' },
    keyMoment: 'لحظة حاسمة',
    taskPhase: (phase) => `TASK: صف كيف لعب اللاعب مرحلة ${phase} في جملتين إلى أربع. خاطبه مباشرة. النقلات في FACTS.moves ذات "by": "أنت" هي نقلات اللاعب، وذات "by": "الخصم" نقلات الخصم. اذكر النقلات المهمة كما وردت بالكلمات وما حققته، واختم بأمر ملموس لتحسين هذه المرحلة. لا تكرر رقم الدقة ولا تذكر نقص البيانات أو FACTS أو المحرك.
Schema: { "prose": string }`,
    taskMomentOwn: `TASK: هذه اللحظة الحاسمة كانت نقلة اللاعب نفسه. title: ست كلمات على الأكثر دون نقطة. what_happened: جملة أو جملتان عما لعبته وما حققته أو سمحت به باستخدام FACTS.moment.why وFACTS.moment.best_reply. why_it_matters: جملة أو جملتان عن FACTS.moment.better_move وما تحققه أو سبب نجاح النقلة الجيدة. what_to_learn: جملة عن FACTS.moment.takeaway إن وُجد.
${MOMENT_SCHEMA}`,
    taskMomentOpponent: `TASK: هذه نقلة الخصم وليست نقلة اللاعب. لا تنسبها للاعب. title: ست كلمات على الأكثر دون نقطة. what_happened: جملة أو جملتان عما فعله الخصم وما يتيحه لك (FACTS.moment.if_played) وهل استفاد ردك الفعلي (FACTS.moment.your_answer) من ذلك. why_it_matters: جملة أو جملتان عما كان على الخصم أن يلعبه (FACTS.moment.better_move نقلته هو وليست نقلتك أبدًا) وما كان سيحدث لك عندها (FACTS.moment.if_better). what_to_learn: جملة عما يجب البحث عنه لاحقًا.
${MOMENT_SCHEMA}`,
    taskSummary: `TASK: اكتب ملخص المدرب مخاطبًا اللاعب. اشرح كيف حُسمت المباراة حسب FACTS.turning_point مع وصف النقلة ومن لعبها، وأمرًا أجدته حسب FACTS.your_best_moves وأهم ما ينبغي إصلاحه حسب FACTS.your_costliest_moves مع النقلة الأفضل. إن وُجدت FACTS.opponent_gifts فوضح هل استغللتها. لا تكرر نسب الدقة أو التصنيف أو أعداد التصنيفات. لا تستخدم عبارات عامة ما لم تدعمها FACTS. لا تذكر نقص البيانات أو FACTS أو المحرك.
Schema: { "summary": string (3-5 sentences), "skill_assessment": string (1 sentence), "opening_prose": string (≤2 sentences) }`,
    fallbackPhaseClean: (phase) => `لا أخطاء كبيرة في مرحلة ${phase}.`,
    fallbackPhaseCostly: (phase, n, played, better) => `في مرحلة ${phase} كانت النقلة المكلفة ${played} في النقلة رقم ${n}${better ? `؛ وكانت الأفضل ${better}` : ''}.`,
    fallbackMomentOpponent: (move, verdict) => `في النقلة رقم ${move} لعب الخصم ${verdict}.`,
    fallbackTurn: (n, by, played, verdict) => `تحولت المباراة في النقلة رقم ${n} (${by}): ${played} — ${verdict}.`,
    fallbackFix: (n, played, better) => `أهم ما ينبغي إصلاحه: ${played} في النقلة رقم ${n} — الأفضل ${better}.`,
    fallbackClean: 'لم ترتكب أخطاء كبيرة في هذه المباراة — واصل التحقق من كل نقلة بهذه الطريقة.',
    fallbackHabit: 'أفضل عادة: قبل كل نقلة، تحقق مما يمكن للخصم أخذه وكل كش يمكنه توجيهه.',
    fallbackOpening: (name) => `بدأت بافتتاحية ${name} — اختيار جيد.`,
  },

  fa: {
    jsonHard: `\n\nR10. دقیقاً با یک شیء JSON مطابق طرح TASK پاسخ بده. هیچ متنی بیرون از JSON نباشد. بدون بلوک markdown. بدون کلید اضافه.`,
    perspective: 'تو',
    you: 'تو',
    opponent: 'حریف',
    result: { win: 'تو بردی', loss: 'تو باختی', draw: 'مساوی' },
    phase: { opening: 'گشایش', middlegame: 'وسط بازی', endgame: 'آخر بازی' },
    keyMoment: 'لحظهٔ کلیدی',
    taskPhase: (phase) => `TASK: در ۲ تا ۴ جمله توضیح بده بازیکن مرحلهٔ «${phase}» را چطور بازی کرد. او را «تو» خطاب کن.
- حرکت‌های FACTS.moves با "by": "تو" حرکت‌های بازیکن‌اند؛ با "by": "حریف" حرکت‌های حریف. هرگز حرکت حریف را به بازیکن نسبت نده.
- حرکت‌های مشخصی از FACTS.moves را که مهم بودند نام ببر (با کلمات، همان‌طور که آمده‌اند) و بگو چه کردند — هم خوب‌ها و هم پرهزینه‌ها.
- با یک کار مشخص که در این مرحله باید بهتر شود تمام کن، بر پایهٔ FACTS.
- عدد دقت را تکرار نکن؛ بازیکن خودش آن را می‌بیند.
هرگز از نبودِ داده، FACTS یا موتور حرف نزن — اگر حرف زیادی برای گفتن نیست، کمتر بگو.
طرح: { "prose": string }`,
    taskMomentOwn: `TASK: این لحظهٔ کلیدی حرکت خودِ بازیکن («تو») بود. مثل مربی درباره‌اش حرف بزن. فیلدها:
- title: حداکثر ۶ کلمه، بدون نقطه در پایان.
- what_happened: ۱ تا ۲ جمله — چه بازی کردی و آن حرکت چه کرد یا چه اجازه‌ای داد، با FACTS.moment.why و FACTS.moment.best_reply.
- why_it_matters: ۱ تا ۲ جمله — حرکت بهتر از FACTS.moment.better_move و اینکه چه به دست می‌آورد (یا اگر حرکت خوب بود، چرا جواب داد).
- what_to_learn: ۱ جمله — درسی که باید گرفت (FACTS.moment.takeaway اگر هست).
طرح: { "title": string, "what_happened": string, "why_it_matters": string, "what_to_learn": string }`,
    taskMomentOpponent: `TASK: این لحظهٔ کلیدی حرکت حریف بود، نه بازیکن. هرگز درباره‌اش ننویس «تو بازی کردی». فیلدها:
- title: حداکثر ۶ کلمه، بدون نقطه در پایان، دربارهٔ حرکت حریف.
- what_happened: ۱ تا ۲ جمله — حریف چه کرد و این چه امکانی به تو می‌دهد (FACTS.moment.if_played)، و اینکه جواب واقعی تو (FACTS.moment.your_answer) از آن استفاده کرد یا نه.
- why_it_matters: ۱ تا ۲ جمله — حریف باید چه بازی می‌کرد (FACTS.moment.better_move حرکت اوست، هرگز حرکت تو نیست) و آن وقت چه بر سر تو می‌آمد (FACTS.moment.if_better).
- what_to_learn: ۱ جمله — وقتی حریف چنین کاری می‌کند دنبال چه بگردی.
طرح: { "title": string, "what_happened": string, "why_it_matters": string, "what_to_learn": string }`,
    taskSummary: `TASK: جمع‌بندی مربی از این بازی را برای بازیکن («تو») بنویس. داستان بازی را با واقعیت‌های مشخص تعریف کن:
- بازی چطور تعیین شد — FACTS.turning_point، با نام بردن حرکت به کلمات و اینکه چه کسی آن را بازی کرد؛
- یک کاری که خوب انجام دادی (FACTS.your_best_moves) و مهم‌ترین چیزی که باید درست شود (FACTS.your_costliest_moves، همراه حرکت بهتر)؛
- اگر FACTS.opponent_gifts خالی نیست، اینکه از آن فرصت‌ها استفاده کردی یا نه.
درصد دقت، الو یا تعداد حرکت‌ها در هر دسته را تکرار نکن — بازیکن خودش آن‌ها را می‌بیند. جمله‌های توخالی مثل «کنترل تمپو» یا «نبرد برای ابتکار عمل» ننویس، مگر اینکه FACTS پشتشان باشد.
هرگز از نبودِ داده، FACTS یا موتور حرف نزن — اگر حرف زیادی برای گفتن نیست، کمتر بگو.
طرح: { "summary": string (۳ تا ۵ جمله), "skill_assessment": string (۱ جمله: این بازی دربارهٔ سطح تو چه نشان می‌دهد و آن یک عادتی که سطحت را بالا می‌برد), "opening_prose": string (حداکثر ۲ جمله دربارهٔ گشایش) }`,
    fallbackPhaseClean: (phase) => `در مرحلهٔ «${phase}» اشتباه جدی‌ای نبود.`,
    fallbackPhaseCostly: (phase, n, played, better) => `در مرحلهٔ «${phase}»، حرکت پرهزینه ${played} در حرکت ${n} بود${better ? `؛ بهتر بود ${better}` : ''}.`,
    fallbackMomentOpponent: (move, verdict) => `در حرکت ${move} حریف این را بازی کرد: ${verdict}.`,
    fallbackTurn: (n, by, played, verdict) => `بازی در حرکت ${n} (${by}) ورق خورد: ${played} — ${verdict}.`,
    fallbackFix: (n, played, better) => `مهم‌ترین چیزی که باید درست شود: ${played} در حرکت ${n} — بهتر بود ${better}.`,
    fallbackClean: 'در این بازی اشتباه بزرگی نکردی — همین‌طور هر حرکت را بررسی کن.',
    fallbackHabit: 'عادتی که بیشترین کمک را می‌کند: قبل از هر حرکت ببین حریف چه چیزی را می‌تواند بگیرد و چه کیش‌هایی می‌تواند بدهد.',
    fallbackOpening: (name) => `بازی را با ${name} شروع کردی — انتخابی محکم.`,
  },
  bg: {
    jsonHard: `\n\nR10. Отговори с ТОЧНО ЕДИН JSON обект според схемата в TASK. Без текст извън JSON. Без markdown. Без допълнителни ключове.`,
    perspective: 'ти',
    you: 'ти',
    opponent: 'противникът',
    result: { win: 'ти спечели', loss: 'ти загуби', draw: 'реми' },
    phase: { opening: 'дебют', middlegame: 'мителшпил', endgame: 'ендшпил' },
    keyMoment: 'Ключов момент',
    taskPhase: (phase) => `TASK: Опиши как играчът изигра фазата ${phase} в 2-4 изречения, като се обръщаш към него с "ти".
- Ходовете във FACTS.moves с "by": "ти" са на играча; с "by": "противникът" са на противника. Никога не приписвай ход на противника на играча.
- Назови конкретните ходове от FACTS.moves, които имаха значение (с думи, както са дадени), и какво направиха — и добрите, и скъпите.
- Завърши с едно конкретно нещо, което да подобри в тази фаза, според FACTS.
- Не повтаряй процента точност; играчът вече го вижда.
Никога не споменавай липсващи данни, FACTS или двигателя — ако няма много за казване, кажи по-малко.
Схема: { "prose": string }`,
    taskMomentOwn: `TASK: Този ключов момент е ход на САМИЯ играч ("ти"). Коучвай го. Слотове:
- title: ≤6 думи, без точка в края.
- what_happened: 1-2 изречения — какво изигра ти и какво направи или допусна ходът, по FACTS.moment.why и FACTS.moment.best_reply.
- why_it_matters: 1-2 изречения — по-добрият ход от FACTS.moment.better_move и какво щеше да постигне (или, при добър ход, защо проработи).
- what_to_learn: 1 изречение — изводът (FACTS.moment.takeaway, ако го има).
Схема: { "title": string, "what_happened": string, "why_it_matters": string, "what_to_learn": string }`,
    taskMomentOpponent: `TASK: Този ключов момент е ход на ПРОТИВНИКА, не на играча. Никога не пиши "ти изигра" за него. Слотове:
- title: ≤6 думи, без точка в края, за хода на противника.
- what_happened: 1-2 изречения — какво направи противникът и какво ти позволява това (FACTS.moment.if_played), и дали истинският ти отговор (FACTS.moment.your_answer) го използва.
- why_it_matters: 1-2 изречения — какво е трябвало да играе ПРОТИВНИКЪТ (FACTS.moment.better_move е негов ход, никога твой) и какво щеше да ти се случи тогава (FACTS.moment.if_better).
- what_to_learn: 1 изречение — какво да търсиш, когато противникът направи такова нещо.
Схема: { "title": string, "what_happened": string, "why_it_matters": string, "what_to_learn": string }`,
    taskSummary: `TASK: Напиши обобщението на треньора за тази партия към играча ("ти"). Разкажи историята с конкретните факти:
- как се реши партията — FACTS.turning_point, с назоваване на хода с думи и кой го изигра;
- едно нещо, което направи добре (FACTS.your_best_moves), и най-важното за поправяне (FACTS.your_costliest_moves, с по-добрия ход);
- ако FACTS.opponent_gifts не е празно — дали използва тези шансове.
НЕ повтаряй проценти точност, Elo или броя ходове по категории — играчът вече ги вижда. Без празни фрази като "контролираш темпото" или "борба за инициатива", освен ако FACTS ги подкрепя.
Никога не споменавай липсващи данни, FACTS или двигателя — ако няма много за казване, кажи по-малко.
Схема: { "summary": string (3-5 изречения), "skill_assessment": string (1 изречение: какво показва партията за нивото ти и единственият навик, който би го вдигнал), "opening_prose": string (≤2 изречения за дебюта) }`,
    fallbackPhaseClean: (phase) => `Без сериозни грешки в ${phase}а.`,
    fallbackPhaseCostly: (phase, n, played, better) => `В ${phase}а скъпият ход беше ${played} на ход ${n}${better ? `; по-добре беше ${better}` : ''}.`,
    fallbackMomentOpponent: (move, verdict) => `На ход ${move} противникът изигра ${verdict}.`,
    fallbackTurn: (n, by, played, verdict) => `Партията се обърна на ход ${n} (${by}): ${played} — ${verdict}.`,
    fallbackFix: (n, played, better) => `Най-важното за поправяне: ${played} на ход ${n} — по-добре беше ${better}.`,
    fallbackClean: 'Без големи грешки от теб в тази партия — продължавай да проверяваш всеки ход така.',
    fallbackHabit: 'Навикът, който помага най-много: преди всеки ход провери какво може да вземе противникът и всички шахове, които може да даде.',
    fallbackOpening: (name) => `Започна с ${name} — солиден избор.`,
  },
  es: {
    jsonHard: `\n\nR10. Responde con EXACTAMENTE UN objeto JSON que siga el esquema de TASK. Sin texto fuera del JSON. Sin bloques markdown. Sin claves adicionales.`,
    perspective: 'tú',
    you: 'tú',
    opponent: 'el rival',
    result: { win: 'ganaste', loss: 'perdiste', draw: 'tablas' },
    phase: { opening: 'apertura', middlegame: 'medio juego', endgame: 'final' },
    keyMoment: 'Momento clave',
    taskPhase: (phase) => `TASK: Describe cómo jugó el jugador la ${phase}, en 2-4 frases, tratándolo de "tú".
- Las jugadas de FACTS.moves con "by": "tú" son del jugador; con "by": "el rival", del rival. Nunca atribuyas al jugador una jugada del rival.
- Nombra las jugadas concretas de FACTS.moves que importaron (en palabras, tal como vienen) y qué hicieron: las buenas y las costosas.
- Termina con una cosa concreta que mejorar en esta fase, según FACTS.
- No repitas el porcentaje de precisión; el jugador ya lo ve.
Nunca menciones datos que faltan, FACTS ni el motor: si hay poco que decir, di menos.
Esquema: { "prose": string }`,
    taskMomentOwn: `TASK: Este momento clave fue una jugada del PROPIO jugador ("tú"). Entrénalo. Campos:
- title: ≤6 palabras, sin punto final.
- what_happened: 1-2 frases — qué jugaste y qué hizo o permitió, con FACTS.moment.why y FACTS.moment.best_reply.
- why_it_matters: 1-2 frases — la jugada mejor de FACTS.moment.better_move y qué habría logrado (o, si fue buena, por qué funcionó).
- what_to_learn: 1 frase — la lección (FACTS.moment.takeaway si existe).
Esquema: { "title": string, "what_happened": string, "why_it_matters": string, "what_to_learn": string }`,
    taskMomentOpponent: `TASK: Este momento clave fue una jugada del RIVAL, no del jugador. Nunca escribas "jugaste" sobre ella. Campos:
- title: ≤6 palabras, sin punto final, sobre la jugada del rival.
- what_happened: 1-2 frases — qué hizo el rival y qué te permite (FACTS.moment.if_played), y si tu respuesta real (FACTS.moment.your_answer) lo aprovechó.
- why_it_matters: 1-2 frases — qué debería haber jugado EL RIVAL (FACTS.moment.better_move es su jugada, nunca la tuya) y qué te habría pasado entonces (FACTS.moment.if_better).
- what_to_learn: 1 frase — qué buscar cuando el rival hace algo así.
Esquema: { "title": string, "what_happened": string, "why_it_matters": string, "what_to_learn": string }`,
    taskSummary: `TASK: Escribe el resumen del entrenador de esta partida para el jugador ("tú"). Cuenta la historia con los hechos concretos:
- cómo se decidió la partida — FACTS.turning_point, nombrando la jugada en palabras y quién la jugó;
- una cosa que hiciste bien (FACTS.your_best_moves) y lo más importante que corregir (FACTS.your_costliest_moves, con la jugada mejor);
- si FACTS.opponent_gifts no está vacío, si aprovechaste esas oportunidades.
NO repitas porcentajes de precisión, Elo ni los recuentos por categoría: el jugador ya los ve. Sin frases vacías como "controlas el ritmo" o "la lucha por la iniciativa" salvo que FACTS lo respalde.
Nunca menciones datos que faltan, FACTS ni el motor: si hay poco que decir, di menos.
Esquema: { "summary": string (3-5 frases), "skill_assessment": string (1 frase: qué muestra esta partida de tu nivel y el hábito que lo subiría), "opening_prose": string (≤2 frases sobre la apertura) }`,
    fallbackPhaseClean: (phase) => `Fase «${phase}»: sin errores serios.`,
    fallbackPhaseCostly: (phase, n, played, better) => `Fase «${phase}»: la jugada costosa fue ${played} en la jugada ${n}${better ? `; era mejor ${better}` : ''}.`,
    fallbackMomentOpponent: (move, verdict) => `En la jugada ${move} el rival jugó ${verdict}.`,
    fallbackTurn: (n, by, played, verdict) => `La partida cambió en la jugada ${n} (${by}): ${played} — ${verdict}.`,
    fallbackFix: (n, played, better) => `Lo más importante que corregir: ${played} en la jugada ${n}; era mejor ${better}.`,
    fallbackClean: 'Ningún error grande tuyo en esta partida: sigue revisando cada jugada así.',
    fallbackHabit: 'El hábito que más ayuda: antes de cada jugada, mira qué puede capturar el rival y todos los jaques que puede dar.',
    fallbackOpening: (name) => `Abriste con ${name}: una elección sólida.`,
  },
  de: {
    jsonHard: `\n\nR10. Antworte mit GENAU EINEM JSON-Objekt nach dem Schema in TASK. Kein Text außerhalb des JSON. Keine Markdown-Codeblöcke. Keine zusätzlichen Schlüssel.`,
    perspective: 'du',
    you: 'du',
    opponent: 'der Gegner',
    result: { win: 'du hast gewonnen', loss: 'du hast verloren', draw: 'remis' },
    phase: { opening: 'Eröffnung', middlegame: 'Mittelspiel', endgame: 'Endspiel' },
    keyMoment: 'Schlüsselmoment',
    taskPhase: (phase) => `TASK: Beschreibe in 2-4 Sätzen, wie der Spieler die Phase „${phase}“ gespielt hat. Duze ihn, aber ohne Begrüßung und ohne "du" als Anrede.
- Züge in FACTS.moves mit "by": "du" sind die des Spielers; mit "by": "der Gegner" die des Gegners. Schreib nie einen Zug des Gegners dem Spieler zu.
- Nenne die konkreten Züge aus FACTS.moves, die zählten (in Worten, wie angegeben), und was sie bewirkt haben — die guten und die teuren.
- Schließe mit einer konkreten Sache, die in dieser Phase besser gehen sollte, laut FACTS.
- Wiederhole die Genauigkeit nicht; der Spieler sieht sie schon.
Erwähne nie fehlende Daten, FACTS oder die Engine — wenn es wenig zu sagen gibt, sag weniger.
Schema: { "prose": string }`,
    taskMomentOwn: `TASK: Dieser Schlüsselmoment war ein Zug des Spielers SELBST ("du"). Coache ihn. Duze ihn, aber ohne Begrüßung und ohne "du" als Anrede. Felder:
- title: ≤6 Wörter, kein Punkt am Ende.
- what_happened: 1-2 Sätze — was gespielt wurde und was der Zug bewirkt oder erlaubt hat, mit FACTS.moment.why und FACTS.moment.best_reply.
- why_it_matters: 1-2 Sätze — der bessere Zug aus FACTS.moment.better_move und was er erreicht hätte (oder, bei einem guten Zug, warum er funktioniert hat).
- what_to_learn: 1 Satz — die Lehre (FACTS.moment.takeaway, falls vorhanden).
Schema: { "title": string, "what_happened": string, "why_it_matters": string, "what_to_learn": string }`,
    taskMomentOpponent: `TASK: Dieser Schlüsselmoment war ein Zug des GEGNERS, nicht des Spielers. Schreib nie "du hast gespielt" darüber. Felder:
- title: ≤6 Wörter, kein Punkt am Ende, über den Zug des Gegners.
- what_happened: 1-2 Sätze — was der Gegner getan hat und was dir das erlaubt (FACTS.moment.if_played), und ob deine echte Antwort (FACTS.moment.your_answer) es genutzt hat.
- why_it_matters: 1-2 Sätze — was der GEGNER hätte spielen sollen (FACTS.moment.better_move ist sein Zug, nie deiner) und was dir dann passiert wäre (FACTS.moment.if_better).
- what_to_learn: 1 Satz — worauf du achten solltest, wenn der Gegner so etwas spielt.
Schema: { "title": string, "what_happened": string, "why_it_matters": string, "what_to_learn": string }`,
    taskSummary: `TASK: Schreib die Zusammenfassung des Trainers zu dieser Partie für den Spieler. Duze ihn, aber ohne Begrüßung und ohne "du" als Anrede. Erzähl die Geschichte mit den konkreten Fakten:
- wie die Partie entschieden wurde — FACTS.turning_point, mit dem Zug in Worten und wer ihn gespielt hat;
- eine Sache, die gut war (FACTS.your_best_moves), und das Wichtigste zum Verbessern (FACTS.your_costliest_moves, mit dem besseren Zug);
- wenn FACTS.opponent_gifts nicht leer ist: ob diese Chancen genutzt wurden.
Wiederhole KEINE Genauigkeitswerte, Elo oder Zählungen nach Kategorie — der Spieler sieht sie schon. Keine leeren Phrasen wie "das Tempo kontrollieren" oder "Kampf um die Initiative", außer FACTS stützt sie.
Erwähne nie fehlende Daten, FACTS oder die Engine — wenn es wenig zu sagen gibt, sag weniger.
Schema: { "summary": string (3-5 Sätze), "skill_assessment": string (1 Satz: was die Partie über die Spielstärke zeigt und die eine Gewohnheit, die sie heben würde), "opening_prose": string (≤2 Sätze zur Eröffnung) }`,
    fallbackPhaseClean: (phase) => `Phase „${phase}“: keine ernsten Fehler.`,
    fallbackPhaseCostly: (phase, n, played, better) => `Phase „${phase}“: teuer war ${played} im ${n}. Zug${better ? `; besser war ${better}` : ''}.`,
    fallbackMomentOpponent: (move, verdict) => `Im ${move}. Zug spielte der Gegner ${verdict}.`,
    fallbackTurn: (n, by, played, verdict) => `Die Partie kippte im ${n}. Zug (${by}): ${played} — ${verdict}.`,
    fallbackFix: (n, played, better) => `Das Wichtigste zum Verbessern: ${played} im ${n}. Zug — besser war ${better}.`,
    fallbackClean: 'Keine großen Fehler in dieser Partie — prüf weiter jeden Zug so.',
    fallbackHabit: 'Die Gewohnheit, die am meisten hilft: Prüf vor jedem Zug, was der Gegner schlagen kann und welche Schachs er geben kann.',
    fallbackOpening: (name) => `Du hast mit ${name} eröffnet — eine solide Wahl.`,
  },
  ru: {
    jsonHard: `\n\nR10. Ответь РОВНО ОДНИМ JSON-объектом по схеме из TASK. Без текста вне JSON. Без markdown-блоков. Без лишних ключей.`,
    perspective: 'ты',
    you: 'ты',
    opponent: 'соперник',
    result: { win: 'ты выиграл', loss: 'ты проиграл', draw: 'ничья' },
    phase: { opening: 'дебют', middlegame: 'миттельшпиль', endgame: 'эндшпиль' },
    keyMoment: 'Ключевой момент',
    taskPhase: (phase) => `TASK: Опиши в 2-4 предложениях, как игрок провёл стадию «${phase}». Обращайся на "ты", без глаголов прошедшего времени с родом.
- Ходы в FACTS.moves с "by": "ты" — ходы игрока; с "by": "соперник" — ходы соперника. Никогда не приписывай игроку ход соперника.
- Назови конкретные ходы из FACTS.moves, которые имели значение (словами, как даны), и что они сделали — и удачные, и дорогие.
- Закончи одной конкретной вещью, которую стоит улучшить в этой стадии, по FACTS.
- Не повторяй процент точности: игрок его уже видит.
Никогда не упоминай недостающие данные, FACTS или движок — если сказать нечего, скажи меньше.
Схема: { "prose": string }`,
    taskMomentOwn: `TASK: Этот ключевой момент — ход САМОГО игрока ("ты"). Разбери его как тренер. Обращайся на "ты", без глаголов прошедшего времени с родом. Поля:
- title: ≤6 слов, без точки в конце.
- what_happened: 1-2 предложения — что сыграно и что ход сделал или допустил, по FACTS.moment.why и FACTS.moment.best_reply.
- why_it_matters: 1-2 предложения — лучший ход из FACTS.moment.better_move и чего бы он добился (или, если ход хороший, почему он сработал).
- what_to_learn: 1 предложение — вывод (FACTS.moment.takeaway, если есть).
Схема: { "title": string, "what_happened": string, "why_it_matters": string, "what_to_learn": string }`,
    taskMomentOpponent: `TASK: Этот ключевой момент — ход СОПЕРНИКА, а не игрока. Никогда не пиши о нём "ты сыграл". Поля:
- title: ≤6 слов, без точки в конце, о ходе соперника.
- what_happened: 1-2 предложения — что сделал соперник и что это тебе позволяет (FACTS.moment.if_played), и использует ли это твой настоящий ответ (FACTS.moment.your_answer).
- why_it_matters: 1-2 предложения — как надо было сыграть СОПЕРНИКУ (FACTS.moment.better_move — его ход, никогда не твой) и что тогда было бы с тобой (FACTS.moment.if_better).
- what_to_learn: 1 предложение — на что смотреть, когда соперник так делает.
Схема: { "title": string, "what_happened": string, "why_it_matters": string, "what_to_learn": string }`,
    taskSummary: `TASK: Напиши итог тренера по этой партии для игрока ("ты"), без глаголов прошедшего времени с родом. Расскажи историю на конкретных фактах:
- как решилась партия — FACTS.turning_point, назови ход словами и кто его сделал;
- одна удачная вещь (FACTS.your_best_moves) и самое важное, что исправить (FACTS.your_costliest_moves, с лучшим ходом);
- если FACTS.opponent_gifts не пуст — использованы ли эти шансы.
НЕ повторяй проценты точности, Эло и количество ходов по категориям — игрок их уже видит. Без пустых фраз вроде "контроль темпа" или "борьба за инициативу", если FACTS этого не подтверждает.
Никогда не упоминай недостающие данные, FACTS или движок — если сказать нечего, скажи меньше.
Схема: { "summary": string (3-5 предложений), "skill_assessment": string (1 предложение: что партия говорит об уровне и какая одна привычка его поднимет), "opening_prose": string (≤2 предложения о дебюте) }`,
    fallbackPhaseClean: (phase) => `Стадия «${phase}»: без серьёзных ошибок.`,
    fallbackPhaseCostly: (phase, n, played, better) => `Стадия «${phase}»: дорогой ход — ${played} на ${n}-м ходу${better ? `; лучше было ${better}` : ''}.`,
    fallbackMomentOpponent: (move, verdict) => `На ${move}-м ходу соперник сыграл: ${verdict}.`,
    fallbackTurn: (n, by, played, verdict) => `Партия перевернулась на ${n}-м ходу (${by}): ${played} — ${verdict}.`,
    fallbackFix: (n, played, better) => `Главное, что исправить: ${played} на ${n}-м ходу — лучше было ${better}.`,
    fallbackClean: 'В этой партии без больших ошибок — продолжай так же проверять каждый ход.',
    fallbackHabit: 'Привычка, которая помогает больше всего: перед каждым ходом проверь, что может взять соперник и какие шахи он может дать.',
    fallbackOpening: (name) => `Дебют партии — ${name}: крепкий выбор.`,
  },
  fr: {
    jsonHard: `\n\nR10. Répondez avec EXACTEMENT UN objet JSON conforme au schéma de TASK. Pas de texte en dehors du JSON. Pas de blocs markdown. Pas de clés supplémentaires.`,
    perspective: 'vous',
    you: 'vous',
    opponent: "l'adversaire",
    result: { win: 'vous avez gagné', loss: 'vous avez perdu', draw: 'nulle' },
    phase: { opening: 'ouverture', middlegame: 'milieu de partie', endgame: 'finale' },
    keyMoment: 'Moment clé',
    taskPhase: (phase) => `TASK: Décrivez en 2 à 4 phrases comment le joueur a joué la phase « ${phase} », en le vouvoyant.
- Les coups de FACTS.moves avec "by": "vous" sont ceux du joueur ; avec "by": "l'adversaire", ceux de l'adversaire. N'attribuez jamais au joueur un coup de l'adversaire.
- Nommez les coups concrets de FACTS.moves qui ont compté (en mots, tels qu'ils sont donnés) et ce qu'ils ont fait — les bons comme les coûteux.
- Terminez par une chose concrète à améliorer dans cette phase, d'après FACTS.
- Ne répétez pas le pourcentage de précision ; le joueur le voit déjà.
Ne mentionnez jamais de données manquantes, FACTS ou le moteur — s'il y a peu à dire, dites moins.
Schéma : { "prose": string }`,
    taskMomentOwn: `TASK: Ce moment clé était un coup du joueur LUI-MÊME ("vous"). Coachez-le, en le vouvoyant. Champs :
- title : ≤6 mots, sans point final.
- what_happened : 1-2 phrases — ce que vous avez joué et ce que le coup a fait ou permis, avec FACTS.moment.why et FACTS.moment.best_reply.
- why_it_matters : 1-2 phrases — le meilleur coup de FACTS.moment.better_move et ce qu'il aurait apporté (ou, pour un bon coup, pourquoi il a marché).
- what_to_learn : 1 phrase — la leçon (FACTS.moment.takeaway s'il existe).
Schéma : { "title": string, "what_happened": string, "why_it_matters": string, "what_to_learn": string }`,
    taskMomentOpponent: `TASK: Ce moment clé était un coup de l'ADVERSAIRE, pas du joueur. N'écrivez jamais "vous avez joué" à son sujet. Vouvoyez le joueur. Champs :
- title : ≤6 mots, sans point final, sur le coup de l'adversaire.
- what_happened : 1-2 phrases — ce que l'adversaire a fait et ce que cela vous permet (FACTS.moment.if_played), et si votre vraie réponse (FACTS.moment.your_answer) en a profité.
- why_it_matters : 1-2 phrases — ce que L'ADVERSAIRE aurait dû jouer (FACTS.moment.better_move est son coup, jamais le vôtre) et ce qui vous serait arrivé alors (FACTS.moment.if_better).
- what_to_learn : 1 phrase — ce qu'il faut chercher quand l'adversaire fait cela.
Schéma : { "title": string, "what_happened": string, "why_it_matters": string, "what_to_learn": string }`,
    taskSummary: `TASK: Écrivez le bilan du coach sur cette partie pour le joueur, en le vouvoyant. Racontez l'histoire avec les faits concrets :
- comment la partie s'est décidée — FACTS.turning_point, en nommant le coup en mots et qui l'a joué ;
- une chose que vous avez bien faite (FACTS.your_best_moves) et la plus importante à corriger (FACTS.your_costliest_moves, avec le meilleur coup) ;
- si FACTS.opponent_gifts n'est pas vide, si vous avez saisi ces occasions.
Ne répétez PAS les pourcentages de précision, l'Elo ni le nombre de coups par catégorie — le joueur les voit déjà. Pas de phrases creuses comme "contrôler le tempo" ou "lutter pour l'initiative", sauf si FACTS les justifie.
Ne mentionnez jamais de données manquantes, FACTS ou le moteur — s'il y a peu à dire, dites moins.
Schéma : { "summary": string (3-5 phrases), "skill_assessment": string (1 phrase : ce que cette partie montre de votre niveau et la seule habitude qui le ferait monter), "opening_prose": string (≤2 phrases sur l'ouverture) }`,
    fallbackPhaseClean: (phase) => `Phase « ${phase} » : aucune erreur sérieuse.`,
    fallbackPhaseCostly: (phase, n, played, better) => `Phase « ${phase} » : le coup coûteux était ${played} au coup ${n}${better ? ` ; mieux valait ${better}` : ''}.`,
    fallbackMomentOpponent: (move, verdict) => `Au coup ${move}, l'adversaire a joué ${verdict}.`,
    fallbackTurn: (n, by, played, verdict) => `La partie a basculé au coup ${n} (${by}) : ${played} — ${verdict}.`,
    fallbackFix: (n, played, better) => `Le plus important à corriger : ${played} au coup ${n} — mieux valait ${better}.`,
    fallbackClean: 'Aucune grosse erreur de votre part dans cette partie — continuez à vérifier chaque coup ainsi.',
    fallbackHabit: "L'habitude qui aide le plus : avant chaque coup, regardez ce que l'adversaire peut prendre et tous les échecs qu'il peut donner.",
    fallbackOpening: (name) => `Vous avez ouvert avec ${name} — un choix solide.`,
  },
  uk: {
    jsonHard: `\n\nR10. Відповідай РІВНО ОДНИМ JSON-об’єктом за схемою з TASK. Без тексту поза JSON. Без markdown-блоків. Без зайвих ключів.`,
    perspective: 'ти',
    you: 'ти',
    opponent: 'суперник',
    result: { win: 'твоя перемога', loss: 'твоя поразка', draw: 'нічия' },
    phase: { opening: 'дебют', middlegame: 'мітельшпіль', endgame: 'ендшпіль' },
    keyMoment: 'Ключовий момент',
    taskPhase: (phase) => `TASK: Опиши у 2-4 реченнях, як гравець провів стадію «${phase}». Звертайся на "ти", без дієслів минулого часу з родом.
- Ходи у FACTS.moves з "by": "ти" — ходи гравця; з "by": "суперник" — ходи суперника. Ніколи не приписуй гравцеві хід суперника.
- Назви конкретні ходи з FACTS.moves, які мали значення (словами, як подано), і що вони зробили — і вдалі, і дорогі.
- Закінчи однією конкретною річчю, яку варто покращити в цій стадії, за FACTS.
- Не повторюй відсоток точності: гравець його вже бачить.
Ніколи не згадуй відсутні дані, FACTS чи рушій — якщо сказати мало що, скажи менше.
Схема: { "prose": string }`,
    taskMomentOwn: `TASK: Цей ключовий момент — хід САМОГО гравця ("ти"). Розбери його як тренер. Звертайся на "ти", без дієслів минулого часу з родом. Поля:
- title: ≤6 слів, без крапки в кінці.
- what_happened: 1-2 речення — що зіграно і що хід зробив або допустив, за FACTS.moment.why та FACTS.moment.best_reply.
- why_it_matters: 1-2 речення — кращий хід із FACTS.moment.better_move і чого б він досяг (або, якщо хід хороший, чому він спрацював).
- what_to_learn: 1 речення — висновок (FACTS.moment.takeaway, якщо є).
Схема: { "title": string, "what_happened": string, "why_it_matters": string, "what_to_learn": string }`,
    taskMomentOpponent: `TASK: Цей ключовий момент — хід СУПЕРНИКА, а не гравця. Ніколи не пиши про нього, що це хід гравця. Поля:
- title: ≤6 слів, без крапки в кінці, про хід суперника.
- what_happened: 1-2 речення — що зробив суперник і що це тобі дозволяє (FACTS.moment.if_played), і чи використовує це твоя справжня відповідь (FACTS.moment.your_answer).
- why_it_matters: 1-2 речення — як мав зіграти СУПЕРНИК (FACTS.moment.better_move — його хід, ніколи не твій) і що тоді було б із тобою (FACTS.moment.if_better).
- what_to_learn: 1 речення — на що звертати увагу, коли суперник так робить.
Схема: { "title": string, "what_happened": string, "why_it_matters": string, "what_to_learn": string }`,
    taskSummary: `TASK: Напиши підсумок тренера щодо цієї партії для гравця ("ти"), без дієслів минулого часу з родом. Розкажи історію на конкретних фактах:
- як вирішилася доля партії — FACTS.turning_point, назви хід словами і хто його зробив;
- одна вдала річ (FACTS.your_best_moves) і найважливіше, що варто виправити (FACTS.your_costliest_moves, із кращим ходом);
- якщо FACTS.opponent_gifts не порожній — чи використано ці шанси.
НЕ повторюй відсотки точності, Ело та кількість ходів за категоріями — гравець їх уже бачить. Без порожніх фраз на кшталт "контроль темпу" чи "боротьба за ініціативу", якщо FACTS цього не підтверджує.
Ніколи не згадуй відсутні дані, FACTS чи рушій — якщо сказати мало що, скажи менше.
Схема: { "summary": string (3-5 речень), "skill_assessment": string (1 речення: що партія каже про рівень і яка одна звичка його підніме), "opening_prose": string (≤2 речення про дебют) }`,
    fallbackPhaseClean: (phase) => `Стадія «${phase}»: без серйозних помилок.`,
    fallbackPhaseCostly: (phase, n, played, better) => `Стадія «${phase}»: дорогий хід — ${played} на ${n}-му ході${better ? `; краще було ${better}` : ''}.`,
    fallbackMomentOpponent: (move, verdict) => `На ${move}-му ході суперник зіграв: ${verdict}.`,
    fallbackTurn: (n, by, played, verdict) => `Партія перевернулася на ${n}-му ході (${by}): ${played} — ${verdict}.`,
    fallbackFix: (n, played, better) => `Найважливіше, що виправити: ${played} на ${n}-му ході — краще було ${better}.`,
    fallbackClean: 'У цій партії без великих помилок — і далі перевіряй кожен хід так.',
    fallbackHabit: 'Звичка, яка допомагає найбільше: перед кожним ходом перевір, що може взяти суперник і які шахи він може дати.',
    fallbackOpening: (name) => `Дебют партії — ${name}: надійний вибір.`,
  },
};

function reviewText(language: Language): ReviewText {
  return REVIEW_TEXT[language] ?? REVIEW_TEXT.en;
}

export interface PhaseProse {
  from_ply: number;
  to_ply: number;
  accuracy: number;
  acpl: number;
  prose: string;
}

export interface KeyMomentProse extends KeyMomentSummary {
  title: string;
  prose: string;
  /** Whether the move was the player's own (false: the opponent's). */
  by_user: boolean;
}

export interface GameReview {
  version: number;
  language: Language;
  audience: Audience;
  opening: { eco: string; name: string; prose: string } | null;
  summary: string;
  skill_assessment: string;
  phases: { opening: PhaseProse | null; middlegame: PhaseProse | null; endgame: PhaseProse | null };
  key_moments: KeyMomentProse[];
  /** Some parts were written without the model (it was unreachable). */
  degraded?: boolean;
}

export type ProgressEvent =
  | { step: 'opening' | 'phase:opening' | 'phase:middlegame' | 'phase:endgame' | 'summary'; done: number; total: number }
  | { step: 'moment'; index: number; done: number; total: number };

export interface BuildReviewArgs {
  pgn: string;
  analysis: AnalysisResult;
  language: Language;
  audience: Audience;
  userColor: 'white' | 'black';
  /** The player, for the coach's memory of their past games (optional). */
  userId?: number;
  onProgress?: (ev: ProgressEvent) => void;
  signal?: AbortSignal;
  /** How each key moment went on (move number and side → how it ends), filled
   *  in while the moments are written, so the summary tells the same story. */
  endings?: Map<string, string>;
  /** Called whenever a part had to be written without the model. */
  onFallback?: () => void;
}

function totalSteps(args: BuildReviewArgs): number {
  let n = 1; // opening lookup
  if (args.analysis.phase_split?.opening) n++;
  if (args.analysis.phase_split?.middlegame) n++;
  if (args.analysis.phase_split?.endgame) n++;
  n += args.analysis.key_moments.length;
  n += 1; // summary
  return n;
}

function joinSlots(...parts: (string | undefined | null)[]): string {
  return parts.map((s) => (s ?? '').trim()).filter(Boolean).join(' ');
}

const sideOf = (ply: number): 'white' | 'black' => (ply % 2 === 1 ? 'white' : 'black');
const moveNumber = (ply: number) => Math.ceil(ply / 2);

/** Win chance (0-100) before and after a move, for the side that played it. */
function moverWinPct(m: Pick<AnalyzedMove, 'ply' | 'eval_before_cp' | 'eval_after_cp'>): { before: number; after: number } {
  const white = sideOf(m.ply) === 'white';
  const pov = (cp: number | null) => (white ? cpToWinPct(cp ?? 0) : 100 - cpToWinPct(cp ?? 0));
  return { before: Math.round(pov(m.eval_before_cp)), after: Math.round(pov(m.eval_after_cp)) };
}

const BAD: Classification[] = ['inaccuracy', 'mistake', 'blunder', 'miss'];
const COSTLY: Classification[] = ['mistake', 'blunder', 'miss'];

/** One move in words for FACTS, with who played it. */
function describeMove(m: AnalyzedMove, userColor: 'white' | 'black', language: Language, audience: Audience) {
  const text = reviewText(language);
  const better = m.best_move_san && m.best_move_san !== m.san ? sanToNatural(m.best_move_san, m.fen_before, language, audience) : null;
  const by = sideOf(m.ply) === userColor ? text.you : text.opponent;
  return {
    move_number: moveNumber(m.ply),
    by,
    played: sanToNatural(m.san, m.fen_before, language, audience),
    verdict: verdictPhrase(m.classification, language),
    // Only for the player's own moves: next to an opponent's move the model read
    // it as something the player had missed.
    ...(better && by === text.you && BAD.includes(m.classification) ? { better_move: better } : {}),
  };
}

/** "1-0" / "0-1" / "1/2-1/2" from the PGN's Result tag, from the player's side. */
function resultFor(pgn: string, userColor: 'white' | 'black'): 'win' | 'loss' | 'draw' | null {
  const r = /\[Result\s+"([^"]+)"\]/.exec(pgn)?.[1];
  if (r === '1/2-1/2') return 'draw';
  if (r === '1-0') return userColor === 'white' ? 'win' : 'loss';
  if (r === '0-1') return userColor === 'black' ? 'win' : 'loss';
  return null;
}

async function callPhase(
  phase: GamePhase,
  data: { from_ply: number; to_ply: number; accuracy_white: number; accuracy_black: number; acpl_white: number; acpl_black: number },
  moves: AnalyzedMove[],
  language: Language,
  audience: Audience,
  userColor: 'white' | 'black',
  signal?: AbortSignal,
  userId?: number,
  onFallback?: () => void,
): Promise<PhaseProse> {
  const userAcc = userColor === 'white' ? data.accuracy_white : data.accuracy_black;
  const userAcpl = userColor === 'white' ? data.acpl_white : data.acpl_black;
  const oppAcc = userColor === 'white' ? data.accuracy_black : data.accuracy_white;
  const text = reviewText(language);
  const phaseLabelLocal = text.phase[phase];
  const slice = moves.filter((m) => m.ply >= data.from_ply && m.ply <= data.to_ply);

  // The moves that tell the phase's story: the player's notable ones (good
  // finds and costly ones) and the opponent's bigger errors, in game order.
  const notable = (m: AnalyzedMove) => sideOf(m.ply) === userColor
    ? ['brilliant', 'great', ...BAD].includes(m.classification)
    : COSTLY.includes(m.classification);
  const interesting = slice.filter(notable).slice(0, 8).map((m) => describeMove(m, userColor, language, audience));

  const facts = {
    lang: language,
    audience,
    perspective: text.perspective,
    phase: phaseLabelLocal,
    moves: interesting,
  };

  const sys = systemPrompt(audience, language) + text.jsonHard;
  const task = `FACTS:\n${JSON.stringify(facts, null, 2)}\n\n${text.taskPhase(phaseLabelLocal)}\n\n${VOICE[language] ?? VOICE.en}`;

  try {
    const result = await chatJsonRetry<{ prose?: string }>([
      { role: 'system', content: sys },
      { role: 'user', content: task },
    ], { temperature: 0.2, numPredict: 450, signal, purpose: 'review', userId });
    let prose = (result.prose ?? '').trim();
    if (!prose) { onFallback?.(); prose = fallbackPhase(phase, slice, userColor, language, audience); }
    return { from_ply: data.from_ply, to_ply: data.to_ply, accuracy: userAcc, acpl: userAcpl, prose };
  } catch {
    onFallback?.();
    return { from_ply: data.from_ply, to_ply: data.to_ply, accuracy: userAcc, acpl: userAcpl, prose: fallbackPhase(phase, slice, userColor, language, audience) };
  }
}

/** The phase without the model: the player's costliest move in it and the
 *  better one, or that there was no serious mistake. */
function fallbackPhase(phase: GamePhase, slice: AnalyzedMove[], userColor: 'white' | 'black', language: Language, audience: Audience): string {
  const text = reviewText(language);
  const worst = slice
    .filter((m) => sideOf(m.ply) === userColor && COSTLY.includes(m.classification))
    .sort((a, b) => (moverWinPct(b).before - moverWinPct(b).after) - (moverWinPct(a).before - moverWinPct(a).after))[0];
  if (!worst) return text.fallbackPhaseClean(text.phase[phase]);
  const d = describeMove(worst, userColor, language, audience);
  return text.fallbackPhaseCostly(text.phase[phase], d.move_number, d.played, d.better_move ?? null);
}

type StoryFacts = { moves: string[]; result: string } | null;

/** The FACTS for one key moment. Exported for tests. */
export async function keyMomentFacts(
  moment: KeyMomentSummary,
  moves: AnalyzedMove[],
  userColor: 'white' | 'black',
  language: Language,
  audience: Audience,
  userId?: number,
) {
  const text = reviewText(language);
  const byUser = moment.side === userColor;
  const played = sanToNatural(moment.san, moment.fen_before, language, audience);
  const best = moment.best_san && moment.best_san !== moment.san ? sanToNatural(moment.best_san, moment.fen_before, language, audience) : null;
  // Piece inventory from the PLAYER's side, whoever moved — "your pieces"
  // must always be the player's.
  const board = boardPiecesNatural(moment.fen_before, userColor, language, audience);
  const prev = moves.find((m) => m.ply === moment.ply - 1);
  const reply = moves.find((m) => m.ply === moment.ply + 1);

  // The coach's deterministic facts: what the move did or allowed, the best
  // answer to it, the better move and what that does. Engine-backed; if the
  // engine isn't there it still answers from chess.js alone.
  const coaching = await explainCoaching({
    fen: moment.fen_before,
    played_san: moment.san,
    best_san: moment.best_san,
    classification: moment.classification,
    userId: userId ?? 0,
    ownMove: byUser,
    playerColor: userColor,
    best_pv: moment.best_pv,
    reply_pv: reply?.best_pv,
    previous: prev ? { fen: prev.fen_before, san: prev.san } : null,
  }, language, audience).catch(() => null);
  const c = coaching?.facts ?? {};

  // For the opponent's move: how the player answered it.
  const next = byUser ? null : reply;
  const yourAnswer = next ? {
    played: sanToNatural(next.san, next.fen_before, language, audience),
    verdict: verdictPhrase(next.classification, language),
    ...(next.best_move_san && next.best_move_san !== next.san ? { better_was: sanToNatural(next.best_move_san, next.fen_before, language, audience) } : {}),
  } : null;

  return {
    lang: language,
    audience,
    perspective: text.perspective,
    moment: {
      move_number: moveNumber(moment.ply),
      who_moved: byUser ? text.you : text.opponent,
      tone: (c.tone as string | undefined) ?? null,
      played,
      verdict: verdictPhrase(moment.classification, language),
      why: (c.why as string[] | undefined) ?? [],
      // The strongest answer to the move that was played.
      best_reply: (c.opponent_reply as string | null | undefined) ?? null,
      better_move: (c.better_move as string | null | undefined) ?? best,
      if_played: (c.if_played as StoryFacts | undefined) ?? null,
      if_better: (c.if_better as StoryFacts | undefined) ?? null,
      takeaway: byUser ? ((c.takeaway as string | null | undefined) ?? null) : null,
      ...(yourAnswer ? { your_answer: yourAnswer } : {}),
      your_pieces: board.player,
      opponent_pieces: board.opponent,
    },
  };
}

async function callKeyMoment(
  moment: KeyMomentSummary,
  moves: AnalyzedMove[],
  args: BuildReviewArgs,
): Promise<KeyMomentProse> {
  const { language, audience, userColor, signal } = args;
  const text = reviewText(language);
  const byUser = moment.side === userColor;
  // The facts first: they are also what the player gets if the model fails.
  const facts = await keyMomentFacts(moment, moves, userColor, language, audience, args.userId).catch(() => null);
  const plain = () => { args.onFallback?.(); return fallbackMoment(moment, facts?.moment ?? null, byUser, language); };
  if (facts?.moment.if_played) args.endings?.set(`${facts.moment.move_number} ${facts.moment.who_moved}`, facts.moment.if_played.result);
  if (!facts) return { ...moment, title: text.keyMoment, prose: plain(), by_user: byUser };
  try {
    const sys = systemPrompt(audience, language) + text.jsonHard;
    const task = `FACTS:\n${JSON.stringify(facts, null, 2)}\n\n${byUser ? text.taskMomentOwn : text.taskMomentOpponent}\n\n${SCENARIOS[language] ?? SCENARIOS.en}\n\n${VOICE[language] ?? VOICE.en}`;
    const result = await chatJsonRetry<{ title?: string; what_happened?: string; why_it_matters?: string; what_to_learn?: string; prose?: string }>([
      { role: 'system', content: sys },
      { role: 'user', content: task },
    ], { temperature: 0.2, numPredict: 500, signal, purpose: 'review', userId: args.userId });
    const title = (result.title ?? '').trim() || text.keyMoment;
    // Slot-fill OR legacy `prose` field — accept both for backward compat.
    const prose = result.prose?.trim() || joinSlots(result.what_happened, result.why_it_matters, result.what_to_learn) || plain();
    return { ...moment, title, prose, by_user: byUser };
  } catch {
    return { ...moment, title: text.keyMoment, prose: plain(), by_user: byUser };
  }
}

type MomentFacts = Awaited<ReturnType<typeof keyMomentFacts>>['moment'];

/** A key moment without the model, from the coach's deterministic facts:
 *  what the move did or allowed, the best answer, the better move and what
 *  it does, and the rule of thumb. Exported for tests. */
export function fallbackMoment(m: KeyMomentSummary, f: MomentFacts | null, byUser: boolean, language: Language): string {
  const verdict = verdictPhrase(m.classification, language);
  const text = reviewText(language);
  if (!f) return byUser ? fallbackText({ verdict }, language) : text.fallbackMomentOpponent(moveNumber(m.ply), verdict);
  if (!byUser) {
    // The opponent's move: what it was, and how to punish it.
    const after = f.if_played ? storyText(language).after(f.if_played.result) : f.best_reply ?? '';
    return [...new Set([text.fallbackMomentOpponent(moveNumber(m.ply), verdict), ...f.why, after])].filter(Boolean).join(' ');
  }
  return fallbackText({ verdict, why: f.why, if_played: f.if_played, opponent_reply: f.best_reply, better_move: f.better_move, if_better: f.if_better, takeaway: f.takeaway }, language);
}

/** The FACTS for the summary. Exported for tests. */
export function summaryFacts(
  analysis: AnalysisResult,
  pgn: string,
  userColor: 'white' | 'black',
  language: Language,
  audience: Audience,
) {
  const text = reviewText(language);
  const userAcc = userColor === 'white' ? analysis.accuracy_white : analysis.accuracy_black;
  const oppAcc = userColor === 'white' ? analysis.accuracy_black : analysis.accuracy_white;
  const userElo = userColor === 'white' ? analysis.estimated_elo_white : analysis.estimated_elo_black;
  const counts: Record<Classification, number> = {
    brilliant: 0, great: 0, best: 0, excellent: 0, good: 0, book: 0,
    forced: 0, inaccuracy: 0, mistake: 0, blunder: 0, miss: 0,
  };
  const mine = analysis.moves.filter((m) => sideOf(m.ply) === userColor);
  const theirs = analysis.moves.filter((m) => sideOf(m.ply) !== userColor);
  for (const m of mine) counts[m.classification]++;

  const swing = (m: AnalyzedMove) => { const w = moverWinPct(m); return w.before - w.after; };
  const describe = (m: AnalyzedMove) => describeMove(m, userColor, language, audience);

  // The turning point: the move that swung the win chance the most, either side.
  const turning = [...analysis.moves].filter((m) => BAD.includes(m.classification)).sort((a, b) => swing(b) - swing(a))[0];
  const costliest = mine.filter((m) => COSTLY.includes(m.classification) || (m.classification === 'inaccuracy' && swing(m) >= 8))
    .sort((a, b) => swing(b) - swing(a)).slice(0, 3)
    .map(describe);
  const bestFinds = mine.filter((m) => m.classification === 'brilliant' || m.classification === 'great').slice(0, 2).map(describe);
  const gifts = theirs.filter((m) => COSTLY.includes(m.classification)).sort((a, b) => swing(b) - swing(a)).slice(0, 2).map((m) => {
    const answer = analysis.moves.find((x) => x.ply === m.ply + 1);
    return { ...describe(m), your_answer: answer ? describe(answer) : null };
  });

  // Phase accuracies from the player's side, and the weakest one.
  const phases: Partial<Record<GamePhase, { you: number; opponent: number }>> = {};
  for (const k of ['opening', 'middlegame', 'endgame'] as const) {
    const p = analysis.phase_split?.[k];
    if (p) phases[k] = userColor === 'white' ? { you: p.accuracy_white, opponent: p.accuracy_black } : { you: p.accuracy_black, opponent: p.accuracy_white };
  }
  const weakest = (Object.entries(phases) as [GamePhase, { you: number }][]).sort((a, b) => a[1].you - b[1].you)[0];
  const result = resultFor(pgn, userColor);

  return {
    facts: {
      lang: language,
      audience,
      perspective: text.perspective,
      result: result ? text.result[result] : null,
      opening: analysis.opening_name ? { eco: analysis.opening_eco, name: analysis.opening_name } : null,
      turning_point: turning ? describe(turning) : null,
      your_costliest_moves: costliest,
      your_best_moves: bestFinds,
      opponent_gifts: gifts,
      weakest_phase: weakest && Object.keys(phases).length > 1 ? text.phase[weakest[0]] : null,
      // No accuracy, Elo or counts: the page shows them, and a model that
      // sees numbers quotes them instead of explaining (R12).
    },
    counts,
    userAcc,
    userElo,
  };
}

async function callSummary(args: BuildReviewArgs): Promise<{ summary: string; skill_assessment: string; opening_prose: string }> {
  const { analysis, userColor, language, audience, signal } = args;
  const { facts, counts, userAcc, userElo } = summaryFacts(analysis, args.pgn, userColor, language, audience);
  const text = reviewText(language);
  const withEnding = <M extends { move_number: number; by: string }>(m: M) => {
    const ending = args.endings?.get(`${m.move_number} ${m.by}`);
    return ending ? { ...m, what_followed: ending } : m;
  };
  if (facts.turning_point) facts.turning_point = withEnding(facts.turning_point);
  facts.your_costliest_moves = facts.your_costliest_moves.map(withEnding);
  facts.opponent_gifts = facts.opponent_gifts.map(withEnding);
  const sys = systemPrompt(audience, language) + text.jsonHard;
  const task = `FACTS:\n${JSON.stringify(facts, null, 2)}\n\n${text.taskSummary}\n\n${VOICE[language] ?? VOICE.en}`;

  try {
    const result = await chatJsonRetry<{ summary?: string; skill_assessment?: string; opening_prose?: string }>([
      { role: 'system', content: sys },
      { role: 'user', content: task },
    ], { temperature: 0.2, numPredict: 600, signal, purpose: 'review', userId: args.userId });
    return {
      summary: (result.summary ?? '').trim() || (args.onFallback?.(), fallbackSummary(facts, language)),
      skill_assessment: (result.skill_assessment ?? '').trim() || reviewText(language).fallbackHabit,
      opening_prose: (result.opening_prose ?? '').trim() || (analysis.opening_name ? fallbackOpening(analysis.opening_name, language) : ''),
    };
  } catch {
    args.onFallback?.();
    return {
      summary: fallbackSummary(facts, language),
      skill_assessment: reviewText(language).fallbackHabit,
      opening_prose: analysis.opening_name ? fallbackOpening(analysis.opening_name, language) : '',
    };
  }
}

/** The summary without the model: how the game turned, and the one thing to fix. */
function fallbackSummary(facts: ReturnType<typeof summaryFacts>['facts'], language: Language): string {
  const text = reviewText(language);
  const parts: string[] = [];
  const tp = facts.turning_point;
  if (tp) parts.push(text.fallbackTurn(tp.move_number, tp.by, tp.played, tp.verdict));
  const fix = facts.your_costliest_moves[0];
  if (fix?.better_move) parts.push(text.fallbackFix(fix.move_number, fix.played, fix.better_move));
  if (!facts.your_costliest_moves.length) parts.push(text.fallbackClean);
  return parts.join(' ');
}
function fallbackOpening(name: string, language: Language): string {
  return reviewText(language).fallbackOpening(name);
}

/** Build the full Game Review. Emits onProgress events as steps complete. */
export async function buildGameReview(argsIn: BuildReviewArgs): Promise<GameReview> {
  // A review the model couldn't (fully) write is still shown, but marked, so
  // it isn't cached for good: the next visit asks the model again.
  let degraded = false;
  const args: BuildReviewArgs = { ...argsIn, endings: new Map(), onFallback: () => { degraded = true; argsIn.onFallback?.(); } };
  const total = totalSteps(args);
  let done = 0;
  const fire = (step: ProgressEvent['step'], extra?: Partial<ProgressEvent>) => {
    args.onProgress?.({ step, done, total, ...(extra as object) } as ProgressEvent);
  };

  // Step 1: opening (already in analysis — local lookup)
  done++;
  fire('opening' as ProgressEvent['step']);

  const phases: GameReview['phases'] = { opening: null, middlegame: null, endgame: null };
  const phaseSplit = args.analysis.phase_split;
  if (phaseSplit?.opening) {
    phases.opening = await callPhase('opening', phaseSplit.opening, args.analysis.moves, args.language, args.audience, args.userColor, args.signal, args.userId, args.onFallback);
    done++; fire('phase:opening');
  }
  if (phaseSplit?.middlegame) {
    phases.middlegame = await callPhase('middlegame', phaseSplit.middlegame, args.analysis.moves, args.language, args.audience, args.userColor, args.signal, args.userId, args.onFallback);
    done++; fire('phase:middlegame');
  }
  if (phaseSplit?.endgame) {
    phases.endgame = await callPhase('endgame', phaseSplit.endgame, args.analysis.moves, args.language, args.audience, args.userColor, args.signal, args.userId, args.onFallback);
    done++; fire('phase:endgame');
  }

  const key_moments: KeyMomentProse[] = [];
  for (let i = 0; i < args.analysis.key_moments.length; i++) {
    const m = args.analysis.key_moments[i]!;
    const km = await callKeyMoment(m, args.analysis.moves, args);
    key_moments.push(km);
    done++;
    args.onProgress?.({ step: 'moment', index: i, done, total });
  }

  const final = await callSummary(args);
  done++; fire('summary');

  return {
    version: REVIEW_PROSE_VERSION,
    language: args.language,
    audience: args.audience,
    opening: args.analysis.opening_name && args.analysis.opening_eco
      ? { eco: args.analysis.opening_eco, name: args.analysis.opening_name, prose: final.opening_prose }
      : null,
    summary: final.summary,
    skill_assessment: final.skill_assessment,
    phases,
    key_moments,
    ...(degraded ? { degraded: true } : {}),
  };
}

/** Lightweight signature so callers can validate cached prose still matches the
 *  current language/audience/version before re-using it. */
export function reviewCacheKey(args: { language: Language; audience: Audience }): string {
  return `${REVIEW_PROSE_VERSION}|${args.language}|${args.audience}`;
}
