import { useState } from 'react';
import { Alert, Anchor, Button, Group, Modal, Radio, Stack, Table, Text } from '@mantine/core';
import { useTranslation } from 'react-i18next';
import { IconAlertTriangle } from '@tabler/icons-react';
import type { AnalyticsProfile, ModuleState } from '@sm/shared';
// Direct import: the @sm/shared barrel would pull zod and dagre into the first download.
import { BRAND } from '../../../../shared/src/brand';

const PROFILES: readonly AnalyticsProfile[] = ['internal-betrvg', 'product'];

/**
 * Usage analytics in Settings → Modules (ADR 0043): why it is not offered and the stored profile. Its switch-on opens
 * AnalyticsSwitchModal, which shows what the profile stores.
 */
export function AnalyticsModuleNotes({ m }: { m: ModuleState }) {
  const { t } = useTranslation('modules');
  return (
    <Stack gap={4} mt={4}>
      {m.notOffered && (
        <Text size="xs" c="dimmed" data-testid="module-analytics-not-offered" data-reason={m.notOffered}>
          {t(`analytics.notOffered.${m.notOffered}`, { pinned: m.pinnedProfile ?? '', profile: m.profile ?? '' })}
        </Text>
      )}
      {m.profile && (
        <Text size="xs" c="dimmed" data-testid="module-analytics-profile">
          {t('analytics.storedProfile', { profile: m.profile })}
        </Text>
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
          <Anchor size="sm" href={`${BRAND.repoUrl}/blob/HEAD/docs/MODULES.md#usage-analytics`} target="_blank" rel="noopener">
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
