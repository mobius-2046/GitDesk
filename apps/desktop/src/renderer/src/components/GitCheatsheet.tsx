import { useEffect, useMemo, useRef, useState } from 'react';
import { CHEATSHEET_CATEGORIES, CHEATSHEET_TOTAL } from '../cheatsheet';
import { closeCheatsheet, useAppStore } from '../stores/appStore';

async function copyToClipboard(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fall through to the selection-based copy path.
  }
  const active = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const textarea = document.createElement('textarea');
  textarea.value = text;
  textarea.setAttribute('readonly', '');
  textarea.style.position = 'fixed';
  textarea.style.opacity = '0';
  document.body.appendChild(textarea);
  textarea.select();
  try {
    return document.execCommand('copy');
  } finally {
    textarea.remove();
    active?.focus();
  }
}

/** Global Git command cheat-sheet dialog, available from every screen. */
export function GitCheatsheet(): React.JSX.Element | null {
  const open = useAppStore((s) => s.cheatsheetOpen);
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState('all');
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const copyTimer = useRef<number | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    setQuery('');
    setCategory('all');
    setCopiedId(null);
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault();
        closeCheatsheet();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      if (copyTimer.current !== null) {
        window.clearTimeout(copyTimer.current);
        copyTimer.current = null;
      }
      previousFocus?.focus();
    };
  }, [open]);

  const visibleCategories = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return CHEATSHEET_CATEGORIES.filter((item) => category === 'all' || item.id === category)
      .map((item) => ({
        ...item,
        commands: item.commands.filter((command) => {
          if (!needle) return true;
          const haystack = [
            item.title,
            command.command,
            command.description,
            command.note ?? '',
            ...(command.keywords ?? []),
          ]
            .join('\n')
            .toLowerCase();
          return haystack.includes(needle);
        }),
      }))
      .filter((item) => item.commands.length > 0);
  }, [category, query]);

  const visibleCount = visibleCategories.reduce((sum, item) => sum + item.commands.length, 0);

  if (!open) return null;

  const handleCopy = async (id: string, command: string): Promise<void> => {
    const ok = await copyToClipboard(command);
    if (!ok) return;
    setCopiedId(id);
    if (copyTimer.current !== null) window.clearTimeout(copyTimer.current);
    copyTimer.current = window.setTimeout(() => {
      setCopiedId((current) => (current === id ? null : current));
      copyTimer.current = null;
    }, 1600);
  };

  return (
    <div
      className="cheatsheet-overlay"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) closeCheatsheet();
      }}
    >
      <div
        className="cheatsheet-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="cheatsheet-title"
      >
        <header className="cheatsheet-header">
          <div>
            <h2 id="cheatsheet-title">Git 命令速查</h2>
            <p className="cheatsheet-subtitle">常用命令、说明与安全提示 · 点击复制即可在终端使用</p>
          </div>
          <button
            className="icon-btn"
            onClick={() => closeCheatsheet()}
            aria-label="关闭 Git 命令速查"
            title="关闭 (Esc)"
          >
            ×
          </button>
        </header>

        <div className="cheatsheet-toolbar">
          <input
            ref={inputRef}
            className="cheatsheet-search"
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="搜索命令、说明或分类，例如 rebase、stash、撤销…"
            aria-label="搜索 Git 命令"
            autoFocus
          />
        </div>

        <div className="cheatsheet-categories" role="group" aria-label="命令分类">
          <button
            type="button"
            className={`cheatsheet-chip ${category === 'all' ? 'active' : ''}`}
            aria-pressed={category === 'all'}
            onClick={() => setCategory('all')}
          >
            全部
          </button>
          {CHEATSHEET_CATEGORIES.map((item) => (
            <button
              key={item.id}
              type="button"
              className={`cheatsheet-chip ${category === item.id ? 'active' : ''}`}
              aria-pressed={category === item.id}
              onClick={() => setCategory(item.id)}
            >
              {item.title}
            </button>
          ))}
        </div>

        <div className="cheatsheet-list">
          {visibleCategories.length === 0 ? (
            <div className="cheatsheet-empty">没有匹配的命令，换个关键词或选择“全部”试试。</div>
          ) : (
            visibleCategories.map((item) => (
              <section
                key={item.id}
                className="cheatsheet-category"
                aria-labelledby={`cheatsheet-${item.id}`}
              >
                <h3 id={`cheatsheet-${item.id}`} className="cheatsheet-category-title">
                  {item.title}
                  <span className="cheatsheet-category-count">{item.commands.length}</span>
                </h3>
                {item.commands.map((command) => (
                  <div key={command.id} className="cheatsheet-item" data-command={command.id}>
                    <div className="cheatsheet-item-body">
                      <code className="cheatsheet-command">{command.command}</code>
                      <p className="cheatsheet-desc">{command.description}</p>
                      {command.note && <p className="cheatsheet-note">注意：{command.note}</p>}
                    </div>
                    <button
                      type="button"
                      className={`btn small cheatsheet-copy ${copiedId === command.id ? 'copied' : ''}`}
                      aria-label={`复制 ${command.command}`}
                      onClick={() => void handleCopy(command.id, command.command)}
                    >
                      {copiedId === command.id ? '已复制' : '复制'}
                    </button>
                  </div>
                ))}
              </section>
            ))
          )}
        </div>

        <footer className="cheatsheet-footer">
          <span>
            共 {CHEATSHEET_TOTAL} 条命令，当前显示 {visibleCount} 条
          </span>
          <span>Esc 关闭</span>
        </footer>
      </div>
    </div>
  );
}
