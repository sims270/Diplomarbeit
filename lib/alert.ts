// Meldungen, Rückfragen und kurze Hinweise.
//
// Nativ: Alert.alert, das passt zum System. Im Browser ist Alert.alert von
// react-native-web ein No-op (node_modules/react-native-web/src/exports/Alert),
// und window.alert/confirm zeigen graue Browser-Dialoge ("… meldet"). Dort
// landen Meldungen deshalb in einer Warteschlange, die components/FeedbackHost.tsx
// (eingebunden in app/_layout.tsx) als Dialog im App-Design anzeigt.
//
// Wichtig: Der Web-Dialog blockiert nicht wie window.alert. Code nach
// showAlert läuft sofort weiter (etwa router.back()); der Dialog bleibt
// trotzdem sichtbar, weil der Host an der Wurzel sitzt.
import { Alert, Platform } from "react-native";
import { useSyncExternalStore } from "react";

export interface DialogRequest {
  id: number;
  kind: "alert" | "confirm";
  title: string;
  message?: string;
  /** Fehlt der Text, setzt FeedbackHost "OK" bzw. "Abbrechen" in der App-Sprache. */
  confirmText?: string;
  cancelText?: string;
  destructive?: boolean;
  onConfirm?: () => void;
  onCancel?: () => void;
}

export interface ToastRequest {
  id: number;
  message: string;
}

let nextId = 1;
let dialogQueue: DialogRequest[] = [];
let toast: ToastRequest | null = null;
const listeners = new Set<() => void>();

function emit() {
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Der gerade sichtbare Dialog (der älteste in der Warteschlange). */
export function useCurrentDialog(): DialogRequest | null {
  return useSyncExternalStore(
    subscribe,
    () => dialogQueue[0] ?? null,
    () => null
  );
}

export function useCurrentToast(): ToastRequest | null {
  return useSyncExternalStore(
    subscribe,
    () => toast,
    () => null
  );
}

/** Schließt einen Dialog; confirmed entscheidet über onConfirm oder onCancel. */
export function closeDialog(id: number, confirmed: boolean): void {
  const request = dialogQueue.find((d) => d.id === id);
  if (!request) return;
  dialogQueue = dialogQueue.filter((d) => d.id !== id);
  emit();
  if (confirmed) {
    request.onConfirm?.();
  } else {
    request.onCancel?.();
  }
}

/** Entfernt den Hinweis, sofern inzwischen kein neuerer da ist. */
export function clearToast(id: number): void {
  if (toast?.id !== id) return;
  toast = null;
  emit();
}

function enqueueDialog(request: Omit<DialogRequest, "id">) {
  dialogQueue = [...dialogQueue, { ...request, id: nextId++ }];
  emit();
}

export function showAlert(title: string, message?: string): void {
  if (Platform.OS === "web") {
    enqueueDialog({ kind: "alert", title, message });
    return;
  }
  Alert.alert(title, message);
}

/**
 * Kurzer Hinweis unten, der von selbst verschwindet — für Erfolgsmeldungen
 * wie "Gespeichert", die man nicht wegklicken muss. Fehler bleiben showAlert.
 */
export function showToast(message: string): void {
  toast = { id: nextId++, message };
  emit();
}

export function showConfirm(
  title: string,
  message: string,
  onConfirm: () => void,
  options?: {
    confirmText?: string;
    cancelText?: string;
    destructive?: boolean;
    /** Wird bei "Abbrechen" aufgerufen. */
    onCancel?: () => void;
  }
): void {
  if (Platform.OS === "web") {
    enqueueDialog({
      kind: "confirm",
      title,
      message,
      confirmText: options?.confirmText,
      cancelText: options?.cancelText,
      destructive: options?.destructive,
      onConfirm,
      onCancel: options?.onCancel,
    });
    return;
  }

  Alert.alert(title, message, [
    { text: options?.cancelText ?? "Cancel", style: "cancel", onPress: options?.onCancel },
    {
      text: options?.confirmText ?? "OK",
      style: options?.destructive ? "destructive" : "default",
      onPress: onConfirm,
    },
  ]);
}
