import type { ModuleId } from './modules.js';
import { MODULES, accessModule, underPrefix } from './modules.js';

/**
 * The pages of the web app as route templates (`web/src/App.tsx`), for usage analytics (ADR 0043): the server's
 * collector accepts a page view only for a template listed here, and the web app sends the template, never the address.
 * A template holds literal words and `:name` placeholders – never a team, user or item name; a person's address
 * `/services/abc123` is counted as `/services/:id`.
 *
 * `server/test/page-routes.test.ts` keeps this list and the route table of App.tsx in step: add a page there, add it
 * here. Not listed: the catch-all and the redirects (`/admin`, the areas of the sidebar), which are never the page
 * a person ends on.
 */
export const PAGE_ROUTES: readonly string[] = [
  '/',
  '/about',
  '/applications',
  '/applications/:id',
  '/applications/cia-scale',
  '/audit',
  '/compliance/access-changes',
  '/compliance/controls',
  '/compliance/corrective-actions',
  '/compliance/corrective-actions/:id',
  '/compliance/corrective-actions/settings',
  '/compliance/corrective-actions/suggestions',
  '/compliance/evidence-packs',
  '/compliance/person-reviews',
  '/compliance/person-reviews/:id',
  '/compliance/reconciliation',
  '/compliance/soa',
  '/compliance/soa/:key',
  '/contacts',
  '/contacts/:id',
  '/costs',
  '/costs/:scope/:id',
  '/costs/:scope/:id/:tab',
  '/costs/calculators',
  '/costs/calculators/:id',
  '/costs/commitments',
  '/costs/estimates/:id',
  '/costs/price-books',
  '/costs/price-books/:id',
  '/credentials',
  '/dashboards',
  '/dashboards/:id',
  '/data-contracts',
  '/data-contracts/:id',
  '/data-contracts/:id/:tab',
  '/data-contracts/new',
  '/data-domains',
  '/data-elements',
  '/data-elements/:id',
  '/data-elements/:id/:tab',
  '/data-elements/:id/views/lineage',
  '/data-objects',
  '/data-objects/:id',
  '/data-objects/:id/:tab',
  '/data-products',
  '/data-products/:id',
  '/data-products/:id/:tab',
  '/data-products/:id/views/pipeline',
  '/data-products/discovery',
  '/data-products/discovery/:id',
  '/data-products/lineage/:id',
  '/data-products/map',
  '/data-products/records-of-processing',
  '/duties',
  '/duties/:id',
  '/git-updates',
  '/git-updates/:id',
  '/libraries',
  '/libraries/:library',
  '/libraries/releases/:id',
  '/maintenance',
  '/mcp-requests',
  '/mcp-requests/:id',
  '/monitors',
  '/monitors/:id',
  '/monitors/:id/edit',
  '/monitors/new',
  '/monitors/wall',
  '/oauth/authorize',
  '/plant/advisories',
  '/plant/advisories/:advisoryId',
  '/plant/assets',
  '/plant/assets/:assetId',
  '/plant/assets/:assetId/:tab',
  '/plant/blueprints',
  '/plant/blueprints/:blueprintId',
  '/plant/blueprints/:blueprintId/:tab',
  '/plant/changes',
  '/plant/changes/:changeSetId',
  '/plant/checks',
  '/plant/explore',
  '/plant/import',
  '/plant/kpis',
  '/plant/kpis/:kpiId',
  '/plant/kpis/:kpiId/:tab',
  '/plant/map',
  '/plant/profiles',
  '/plant/profiles/:profileId',
  '/plant/profiles/:profileId/:tab',
  '/plant/profiles/:profileId/points/:pointId',
  '/plant/settings',
  '/plant/sites',
  '/plant/sites/:siteId',
  '/plant/sites/:siteId/:tab',
  '/plant/sites/:siteId/network',
  '/plant/sites/:siteId/network/:tab',
  '/platforms',
  '/platforms/:id',
  '/processes',
  '/processes/:id',
  '/profile',
  '/records',
  '/records/:id',
  '/records/:id/edit',
  '/records/link-types',
  '/records/types',
  '/reports',
  '/runs',
  '/runs/:id',
  '/runs/compare',
  '/schedules',
  '/scorecard',
  '/services',
  '/services/:id',
  '/services/:id/:tab',
  '/settings',
  '/settings/:area',
  '/settings/backups',
  '/settings/exports',
  '/settings/git-sync',
  '/settings/libraries',
  '/settings/migration',
  '/settings/status',
  '/status-pages',
  '/status-pages/:id',
  '/suppliers',
  '/suppliers/:id',
  '/suppliers/:id/contracts/:contractId',
  '/system/analytics',
  '/systems',
  '/systems/:id',
  '/systems/:id/schema',
  '/tasks',
  '/tickets',
  '/tickets/:id',
  '/triggers',
  '/users',
];

const isParam = (segment: string): boolean => segment.startsWith(':');
const segmentsOf = (path: string): string[] => path.split('/').filter((s) => s !== '');

/**
 * The template of a page address (`/runs/abc123` → `/runs/:id`), or null when it is no page of the app (the catch-all).
 * The most specific template wins, as in the router: a literal beats a placeholder, left to right (`/runs/compare`
 * over `/runs/:id`). The address is never returned, only a template of the table.
 */
export function pageRouteOf(pathname: string, routes: readonly string[] = PAGE_ROUTES): string | null {
  const parts = segmentsOf(pathname);
  let best: { route: string; parts: string[] } | null = null;
  for (const route of routes) {
    const tpl = segmentsOf(route);
    if (tpl.length !== parts.length) continue;
    if (!tpl.every((s, i) => isParam(s) || s === parts[i])) continue;
    if (!best) {
      best = { route, parts: tpl };
      continue;
    }
    for (let i = 0; i < tpl.length; i++) {
      const a = isParam(tpl[i]!);
      const b = isParam(best.parts[i]!);
      if (a === b) continue;
      if (!a) best = { route, parts: tpl };
      break;
    }
  }
  return best?.route ?? null;
}

/**
 * Which route template a navigation reports to usage analytics, if any (ADR 0043; the web app's usePageViews sends it).
 * Never the address – `/runs/abc123` is `/runs/:id`, so no team, user or item name leaves the browser – and nothing for
 * a page the person may not open: the module of the page is off or not theirs (`moduleUsable`, ADR 0034), or the page is
 * outside what they reach (`reachable`).
 */
export function pageViewRoute(pathname: string, moduleUsable: (id: ModuleId) => boolean, reachable: (pathname: string) => boolean = () => true): string | null {
  const route = pageRouteOf(pathname);
  if (!route || !reachable(pathname)) return null;
  return pageModulesUsable(route, moduleUsable) ? route : null;
}

/**
 * Whether every module that owns the page (the module itself, and the one whose access it follows) is usable. The web app
 * asks before it sends a view; the server asks again for what it receives (a modified client could name any template).
 */
export function pageModulesUsable(route: string, moduleUsable: (id: ModuleId) => boolean): boolean {
  const owners = MODULES.filter((m) => m.pages.some((p) => underPrefix(route, p)));
  return owners.every((m) => moduleUsable(m.id) && moduleUsable(accessModule(m.id)));
}
