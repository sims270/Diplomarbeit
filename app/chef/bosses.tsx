import { useAuth } from '@/app/context/AuthContext';
import {
  CANNOT_DELETE_LAST_BOSS,
  CANNOT_DELETE_SELF,
  CANNOT_RESET_SELF,
  createBoss,
  deleteBoss,
  getBosses,
  resetBossPassword,
  type Boss,
} from '@/app/services/bossService';
import { getMfaEmails, resetMfa } from '@/app/services/mfaService';
import MaterialIcons from '@expo/vector-icons/MaterialIcons';
import { BlurSurface } from '@/components/fluid/BlurSurface';
import { FluidPressable } from '@/components/fluid/FluidPressable';
import { Header } from '@/components/header';
import { Radius, Spacing, Typography } from '@/constants/theme';
import { uiStyles } from '@/constants/ui-styles';
import { type AppTheme, useAppTheme, useThemedStyles } from '@/hooks/use-app-theme';
import { useTranslation } from '@/hooks/use-translation';
import { WEAK_PASSWORD } from '@/lib/functionError';
import { showAlert, showConfirm, showToast } from '@/lib/alert';
import { isoToGerman } from '@/lib/dateFormat';
import { useFocusEffect, useRouter } from 'expo-router';
import { useCallback, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  Modal,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { PasswordInput } from '@/components/PasswordInput';
import { MIN_PASSWORD_LENGTH } from '@/lib/passwordPolicy';

/**
 * Chef-Konten anlegen und entfernen. Ein Chef-Konto sieht und darf alles —
 * deshalb eine eigene Seite mit Warnhinweis statt einer Rollenauswahl in
 * der Fahrerverwaltung, wo man sich leicht vergreift.
 */
export default function ChefBossesScreen() {
  const styles = useThemedStyles(createStyles);
  const { c, scheme } = useAppTheme();
  const router = useRouter();
  const { t } = useTranslation();
  const { isOfflineMode } = useAuth();

  const [bosses, setBosses] = useState<Boss[]>([]);
  // Bestätigte E-Mail je Konto (Anmeldung mit Code).
  const [mfaEmails, setMfaEmails] = useState<Map<string, string>>(new Map());
  const [isLoading, setIsLoading] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [loadError, setLoadError] = useState(false);

  const [username, setUsername] = useState('');
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);

  // "Passwort ändern" bei einem anderen Chef: für wen, mit welchem Passwort.
  const [resetFor, setResetFor] = useState<Boss | null>(null);
  const [resetPassword, setResetPassword] = useState('');

  const load = useCallback(async () => {
    setLoadError(false);

    // Im Offline-Modus gibt es kein JWT, das die Edge Function akzeptieren
    // könnte — der Aufruf würde zwangsläufig scheitern.
    if (isOfflineMode) {
      setBosses([]);
      setIsLoading(false);
      setIsRefreshing(false);
      return;
    }

    try {
      const [list, emails] = await Promise.all([
        getBosses(),
        // Nur eine Zusatzangabe: Ohne sie bleibt die Liste trotzdem benutzbar.
        getMfaEmails().catch(() => new Map<string, string>()),
      ]);
      setBosses(list);
      setMfaEmails(emails);
    } catch {
      setLoadError(true);
    } finally {
      setIsLoading(false);
      setIsRefreshing(false);
    }
  }, [isOfflineMode]);

  useFocusEffect(
    useCallback(() => {
      setIsLoading(true);
      load();
    }, [load])
  );

  const handleRefresh = () => {
    setIsRefreshing(true);
    load();
  };

  const handleCreate = async () => {
    if (!username.trim() || !password.trim()) {
      showAlert(t('common', 'error'), t('chefBosses', 'fillFields'));
      return;
    }
    if (password.trim().length < MIN_PASSWORD_LENGTH) {
      showAlert(t('common', 'error'), t('chefBosses', 'passwordTooShort'));
      return;
    }

    setBusy(true);
    try {
      await createBoss(username, password.trim(), name);
      setUsername('');
      setName('');
      setPassword('');
      showToast(t('chefBosses', 'created'));
      load();
    } catch (error) {
      const message = error instanceof Error ? error.message : undefined;
      showAlert(
        t('common', 'error'),
        message === WEAK_PASSWORD ? t('common', 'weakPassword') : message
      );
    } finally {
      setBusy(false);
    }
  };

  const openReset = (boss: Boss) => {
    setResetPassword('');
    setResetFor(boss);
  };

  const handleReset = async () => {
    if (!resetFor) return;
    if (resetPassword.trim().length < MIN_PASSWORD_LENGTH) {
      showAlert(t('common', 'error'), t('chefBosses', 'passwordTooShort'));
      return;
    }

    setBusy(true);
    try {
      await resetBossPassword(resetFor.id, resetPassword);
      showToast(t('chefBosses', 'resetPasswordDone').replace('{username}', resetFor.username));
      setResetFor(null);
      setResetPassword('');
    } catch (error) {
      const message = error instanceof Error ? error.message : undefined;
      showAlert(
        t('common', 'error'),
        message === WEAK_PASSWORD
          ? t('common', 'weakPassword')
          : message === CANNOT_RESET_SELF
            ? t('chefBosses', 'cannotResetSelf')
            : message
      );
    } finally {
      setBusy(false);
    }
  };

  const handleMfaReset = (boss: Boss) => {
    showConfirm(
      t('mfa', 'resetTitle'),
      t('mfa', 'resetMessage').replace('{username}', boss.username),
      async () => {
        setBusy(true);
        try {
          await resetMfa(boss.id);
          load();
          showToast(t('mfa', 'resetDone'));
        } catch {
          showAlert(t('common', 'error'), t('mfa', 'resetFailed'));
        } finally {
          setBusy(false);
        }
      },
      { destructive: true, confirmText: t('mfa', 'resetConfirm') }
    );
  };

  const handleDelete = (boss: Boss) => {
    showConfirm(
      t('chefBosses', 'deleteTitle'),
      t('chefBosses', 'deleteMessage').replace('{username}', boss.username),
      async () => {
        setBusy(true);
        try {
          await deleteBoss(boss.id);
          load();
        } catch (error) {
          const message = error instanceof Error ? error.message : '';
          showAlert(
            t('common', 'error'),
            message === CANNOT_DELETE_SELF
              ? t('chefBosses', 'cannotDeleteSelf')
              : message === CANNOT_DELETE_LAST_BOSS
                ? t('chefBosses', 'cannotDeleteLast')
                : message || undefined
          );
        } finally {
          setBusy(false);
        }
      },
      { destructive: true, confirmText: t('chefBosses', 'deleteButton') }
    );
  };

  return (
    <View style={styles.container}>
      <Header title={t('chefBosses', 'headerSubtitle')} back
        onBack={() => (router.canGoBack() ? router.back() : router.replace('/chef/profile'))}
        code="CH"
      />

      <ScrollView
        style={styles.content}
        contentContainerStyle={styles.contentInner}
        refreshControl={<RefreshControl refreshing={isRefreshing} onRefresh={handleRefresh} />}
      >
        {/* Was ein zweites Chef-Konto bedeutet, bevor man eines anlegt. */}
        <View style={styles.warning}>
          <Text style={styles.warningTitle}>{t('chefBosses', 'warningTitle')}</Text>
          <Text style={styles.warningText}>{t('chefBosses', 'warningText')}</Text>
        </View>

        <Text style={styles.sectionTitle}>
          {t('chefBosses', 'listTitle')} ({bosses.length})
        </Text>

        {isOfflineMode ? (
          <Text style={styles.errorText}>{t('common', 'offlineModeHint')}</Text>
        ) : isLoading ? (
          <ActivityIndicator style={styles.loading} color={c.tint} />
        ) : loadError ? (
          <Text style={styles.errorText}>{t('chefBosses', 'loadFailed')}</Text>
        ) : (
          <FlatList
            scrollEnabled={false}
            data={bosses}
            keyExtractor={(item) => item.id}
            renderItem={({ item }) => (
              <View style={styles.bossCard}>
                <View style={styles.bossInfo}>
                  <View style={styles.bossTitleRow}>
                    <Text style={styles.bossUsername}>{item.username}</Text>
                    {item.isSelf && (
                      <View style={styles.selfBadge}>
                        <Text style={styles.selfBadgeText}>{t('chefBosses', 'selfBadge')}</Text>
                      </View>
                    )}
                  </View>
                  {!!item.name && <Text style={styles.bossName}>{item.name}</Text>}
                  <Text style={styles.bossMeta}>
                    {t('chefBosses', 'createdAt')} {isoToGerman(item.createdAt.slice(0, 10))}
                  </Text>
                  <Text style={styles.bossMeta}>
                    {t('mfa', 'emailLabel')}: {mfaEmails.get(item.id) ?? t('mfa', 'emailNone')}
                  </Text>
                </View>

                {/* Das eigene Konto lässt sich hier nicht löschen — sonst
                    säße man mit laufender Sitzung ohne Zugang da. Die Edge
                    Function lehnt es zusätzlich ab. */}
                {!item.isSelf && (
                  <View style={styles.bossActions}>
                    {/* Das eigene Passwort ändert man unter Profil → Konto,
                        mit dem aktuellen Passwort. */}
                    <FluidPressable
                      style={[styles.secondaryButton, busy && styles.buttonDisabled]}
                      onPress={() => openReset(item)}
                      disabled={busy}
                    >
                      <Text style={styles.secondaryButtonText}>
                        {t('chefBosses', 'resetPasswordButton')}
                      </Text>
                    </FluidPressable>
                    {mfaEmails.has(item.id) && (
                      <FluidPressable
                        style={[styles.secondaryButton, busy && styles.buttonDisabled]}
                        onPress={() => handleMfaReset(item)}
                        disabled={busy}
                      >
                        <Text style={styles.secondaryButtonText}>{t('mfa', 'resetButton')}</Text>
                      </FluidPressable>
                    )}
                    <FluidPressable
                      style={[styles.deleteButton, busy && styles.buttonDisabled]}
                      onPress={() => handleDelete(item)}
                      disabled={busy}
                    >
                      <Text style={styles.deleteButtonText}>{t('chefBosses', 'deleteButton')}</Text>
                    </FluidPressable>
                  </View>
                )}
              </View>
            )}
          />
        )}

        {!isOfflineMode && (
          <View style={styles.card}>
            <Text style={styles.cardTitle}>{t('chefBosses', 'addTitle')}</Text>

            <Text style={styles.fieldLabel}>{t('chefBosses', 'usernameLabel')}</Text>
            <TextInput
              placeholderTextColor={c.placeholder}
              keyboardAppearance={scheme}
              style={styles.input}
              placeholder={t('chefBosses', 'usernamePlaceholder')}
              value={username}
              onChangeText={setUsername}
              autoCapitalize="none"
              editable={!busy}
            />

            <Text style={styles.fieldLabel}>{t('chefBosses', 'nameLabel')}</Text>
            <TextInput
              placeholderTextColor={c.placeholder}
              keyboardAppearance={scheme}
              style={styles.input}
              placeholder={t('chefBosses', 'namePlaceholder')}
              value={name}
              onChangeText={setName}
              editable={!busy}
            />

            <Text style={styles.fieldLabel}>{t('chefBosses', 'passwordLabel')}</Text>
            <PasswordInput
              placeholderTextColor={c.placeholder}
              keyboardAppearance={scheme}
              style={styles.input}
              placeholder={t('chefBosses', 'passwordPlaceholder')}
              value={password}
              onChangeText={setPassword}
              autoCapitalize="none"
              editable={!busy}
            />

            <FluidPressable
              style={[styles.createButton, busy && styles.buttonDisabled]}
              onPress={handleCreate}
              disabled={busy}
            >
              {busy ? (
                <ActivityIndicator color="white" />
              ) : (
                <Text style={styles.createButtonText}>{t('chefBosses', 'createButton')}</Text>
              )}
            </FluidPressable>
          </View>
        )}
      </ScrollView>

      <Modal
        visible={resetFor !== null}
        transparent
        animationType="slide"
        onRequestClose={() => !busy && setResetFor(null)}
      >
        <View style={styles.modalOverlay}>
          <BlurSurface
            intensity={30}
            tint="dark"
            fallbackColor="rgba(0,0,0,0.6)"
            style={StyleSheet.absoluteFillObject}
          />
          <View style={styles.modalSheet}>
            <View style={styles.modalHeader}>
              <Text style={styles.modalTitle}>
                {t('chefBosses', 'resetPasswordTitle').replace(
                  '{username}',
                  resetFor?.username ?? ''
                )}
              </Text>
              <FluidPressable onPress={() => setResetFor(null)} disabled={busy}>
                <MaterialIcons name="close" style={styles.closeButton} />
              </FluidPressable>
            </View>
            <Text style={styles.modalHint}>{t('chefBosses', 'resetPasswordHint')}</Text>
            <Text style={styles.fieldLabel}>{t('chefBosses', 'passwordLabel')}</Text>
            <PasswordInput
              placeholderTextColor={c.placeholder}
              keyboardAppearance={scheme}
              style={styles.input}
              placeholder={t('chefBosses', 'passwordPlaceholder')}
              value={resetPassword}
              onChangeText={setResetPassword}
              autoCapitalize="none"
              autoComplete="new-password"
              editable={!busy}
            />
            <FluidPressable
              style={[styles.createButton, busy && styles.buttonDisabled]}
              onPress={handleReset}
              disabled={busy}
            >
              {busy ? (
                <ActivityIndicator color="white" />
              ) : (
                <Text style={styles.createButtonText}>{t('chefBosses', 'resetPasswordSave')}</Text>
              )}
            </FluidPressable>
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
    contentInner: u.formColumn,
    warning: {
      backgroundColor: c.tintSoft,
      borderRadius: Radius.md,
      padding: Spacing.md,
      marginBottom: Spacing.lg,
    },
    warningTitle: {
      ...Typography.headline,
      color: c.tint,
      marginBottom: Spacing.xxs,
    },
    warningText: {
      ...Typography.subhead,
      color: c.text,
    },
    sectionTitle: {
      ...Typography.title3,
      color: c.text,
      marginBottom: Spacing.sm,
    },
    loading: {
      marginVertical: Spacing.lg,
    },
    errorText: {
      ...Typography.subhead,
      color: c.textSecondary,
      marginBottom: Spacing.md,
    },
    bossCard: {
      ...u.card,
      flexDirection: 'row',
      alignItems: 'center',
      gap: Spacing.sm,
      marginBottom: Spacing.xs,
    },
    bossInfo: {
      flex: 1,
    },
    bossTitleRow: {
      flexDirection: 'row',
      alignItems: 'center',
      flexWrap: 'wrap',
      gap: Spacing.xs,
    },
    bossUsername: {
      ...Typography.headline,
      color: c.text,
    },
    selfBadge: {
      ...u.badge,
      backgroundColor: c.surfaceTertiary,
    },
    selfBadgeText: {
      ...u.badgeText,
      color: c.textSecondary,
    },
    bossName: {
      ...Typography.subhead,
      color: c.textSecondary,
      marginTop: 2,
    },
    bossMeta: {
      ...Typography.footnote,
      color: c.textTertiary,
      marginTop: 2,
    },
    bossActions: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      justifyContent: 'flex-end',
      gap: Spacing.xs,
    },
    secondaryButton: {
      ...u.tintedButton,
      minHeight: 44,
      paddingHorizontal: Spacing.md,
      backgroundColor: c.surfaceTertiary,
    },
    secondaryButtonText: {
      ...Typography.subhead,
      fontWeight: '600',
      color: c.text,
    },
    modalOverlay: u.modalOverlay,
    modalSheet: u.modalSheet,
    modalHeader: u.modalHeader,
    modalTitle: u.modalTitle,
    closeButton: u.closeButton,
    modalHint: {
      ...u.hint,
      marginTop: 0,
      marginBottom: Spacing.sm,
    },
    deleteButton: {
      ...u.tintedButton,
      minHeight: 44,
      paddingHorizontal: Spacing.md,
    },
    deleteButtonText: {
      ...u.tintedButtonText,
      ...Typography.subhead,
      fontWeight: '600',
    },
    card: {
      ...u.card,
      marginTop: Spacing.lg,
    },
    cardTitle: {
      ...Typography.title3,
      color: c.text,
      marginBottom: Spacing.xs,
    },
    fieldLabel: {
      ...Typography.caption1,
      fontWeight: '600',
      color: c.textSecondary,
      textTransform: 'uppercase',
      letterSpacing: 0.4,
      marginTop: Spacing.sm,
      marginBottom: Spacing.xs - 2,
    },
    input: {
      ...u.input,
      backgroundColor: c.surfaceSecondary,
      borderColor: 'transparent',
      marginBottom: Spacing.xs,
    },
    createButton: {
      ...u.primaryButton,
      marginTop: Spacing.sm,
    },
    createButtonText: u.primaryButtonText,
    buttonDisabled: u.disabled,
  });
};
