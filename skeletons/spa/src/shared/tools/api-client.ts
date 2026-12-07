import { t } from '@/locale';
import { ERROR_CODES, SUCCESS_CODE } from '@/shared/errors/codes';
import { LOG_EVENTS } from '@/shared/observability/events';
import { resolveErrorMessageKey } from '@/shared/errors/messages';
import { logger } from '@/shared/services/logger';
import { clearSession } from '@/shared/store/session-store';

/**
 * 标准 API 响应 envelope。
 */
export interface IApiResponse<TData> {
  /**
   * 业务数据；失败时由具体 endpoint 决定是否为空。
   */
  data: TData;
  /**
   * 后端业务编码，成功统一使用 200。
   */
  code: string;
  /**
   * 面向前端展示前需要再映射的错误说明。
   */
  codeMsg: string | null;
}

/**
 * API 错误上下文。
 */
interface IApiErrorOptions {
  /**
   * HTTP 状态码；网络错误没有状态码。
   */
  status: number | null;
  /**
   * 业务错误码或前端归一错误码。
   */
  code: string;
  /**
   * 原始响应数据，用于后续日志和排障。
   */
  payload?: unknown;
}

/**
 * API client 抛出的统一错误类型。
 */
export class ApiError extends Error {
  /**
   * HTTP 状态码；网络错误为 null。
   */
  readonly status: number | null;

  /**
   * 业务错误码或前端归一错误码。
   */
  readonly code: string;

  /**
   * 原始响应数据，用于后续日志和排障。
   */
  readonly payload?: unknown;

  /**
   * 创建统一 API 错误。
   *
   * @param message - 面向前端错误态的友好说明。
   * @param options - HTTP 与业务错误上下文。
   */
  constructor(message: string, options: IApiErrorOptions) {
    super(message);
    this.name = 'ApiError';
    this.status = options.status;
    this.code = options.code;
    this.payload = options.payload;
  }
}

const API_BASE_URL = import.meta.env.VITE_API_BASE_URL?.trim() ?? '';

/**
 * 默认请求超时时间；调用方可用自己的 `signal` 覆盖取消时机。
 */
const DEFAULT_TIMEOUT_MS = 15_000;

/**
 * 组合调用方的取消信号与默认超时，浏览器不支持时退化为原信号。
 *
 * @param signal - 调用方传入的取消信号。
 * @returns 传给 fetch 的取消信号。
 */
function buildRequestSignal(signal: AbortSignal | null | undefined): AbortSignal | undefined {
  if (typeof AbortSignal.timeout !== 'function') {
    return signal ?? undefined;
  }

  const timeoutSignal = AbortSignal.timeout(DEFAULT_TIMEOUT_MS);

  if (!signal) {
    return timeoutSignal;
  }

  return typeof AbortSignal.any === 'function' ? AbortSignal.any([signal, timeoutSignal]) : signal;
}

/**
 * 把响应文本解析成 JSON；空响应或非法 JSON 返回 null，由调用方决定语义。
 *
 * @param rawBody - 响应文本。
 * @returns 解析结果或 null。
 */
function parseJsonBody(rawBody: string): unknown {
  if (rawBody.trim() === '') {
    return null;
  }

  try {
    return JSON.parse(rawBody);
  } catch {
    return null;
  }
}

/**
 * 返回当前 API base URL；具体 mock / real 地址统一来自环境文件。
 *
 * @returns API base URL。
 */
function getApiBaseUrl(): string {
  return API_BASE_URL;
}

/**
 * 规范化 API URL，避免 base URL 和 path 拼接时出现重复斜杠。
 *
 * @param path - endpoint path。
 * @returns 完整请求 URL。
 */
function buildApiUrl(path: string): string {
  return `${getApiBaseUrl().replace(/\/+$/, '')}/${path.replace(/^\/+/, '')}`;
}

/**
 * 把未知 JSON payload 尽量归一成 API envelope。
 *
 * @param payload - fetch JSON 解析结果。
 * @returns API envelope 或 null。
 */
function readApiEnvelope<TData>(payload: unknown): IApiResponse<TData> | null {
  if (!payload || typeof payload !== 'object') {
    return null;
  }

  if (!('code' in payload) || !('data' in payload) || typeof payload.code !== 'string') {
    return null;
  }

  return {
    /**
     * generic endpoint 的 data schema 只能由调用方和 OpenAPI 契约约束；
     * API 边界集中保留这一处断言，避免业务组件继续扩散 JSON 强转。
     */
    data: payload.data as TData,
    code: payload.code,
    codeMsg: 'codeMsg' in payload && typeof payload.codeMsg === 'string' ? payload.codeMsg : null,
  };
}

/**
 * 发起 JSON API 请求，统一处理 HTTP、业务错误码、JSON 解析错误和网络错误。
 *
 * @param path - endpoint path。
 * @param init - fetch 请求配置。
 * @returns 已解包的 API envelope。
 * @throws ApiError 当 HTTP、业务错误码或网络层失败时。
 */
export async function apiRequest<TData>(path: string, init: RequestInit = {}): Promise<IApiResponse<TData>> {
  const headers = new Headers(init.headers);

  if (init.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  try {
    const response = await fetch(buildApiUrl(path), {
      ...init,
      /**
       * 会话凭证只由同源 HttpOnly cookie 承载；不读取、不注入任何 token。
       * SPA 与网关不同域时由 Nginx 同源反代 /spa-api/（后端仍是 /api/**），因此默认 same-origin 即可。
       */
      credentials: init.credentials ?? 'same-origin',
      headers,
      signal: buildRequestSignal(init.signal),
    });

    /* 只有 401 代表会话失效；403 是已登录但无权限，保留会话交给页面呈现错误。 */
    if (response.status === 401) {
      clearSession();
      logger.warn(LOG_EVENTS.API_SESSION_REJECTED, { path, status: response.status });
    }

    const rawBody = await response.text();
    const payload = parseJsonBody(rawBody);
    const envelope = readApiEnvelope<TData>(payload);

    /* 204 或 2xx 空响应没有信封，按成功且无数据处理，避免把空 body 当成网络错误。 */
    if (response.ok && (response.status === 204 || rawBody.trim() === '')) {
      return {
        data: null as TData,
        code: SUCCESS_CODE,
        codeMsg: null,
      };
    }

    if (!response.ok) {
      throw new ApiError(t('api.error.http'), {
        status: response.status,
        code: envelope?.code ?? ERROR_CODES.COMMON_HTTP_ERROR.code,
        payload,
      });
    }

    if (!envelope) {
      throw new ApiError(t(resolveErrorMessageKey(ERROR_CODES.COMMON_INVALID_RESPONSE.code)), {
        status: response.status,
        code: ERROR_CODES.COMMON_INVALID_RESPONSE.code,
        payload,
      });
    }

    if (envelope.code !== SUCCESS_CODE) {
      throw new ApiError(envelope.codeMsg ?? t(resolveErrorMessageKey(envelope.code)), {
        status: response.status,
        code: envelope.code,
        payload,
      });
    }

    return envelope;
  } catch (error) {
    if (error instanceof ApiError) {
      throw error;
    }

    /* AbortSignal.timeout 触发时抛出 TimeoutError；调用方主动取消仍按网络错误处理。 */
    if (error instanceof DOMException && error.name === 'TimeoutError') {
      logger.warn(LOG_EVENTS.API_REQUEST_FAILED, { error, path, timeout: true });
      throw new ApiError(t(resolveErrorMessageKey(ERROR_CODES.COMMON_TIMEOUT.code)), {
        status: null,
        code: ERROR_CODES.COMMON_TIMEOUT.code,
        payload: error,
      });
    }

    logger.warn(LOG_EVENTS.API_REQUEST_FAILED, { error, path });
    throw new ApiError(t(resolveErrorMessageKey(ERROR_CODES.COMMON_NETWORK_ERROR.code)), {
      status: null,
      code: ERROR_CODES.COMMON_NETWORK_ERROR.code,
      payload: error,
    });
  }
}
