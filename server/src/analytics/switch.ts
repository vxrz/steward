import type { AnalyticsProfile, ModulesView } from '@sm/shared';
import { db } from '../db.js';
import { audit } from '../audit.js';
import { me } from '../auth/access.js';
import { HttpError } from '../util.js';
import { switchModule } from '../modules/registry.js';
import { notOffered, pinnedProfile, storedProfile, storeProfile } from './state.js';
import { exclusiveAnalytics } from './instance.js';

/**
 * Switching usage analytics on or off (PUT /api/settings/modules/analytics, ADR 0043). The first switch-on chooses the
 * profile: the body's `profile`, or the operator's pin (SM_ANALYTICS_PROFILE). It is accepted only then – changing it
 * means deleting the data (delete.ts). Switching off only stops recording and answering: the instance stays open,
 * so the job keeps cleaning up what is stored.
 */
export function switchAnalytics(enabled: boolean, profile: AnalyticsProfile | undefined): Promise<ModulesView> {
  // alone: two first switch-ons never both store a profile, and nothing changes the stored profile in between
  return exclusiveAnalytics(async ({ open, close }) => {
    const stored = storedProfile();
    if (profile !== undefined && (!enabled || stored !== null))
      throw new HttpError(
        400,
        'A profile is chosen only at the first switch-on; deleting the analytics data allows another one',
        'ANALYTICS_PROFILE_NOT_ACCEPTED',
      );
    if (!enabled) return switchModule('analytics', false);

    const reason = notOffered();
    if (reason) throw new HttpError(409, `Usage analytics is not offered (${reason})`, 'ANALYTICS_NOT_OFFERED', { reason });
    const pin = pinnedProfile();
    if (pin && profile !== undefined && profile !== pin)
      throw new HttpError(400, `The operator pinned the profile ${pin} (SM_ANALYTICS_PROFILE)`, 'ANALYTICS_PROFILE_PINNED', { pinned: pin });
    const chosen = stored ?? pin ?? profile;
    if (!chosen) throw new HttpError(400, 'Choose a profile for usage analytics', 'ANALYTICS_PROFILE_REQUIRED');

    // the instance first: its migrations create the tables; when it cannot start, nothing is stored or switched
    await open(chosen);
    try {
      return db().tx(() => {
        if (stored === null) {
          const u = me();
          storeProfile(chosen, u.username);
          audit({
            action: 'analytics.profile_chosen',
            entityType: 'module',
            entityId: 'analytics',
            summary: `Usage analytics: profile ${chosen} chosen${pin ? ' (pinned by the operator)' : ''}`,
            details: { profile: chosen, pinned: !!pin },
          });
        }
        return switchModule('analytics', true);
      });
    } catch (err) {
      // nothing stored: the instance opened for this switch-on closes again
      if (stored === null) await close();
      throw err;
    }
  });
}
