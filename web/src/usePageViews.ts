import { useEffect, useRef } from 'react';
import { useLocation } from 'react-router-dom';
import type { Capabilities } from '@sm/shared';
import { post } from './api';
import { moduleNotYours, moduleOn, moduleOnlyOf, moduleOnlyPage } from './modules';
// Direct import: the @sm/shared barrel would pull zod and dagre into the first download.
import { pageViewRoute } from '../../shared/src/pageRoutes';

/** Whether usage analytics is on: only an explicit "on" counts (a module missing from the capabilities is on, but this one is off by default). */
export const analyticsOn = (caps: Capabilities): boolean => caps.modules?.analytics === true;

/**
 * Usage analytics (ADR 0043): after each navigation, sends the route template of the page to the collector – only
 * while the module is on, and nothing for a page the person may not open (see pageViewRoute in shared/src/pageRoutes.ts). With the module off the
 * hook sends nothing and makes no request at all. A failure is ignored: a page view never disturbs the page.
 */
export function usePageViews(caps: Capabilities): void {
  const { pathname } = useLocation();
  const on = analyticsOn(caps);
  const sent = useRef<string | null>(null);
  useEffect(() => {
    if (!on) {
      sent.current = null;
      return;
    }
    // once per navigation (not again when only the capabilities refresh)
    if (sent.current === pathname) return;
    sent.current = pathname;
    const only = moduleOnlyOf(caps);
    const route = pageViewRoute(
      pathname,
      (id) => moduleOn(caps, id) && !moduleNotYours(caps, id),
      (p) => only.length === 0 || moduleOnlyPage(only, p),
    );
    // a page view is never worth an error message (the module may have been switched off a moment ago)
    if (route) void post('/analytics/collect', { route }).catch(() => undefined);
  }, [on, pathname, caps]);
}

/**
 * Status viewers (role "status" only) have no routes of their own: they see the status pages in an app without
 * navigation. Each status page they look at counts as a view of `/status-pages/:id`, under the same rules as above.
 */
export function useStatusPageViews(caps: Capabilities, pageId: string | null): void {
  const on = analyticsOn(caps);
  const sent = useRef<string | null>(null);
  useEffect(() => {
    if (!on) {
      sent.current = null;
      return;
    }
    if (!pageId || sent.current === pageId) return;
    sent.current = pageId;
    const route = pageViewRoute(`/status-pages/${encodeURIComponent(pageId)}`, (id) => moduleOn(caps, id) && !moduleNotYours(caps, id));
    // as above: a page view is never worth an error message
    if (route) void post('/analytics/collect', { route }).catch(() => undefined);
  }, [on, pageId, caps]);
}
