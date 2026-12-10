import { Linking, Platform } from 'react-native';

/**
 * Öffnet die Route zu einer Lade- oder Entladestelle in der Karten-App:
 * Apple Karten am iPhone, sonst Google Maps (App oder Browser). Der
 * Firmenname kommt mit, weil er die Suche bei ungenauen Adressen trifft.
 * Ohne Adresse passiert nichts — nur mit dem Firmennamen wäre das Ziel
 * zu oft falsch.
 */
export function openRoute(company: string, address: string): void {
  const trimmedAddress = address.trim();
  if (!trimmedAddress) return;

  const destination = encodeURIComponent(
    [company.trim(), trimmedAddress].filter(Boolean).join(', ')
  );
  const url =
    Platform.OS === 'ios'
      ? `https://maps.apple.com/?daddr=${destination}`
      : `https://www.google.com/maps/dir/?api=1&destination=${destination}`;

  Linking.openURL(url).catch(() => {
    // Keine Karten-App und kein Browser: Dann bleibt die Adresse zum Abtippen.
  });
}
