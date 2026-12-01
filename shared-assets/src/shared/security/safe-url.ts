/**
 * 默认允许的协议。相对路径不走 URL 解析，单独处理。
 */
const DEFAULT_ALLOWED_PROTOCOLS = new Set(['http:', 'https:', 'mailto:', 'tel:']);

/**
 * 控制字符会被浏览器截断或忽略，可用来伪装真实目标。
 */
const CONTROL_CHARACTER_PATTERN = /[\p{Cc}]/u;

/**
 * URL 校验选项。
 */
export interface ISafeUrlOptions {
  /** 允许的协议集合；默认 http、https、mailto、tel。 */
  allowedProtocols?: readonly string[];
  /** 允许的 host 白名单；为空时不限制 host。 */
  allowedHosts?: readonly string[];
  /** 是否允许 `/path` 形式的站内相对路径；默认允许。 */
  allowRelative?: boolean;
}

/**
 * 校验并把动态 URL 收敛到安全值。
 *
 * 规则：
 * - 拒绝 `javascript:` / `data:` / `vbscript:` 等伪协议；
 * - 拒绝 `//host` 协议相对地址（会被解析成跨站）；
 * - 拒绝反斜杠（浏览器会归一化成 `/`，可绕过 `//` 检查）与控制字符；
 * - 相对路径只允许单斜杠开头，且可用 `allowRelative` 关闭。
 *
 * @param raw - 待校验的 URL。
 * @param options - 协议、host 白名单与相对路径策略。
 * @returns 合法的 URL；不合法时返回 null。
 */
export function safeUrl(raw: string, options: ISafeUrlOptions = {}): string | null {
  const allowRelative = options.allowRelative ?? true;
  const allowedProtocols = new Set(options.allowedProtocols ?? DEFAULT_ALLOWED_PROTOCOLS);
  const value = raw.trim();

  if (!value || CONTROL_CHARACTER_PATTERN.test(value) || value.includes('\\')) {
    return null;
  }

  if (value.startsWith('//')) {
    return null;
  }

  if (value.startsWith('/')) {
    return allowRelative ? value : null;
  }

  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return null;
  }

  if (!allowedProtocols.has(parsed.protocol)) {
    return null;
  }

  if (options.allowedHosts && options.allowedHosts.length > 0) {
    if ((parsed.protocol === 'http:' || parsed.protocol === 'https:') && !options.allowedHosts.includes(parsed.host)) {
      return null;
    }
  }

  return value;
}

/**
 * 校验 URL，不合法时直接失败。
 *
 * @param raw - 待校验的 URL。
 * @param options - 协议、host 白名单与相对路径策略。
 * @returns 合法的 URL。
 * @throws Error 当 URL 不在允许范围内时。
 */
export function assertSafeUrl(raw: string, options: ISafeUrlOptions = {}): string {
  const value = safeUrl(raw, options);

  if (value === null) {
    throw new Error(`URL 不在允许范围内: ${raw}`);
  }

  return value;
}
