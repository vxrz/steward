import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { pageModulesUsable } from '@sm/shared';
import { ACCESS, me, type RouteAccess } from '../auth/access.js';
import { currentUser } from '../auth/context.js';
import { moduleUseStates } from '../modules/access.js';
import { logger } from '../log.js';
import { moduleOff } from '../modules/registry.js';
import { cleanupBlocked, loadZaehlwerk, storedProfile } from './state.js';
import { analyticsInstance, closeAnalytics, openAnalytics } from './instance.js';
import { deleteAnalyticsData } from './delete.js';
import { initRunAnalytics } from './runs.js';

/**
 * Usage analytics (ADR 0043), mounted under /api. Steward's own routes, each with its access, forward to Zählwerk's
 * web-standard handler with the full URL; Zählwerk's Fastify plugin is not used. They always exist (Fastify adds no
 * routes after start-up); while the module is off or not offered, app.ts answers 404 MODULE_OFF before them.
 *
 *   GET /api/analytics/api/v1/meta, /stats   administrators (signed-in session)
 *   GET /api/analytics/api/v1/access-log     auditors and administrators (instance roles)
 *   GET /api/analytics/dashboard.js          the dashboard component, a static file under the existing CSP
 *   POST /api/analytics/collect              the web app's page view: any signed-in person's own browser session (no
 *                                            API token), status viewers and module-only users included; only the route
 *                                            templates of the web app (PAGE_ROUTES) are accepted
 *   DELETE /api/settings/analytics/data      administrators, step-up deleteAnalyticsData – also while the module is
 *                                            off or not offered, and without the package
 */

const COLLECT = { auth: 'session', statusViewer: true, plantViewer: true } as const satisfies RouteAccess;
const AUDITOR_OR_ADMIN = { auth: 'session', roles: ['auditor', 'admin'] } as const satisfies RouteAccess;

/** The request body as Zählwerk reads it: text (`text/plain`) or JSON, already parsed by Fastify. */
function bodyOf(req: FastifyRequest): string | undefined {
  if (req.method !== 'POST' || req.body === undefined || req.body === null) return undefined;
  return typeof req.body === 'string' ? req.body : JSON.stringify(req.body);
}

/**
 * A view of a page of a module the caller may not use (off, or not theirs – ADR 0034) is not counted: the web app does
 * not send it, and a modified client must not be able to count it. Templates this check cannot read are left to
 * Zählwerk, which refuses what is not a listed template.
 */
function mayCount(req: FastifyRequest): boolean {
  const body = req.body;
  const raw = typeof body === 'string' ? safeJson(body) : body;
  const route = raw && typeof raw === 'object' ? (raw as { route?: unknown }).route : undefined;
  if (typeof route !== 'string') return true;
  const states = moduleUseStates(currentUser());
  return pageModulesUsable(route, (id) => states[id] === 'on');
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

async function forward(req: FastifyRequest, reply: FastifyReply): Promise<FastifyReply> {
  const profile = storedProfile();
  if (!profile) throw moduleOff('analytics');
  const zw = analyticsInstance() ?? (await openAnalytics(profile));
  const headers = new Headers();
  for (const [k, v] of Object.entries(req.headers)) {
    if (typeof v === 'string') headers.set(k, v);
    else if (Array.isArray(v)) for (const x of v) headers.append(k, x);
  }
  // only the path and the query count; the host is never read
  const url = new URL(req.url, 'http://steward.invalid');
  const body = bodyOf(req);
  // the body is read again here: its length is the one Zählwerk checks against its limit
  if (body !== undefined) headers.set('content-length', String(Buffer.byteLength(body)));
  // remoteAddress: Zählwerk's rate limit counts per client address (Fastify's, behind the proxies it trusts); it is
  // never stored
  const res = await zw.handler(new Request(url, { method: req.method, headers, body }), { request: req, actor: me().id, remoteAddress: req.ip });
  reply.code(res.status);
  res.headers.forEach((value, name) => void reply.header(name, value));
  return reply.send(res.status === 304 || res.status === 204 ? undefined : Buffer.from(await res.arrayBuffer()));
}

export async function analyticsRoutes(app: FastifyInstance): Promise<void> {
  // run starts are recorded from the engine's events (a no-op while the module is off)
  initRunAnalytics();
  // the probe for the optional package; with a profile stored, the instance is opened so clean-up and answers work
  if ((await loadZaehlwerk()) && storedProfile())
    await openAnalytics(storedProfile()!).catch((err: unknown) => logger.error({ err }, 'usage analytics could not start'));
  if (cleanupBlocked())
    logger.warn(
      'usage analytics: data is stored, but the package "zaehlwerk" is missing – day close and retention cannot run (Settings → Modules → Delete analytics data)',
    );

  app.addHook('onClose', closeAnalytics);

  app.get('/analytics/api/v1/meta', { config: { access: ACCESS.adminSession } }, forward);
  app.get('/analytics/api/v1/stats', { config: { access: ACCESS.adminSession } }, forward);
  app.get('/analytics/api/v1/access-log', { config: { access: AUDITOR_OR_ADMIN } }, forward);
  // any signed-in person's page view (the web app sends it while the module is on; app.ts answers 404 MODULE_OFF
  // otherwise). A session, not a token: it is the browser's own. Status viewers and module-only users navigate too.
  app.post('/analytics/collect', { config: { access: COLLECT } }, async (req, reply) => {
    if (!mayCount(req)) {
      // dropped, and answered like a view that was taken (204): the caller knows which modules they use (GET /auth/status),
      // so a refusal would tell them nothing new – a client that is behind a module switch is not shown an error either
      reply.code(204);
      return reply.send();
    }
    return forward(req, reply);
  });
  app.get('/analytics/dashboard.js', { config: { access: ACCESS.adminSession } }, forward);
  app.delete('/settings/analytics/data', { config: { access: ACCESS.adminSession, stepUp: { action: 'deleteAnalyticsData' } } }, async () =>
    deleteAnalyticsData(),
  );
}
