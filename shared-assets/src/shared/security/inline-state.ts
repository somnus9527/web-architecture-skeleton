import { escapeJsonForScript } from './json-ld-serializer';

/**
 * 把 SSR 首屏状态序列化成可安全内联进 `<script>` 的 JSON。
 *
 * 用于 `window.__INITIAL_STATE__ = ...` 这类服务端把数据写进 HTML 的场景：
 * 裸拼 `JSON.stringify` 会被 `</script>`、`&` 或 U+2028/U+2029 逃逸，
 * 因此统一走本函数，并在数据不可序列化时直接失败，而不是写出 `undefined`。
 *
 * @param state - 首屏状态；必须是可 JSON 序列化的值。
 * @returns 已转义、可直接写入 `<script>` 的 JSON 文本。
 * @throws Error 当 state 不可 JSON 序列化（undefined、函数、循环引用等）时。
 */
export function serializeInlineState(state: unknown): string {
  const json = JSON.stringify(state);

  if (typeof json !== 'string') {
    throw new Error('serializeInlineState 只接受可 JSON 序列化的状态。');
  }

  return escapeJsonForScript(json);
}
