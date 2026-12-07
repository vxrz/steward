import { useEffect, useRef, useState } from 'react';
import { Alert, Loader, Text, useComputedColorScheme } from '@mantine/core';
import { useTranslation } from 'react-i18next';
import { IconAlertTriangle } from '@tabler/icons-react';
// Direct import: the @sm/shared barrel would pull zod and dagre into the first download.
import { BRAND } from '../../../shared/src/brand';
import { authHeaders, apiUrl } from '../api';
import { BASE_PATH } from '../basePath';
import { PageHeader } from '../components/common';

/**
 * Where Zählwerk's query API answers (server/src/analytics/routes.ts), below the base path. The trailing slash marks it as
 * a prefix (the component drops it before joining its paths).
 */
const API = `${BASE_PATH}/api/analytics/api/v1/`;
const ELEMENT = 'zaehlwerk-dashboard';
const TITLE_ID = 'analytics-title';

/** The component's one property that is not an attribute: the function it fetches with. */
type Dashboard = HTMLElement & { fetch?: (input: string, init?: RequestInit) => Promise<Response> };

let loading: Promise<void> | null = null;

/**
 * Loads the dashboard component: a script of Steward's own server (`GET /api/analytics/dashboard.js`, under the CSP's
 * `script-src 'self'`), once per page load. The web app has no dependency on Zählwerk. The request carries the session
 * cookie and the link key (a script tag cannot send the session header).
 */
function loadDashboard(): Promise<void> {
  if (customElements.get(ELEMENT)) return Promise.resolve();
  loading ??= new Promise<void>((resolve, reject) => {
    const script = document.createElement('script');
    script.type = 'module';
    script.src = apiUrl('/analytics/dashboard.js');
    script.onload = () => resolve();
    script.onerror = () => {
      script.remove();
      loading = null;
      reject(new Error('The dashboard component could not be loaded'));
    };
    document.head.append(script);
  });
  return loading;
}

/**
 * System → Usage analytics (ADR 0043, administrators): Zählwerk's dashboard component with Steward's look (the `--zw-*`
 * variables are mapped to Mantine's theme in styles.css) and language. The component asks the query API itself; its
 * requests carry the session headers.
 */
export function AnalyticsPage() {
  const { t, i18n } = useTranslation('system');
  const scheme = useComputedColorScheme('light');
  // the component speaks English and German; any other language of the app gets English
  const lang = i18n.language?.startsWith('de') ? 'de' : 'en';
  const host = useRef<HTMLDivElement>(null);
  const [state, setState] = useState<'loading' | 'ready' | 'failed'>('loading');

  useEffect(() => {
    let live = true;
    loadDashboard().then(
      () => live && setState('ready'),
      () => live && setState('failed'),
    );
    return () => {
      live = false;
    };
  }, []);

  useEffect(() => {
    const el = host.current;
    if (state !== 'ready' || !el) return;
    const board: Dashboard = (el.firstElementChild as Dashboard | null) ?? document.createElement(ELEMENT);
    board.setAttribute('api', API);
    // the app's own language and colour scheme; the page title is the only heading (no-heading), and it names the dashboard's region
    board.setAttribute('locale', lang);
    board.setAttribute('theme', scheme);
    board.setAttribute('no-heading', '');
    board.setAttribute('aria-labelledby', TITLE_ID);
    board.fetch = (input: string, init?: RequestInit) =>
      fetch(input, { ...init, headers: { ...(init?.headers as Record<string, string> | undefined), ...authHeaders() } });
    if (!board.parentElement) el.append(board);
  }, [state, lang, scheme, t]);

  return (
    <>
      <PageHeader title={t('analytics.title')} titleId={TITLE_ID} description={t('analytics.intro', { brand: BRAND.name })} />
      {state === 'loading' && <Loader size="sm" aria-label={t('analytics.loading')} data-testid="analytics-loading" />}
      {state === 'failed' && (
        <Alert color="red" variant="light" icon={<IconAlertTriangle size={16} aria-hidden />} data-testid="analytics-failed">
          <Text size="sm">{t('analytics.failed')}</Text>
        </Alert>
      )}
      <div ref={host} data-testid="analytics-dashboard" />
    </>
  );
}
