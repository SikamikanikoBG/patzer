import { useEffect, useState } from 'react';
import { Outlet, NavLink, useNavigate, useLocation } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { LogOut, Home, Swords, BookOpen, Settings as SettingsIcon, Users, Server, Menu, X, BarChart3, Target, Search, Keyboard, BookMarked, ListChecks, Microscope, GraduationCap, MoreHorizontal, ChevronLeft, Ellipsis, ScanSearch } from 'lucide-react';
import UpdateNotice, { UpdateChip } from './UpdateNotice';
import { useUpdate } from '../lib/useUpdate';
import { useAuth } from '../state/auth';
import { cn } from '../lib/utils';
import ChangelogModal from './ChangelogModal';
import GitHubStar, { useShowGitHubStar } from './GitHubStar';
import { usePageFade } from '../lib/usePageFade';
import { LogoMark, LogoLockup } from './Logo';
import { LANGUAGES, normalizeLanguage, isRtl } from '../lib/languages';
import { endSession } from '../lib/logout';
import { useIsFocused, useIsFill, useIsImmersive } from '../state/immersive';
import { useAuthConfig } from '../lib/useAuthConfig';
import { useTheme } from '../themes';

// Layout — chess.com style: on a desktop a dark sidebar down the left with
// the logo, every destination (icon and title) and the account at the bottom;
// on tablets and phones a slim top bar whose menu opens the same list in a
// drawer. The sidebar scrolls on its own if a short window can't fit it.

const NAV_TINTS: Record<string, string> = {
  '/': '#8fc35a', '/play': '#f0b878', '/review': '#7fb2e0', '/insights': '#b79ae6', '/train': '#f27a45',
  '/learn': '#4fb9ea', '/openings': '#e6b450', '/plan': '#86c96a', '/players': '#d79f7c', '/lab': '#55c7b5',
};

interface LayoutProps {
  onOpenPalette?: () => void;
  onOpenShortcuts?: () => void;
}

export default function Layout({ onOpenPalette, onOpenShortcuts }: LayoutProps) {
  const showStar = useShowGitHubStar();
  const { t, i18n } = useTranslation();
  const uiLang = normalizeLanguage(i18n.language);
  const { user, refresh } = useAuth();
  // AUTH_MODE=none: "Log out" would only bounce straight back in, so it is hidden.
  const { config: authConfig } = useAuthConfig();
  const nav = useNavigate();
  const location = useLocation();
  const mainRef = usePageFade<HTMLElement>(location.pathname);
  const [navOpen, setNavOpen] = useState(false);
  const [othersOpen, setOthersOpen] = useState(false);
  const [showChangelog, setShowChangelog] = useState(false);
  const { version, update } = useUpdate();
  // A game on a phone fills the screen with its own bottom bar.
  const immersive = useIsImmersive();
  const fill = useIsFill();
  const focused = useIsFocused();
  const tint = useTheme().id === 'classic';

  // Auto-close mobile drawer and the admin menu on route change
  useEffect(() => {
    setNavOpen(false);
  }, [location.pathname]);

  async function logout() {
    if (await endSession()) return;
    await refresh();
    nav('/login');
  }

  // chess.com's menu has colourful icons: each place gets its own colour, as the
  // line and a light fill of the same icon. Other themes draw icons their way.
  const iconTint = (to: string) => (tint && NAV_TINTS[to]
    ? { color: NAV_TINTS[to], fill: NAV_TINTS[to], fillOpacity: 0.28 } : undefined);

  function SideItem({ to, icon: Icon, label }: { to: string; icon: React.ElementType; label: string }) {
    return (
      <NavLink
        to={to}
        end={to === '/'}
        title={label}
        className={({ isActive }) =>
          cn(
            'flex items-center gap-3 rounded-md px-3 py-2 text-base font-bold transition-colors [@media(max-height:780px)]:py-1.5',
            isActive ? 'bg-black/30 text-white' : 'text-white/75 hover:bg-black/20 hover:text-white',
          )
        }
      >
        <Icon className="h-6 w-6 shrink-0" strokeWidth={2.2} style={iconTint(to)} />
        <span className="min-w-0 truncate">{label}</span>
      </NavLink>
    );
  }

  function MobileNavItem({ to, icon: Icon, label }: { to: string; icon: React.ElementType; label: string }) {
    return (
      <NavLink
        to={to}
        end
        className={({ isActive }) =>
          cn(
            'flex items-center gap-3 rounded-xl px-3 py-2.5 text-sm font-medium transition-colors',
            isActive
              ? 'bg-black/30 text-white'
              : 'text-white/80 hover:bg-black/20 hover:text-white',
          )
        }
      >
        <Icon className="h-5 w-5" style={iconTint(to)} />
        <span>{label}</span>
      </NavLink>
    );
  }

  const destinations: { to: string; icon: React.ElementType; label: string }[] = [
    { to: '/', icon: Home, label: t('app.home') },
    { to: '/play', icon: Swords, label: t('home.playTitle') },
    { to: '/review', icon: BookOpen, label: t('home.reviewTitle') },
    { to: '/train', icon: Target, label: t('train.nav', { defaultValue: 'Train' }) },
    { to: '/learn', icon: GraduationCap, label: t('learn.nav') },
    { to: '/openings', icon: BookMarked, label: t('openings.nav', { defaultValue: 'Openings' }) },
    { to: '/players', icon: Users, label: t('players.nav', { defaultValue: 'Players' }) },
  ];
  // Everything used less often, behind "Other", as on chess.com.
  const others: typeof destinations = [
    { to: '/insights', icon: BarChart3, label: t('insights.title', { defaultValue: 'Insights' }) },
    { to: '/plan', icon: ListChecks, label: t('plan.nav', { defaultValue: 'Plan' }) },
    { to: '/lab', icon: Microscope, label: t('lab.nav', { defaultValue: 'Lab' }) },
    { to: '/scout', icon: ScanSearch, label: t('scout.nav') },
  ];
  const inOthers = [...others.map((d) => d.to), '/admin'].some((to) => location.pathname.startsWith(to));

  return (
    <div className={cn('app-page flex flex-col bg-panel dark:bg-chesscom-950', !focused && (isRtl(uiLang) ? 'lg:pr-[184px]' : 'lg:pl-[184px]'), fill ? 'h-[100dvh] overflow-hidden' : 'min-h-screen')}>
      {/* Never over a board: there the chip by the version has to do. */}
      {!immersive && !fill && !/^\/(review\/[^/]+|(play|train|lab|openings|scout|learn)\b)/.test(location.pathname) && <UpdateNotice update={update} />}
      {/* Desktop sidebar — chess.com's left rail. */}
      <aside className={cn("app-nav fixed inset-y-0 z-30 hidden w-[184px] flex-col overflow-y-auto bg-nav px-2 pb-3 pt-3 text-white [scrollbar-width:thin]", !focused && "lg:flex", isRtl(uiLang) ? "right-0" : "left-0")}>
        <NavLink to="/" className="mb-3 flex items-center gap-2 px-2 py-1">
          <LogoMark size={32} />
          <span className="font-display text-[24px] font-extrabold tracking-tight">{t('app.name')}</span>
        </NavLink>
        <nav aria-label={t('app.name')} className="space-y-0.5">
          {destinations.map((d) => <SideItem key={d.to} {...d} />)}
          <button type="button" onClick={() => setOthersOpen((v) => !v)} aria-expanded={othersOpen}
            className={cn('flex w-full items-center gap-3 rounded-md px-3 py-2 text-start text-base font-bold transition-colors', inOthers || othersOpen ? 'bg-black/30 text-white' : 'text-white/85 hover:bg-black/20 hover:text-white')}>
            <Ellipsis className="h-6 w-6 shrink-0" strokeWidth={2.2} />
            <span className="min-w-0 truncate">{t('app.other')}</span>
          </button>
          {othersOpen && (
            <>
              <div className="fixed inset-y-0 end-0 start-[184px] z-30" onClick={() => setOthersOpen(false)} aria-hidden />
              {/* Fixed, because the sidebar scrolls and would clip it. */}
              <div className="fixed inset-y-0 start-[184px] z-40 w-52 space-y-0.5 overflow-y-auto bg-[#1f1e1b] px-2 pt-16 shadow-lift" onClick={() => setOthersOpen(false)} data-testid="other-menu">
                {others.map((d) => <SideItem key={d.to} {...d} />)}
                {user?.role === 'admin' && (
                  <div className="pt-3" role="group" aria-label={t('common.admin', { defaultValue: 'Admin' })}>
                    <div className="px-3 pb-1 text-[11px] font-bold uppercase tracking-wide text-white/45">{t('common.admin', { defaultValue: 'Admin' })}</div>
                    <SideItem to="/admin/users" icon={Users} label={t('admin.users')} />
                    <SideItem to="/admin/system" icon={Server} label={t('admin.system')} />
                  </div>
                )}
              </div>
            </>
          )}
        </nav>

        <div className="mt-auto space-y-1 pt-4">
          {onOpenPalette && (
            <button
              onClick={onOpenPalette}
              className="flex w-full items-center gap-3 rounded-md bg-black/25 px-3 py-2 text-sm font-semibold text-white/70 hover:bg-black/35 hover:text-white"
              title={t('palette.open')}
            >
              <Search className="h-4 w-4 shrink-0" />
              <span className="min-w-0 flex-1 truncate text-start">{t('palette.search', { defaultValue: 'Search' })}</span>
              <kbd className="font-mono text-[11px] text-white/45">⌘K</kbd>
            </button>
          )}
          <NavLink
            to={`/players/${user?.id ?? ''}`}
            className={({ isActive }) => cn('flex items-center gap-2.5 rounded-md px-2 py-1.5', isActive ? 'bg-black/30' : 'hover:bg-black/20')}
            title={`${user?.profile.display_name ?? ''} @${user?.username ?? ''}`}
          >
            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded bg-black/30 text-lg leading-none">{user?.profile.avatar_emoji ?? '♟'}</span>
            <span className="min-w-0 flex-1 leading-tight">
              <span className="block truncate text-sm font-bold">{user?.profile.display_name}</span>
              <span className="block truncate text-[11px] text-white/50">@{user?.username}</span>
            </span>
          </NavLink>
          <div className="flex items-center gap-0.5">
            <NavLink to="/settings" aria-label={t('common.settings')} title={t('common.settings')} className={({ isActive }) => cn('rounded-md p-2 hover:bg-black/20 hover:text-white', isActive ? 'bg-black/30 text-white' : 'text-white/60')}>
              <SettingsIcon className="h-5 w-5" />
            </NavLink>
            <select
              value={uiLang}
              onChange={(e) => i18n.changeLanguage(e.target.value)}
              aria-label={t('settings.language')}
              title={t('settings.language')}
              className="cursor-pointer rounded-md bg-transparent py-1.5 ps-1.5 text-xs font-bold text-white/60 hover:bg-black/20 hover:text-white focus:outline-none [&>option]:bg-chesscom-900"
            >
              {LANGUAGES.map((l) => <option key={l.code} value={l.code}>{l.short}</option>)}
            </select>
            {onOpenShortcuts && (
              <button
                onClick={onOpenShortcuts}
                className="rounded-md p-2 text-white/60 hover:bg-black/20 hover:text-white"
                title={t('shortcuts.title', { defaultValue: 'Keyboard shortcuts' })}
              >
                <Keyboard className="h-4 w-4" />
              </button>
            )}
            {!authConfig.auth_disabled && (
              <button
                onClick={logout}
                className="ms-auto rounded-md p-2 text-white/60 hover:bg-bad/20 hover:text-white"
                title={t('common.logout')}
                aria-label={t('common.logout')}
              >
                <LogOut className="h-4 w-4" />
              </button>
            )}
          </div>
        </div>
      </aside>

      {/* Tablet / phone top bar. */}
      <header className="sticky top-0 z-30 bg-nav text-white shadow-soft lg:hidden">
        <div className="flex h-14 items-center gap-2 px-3 sm:px-6">
          {immersive && (
            <button
              onClick={() => (window.history.length > 1 ? nav(-1) : nav('/'))}
              className="-ml-1 rounded-md p-1.5 text-white/80 hover:bg-black/20"
              aria-label={t('common.back')}
              title={t('common.back')}
            >
              <ChevronLeft className="h-6 w-6" />
            </button>
          )}
          <NavLink to="/" className="flex shrink-0 items-center gap-2">
            <LogoMark size={28} />
            <span className="text-lg font-extrabold tracking-tight">{t('app.name')}</span>
          </NavLink>
          <div className="ml-auto flex items-center gap-1">
            {onOpenPalette && (
              <button onClick={onOpenPalette} className="rounded-md p-2 text-white/70 hover:bg-black/20 hover:text-white" title={t('palette.open')}>
                <Search className="h-5 w-5" />
              </button>
            )}
            <button onClick={() => setNavOpen(true)} className="relative rounded-md p-2 text-white/80 hover:bg-black/20" aria-label={t('common.menu', { defaultValue: 'Menu' })}>
              <Menu className="h-5 w-5" />
              {update && <span data-testid="update-dot" className="absolute end-1.5 top-1.5 h-2 w-2 rounded-full bg-gold-500 ring-2 ring-nav" />}
            </button>
          </div>
        </div>
      </header>

      {/* Mobile drawer */}
      {navOpen && (
        <>
          <div className="fixed inset-0 z-40 bg-black/50 lg:hidden" onClick={() => setNavOpen(false)} />
          <aside className="fixed inset-y-0 right-0 z-50 flex w-72 max-w-[85vw] flex-col overflow-y-auto bg-nav p-4 text-white lg:hidden">
            <div className="mb-3 flex items-center justify-between">
              <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-xs">
                <LogoLockup size={24} />
                {version && (
                  <button onClick={() => setShowChangelog(true)} className="text-chesscom-400 hover:text-white" title={t('common.viewChangelog')}>
                    v{version}
                  </button>
                )}
                <UpdateChip update={update} className="text-gold-400" />
              </div>
              <button onClick={() => setNavOpen(false)} className="rounded-lg p-1.5 text-chesscom-300 hover:bg-chesscom-800">
                <X className="h-5 w-5" />
              </button>
            </div>
            {user && (
              <NavLink
                to={`/players/${user.id}`}
                className="mb-3 flex items-center gap-2 rounded-lg bg-chesscom-800/60 px-3 py-2 hover:bg-chesscom-800"
              >
                <span className="text-xl leading-none">{user.profile.avatar_emoji ?? '♟'}</span>
                <div className="min-w-0 flex-1 leading-tight">
                  <div className="truncate text-sm font-medium">{user.profile.display_name}</div>
                  <div className="truncate text-xs text-chesscom-400">@{user.username}</div>
                </div>
              </NavLink>
            )}
            <nav className="space-y-1">
              <MobileNavItem to="/" icon={Home} label={t('app.home')} />
              <MobileNavItem to="/play" icon={Swords} label={t('home.playTitle')} />
              <MobileNavItem to="/review" icon={BookOpen} label={t('home.reviewTitle')} />
              <MobileNavItem to="/insights" icon={BarChart3} label={t('insights.title', { defaultValue: 'Insights' })} />
              <MobileNavItem to="/train" icon={Target} label={t('train.nav', { defaultValue: 'Train' })} />
              <MobileNavItem to="/learn" icon={GraduationCap} label={t('learn.nav')} />
              <MobileNavItem to="/openings" icon={BookMarked} label={t('openings.nav', { defaultValue: 'Openings' })} />
              <MobileNavItem to="/plan" icon={ListChecks} label={t('plan.nav', { defaultValue: 'Plan' })} />
              <MobileNavItem to="/players" icon={Users} label={t('players.nav', { defaultValue: 'Players' })} />
              <MobileNavItem to="/lab" icon={Microscope} label={t('lab.nav', { defaultValue: 'Lab' })} />
              <MobileNavItem to="/scout" icon={ScanSearch} label={t('scout.nav')} />
              <MobileNavItem to="/settings" icon={SettingsIcon} label={t('common.settings')} />
              {user?.role === 'admin' && (
                <>
                  <div className="px-3 pt-4 pb-1 text-[11px] uppercase tracking-wide text-chesscom-400">{t('common.admin')}</div>
                  <MobileNavItem to="/admin/users" icon={Users} label={t('admin.users')} />
                  <MobileNavItem to="/admin/system" icon={Server} label={t('admin.system')} />
                </>
              )}
            </nav>
            <div className="mt-auto space-y-2 pt-6">
              <div className="flex flex-wrap gap-1">
                {LANGUAGES.map((l) => (
                  <button key={l.code} onClick={() => i18n.changeLanguage(l.code)} className={cn('flex-1 rounded-lg px-2 py-1 text-xs', uiLang === l.code ? 'bg-gold-500 text-chesscom-900' : 'bg-chesscom-800 text-chesscom-200')}>{l.short}</button>
                ))}
              </div>
              {!authConfig.auth_disabled && (
                <button onClick={logout} className="flex w-full items-center gap-3 rounded-lg px-3 py-2 text-sm text-chesscom-200 hover:bg-chesscom-800">
                  <LogOut className="h-4 w-4" />
                  {t('common.logout')}
                </button>
              )}
            </div>
          </aside>
        </>
      )}

      {/* Main content */}
      <main ref={mainRef} className={cn('flex-1', fill && 'min-h-0', !immersive && 'pb-[calc(4rem+env(safe-area-inset-bottom))] lg:pb-0')}>
        {/* These pages lay out columns around a board sized to the
            viewport height, so on lg+ it gets the full width and thin padding. */}
        <div className={fill ? 'h-full' : cn(
          'mx-auto px-3 py-4 sm:px-6 sm:py-6',
          /^\/(review\/[^/]+|(play|train|lab|openings|scout)\b)/.test(location.pathname) ? 'max-w-[1920px] lg:px-3 lg:py-3' : 'max-w-7xl',
        )}>
          <Outlet />
        </div>
      </main>

      {/* Footer, in the corner: the one place the repo is advertised, and the version. */}
      <footer className="hidden px-4 py-3 text-xs text-chesscom-400 lg:block">
        <div className="flex h-5 items-center justify-end gap-2">
          <GitHubStar />
          {version && showStar && <span aria-hidden="true">·</span>}
          {version && (
            <button
              onClick={() => setShowChangelog(true)}
              className="hover:text-chesscom-700 dark:hover:text-chesscom-200"
              title={t('common.viewChangelog')}
            >
              Patzer v{version}
            </button>
          )}
          <UpdateChip update={update} />
        </div>
      </footer>

      {/* Phone tab bar, like a mobile app: the four places used most, and
          everything else behind More. */}
      {!immersive && (
        <nav
          aria-label={t('common.menu', { defaultValue: 'Menu' })}
          className="fixed inset-x-0 bottom-0 z-30 border-t border-black/30 bg-nav text-white lg:hidden"
          style={{ paddingBottom: 'env(safe-area-inset-bottom)' }}
          data-testid="tab-bar"
        >
          <div className="mx-auto flex h-16 max-w-xl items-stretch">
            {destinations.filter((d) => ['/', '/play', '/review', '/learn'].includes(d.to)).map(({ to, icon: Icon, label }) => (
              <NavLink
                key={to}
                to={to}
                end={to === '/'}
                className={({ isActive }) => cn(
                  'flex min-w-0 flex-1 flex-col items-center justify-center gap-0.5 text-[11px] font-bold transition-colors',
                  isActive ? 'text-white' : 'text-white/55',
                )}
              >
                {({ isActive }) => (
                  <>
                    <Icon className={cn('h-6 w-6', isActive && 'text-green-400')} strokeWidth={2.2} style={isActive ? iconTint(to) : undefined} />
                    <span className="max-w-full truncate px-1">{label}</span>
                  </>
                )}
              </NavLink>
            ))}
            <button
              onClick={() => setNavOpen(true)}
              className="flex min-w-0 flex-1 flex-col items-center justify-center gap-0.5 text-[11px] font-bold text-white/55"
            >
              <MoreHorizontal className="h-6 w-6" strokeWidth={2.2} />
              <span>{t('play.more')}</span>
            </button>
          </div>
        </nav>
      )}

      {showChangelog && <ChangelogModal onClose={() => setShowChangelog(false)} />}
    </div>
  );
}
