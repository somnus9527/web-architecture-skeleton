import i18n from 'i18next';
import { initReactI18next, useTranslation } from 'react-i18next';

import { appEnv } from '@/shared/config/app-env';

import enUS from './en-US.json';
import zhCN from './zh-CN.json';

/**
 * 当前 SPA 支持的语言编码。
 */
export type LocaleCode = 'zh-CN' | 'en-US';

const DEFAULT_LOCALE: LocaleCode = 'zh-CN';
const SUPPORTED_LOCALES: readonly LocaleCode[] = ['zh-CN', 'en-US'];
const LOCALE_STORAGE_KEY = `${appEnv.appTitle}:locale`;

/**
 * 判断任意值是否为受支持的语言编码。
 *
 * @param value - 待判断值。
 * @returns 是否为受支持的语言编码。
 */
function isLocaleCode(value: string | null | undefined): value is LocaleCode {
  return value === 'zh-CN' || value === 'en-US';
}

/**
 * 读取上次选择的语言；隐私模式或禁用存储时回退到空。
 *
 * @returns 已持久化的语言编码，未选择过返回 null。
 */
function readStoredLocale(): LocaleCode | null {
  try {
    const stored = window.localStorage.getItem(LOCALE_STORAGE_KEY);

    return isLocaleCode(stored) ? stored : null;
  } catch {
    return null;
  }
}

/**
 * 把当前语言同步到 `<html lang>`，供 CSS 字体栈与无障碍朗读使用。
 *
 * @param locale - 当前语言编码。
 */
function applyDocumentLanguage(locale: LocaleCode): void {
  if (typeof document !== 'undefined') {
    document.documentElement.lang = locale;
  }
}

/* 默认保持中文，避免首次访问因浏览器语言不同而改变骨架既有文案；用户切换后以存储为准。 */
const initialLocale = readStoredLocale() ?? DEFAULT_LOCALE;

void i18n.use(initReactI18next).init({
  resources: {
    'zh-CN': { translation: zhCN },
    'en-US': { translation: enUS },
  },
  lng: initialLocale,
  fallbackLng: DEFAULT_LOCALE,
  supportedLngs: [...SUPPORTED_LOCALES],
  keySeparator: false,
  nsSeparator: false,
  returnNull: false,
  interpolation: {
    escapeValue: false,
  },
  initAsync: false,
});

applyDocumentLanguage(initialLocale);

/**
 * 切换语言：更新 i18next、持久化选择，并同步 `<html lang>`。
 *
 * @param locale - 目标语言编码。
 * @returns 切换完成后的 Promise。
 */
export async function setLocale(locale: LocaleCode): Promise<void> {
  if (!SUPPORTED_LOCALES.includes(locale)) {
    return;
  }

  await i18n.changeLanguage(locale);
  applyDocumentLanguage(locale);

  try {
    window.localStorage.setItem(LOCALE_STORAGE_KEY, locale);
  } catch {
    /* 存储不可用时只保留本次会话内的语言，不阻断切换。 */
  }
}

/**
 * 读取当前语言。
 *
 * @returns 当前语言编码。
 */
export function getLocale(): LocaleCode {
  return isLocaleCode(i18n.resolvedLanguage) ? i18n.resolvedLanguage : DEFAULT_LOCALE;
}

/**
 * 组件内使用的响应式文案函数：语言变化时触发重新渲染。
 *
 * @returns 当前语言下的文案函数。
 */
export function useT(): (key: string) => string {
  const { t } = useTranslation();

  return t;
}

/**
 * 非 React 模块（API client、日志等）使用的文案函数；在调用时按当前语言求值。
 *
 * @param key - 文案资源中的稳定 key。
 * @returns 当前语言下的用户可见文案。
 */
export function t(key: string): string {
  return i18n.t(key);
}

export { i18n };
