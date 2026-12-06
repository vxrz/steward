import { analyticsRoutes } from '../analytics/routes.js';
import { defineFeature } from './define.js';

/**
 * Usage analytics (ADR 0043, docs/MODULES.md#usage-analytics, preview, off by default): Zählwerk, an optional package,
 * stores aggregated usage figures in Steward's own database. Its routes answer 404 while the module is off or not
 * offered.
 */
export default defineFeature({
  name: 'analytics',
  module: 'analytics',
  routes: [analyticsRoutes],
});
