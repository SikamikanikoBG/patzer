// Which Patzer this is, and whether there is a newer one. Two different things
// can be new: the server was updated while this tab was open (reload and you
// have it), or a newer release exists than the one the server runs.

import { useEffect, useState } from 'react';
import { api } from '../api';

interface ReleaseInfo { enabled: boolean; updateAvailable: boolean; current: string; latest: string | null; url: string | null }

export type Update =
  | { kind: 'reload'; latest: string }
  | { kind: 'release'; latest: string; current: string; url: string | null };

const CHECK_EVERY_MS = 10 * 60_000;

export function useUpdate(): { version: string; update: Update | null } {
  // The version the server had when this page was loaded, and the one it has now.
  const [loaded, setLoaded] = useState('');
  const [now, setNow] = useState('');
  const [release, setRelease] = useState<ReleaseInfo | null>(null);

  useEffect(() => {
    let alive = true;
    const check = () => {
      if (document.visibilityState === 'hidden') return;
      api.get<{ version: string }>('/api/meta')
        .then((d) => {
          if (!alive || !d?.version) return;
          setLoaded((v) => v || d.version);
          setNow(d.version);
        })
        .catch(() => { /* restarting or offline: ask again later */ });
    };
    check();
    api.get<ReleaseInfo>('/api/meta/update')
      .then((d) => { if (alive) setRelease(d); })
      .catch(() => { /* an update check is never worth an error in the UI */ });
    const id = window.setInterval(check, CHECK_EVERY_MS);
    document.addEventListener('visibilitychange', check);
    return () => { alive = false; window.clearInterval(id); document.removeEventListener('visibilitychange', check); };
  }, []);

  const update: Update | null = loaded && now !== loaded ? { kind: 'reload', latest: now }
    : release?.enabled && release.updateAvailable && release.latest
      ? { kind: 'release', latest: release.latest, current: release.current, url: release.url }
      : null;
  return { version: loaded, update };
}
