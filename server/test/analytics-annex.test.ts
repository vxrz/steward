import { describe, expect, it } from 'vitest';
import { PAGE_ROUTES } from '@sm/shared';
import { zaehlwerkOptions } from '../src/analytics/instance.js';
import { ANALYTICS_EVENTS, ANALYTICS_PROPS } from '../src/analytics/vocabulary.js';

/**
 * The works-agreement annex (docs/analytics-annex/, npm run analytics:annex) is generated from Zählwerk's compliance
 * export of zaehlwerkOptions – the options Steward opens the instance with – so it describes what runs (#341).
 */

// the optional package (the CI job without optional packages runs without it)
const zaehlwerk = await import('zaehlwerk').then(
  (m) => m,
  () => null,
);

describe.skipIf(!zaehlwerk)("analytics annex: the description of Steward's configuration", () => {
  const describeFor = (profile: 'internal-betrvg' | 'product') => zaehlwerk!.describeConfiguration(zaehlwerkOptions(profile));

  for (const profile of ['internal-betrvg', 'product'] as const) {
    it(`${profile}: Steward's vocabulary, collector routes and profile`, () => {
      const d = describeFor(profile);
      expect(d.app).toBe('steward');
      expect(d.profile.id).toBe(profile);
      expect(d.profile.weakening_refused).toBe(true);
      expect(d.events.declared).toEqual(expect.arrayContaining([...ANALYTICS_EVENTS]));
      expect(d.events.declared).toHaveLength(ANALYTICS_EVENTS.length);
      expect(d.events.props).toEqual(Object.fromEntries(Object.entries(ANALYTICS_PROPS).map(([k, v]) => [k, [...v]])));
      expect(d.page_views.server).toBe('none');
      expect(d.page_views.collector.enabled).toBe(true);
      expect(d.page_views.collector.routes).toEqual([...PAGE_ROUTES]);
      expect(d.access.access_log.enabled).toBe(true);
      expect(d.software.name).toBe('zaehlwerk');
      expect(d.fingerprint).toMatch(/\S/);
    });
  }

  it('internal-betrvg: groups of at least 5 and no view of one person', () => {
    const d = describeFor('internal-betrvg');
    expect(d.answers.k.value).toBeGreaterThanOrEqual(5);
    expect(d.answers.per_person_views).toBe(false);
    expect(d.fingerprint).not.toBe(describeFor('product').fingerprint);
  });

  it('renders both languages with the purpose left to the operator', () => {
    const d = describeFor('internal-betrvg');
    expect(zaehlwerk!.renderCompliance(d, { locale: 'en' })).toContain('to be filled in by the operator');
    expect(zaehlwerk!.renderCompliance(d, { locale: 'de' })).not.toBe(zaehlwerk!.renderCompliance(d, { locale: 'en' }));
  });
});
