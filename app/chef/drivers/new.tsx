import MaterialIcons from '@expo/vector-icons/MaterialIcons';
import {
  formatVehicle,
  getActiveVehicles,
  type Vehicle,
} from '@/app/services/licensePlateService';
import { BlurSurface } from '@/components/fluid/BlurSurface';
import { FluidPressable } from '@/components/fluid/FluidPressable';
import { Header } from '@/components/header';
import { Spacing, Typography } from '@/constants/theme';
import { type AppTheme, useAppTheme, useThemedStyles } from '@/hooks/use-app-theme';
import { uiStyles } from '@/constants/ui-styles';
import { useTranslation } from '@/hooks/use-translation';
import { showAlert } from '@/lib/alert';
import { functionErrorMessage, WEAK_PASSWORD } from '@/lib/functionError';
import { supabase } from '@/lib/supabase';
import { useRouter } from 'expo-router';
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

export default function CreateDriverScreen() {
  const styles = useThemedStyles(createStyles);
  const { c, scheme } = useAppTheme();
  const router = useRouter();
  const { t } = useTranslation();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  // Zugeteilt wird der LKW, nicht das Kennzeichen — das gehört zum
  // Fahrzeug und kommt mit ihm. Gespeichert wird trotzdem das Kennzeichen:
  // Es ist der Schlüssel, über den die Tankungen des Fahrers seinem LKW
  // zugeordnet werden (siehe supabase/migrations/20260911110000).
  const [licensePlate, setLicensePlate] = useState('');
  const [vehicles, setVehicles] = useState<Vehicle[]>([]);
  const [isPlatePickerOpen, setIsPlatePickerOpen] = useState(false);
  const [isCreating, setIsCreating] = useState(false);

  useEffect(() => {
    // Fehlschlag heißt hier nur: keine Auswahl. Der Fahrer lässt sich
    // trotzdem anlegen, der LKW wird später zugeteilt.
    getActiveVehicles()
      .then(setVehicles)
      .catch(() => setVehicles([]));
  }, []);

  const selectedVehicle = vehicles.find((vehicle) => vehicle.plate === licensePlate);

  const handleCreateDriver = async () => {
    if (!username.trim() || !password.trim()) {
      showAlert(t('common', 'error'), t('createDriver', 'alertFillFields'));
      return;
    }

    if (password.trim().length < MIN_PASSWORD_LENGTH) {
      showAlert(t('common', 'error'), t('createDriver', 'alertPasswordTooShort'));
      return;
    }

    setIsCreating(true);
    try {
      const { data, error } = await supabase.functions.invoke('create-driver', {
        body: {
          username: username.trim(),
          password: password.trim(),
          licensePlate: licensePlate.trim(),
        },
      });

      // supabase-js only rejects `error` for transport/network failures;
      // our function returns 4xx/5xx bodies with an `error` field on
      // failure, so both cases need checking here.
      const failure = await functionErrorMessage(data, error);
      if (failure) throw new Error(failure);

      showAlert(t('common', 'success'), `"${username}" ${t('createDriver', 'alertDriverCreated')}`);
      router.back();
    } catch (error) {
      const message = error instanceof Error ? error.message : undefined;
      showAlert(
        t('common', 'error'),
        message === WEAK_PASSWORD
          ? t('common', 'weakPassword')
          : message || t('createDriver', 'alertCreateFailed')
      );
    } finally {
      setIsCreating(false);
    }
  };

  return (
    <View style={styles.container}>
      <Header title="TRANSLOG PRO" subtitle={t('createDriver', 'headerSubtitle')} code="CH" />

      <ScrollView style={styles.content} contentContainerStyle={styles.contentInner}>
        <FluidPressable onPress={() => router.back()} style={styles.backButton}>
          <Text style={styles.backButtonText}>{`← ${t('common', 'back')}`}</Text>
        </FluidPressable>

        <View style={styles.card}>
          <Text style={styles.sectionTitle}>{t('createDriver', 'title')}</Text>
          <Text style={styles.sectionDescription}>{t('createDriver', 'description')}</Text>

          <TextInput
            placeholderTextColor={c.placeholder}
            keyboardAppearance={scheme}
            style={styles.input}
            placeholder={t('createDriver', 'usernamePlaceholder')}
            value={username}
            onChangeText={setUsername}
            editable={!isCreating}
            autoCapitalize="none"
          />

          <PasswordInput
            placeholderTextColor={c.placeholder}
            keyboardAppearance={scheme}
            style={styles.input}
            placeholder={t('createDriver', 'passwordPlaceholder')}
            value={password}
            onChangeText={setPassword}
            editable={!isCreating}
            autoCapitalize="none"
          />

          {/* Reines Auswahlfeld: Zugeteilt wird ein LKW aus der Flotte, und
              den legt der Chef in der LKW-Verwaltung an — dort gehören
              Marke und Baujahr dazu. Ein hier frei getipptes Kennzeichen
              erzeugte dagegen einen LKW ohne jede Fahrzeugangabe. */}
          <FluidPressable
            style={styles.selectField}
            onPress={() => setIsPlatePickerOpen(true)}
            disabled={isCreating}
          >
            <Text style={licensePlate ? styles.selectValue : styles.selectPlaceholder}>
              {selectedVehicle
                ? formatVehicle(selectedVehicle)
                : licensePlate || t('createDriver', 'vehiclePlaceholder')}
            </Text>
            <Text style={styles.comboChevron}>▾</Text>
          </FluidPressable>

          <FluidPressable
            style={[styles.createButton, isCreating && styles.buttonDisabled]}
            onPress={handleCreateDriver}
            disabled={isCreating}
          >
            {isCreating ? (
              <ActivityIndicator color="white" />
            ) : (
              <Text style={styles.createButtonText}>{t('createDriver', 'createButton')}</Text>
            )}
          </FluidPressable>
        </View>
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
              <Text style={styles.modalTitle}>{t('createDriver', 'vehicleLabel')}</Text>
              <FluidPressable onPress={() => setIsPlatePickerOpen(false)}>
                <MaterialIcons name="close" style={styles.closeButton} />
              </FluidPressable>
            </View>
            {vehicles.length === 0 ? (
              <Text style={styles.emptyPickerText}>
                {t('createDriver', 'noVehiclesYet')}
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
                      {t('createDriver', 'vehicleNone')}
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
    backButton: u.backButton,
    backButtonText: u.backButtonText,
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
      marginBottom: Spacing.xxs,
      color: c.text,
    },
    sectionDescription: {
      ...Typography.subhead,
      color: c.textSecondary,
      marginBottom: Spacing.md,
    },
    createButton: {
      ...u.primaryButton,
      marginTop: Spacing.xs,
    },
    createButtonText: u.primaryButtonText,
  });
};
