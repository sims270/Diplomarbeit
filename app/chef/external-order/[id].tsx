import { convertExternalToOwnOrder } from '@/app/services/orderConversionService';
import {
  type ExternalOrder,
  type ExternalOrderFields,
  deleteExternalOrder,
  getExternalOrderById,
  markExternalOrderCompleted,
  updateExternalOrder,
} from '@/app/services/externalOrderService';
import MaterialIcons from '@expo/vector-icons/MaterialIcons';
import { DeleteOrderModal } from '@/components/DeleteOrderModal';
import { ExternalAccessPanel } from '@/components/ExternalAccessPanel';
import { ExternalOrderConfirmation } from '@/components/ExternalOrderConfirmation';
import { ExternalOrderForm } from '@/components/ExternalOrderForm';
import { billingCompanyOf } from '@/app/services/invoiceService';
import { CreditNotePanel } from '@/components/CreditNotePanel';
import { InvoiceForm } from '@/components/InvoiceForm';
import { OrderDocuments } from '@/components/OrderDocuments';
import { FluidPressable } from '@/components/fluid/FluidPressable';
import { Header } from '@/components/header';
import { Layout, Spacing, Typography } from '@/constants/theme';
import { type AppTheme, useAppTheme, useThemedStyles } from '@/hooks/use-app-theme';
import { uiStyles } from '@/constants/ui-styles';
import { useTranslation } from '@/hooks/use-translation';
import { showAlert, showConfirm } from '@/lib/alert';
import { describeSavedPdf } from '@/lib/orderPdfFile';
import { timestampToGerman } from '@/lib/dateFormat';
import { exportTransportauftragPdf } from '@/lib/transportauftragExport';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useEffect, useState } from 'react';
import { ActivityIndicator, StyleSheet, Text, View } from 'react-native';
import { FormScrollView } from '@/components/FormScrollView';

export default function EditExternalOrderScreen() {
  const styles = useThemedStyles(createStyles);
  const { c } = useAppTheme();
  const router = useRouter();
  const { t } = useTranslation();
  const { id } = useLocalSearchParams<{ id: string }>();

  const [order, setOrder] = useState<ExternalOrder | undefined | null>(undefined);
  // Hochzählen baut das Formular neu auf: Es übernimmt die Werte nur beim
  // ersten Anzeigen, nach einer Gutschrift muss es den neuen Preis zeigen.
  const [formVersion, setFormVersion] = useState(0);
  const [isCompleting, setIsCompleting] = useState(false);
  const [isConverting, setIsConverting] = useState(false);
  const [showDelete, setShowDelete] = useState(false);

  useEffect(() => {
    if (!id) return;
    getExternalOrderById(id)
      .then((found) => setOrder(found ?? null))
      .catch(() => setOrder(null));
  }, [id]);

  const handleUpdate = async (fields: ExternalOrderFields) => {
    const updated = await updateExternalOrder(id, fields);

    // Wie beim Anlegen: direkt nach dem Klick, damit der Browser beim ersten
    // Mal den Ordner-Dialog noch zeigen darf.
    const saved = await exportTransportauftragPdf(updated);
    if (saved) {
      showAlert(
        t('common', 'success'),
        describeSavedPdf(saved, t('orderPdf', 'savedToFolder'), t('orderPdf', 'downloaded'))
      );
    }
    router.back();
  };

  // Für Frachtführer ohne App-Zugang: Sonst bliebe der Fremdauftrag für
  // immer offen und ließe sich nie verrechnen.
  const handleComplete = () => {
    if (!order) return;
    showConfirm(
      t('chefExternalOrder', 'completeConfirmTitle'),
      `Nr. ${order.orderNr} ${t('chefExternalOrder', 'completeConfirmMessage')}`,
      async () => {
        setIsCompleting(true);
        try {
          setOrder(await markExternalOrderCompleted(order.id));
        } catch (error) {
          showAlert(
            t('common', 'error'),
            error instanceof Error ? error.message : t('chefExternalOrder', 'completeFailed')
          );
        } finally {
          setIsCompleting(false);
        }
      },
      {
        confirmText: t('chefExternalOrder', 'completeConfirmButton'),
        cancelText: t('common', 'cancel'),
      }
    );
  };

  // Danach direkt zum eigenen Auftrag: Dort wird der Fahrer zugewiesen und
  // der Preis eingetragen.
  const handleConvert = () => {
    if (!order) return;
    showConfirm(
      t('chefExternalOrder', 'convertConfirmTitle'),
      `Nr. ${order.orderNr} ${t('chefExternalOrder', 'convertConfirmMessage')}`,
      async () => {
        setIsConverting(true);
        try {
          await convertExternalToOwnOrder(order.id);
          router.replace({ pathname: '/chef/order/[id]', params: { id: order.id } });
        } catch (error) {
          showAlert(
            t('common', 'error'),
            error instanceof Error ? error.message : t('chefExternalOrder', 'convertFailed')
          );
          setIsConverting(false);
        }
      },
      {
        confirmText: t('chefExternalOrder', 'convertConfirmButton'),
        cancelText: t('common', 'cancel'),
      }
    );
  };

  const handleDelete = async () => {
    if (!order) return;
    await deleteExternalOrder(order.id);
    setShowDelete(false);
    showAlert(t('common', 'success'), t('deleteOrder', 'deleted'));
    router.back();
  };

  if (order === undefined) {
    return (
      <View style={styles.container}>
        <Header title="TRANSLOG PRO" subtitle={t('chefExternalOrder', 'editHeaderSubtitle')} code="CH" />
        <ActivityIndicator style={styles.loading} color={c.tint} />
      </View>
    );
  }

  if (order === null) {
    return (
      <View style={styles.container}>
        <Header title="TRANSLOG PRO" subtitle={t('chefExternalOrder', 'editHeaderSubtitle')} code="CH" />
        <View style={styles.content}>
          <FluidPressable onPress={() => router.back()} style={styles.backButton}>
            <Text style={styles.backButtonText}>{`← ${t('common', 'back')}`}</Text>
          </FluidPressable>
          <Text style={styles.errorText}>{t('chefExternalOrder', 'notFound')}</Text>
        </View>
      </View>
    );
  }

  return (
    <View style={styles.container}>
      <Header title="TRANSLOG PRO" subtitle={t('chefExternalOrder', 'editHeaderSubtitle')} code="CH" />

      <FormScrollView style={styles.content} contentContainerStyle={styles.contentInner}>
        <View style={styles.topRow}>
          <FluidPressable onPress={() => router.back()} style={styles.backButton}>
            <Text style={styles.backButtonText}>{`← ${t('common', 'back')}`}</Text>
          </FluidPressable>
          <View style={styles.topActions}>
            <FluidPressable
              style={styles.deleteLink}
              onPress={() =>
                router.push({ pathname: '/chef/external-order/new', params: { copyFrom: order.id } })
              }
            >
              <MaterialIcons name="content-copy" size={18} color={c.textSecondary} />
              <Text style={styles.deleteLinkText}>{t('orderCopy', 'button')}</Text>
            </FluidPressable>
            <FluidPressable style={styles.deleteLink} onPress={() => setShowDelete(true)}>
              <MaterialIcons name="delete-outline" size={18} color={c.textSecondary} />
              <Text style={styles.deleteLinkText}>{t('deleteOrder', 'button')}</Text>
            </FluidPressable>
          </View>
        </View>

        <View style={styles.section}>
          <Text style={styles.sectionTitle}>{t('chefExternalOrder', 'statusSection')}</Text>
          {order.status === 'completed' ? (
            <View style={styles.row}>
              <Text style={styles.label}>{t('chefExternalOrder', 'completedAtLabel')}</Text>
              <Text style={styles.completedValue}>
                ✓ {order.completedAt ? timestampToGerman(order.completedAt) : t('chefExternalOrder', 'statusCompleted')}
              </Text>
            </View>
          ) : (
            <>
              <View style={styles.row}>
                <Text style={styles.label}>{t('chefExternalOrder', 'statusSection')}</Text>
                <Text style={styles.value}>{t('chefExternalOrder', 'statusPending')}</Text>
              </View>
              <FluidPressable
                style={[styles.completeButton, isCompleting && styles.buttonDisabled]}
                onPress={handleComplete}
                disabled={isCompleting}
              >
                {isCompleting ? (
                  <ActivityIndicator color={c.tint} />
                ) : (
                  <Text style={styles.completeButtonText}>
                    {t('chefExternalOrder', 'completeButton')}
                  </Text>
                )}
              </FluidPressable>
              <Text style={styles.hint}>{t('chefExternalOrder', 'completeHint')}</Text>
              <FluidPressable
                style={[styles.completeButton, isConverting && styles.buttonDisabled]}
                onPress={handleConvert}
                disabled={isConverting}
              >
                {isConverting ? (
                  <ActivityIndicator color={c.tint} />
                ) : (
                  <Text style={styles.completeButtonText}>
                    {t('chefExternalOrder', 'convertButton')}
                  </Text>
                )}
              </FluidPressable>
            </>
          )}
        </View>

        {/* Wie beim eigenen Auftrag: abgerechnet wird, was gefahren wurde.
            Empfänger ist die Firma, von der der Auftrag kommt — nicht der
            fremde Frachtführer, den bezahlt die Firma. */}
        {order.status === 'completed' && order.creditNote ? (
          <View style={styles.section}>
            <Text style={styles.sectionTitle}>{t('creditNote', 'title')}</Text>
            <CreditNotePanel
              orderId={order.id}
              external
              price={order.customerPrice}
              onSaved={() => {
                getExternalOrderById(order.id)
                  .then((found) => {
                    if (!found) return;
                    setOrder(found);
                    setFormVersion((v) => v + 1);
                  })
                  .catch(() => {});
              }}
            />
          </View>
        ) : order.status === 'completed' ? (
          <View style={styles.section}>
            <Text style={styles.sectionTitle}>{t('chefInvoice', 'title')}</Text>
            <Text style={styles.hint}>{t('chefExternalOrder', 'invoiceHint')}</Text>
            <InvoiceForm
              orderId={order.id}
              orderNr={order.orderNr}
              billingCompany={billingCompanyOf(order)}
            />
          </View>
        ) : null}

        <ExternalOrderForm
          key={formVersion}
          initialValues={order}
          submitLabel={t('chefExternalOrder', 'saveButton')}
          onSubmit={handleUpdate}
        />

        {/* Unabhängig vom Formular: Zuweisen, Verlängern und Löschen wirken
            sofort, nicht erst mit "Änderungen speichern". */}
        <ExternalOrderConfirmation order={order} onChanged={setOrder} />

        <ExternalAccessPanel
          order={order}
          onChanged={() =>
            // Zuweisen oder Aufheben setzt in der Datenbank auch die
            // Bestätigung zurück — der Kasten darüber soll das zeigen.
            getExternalOrderById(order.id)
              .then((found) => found && setOrder(found))
              .catch(() => undefined)
          }
        />

        <OrderDocuments orderId={order.id} note={t('externalAccess', 'documentsNote')} />
      </FormScrollView>

      <DeleteOrderModal
        visible={showDelete}
        orderNr={order.orderNr}
        onClose={() => setShowDelete(false)}
        onDelete={handleDelete}
      />
    </View>
  );
}

const createStyles = (theme: AppTheme) => {
  const { c } = theme;
  const u = uiStyles(theme);
  return StyleSheet.create({
    // Wie die Abschnitte in app/chef/order/[id].tsx.
    section: {
      ...u.card,
      marginBottom: Spacing.md,
    },
    sectionTitle: {
      ...Typography.title3,
      color: c.text,
      marginBottom: Spacing.xs,
    },
    row: {
      minHeight: Layout.minTouch,
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'center',
      gap: Spacing.md,
    },
    label: {
      ...Typography.subhead,
      color: c.textSecondary,
    },
    value: {
      ...Typography.subhead,
      fontWeight: '600',
      color: c.text,
    },
    completedValue: {
      ...Typography.subhead,
      fontWeight: '600',
      color: c.success,
      flexShrink: 1,
    },
    completeButton: {
      ...u.tintedButton,
      marginTop: Spacing.sm,
    },
    completeButtonText: u.tintedButtonText,
    buttonDisabled: u.disabled,
    hint: {
      ...u.hint,
      marginTop: Spacing.xs,
      marginBottom: Spacing.xs,
    },
    container: u.screen,
    content: {
      flex: 1,
    },
    contentInner: {
      ...u.formColumn,
      paddingBottom: Spacing.xxl,
    },
    backButton: u.backButton,
    backButtonText: u.backButtonText,
    // Duplizieren und Löschen rechts oben, gleich unauffällig.
    topActions: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: Spacing.sm,
    },
    topRow: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'center',
    },
    // Bewusst unauffällig: grau, ohne Fläche — Löschen ist die Ausnahme.
    deleteLink: {
      minHeight: Layout.minTouch,
      flexDirection: 'row',
      alignItems: 'center',
      gap: Spacing.xxs,
      paddingLeft: Spacing.sm,
      marginBottom: Spacing.xs,
    },
    deleteLinkText: {
      ...Typography.subhead,
      color: c.textSecondary,
    },
    loading: {
      marginTop: Spacing.xl,
    },
    errorText: u.errorText,
  });
};
