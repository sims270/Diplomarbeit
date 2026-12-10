import React, { type ComponentProps, Fragment, useEffect, useRef, useState } from 'react';
import { Modal, Pressable, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import MaterialIcons from '@expo/vector-icons/MaterialIcons';
import { type Href, useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Layout, Radius, shadow, Spacing, Typography } from '@/constants/theme';
import { homeRouteFor, useAuth } from '@/app/context/AuthContext';
import { useTranslation } from '@/hooks/use-translation';
import { type AppTheme, useAppTheme, useThemedStyles } from '@/hooks/use-app-theme';
import { FluidPressable } from '@/components/fluid/FluidPressable';
import { refreshReminders, useReminders } from '@/hooks/use-reminders';

export interface HeaderProps {
  /** Startseiten: "TRANSLOG PRO". Unterseiten mit back: der Seitenname. */
  title: string;
  subtitle?: string;
  /**
   * Unterseite: "‹ Zurück" über dem Titel, statt eines eigenen Knopfs im
   * Inhalt. Ohne Verlauf (z. B. nach dem Neuladen im Browser) geht es zur
   * Startseite der Rolle.
   */
  back?: boolean;
  /** Eigenes Zurück-Verhalten, sonst router.back(). */
  onBack?: () => void;
  code?: string;
}

type IconName = ComponentProps<typeof MaterialIcons>['name'];

export function Header({ title, subtitle, code, back, onBack }: HeaderProps) {
  const router = useRouter();
  const { isAuthenticated, user, isOfflineMode } = useAuth();
  const { t } = useTranslation();
  const styles = useThemedStyles(createStyles);
  const { c, isTablet } = useAppTheme();
  const insets = useSafeAreaInsets();
  const { reminders, loaded: remindersLoaded } = useReminders();

  // Der Header sitzt auf jedem Chef-Screen. Geladen wird nur, wenn noch
  // nichts da ist — danach hält das Dashboard (bei jedem Öffnen) und die
  // Erinnerungsseite die Zahl aktuell.
  // Die Chef-Werkzeuge nur online: Ohne gültiges JWT erkennt weder die Edge
  // Function noch die RLS-Policy ihn als Chef, die Ansichten kämen leer zurück.
  const isBossOnline = user?.role === 'boss' && !isOfflineMode;
  useEffect(() => {
    if (isBossOnline && !remindersLoaded) {
      refreshReminders();
    }
  }, [isBossOnline, remindersLoaded]);

  const handleBack = () => {
    if (onBack) {
      onBack();
    } else if (router.canGoBack()) {
      router.back();
    } else {
      router.replace(user ? homeRouteFor(user.role) : '/');
    }
  };

  const handleCodePress = () => {
    try {
      if (user?.role === 'driver') {
        router.push('/driver/profile');
        return;
      }
      if (user?.role === 'boss') {
        router.push('/chef/profile');
        return;
      }

      // Fallback: try to infer route from current location (web) so reloads still work
      try {
        if (
          typeof window !== 'undefined' &&
          window.location &&
          window.location.pathname
        ) {
          const p = window.location.pathname.toLowerCase();
          if (p.startsWith('/driver')) {
            router.push('/driver/profile');
            return;
          }
          if (p.startsWith('/chef') || p.startsWith('/business')) {
            router.push('/chef/profile');
            return;
          }
        }
      } catch {
        // ignore
      }
    } catch {
      router.push('/logout');
    }
  };

  // Werkzeugleiste: Beim Chef nur die Glocke (ihre Zahl soll man sofort
  // sehen) und ⋮ für den Rest — fünf Symbole nebeneinander waren ohne
  // Beschriftung kaum zu erraten und am Handy zu eng. Alle anderen behalten
  // das Zahnrad. Echte Icons statt Emojis — die sehen auf jedem Gerät anders
  // aus und wirken verspielt.
  const isBoss = user?.role === 'boss';
  const toolbarItems: {
    icon: IconName;
    label: string;
    onPress: () => void;
    badge?: number;
  }[] = isBoss
    ? isBossOnline
      ? [
          {
            icon: reminders.length > 0 ? 'notifications-active' : 'notifications-none',
            label: t('reminders', 'title'),
            onPress: () => router.push('/chef/reminders'),
            badge: reminders.length,
          },
        ]
      : []
    : [
        {
          icon: 'settings',
          label: t('settings', 'title'),
          onPress: () => router.push('/settings'),
        },
      ];

  // Einträge im ⋮-Menü. Den Fuhrpark nur online, wie bisher die Symbole:
  // Offline kämen die Ansichten leer zurück (siehe isBossOnline).
  const menuItems: { icon: IconName; label: string; route: Href; separatorBefore?: boolean }[] = [
    ...(isBossOnline
      ? [
          { icon: 'group' as IconName, label: t('headerMenu', 'drivers'), route: '/chef/drivers' as Href },
          { icon: 'local-shipping' as IconName, label: t('headerMenu', 'trucks'), route: '/chef/vehicles' as Href },
          { icon: 'rv-hookup' as IconName, label: t('headerMenu', 'trailers'), route: '/chef/trailers' as Href },
          { icon: 'directions-car' as IconName, label: t('headerMenu', 'cars'), route: '/chef/cars' as Href },
          {
            icon: 'history' as IconName,
            label: t('headerMenu', 'auditLog'),
            route: '/chef/audit-log' as Href,
            separatorBefore: true,
          },
        ]
      : []),
    {
      icon: 'settings',
      label: t('settings', 'title'),
      route: '/settings',
      separatorBefore: isBossOnline,
    },
  ];

  const [isMenuOpen, setIsMenuOpen] = useState(false);
  // Position des Menüs: rechtsbündig direkt unter dem ⋮-Knopf.
  const [menuAnchor, setMenuAnchor] = useState<{ top: number; right: number } | null>(null);
  const menuButtonRef = useRef<View>(null);
  const { width: windowWidth } = useWindowDimensions();

  const openMenu = () => {
    const node = menuButtonRef.current;
    if (!node) {
      setMenuAnchor(null);
      setIsMenuOpen(true);
      return;
    }
    node.measureInWindow((x, y, width, height) => {
      setMenuAnchor({
        top: y + height + Spacing.xs,
        right: Math.max(Spacing.sm, windowWidth - (x + width)),
      });
      setIsMenuOpen(true);
    });
  };
  const closeMenu = () => setIsMenuOpen(false);
  const openMenuItem = (route: Href) => {
    setIsMenuOpen(false);
    router.push(route);
  };

  return (
    <View style={[styles.header, { paddingTop: insets.top + Spacing.sm }]}>
      <View style={styles.titleContainer}>
        {back && (
          <FluidPressable
            style={styles.backButton}
            onPress={handleBack}
            accessibilityRole="button"
            hitSlop={8}
          >
            <MaterialIcons name="chevron-left" size={22} color={c.tint} />
            <Text style={styles.backButtonText}>{t('common', 'back')}</Text>
          </FluidPressable>
        )}
        <Text style={styles.title} accessibilityRole="header">
          {title}
        </Text>
        {subtitle && !back && <Text style={styles.subtitle}>{subtitle}</Text>}
        {isOfflineMode && (
          <View style={styles.offlineBadge}>
            <Text style={styles.offlineBadgeText}>
              {t('common', 'offlineMode')}
            </Text>
          </View>
        )}
      </View>

      <View style={styles.actions}>
        <View style={styles.toolbar}>
          {toolbarItems.map((item) => (
            <FluidPressable
              key={item.icon}
              style={styles.iconButton}
              onPress={item.onPress}
              accessibilityRole="button"
              accessibilityLabel={
                item.badge ? `${item.label}: ${item.badge}` : item.label
              }
            >
              <MaterialIcons name={item.icon} size={22} color={c.icon} />
              {!!item.badge && (
                <View style={styles.countBadge} pointerEvents="none">
                  <Text style={styles.countBadgeText}>
                    {item.badge > 99 ? '99+' : item.badge}
                  </Text>
                </View>
              )}
            </FluidPressable>
          ))}
          {isBoss && (
            // Eigene View für measureInWindow: FluidPressable reicht keine ref durch.
            <View ref={menuButtonRef} collapsable={false}>
              <FluidPressable
                style={styles.iconButton}
                onPress={openMenu}
                accessibilityRole="button"
                accessibilityLabel={t('headerMenu', 'open')}
                accessibilityState={{ expanded: isMenuOpen }}
              >
                <MaterialIcons name="more-vert" size={22} color={c.icon} />
              </FluidPressable>
            </View>
          )}
        </View>

        {(code || isAuthenticated) && <View style={styles.divider} />}

        {/* Konto: Kürzel als Avatar führt zum Profil, daneben Abmelden. */}
        {code && (
          <FluidPressable
            style={styles.avatar}
            onPress={handleCodePress}
            accessibilityRole="button"
          >
            <Text style={styles.avatarText}>{code}</Text>
          </FluidPressable>
        )}
        {isAuthenticated && (
          <FluidPressable
            style={styles.logoutButton}
            onPress={() => router.push('/logout')}
            accessibilityRole="button"
            accessibilityLabel={t('common', 'logout')}
          >
            <MaterialIcons name="logout" size={18} color={c.textSecondary} />
            {/* Am Handy nur das Icon — dort zählt jeder Zentimeter. */}
            {isTablet && <Text style={styles.logoutButtonText}>{t('common', 'logout')}</Text>}
          </FluidPressable>
        )}
      </View>

      {/* statusBarTranslucent: Sonst rechnet das Modal auf Android (Edge-to-Edge)
          ab der Statusleiste, measureInWindow aber ab Bildschirmoberkante. Esc
          im Browser ruft onRequestClose auf. */}
      <Modal
        visible={isMenuOpen}
        transparent
        animationType="fade"
        statusBarTranslucent
        onRequestClose={closeMenu}
      >
        <Pressable
          style={StyleSheet.absoluteFill}
          onPress={closeMenu}
          accessibilityRole="button"
          accessibilityLabel={t('common', 'cancel')}
        />
        <View
          accessibilityRole="menu"
          style={[
            styles.menu,
            menuAnchor ?? { top: insets.top + Layout.minTouch, right: Spacing.md },
          ]}
        >
          {menuItems.map((item) => (
            <Fragment key={item.label}>
              {item.separatorBefore && <View style={styles.menuSeparator} />}
              <FluidPressable
                style={styles.menuItem}
                onPress={() => openMenuItem(item.route)}
                accessibilityRole="menuitem"
              >
                <MaterialIcons name={item.icon} size={20} color={c.icon} />
                <Text style={styles.menuItemText}>{item.label}</Text>
              </FluidPressable>
            </Fragment>
          ))}
        </View>
      </Modal>
    </View>
  );
}

const createStyles = ({ c, scheme, isTablet, isDesktop, sideInset }: AppTheme) =>
  StyleSheet.create({
    // iOS-Navigationsleiste: Materialfläche, großer Titel, Haarlinie unten.
    // Auf schmalen Geräten rutschen die Aktionen unter den Titel.
    header: {
      backgroundColor: c.barSolid,
      // Gleicher Seitenabstand wie die Listen, damit Header und Inhalt fluchten
      paddingHorizontal: sideInset(isDesktop ? Layout.wideMaxWidth : Layout.contentMaxWidth),
      paddingBottom: Spacing.md,
      flexDirection: 'row',
      flexWrap: 'wrap',
      justifyContent: 'space-between',
      alignItems: 'center',
      rowGap: Spacing.sm,
      columnGap: Spacing.md,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: c.separator,
    },
    // Wie "‹ Zurück" in iOS: Tint-Farbe, links über dem Titel.
    backButton: {
      flexDirection: 'row',
      alignItems: 'center',
      alignSelf: 'flex-start',
      minHeight: 32,
      marginLeft: -6,
      marginBottom: Spacing.xxs,
    },
    backButtonText: {
      ...Typography.body,
      color: c.tint,
    },
    titleContainer: {
      flexGrow: 1,
      flexShrink: 1,
      flexBasis: 200,
    },
    title: {
      ...(isTablet ? Typography.largeTitle : Typography.title1),
      color: c.text,
    },
    subtitle: {
      ...Typography.footnote,
      fontWeight: '600',
      color: c.textSecondary,
      marginTop: Spacing.xxs,
      textTransform: 'uppercase',
      letterSpacing: 0.4,
    },
    offlineBadge: {
      alignSelf: 'flex-start',
      marginTop: Spacing.xs,
      paddingHorizontal: Spacing.sm,
      paddingVertical: Spacing.xxs,
      borderRadius: Radius.pill,
      backgroundColor: c.tintSoft,
    },
    offlineBadgeText: {
      ...Typography.caption1,
      fontWeight: '700',
      color: c.tint,
      letterSpacing: 0.4,
    },
    actions: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: Spacing.sm,
    },
    // Die Werkzeuge als eine zusammenhängende Leiste statt einzelner Kreise.
    toolbar: {
      flexDirection: 'row',
      alignItems: 'center',
      padding: 2,
      gap: 2,
      borderRadius: Radius.md,
      backgroundColor: c.surfaceSecondary,
    },
    iconButton: {
      width: Layout.minTouch - 4,
      height: Layout.minTouch - 4,
      borderRadius: Radius.sm + 2,
      alignItems: 'center',
      justifyContent: 'center',
    },
    // Rote Zahl rechts oben an der Glocke, wie bei einer App-Benachrichtigung.
    countBadge: {
      position: 'absolute',
      top: 1,
      right: 1,
      minWidth: 18,
      height: 18,
      paddingHorizontal: 4,
      borderRadius: Radius.pill,
      backgroundColor: c.tintFill,
      borderWidth: 2,
      borderColor: c.surfaceSecondary,
      alignItems: 'center',
      justifyContent: 'center',
    },
    countBadgeText: {
      fontSize: 10,
      lineHeight: 12,
      fontWeight: '700',
      color: c.onTint,
    },
    divider: {
      width: StyleSheet.hairlineWidth,
      height: 28,
      backgroundColor: c.separator,
    },
    avatar: {
      width: Layout.minTouch - 4,
      height: Layout.minTouch - 4,
      borderRadius: Radius.pill,
      backgroundColor: c.tintSoft,
      alignItems: 'center',
      justifyContent: 'center',
    },
    avatarText: {
      ...Typography.subhead,
      fontWeight: '700',
      letterSpacing: 0.5,
      color: c.tint,
    },
    logoutButton: {
      minWidth: Layout.minTouch - 4,
      height: Layout.minTouch - 4,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: Spacing.xxs,
      paddingHorizontal: isTablet ? Spacing.sm : 0,
      borderRadius: Radius.md,
      borderWidth: 1,
      borderColor: c.separator,
    },
    logoutButtonText: {
      ...Typography.subhead,
      fontWeight: '600',
      color: c.textSecondary,
    },
    menu: {
      position: 'absolute',
      minWidth: 220,
      paddingVertical: Spacing.xs,
      borderRadius: Radius.lg,
      backgroundColor: c.surface,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: c.separator,
      ...shadow(3, scheme),
    },
    menuItem: {
      minHeight: Layout.minTouch,
      flexDirection: 'row',
      alignItems: 'center',
      gap: Spacing.md,
      paddingHorizontal: Spacing.md,
    },
    menuItemText: {
      ...Typography.body,
      color: c.text,
    },
    menuSeparator: {
      height: StyleSheet.hairlineWidth,
      marginVertical: Spacing.xs,
      backgroundColor: c.separator,
    },
  });
