import MaterialIcons from '@expo/vector-icons/MaterialIcons';
import {
  type ExternalOrder,
  setExternalOrderCmrByEmail,
} from '@/app/services/externalOrderService';
import { FluidPressable } from '@/components/fluid/FluidPressable';
import { Layout, Spacing, Typography } from '@/constants/theme';
import { uiStyles } from '@/constants/ui-styles';
import { type AppTheme, useAppTheme, useThemedStyles } from '@/hooks/use-app-theme';
import { useTranslation } from '@/hooks/use-translation';
import { showAlert, showConfirm } from '@/lib/alert';
import { timestampToGerman } from '@/lib/dateFormat';
import { useState } from 'react';
import { ActivityIndicator, StyleSheet, Text, View } from 'react-native';
import { orderNrLabel } from '@/lib/orderNr';

/**
 * Der Kasten "CMR per E-Mail" im Fremdauftrag des Chefs, direkt unter der
 * Auftragsbestätigung und genauso aufgebaut: Schickt die fremde Firma den
 * CMR per E-Mail statt über die App, trägt der Chef das hier ein. Die Datei
 * selbst legt er bei den Belegen ab. Regeln: 20261210130000_cmr_by_email.sql.
 *
 * Anders als bei der Bestätigung auch nach "erledigt" änderbar: Der CMR
 * kommt oft erst, wenn der Auftrag schon abgeschlossen ist.
 */
export function ExternalOrderCmrByEmail({
  order,
  onChanged,
}: {
  order: ExternalOrder;
  onChanged: (updated: ExternalOrder) => void;
}) {
  const styles = useThemedStyles(createStyles);
  const { c } = useAppTheme();
  const { t } = useTranslation();
  const [isBusy, setIsBusy] = useState(false);

  const save = async (received: boolean) => {
    setIsBusy(true);
    try {
      onChanged(await setExternalOrderCmrByEmail(order.id, received));
    } catch {
      showAlert(t('common', 'error'), t('chefExternalOrder', 'cmrByEmailFailed'));
    } finally {
      setIsBusy(false);
    }
  };

  // Zurücknehmen mit Rückfrage wie bei der Auftragsbestätigung; Eintragen
  // geht direkt, das lässt sich ja wieder zurücknehmen.
  const handleReset = () =>
    showConfirm(
      t('chefExternalOrder', 'cmrByEmailResetTitle'),
      t('chefExternalOrder', 'cmrByEmailResetMessage').replace('{orderNr}', orderNrLabel(order.orderNr, t, true)),
      () => save(false),
      {
        confirmText: t('chefExternalOrder', 'cmrByEmailReset'),
        cancelText: t('common', 'cancel'),
        destructive: true,
      }
    );

  const received = order.cmrByEmailAt !== null;
  const lines = received
    ? [
        t('chefExternalOrder', 'cmrByEmailDone').replace(
          '{date}',
          timestampToGerman(order.cmrByEmailAt as string)
        ),
        ...(order.status !== 'completed' ? [t('chefExternalOrder', 'cmrByEmailOpenHint')] : []),
      ]
    : [t('chefExternalOrder', 'cmrByEmailNone')];

  return (
    <View style={[styles.section, received ? styles.done : styles.pending]}>
      <Text style={styles.title}>
        <MaterialIcons
          name={received ? 'mark-email-read' : 'mail-outline'}
          size={20}
          color={received ? c.success : c.textSecondary}
        />{' '}
        {t('chefExternalOrder', 'cmrByEmailTitle')}
      </Text>
      {lines.map((line) => (
        <Text key={line} style={styles.text}>
          {line}
        </Text>
      ))}
      <FluidPressable
        style={[received ? styles.dangerButton : styles.button, isBusy && styles.disabled]}
        onPress={received ? handleReset : () => save(true)}
        disabled={isBusy}
      >
        {isBusy ? (
          <ActivityIndicator color={received ? c.danger : c.text} />
        ) : (
          <Text style={received ? styles.dangerButtonText : styles.buttonText}>
            {t('chefExternalOrder', received ? 'cmrByEmailReset' : 'cmrByEmailButton')}
          </Text>
        )}
      </FluidPressable>
    </View>
  );
}

// Dieselben Maße wie components/ExternalOrderConfirmation.tsx.
const createStyles = (theme: AppTheme) => {
  const { c } = theme;
  const u = uiStyles(theme);
  const pill = {
    alignSelf: 'flex-start' as const,
    minHeight: Layout.minTouch,
    justifyContent: 'center' as const,
    paddingHorizontal: Spacing.md,
    marginTop: Spacing.sm,
    borderRadius: 999,
  };
  return StyleSheet.create({
    section: {
      ...u.card,
      marginTop: Spacing.lg,
      borderLeftWidth: 4,
      gap: Spacing.xxs,
    },
    pending: { borderLeftColor: c.separator },
    done: { borderLeftColor: c.success },
    title: {
      ...Typography.title3,
      color: c.text,
      marginBottom: Spacing.xs,
    },
    text: {
      ...Typography.subhead,
      color: c.text,
    },
    button: {
      ...pill,
      backgroundColor: c.surfaceSecondary,
    },
    buttonText: {
      ...Typography.subhead,
      fontWeight: '600',
      color: c.text,
    },
    dangerButton: {
      ...pill,
      backgroundColor: c.dangerSoft,
    },
    dangerButtonText: {
      ...Typography.subhead,
      fontWeight: '600',
      color: c.danger,
    },
    disabled: u.disabled,
  });
};
