import { useEffect } from 'react';
import { isRouteErrorResponse, useRouteError } from 'react-router';

import { useT } from '@/locale';
import { LOG_EVENTS } from '@/shared/observability/events';
import { Button } from '@/shared/ui';
import { logger } from '@/shared/services/logger';

/**
 * 路由级错误兜底：懒加载 chunk 失败、路由 loader 异常等不会进入 React ErrorBoundary 的错误。
 *
 * @returns 路由错误页面节点。
 */
export function RouteError() {
  const t = useT();
  const error = useRouteError();

  useEffect(() => {
    logger.error(LOG_EVENTS.REACT_ERROR_BOUNDARY_CAUGHT, {
      scope: 'router',
      error: isRouteErrorResponse(error) ? { status: error.status, statusText: error.statusText } : error,
    });
  }, [error]);

  return (
    <main className="page-center">
      <section className="error-card">
        <p className="error-card__title">{t('common.error.title')}</p>
        <p className="error-card__description">{t('common.error.description')}</p>
        <div className="error-card__action">
          {/* 路由错误常见于发版后旧 chunk 失效，重新加载即可拿到新构建。 */}
          <Button onClick={() => window.location.reload()}>{t('common.retry')}</Button>
        </div>
      </section>
    </main>
  );
}
