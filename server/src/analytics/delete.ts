import { db } from '../db.js';
import { audit } from '../audit.js';
import { me } from '../auth/access.js';
import { quoteIdent } from '../database/sql.js';
import { switchModule } from '../modules/registry.js';
import { analyticsTables, clearProfile, storedProfile } from './state.js';
import { exclusiveAnalytics } from './instance.js';
import { forgetSetupSteps } from './track.js';

/**
 * Delete analytics data (DELETE /api/settings/analytics/data, ADR 0043): empties Zählwerk's tables, clears the stored
 * profile and the record of the set-up steps sent, and switches the module off, in one transaction. It needs no
 * Zählwerk code – the tables are found by their `zw_` prefix in the database's own catalogue – so it works while the
 * module is off, not offered, or the package is missing. Zählwerk's record of its applied migrations stays, so the next switch-on finds its tables as they are.
 */

export async function deleteAnalyticsData(): Promise<{ tables: number; rows: number; profile: string | null }> {
  const u = me();
  // alone, and closed first: no job, request or switch reopens it or stores a profile until the transaction has run
  return exclusiveAnalytics(async ({ close }) => {
    await close();
    return db().tx(() => {
      const profile = storedProfile();
      const tables = analyticsTables();
      let rows = 0;
      for (const t of tables)
        rows += db().run(t === 'zw_meta' ? `DELETE FROM ${quoteIdent(t)} WHERE lower(name) NOT LIKE 'migration/%'` : `DELETE FROM ${quoteIdent(t)}`).changes;
      clearProfile();
      forgetSetupSteps();
      // off by its own switch too (a module not offered may still be switched on): audited as module.disabled when it was on
      switchModule('analytics', false);
      audit({
        action: 'analytics.data_deleted',
        entityType: 'module',
        entityId: 'analytics',
        summary: `Usage analytics data deleted by ${u.username}${profile ? ` (profile ${profile} cleared)` : ''}`,
        details: { tables: tables.length, rows, profile },
      });
      return { tables: tables.length, rows, profile };
    });
  });
}
