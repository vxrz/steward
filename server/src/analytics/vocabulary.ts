/**
 * What usage analytics records besides page views (ADR 0043). The names and the property allow-list are the whole
 * vocabulary: Zählwerk drops any other event and any other property, so no process, platform or user name can leave.
 */
export const ANALYTICS_EVENTS = ['process.run_started', 'setup.vault_unlocked', 'setup.sso_configured', 'setup.first_platform', 'setup.first_process'] as const;
export const ANALYTICS_PROPS: Record<string, readonly string[]> = { 'process.run_started': ['trigger', 'via'] };

export type AnalyticsEvent = (typeof ANALYTICS_EVENTS)[number];
