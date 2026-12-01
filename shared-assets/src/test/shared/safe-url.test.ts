import { describe, expect, it } from 'vitest';

import { safeUrl } from '@/shared/security/safe-url';

describe('safeUrl', () => {
  it('accepts http(s), mailto and tel', () => {
    expect(safeUrl('https://example.com/path?x=1')).toBe('https://example.com/path?x=1');
    expect(safeUrl('mailto:a@example.com')).toBe('mailto:a@example.com');
    expect(safeUrl('tel:+8613800000000')).toBe('tel:+8613800000000');
  });

  it('rejects pseudo protocols', () => {
    expect(safeUrl('javascript:alert(1)')).toBeNull();
    expect(safeUrl(' JAVASCRIPT:alert(1)')).toBeNull();
    expect(safeUrl('data:text/html;base64,PHNjcmlwdD4=')).toBeNull();
    expect(safeUrl('vbscript:msgbox(1)')).toBeNull();
  });

  it('rejects protocol-relative, backslash and control characters', () => {
    expect(safeUrl('//evil.example.com')).toBeNull();
    expect(safeUrl('/\\evil.example.com')).toBeNull();
    expect(safeUrl('/path\u0000')).toBeNull();
  });

  it('accepts single-slash relative paths and can disable them', () => {
    expect(safeUrl('/orders/1')).toBe('/orders/1');
    expect(safeUrl('/orders/1', { allowRelative: false })).toBeNull();
  });

  it('enforces the host allowlist when provided', () => {
    expect(safeUrl('https://cdn.example.com/a.js', { allowedHosts: ['cdn.example.com'] })).toBe(
      'https://cdn.example.com/a.js',
    );
    expect(safeUrl('https://evil.example.com/a.js', { allowedHosts: ['cdn.example.com'] })).toBeNull();
  });
});
