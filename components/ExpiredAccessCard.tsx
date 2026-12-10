import MaterialIcons from '@expo/vector-icons/MaterialIcons';
import { useState } from 'react';
import { ActivityIndicator, StyleSheet, Text, View } from 'react-native';
import { FluidPressable } from '@/components/fluid/FluidPressable';
import { ExtendAccessOptions } from '@/components/ExtendAccessOptions';
import { shadow, Spacing, Typography } from '@/constants/theme';
import { uiStyles } from '@/constants/ui-styles';
import { type AppTheme, useAppTheme, useThemedStyles } from '@/hooks/use-app-theme';
import { useTranslation } from '@/hooks/use-translation';
import { showAlert, showConfirm } from '@/lib/alert';
import { isoToGerman } from '@/lib/dateFormat';
import {
  deleteAccess,
  extendAccess,
  type ExternalAccess,
} from '@/app/services/externalDriverAccessService';

interface ExpiredAccessCardProps {
  /**
   * 'expired': schon gesperrt, verlängern oder löschen.
   * 'expiring': läuft in wenigen Tagen ab und hat noch offene Aufträge, nur
   * verlängern — Löschen nähme dem Fahrer den laufenden Auftrag weg.
   */
  mode: 'expired' | 'expiring';
  entries: { access: ExternalAccess; openOrderNrs?: string[] }[];
  /** Nach Verlängern oder Löschen — die Liste neu laden. */
  onChanged: () => void | Promise<void>;
}

/**
 * Abgelaufene und bald ablaufende Zugänge fremder Fahrer. Abgelaufene sind
 * schon gesperrt; hier entscheidet der Chef, ob gelöscht oder verlängert
 * wird. Steht auf dem Dashboard und auf der Erinnerungsseite
 * (app/chef/reminders.tsx).
 */
export function ExpiredAccessCard({ mode, entries, onChanged }: ExpiredAccessCardProps) {
  const isExpiring = mode === 'expiring';
  const styles = useThemedStyles(createStyles);
  const { c } = useAppTheme();
  const { t } = useTranslation();
  const [busyAccessId, setBusyAccessId] = useState<string | null>(null);

  const runAccessAction = async (userId: string, action: () => Promise<void>) => {
    setBusyAccessId(userId);
    try {
      await action();
    } catch (error) {
      const message =
        error instanceof Error ? error.message : t('externalAccess', 'actionFailed');
      showAlert(t('common', 'error'), message);
    } finally {
      setBusyAccessId(null);
      await onChanged();
    }
  };

  const handleExtendAccess = (access: ExternalAccess, days: number) =>
    runAccessAction(access.userId, async () => {
      await extendAccess(access, days);
    });

  const handleDeleteAccess = (access: ExternalAccess) => {
    showConfirm(
      t('externalAccess', 'deleteConfirmTitle'),
      t('externalAccess', 'deleteConfirmMessage')
        .replace('{label}', access.label)
        .replace('{username}', access.username)
        .replace('{count}', String(access.orderCount)),
      () => runAccessAction(access.userId, () => deleteAccess(access.userId)),
      {
        confirmText: t('externalAccess', 'deleteConfirmButton'),
        cancelText: t('common', 'cancel'),
        destructive: true,
      }
    );
  };

  return (
    <View style={styles.card}>
      <Text style={styles.title}>
        <MaterialIcons name="vpn-key" size={17} />{' '}
        {t('externalAccess', isExpiring ? 'expiringCardTitle' : 'expiredCardTitle')}
      </Text>
      <Text style={styles.text}>
        {t('externalAccess', isExpiring ? 'expiringCardHint' : 'expiredCardHint')}
      </Text>

      {entries.map(({ access, openOrderNrs }) => (
        <View key={access.userId} style={styles.row}>
          <Text style={styles.name}>
            {access.label} ({access.username})
          </Text>
          <Text style={styles.meta}>
            {isExpiring
              ? `${t('externalAccess', 'validUntil')} ${isoToGerman(access.expiresOn)} · ${t(
                  'externalAccess',
                  'openOrders'
                )} ${(openOrderNrs ?? []).map((nr) => `Nr. ${nr}`).join(', ')}`
              : `${t('externalAccess', 'expiredOn')} ${isoToGerman(access.expiresOn)} · ${
                  access.orderCount === 1
                    ? t('externalAccess', 'orderCountOne')
                    : `${access.orderCount} ${t('externalAccess', 'orderCountMany')}`
                }`}
          </Text>
          <ExtendAccessOptions
            onExtend={(days) => handleExtendAccess(access, days)}
            disabled={busyAccessId === access.userId}
          />
          <View style={styles.buttons}>
            {!isExpiring && (
              <FluidPressable
                style={styles.deleteButton}
                onPress={() => handleDeleteAccess(access)}
                disabled={busyAccessId === access.userId}
              >
                <Text style={styles.deleteButtonText}>
                  {t('externalAccess', 'deleteConfirmButton')}
                </Text>
              </FluidPressable>
            )}
            {busyAccessId === access.userId && <ActivityIndicator color={c.tint} />}
          </View>
        </View>
      ))}
    </View>
  );
}

const createStyles = (theme: AppTheme) => {
  const { c, scheme } = theme;
  const u = uiStyles(theme);
  return StyleSheet.create({
    card: {
      ...u.card,
      borderLeftWidth: 4,
      borderLeftColor: c.tintFill,
      ...shadow(2, scheme),
    },
    title: {
      ...Typography.headline,
      color: c.tint,
    },
    text: {
      ...Typography.subhead,
      color: c.text,
      marginTop: Spacing.xxs,
    },
    row: {
      marginTop: Spacing.md,
      paddingTop: Spacing.sm,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: c.separator,
    },
    name: {
      ...Typography.headline,
      color: c.text,
    },
    meta: {
      ...Typography.subhead,
      color: c.textSecondary,
      marginTop: Spacing.xxs,
    },
    buttons: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      alignItems: 'center',
      gap: Spacing.xs,
      marginTop: Spacing.sm,
    },
    deleteButton: {
      ...u.smallButton,
      backgroundColor: c.dangerSoft,
    },
    deleteButtonText: {
      ...u.smallButtonText,
      color: c.danger,
    },
  });
};
