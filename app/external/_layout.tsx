import { homeRouteFor, useAuth } from '@/app/context/AuthContext';
import { getMyAccess, type MyExternalAccess } from '@/app/services/externalDriverOrderService';
import { SetPasswordStep } from '@/components/SetPasswordStep';
import { useAppTheme } from '@/hooks/use-app-theme';
import { useStackScreenOptions } from '@/lib/motion/useStackScreenOptions';
import { Redirect, Stack } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, AppState, View } from 'react-native';

// Der Bereich für fremde Fahrer (Subunternehmer): nur die zugewiesenen
// Fremdaufträge mit CMR-Upload und die eigenen Rechnungen, ohne Kundenpreise. Keine Tankliste, kein Profil.
// Solange noch das Einmalpasswort gilt, kommt davor SetPasswordStep.
export default function ExternalLayout() {
  const stackOptions = useStackScreenOptions();
  const { c } = useAppTheme();
  const { user, isLoading } = useAuth();
  const externalUserId = user?.role === 'external_driver' ? user.id : null;

  // Gehört zu genau einem Konto, wie loadedRole im AuthContext.
  const [loaded, setLoaded] = useState<{ userId: string; access: MyExternalAccess | null } | null>(
    null
  );

  const loadAccess = useCallback(async () => {
    if (!externalUserId) return;
    try {
      setLoaded({ userId: externalUserId, access: await getMyAccess() });
    } catch {
      // Kein Netz: Stand behalten bzw. durchlassen. Die Startseite zeigt den
      // Ladefehler selbst, und die Daten schützt ohnehin die Datenbank.
      setLoaded((current) =>
        current?.userId === externalUserId ? current : { userId: externalUserId, access: null }
      );
    }
  }, [externalUserId]);

  useEffect(() => {
    loadAccess();
    // Der Chef kann ein neues Einmalpasswort vergeben, während die App offen ist.
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'active') loadAccess();
    });
    return () => subscription.remove();
  }, [loadAccess]);

  if (!isLoading && !user) {
    return <Redirect href="/login" />;
  }

  if (!isLoading && user && user.role !== 'external_driver') {
    return <Redirect href={homeRouteFor(user.role)} />;
  }

  if (externalUserId && loaded?.userId !== externalUserId) {
    return (
      <View style={{ flex: 1, justifyContent: 'center', backgroundColor: c.background }}>
        <ActivityIndicator color={c.tint} />
      </View>
    );
  }

  // Abgelaufene Zugänge sehen weiter den Hinweis auf der Startseite.
  const access = externalUserId ? loaded?.access : null;
  if (access?.isActive && access.mustChangePassword) {
    return <SetPasswordStep access={access} onDone={loadAccess} />;
  }

  return (
    <Stack screenOptions={{ headerShown: false, ...stackOptions }}>
      <Stack.Screen name="index" />
      <Stack.Screen name="order/[id]" />
      <Stack.Screen name="invoices" />
    </Stack>
  );
}
