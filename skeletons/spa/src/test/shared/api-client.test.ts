import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useSessionStore } from '@/shared/store/session-store';
import { apiRequest } from '@/shared/tools/api-client';

/**
 * 构造返回固定状态码与响应体的 fetch mock。
 *
 * @param status - HTTP 状态码。
 * @param payload - 响应 JSON；传 undefined 表示为空 body（如 204）。
 * @returns fetch mock。
 */
function createFetchMock(status: number, payload: unknown) {
  return vi.fn().mockResolvedValue({
    ok: status >= 200 && status < 300,
    status,
    text: async () => (payload === undefined ? '' : JSON.stringify(payload)),
  });
}

describe('api client session wiring', () => {
  beforeEach(() => {
    vi.unstubAllGlobals();
    useSessionStore.getState().clearSession();
  });

  it('should send same-origin cookies and never inject an authorization header', async () => {
    useSessionStore.getState().startSession({ id: 'U-1001', displayName: 'Demo Operator' });
    const fetchMock = createFetchMock(200, { data: { ok: true }, code: '200', codeMsg: null });
    vi.stubGlobal('fetch', fetchMock);

    await apiRequest('/probe');

    const requestInit = fetchMock.mock.calls[0]?.[1] as RequestInit | undefined;
    const headers = new Headers(requestInit?.headers);

    expect(requestInit?.credentials).toBe('same-origin');
    expect(headers.has('Authorization')).toBe(false);
  });

  it('should add a default timeout signal when the caller does not pass one', async () => {
    const fetchMock = createFetchMock(200, { data: { ok: true }, code: '200', codeMsg: null });
    vi.stubGlobal('fetch', fetchMock);

    await apiRequest('/probe');

    const requestInit = fetchMock.mock.calls[0]?.[1] as RequestInit | undefined;

    expect(requestInit?.signal).toBeInstanceOf(AbortSignal);
  });

  it('should clear the in-memory session on 401', async () => {
    useSessionStore.getState().startSession({ id: 'U-1001', displayName: 'Demo Operator' });
    const fetchMock = createFetchMock(401, { data: null, code: 'auth.session_expired', codeMsg: 'expired' });
    vi.stubGlobal('fetch', fetchMock);

    await expect(apiRequest('/probe')).rejects.toThrow();

    expect(useSessionStore.getState().status).toBe('anonymous');
    expect(useSessionStore.getState().user).toBeNull();
  });

  it('should keep the session on 403 because forbidden is not unauthenticated', async () => {
    useSessionStore.getState().startSession({ id: 'U-1001', displayName: 'Demo Operator' });
    const fetchMock = createFetchMock(403, { data: null, code: 'common.forbidden', codeMsg: 'forbidden' });
    vi.stubGlobal('fetch', fetchMock);

    await expect(apiRequest('/probe')).rejects.toThrow();

    expect(useSessionStore.getState().status).toBe('authenticated');
    expect(useSessionStore.getState().user).toEqual({ id: 'U-1001', displayName: 'Demo Operator' });
  });

  it('should treat 204 and empty 2xx bodies as success without data', async () => {
    const fetchMock = createFetchMock(204, undefined);
    vi.stubGlobal('fetch', fetchMock);

    const response = await apiRequest('/probe');

    expect(response.data).toBeNull();
    expect(response.code).toBe('200');
  });

  it('should report a dedicated timeout error when fetch aborts with TimeoutError', async () => {
    const fetchMock = vi.fn().mockRejectedValue(new DOMException('The operation timed out.', 'TimeoutError'));
    vi.stubGlobal('fetch', fetchMock);

    await expect(apiRequest('/probe')).rejects.toMatchObject({ code: 'common.timeout' });
  });
});
