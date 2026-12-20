import {
  accessErrorMessage,
  assignOrder,
  checkNewAccess,
  createAccess,
  deleteAccess,
  extendAccess,
  type ExternalAccess,
  getAccesses,
  getAccessPassword,
  getAssignedAccessId,
  resetAccessPassword,
  suggestExpiresOn,
  suggestUsername,
  todayIso,
} from '@/app/services/externalDriverAccessService';
import { type AccessCredentials, AccessCredentialsModal } from '@/components/AccessCredentialsModal';
import { ExtendAccessOptions } from '@/components/ExtendAccessOptions';
import { ExternalAccessChooser, NEW_ACCESS } from '@/components/ExternalAccessChooser';
import { FluidPressable } from '@/components/fluid/FluidPressable';
import { Layout, Radius, Spacing, Typography } from '@/constants/theme';
import { uiStyles } from '@/constants/ui-styles';
import { type AppTheme, useAppTheme, useThemedStyles } from '@/hooks/use-app-theme';
import { useTranslation } from '@/hooks/use-translation';
import { showAlert, showConfirm, showToast } from '@/lib/alert';
import { type ExternalOrder, reserveExternalOrderNr } from '@/app/services/externalOrderService';
import { loginUrl, openEmailDraft } from '@/lib/credentialsEmail';
import { describeSavedPdf, type SavedPdf } from '@/lib/orderPdfFile';
import { exportTransportauftragPdf } from '@/lib/transportauftragExport';
import { formatDateRange, isoToGerman } from '@/lib/dateFormat';
import { extendAccessForOrder } from '@/lib/extendAccessForOrder';
import { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, StyleSheet, Text, View } from 'react-native';

interface ExternalAccessPanelProps {
  /**
   * Der gespeicherte Fremdauftrag. Daraus: "An Firma" als Vorschlag für den
   * Namen eines neuen Zugangs, das Entladedatum für "gültig bis", und beim
   * Teilen Nummer und PDF.
   */
  order: ExternalOrder;
  /** Nach jeder Aktion (Zuweisen, Aufheben, …), damit der Bildschirm den Auftrag neu lädt. */
  onChanged?: () => void;
}

/**
 * Der Abschnitt "Fahrer-Zugang" im Fremdauftrag des Chefs
 * (app/chef/external-order/[id].tsx): welcher Zugang dem Auftrag
 * zugewiesen ist, neues Passwort erstellen, verlängern, Zuweisung aufheben,
 * Zugang löschen — oder, solange keiner zugewiesen ist, einen wählen bzw.
 * neu anlegen. Jede Aktion wirkt sofort, unabhängig vom Formular darüber.
 */
export function ExternalAccessPanel({ order, onChanged }: ExternalAccessPanelProps) {
  const { id: orderId, orderNr, recipientCompany, unloadingDate, unloadingDateUntil } = order;
  const styles = useThemedStyles(createStyles);
  const { c } = useAppTheme();
  const { t } = useTranslation();

  const [accesses, setAccesses] = useState<ExternalAccess[] | null>(null);
  const [assignedId, setAssignedId] = useState<string | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [isBusy, setIsBusy] = useState(false);
  const [showExtend, setShowExtend] = useState(false);
  const [credentials, setCredentials] = useState<AccessCredentials | null>(null);

  const [choice, setChoice] = useState('');
  const [label, setLabel] = useState<string | null>(null);
  // null = folgt dem Namen des Zugangs; sobald der Chef tippt, sein Wert.
  const [username, setUsername] = useState<string | null>(null);
  const [expiresOn, setExpiresOn] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoadError(false);
    try {
      const [all, assigned] = await Promise.all([getAccesses(), getAssignedAccessId(orderId)]);
      setAccesses(all);
      setAssignedId(assigned);
    } catch {
      setLoadError(true);
      setAccesses([]);
    }
  }, [orderId]);

  useEffect(() => {
    load();
  }, [load]);

  const activeAccesses = (accesses ?? []).filter((access) => access.isActive);
  const assigned = (accesses ?? []).find((access) => access.userId === assignedId);
  const effectiveChoice = activeAccesses.length === 0 ? NEW_ACCESS : choice;
  const effectiveLabel = label ?? recipientCompany;
  const effectiveUsername = username ?? suggestUsername(effectiveLabel);
  const effectiveExpiresOn = expiresOn ?? suggestExpiresOn(unloadingDateUntil || unloadingDate);

  // Führt eine Aktion aus, lädt danach neu und meldet Fehler — damit nicht
  // jeder Button seine eigene Fehlerbehandlung braucht.
  const run = async (action: () => Promise<void>) => {
    setIsBusy(true);
    try {
      await action();
    } catch (error) {
      showAlert(
        t('common', 'error'),
        accessErrorMessage(error, (key) => t('externalAccess', key))
      );
    } finally {
      setIsBusy(false);
      await load();
      onChanged?.();
    }
  };

  const savePdf = async (numbered: ExternalOrder) => {
    const saved = await exportTransportauftragPdf(numbered);
    if (saved) {
      showToast(describeSavedPdf(saved, t('orderPdf', 'savedToFolder'), t('orderPdf', 'downloaded')));
    }
  };

  const handleAssign = () => {
    if (!effectiveChoice) {
      showAlert(t('common', 'error'), t('externalAccess', 'alertChooseAccess'));
      return;
    }

    if (effectiveChoice !== NEW_ACCESS) {
      const chosen = activeAccesses.find((access) => access.userId === effectiveChoice);
      run(async () => {
        // Beim ersten Zuweisen vergibt die Datenbank die Nummer
        // (20261210150000_order_nr_on_assign.sql), mit ihr entsteht jetzt
        // das PDF — direkt nach dem Klick, wegen des Ordner-Dialogs.
        const assignedOrder = await assignOrder(orderId, effectiveChoice);
        try {
          await savePdf(assignedOrder);
        } finally {
          // Zugewiesen ist schon, auch wenn das PDF scheitert.
          await extendAccessForOrder(chosen, { unloadingDate, unloadingDateUntil }, t);
        }
      });
      return;
    }

    const trimmedLabel = effectiveLabel.trim();
    if (!trimmedLabel) {
      showAlert(t('common', 'error'), t('externalAccess', 'alertLabelRequired'));
      return;
    }
    const trimmedUsername = effectiveUsername.trim();
    const { usernameProblem } = checkNewAccess(trimmedLabel, trimmedUsername, accesses ?? []);
    if (usernameProblem) {
      showAlert(
        t('common', 'error'),
        usernameProblem === 'taken'
          ? t('externalAccess', 'usernameTaken').replace('{username}', trimmedUsername.toLowerCase())
          : t('externalAccess', 'usernameInvalid')
      );
      return;
    }
    if (effectiveExpiresOn < todayIso()) {
      showAlert(t('common', 'error'), t('externalAccess', 'alertExpiresInPast'));
      return;
    }

    run(async () => {
      // Das Anlegen des Zugangs läuft über eine Edge Function und dauert zu
      // lange für den Ordner-Dialog: Nummer und PDF deshalb davor.
      const reservedNr = await reserveExternalOrderNr(orderId);
      await savePdf({ ...order, orderNr: reservedNr });
      const created = await createAccess(trimmedLabel, trimmedUsername, effectiveExpiresOn);
      await assignOrder(orderId, created.userId);
      setChoice('');
      setLabel(null);
      setUsername(null);
      setExpiresOn(null);
      setCredentials(created);
    });
  };

  const handleResetPassword = (access: ExternalAccess) => {
    showConfirm(
      t('externalAccess', 'resetPasswordConfirmTitle'),
      t('externalAccess', 'resetPasswordConfirmMessage')
        .replace('{label}', access.label)
        .replace('{username}', access.username),
      () =>
        run(async () => {
          const password = await resetAccessPassword(access.userId);
          setCredentials({ username: access.username, password, expiresOn: access.expiresOn });
        }),
      {
        confirmText: t('externalAccess', 'resetPasswordConfirmButton'),
        cancelText: t('common', 'cancel'),
      }
    );
  };

  /**
   * Öffnet in Outlook eine Mail mit den Eckdaten, dem Link zur App und den
   * Zugangsdaten und sagt dem Chef danach, wo die PDF liegt. Bewusst ohne
   * Aufforderung, sie anzuhängen: Der Frächter lädt sie in der App herunter
   * und landet so dort, wo er auch CMR und Rechnung hochlädt.
   */
  const sendOrderEmail = async (creds: AccessCredentials, saved: SavedPdf | null) => {
    // Über mailto geht nur reiner Text. Gliederung deshalb über Großschreibung
    // und Leerzeilen; der Link steht allein in der Zeile, damit er auffällt und
    // Outlook ihn anklickbar macht. Kurz halten: Windows kürzt lange mailto-Links.
    const stop = (date: string, until: string, company: string) =>
      [formatDateRange(date, until), company].filter(Boolean).join(', ') || '—';
    const body = t('externalAccess', 'shareOrderBody')
      .replace('{orderNr}', () => orderNr)
      .replace('{loading}', () =>
        stop(order.loadingDate, order.loadingDateUntil, order.loadingCompany)
      )
      .replace('{unloading}', () => stop(unloadingDate, unloadingDateUntil, order.unloadingCompany))
      .replace('{link}', () => loginUrl())
      .replace('{username}', () => creds.username)
      // Als Funktion: "$&" im Passwort wäre sonst ein Platzhalter von replace.
      .replace('{password}', () => creds.password)
      .replace('{expiresOn}', () => isoToGerman(creds.expiresOn));

    const opened = await openEmailDraft(
      t('externalAccess', 'shareOrderSubject').replace('{orderNr}', orderNr),
      body
    );
    if (!opened) {
      showAlert(t('externalAccess', 'emailUnavailable'));
      return;
    }
    if (saved) {
      // Dialog statt Toast: Outlook liegt davor, ein Toast wäre schon wieder weg.
      showAlert(
        t('common', 'success'),
        describeSavedPdf(saved, t('orderPdf', 'savedToFolder'), t('orderPdf', 'downloaded'))
      );
    }
  };

  /**
   * Schickt dem fremden Fahrer den Auftrag mit seinen Zugangsdaten per Mail
   * (Outlook, lib/credentialsEmail.ts) — mit dem gespeicherten Passwort, das
   * sich dabei nicht ändert. Vorher wird die PDF in den Auftrags-Ordner
   * gespeichert (lib/orderPdfFile.ts), und zwar zuerst: Den Ordner-Dialog
   * zeigt der Browser nur kurz nach dem Klick.
   *
   * Nur alte Zugänge ohne gespeichertes Passwort bekommen nach Rückfrage
   * einmal ein neues; dann geht zusätzlich der Dialog mit den Daten auf,
   * falls Outlook nicht aufgeht.
   */
  const handleShareOrder = async (access: ExternalAccess) => {
    let saved: SavedPdf | null = null;
    let isPasswordMissing = false;

    await run(async () => {
      // Gleichzeitig mit der PDF laden, damit Outlook nicht später aufgeht.
      // Der leere catch verhindert nur die Meldung "unhandled rejection",
      // falls die PDF vorher scheitert; den Fehler meldet das await unten.
      const passwordRequest = getAccessPassword(access.userId);
      passwordRequest.catch(() => {});

      saved = await exportTransportauftragPdf(order);
      const password = await passwordRequest;
      if (!password) {
        isPasswordMissing = true;
        return;
      }
      await sendOrderEmail(
        { username: access.username, password, expiresOn: access.expiresOn },
        saved
      );
    });
    if (!isPasswordMissing) return;

    showConfirm(
      t('externalAccess', 'shareOrderConfirmTitle'),
      t('externalAccess', 'shareOrderConfirmMessage').replace('{username}', access.username),
      () =>
        run(async () => {
          const password = await resetAccessPassword(access.userId);
          const creds = { username: access.username, password, expiresOn: access.expiresOn };
          setCredentials(creds);
          await sendOrderEmail(creds, saved);
        }),
      {
        confirmText: t('externalAccess', 'shareOrderConfirmButton'),
        cancelText: t('common', 'cancel'),
      }
    );
  };

  const handleExtend = (access: ExternalAccess, days: number) =>
    run(async () => {
      const newDate = await extendAccess(access, days);
      setShowExtend(false);
      showToast(t('externalAccess', 'extended').replace('{date}', isoToGerman(newDate)));
    });

  const handleUnassign = () =>
    run(async () => {
      await assignOrder(orderId, null);
    });

  const handleDelete = (access: ExternalAccess) => {
    showConfirm(
      t('externalAccess', 'deleteConfirmTitle'),
      t('externalAccess', 'deleteConfirmMessage')
        .replace('{label}', access.label)
        .replace('{username}', access.username)
        .replace('{count}', String(access.orderCount)),
      () =>
        run(async () => {
          await deleteAccess(access.userId);
          showToast(t('externalAccess', 'deleted'));
        }),
      {
        confirmText: t('externalAccess', 'deleteConfirmButton'),
        cancelText: t('common', 'cancel'),
        destructive: true,
      }
    );
  };

  const orderCountText = (count: number) =>
    count === 1
      ? t('externalAccess', 'orderCountOne')
      : `${count} ${t('externalAccess', 'orderCountMany')}`;

  return (
    <View style={styles.section}>
      <Text style={styles.sectionTitle}>{t('externalAccess', 'sectionTitle')}</Text>

      {accesses === null ? (
        <ActivityIndicator style={styles.loading} color={c.tint} />
      ) : loadError ? (
        <Text style={styles.errorText}>{t('externalAccess', 'loadFailed')}</Text>
      ) : assigned ? (
        <>
          <Text style={styles.accessLabel}>{assigned.label}</Text>
          <Text style={styles.accessMeta}>
            {assigned.username}
            {' · '}
            {assigned.isActive
              ? `${t('externalAccess', 'validUntil')} ${isoToGerman(assigned.expiresOn)}`
              : `${t('externalAccess', 'expiredOn')} ${isoToGerman(assigned.expiresOn)}`}
            {' · '}
            {orderCountText(assigned.orderCount)}
          </Text>

          <View style={styles.buttonRow}>
            <FluidPressable
              style={styles.button}
              onPress={() => handleResetPassword(assigned)}
              disabled={isBusy}
            >
              <Text style={styles.buttonText}>{t('externalAccess', 'resetPasswordButton')}</Text>
            </FluidPressable>
            <FluidPressable
              style={styles.button}
              onPress={() => setShowExtend((prev) => !prev)}
              disabled={isBusy}
            >
              <Text style={styles.buttonText}>{t('externalAccess', 'extendButton')}</Text>
            </FluidPressable>
            <FluidPressable style={styles.button} onPress={handleUnassign} disabled={isBusy}>
              <Text style={styles.buttonText}>{t('externalAccess', 'unassignButton')}</Text>
            </FluidPressable>
            <FluidPressable
              style={styles.dangerButton}
              onPress={() => handleDelete(assigned)}
              disabled={isBusy}
            >
              <Text style={styles.dangerButtonText}>{t('externalAccess', 'deleteButton')}</Text>
            </FluidPressable>
          </View>

          {showExtend ? (
            <ExtendAccessOptions
              onExtend={(days) => handleExtend(assigned, days)}
              disabled={isBusy}
            />
          ) : null}

          {/* Abgelaufen: erst verlängern, sonst käme der Fahrer mit den
              Daten gar nicht hinein. */}
          {assigned.isActive ? (
            <FluidPressable
              style={[styles.assignButton, isBusy && styles.disabled]}
              onPress={() => handleShareOrder(assigned)}
              disabled={isBusy}
            >
              {isBusy ? (
                <ActivityIndicator color="white" />
              ) : (
                <Text style={styles.assignButtonText}>{t('externalAccess', 'shareOrderButton')}</Text>
              )}
            </FluidPressable>
          ) : null}
        </>
      ) : (
        <>
          <Text style={styles.hint}>{t('externalAccess', 'assignHint')}</Text>
          <ExternalAccessChooser
            accesses={activeAccesses}
            choice={effectiveChoice}
            onChoiceChange={setChoice}
            existingAccesses={accesses ?? []}
            label={effectiveLabel}
            onLabelChange={setLabel}
            username={effectiveUsername}
            onUsernameChange={setUsername}
            expiresOn={effectiveExpiresOn}
            onExpiresOnChange={setExpiresOn}
          />
          <FluidPressable
            style={[styles.assignButton, isBusy && styles.disabled]}
            onPress={handleAssign}
            disabled={isBusy}
          >
            {isBusy ? (
              <ActivityIndicator color="white" />
            ) : (
              <Text style={styles.assignButtonText}>
                {effectiveChoice === NEW_ACCESS
                  ? t('externalAccess', 'createAndAssignButton')
                  : t('externalAccess', 'assignButton')}
              </Text>
            )}
          </FluidPressable>
        </>
      )}

      <AccessCredentialsModal credentials={credentials} onClose={() => setCredentials(null)} />
    </View>
  );
}

const createStyles = (theme: AppTheme) => {
  const { c } = theme;
  const u = uiStyles(theme);
  return StyleSheet.create({
    section: {
      ...u.card,
      marginTop: Spacing.lg,
      marginBottom: Spacing.md,
    },
    sectionTitle: {
      ...Typography.title3,
      color: c.text,
      marginBottom: Spacing.sm,
    },
    loading: {
      marginVertical: Spacing.sm,
    },
    errorText: {
      ...Typography.subhead,
      color: c.danger,
    },
    hint: {
      ...u.hint,
      marginTop: 0,
      marginBottom: Spacing.sm,
    },
    accessLabel: {
      ...Typography.headline,
      color: c.text,
    },
    accessMeta: {
      ...Typography.subhead,
      color: c.textSecondary,
      marginTop: Spacing.xxs,
    },
    buttonRow: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      gap: Spacing.xs,
      marginTop: Spacing.md,
    },
    button: {
      minHeight: Layout.minTouch,
      justifyContent: 'center',
      paddingHorizontal: Spacing.md,
      borderRadius: Radius.pill,
      backgroundColor: c.surfaceSecondary,
    },
    buttonText: {
      ...Typography.subhead,
      fontWeight: '600',
      color: c.text,
    },
    dangerButton: {
      minHeight: Layout.minTouch,
      justifyContent: 'center',
      paddingHorizontal: Spacing.md,
      borderRadius: Radius.pill,
      backgroundColor: c.dangerSoft,
    },
    dangerButtonText: {
      ...Typography.subhead,
      fontWeight: '600',
      color: c.danger,
    },
    assignButton: {
      ...u.primaryButton,
      marginTop: Spacing.md,
    },
    assignButtonText: u.primaryButtonText,
    disabled: u.disabled,
  });
};
