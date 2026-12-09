// ErrorBoundary.tsx - Last line of defence: a render error anywhere shows a
// recoverable full-screen message instead of a blank WebView. ScreenBoundary
// (below) wraps each screen, so one broken screen leaves the others usable.
import React from 'react';

interface Props {
  children: React.ReactNode;
  // Shown in the message, e.g. "AniStream".
  appName: string;
}

interface State { failed: boolean }

let renderErrorListener: ((error: unknown, componentStack?: string) => void) | null = null;

/** Lets the app record render errors (error reporting). One listener; null removes it. */
export function setRenderErrorListener(listener: ((error: unknown, componentStack?: string) => void) | null): void {
  renderErrorListener = listener;
}

export class ErrorBoundary extends React.Component<Props, State> {
  state: State = { failed: false };

  static getDerivedStateFromError(): State {
    return { failed: true };
  }

  componentDidCatch(error: unknown, info?: { componentStack?: string | null }) {
    console.error('[ErrorBoundary] render failed:', error);
    try { renderErrorListener?.(error, info?.componentStack ?? undefined); } catch { /* reporting must not break recovery */ }
  }

  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div role="alert" style={{
        position: 'fixed', inset: 0, display: 'flex', flexDirection: 'column',
        alignItems: 'center', justifyContent: 'center', gap: '14px', padding: '32px',
        textAlign: 'center', background: 'var(--bg-main)', color: 'var(--text-primary)'
      }}>
        <h1 style={{ fontSize: '20px', fontWeight: 800 }}>Something went wrong</h1>
        <p style={{ fontSize: '14px', color: 'var(--text-secondary)', maxWidth: '300px', lineHeight: 1.5 }}>
          {this.props.appName} hit an unexpected problem. Your history and My List are safe.
        </p>
        <button
          onClick={() => window.location.reload()}
          style={{
            padding: '12px 28px', borderRadius: '6px', border: 'none',
            background: '#fff', color: '#000', fontSize: '15px', fontWeight: 800
          }}
        >
          Restart
        </button>
      </div>
    );
  }
}

interface ScreenProps {
  children: React.ReactNode;
  // Offered as "Go back" (a title page, the player); tabs have none.
  onBack?: () => void;
  // Changing it (another title, another tab) clears the error.
  resetKey?: unknown;
  // Covers the whole window (the player) rather than its container.
  fullScreen?: boolean;
}

/**
 * One screen's boundary: a render error shows a message filling that screen
 * with Try again (renders it afresh) and, where there is one, Go back. The
 * rest of the app (dock, other tabs, the player) keeps working.
 */
export class ScreenBoundary extends React.Component<ScreenProps, State> {
  state: State = { failed: false };

  static getDerivedStateFromError(): State {
    return { failed: true };
  }

  componentDidCatch(error: unknown, info?: { componentStack?: string | null }) {
    console.error('[ScreenBoundary] render failed:', error);
    try { renderErrorListener?.(error, info?.componentStack ?? undefined); } catch { /* reporting must not break recovery */ }
  }

  componentDidUpdate(prev: ScreenProps) {
    if (this.state.failed && !Object.is(prev.resetKey, this.props.resetKey)) this.setState({ failed: false });
  }

  render() {
    if (!this.state.failed) return this.props.children;
    const { onBack, fullScreen } = this.props;
    const button: React.CSSProperties = {
      padding: '11px 22px', borderRadius: '6px', fontSize: '14px', fontWeight: 800, border: 'none'
    };
    return (
      <div role="alert" style={{
        position: fullScreen ? 'fixed' : 'absolute', inset: 0, zIndex: fullScreen ? 10000 : 1, display: 'flex', flexDirection: 'column',
        alignItems: 'center', justifyContent: 'center', gap: '14px', padding: '32px',
        textAlign: 'center', background: 'var(--bg-main)', color: 'var(--text-primary)'
      }}>
        <h2 style={{ fontSize: '18px', fontWeight: 800 }}>This screen hit a problem</h2>
        <p style={{ fontSize: '14px', color: 'var(--text-secondary)', maxWidth: '300px', lineHeight: 1.5 }}>
          The rest of the app still works. Your history and My List are safe.
        </p>
        <div style={{ display: 'flex', gap: '10px' }}>
          <button className="interactive" onClick={() => this.setState({ failed: false })} style={{ ...button, background: '#fff', color: '#000' }}>
            Try again
          </button>
          {onBack && (
            <button className="interactive glass-pill" onClick={onBack} style={{ ...button, color: 'var(--text-primary)' }}>
              Go back
            </button>
          )}
        </div>
      </div>
    );
  }
}
