import type { AnalyticsProfile, ModuleNotOffered } from '@sm/shared';
import { env } from '../config.js';
import { db } from '../db.js';
import { readSetting, writeSetting } from '../settings.js';
import { nowIso } from '../util.js';

/**
 * Usage analytics (ADR 0043): what decides whether the module is offered, and the profile chosen at its first
 * switch-on. Kept apart from the Zählwerk instance (instance.ts) so the module registry can ask without loading it.
 *
 *   - SM_ANALYTICS=off: not offered.
 *   - The optional package `zaehlwerk` missing (npm ci --omit=optional): not offered.
 *   - SM_ANALYTICS_PROFILE pinned and different from the stored profile: not offered until the data is deleted.
 */

const KEY = 'analytics.settings';

interface Stored {
  profile: AnalyticsProfile;
  chosenAt: string;
  chosenBy: string;
}

const PROFILES: readonly string[] = ['internal-betrvg', 'product'];

/** The profile stored at the first switch-on (null: none, the next switch-on asks for one). */
export function storedProfile(): AnalyticsProfile | null {
  const p = readSetting<Partial<Stored>>(KEY, {}).profile;
  return typeof p === 'string' && PROFILES.includes(p) ? p : null;
}

export function storeProfile(profile: AnalyticsProfile, by: string): void {
  writeSetting(KEY, { profile, chosenAt: nowIso(), chosenBy: by } satisfies Stored);
}

export function clearProfile(): void {
  writeSetting(KEY, null);
}

/** The profile the operator pinned (SM_ANALYTICS_PROFILE), if any. */
export const pinnedProfile = (): AnalyticsProfile | null => env.SM_ANALYTICS_PROFILE ?? null;

// ---------- the optional package ----------

export type ZaehlwerkModule = typeof import('zaehlwerk');

let loader: () => Promise<ZaehlwerkModule> = () => import('zaehlwerk');
let probe: Promise<ZaehlwerkModule | null> | null = null;
let present: boolean | undefined;

/**
 * The package, or null when it is not installed. Probed once (at start-up, by the routes of the module); every
 * `zaehlwerk` import of the server goes through here, so `npm ci --omit=optional` still starts.
 */
export function loadZaehlwerk(): Promise<ZaehlwerkModule | null> {
  probe ??= loader().then(
    (m) => {
      present = true;
      return m;
    },
    () => {
      present = false;
      return null;
    },
  );
  return probe;
}

/** Whether the probe found the package (false before the probe). */
export const packagePresent = (): boolean => present === true;

/** Tests: probe again with another loader (a missing package is a loader that rejects). */
export function setZaehlwerkLoaderForTest(next: (() => Promise<ZaehlwerkModule>) | null): void {
  loader = next ?? (() => import('zaehlwerk'));
  probe = null;
  present = undefined;
}

/** Why the module is not offered (Settings → Modules says so), or undefined when it is. */
export function notOffered(): ModuleNotOffered | undefined {
  if (env.SM_ANALYTICS === 'off') return 'disabled';
  if (!packagePresent()) return 'packageMissing';
  const pin = pinnedProfile();
  const stored = storedProfile();
  if (pin && stored && pin !== stored) return 'profilePinned';
  return undefined;
}

/** Data is stored, but without the package nothing can run day close and retention (Settings → Modules, start-up log). */
export const cleanupBlocked = (): boolean => storedProfile() !== null && !packagePresent();

// ---------- what is stored ----------

const TABLE = /^zw_[a-z0-9_]+$/;

/** Zählwerk's tables in this database (none before the first switch-on). */
export function analyticsTables(): string[] {
  const d = db();
  const rows =
    d.dialect === 'postgres'
      ? d.all<{ name: string }>(
          "SELECT table_name AS name FROM information_schema.tables WHERE table_schema = current_schema() AND table_type = 'BASE TABLE' AND table_name LIKE 'zw\\_%' ESCAPE '\\'",
        )
      : d.all<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'zw\\_%' ESCAPE '\\'");
  return rows.map((r) => r.name).filter((n) => TABLE.test(n));
}
