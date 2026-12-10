import MaterialIcons from '@expo/vector-icons/MaterialIcons';
import { BlurSurface } from '@/components/fluid/BlurSurface';
import { FluidPressable } from '@/components/fluid/FluidPressable';
import { Spacing, Typography } from '@/constants/theme';
import { uiStyles } from '@/constants/ui-styles';
import { type AppTheme, useAppTheme, useThemedStyles } from '@/hooks/use-app-theme';
import { useTranslation } from '@/hooks/use-translation';
import { showAlert } from '@/lib/alert';
import { useState } from 'react';
import { ActivityIndicator, FlatList, Modal, StyleSheet, Text, View } from 'react-native';

/** Höchste Auswahl im Dropdown: mehr Europaletten passen nicht auf einen Sattel. */
const MAX_PALLETS = 34;
/** 0 = "Keine getauscht", dann 1 bis MAX_PALLETS. */
const OPTIONS = Array.from({ length: MAX_PALLETS + 1 }, (_, i) => i);

type Translate = ReturnType<typeof useTranslation>['t'];

/** "Noch nicht eingetragen", "Keine getauscht" oder "10 Europaletten getauscht". */
export function palletsLabel(count: number | null, t: Translate): string {
  if (count === null) return t('pallets', 'notEntered');
  if (count === 0) return t('pallets', 'none');
  return t('pallets', 'count').replace('{n}', String(count));
}

/**
 * Inhalt des Abschnitts "Tauschpaletten" in einem Auftrag: eine
 * Dropdown-Auswahl "Keine getauscht", 1 … 34. Gespeichert wird sofort beim
 * Auswählen (onSelect ruft set_order_pallets bzw. set_external_order_pallets).
 * Ohne editable nur die Anzeige.
 *
 * Genutzt in der Auftragsansicht des eigenen Fahrers, des fremden Fahrers
 * und beim Chef (eigener Auftrag und Fremdauftrag). Den Abschnitt drumherum
 * samt Titel baut die jeweilige Seite, damit er zu ihren Karten passt.
 */
export function PalletExchangePicker({
  value,
  editable,
  onSelect,
}: {
  value: number | null;
  editable: boolean;
  onSelect: (count: number) => Promise<void>;
}) {
  const styles = useThemedStyles(createStyles);
  const { c } = useAppTheme();
  const { t } = useTranslation();
  const [isOpen, setIsOpen] = useState(false);
  const [isSaving, setIsSaving] = useState(false);

  const pick = async (count: number) => {
    setIsOpen(false);
    if (count === value) return;
    setIsSaving(true);
    try {
      await onSelect(count);
    } catch (error) {
      // Feste Kennungen aus 20261210140000_pallet_exchange.sql.
      const message = error instanceof Error ? error.message : '';
      showAlert(
        t('common', 'error'),
        message === 'PALLETS_NOT_ALLOWED'
          ? t('pallets', 'errorNotAllowed')
          : t('pallets', 'errorSave')
      );
    } finally {
      setIsSaving(false);
    }
  };

  if (!editable) {
    return <Text style={styles.value}>{palletsLabel(value, t)}</Text>;
  }

  return (
    <>
      <FluidPressable
        style={styles.selectField}
        onPress={() => setIsOpen(true)}
        disabled={isSaving}
        accessibilityRole="button"
      >
        <Text style={value === null ? styles.selectPlaceholder : styles.selectValue}>
          {value === null ? t('pallets', 'placeholder') : palletsLabel(value, t)}
        </Text>
        {isSaving ? (
          <ActivityIndicator color={c.tint} />
        ) : (
          <Text style={styles.selectChevron}>▾</Text>
        )}
      </FluidPressable>
      {value === null ? <Text style={styles.hint}>{t('pallets', 'requiredHint')}</Text> : null}

      <Modal
        visible={isOpen}
        transparent
        animationType="slide"
        onRequestClose={() => setIsOpen(false)}
      >
        <View style={styles.modalOverlay}>
          <BlurSurface
            intensity={30}
            tint="dark"
            fallbackColor="rgba(0,0,0,0.6)"
            style={StyleSheet.absoluteFillObject}
          />
          <View style={styles.modalContent}>
            <View style={styles.modalHeader}>
              <Text style={styles.modalTitle}>{t('pallets', 'pickerTitle')}</Text>
              <FluidPressable onPress={() => setIsOpen(false)}>
                <MaterialIcons name="close" style={styles.closeButton} />
              </FluidPressable>
            </View>
            <FlatList
              data={OPTIONS}
              keyExtractor={(item) => String(item)}
              renderItem={({ item }) => (
                <FluidPressable
                  style={[styles.option, item === value && styles.optionSelected]}
                  onPress={() => pick(item)}
                >
                  <Text style={styles.optionText}>
                    {item === 0 ? t('pallets', 'none') : String(item)}
                  </Text>
                </FluidPressable>
              )}
            />
          </View>
        </View>
      </Modal>
    </>
  );
}

const createStyles = (theme: AppTheme) => {
  const { c } = theme;
  const u = uiStyles(theme);
  return StyleSheet.create({
    value: {
      ...Typography.body,
      color: c.text,
    },
    selectField: u.field,
    selectValue: { ...u.fieldValue, flexShrink: 1 },
    selectPlaceholder: { ...u.fieldPlaceholder, flexShrink: 1 },
    selectChevron: u.chevron,
    hint: {
      ...u.hint,
      marginTop: Spacing.xs,
    },
    modalOverlay: u.modalOverlay,
    modalContent: u.modalSheet,
    modalHeader: u.modalHeader,
    modalTitle: u.modalTitle,
    closeButton: u.closeButton,
    option: u.option,
    optionSelected: {
      backgroundColor: c.surfaceSecondary,
    },
    optionText: u.optionText,
  });
};
