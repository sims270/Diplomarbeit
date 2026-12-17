import { Spacing, Typography } from '@/constants/theme';
import { type AppTheme, useThemedStyles } from '@/hooks/use-app-theme';
import { useTranslation } from '@/hooks/use-translation';
import { StyleSheet, Text } from 'react-native';

/**
 * Zwischenüberschrift in der Auswahl der Entladestellen: über den
 * Vorschlägen "Schon mit <Ladefirma> gefahren", über dem Rest "Alle
 * Entladestellen". Ohne Vorschläge bleibt sie weg, dann ist es eine
 * einfache Liste wie bisher. Bei den anderen Auswahllisten hat kein Eintrag
 * suggested gesetzt, dort erscheint also nie etwas.
 */
export function UnloadingSiteHeader({
  items,
  index,
  loadingCompany,
}: {
  items: { suggested?: boolean }[];
  index: number;
  loadingCompany: string;
}) {
  const styles = useThemedStyles(createStyles);
  const { t } = useTranslation();

  if (!items[0]?.suggested) return null;

  const item = items[index];
  if (index === 0) {
    return (
      <Text style={styles.header}>
        {t('unloadingSites', 'suggestedHeader').replace('{company}', loadingCompany.trim())}
      </Text>
    );
  }
  if (!item.suggested && items[index - 1]?.suggested) {
    return <Text style={styles.header}>{t('unloadingSites', 'allHeader')}</Text>;
  }
  return null;
}

const createStyles = ({ c }: AppTheme) =>
  StyleSheet.create({
    header: {
      ...Typography.footnote,
      fontWeight: '600',
      color: c.textSecondary,
      textTransform: 'uppercase',
      paddingTop: Spacing.md,
      paddingBottom: Spacing.xs,
    },
  });
