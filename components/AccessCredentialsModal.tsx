import MaterialIcons from '@expo/vector-icons/MaterialIcons';
import { BlurSurface } from '@/components/fluid/BlurSurface';
import { FluidPressable } from '@/components/fluid/FluidPressable';
import { Radius, Spacing, Typography } from '@/constants/theme';
import { uiStyles } from '@/constants/ui-styles';
import { type AppTheme, useThemedStyles } from '@/hooks/use-app-theme';
import { useTranslation } from '@/hooks/use-translation';
import { showAlert } from '@/lib/alert';
import { isoToGerman, timestampToGerman } from '@/lib/dateFormat';
import { loginUrl, openEmailDraft } from '@/lib/credentialsEmail';
import { Modal, Platform, Share, StyleSheet, Text, View } from 'react-native';

export interface AccessCredentials {
  username: string;
  password: string;
  expiresOn: string;
  /** Bis wann das Einmalpasswort gilt; null = ohne Frist. */
  oneTimeExpiresAt: string | null;
}

interface AccessCredentialsModalProps {
  /** null = geschlossen */
  credentials: AccessCredentials | null;
  onClose: () => void;
}

/**
 * Zeigt Benutzername und Einmalpasswort eines Fremdfahrer-Zugangs zum
 * Weitergeben — direkt nach dem Anlegen und nach "Neues Passwort".
 */
export function AccessCredentialsModal({ credentials, onClose }: AccessCredentialsModalProps) {
  const styles = useThemedStyles(createStyles);
  const { t } = useTranslation();

  // Mit Adresse der Anmeldeseite: Ohne sie weiß der fremde Fahrer nicht,
  // wo er die Daten eingeben soll.
  const buildMessage = (creds: AccessCredentials) =>
    [
      t('externalAccess', 'shareMessage')
        .replace('{username}', creds.username)
        .replace('{password}', creds.password)
        .replace('{expiresOn}', isoToGerman(creds.expiresOn)),
      creds.oneTimeExpiresAt
        ? t('externalAccess', 'shareOneTimeHint').replace(
            '{until}',
            timestampToGerman(creds.oneTimeExpiresAt)
          )
        : t('externalAccess', 'shareOneTimeHintNoLimit'),
      `${t('externalAccess', 'shareOrderLogin')} ${loginUrl()}`,
    ].join('\n');

  // Neue Mail in Outlook, siehe lib/credentialsEmail.ts.
  const handleEmail = async () => {
    if (!credentials) return;
    const opened = await openEmailDraft(
      t('externalAccess', 'emailSubject'),
      buildMessage(credentials)
    );
    if (!opened) showAlert(t('externalAccess', 'emailUnavailable'));
  };

  const handleShare = async () => {
    if (!credentials) return;
    const message = buildMessage(credentials);

    try {
      await Share.share({ message });
    } catch {
      // Im Desktop-Browser gibt es oft kein Teilen-Menü. Dann wenigstens in
      // die Zwischenablage, zum Einfügen in Mail oder WhatsApp Web.
      if (Platform.OS === 'web' && typeof navigator !== 'undefined' && navigator.clipboard) {
        try {
          await navigator.clipboard.writeText(message);
          showAlert(t('externalAccess', 'copied'));
        } catch {
          // Der Text steht markierbar im Dialog.
        }
      }
    }
  };

  return (
    <Modal visible={credentials !== null} transparent animationType="slide" onRequestClose={onClose}>
      <View style={styles.overlay}>
        <BlurSurface
          intensity={30}
          tint="dark"
          fallbackColor="rgba(0,0,0,0.6)"
          style={StyleSheet.absoluteFillObject}
        />
        <View style={styles.sheet}>
          <View style={styles.header}>
            <Text style={styles.title}>{t('externalAccess', 'credentialsTitle')}</Text>
            <FluidPressable onPress={onClose}>
              <MaterialIcons name="close" style={styles.closeButton} />
            </FluidPressable>
          </View>

          {credentials ? (
            <>
              <View style={styles.row}>
                <Text style={styles.label}>{t('externalAccess', 'usernameLabel')}</Text>
                <Text style={styles.value} selectable>
                  {credentials.username}
                </Text>
              </View>
              <View style={styles.row}>
                <Text style={styles.label}>{t('externalAccess', 'passwordLabel')}</Text>
                <Text style={[styles.value, styles.password]} selectable>
                  {credentials.password}
                </Text>
                {credentials.oneTimeExpiresAt ? (
                  <Text style={styles.passwordExpiry}>
                    {t('externalAccess', 'validUntil')}{' '}
                    {timestampToGerman(credentials.oneTimeExpiresAt)}
                  </Text>
                ) : null}
              </View>
              <View style={styles.row}>
                <Text style={styles.label}>{t('externalAccess', 'expiresLabel')}</Text>
                <Text style={styles.value}>{isoToGerman(credentials.expiresOn)}</Text>
              </View>
            </>
          ) : null}

          <Text style={styles.hint}>{t('externalAccess', 'credentialsHint')}</Text>

          <View style={styles.buttonRow}>
            <FluidPressable style={styles.shareButton} onPress={handleEmail}>
              <MaterialIcons name="email" size={18} style={styles.shareButtonText} />
              <Text style={styles.shareButtonText}>{t('externalAccess', 'emailButton')}</Text>
            </FluidPressable>
            <FluidPressable style={styles.shareButton} onPress={handleShare}>
              <Text style={styles.shareButtonText}>{t('externalAccess', 'shareButton')}</Text>
            </FluidPressable>
            <FluidPressable style={styles.doneButton} onPress={onClose}>
              <Text style={styles.doneButtonText}>{t('externalAccess', 'doneButton')}</Text>
            </FluidPressable>
          </View>
        </View>
      </View>
    </Modal>
  );
}

const createStyles = (theme: AppTheme) => {
  const { c } = theme;
  const u = uiStyles(theme);
  return StyleSheet.create({
    overlay: u.modalOverlay,
    sheet: u.modalSheet,
    header: u.modalHeader,
    title: u.modalTitle,
    closeButton: u.closeButton,
    row: {
      paddingVertical: Spacing.sm,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: c.separator,
    },
    label: {
      ...Typography.caption1,
      fontWeight: '600',
      color: c.textSecondary,
      textTransform: 'uppercase',
      letterSpacing: 0.4,
      marginBottom: 2,
    },
    value: {
      ...Typography.title3,
      color: c.text,
    },
    // Zum Abtippen: gleich breite Zeichen, etwas Luft dazwischen.
    password: {
      fontFamily: Platform.select({ ios: 'Menlo', android: 'monospace', default: 'monospace' }),
      letterSpacing: 1.5,
      backgroundColor: c.surfaceSecondary,
      borderRadius: Radius.sm,
      paddingHorizontal: Spacing.xs,
      alignSelf: 'flex-start',
      overflow: 'hidden',
    },
    passwordExpiry: {
      ...Typography.subhead,
      color: c.textSecondary,
      marginTop: Spacing.xxs,
    },
    hint: {
      ...u.hint,
      marginTop: Spacing.md,
    },
    // Drei Buttons: am Handy darf "Fertig" in die nächste Zeile rutschen.
    buttonRow: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      gap: Spacing.xs,
      marginTop: Spacing.lg,
    },
    shareButton: {
      ...u.secondaryButton,
      flexDirection: 'row',
      gap: Spacing.xs,
      flexGrow: 1,
      flexBasis: 120,
    },
    shareButtonText: u.secondaryButtonText,
    doneButton: {
      ...u.primaryButton,
      flexGrow: 1,
      flexBasis: 120,
    },
    doneButtonText: u.primaryButtonText,
  });
};
