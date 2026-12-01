import { parseAmount } from '@/app/services/invoiceService';
import { getCreditNote, saveCreditNote } from '@/app/services/creditNoteService';
import { DateField } from '@/components/DateField';
import { EuroAmountInput } from '@/components/EuroAmountInput';
import { FluidPressable } from '@/components/fluid/FluidPressable';
import { Spacing, Typography } from '@/constants/theme';
import { uiStyles } from '@/constants/ui-styles';
import { type AppTheme, useAppTheme, useThemedStyles } from '@/hooks/use-app-theme';
import { useTranslation } from '@/hooks/use-translation';
import { showAlert } from '@/lib/alert';
import { useEffect, useState } from 'react';
import { ActivityIndicator, StyleSheet, Text, TextInput, View } from 'react-native';

/**
 * Statt der Rechnung bei einem erledigten Gutschrift-Auftrag
 * (app/chef/order/[id].tsx, app/chef/external-order/[id].tsx): Nummer,
 * Datum und Betrag der eingegangenen Gutschrift. Der Betrag ist mit dem
 * Preis des Auftrags vorbelegt und ändert ihn beim Speichern mit
 * (app/services/creditNoteService.ts).
 */
export function CreditNotePanel({
  orderId,
  external,
  price,
  onSaved,
}: {
  orderId: string;
  external: boolean;
  /** Preis des Auftrags im Format "1.395,00"; leer = keiner. */
  price: string;
  /** Nach dem Speichern: Die Seite lädt den Auftrag samt Preis neu. */
  onSaved: () => void;
}) {
  const styles = useThemedStyles(createStyles);
  const { c, scheme } = useAppTheme();
  const { t } = useTranslation();

  const [isLoading, setIsLoading] = useState(true);
  const [received, setReceived] = useState(false);
  const [nummer, setNummer] = useState('');
  const [datum, setDatum] = useState('');
  const [betrag, setBetrag] = useState(price);
  const [isSaving, setIsSaving] = useState(false);

  useEffect(() => {
    setIsLoading(true);
    getCreditNote(orderId, external)
      .then((note) => {
        setReceived(!!note);
        setNummer(note?.nummer ?? '');
        setDatum(note?.datum ?? '');
      })
      .catch(() => showAlert(t('common', 'error'), t('creditNote', 'loadFailed')))
      .finally(() => setIsLoading(false));
  }, [orderId, external, t]);

  // Neuer Preis von außen (etwa nach dem Speichern): Feld nachziehen.
  useEffect(() => setBetrag(price), [price]);

  const handleSave = async () => {
    if (!nummer.trim() || !datum) {
      showAlert(t('common', 'error'), t('creditNote', 'alertFill'));
      return;
    }
    const amount = parseAmount(betrag);
    if (betrag.trim() && (amount === null || amount < 0)) {
      showAlert(t('common', 'error'), t('creditNote', 'alertInvalidAmount'));
      return;
    }

    setIsSaving(true);
    try {
      await saveCreditNote(orderId, external, { nummer, datum }, betrag);
      setReceived(true);
      showAlert(t('common', 'success'), t('creditNote', 'saved'));
      onSaved();
    } catch (error) {
      showAlert(
        t('common', 'error'),
        error instanceof Error ? error.message : t('creditNote', 'saveFailed')
      );
    } finally {
      setIsSaving(false);
    }
  };

  if (isLoading) return <ActivityIndicator color={c.tint} />;

  return (
    <View>
      <Text style={styles.hint}>
        {t('creditNote', received ? 'receivedHint' : 'pendingHint')}
      </Text>

      <Text style={styles.label}>{t('creditNote', 'nummerLabel')}</Text>
      <TextInput
        placeholderTextColor={c.placeholder}
        keyboardAppearance={scheme}
        style={styles.input}
        value={nummer}
        onChangeText={setNummer}
        editable={!isSaving}
      />

      <Text style={styles.label}>{t('creditNote', 'datumLabel')}</Text>
      <DateField value={datum} onChange={setDatum} placeholder={t('creditNote', 'datumLabel')} />

      <Text style={styles.label}>{t('creditNote', 'betragLabel')}</Text>
      <EuroAmountInput
        style={styles.input}
        placeholder={t('creditNote', 'betragLabel')}
        value={betrag}
        onChangeText={setBetrag}
      />
      <Text style={styles.hint}>{t('creditNote', 'betragHint')}</Text>

      <FluidPressable
        style={[styles.saveButton, isSaving && styles.disabled]}
        onPress={handleSave}
        disabled={isSaving}
      >
        {isSaving ? (
          <ActivityIndicator color="white" />
        ) : (
          <Text style={styles.saveButtonText}>
            {t('creditNote', received ? 'updateButton' : 'saveButton')}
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
    hint: {
      ...u.hint,
      marginTop: 0,
      marginBottom: Spacing.sm,
    },
    label: {
      ...Typography.caption1,
      fontWeight: '600',
      color: c.textSecondary,
      textTransform: 'uppercase',
      letterSpacing: 0.4,
      marginBottom: Spacing.xxs,
    },
    input: u.input,
    saveButton: {
      ...u.primaryButton,
      marginTop: Spacing.sm,
    },
    saveButtonText: u.primaryButtonText,
    disabled: u.disabled,
  });
};
