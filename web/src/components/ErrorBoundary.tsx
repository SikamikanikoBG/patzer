// Without this, one error while drawing a page makes React remove everything:
// the player is left with an empty, black window and no way back. Games live on
// the server, so a reload is all it takes — say so.

import { Component, type ReactNode } from 'react';
import i18n from '../i18n';

export default class ErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  override render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div role="alert" className="mx-auto flex min-h-screen max-w-sm flex-col items-center justify-center gap-4 p-6 text-center">
        <h1 className="text-xl font-extrabold">{i18n.t('crash.title')}</h1>
        <p className="text-sm text-chesscom-500">{i18n.t('crash.body')}</p>
        <button onClick={() => window.location.reload()} className="btn-primary h-12 w-full">{i18n.t('crash.reload')}</button>
        <button onClick={() => window.location.assign('/')} className="btn-secondary h-12 w-full">{i18n.t('crash.home')}</button>
      </div>
    );
  }
}
