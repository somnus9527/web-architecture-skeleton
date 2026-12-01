import { fireEvent, render, screen } from '@testing-library/react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ThemeModeProvider } from '@/shared/theme/theme-mode-provider';
import { ThemeToggle } from '@/shared/ui/theme-toggle';

describe('ThemeToggle', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('should expose an accessible name and switch between light and dark', () => {
    render(
      <ThemeModeProvider initialMode="light">
        <ThemeToggle label="切换主题" />
      </ThemeModeProvider>,
    );

    const button = screen.getByRole('button', { name: '切换主题' });

    expect(document.documentElement.dataset.theme).toBe('light');

    fireEvent.click(button);
    expect(document.documentElement.dataset.theme).toBe('dark');

    fireEvent.click(button);
    expect(document.documentElement.dataset.theme).toBe('light');
  });

  it('should render the server-visible resolution on the first frame in system mode', () => {
    // 深色系统的解析结果只有浏览器知道。首帧读它会让 SSR 与客户端首次渲染不一致，
    // React 直接判定 hydration 失败（实测 diff 落在月亮/太阳图标）——因此首帧必须落回服务端能算出的 light。
    vi.stubGlobal('matchMedia', () => ({
      matches: true,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }));

    const markup = renderToStaticMarkup(
      <ThemeModeProvider initialMode="system">
        <ThemeToggle label="切换主题" />
      </ThemeModeProvider>,
    );

    expect(markup).toContain('lucide-moon');
    expect(markup).not.toContain('lucide-sun');
  });
});
