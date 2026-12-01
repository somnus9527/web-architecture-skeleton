import { describe, expect, it } from 'vitest';

import { serializeInlineState } from '@/shared/security/inline-state';

describe('serializeInlineState', () => {
  it('escapes closing script tags and HTML-sensitive characters', () => {
    const state = { note: '</script><img src=x onerror=alert(1)>' };
    const json = serializeInlineState(state);

    expect(json).not.toContain('</script>');
    expect(json).not.toContain('<');
    expect(json).toContain('\\u003c');
    expect(JSON.parse(json)).toEqual(state);
  });

  it('escapes U+2028 and U+2029 line separators', () => {
    const json = serializeInlineState({ text: '\u2028\u2029' });

    expect(json).toContain('\\u2028');
    expect(json).toContain('\\u2029');
    expect(JSON.parse(json)).toEqual({ text: '\u2028\u2029' });
  });

  it('throws for values JSON.stringify cannot serialize', () => {
    expect(() => serializeInlineState(undefined)).toThrow(/可 JSON 序列化/u);
    expect(() => serializeInlineState(() => 1)).toThrow(/可 JSON 序列化/u);
  });
});
