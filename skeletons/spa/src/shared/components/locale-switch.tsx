import { getLocale, setLocale, useT, type LocaleCode } from '@/locale';
import { Button } from '@/shared/ui';

/**
 * 顶栏语言切换按钮：在骨架内置的中/英两种语言之间切换。
 *
 * 文案由 `useT` 订阅语言变化；按钮展示的是「切换后的目标语言」。
 *
 * @returns 语言切换按钮节点。
 */
export function LocaleSwitch() {
  const t = useT();
  const next: LocaleCode = getLocale() === 'zh-CN' ? 'en-US' : 'zh-CN';

  return (
    <Button
      tone="ghost"
      aria-label={t('locale.switch')}
      onClick={() => {
        void setLocale(next);
      }}
    >
      {next === 'zh-CN' ? '中文' : 'EN'}
    </Button>
  );
}
