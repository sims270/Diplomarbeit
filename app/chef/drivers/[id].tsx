import MaterialIcons from '@expo/vector-icons/MaterialIcons';
import {
  formatVehicle,
  getActiveVehicles,
  type Vehicle,
} from '@/app/services/licensePlateService';
import { getMfaEmails, resetMfa } from '@/app/services/mfaService';
import { BlurSurface } from '@/components/fluid/BlurSurface';
import { FluidPressable } from '@/components/fluid/FluidPressable';
import { Header } from '@/components/header';
import { Spacing, Typography } from '@/constants/theme';
import { type AppTheme, useAppTheme, useThemedStyles } from '@/hooks/use-app-theme';
import { uiStyles } from '@/constants/ui-styles';
import { useTranslation } from '@/hooks/use-translation';
import { showAlert, showConfirm, showToast } from '@/lib/alert';
import { functionErrorMessage, WEAK_PASSWORD } from '@/lib/functionError';
import { supabase } from '@/lib/supabase';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useEffect, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  Modal,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { PasswordInput } from '@/components/PasswordInput';
import { MIN_PASSWORD_LENGTH } from '@/lib/passwordPolicy';

export default function EditDriverScreen() {
  const styles = useThemedStyles(createStyles);
  const { c, scheme } = useAppTheme();
  const router = useRouter();
  const { t } = useTranslation();
  const params = useLocalSearchParams<{
    id: string;
    username?: string;
    licensePlate?: string;
  }>();
  const driverId = params.id;

  const [username, setUsername] = useState(params.username ?? '');
  const [licensePlate, setLicensePlate] = useState(params.licensePlate ?? '');
  const [newPassword, setNewPassword] = useState('');
  const [vehicles, setVehicles] = useState<Vehicle[]>([]);
  const [isPlatePickerOpen, setIsPlatePickerOpen] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);
  // Bestätigte E-Mail (Anmeldung mit Code). undefined = noch nicht geladen
  // oder nicht ermittelbar, dann fehlt der Abschnitt.
  const [mfaEmail, setMfaEmail] = useState<string | null | undefined>(undefined);
  const [isResettingMfa, setIsResettingMfa] = useState(false);

  useEffect(() => {
    // Fehlschlag heißt hier nur: keine Auswahl. Benutzername und Passwort
    // lassen sich trotzdem ändern.
    getActiveVehicles()
      .then(setVehicles)
      .catch(() => setVehicles([]));
  }, []);

  useEffect(() => {
    getMfaEmails()
      .then((emails) => setMfaEmail(emails.get(driverId) ?? null))
      .catch(() => setMfaEmail(undefined));
  }, [driverId]);

  const selectedVehicle = vehicles.find((vehicle) => vehicle.plate === licensePlate);

  const handleSave = async () => {
    const trimmedUsername = username.trim();
    const trimmedPlate = licensePlate.trim();
    // Ein geleertes Kennzeichen ist eine echte Änderung (Fahrer hat keinen
    // festen LKW mehr), deshalb zählt hier der Vergleich mit dem Wert, mit
    // dem der Screen geöffnet wurde — nicht, ob das Feld gefüllt ist.
    const plateChanged = trimmedPlate !== (params.licensePlate ?? '');

    if (!trimmedUsername && !newPassword.trim() && !plateChanged) {
      showAlert(t('common', 'error'), t('editDriver', 'alertNoChanges'));
      return;
    }

    if (newPassword.trim() && newPassword.trim().length < MIN_PASSWORD_LENGTH) {
      showAlert(t('common', 'error'), t('editDriver', 'alertPasswordTooShort'));
      return;
    }

    setIsSaving(true);
    try {
      const { data, error } = await supabase.functions.invoke('update-driver', {
        body: {
          userId: driverId,
          ...(trimmedUsername ? { username: trimmedUsername } : {}),
          ...(newPassword.trim() ? { password: newPassword.trim() } : {}),
          ...(plateChanged ? { licensePlate: trimmedPlate } : {}),
        },
      });

      const failure = await functionErrorMessage(data, error);
      if (failure) throw new Error(failure);

      showToast(`${trimmedUsername || t('common', 'unknown')} ${t('editDriver', 'alertSaved')}`);
      router.back();
    } catch (error) {
      const message = error instanceof Error ? error.message : undefined;
      showAlert(
        t('common', 'error'),
        message === WEAK_PASSWORD
          ? t('common', 'weakPassword')
          : message || t('editDriver', 'alertSaveFailed')
      );
    } finally {
      setIsSaving(false);
    }
  };

  const handleMfaReset = () => {
    showConfirm(
      t('mfa', 'resetTitle'),
      t('mfa', 'resetMessage').replace('{username}', params.username || t('common', 'unknown')),
      async () => {
        setIsResettingMfa(true);
        try {
          await resetMfa(driverId);
          setMfaEmail(null);
          showToast(t('mfa', 'resetDone'));
        } catch {
          showAlert(t('common', 'error'), t('mfa', 'resetFailed'));
        } finally {
          setIsResettingMfa(false);
        }
      },
      { destructive: true, confirmText: t('mfa', 'resetConfirm') }
    );
  };

  const handleDelete = () => {
    const label = params.username || t('common', 'unknown');

    showConfirm(
      t('editDriver', 'deleteConfirmTitle'),
      `"${label}" ${t('editDriver', 'deleteConfirmMessage')}`,
      async () => {
        setIsDeleting(true);
        try {
          const { data, error } = await supabase.functions.invoke('delete-driver', {
            body: { userId: driverId },
          });

          if (error || data?.error) {
            // Bei einem Fehlerstatus steht die Begründung im Antwort-Body,
            // error.message sagt nur "non-2xx status code".
            const body = await error?.context?.json?.().catch(() => null);
            throw new Error(body?.error ?? data?.error ?? error?.message ?? 'Unknown error');
          }

          showToast(`"${label}" ${t('editDriver', 'alertDeleted')}`);
          router.back();
        } catch (error) {
          const message = error instanceof Error ? error.message : undefined;
          showAlert(t('common', 'error'), message || t('editDriver', 'alertDeleteFailed'));
        } finally {
          setIsDeleting(false);
        }
      },
      {
        confirmText: t('editDriver', 'deleteConfirmConfirm'),
        cancelText: t('editDriver', 'deleteConfirmCancel'),
        destructive: true,
      }
    );
  };

  return (
    <View style={styles.container}>
      <Header title={t('editDriver', 'headerSubtitle')} back code="CH" />

      <ScrollView style={styles.content} contentContainerStyle={styles.contentInner}>
        <View style={styles.card}>
          <Text style={styles.sectionTitle}>{t('editDriver', 'title')}</Text>

          <Text style={styles.label}>{t('editDriver', 'usernameLabel')}</Text>
          <TextInput
            placeholderTextColor={c.placeholder}
            keyboardAppearance={scheme}
            style={styles.input}
            value={username}
            onChangeText={setUsername}
            editable={!isSaving}
            autoCapitalize="none"
          />

          <Text style={styles.label}>{t('editDriver', 'vehicleLabel')}</Text>
          {/* Reines Auswahlfeld: Zugeteilt wird ein LKW aus der Flotte, und
              den legt der Chef in der LKW-Verwaltung an — dort gehören
              Marke und Baujahr dazu. Ein hier frei getipptes Kennzeichen
              erzeugte dagegen einen LKW ohne jede Fahrzeugangabe. */}
          <FluidPressable
            style={styles.selectField}
            onPress={() => setIsPlatePickerOpen(true)}
            disabled={isSaving}
          >
            <Text style={licensePlate ? styles.selectValue : styles.selectPlaceholder}>
              {selectedVehicle
                ? formatVehicle(selectedVehicle)
                : licensePlate || t('editDriver', 'vehiclePlaceholder')}
            </Text>
            <Text style={styles.comboChevron}>▾</Text>
          </FluidPressable>

          <Text style={styles.label}>{t('editDriver', 'newPasswordLabel')}</Text>
          <PasswordInput
            placeholderTextColor={c.placeholder}
            keyboardAppearance={scheme}
            style={styles.input}
            placeholder={t('editDriver', 'newPasswordPlaceholder')}
            value={newPassword}
            onChangeText={setNewPassword}
            editable={!isSaving}
            autoCapitalize="none"
          />

          <FluidPressable
            style={[styles.saveButton, (isSaving || isDeleting) && styles.buttonDisabled]}
            onPress={handleSave}
            disabled={isSaving || isDeleting}
          >
            {isSaving ? (
              <ActivityIndicator color="white" />
            ) : (
              <Text style={styles.saveButtonText}>{t('editDriver', 'saveButton')}</Text>
            )}
          </FluidPressable>
        </View>

        {mfaEmail !== undefined && (
          <View style={styles.card}>
            <Text style={styles.sectionTitle}>{t('mfa', 'title')}</Text>
            <Text style={styles.label}>{t('mfa', 'emailLabel')}</Text>
            <Text style={styles.mfaEmail}>{mfaEmail ?? t('mfa', 'emailNone')}</Text>
            {mfaEmail !== null && (
              <FluidPressable
                style={[styles.mfaResetButton, isResettingMfa && styles.buttonDisabled]}
                onPress={handleMfaReset}
                disabled={isResettingMfa}
              >
                {isResettingMfa ? (
                  <ActivityIndicator color={c.tint} />
                ) : (
                  <Text style={styles.deleteButtonText}>{t('mfa', 'resetButton')}</Text>
                )}
              </FluidPressable>
            )}
          </View>
        )}

        <FluidPressable
          style={[styles.deleteButton, (isSaving || isDeleting) && styles.buttonDisabled]}
          onPress={handleDelete}
          disabled={isSaving || isDeleting}
        >
          {isDeleting ? (
            <ActivityIndicator color={c.tint} />
          ) : (
            <Text style={styles.deleteButtonText}>{t('editDriver', 'deleteButton')}</Text>
          )}
        </FluidPressable>
      </ScrollView>

      <Modal
        visible={isPlatePickerOpen}
        transparent
        animationType="slide"
        onRequestClose={() => setIsPlatePickerOpen(false)}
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
              <Text style={styles.modalTitle}>{t('editDriver', 'vehicleLabel')}</Text>
              <FluidPressable onPress={() => setIsPlatePickerOpen(false)}>
                <MaterialIcons name="close" style={styles.closeButton} />
              </FluidPressable>
            </View>
            {vehicles.length === 0 ? (
              <Text style={styles.emptyPickerText}>
                {t('editDriver', 'noVehiclesYet')}
              </Text>
            ) : (
              <FlatList
                data={vehicles}
                keyExtractor={(item) => item.id}
                ListHeaderComponent={
                  // Zuteilung wieder aufheben: Ohne diesen Eintrag ließe
                  // sich ein einmal zugeteilter LKW nie mehr entfernen.
                  <FluidPressable
                    style={styles.pickerOption}
                    onPress={() => {
                      setLicensePlate('');
                      setIsPlatePickerOpen(false);
                    }}
                  >
                    <Text style={styles.pickerOptionMuted}>
                      {t('editDriver', 'vehicleNone')}
                    </Text>
                  </FluidPressable>
                }
                renderItem={({ item }) => (
                  <FluidPressable
                    style={styles.pickerOption}
                    onPress={() => {
                      setLicensePlate(item.plate);
                      setIsPlatePickerOpen(false);
                    }}
                  >
                    <Text style={styles.pickerOptionText}>{formatVehicle(item)}</Text>
                  </FluidPressable>
                )}
              />
            )}
          </View>
        </View>
      </Modal>
    </View>
  );
}

const createStyles = (theme: AppTheme) => {
  const { c } = theme;
  const u = uiStyles(theme);
  return StyleSheet.create({
    container: u.screen,
    content: {
      flex: 1,
    },
    contentInner: u.narrowColumn,
    card: u.card,
    input: {
      ...u.input,
      backgroundColor: c.surfaceSecondary,
      borderColor: 'transparent',
      marginBottom: Spacing.sm,
    },
    selectField: {
      ...u.field,
      backgroundColor: c.surfaceSecondary,
      borderColor: 'transparent',
      marginBottom: Spacing.sm,
    },
    selectValue: {
      ...u.fieldValue,
      flex: 1,
    },
    selectPlaceholder: {
      ...u.fieldPlaceholder,
      flex: 1,
    },
    comboChevron: u.chevron,
    modalOverlay: u.modalOverlay,
    modalContent: u.modalSheet,
    modalHeader: u.modalHeader,
    modalTitle: u.modalTitle,
    closeButton: u.closeButton,
    emptyPickerText: {
      ...u.emptyStateSubtext,
      paddingVertical: Spacing.lg,
    },
    pickerOption: u.option,
    pickerOptionText: u.optionText,
    pickerOptionMuted: {
      ...u.optionText,
      color: c.textSecondary,
      fontStyle: 'italic',
    },
    buttonDisabled: u.disabled,
    sectionTitle: {
      ...Typography.title3,
      marginBottom: Spacing.md,
      color: c.text,
    },
    label: {
      ...Typography.caption1,
      fontWeight: '600',
      color: c.textSecondary,
      textTransform: 'uppercase',
      letterSpacing: 0.4,
      marginBottom: Spacing.xs - 2,
    },
    saveButton: {
      ...u.primaryButton,
      marginTop: Spacing.xs,
    },
    saveButtonText: u.primaryButtonText,
    mfaEmail: {
      ...Typography.body,
      color: c.text,
    },
    mfaResetButton: {
      ...u.tintedButton,
      marginTop: Spacing.sm,
    },
    deleteButton: {
      ...u.tintedButton,
      marginTop: Spacing.md,
    },
    deleteButtonText: u.tintedButtonText,
  });
};
