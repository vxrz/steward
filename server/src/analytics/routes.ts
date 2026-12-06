import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { ACCESS, me, type RouteAccess } from '../auth/access.js';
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
 *   DELETE /api/settings/analytics/data      administrators, step-up deleteAnalyticsData – also while the module is
 *                                            off or not offered, and without the package
 */

const AUDITOR_OR_ADMIN = { auth: 'session', roles: ['auditor', 'admin'] } as const satisfies RouteAccess;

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
  const res = await zw.handler(new Request(url, { method: req.method, headers }), { request: req, actor: me().id });
  reply.code(res.status);
  res.headers.forEach((value, name) => void reply.header(name, value));
  return reply.send(res.status === 304 ? undefined : Buffer.from(await res.arrayBuffer()));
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
  app.get('/analytics/dashboard.js', { config: { access: ACCESS.adminSession } }, forward);
  app.delete('/settings/analytics/data', { config: { access: ACCESS.adminSession, stepUp: { action: 'deleteAnalyticsData' } } }, async () =>
    deleteAnalyticsData(),
  );
}
