import MaterialIcons from '@expo/vector-icons/MaterialIcons';
import {
  carrierInvoiceErrorText,
  type CarrierOrder,
  createCarrierInvoice,
  sumAgreed,
} from '@/app/services/carrierInvoiceService';
import { FluidPressable } from '@/components/fluid/FluidPressable';
import { Spacing, Typography } from '@/constants/theme';
import { uiStyles } from '@/constants/ui-styles';
import { type AppTheme, useAppTheme, useThemedStyles } from '@/hooks/use-app-theme';
import { useTranslation } from '@/hooks/use-translation';
import { showAlert, showToast } from '@/lib/alert';
import { isoToGerman } from '@/lib/dateFormat';
import { pickFile } from '@/lib/filePicker';
import type { PickedFile } from '@/lib/filePickerShared';
import { formatAmount } from '@/lib/invoiceTotals';
import { useState } from 'react';
import { ActivityIndicator, StyleSheet, Text, View } from 'react-native';

export interface CarrierInvoiceFormProps {
  /** Erledigte Aufträge ohne Rechnung; angehakt wird, was auf der Rechnung steht. */
  orders: CarrierOrder[];
  initialOrderIds?: string[];
  uploader: 'carrier' | 'boss';
  onSaved: () => void;
}

/**
 * Frächter-Rechnung hochladen: das PDF und die Aufträge, für die sie gilt. Ein
 * Haken ist eine Einzelrechnung, mehrere eine Sammelrechnung. Bewusst ohne
 * weitere Felder: Nummer, Datum und Betrag stehen im PDF.
 *
 * Benutzt vom Frächter (app/external/invoices.tsx) und vom Chef für Rechnungen
 * per E-Mail (app/chef/carrier-invoices.tsx).
 */
export function CarrierInvoiceForm({
  orders,
  initialOrderIds = [],
  uploader,
  onSaved,
}: CarrierInvoiceFormProps) {
  const styles = useThemedStyles(createStyles);
  const { c } = useAppTheme();
  const { t } = useTranslation();
  const [selected, setSelected] = useState<Set<string>>(new Set(initialOrderIds));
  const [file, setFile] = useState<PickedFile | null>(null);
  const [isSaving, setIsSaving] = useState(false);

  // Nur, was noch in der Liste steht: Sie wird nach dem Speichern neu geladen.
  const chosen = orders.filter((order) => selected.has(order.id));
  const agreed = sumAgreed(chosen);
  const missingDocuments = chosen.filter((order) => !order.hasDocuments);

  const toggle = (id: string) =>
    setSelected((current) => {
      const next = new Set(current);
      if (!next.delete(id)) next.add(id);
      return next;
    });

  const handlePick = async () => {
    try {
      const picked = await pickFile();
      if (!picked) return;
      // Die Dateiauswahl lässt auch Fotos zu (CMR). Ohne MIME-Typ zählt die Endung.
      if (picked.mimeType !== 'application/pdf' && !/\.pdf$/i.test(picked.name)) {
        showAlert(t('common', 'error'), t('carrierInvoices', 'errorNotPdf'));
        return;
      }
      setFile(picked);
    } catch {
      showAlert(t('common', 'error'), t('carrierInvoices', 'errorPick'));
    }
  };

  const handleSave = async () => {
    if (!file || chosen.length === 0) {
      showAlert(t('common', 'error'), t('carrierInvoices', file ? 'errorNoOrders' : 'errorNoFile'));
      return;
    }

    setIsSaving(true);
    try {
      await createCarrierInvoice(
        file,
        chosen.map((order) => order.id),
        uploader
      );
      showToast(t('carrierInvoices', 'saved'));
      setSelected(new Set());
      setFile(null);
      onSaved();
    } catch (error) {
      showAlert(t('common', 'error'), carrierInvoiceErrorText(error, t));
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <View>
      <Text style={styles.label}>{t('carrierInvoices', 'ordersLabel')}</Text>
      <Text style={styles.hint}>{t('carrierInvoices', 'ordersHint')}</Text>
      {orders.map((order) => {
        const isSelected = selected.has(order.id);
        return (
          <FluidPressable
            key={order.id}
            style={styles.order}
            onPress={() => toggle(order.id)}
            accessibilityRole="checkbox"
            accessibilityState={{ checked: isSelected }}
          >
            <MaterialIcons
              name={isSelected ? 'check-box' : 'check-box-outline-blank'}
              size={24}
              color={isSelected ? c.tint : c.textSecondary}
            />
            <View style={styles.orderMain}>
              <Text style={styles.orderTitle}>
                Nr. {order.orderNr}
                {order.unloadingDate ? ` · ${isoToGerman(order.unloadingDate)}` : ''}
              </Text>
              <Text style={styles.orderSub} numberOfLines={1}>
                {order.loadingCompany || '—'} → {order.unloadingCompany || '—'}
              </Text>
            </View>
            <Text style={styles.orderAmount}>
              {order.agreed !== null ? `€ ${formatAmount(order.agreed)}` : '—'}
            </Text>
          </FluidPressable>
        );
      })}

      {chosen.length > 0 && (
        <Text style={styles.sum}>
          {t('carrierInvoices', 'agreedSum')}:{' '}
          {agreed !== null ? `€ ${formatAmount(agreed)}` : t('carrierInvoices', 'agreedUnknown')}
        </Text>
      )}
      {missingDocuments.length > 0 && (
        <Text style={styles.warning}>
          {t('carrierInvoices', 'documentsMissing').replace(
            '{orders}',
            missingDocuments.map((order) => order.orderNr).join(', ')
          )}
        </Text>
      )}

      <Text style={styles.label}>{t('carrierInvoices', 'fileLabel')}</Text>
      <FluidPressable style={styles.fileButton} onPress={handlePick} disabled={isSaving}>
        <MaterialIcons name="attach-file" size={20} color={c.tint} />
        <Text style={styles.fileButtonText} numberOfLines={1}>
          {file ? file.name : t('carrierInvoices', 'pickFile')}
        </Text>
      </FluidPressable>

      <FluidPressable
        style={[styles.saveButton, isSaving && styles.disabled]}
        onPress={handleSave}
        disabled={isSaving}
      >
        {isSaving ? (
          <ActivityIndicator color="white" />
        ) : (
          <Text style={styles.saveButtonText}>
            {t('carrierInvoices', 'homeButton')}
          </Text>
        )}
      </FluidPressable>
    </View>
  );
}

const createStyles = (theme: AppTheme) => {
  const { c } = theme;
  const u = uiStyles(theme);
  return StyleSheet.create({
    label: {
      ...Typography.footnote,
      fontWeight: '600',
      color: c.textSecondary,
      marginTop: Spacing.sm,
      marginBottom: Spacing.xxs,
    },
    hint: {
      ...u.hint,
      marginTop: 0,
      marginBottom: Spacing.xs,
    },
    order: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: Spacing.sm,
      paddingVertical: Spacing.sm,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: c.separator,
    },
    orderMain: {
      flex: 1,
      minWidth: 0,
    },
    orderTitle: {
      ...Typography.subhead,
      fontWeight: '700',
      color: c.text,
    },
    orderSub: {
      ...Typography.footnote,
      color: c.textSecondary,
      marginTop: 2,
    },
    orderAmount: {
      ...Typography.subhead,
      color: c.text,
      fontVariant: ['tabular-nums'],
    },
    sum: {
      ...Typography.subhead,
      fontWeight: '700',
      color: c.text,
      textAlign: 'right',
      marginTop: Spacing.xs,
    },
    warning: {
      ...Typography.footnote,
      color: c.danger,
      marginTop: Spacing.xxs,
    },
    fileButton: {
      ...u.tintedButton,
      flexDirection: 'row',
      gap: Spacing.xs,
    },
    fileButtonText: {
      ...u.tintedButtonText,
      flexShrink: 1,
    },
    saveButton: {
      ...u.primaryButton,
      marginTop: Spacing.md,
    },
    saveButtonText: u.primaryButtonText,
    disabled: u.disabled,
  });
};
