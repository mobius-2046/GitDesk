import { openCheatsheet, openRepoByPath, openRepoFlow, useAppStore } from '../stores/appStore';
import { formatRelativeMs } from '../utils';
import { ErrorBanner } from './ErrorBanner';

function BranchMark(): React.JSX.Element {
  return (
    <svg className="welcome-logo" viewBox="0 0 48 48" aria-hidden="true">
      <circle cx="14" cy="12" r="5" fill="none" stroke="currentColor" strokeWidth="3" />
      <circle cx="14" cy="36" r="5" fill="none" stroke="currentColor" strokeWidth="3" />
      <circle cx="34" cy="22" r="5" fill="none" stroke="currentColor" strokeWidth="3" />
      <path
        d="M14 17 V31 M14 24 C14 22, 24 22, 29 22"
        fill="none"
        stroke="currentColor"
        strokeWidth="3"
        strokeLinecap="round"
      />
    </svg>
  );
}

/** Welcome screen: open a repository via the native folder dialog or recents. */
export function Welcome(): React.JSX.Element {
  const recents = useAppStore((s) => s.recents);
  const opening = useAppStore((s) => s.opening);
  return (
    <div className="welcome">
      <div className="welcome-card">
        <BranchMark />
        <h1>GitDesk</h1>
        <p className="welcome-sub">
          快速、稳定的图形化 Git 桌面客户端。界面与 Git 命令隔离运行，不卡死、不崩溃。
        </p>
        <ErrorBanner />
        <button
          className="btn primary welcome-open"
          onClick={() => void openRepoFlow()}
          disabled={opening}
        >
          {opening ? '正在打开…' : '打开仓库'}
        </button>
        <button className="link-btn welcome-cheatsheet" onClick={() => openCheatsheet()}>
          Git 命令速查
        </button>
        <div className="recents">
          <div className="recents-title">最近打开</div>
          {recents.length === 0 ? (
            <div className="empty-hint">
              还没有记录。点击“打开仓库”，选择一个包含 .git 的文件夹开始。
            </div>
          ) : (
            <ul className="recent-list">
              {recents.map((r) => (
                <li key={r.path}>
                  <button
                    className="recent-item"
                    disabled={opening}
                    onClick={() => void openRepoByPath(r.path)}
                  >
                    <span className="recent-name">{r.name}</span>
                    <span className="recent-path">{r.path}</span>
                    <span className="recent-time">{formatRelativeMs(r.lastOpenedAt)}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
        <p className="welcome-foot">
          需要系统已安装 Git 2.30 或更高版本 · 当前版本仅支持本地仓库操作
        </p>
      </div>
    </div>
  );
}
