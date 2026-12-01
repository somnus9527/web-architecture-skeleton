import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';

import {
  applyResolvedTheme,
  readStoredThemeMode,
  resolveTheme,
  storeThemeMode,
  systemPrefersDark,
  type ThemeMode,
} from './theme-mode';

import { ThemeModeContext } from './theme-mode-context';

/** 系统深浅偏好查询。 */
const DARK_MEDIA_QUERY = '(prefers-color-scheme: dark)';

/**
 * 订阅系统深浅偏好变化。
 *
 * @param onChange - 偏好变化回调。
 * @returns 取消订阅函数。
 */
function subscribeSystemTheme(onChange: () => void): () => void {
  const query = window.matchMedia(DARK_MEDIA_QUERY);
  query.addEventListener('change', onChange);

  return () => query.removeEventListener('change', onChange);
}

/**
 * 订阅同源其它标签页对主题键的修改。
 *
 * @param onChange - 存储变化回调。
 * @returns 取消订阅函数。
 */
function subscribeStoredTheme(onChange: () => void): () => void {
  window.addEventListener('storage', onChange);

  return () => window.removeEventListener('storage', onChange);
}

/**
 * 服务端读不到 localStorage：返回 undefined，让 `initialMode`（服务端 cookie）接管。
 *
 * @returns 恒为 undefined。
 */
function readServerStoredMode(): ThemeMode | undefined {
  return undefined;
}

/**
 * 服务端没有 `prefers-color-scheme`：按 light 处理，这是 SSR 唯一能算出的结果。
 *
 * @returns 恒为 false。
 */
function readServerPrefersDark(): boolean {
  return false;
}

/**
 * 主题模式 Provider：解析 system、写 `<html data-theme>`、同步 localStorage 与 cookie。
 *
 * **首帧必须与 SSR 逐字节一致**。`localStorage` 与 `prefers-color-scheme` 只有浏览器知道，若在
 * `useState` 初始化器里读取，服务端会把 `system` 解析成 light 渲染月亮图标，深色系统的客户端首帧却解析成
 * dark 渲染太阳图标，React 判定 hydration 失败并整棵树重渲染。这里改用 `useSyncExternalStore`：
 * hydration 期间返回服务端快照，订阅生效后再切到浏览器真实值，因此不需要在 effect 里 `setState`。
 *
 * 首个 commit 不覆盖 `<html data-theme>`：引导脚本（`public/theme-bootstrap.js`）已经在样式与 React 之前
 * 把真实主题写进 DOM，首帧回写会让深色用户看到一次亮色闪烁。
 *
 * @param props - 初始模式（SSR 从 cookie 注入）与子树。
 * @returns 主题上下文 Provider。
 */
export function ThemeModeProvider({ children, initialMode }: { children: ReactNode; initialMode?: ThemeMode }) {
  const storedMode = useSyncExternalStore(subscribeStoredTheme, readStoredThemeMode, readServerStoredMode);
  const prefersDark = useSyncExternalStore(subscribeSystemTheme, systemPrefersDark, readServerPrefersDark);
  const [userMode, setUserMode] = useState<ThemeMode | undefined>(undefined);
  // 优先级：本次会话的显式选择 → localStorage → 服务端 cookie → system。
  const mode = userMode ?? storedMode ?? initialMode ?? 'system';
  const resolved = resolveTheme(mode, prefersDark);
  const isFirstCommit = useRef(true);

  useEffect(() => {
    storeThemeMode(mode);
  }, [mode]);

  useEffect(() => {
    const isFirstCommitOnBootstrap = isFirstCommit.current && document.documentElement.dataset.theme !== undefined;
    isFirstCommit.current = false;

    if (isFirstCommitOnBootstrap) {
      // 引导脚本已经写好真实主题；首个 commit 回写会让深色用户看到一次亮色闪烁。
      return;
    }

    applyResolvedTheme(resolved);
  }, [resolved]);

  const value = useMemo(() => ({ mode, resolved, setMode: setUserMode }), [mode, resolved]);

  return <ThemeModeContext.Provider value={value}>{children}</ThemeModeContext.Provider>;
}
