import { useT } from '@/locale';
import { Button } from '@/shared/ui';

/**
 * 错误边界的 fallback 视图；独立成函数组件才能订阅语言变化。
 *
 * @param props - 重置回调。
 * @returns 错误兜底节点。
 */
export function ErrorFallback({ onReset }: { onReset: () => void }) {
  const t = useT();

  return (
    <main className="page-center">
      {/* 顶层错误兜底，避免用户看到空白页或技术栈错误。 */}
      <section className="error-card">
        <p className="error-card__title">{t('common.error.title')}</p>
        <p className="error-card__description">{t('common.error.description')}</p>
        {/* 重试入口用于重置错误边界状态。 */}
        <div className="error-card__action">
          <Button onClick={onReset}>{t('common.retry')}</Button>
        </div>
      </section>
    </main>
  );
}
