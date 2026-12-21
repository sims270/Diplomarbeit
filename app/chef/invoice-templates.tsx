import MaterialIcons from '@expo/vector-icons/MaterialIcons';
import {
  deleteInvoiceTemplate,
  emptyTemplate,
  getInvoiceTemplates,
  type InvoiceTemplate,
  saveInvoiceTemplate,
} from '@/app/services/invoiceTemplateService';
import { FluidPressable } from '@/components/fluid/FluidPressable';
import { Header } from '@/components/header';
import { Layout, Spacing, Typography } from '@/constants/theme';
import { uiStyles } from '@/constants/ui-styles';
import { type AppTheme, useAppTheme, useThemedStyles } from '@/hooks/use-app-theme';
import { useTranslation } from '@/hooks/use-translation';
import { showAlert, showConfirm, showToast } from '@/lib/alert';
import { useFocusEffect } from 'expo-router';
import { useCallback, useState } from 'react';
import { ActivityIndicator, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';

/**
 * Rechnungsvorlagen der Hauptkunden (app/services/invoiceTemplateService.ts).
 * Jede Vorlage als Karte mit allen Feldern; "Neue Vorlage" hängt eine leere
 * Karte an, gespeichert wird je Karte. Wirkt auf Rechnungen, die danach
 * angelegt werden — fertige Rechnungen behalten ihre Texte.
 */
export default function InvoiceTemplatesScreen() {
  const styles = useThemedStyles(createStyles);
  const { c, scheme } = useAppTheme();
  const { t } = useTranslation();
  const [templates, setTemplates] = useState<InvoiceTemplate[] | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [busyIndex, setBusyIndex] = useState<number | null>(null);

  const load = useCallback(async () => {
    try {
      setTemplates(await getInvoiceTemplates());
      setLoadError(false);
    } catch {
      setLoadError(true);
    }
  }, []);

  useFocusEffect(
    useCallback(() => {
      load();
    }, [load])
  );

  const update = (index: number, patch: Partial<InvoiceTemplate>) =>
    setTemplates((prev) => prev?.map((item, i) => (i === index ? { ...item, ...patch } : item)) ?? prev);

  const errorText = (error: unknown) => {
    const message = error instanceof Error ? error.message : '';
    if (message === 'TEMPLATE_EXISTS') return t('invoiceTemplates', 'errorExists');
    return t('invoiceTemplates', 'errorSave');
  };

  const save = async (index: number) => {
    const template = templates?.[index];
    if (!template) return;
    if (!template.companyName.trim()) {
      showAlert(t('common', 'error'), t('invoiceTemplates', 'errorCompany'));
      return;
    }
    setBusyIndex(index);
    try {
      await saveInvoiceTemplate(template);
      showToast(t('invoiceTemplates', 'saved'));
      await load();
    } catch (error) {
      showAlert(t('common', 'error'), errorText(error));
    } finally {
      setBusyIndex(null);
    }
  };

  const remove = (index: number) => {
    const template = templates?.[index];
    if (!template) return;
    // Noch nicht gespeichert: nur aus der Liste nehmen.
    if (!template.id) {
      setTemplates((prev) => prev?.filter((_, i) => i !== index) ?? prev);
      return;
    }
    showConfirm(
      t('invoiceTemplates', 'deleteTitle'),
      t('invoiceTemplates', 'deleteMessage').replace('{company}', template.companyName),
      async () => {
        try {
          await deleteInvoiceTemplate(template.id);
          await load();
        } catch (error) {
          showAlert(t('common', 'error'), errorText(error));
        }
      },
      { confirmText: t('invoiceTemplates', 'delete'), cancelText: t('common', 'cancel'), destructive: true }
    );
  };

  const field = (
    index: number,
    key: 'companyName' | 'empfaengerZusatz' | 'pauschalText' | 'dieselText' | 'nummernzeilen' | 'nummernzeilenAt',
    label: string,
    multiline = false
  ) => (
    <View style={styles.field}>
      <Text style={styles.label}>{label}</Text>
      <TextInput
        placeholderTextColor={c.placeholder}
        keyboardAppearance={scheme}
        style={[styles.input, multiline && styles.multiline]}
        value={templates?.[index]?.[key] ?? ''}
        onChangeText={(value) => update(index, { [key]: value })}
        multiline={multiline}
      />
    </View>
  );

  const checkbox = (index: number, key: 'ladestelleMitFirma' | 'entladestelleMitFirma', label: string) => {
    const checked = Boolean(templates?.[index]?.[key]);
    return (
      <FluidPressable
        style={styles.checkboxRow}
        onPress={() => update(index, { [key]: !checked })}
        accessibilityRole="checkbox"
        accessibilityState={{ checked }}
      >
        <MaterialIcons name={checked ? 'check-box' : 'check-box-outline-blank'} style={styles.checkbox} />
        <Text style={styles.checkboxText}>{label}</Text>
      </FluidPressable>
    );
  };

  return (
    <View style={styles.container}>
      <Header title={t('invoiceTemplates', 'headerSubtitle')} back code="CH" />

      <ScrollView contentContainerStyle={styles.content}>
        <Text style={styles.sectionTitle}>{t('invoiceTemplates', 'title')}</Text>
        <Text style={styles.hint}>{t('invoiceTemplates', 'pageHint')}</Text>

        {loadError ? (
          <Text style={styles.errorText}>{t('common', 'loadFailed')}</Text>
        ) : templates === null ? (
          <ActivityIndicator style={styles.loading} color={c.tint} />
        ) : (
          templates.map((template, index) => (
            <View key={template.id || `new-${index}`} style={styles.card}>
              {field(index, 'companyName', t('invoiceTemplates', 'companyLabel'))}
              {field(index, 'empfaengerZusatz', t('invoiceTemplates', 'empfaengerZusatzLabel'))}
              {field(index, 'nummernzeilen', t('invoiceTemplates', 'nummernzeilenLabel'), true)}
              {field(index, 'nummernzeilenAt', t('invoiceTemplates', 'nummernzeilenAtLabel'), true)}
              {field(index, 'pauschalText', t('invoiceTemplates', 'pauschalTextLabel'))}
              {field(index, 'dieselText', t('invoiceTemplates', 'dieselTextLabel'))}
              {checkbox(index, 'ladestelleMitFirma', t('invoiceTemplates', 'ladestelleMitFirma'))}
              {checkbox(index, 'entladestelleMitFirma', t('invoiceTemplates', 'entladestelleMitFirma'))}

              <View style={styles.buttonRow}>
                <FluidPressable
                  style={[styles.saveButton, busyIndex !== null && styles.disabled]}
                  onPress={() => save(index)}
                  disabled={busyIndex !== null}
                >
                  {busyIndex === index ? (
                    <ActivityIndicator color={c.onTint} />
                  ) : (
                    <Text style={styles.saveButtonText}>{t('invoiceTemplates', 'save')}</Text>
                  )}
                </FluidPressable>
                <FluidPressable style={styles.deleteButton} onPress={() => remove(index)}>
                  <MaterialIcons name="delete-outline" size={18} color={c.danger} />
                  <Text style={styles.deleteText}>{t('invoiceTemplates', 'delete')}</Text>
                </FluidPressable>
              </View>
            </View>
          ))
        )}

        {templates !== null && !loadError ? (
          <FluidPressable
            style={styles.addButton}
            onPress={() => setTemplates((prev) => [...(prev ?? []), emptyTemplate()])}
          >
            <Text style={styles.addButtonText}>{t('invoiceTemplates', 'add')}</Text>
          </FluidPressable>
        ) : null}
      </ScrollView>
    </View>
  );
}

const createStyles = (theme: AppTheme) => {
  const { c } = theme;
  const u = uiStyles(theme);
  return StyleSheet.create({
    container: u.screen,
    content: {
      ...u.formColumn,
      paddingBottom: Spacing.xxl,
    },
    sectionTitle: {
      ...u.sectionTitle,
      marginTop: 0,
    },
    hint: {
      ...u.hint,
      marginTop: 0,
      marginBottom: Spacing.md,
    },
    errorText: {
      ...Typography.body,
      color: c.danger,
    },
    loading: {
      marginTop: Spacing.xl,
    },
    card: {
      ...u.card,
      marginBottom: Spacing.md,
    },
    field: {
      marginBottom: Spacing.xs,
    },
    label: {
      ...Typography.footnote,
      color: c.textSecondary,
      marginBottom: 2,
    },
    input: u.input,
    multiline: {
      minHeight: 72,
      textAlignVertical: 'top',
    },
    checkboxRow: {
      ...u.field,
      justifyContent: 'flex-start',
    },
    checkbox: {
      fontSize: 20,
      color: c.tint,
    },
    checkboxText: {
      ...Typography.body,
      color: c.text,
      flexShrink: 1,
    },
    buttonRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: Spacing.sm,
      marginTop: Spacing.sm,
    },
    saveButton: {
      ...u.primaryButton,
      flexGrow: 1,
    },
    saveButtonText: u.primaryButtonText,
    disabled: u.disabled,
    deleteButton: {
      minHeight: Layout.minTouch,
      flexDirection: 'row',
      alignItems: 'center',
      gap: Spacing.xxs,
      paddingHorizontal: Spacing.sm,
      borderRadius: 999,
      backgroundColor: c.dangerSoft,
    },
    deleteText: {
      ...Typography.subhead,
      fontWeight: '600',
      color: c.danger,
    },
    addButton: {
      alignSelf: 'flex-start',
      paddingVertical: Spacing.xs,
    },
    addButtonText: {
      ...Typography.body,
      fontWeight: '600',
      color: c.tint,
    },
  });
};
