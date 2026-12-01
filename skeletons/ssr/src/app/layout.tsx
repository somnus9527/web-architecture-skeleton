import type { Metadata } from 'next';
import { NextIntlClientProvider } from 'next-intl';
import { cookies, headers } from 'next/headers';
import { getLocale, getMessages, getTranslations } from 'next-intl/server';
import type { ReactNode } from 'react';

import { AppProviders } from './providers';

import { validateServerConfig } from '@/bff/shared/server-config';
import { getDeploymentVersion } from '@/shared/config/deployment-version';
import { getPublicConfig } from '@/shared/config/public-config';
import { parseThemeMode, THEME_COOKIE_NAME } from '@/shared/theme/theme-mode';

import '@fontsource/inter/400.css';
import '@fontsource/inter/500.css';
import '@fontsource/inter/600.css';
import '@fontsource/inter/700.css';
import '@fontsource/inter/900.css';
import './globals.css';

/**
 * 站点级 metadata。title 走 i18n（不硬编码站名）；metadataBase 取自公开配置。
 *
 * 不设 `openGraph.locale`：语言相关的 OG 字段由公开页 metadata 按 URL 语言提供，
 * 在这里硬编码单一语言会让 `/zh-CN` 页面输出英文 OG 语言。
 *
 * @returns Next Metadata。
 */
export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('metadata');
  const { appOrigin } = getPublicConfig();
  // proxy 每请求写入的关联 ID：首屏 HTML 带上它，浏览器后续请求与 SLS 日志才能对上。
  const requestId = (await headers()).get('x-request-id');

  return {
    metadataBase: new URL(appOrigin),
    applicationName: t('siteName'),
    title: {
      default: t('siteName'),
      template: `%s | ${t('siteName')}`,
    },
    description: t('description'),
    openGraph: {
      type: 'website',
      siteName: t('siteName'),
    },
    twitter: {
      card: 'summary_large_image',
    },
    other: requestId ? { 'request-id': requestId } : undefined,
  };
}

/**
 * 根布局。首行 fail-fast 校验服务端配置，再装配 locale、Provider 与全局 provider。
 *
 * @param props - 子路由内容。
 * @returns 根 HTML 文档。
 */
export default async function RootLayout({ children }: { children: ReactNode }) {
  validateServerConfig();

  const locale = await getLocale();
  const messages = await getMessages();
  const currentReleaseId = process.env.NODE_ENV === 'production' ? getDeploymentVersion() : undefined;
  const themeMode = parseThemeMode((await cookies()).get(THEME_COOKIE_NAME)?.value);

  return (
    <html lang={locale} suppressHydrationWarning>
      <head>
        {/*
          首屏主题引导：必须是解析期同步执行、且由 HTML 解析器直接拿到的原生标签。

          为什么不用 `next/script`：它是 Client Component，`beforeInteractive` + `src` 分支在客户端渲染时
          仍会产出一个 `<script>` 元素（只是把地址塞进 `self.__next_s` 队列），React 19 在客户端 render 遇到
          script 就会报 "Encountered a script tag while rendering React component"。原生标签由服务端直出、
          由解析器同步执行，既不产生 Client Component 渲染，也不多一次排队。

          CSP 不需要放宽：脚本同源，`script-src 'self'` 已覆盖。同步执行是需求本身——深色用户的第一帧
          就必须是深色，不能等 hydration。
        */}
        {/* eslint-disable-next-line @next/next/no-sync-scripts -- 同步执行是需求本身：必须在首帧前写好 data-theme，否则深色用户会看到亮色闪烁。 */}
        <script src="/theme-bootstrap.js" />
      </head>
      <body>
        <AppProviders currentReleaseId={currentReleaseId} initialThemeMode={themeMode}>
          <NextIntlClientProvider locale={locale} messages={messages}>
            <div className="page-shell">{children}</div>
          </NextIntlClientProvider>
        </AppProviders>
      </body>
    </html>
  );
}
