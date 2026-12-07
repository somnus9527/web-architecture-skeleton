import { afterEach, describe, expect, it } from 'vitest';

import { getLocale, setLocale, t } from '@/locale';

describe('locale switching', () => {
  afterEach(async () => {
    await setLocale('zh-CN');
  });

  it('should switch i18n, document language and persisted locale', async () => {
    await setLocale('en-US');

    expect(getLocale()).toBe('en-US');
    expect(document.documentElement.lang).toBe('en-US');
    expect(t('locale.switch')).toBe('Switch language');
    expect(Object.values(localStorage)).toContain('en-US');
  });
});
