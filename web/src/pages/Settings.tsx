import { useEffect, useState, type ReactNode } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { LANGUAGES, type Language } from '../lib/languages';
import { Volume2, Save, User as UserIcon, Palette, Sparkles, Check, Grid2x2, Gamepad2, Settings as SettingsIcon, AudioLines, Search, Trash2 } from 'lucide-react';
import { api } from '../api';
import { useAuth, HINT_LIMITS, type HintPreferences, type Profile, type SiteTheme, type SoundSet, type MoveSoundSet } from '../state/auth';
import { useStarPreview } from '../components/GitHubStar';
import { applyScheme, applyTheme, THEMES, findTheme } from '../themes';
import type { Theme } from '../themes/types';
import { BOARDS, boardBackground, boardImage, findBoard, type Board } from '../themes/boards';
import { applyPieceSet, findPieceSet, PIECE_SETS, pieceUrl, type PieceSet } from '../themes/pieceSets';
import { readGameplay, type GameplayKey } from '../lib/gameplay';
import ChessBoard from '../components/ChessBoard';
import { PieceIcon } from '../components/learn/LessonIcon';
import { getVoices, onVoicesReady, speak } from '../lib/tts';
import { moveSoundsReady, playSound, setMoveSoundSet, setSoundSet } from '../lib/sounds';

export const AVATARS = [
  { emoji: '♟', key: 'pawn' },
  { emoji: '♞', key: 'knight' },
  { emoji: '♝', key: 'bishop' },
  { emoji: '♜', key: 'rook' },
  { emoji: '♛', key: 'queen' },
  { emoji: '♚', key: 'king' },
  { emoji: '🦊', key: 'fox' },
  { emoji: '🐯', key: 'tiger' },
  { emoji: '🦁', key: 'lion' },
  { emoji: '🐻', key: 'bear' },
  { emoji: '🐼', key: 'panda' },
  { emoji: '🐰', key: 'rabbit' },
  { emoji: '🐶', key: 'dog' },
  { emoji: '🐱', key: 'cat' },
  { emoji: '🐹', key: 'hamster' },
  { emoji: '🐢', key: 'turtle' },
  { emoji: '🐧', key: 'penguin' },
  { emoji: '🐦', key: 'bird' },
  { emoji: '🐦‍⬛', key: 'blackBird' },
  { emoji: '🦅', key: 'eagle' },
  { emoji: '🦉', key: 'owl' },
  { emoji: '🐳', key: 'whale' },
  { emoji: '⭐', key: 'star' },
  { emoji: '🌟', key: 'glowingStar' },
] as const;

// Like chess.com's settings: a menu on the left, one section at a time.
const SECTIONS = [
  { id: 'board', icon: Grid2x2, label: 'settings.section.board' },
  { id: 'gameplay', icon: Gamepad2, label: 'settings.section.gameplay' },
  { id: 'profile', icon: UserIcon, label: 'settings.profile' },
  { id: 'interface', icon: Palette, label: 'settings.section.interface' },
  { id: 'coach', icon: Sparkles, label: 'coach.title' },
  { id: 'voice', icon: AudioLines, label: 'settings.tts' },
] as const;
type SectionId = (typeof SECTIONS)[number]['id'];

const PREVIEW_FEN = 'r1bqkb1r/pppp1ppp/2n2n2/4p3/2B1P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 4 4';

type AvatarKey = (typeof AVATARS)[number]['key'];

/**
 * Show a picked theme, colour scheme and GitHub star straight away. Saving keeps
 * them, and leaving without saving goes back to the saved ones.
 */
function useAppearancePreview(form: Profile | null) {
  const theme = form?.ui_theme;
  const scheme = form?.site_theme;
  const pieces = form?.piece_set;
  const star = form ? form.show_github_star !== 0 : null;
  useEffect(() => { if (theme) applyTheme(theme); }, [theme]);
  useEffect(() => { if (pieces) applyPieceSet(pieces); }, [pieces]);
  useEffect(() => (scheme ? applyScheme(scheme) : undefined), [scheme]);
  useEffect(() => { useStarPreview.setState({ preview: star }); }, [star]);
  useEffect(() => () => {
    useStarPreview.setState({ preview: null });
    const saved = useAuth.getState().user?.profile;
    if (!saved) return;
    applyTheme(saved.ui_theme);
    applyPieceSet(saved.piece_set);
    applyScheme(saved.site_theme)();
  }, []);
}

const SEARCH_KEYS: Record<(typeof SECTIONS)[number]['id'], string[]> = {
  board: ['settings.look', 'settings.soundEffects', 'settings.moveSoundSet', 'settings.soundSet'],
  gameplay: ['settings.gameplay', 'settings.blunderWarning', 'settings.hintSearchLimit', 'play.hint'],
  profile: ['settings.bio', 'settings.avatar', 'settings.displayName'],
  interface: ['settings.language', 'settings.siteTheme', 'settings.uiTheme'],
  coach: ['settings.coachBehavior', 'settings.coachDesc'],
  voice: ['settings.tts', 'settings.ttsVoice', 'settings.ttsRate'],
};

export default function Settings() {
  const { t, i18n } = useTranslation();
  const { user, refresh, setUser } = useAuth();
  const [form, setForm] = useState<Profile | null>(null);
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>([]);
  const [saved, setSaved] = useState(false);
  const [find, setFind] = useState('');
  const [dirty, setDirty] = useState(false);
  const [hoveredAvatarKey, setHoveredAvatarKey] = useState<AvatarKey | null>(null);
  const [hintTesting, setHintTesting] = useState(false);
  const [hintTestResult, setHintTestResult] = useState<{ depth: number; elapsed_ms: number; line_plies: number } | 'failed' | null>(null);
  const [traceStatus, setTraceStatus] = useState<'idle' | 'deleting' | 'deleted' | 'failed'>('idle');

  useEffect(() => { if (user) setForm({ ...user.profile }); }, [user]);
  useEffect(() => onVoicesReady(() => setVoices(getVoices())), []);

  useAppearancePreview(form);

  // The section is in the address, so other pages can link to one.
  const [params, setParams] = useSearchParams();
  const section: SectionId = SECTIONS.find((s) => s.id === params.get('section'))?.id ?? 'board';
  const openSection = (id: SectionId) => setParams({ section: id }, { replace: true });
  const [lookTab, setLookTab] = useState<'boards' | 'pieces' | 'sounds'>('boards');

  if (!form) return null;

  const validDepth = Number.isInteger(form.hint_depth) && form.hint_depth >= HINT_LIMITS.minDepth && form.hint_depth <= HINT_LIMITS.maxDepth;
  const validTime = form.hint_duration_ms >= HINT_LIMITS.minMs && form.hint_duration_ms <= HINT_LIMITS.maxMs;
  const validHintLimit = form.hint_mode === 'depth' ? validDepth : validTime;
  const number = new Intl.NumberFormat(i18n.language, { maximumFractionDigits: 2 });
  const hintLimit = form.hint_mode === 'depth'
    ? { hint_mode: 'depth', hint_depth: form.hint_depth }
    : { hint_mode: 'time', hint_duration_ms: form.hint_duration_ms };

  function set<K extends keyof Profile>(k: K, v: Profile[K]) {
    setForm((f) => f ? { ...f, [k]: v } : f);
    setSaved(false); setDirty(true);
  }

  function setHintPreference<K extends keyof HintPreferences>(key: K, value: Profile[K]) {
    set(key, value);
    setHintTestResult(null);
  }

  async function testHint() {
    if (!form || !validHintLimit || hintTesting) return;
    setHintTesting(true);
    setHintTestResult(null);
    try {
      setHintTestResult(await api.post<{ depth: number; elapsed_ms: number; line_plies: number }>('/api/settings/hint-test', hintLimit));
    } catch {
      setHintTestResult('failed');
    } finally {
      setHintTesting(false);
    }
  }

  async function deleteTraces() {
    if (traceStatus === 'deleting') return;
    setTraceStatus('deleting');
    try {
      await api.del<{ ok: boolean }>('/api/coach/traces');
      setTraceStatus('deleted');
    } catch {
      setTraceStatus('failed');
    }
  }

  function reset() {
    if (user) setForm(user.profile);
    setDirty(false);
  }

  async function save() {
    if (!form || !validHintLimit) return;
    const savedProfile = user?.profile;
    const hintChanged = form.hint_mode !== savedProfile?.hint_mode || (form.hint_mode === 'depth'
      ? form.hint_depth !== savedProfile?.hint_depth
      : form.hint_duration_ms !== savedProfile?.hint_duration_ms);
    const { profile } = await api.patch<{ profile: Profile }>('/api/settings/profile', {
      display_name: form.display_name,
      avatar_emoji: form.avatar_emoji,
      language: form.language,
      audience: form.audience,
      chesscom_username: form.chesscom_username || null,
      lichess_username: form.lichess_username || null,
      coach_behavior: form.coach_behavior,
      coach_trace_enabled: !!form.coach_trace_enabled,
      ...(hintChanged ? hintLimit : {}),
      tts_enabled: !!form.tts_enabled,
      tts_voice: form.tts_voice,
      tts_rate: form.tts_rate,
      tts_pitch: form.tts_pitch,
      board_theme: form.board_theme,
      piece_set: form.piece_set,
      site_theme: form.site_theme,
      ui_theme: form.ui_theme,
      sound_enabled: !!form.sound_enabled,
      sound_set: form.sound_set,
      move_sound_set: form.move_sound_set,
      blunder_warning: !!form.blunder_warning,
      kid_piece_emotions: !!form.kid_piece_emotions,
      show_github_star: form.show_github_star !== 0,
      bio: form.bio ?? '',
      gameplay: readGameplay(form.gameplay_json),
    });
    // refresh() unmounts this page, which restores the saved look: it must be this one.
    if (user) setUser({ ...user, profile });
    await i18n.changeLanguage(form.language);
    await refresh();
    setSaved(true); setDirty(false);
    setTimeout(() => setSaved(false), 1800);
  }

  const formTheme = findTheme(form.ui_theme);
  const langVoices = voices.filter((v) => v.lang.toLowerCase().startsWith(form.language));

  // Play check then game-end in the given set, then fall back to the saved
  // set so an unsaved preview doesn't leak into the next game.
  function previewSoundSet(s: SoundSet) {
    setSoundSet(s);
    playSound('check');
    window.setTimeout(() => playSound('game_end'), 700);
    window.setTimeout(() => setSoundSet(user?.profile.sound_set ?? 'classic'), 2500);
  }

  // Same idea for moves: a move, a capture and a castle in the given set.
  // Waits for the recordings first so 'board' isn't previewed as the synth.
  async function previewMoveSoundSet(s: MoveSoundSet) {
    setMoveSoundSet(s);
    await moveSoundsReady();
    playSound('move');
    window.setTimeout(() => playSound('capture'), 550);
    window.setTimeout(() => playSound('castle'), 1100);
    window.setTimeout(() => setMoveSoundSet(user?.profile.move_sound_set ?? 'classic'), 2000);
  }

  const selectedAvatar = AVATARS.find((a) => a.emoji === form.avatar_emoji);
  const selectedAvatarLabel = selectedAvatar ? t(`settings.avatars.${selectedAvatar.key}`) : undefined;
  const hoveredAvatarLabel = hoveredAvatarKey ? t(`settings.avatars.${hoveredAvatarKey}`) : undefined;
  const activeAvatarLabel = hoveredAvatarLabel ?? selectedAvatarLabel;

  const gameplay = readGameplay(form.gameplay_json);
  const setGameplay = (key: GameplayKey, on: boolean) =>
    set('gameplay_json', JSON.stringify({ ...gameplay, [key]: on }));
  const gameplayRow = (key: GameplayKey) => (
    <Toggle key={key} on={gameplay[key]} onChange={(on) => setGameplay(key, on)}
      label={t(`settings.gameplay.${key}`)} help={key === 'auto_queen' ? t('settings.gameplay.autoQueenHelp') : undefined} />
  );
  // Search looks through the names of the sections and of what is in them.
  const wanted = find.trim().toLowerCase();
  const found = SECTIONS.filter((s) => !wanted || [s.label, ...SEARCH_KEYS[s.id]].some((key) => JSON.stringify(t(key, { returnObjects: true })).toLowerCase().includes(wanted)));
  const ownPieces = !formTheme.pieces;
  const board = findBoard(form.board_theme);
  const pieces = findPieceSet(form.piece_set);

  return (
    <div className="mx-auto max-w-6xl pb-6">
      <h1 className="page-h1 mb-4 flex items-center gap-2.5"><SettingsIcon className="h-7 w-7 text-chesscom-400" />{t('settings.title')}</h1>
      <div className="card flex flex-col lg:min-h-[calc(100vh-11rem)] lg:flex-row">
        <nav aria-label={t('settings.title')} className="flex shrink-0 gap-1 overflow-x-auto border-b border-black/10 p-2 lg:w-56 lg:flex-col lg:gap-0 lg:border-b-0 lg:border-e lg:px-0 lg:py-3 dark:border-white/10">
          <label className="relative mx-3 mb-3 hidden lg:block">
            <Search className="pointer-events-none absolute start-3 top-1/2 h-4 w-4 -translate-y-1/2 text-chesscom-500" />
            <input type="search" value={find} onChange={(e) => setFind(e.target.value)} placeholder={t('settings.search')} aria-label={t('settings.search')} className="input ps-9 text-sm" />
          </label>
          {found.map(({ id, icon: Icon, label }) => (
            <button key={id} type="button" onClick={() => openSection(id)} aria-current={section === id ? 'page' : undefined}
              className={`flex shrink-0 items-center gap-2.5 whitespace-nowrap rounded-md px-3 py-2 text-sm font-bold transition-colors lg:rounded-none lg:border-e-[3px] lg:px-5 lg:py-3 lg:text-[15px]
                ${section === id
                  ? 'bg-black/5 text-chesscom-900 lg:border-chesscom-700 dark:bg-black/20 dark:text-white dark:lg:border-white'
                  : 'border-transparent text-chesscom-500 hover:text-chesscom-900 dark:text-white/60 dark:hover:text-white'}`}>
              <Icon className="h-4 w-4 shrink-0" />{t(label)}
            </button>
          ))}
        </nav>
        <div className="flex min-w-0 flex-1 flex-col">
          <div className="flex-1 space-y-5 p-4 sm:p-6">
            <h2 className="font-display text-xl font-extrabold">{t(SECTIONS.find((s) => s.id === section)!.label)}</h2>

      {section === 'board' && (
        <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_minmax(0,22rem)]">
          <div className="order-2 min-w-0 xl:order-1">
            <div role="tablist" className="mb-4 flex gap-1 border-b border-black/10 dark:border-white/10">
              {(['boards', 'pieces', 'sounds'] as const).map((id) => (
                <button key={id} type="button" role="tab" aria-selected={lookTab === id} onClick={() => setLookTab(id)}
                  className={`-mb-px border-b-2 px-4 py-2 text-sm font-bold ${lookTab === id ? 'border-green-400' : 'border-transparent text-chesscom-500 hover:text-inherit'}`}>
                  {t(`settings.look.${id}`)}
                </button>
              ))}
            </div>
            {(lookTab === 'boards' && formTheme.ownsBoard) || (lookTab === 'pieces' && !ownPieces) ? (
              <p className="text-sm text-chesscom-500">{t('settings.look.themeOwn', { theme: formTheme.name })}</p>
            ) : lookTab === 'boards' ? (
              <div className="grid grid-cols-3 gap-2 sm:grid-cols-4">
                {BOARDS.map((b) => <BoardOption key={b.id} board={b} selected={board.id === b.id} onPick={() => set('board_theme', b.id)} />)}
              </div>
            ) : lookTab === 'pieces' ? (
              <div className="grid grid-cols-3 gap-2 sm:grid-cols-4">
                {PIECE_SETS.map((set_) => <PieceOption key={set_.id} set={set_} selected={pieces.id === set_.id} onPick={() => set('piece_set', set_.id)} />)}
              </div>
            ) : (
              <div className="space-y-4">
                <Toggle on={!!form.sound_enabled} onChange={(on) => set('sound_enabled', on ? 1 : 0)} label={t('settings.soundEffects')} help={t('settings.soundEffectsDesc')} />
                {!!form.sound_enabled && (
            <div className="space-y-3 ">
              <SoundChoice label={t('settings.moveSoundSet')} options={['classic', 'board'] as const} value={form.move_sound_set}
                optionText={(s) => t(`settings.moveSoundSetOption.${s}`)} descText={(s) => t(`settings.moveSoundSetDesc.${s}`)}
                previewText={t('settings.soundSetPreview')}
                onPick={(s) => set('move_sound_set', s)} onPreview={(s) => void previewMoveSoundSet(s)} />
              <SoundChoice label={t('settings.soundSet')} options={['classic', 'soft'] as const} value={form.sound_set}
                optionText={(s) => t(`settings.soundSetOption.${s}`)} descText={(s) => t(`settings.soundSetDesc.${s}`)}
                previewText={t('settings.soundSetPreview')}
                onPick={(s) => set('sound_set', s)} onPreview={previewSoundSet} />
            </div>
                )}
              </div>
            )}
          </div>
          <div className="order-1 mx-auto w-full max-w-[17rem] xl:order-2 xl:max-w-none" data-testid="look-preview">
            <div className={`pointer-events-none board-theme-${board.id}`} aria-hidden="true">
              <ChessBoard fen={PREVIEW_FEN} lastMove={['g8', 'f6']} movable={false} />
            </div>
            {!formTheme.ownsBoard && ownPieces && (
              <div className="mt-3 hidden space-y-2 text-sm font-bold sm:block">
                <div className="flex items-center gap-3">
                  <span className="h-12 w-12 rounded border-4 border-black/10 dark:border-black/25" style={{ backgroundImage: boardImage(board), backgroundSize: '100% 100%' }} />{board.name}
                </div>
                <div className="flex items-center gap-3">
                  <span className="flex h-12 w-12 items-center justify-center rounded bg-black/5 p-1 dark:bg-black/25">
                    {pieceUrl(pieces.id, 'white', 'N') ? <img src={pieceUrl(pieces.id, 'white', 'N')!} alt="" className="h-full object-contain" /> : <DefaultPiece piece="N" />}
                  </span>{pieces.name}
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {section === 'gameplay' && (
        <div className="max-w-2xl space-y-6">
          <ToggleGroup title={t('home.playTitle')}>
            {(['auto_queen', 'confirm_resign', 'confirm_move', 'legal_moves', 'premoves', 'focus_mode', 'white_bottom', 'low_time_warning'] as const).map(gameplayRow)}
            <Toggle on={!!form.blunder_warning} onChange={(on) => set('blunder_warning', on ? 1 : 0)} label={t('settings.blunderWarning')} help={t('settings.blunderWarningDesc')} />
          </ToggleGroup>
          <ToggleGroup title={t('home.reviewTitle')}>
            {(['eval_bar', 'move_icons', 'move_times'] as const).map(gameplayRow)}
          </ToggleGroup>
          <ToggleGroup title={t('train.tabs.puzzles')}>
            {(['puzzle_rating', 'puzzle_timer'] as const).map(gameplayRow)}
          </ToggleGroup>
          <ToggleGroup title={t('play.hint')}>
          <div className="space-y-2 px-2">
            <div className="flex flex-wrap items-end gap-3">
              <label className="space-y-1">
                <span className="label">{t('settings.hintSearchLimit')}</span>
                <select className="input" value={form.hint_mode} disabled={hintTesting}
                  onChange={(e) => setHintPreference('hint_mode', e.target.value === 'time' ? 'time' : 'depth')}>
                  <option value="depth">{t('settings.hintModeDepth')}</option>
                  <option value="time">{t('settings.hintModeTime')}</option>
                </select>
              </label>
              <label className="space-y-1">
                <span className="label">{t(form.hint_mode === 'depth' ? 'settings.hintDepth' : 'settings.hintTime')}</span>
                {form.hint_mode === 'depth' ? (
                  <input type="number" className="input" value={form.hint_depth || ''} disabled={hintTesting}
                    min={HINT_LIMITS.minDepth} max={HINT_LIMITS.maxDepth} aria-invalid={!validDepth}
                    onChange={(e) => setHintPreference('hint_depth', Number(e.target.value))} />
                ) : (
                  <input type="number" className="input" value={form.hint_duration_ms / 1000 || ''} disabled={hintTesting}
                    min={HINT_LIMITS.minMs / 1000} max={HINT_LIMITS.maxMs / 1000} step="0.1" aria-invalid={!validTime}
                    onChange={(e) => setHintPreference('hint_duration_ms', Math.round(Number(e.target.value) * 1000))} />
                )}
              </label>
              <button type="button" className="btn-secondary" onClick={testHint} disabled={hintTesting || !validHintLimit}>
                {t(hintTesting ? 'settings.hintTesting' : 'settings.hintTest')}
              </button>
            </div>
            {!validHintLimit && <p className="text-sm text-red-600">{form.hint_mode === 'depth'
              ? t('settings.hintDepthRange', { min: number.format(HINT_LIMITS.minDepth), max: number.format(HINT_LIMITS.maxDepth) })
              : t('settings.hintTimeRange', { min: number.format(HINT_LIMITS.minMs / 1000), max: number.format(HINT_LIMITS.maxMs / 1000) })}
            </p>}
            <p className="text-xs text-ink-500">{t('settings.hintTestHelp', { max: number.format(HINT_LIMITS.maxMs / 1000) })}</p>
            <div role="status" className="text-sm">
              {hintTestResult === 'failed' ? t('settings.hintTestFailed') : hintTestResult && (
                <>
                  <p>{t('settings.hintTestResult', { depth: number.format(hintTestResult.depth), seconds: number.format(hintTestResult.elapsed_ms / 1000) })}</p>
                  {hintTestResult.line_plies > 0 && <p>{t('settings.hintTestLine', { plies: number.format(hintTestResult.line_plies) })}</p>}
                </>
              )}
            </div>
          </div>
          </ToggleGroup>
          {form.audience === 'kid' && (
            <ToggleGroup title={t('settings.kidEmotions')}>
              <Toggle on={!!form.kid_piece_emotions} onChange={(on) => set('kid_piece_emotions', on ? 1 : 0)} label={t('settings.kidEmotionsEnable')} help={t('settings.kidEmotionsEnableHelp')} />
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              <MoodPreview moodClass="mood-hero"     glyph="🦸" title={t('settings.mood.hero')}     desc={t('settings.mood.heroDesc')} />
              <MoodPreview moodClass="mood-stressed" glyph="😱" title={t('settings.mood.stressed')} desc={t('settings.mood.stressedDesc')} />
              <MoodPreview moodClass="mood-guarding" glyph="🛡️" title={t('settings.mood.guarding')} desc={t('settings.mood.guardingDesc')} />
              <MoodPreview moodClass="mood-sleeping" glyph="💤" title={t('settings.mood.sleeping')} desc={t('settings.mood.sleepingDesc')} />
            </div>
            </ToggleGroup>
          )}
        </div>
      )}

      {section === 'profile' && (
        <div className="grid max-w-2xl gap-4 sm:grid-cols-2">
          <div className="sm:col-span-2 flex items-center gap-4">
            <div
              title={selectedAvatarLabel}
              className="flex h-16 w-16 items-center justify-center rounded-2xl bg-ink-100 text-3xl dark:bg-ink-700"
            >
              {form.avatar_emoji}
            </div>
            <div className="flex-1">
              <label className="label mb-1 block">{t('settings.displayName')}</label>
              <input className="input" value={form.display_name} onChange={(e) => set('display_name', e.target.value)} />
            </div>
          </div>
          <div className="sm:col-span-2">
            <label className="label mb-1 block" htmlFor="settings-bio">{t('settings.bio')}</label>
            <input id="settings-bio" className="input" maxLength={50} value={form.bio ?? ''} onChange={(e) => set('bio', e.target.value)} placeholder={t('settings.bioHelp')} />
          </div>
          <div className="sm:col-span-2">
            <label className="label mb-1 flex items-center gap-1.5">
              <span>{t('settings.avatar')}</span>
              {activeAvatarLabel && (
                <span className="font-normal normal-case tracking-normal text-ink-500 dark:text-ink-300">
                  · {activeAvatarLabel}
                </span>
              )}
            </label>
            <div className="flex flex-wrap gap-1">
              {AVATARS.map(({ emoji, key }) => {
                const label = t(`settings.avatars.${key}`);
                return (
                  <button
                    key={emoji}
                    type="button"
                    aria-label={label}
                    onClick={() => set('avatar_emoji', emoji)}
                    onMouseEnter={() => setHoveredAvatarKey(key)}
                    onMouseLeave={() => setHoveredAvatarKey(null)}
                    onFocus={() => setHoveredAvatarKey(key)}
                    onBlur={() => setHoveredAvatarKey(null)}
                    className={`group relative flex h-10 w-10 items-center justify-center rounded-lg text-xl transition-colors
                      ${form.avatar_emoji === emoji ? 'bg-ink-900 text-cream ring-2 ring-accent-500/30 dark:bg-cream dark:text-ink-900' : 'hover:bg-ink-100 dark:hover:bg-ink-800'}`}
                  >
                    <span aria-hidden="true">{emoji}</span>
                    <span
                      role="tooltip"
                      className="pointer-events-none absolute bottom-full left-1/2 z-20 mb-1.5 -translate-x-1/2 whitespace-nowrap rounded-md bg-ink-900 px-2 py-0.5 text-xs font-medium text-cream opacity-0 shadow-sm transition-opacity duration-75 group-hover:opacity-100 group-focus-visible:opacity-100 dark:bg-cream dark:text-ink-900"
                    >
                      {label}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
          <div>
            <label className="label mb-1 block">{t('settings.language')}</label>
            <select className="input" value={form.language} onChange={(e) => set('language', e.target.value as Language)}>
              {LANGUAGES.map((l) => <option key={l.code} value={l.code} lang={l.code}>{l.native}</option>)}
            </select>
          </div>
          <div>
            <label className="label mb-1 block">{t('settings.audience')}</label>
            <select className="input" value={form.audience} onChange={(e) => set('audience', e.target.value as Profile['audience'])}>
              <option value="kid">{t('settings.audienceLevel.kid')}</option>
              <option value="beginner">{t('settings.audienceLevel.beginner')}</option>
              <option value="intermediate">{t('settings.audienceLevel.intermediate')}</option>
              <option value="advanced">{t('settings.audienceLevel.advanced')}</option>
            </select>
            <div className="mt-1 text-xs text-ink-400">{t('settings.audienceHelp')}</div>
          </div>
          <div>
            <label className="label mb-1 block">{t('settings.chessCom')}</label>
            <input className="input" value={form.chesscom_username ?? ''} onChange={(e) => set('chesscom_username', e.target.value)} placeholder="username" />
            <div className="mt-1 text-xs text-ink-400">{t('settings.chessComHelp')}</div>
          </div>
          <div>
            <label className="label mb-1 block">{t('settings.lichess')}</label>
            <input className="input" value={form.lichess_username ?? ''} onChange={(e) => set('lichess_username', e.target.value)} placeholder="username" />
            <div className="mt-1 text-xs text-ink-400">{t('settings.lichessHelp')}</div>
          </div>
        </div>
      )}

      {section === 'interface' && (
        <div className="max-w-2xl space-y-6">
          <div>
            <label className="label mb-2 block">{t('settings.uiTheme')}</label>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              {THEMES.map((theme) => (
                <ThemeOption key={theme.id} theme={theme} selected={formTheme === theme} onPick={() => set('ui_theme', theme.id)} />
              ))}
            </div>
            {formTheme.credits && (
              <p className="mt-2 flex flex-wrap gap-x-3 text-xs text-chesscom-500">
                {formTheme.credits.map((credit) => (
                  <a key={credit.url} href={credit.url} target="_blank" rel="noreferrer" className="underline">{credit.text}</a>
                ))}
              </p>
            )}
          </div>
          <div>
            <label className="label mb-2 block">{t('settings.siteTheme')}</label>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              {(['light','dark','auto'] as SiteTheme[]).map((th) => (
                <SiteThemeOption key={th} value={th} selected={form.site_theme === th} onPick={() => set('site_theme', th)} label={t(`settings.siteTheme${th[0]!.toUpperCase()}${th.slice(1)}`)} />
              ))}
            </div>
          </div>
          <Toggle on={form.show_github_star !== 0} onChange={(on) => set('show_github_star', on ? 1 : 0)} label={t('settings.showGithubStar')} help={t('settings.showGithubStarDesc')} />
          {user?.role === 'admin' && <p className="flex items-start gap-2 text-xs text-chesscom-500"><Sparkles className="mt-0.5 h-3.5 w-3.5 shrink-0" />{t('settings.adminHint')}</p>}
        </div>
      )}

      {section === 'coach' && (
        <div className="max-w-2xl space-y-3">
          <label className="label mb-1 block">{t('settings.coachBehavior')}</label>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
            {(['silent','on_demand','always_on_pedagogical'] as const).map((b) => (
              <button key={b} type="button" onClick={() => set('coach_behavior', b)}
                className={`rounded-xl border p-3 text-left text-sm transition-colors
                  ${form.coach_behavior === b
                    ? 'border-ink-900 bg-ink-900 text-cream dark:border-cream dark:bg-cream dark:text-ink-900'
                    : 'border-ink-200 bg-white hover:border-ink-300 dark:border-ink-700 dark:bg-ink-800 dark:hover:border-ink-600'}`}>
                <div className="font-medium">{t(`coach.behavior.${b}`)}</div>
                <div className={`mt-1 text-xs ${form.coach_behavior === b ? 'opacity-80' : 'text-ink-500'}`}>
                  {t(`settings.behaviorDesc.${b}`)}
                </div>
              </button>
            ))}
          </div>
          <Toggle on={!!form.coach_trace_enabled} onChange={(on) => set('coach_trace_enabled', on ? 1 : 0)} label={t('coach.trace.capture')} help={t('coach.trace.description')} />
          <div className="flex flex-wrap items-center gap-2">
            <a href="/api/coach/traces" download className="btn-secondary text-sm">{t('coach.trace.download')}</a>
            <button type="button" onClick={deleteTraces} disabled={traceStatus === 'deleting'} aria-busy={traceStatus === 'deleting'} className="btn-danger text-sm">
              <Trash2 className="h-4 w-4" /> {t('coach.trace.delete')}
            </button>
            {traceStatus === 'deleted' && <span role="status" className="text-xs text-chesscom-500">{t('coach.trace.deleted')}</span>}
            {traceStatus === 'failed' && <span role="alert" className="text-xs text-bad">{t('coach.trace.deleteFailed')}</span>}
          </div>
        </div>
      )}

      {section === 'voice' && (
        <div className="max-w-2xl space-y-4">
          <Toggle on={!!form.tts_enabled} onChange={(on) => set('tts_enabled', on ? 1 : 0)} label={t('settings.ttsEnable')} help={t('settings.ttsDesc')} />
          {!!form.tts_enabled && (
            <>
              <div>
                <label className="label mb-1 block">{t('settings.ttsVoice')}</label>
                <select className="input" value={form.tts_voice ?? ''} onChange={(e) => set('tts_voice', e.target.value || null)}>
                  <option value="">{t('settings.ttsVoiceNone')}</option>
                  {langVoices.map((v) => (
                    <option key={v.voiceURI} value={v.voiceURI}>{v.name} ({v.lang})</option>
                  ))}
                </select>
                {langVoices.length === 0 && (
                  <p className="mt-1 text-xs text-ink-400">{t('settings.ttsNoVoices')}</p>
                )}
              </div>
              <div className="grid gap-4 sm:grid-cols-2">
                <div>
                  <label className="label mb-1 block">{t('settings.ttsRate')}: <span className="font-mono text-ink-700 dark:text-ink-200">{form.tts_rate.toFixed(2)}</span></label>
                  <input type="range" min={0.5} max={2} step={0.05} value={form.tts_rate} onChange={(e) => set('tts_rate', Number(e.target.value))} className="w-full" />
                </div>
                <div>
                  <label className="label mb-1 block">{t('settings.ttsPitch')}: <span className="font-mono text-ink-700 dark:text-ink-200">{form.tts_pitch.toFixed(2)}</span></label>
                  <input type="range" min={0} max={2} step={0.05} value={form.tts_pitch} onChange={(e) => set('tts_pitch', Number(e.target.value))} className="w-full" />
                </div>
              </div>
              <button onClick={() => {
                const text = i18n.getFixedT(form.language)('settings.ttsPreviewText');
                speak(text, { voice: form.tts_voice, rate: form.tts_rate, pitch: form.tts_pitch, lang: form.language });
              }} className="btn-secondary self-start text-sm">
                <Volume2 className="h-4 w-4" /> {t('settings.ttsPreview')}
              </button>
            </>
          )}
        </div>
      )}
          </div>

          {/* Sticky, so Save is in reach on a long section and above a phone's keyboard. */}
          <div className="sticky bottom-[calc(3.75rem+env(safe-area-inset-bottom))] z-10 flex items-center justify-end gap-2 rounded-b-lg border-t border-black/10 bg-white px-4 py-3 lg:bottom-0 dark:border-white/10 dark:bg-chesscom-800">
            <div className="me-auto text-sm text-chesscom-500" aria-live="polite">
              {saved ? <span className="inline-flex items-center gap-1 text-green-600 dark:text-green-400"><Check className="h-4 w-4" />{t('settings.saved')}</span>
                : dirty ? t('settings.unsaved') : null}
            </div>
            <button type="button" onClick={reset} disabled={!dirty} className="btn-secondary">{t('common.cancel')}</button>
            <button onClick={save} disabled={!dirty || !validHintLimit} className="btn-primary"><Save className="h-4 w-4" /> {t('common.save')}</button>
          </div>
        </div>
      </div>
    </div>
  );
}

/** chess.com-like switch row: the text on the left, a green switch on the right. */
function Toggle({ on, onChange, label, help }: { on: boolean; onChange: (on: boolean) => void; label: string; help?: string }) {
  return (
    <button type="button" role="switch" aria-checked={on} aria-label={label} onClick={() => onChange(!on)} className="flex w-full items-start gap-4 py-2 text-start">
      <span aria-hidden className={`relative h-6 w-11 shrink-0 rounded-full transition-colors ${on ? 'bg-green-400' : 'bg-chesscom-300 dark:bg-chesscom-600'}`}>
        <span className={`absolute top-0.5 h-5 w-5 rounded-full bg-white shadow transition-[inset-inline-start] ${on ? 'start-[1.375rem]' : 'start-0.5'}`} />
      </span>
      <span className="min-w-0 pt-0.5">
        <span className="block text-sm font-semibold">{label}</span>
        {help && <span className="mt-0.5 block text-xs text-chesscom-500">{help}</span>}
      </span>
    </button>
  );
}

function ToggleGroup({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section>
      <h3 className="mb-1 border-b border-black/10 pb-1.5 text-base font-bold dark:border-white/10">{title}</h3>
      {children}
    </section>
  );
}

const tileClass = (selected: boolean) => `overflow-hidden rounded-md border-2 text-xs font-semibold transition-colors ${selected ? 'border-green-400' : 'border-transparent hover:border-chesscom-300 dark:hover:border-white/25'}`;

function BoardOption({ board, selected, onPick }: { board: Board; selected: boolean; onPick: () => void }) {
  return (
    <button type="button" onClick={onPick} aria-pressed={selected} className={tileClass(selected)}>
      {/* A corner of the board: 4 × 2 squares. */}
      <span className="block aspect-[2/1] w-full" style={{ backgroundImage: board.grain ? `${boardBackground(board).image}` : boardImage(board), backgroundSize: board.grain ? '200% 400%, 50% 100%' : '50% 100%' }} />
      <span className="block truncate bg-black/5 px-1 py-1.5 dark:bg-black/20">{board.name}</span>
    </button>
  );
}

function PieceOption({ set, selected, onPick }: { set: PieceSet; selected: boolean; onPick: () => void }) {
  const white = pieceUrl(set.id, 'white', 'N');
  const black = pieceUrl(set.id, 'black', 'K');
  return (
    <button type="button" onClick={onPick} aria-pressed={selected} className={tileClass(selected)}>
      <span className="grid aspect-[2/1] w-full grid-cols-2 bg-[linear-gradient(90deg,#845c38_50%,#cdae7a_50%)] p-1">
        {white && black
          ? [white, black].map((src) => <img key={src} src={src} alt="" loading="lazy" className="m-auto h-full max-h-14 object-contain" />)
          : (['N', 'K'] as const).map((p) => <DefaultPiece key={p} piece={p} />)}
      </span>
      <span className="block truncate bg-black/5 px-1 py-1.5 dark:bg-black/20">{set.name}</span>
    </button>
  );
}

/** The default set lives in chessground's stylesheet, so it is drawn there and not as an <img>. */
function DefaultPiece({ piece }: { piece: 'N' | 'K' }) {
  return <span className="default-pieces board-theme-wood m-auto block h-12 w-12"><PieceIcon piece={piece} color={piece === 'N' ? 'white' : 'black'} className="h-full w-full" /></span>;
}

function MoodPreview({ moodClass, glyph, title, desc }: { moodClass: string; glyph: string; title: string; desc: string }) {
  return (
    <div className="flex flex-col items-center rounded-xl border border-ink-200 bg-white p-3 text-center dark:border-ink-700 dark:bg-ink-800">
      <div className={`relative mb-2 h-9 w-9 ${moodClass}`}>
        <span className="mood-glyph" style={{ fontSize: 18 }}>{glyph}</span>
      </div>
      <div className="text-sm font-semibold">{title}</div>
      <div className="mt-0.5 text-xs leading-snug text-ink-500">{desc}</div>
    </div>
  );
}

/** A picture you can pick, with its name below and a tick while it's selected. */
function AppearanceCard({ selected, onPick, label, children }: { selected: boolean; onPick: () => void; label: string; children: ReactNode }) {
  return (
    <button type="button" onClick={onPick} aria-pressed={selected}
      className={`group relative overflow-hidden rounded-xl border p-2 text-xs font-medium transition-all
        ${selected ? 'border-ink-900 ring-2 ring-accent-500/30 dark:border-cream' : 'border-ink-200 hover:border-ink-300 dark:border-ink-700 dark:hover:border-ink-600'}`}>
      <div className="relative">
        {children}
        {selected && (
          <div className="absolute right-1 top-1 flex h-5 w-5 items-center justify-center rounded-full bg-accent-500 text-white shadow">
            <Check className="h-3 w-3" />
          </div>
        )}
      </div>
      <div className="mt-2">{label}</div>
    </button>
  );
}

function ThemeOption({ theme, selected, onPick }: { theme: Theme; selected: boolean; onPick: () => void }) {
  const { page, surface, accent, boardLight, boardDark } = theme.preview;
  return (
    <AppearanceCard selected={selected} onPick={onPick} label={theme.name}>
      <div className="flex h-16 gap-2 overflow-hidden rounded-lg p-2" style={{ background: page }}>
        <div className="grid aspect-square h-full grid-cols-4 grid-rows-4">
          {Array.from({ length: 16 }).map((_, i) => (
            <div key={i} style={{ background: (i % 4 + Math.floor(i / 4)) % 2 ? boardDark : boardLight }} />
          ))}
        </div>
        <div className="flex flex-1 flex-col gap-1 rounded p-1" style={{ background: surface }}>
          <div className="h-1 w-3/4" style={{ background: accent }} />
          <div className="mt-auto h-3 w-3" style={{ background: accent }} />
        </div>
      </div>
    </AppearanceCard>
  );
}

function SiteThemeOption({ value, selected, onPick, label }: { value: SiteTheme; selected: boolean; onPick: () => void; label: string }) {
  return (
    <AppearanceCard selected={selected} onPick={onPick} label={label}>
      <div className="relative h-16 overflow-hidden rounded-lg">
        {value === 'light' && <div className="h-full w-full bg-gradient-to-br from-cream to-amber-50">
          <div className="absolute inset-x-2 top-2 h-1 rounded bg-ink-200" />
          <div className="absolute inset-x-2 top-4 h-1 w-12 rounded bg-ink-300" />
          <div className="absolute bottom-2 left-2 h-3 w-3 rounded-full bg-accent-500" />
        </div>}
        {value === 'dark' && <div className="h-full w-full bg-gradient-to-br from-ink-900 to-ink-800">
          <div className="absolute inset-x-2 top-2 h-1 rounded bg-ink-700" />
          <div className="absolute inset-x-2 top-4 h-1 w-12 rounded bg-ink-600" />
          <div className="absolute bottom-2 left-2 h-3 w-3 rounded-full bg-accent-500" />
        </div>}
        {value === 'auto' && <div className="grid h-full w-full grid-cols-2">
          <div className="bg-cream"><div className="m-2 h-1 w-8 rounded bg-ink-300" /></div>
          <div className="bg-ink-900"><div className="m-2 h-1 w-8 rounded bg-ink-600" /></div>
        </div>}
      </div>
    </AppearanceCard>
  );
}

// Two option cards side by side, each with its own preview button — used for
// the move sounds and for the check / game-end sounds.
function SoundChoice<T extends string>({ label, options, value, optionText, descText, previewText, onPick, onPreview }: {
  label: string;
  options: readonly T[];
  value: T;
  optionText: (o: T) => string;
  descText: (o: T) => string;
  previewText: string;
  onPick: (o: T) => void;
  onPreview: (o: T) => void;
}) {
  return (
    <div>
      <label className="label mb-1 block">{label}</label>
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        {options.map((o) => (
          <div key={o} className={`flex items-start gap-2 rounded-xl border p-3 text-sm transition-colors
            ${value === o
              ? 'border-ink-900 bg-ink-900 text-cream dark:border-cream dark:bg-cream dark:text-ink-900'
              : 'border-ink-200 bg-white hover:border-ink-300 dark:border-ink-700 dark:bg-ink-800 dark:hover:border-ink-600'}`}>
            <button type="button" onClick={() => onPick(o)} className="min-w-0 flex-1 text-left">
              <div className="font-medium">{optionText(o)}</div>
              <div className={`mt-1 text-xs ${value === o ? 'opacity-80' : 'text-ink-500'}`}>{descText(o)}</div>
            </button>
            <button type="button" onClick={() => onPreview(o)} className="shrink-0 rounded-md p-1 opacity-80 hover:opacity-100"
              title={previewText} aria-label={previewText}>
              <Volume2 className="h-4 w-4" />
            </button>
          </div>
        ))}
      </div>
    </div>
  );
}
