import { analyticsRoutes } from '../analytics/routes.js';
import { defineFeature, MINUTE } from './define.js';

/**
 * Usage analytics (ADR 0043, docs/MODULES.md#usage-analytics, preview, off by default): Zählwerk, an optional package,
 * stores aggregated usage figures in Steward's own database. Its routes answer 404 while the module is off or not
 * offered; its job still cleans up the data stored.
 */
export default defineFeature({
  name: 'analytics',
  module: 'analytics',
  routes: [analyticsRoutes],
  jobs: [
    // rollup, day close and retention: asked every 15 minutes, Zählwerk decides what is due (leases in zw_meta);
    // also while the module is off – collection stops, clean-up does not
    {
      name: 'analytics',
      intervalMs: 15 * MINUTE,
      timeoutMs: 10 * MINUTE,
      whileModuleOff: true,
      run: () => import('../analytics/job.js').then((m) => m.runAnalyticsJob()),
    },
  ],
});
