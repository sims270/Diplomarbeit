import type { ExternalAccess } from '@/app/services/externalDriverAccessService';
import { Spacing, Typography } from '@/constants/theme';
import { type AppTheme, useThemedStyles } from '@/hooks/use-app-theme';
import { useTranslation } from '@/hooks/use-translation';
import { timestampToGerman } from '@/lib/dateFormat';
import { StyleSheet, Text } from 'react-native';

/** Zeile für den Chef: gilt noch das Einmalpasswort oder schon ein eigenes? */
export function AccessPasswordStatus({ access }: { access: ExternalAccess }) {
  const styles = useThemedStyles(createStyles);
  const { t } = useTranslation();

  if (access.passwordState === 'oneTimeExpired') {
    return (
      <Text style={[styles.text, styles.expired]}>{t('externalAccess', 'passwordStateExpired')}</Text>
    );
  }

  const text =
    access.passwordState === 'own'
      ? t('externalAccess', 'passwordStateOwn')
      : access.oneTimeExpiresAt
        ? t('externalAccess', 'passwordStateOneTimeUntil').replace(
            '{until}',
            timestampToGerman(access.oneTimeExpiresAt)
          )
        : t('externalAccess', 'passwordStateOneTime');
  return <Text style={styles.text}>{text}</Text>;
}

const createStyles = ({ c }: AppTheme) =>
  StyleSheet.create({
    text: {
      ...Typography.subhead,
      color: c.textSecondary,
      marginTop: Spacing.xxs,
    },
    expired: {
      color: c.danger,
    },
  });
