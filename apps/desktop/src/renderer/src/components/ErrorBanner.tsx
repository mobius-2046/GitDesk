import { activeTabOf, clearError, useAppStore } from '../stores/appStore';

/**
 * Dismissible error banner. Technical diagnostics (git stderr tail + the
 * command that ran) are folded behind "查看详情" so the message stays readable
 * while the cause is still one click away.
 */
export function ErrorBanner(): React.JSX.Element | null {
  // App-level errors (e.g. the repository picker failed) take precedence over
  // the active tab's error, so a failed "open in new tab" is never hidden.
  const error = useAppStore((s) => s.globalError ?? activeTabOf(s)?.error ?? null);
  if (!error) return null;
  return (
    <div className="error-banner" role="alert">
      <div className="error-main">
        <span className="error-icon" aria-hidden="true">
          !
        </span>
        <div className="error-text">
          <div className="error-message">{error.message}</div>
          {error.detail && (
            <details className="error-details">
              <summary>查看详情</summary>
              <pre>{error.detail}</pre>
            </details>
          )}
        </div>
        <button
          className="icon-btn"
          aria-label="关闭错误提示"
          onClick={() => clearError()}
        >
          ×
        </button>
      </div>
    </div>
  );
}
