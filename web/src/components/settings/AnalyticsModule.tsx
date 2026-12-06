import { useState } from 'react';
import { Alert, Anchor, Button, Group, Modal, Radio, Stack, Table, Text } from '@mantine/core';
import { useTranslation } from 'react-i18next';
import { IconAlertTriangle, IconTrash } from '@tabler/icons-react';
import type { AnalyticsProfile, ModuleState } from '@sm/shared';
// Direct import: the @sm/shared barrel would pull zod and dagre into the first download.
import { BRAND } from '../../../../shared/src/brand';
import { del, notifyError, notifyOk } from '../../api';
import { confirmDialog } from '../confirm';

const PROFILES: readonly AnalyticsProfile[] = ['internal-betrvg', 'product'];

/**
 * What the switch dialog links for the works council: the section on usage analytics in docs/MODULES.md, which says what
 * is stored and what the works council has to settle. The generated works-agreement annex (#341) gets its own page; this
 * is the one place to point at it.
 */
const WORKS_COUNCIL_DOCS = `${BRAND.repoUrl}/blob/HEAD/docs/MODULES.md#usage-analytics`;

/**
 * Usage analytics in Settings → Modules (ADR 0043): why it is not offered, whether clean-up is blocked, the stored
 * profile and _Delete analytics data_. Its switch-on opens AnalyticsSwitchModal, which shows what the profile stores.
 */
export function AnalyticsModuleNotes({ m, onDeleted }: { m: ModuleState; onDeleted: () => void }) {
  const { t } = useTranslation('modules');
  const [busy, setBusy] = useState(false);
  const remove = async () => {
    if (!(await confirmDialog({ action: 'delete', title: t('analytics.delete.title'), message: t('analytics.delete.text') }))) return;
    setBusy(true);
    try {
      await del('/settings/analytics/data');
      notifyOk(t('analytics.delete.done'));
      onDeleted();
    } catch (e) {
      notifyError(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Stack gap={4} mt={4}>
      {m.notOffered && (
        <Text size="xs" c="dimmed" data-testid="module-analytics-not-offered" data-reason={m.notOffered}>
          {t(`analytics.notOffered.${m.notOffered}`, { pinned: m.pinnedProfile ?? '', profile: m.profile ?? '' })}
        </Text>
      )}
      {m.cleanupBlocked && (
        <Alert color="orange" variant="light" p="xs" icon={<IconAlertTriangle size={16} aria-hidden />} data-testid="module-analytics-cleanup-blocked">
          <Text size="xs">{t('analytics.cleanupBlocked')}</Text>
        </Alert>
      )}
      {m.profile && (
        <Group gap={6} wrap="wrap">
          <Text size="xs" c="dimmed" data-testid="module-analytics-profile">
            {t('analytics.storedProfile', { profile: m.profile })}
          </Text>
          <Button
            size="compact-xs"
            variant="subtle"
            color="red"
            leftSection={<IconTrash size={12} aria-hidden />}
            loading={busy}
            onClick={() => void remove()}
            data-testid="module-analytics-delete"
          >
            {t('analytics.delete.button')}
          </Button>
        </Group>
      )}
    </Stack>
  );
}

/** What a profile stores: the row of ADR 0043's table. */
function ProfileTable({ profile }: { profile: AnalyticsProfile }) {
  const { t } = useTranslation('modules');
  const rows = ['k', 'raw', 'hourly', 'daily'] as const;
  return (
    <Table withTableBorder fz="xs" data-testid={`analytics-profile-table-${profile}`}>
      <Table.Tbody>
        {rows.map((r) => (
          <Table.Tr key={r}>
            <Table.Th scope="row">{t(`analytics.stores.${r}`)}</Table.Th>
            <Table.Td>{t(`analytics.profiles.${profile}.${r}`)}</Table.Td>
          </Table.Tr>
        ))}
      </Table.Tbody>
    </Table>
  );
}

/**
 * The switch-on of usage analytics: the profile – chosen here at the first switch-on, or pinned by the operator, or
 * stored already – with what it stores, and the note on the works council.
 */
export function AnalyticsSwitchModal({ m, onCancel, onConfirm }: { m: ModuleState; onCancel: () => void; onConfirm: (profile?: AnalyticsProfile) => void }) {
  const { t } = useTranslation('modules');
  const fixed = m.profile ?? m.pinnedProfile ?? null;
  const [choice, setChoice] = useState<AnalyticsProfile>('internal-betrvg');
  const shown = fixed ?? choice;
  return (
    <Modal opened onClose={onCancel} title={t('analytics.switch.title')} size="lg" data-testid="analytics-switch-modal">
      <Stack gap="sm">
        <Text size="sm">{t('analytics.switch.intro', { brand: BRAND.name })}</Text>
        {fixed ? (
          <Text size="sm" data-testid="analytics-switch-fixed">
            {m.profile ? t('analytics.switch.stored', { profile: fixed }) : t('analytics.switch.pinned', { profile: fixed })}
          </Text>
        ) : (
          <Radio.Group label={t('analytics.switch.choose')} value={choice} onChange={(v) => setChoice(v as AnalyticsProfile)}>
            <Stack gap="xs" mt="xs">
              {PROFILES.map((p) => (
                <Radio
                  key={p}
                  value={p}
                  label={t(`analytics.profiles.${p}.label`)}
                  description={t(`analytics.profiles.${p}.description`)}
                  data-testid={`analytics-profile-${p}`}
                />
              ))}
            </Stack>
          </Radio.Group>
        )}
        <ProfileTable profile={shown} />
        <Alert color="yellow" variant="light" icon={<IconAlertTriangle size={16} aria-hidden />}>
          <Text size="sm">{t('analytics.switch.worksCouncil')}</Text>
          <Anchor size="sm" href={WORKS_COUNCIL_DOCS} target="_blank" rel="noopener" data-testid="analytics-switch-docs">
            {t('analytics.switch.docs')}
          </Anchor>
        </Alert>
        <Group justify="flex-end">
          <Button variant="default" onClick={onCancel}>
            {t('analytics.switch.cancel')}
          </Button>
          <Button onClick={() => onConfirm(fixed ? undefined : choice)} data-testid="analytics-switch-confirm">
            {t('analytics.switch.confirm')}
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}
