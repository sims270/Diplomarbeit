import MaterialIcons from '@expo/vector-icons/MaterialIcons';
import { useAuth } from '@/app/context/AuthContext';
import {
  emptyFreeItem,
  emptyFreeLine,
  type FreeInvoice,
  type FreeInvoiceOrder,
  type FreeInvoiceRecipient,
  type FreeItem,
  freeInvoiceTotals,
  freeItemTotal,
  freeLineTotal,
  getFreeInvoiceOrders,
  getFreeInvoiceRecipients,
  loadFreeInvoice,
  saveFreeInvoice,
} from '@/app/services/freeInvoiceService';
import { saveInvoiceXlsx } from '@/app/services/invoiceService';
import { ComboField } from '@/components/ComboField';
import { DateField } from '@/components/DateField';
import { BlurSurface } from '@/components/fluid/BlurSurface';
import { FluidPressable } from '@/components/fluid/FluidPressable';
import { Header } from '@/components/header';
import { Layout, Spacing, Typography } from '@/constants/theme';
import { uiStyles } from '@/constants/ui-styles';
import { type AppTheme, useAppTheme, useThemedStyles } from '@/hooks/use-app-theme';
import { useTranslation } from '@/hooks/use-translation';
import { showAlert, showToast } from '@/lib/alert';
import { dateToIso, isoToGerman } from '@/lib/dateFormat';
import { describeSavedFile } from '@/lib/folderSave';
import {
  FREE_INVOICE_PRESET_KEYS,
  FREE_INVOICE_PRESETS,
  type FreeInvoicePresetKey,
  fillPresetText,
  SCHADENERSATZ_TEXT,
  ZAHLUNGSZIEL_SOFORT,
} from '@/lib/freeInvoicePresets';
import { formatAmount } from '@/lib/invoiceTotals';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useEffect, useMemo, useState } from 'react';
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

/** Was die App je Position zusätzlich weiß: Vorlage und Auftrag, aus denen der Text stammt. */
interface ItemMeta {
  preset: FreeInvoicePresetKey | null;
  order: FreeInvoiceOrder | null;
  /** Der Text, wie ihn die Vorlage eingesetzt hat; geändert = vom Chef überschrieben. */
  generatedDetails: string;
}

const PRESET_LABEL_KEYS = {
  termin: 'presetTermin',
  poenale: 'presetPoenale',
  ersatz: 'presetErsatz',
  inkasso: 'presetInkasso',
  material: 'presetMaterial',
  eigen: 'presetEigen',
} as const;

function newInvoice(): FreeInvoice {
  const today = dateToIso(new Date());
  return {
    id: '',
    belegnummer: '',
    rechnungsdatum: today,
    empfaengerName: '',
    empfaengerZusatz: '',
    empfaengerStrasse: '',
    empfaengerOrt: '',
    kundennummer: '',
    uidNummer: '',
    ustSatz: '0',
    zahlungsziel: ZAHLUNGSZIEL_SOFORT,
    gegenverrechnung: true,
    schlusstext: SCHADENERSATZ_TEXT,
    items: [emptyFreeItem(today)],
  };
}

const ERROR_KEYS: Record<string, 'errorNoItems' | 'errorNoDate' | 'errorNoNumber' | 'errorNumberTaken' | 'errorNotFound'> = {
  FREE_INVOICE_NO_ITEMS: 'errorNoItems',
  FREE_INVOICE_NO_DATE: 'errorNoDate',
  FREE_INVOICE_NO_NUMBER: 'errorNoNumber',
  INVOICE_NUMBER_TAKEN: 'errorNumberTaken',
  FREE_INVOICE_NOT_FOUND: 'errorNotFound',
};

/**
 * Rechnung ohne Auftrag anlegen und bearbeiten: Pönale, Terminzuschlag,
 * Mehrkosten, Inkasso, Material (app/services/freeInvoiceService.ts).
 * Geöffnet aus der Rechnungsübersicht (app/chef/invoices.tsx); ohne id neu.
 */
export default function FreeInvoiceScreen() {
  const styles = useThemedStyles(createStyles);
  const { c, scheme } = useAppTheme();
  const { t } = useTranslation();
  const router = useRouter();
  const { isOfflineMode } = useAuth();
  const params = useLocalSearchParams<{ id?: string }>();
  const id = typeof params.id === 'string' ? params.id : '';

  const [invoice, setInvoice] = useState<FreeInvoice | null>(id ? null : newInvoice());
  const [loadFailed, setLoadFailed] = useState(false);
  const [meta, setMeta] = useState<Record<string, ItemMeta>>({});
  const [recipients, setRecipients] = useState<FreeInvoiceRecipient[]>([]);
  const [orders, setOrders] = useState<FreeInvoiceOrder[]>([]);
  const [busy, setBusy] = useState<'saving' | 'exporting' | null>(null);
  // Position, für die gerade ein Auftrag gewählt wird.
  const [orderPickerFor, setOrderPickerFor] = useState<string | null>(null);
  const [orderSearch, setOrderSearch] = useState('');

  useEffect(() => {
    if (isOfflineMode) return;
    getFreeInvoiceRecipients().then(setRecipients);
    getFreeInvoiceOrders()
      .then(setOrders)
      .catch(() => setOrders([]));
    if (!id) return;
    loadFreeInvoice(id)
      .then((loaded) => {
        if (loaded) setInvoice(loaded);
        else setLoadFailed(true);
      })
      .catch(() => setLoadFailed(true));
  }, [id, isOfflineMode]);

  const visibleOrders = useMemo(() => {
    const query = orderSearch.trim().toLowerCase();
    const list = query ? orders.filter((order) => order.label.toLowerCase().includes(query)) : orders;
    return list.slice(0, 100);
  }, [orders, orderSearch]);

  if (isOfflineMode || loadFailed || !invoice) {
    return (
      <View style={styles.container}>
        <Header title={t('freeInvoice', 'title')} back code="CH" />
        <View style={styles.content}>
          {isOfflineMode ? (
            <Text style={styles.errorText}>{t('common', 'offlineModeHint')}</Text>
          ) : loadFailed ? (
            <Text style={styles.errorText}>{t('freeInvoice', 'loadFailed')}</Text>
          ) : (
            <ActivityIndicator style={styles.loading} color={c.tint} />
          )}
        </View>
      </View>
    );
  }

  const set = <K extends keyof FreeInvoice>(key: K) => (value: FreeInvoice[K]) =>
    setInvoice((prev) => (prev ? { ...prev, [key]: value } : prev));

  const updateItem = (key: string, change: Partial<FreeItem>) =>
    setInvoice((prev) =>
      prev ? { ...prev, items: prev.items.map((item) => (item.key === key ? { ...item, ...change } : item)) } : prev
    );

  const updateLine = (itemKey: string, index: number, field: 'menge' | 'text' | 'einzelpreis' | 'betrag', value: string) =>
    setInvoice((prev) =>
      prev
        ? {
            ...prev,
            items: prev.items.map((item) =>
              item.key === itemKey
                ? { ...item, zeilen: item.zeilen.map((line, i) => (i === index ? { ...line, [field]: value } : line)) }
                : item
            ),
          }
        : prev
    );

  const metaOf = (key: string): ItemMeta => meta[key] ?? { preset: null, order: null, generatedDetails: '' };

  const presetOrder = (order: FreeInvoiceOrder | null) =>
    order
      ? {
          orderNr: order.orderNr,
          datum: order.datum ? isoToGerman(order.datum) : '',
          ladestelle: order.ladestelle,
          entladestelle: order.entladestelle,
        }
      : null;

  /** Empfänger aus den Stammdaten übernehmen. */
  const pickRecipient = (label: string) => {
    const recipient = recipients.find((r) => r.label === label);
    if (!recipient) return;
    setInvoice((prev) =>
      prev
        ? {
            ...prev,
            empfaengerName: recipient.name,
            empfaengerStrasse: recipient.strasse,
            empfaengerOrt: recipient.ort,
            uidNummer: recipient.uidNummer,
            kundennummer: recipient.kundennummer,
          }
        : prev
    );
  };

  /** Vorlage: Text, Stückzeilen, Steuer und Gegenverrechnung wie auf den bisherigen Rechnungen. */
  const applyPreset = (item: FreeItem, label: string) => {
    const key = FREE_INVOICE_PRESET_KEYS.find((k) => t('freeInvoice', PRESET_LABEL_KEYS[k]) === label);
    if (!key) return;
    const preset = FREE_INVOICE_PRESETS[key];
    const order = metaOf(item.key).order;
    const details = fillPresetText(preset.details, presetOrder(order));
    setMeta((prev) => ({ ...prev, [item.key]: { preset: key, order, generatedDetails: details } }));
    setInvoice((prev) => {
      if (!prev) return prev;
      const next: FreeInvoice = {
        ...prev,
        items: prev.items.map((it) =>
          it.key === item.key
            ? {
                ...it,
                titel: preset.titel,
                details,
                zeilen: preset.zeilen.map((text) => ({ ...emptyFreeLine(), text })),
              }
            : it
        ),
      };
      if (preset.ustSatz !== null) {
        next.ustSatz = preset.ustSatz;
        next.schlusstext = preset.ustSatz === '0' ? SCHADENERSATZ_TEXT : '';
      }
      if (preset.gegenverrechnung !== null) next.gegenverrechnung = preset.gegenverrechnung;
      return next;
    });
  };

  /**
   * Auftrag zur Position: setzt Nummer, Datum und Stellen in den Text. Hat der
   * Chef den Text schon geändert, werden nur die "…" der Reihe nach ersetzt.
   */
  const pickOrder = (item: FreeItem, order: FreeInvoiceOrder | null) => {
    setOrderPickerFor(null);
    setOrderSearch('');
    const current = metaOf(item.key);
    const filled = presetOrder(order);
    let details = item.details;
    let generated = current.generatedDetails;
    const template = current.preset ? FREE_INVOICE_PRESETS[current.preset].details : '';

    if (template && item.details === current.generatedDetails) {
      details = fillPresetText(template, filled);
      generated = details;
    } else if (filled && item.details.includes('…')) {
      const values = [filled.orderNr, filled.datum, filled.ladestelle, filled.entladestelle];
      details = item.details.replace(/…/g, () => values.shift() || '…');
    } else if (filled && !item.details.trim()) {
      details = `zu unserem Transportauftrag Nr. ${filled.orderNr} vom ${filled.datum}\nLadestelle: ${filled.ladestelle}\nEntladestelle: ${filled.entladestelle}`;
      generated = details;
    } else if (filled) {
      showToast(t('freeInvoice', 'orderTextChanged'));
    }

    setMeta((prev) => ({ ...prev, [item.key]: { ...current, order, generatedDetails: generated } }));
    updateItem(item.key, { details });

    // Noch kein Empfänger: der Frächter des Auftrags.
    if (order?.recipient && !invoice.empfaengerName.trim()) {
      const recipient = recipients.find((r) => r.name.toLowerCase() === order.recipient.toLowerCase());
      if (recipient) pickRecipient(recipient.label);
      else set('empfaengerName')(order.recipient);
    }
  };

  const setUst = (satz: '0' | '20') =>
    setInvoice((prev) =>
      prev
        ? {
            ...prev,
            ustSatz: satz,
            // Der Schadenersatz-Satz gehört nur zu 0 %; ein eigener Text bleibt.
            schlusstext:
              satz === '0' && !prev.schlusstext.trim()
                ? SCHADENERSATZ_TEXT
                : satz === '20' && prev.schlusstext === SCHADENERSATZ_TEXT
                  ? ''
                  : prev.schlusstext,
          }
        : prev
    );

  const errorText = (error: unknown) => {
    const message = error instanceof Error ? error.message : '';
    return t('freeInvoice', ERROR_KEYS[message] ?? 'errorSave');
  };

  /** Speichert und merkt sich id und Nummer; liefert die gespeicherte Rechnung. */
  const persist = async (): Promise<FreeInvoice> => {
    const savedId = await saveFreeInvoice(invoice);
    const reloaded = await loadFreeInvoice(savedId);
    if (!reloaded) throw new Error('FREE_INVOICE_NOT_FOUND');
    // Positionen behalten ihre Schlüssel, damit Vorlage und Auftrag bleiben.
    const merged = {
      ...reloaded,
      items: reloaded.items.map((item, i) => ({ ...item, key: invoice.items[i]?.key ?? item.key })),
    };
    setInvoice(merged);
    if (!id) router.setParams({ id: savedId });
    return merged;
  };

  const validate = () => {
    if (!invoice.empfaengerName.trim()) {
      showAlert(t('common', 'error'), t('freeInvoice', 'errorRecipient'));
      return false;
    }
    return true;
  };

  const handleSave = async () => {
    if (!validate()) return;
    setBusy('saving');
    try {
      const saved = await persist();
      showToast(t('freeInvoice', 'saved').replace('{nr}', saved.belegnummer));
    } catch (error) {
      showAlert(t('common', 'error'), errorText(error));
    } finally {
      setBusy(null);
    }
  };

  // Erst speichern: Die Excel-Datei baut die Function aus der Datenbank.
  const handleExport = async () => {
    if (!validate()) return;
    setBusy('exporting');
    try {
      const saved = await persist();
      const file = await saveInvoiceXlsx({ header: { id: saved.id, belegnummer: saved.belegnummer } });
      showToast(describeSavedFile(file, t('savedFile', 'savedToFolder'), t('savedFile', 'downloaded')));
    } catch (error) {
      const message = error instanceof Error ? error.message : '';
      showAlert(t('common', 'error'), ERROR_KEYS[message] ? errorText(error) : t('freeInvoice', 'errorExport'));
    } finally {
      setBusy(null);
    }
  };

  const totals = freeInvoiceTotals(invoice);
  const isBusy = busy !== null;
  const presetLabels = FREE_INVOICE_PRESET_KEYS.map((k) => t('freeInvoice', PRESET_LABEL_KEYS[k]));

  const input = (
    value: string,
    onChange: (value: string) => void,
    placeholder: string,
    extra?: { multiline?: boolean; numeric?: boolean; style?: object }
  ) => (
    <TextInput
      placeholderTextColor={c.placeholder}
      keyboardAppearance={scheme}
      style={[styles.input, extra?.multiline && styles.multiline, extra?.style]}
      value={value}
      onChangeText={onChange}
      placeholder={placeholder}
      multiline={extra?.multiline}
      keyboardType={extra?.numeric ? 'decimal-pad' : 'default'}
    />
  );

  const renderItem = (item: FreeItem, index: number) => {
    const itemMeta = metaOf(item.key);
    const total = freeItemTotal(item);
    return (
      <View key={item.key} style={styles.itemCard}>
        <View style={styles.itemHeader}>
          <Text style={styles.itemTitle}>
            {t('freeInvoice', 'item')} {index + 1}
          </Text>
          {invoice.items.length > 1 && (
            <FluidPressable
              onPress={() => set('items')(invoice.items.filter((it) => it.key !== item.key))}
            >
              <Text style={styles.removeLink}>{t('freeInvoice', 'removeItem')}</Text>
            </FluidPressable>
          )}
        </View>

        <Text style={styles.label}>{t('freeInvoice', 'titelLabel')}</Text>
        <ComboField
          value={item.titel}
          onChange={(titel) => updateItem(item.key, { titel })}
          onSelect={(label) => applyPreset(item, label)}
          options={presetLabels}
          title={t('freeInvoice', 'presetPick')}
          placeholder={t('freeInvoice', 'titelPlaceholder')}
          multiline
        />

        <Text style={styles.label}>{t('freeInvoice', 'orderLabel')}</Text>
        <FluidPressable style={styles.selectField} onPress={() => setOrderPickerFor(item.key)}>
          <Text
            style={itemMeta.order ? styles.selectValue : styles.selectPlaceholder}
            numberOfLines={1}
          >
            {itemMeta.order ? itemMeta.order.label : t('freeInvoice', 'orderPlaceholder')}
          </Text>
          <Text style={styles.chevron}>▾</Text>
        </FluidPressable>

        <Text style={styles.label}>{t('freeInvoice', 'itemDatum')}</Text>
        <DateField
          value={item.positionDatum}
          onChange={(positionDatum) => updateItem(item.key, { positionDatum })}
          placeholder={t('freeInvoice', 'itemDatum')}
        />

        <Text style={styles.label}>{t('freeInvoice', 'detailsLabel')}</Text>
        {input(item.details, (details) => updateItem(item.key, { details }), t('freeInvoice', 'detailsPlaceholder'), {
          multiline: true,
        })}

        {item.zeilen.length > 0 && (
          <>
            <Text style={styles.label}>{t('freeInvoice', 'linesTitle')}</Text>
            {item.zeilen.map((line, i) => {
              const lineTotal = freeLineTotal(line);
              return (
                <View key={i} style={styles.lineRow}>
                  {input(line.menge, (v) => updateLine(item.key, i, 'menge', v), t('freeInvoice', 'menge'), {
                    numeric: true,
                    style: styles.lineSmall,
                  })}
                  {input(line.text, (v) => updateLine(item.key, i, 'text', v), t('freeInvoice', 'lineText'), {
                    style: styles.lineText,
                  })}
                  {input(line.einzelpreis, (v) => updateLine(item.key, i, 'einzelpreis', v), t('freeInvoice', 'einzelpreis'), {
                    numeric: true,
                    style: styles.lineSmall,
                  })}
                  {input(
                    line.betrag,
                    (v) => updateLine(item.key, i, 'betrag', v),
                    lineTotal !== null ? formatAmount(lineTotal) : t('freeInvoice', 'lineBetrag'),
                    { numeric: true, style: styles.lineSmall }
                  )}
                  <FluidPressable
                    style={styles.lineRemove}
                    accessibilityLabel={t('freeInvoice', 'removeLine')}
                    onPress={() => updateItem(item.key, { zeilen: item.zeilen.filter((_, j) => j !== i) })}
                  >
                    <MaterialIcons name="close" style={styles.lineRemoveIcon} />
                  </FluidPressable>
                </View>
              );
            })}
            <Text style={styles.hint}>{t('freeInvoice', 'linesHint')}</Text>
          </>
        )}

        {item.zeilen.length === 0 && (
          <View style={styles.lineRow}>
            {input(item.pauschalText, (pauschalText) => updateItem(item.key, { pauschalText }), 'pauschal', {
              style: styles.lineText,
            })}
            {input(item.preis, (preis) => updateItem(item.key, { preis }), t('freeInvoice', 'preis'), {
              numeric: true,
              style: styles.linePrice,
            })}
          </View>
        )}

        <FluidPressable
          style={styles.textButton}
          onPress={() => updateItem(item.key, { zeilen: [...item.zeilen, emptyFreeLine()] })}
        >
          <Text style={styles.textButtonText}>{t('freeInvoice', 'addLine')}</Text>
        </FluidPressable>

        <View style={styles.totalRow}>
          <Text style={styles.label}>{t('freeInvoice', 'itemTotal')}</Text>
          <Text style={styles.amount}>{total !== null ? `€ ${formatAmount(total)}` : '—'}</Text>
        </View>
      </View>
    );
  };

  const pickerItem = invoice.items.find((item) => item.key === orderPickerFor) ?? null;

  return (
    <View style={styles.container}>
      <Header
        title={invoice.belegnummer ? `${t('freeInvoice', 'title')} ${invoice.belegnummer}` : t('freeInvoice', 'title')}
        back
        code="CH"
      />
      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        <View style={styles.card}>
          <Text style={styles.sectionTitle}>{t('freeInvoice', 'headSection')}</Text>
          {invoice.id ? (
            <>
              <Text style={styles.label}>{t('freeInvoice', 'belegnummer')}</Text>
              {input(invoice.belegnummer, set('belegnummer'), t('freeInvoice', 'belegnummer'))}
            </>
          ) : (
            <Text style={styles.hint}>{t('freeInvoice', 'numberHint')}</Text>
          )}
          <Text style={styles.label}>{t('freeInvoice', 'datum')}</Text>
          <DateField value={invoice.rechnungsdatum} onChange={set('rechnungsdatum')} placeholder={t('freeInvoice', 'datum')} />
        </View>

        <View style={styles.card}>
          <Text style={styles.sectionTitle}>{t('freeInvoice', 'recipientSection')}</Text>
          <ComboField
            value={invoice.empfaengerName}
            onChange={set('empfaengerName')}
            onSelect={pickRecipient}
            options={recipients.map((r) => r.label)}
            title={t('freeInvoice', 'recipientPick')}
            placeholder={t('freeInvoice', 'name')}
          />
          {input(invoice.empfaengerZusatz, set('empfaengerZusatz'), t('freeInvoice', 'zusatz'))}
          {input(invoice.empfaengerStrasse, set('empfaengerStrasse'), t('freeInvoice', 'strasse'))}
          {input(invoice.empfaengerOrt, set('empfaengerOrt'), t('freeInvoice', 'ort'))}
          {input(invoice.kundennummer, set('kundennummer'), t('freeInvoice', 'kundennummer'))}
          {input(invoice.uidNummer, set('uidNummer'), t('freeInvoice', 'uid'))}
        </View>

        <Text style={styles.sectionTitle}>{t('freeInvoice', 'itemsSection')}</Text>
        {invoice.items.map(renderItem)}
        <FluidPressable
          style={styles.addButton}
          onPress={() => set('items')([...invoice.items, emptyFreeItem(invoice.rechnungsdatum)])}
        >
          <Text style={styles.addButtonText}>{t('freeInvoice', 'addItem')}</Text>
        </FluidPressable>

        <View style={styles.card}>
          <Text style={styles.sectionTitle}>{t('freeInvoice', 'taxSection')}</Text>
          <View style={styles.segmented}>
            {(['20', '0'] as const).map((satz) => {
              const active = invoice.ustSatz.trim() === satz;
              return (
                <FluidPressable
                  key={satz}
                  style={[styles.segment, active && styles.segmentActive]}
                  onPress={() => setUst(satz)}
                >
                  <Text style={[styles.segmentText, active && styles.segmentTextActive]}>
                    {t('freeInvoice', satz === '20' ? 'ust20' : 'ust0')}
                  </Text>
                </FluidPressable>
              );
            })}
          </View>
          <Text style={styles.label}>{t('freeInvoice', 'schlusstext')}</Text>
          {input(invoice.schlusstext, set('schlusstext'), t('freeInvoice', 'schlusstext'))}

          <FluidPressable
            style={styles.checkRow}
            onPress={() => set('gegenverrechnung')(!invoice.gegenverrechnung)}
          >
            <MaterialIcons
              name={invoice.gegenverrechnung ? 'check-box' : 'check-box-outline-blank'}
              style={styles.checkbox}
            />
            <Text style={styles.checkText}>{t('freeInvoice', 'gegenverrechnung')}</Text>
          </FluidPressable>
          {invoice.gegenverrechnung ? (
            <Text style={styles.hint}>{t('freeInvoice', 'gegenverrechnungHint')}</Text>
          ) : (
            <>
              <Text style={styles.label}>{t('freeInvoice', 'zahlungsziel')}</Text>
              {input(invoice.zahlungsziel, set('zahlungsziel'), t('freeInvoice', 'zahlungsziel'))}
            </>
          )}
        </View>

        <View style={styles.card}>
          <View style={styles.totalRow}>
            <Text style={styles.label}>{t('freeInvoice', 'netto')}</Text>
            <Text style={styles.amount}>{totals.netto !== null ? `€ ${formatAmount(totals.netto)}` : '—'}</Text>
          </View>
          <View style={styles.totalRow}>
            <Text style={styles.label}>
              {invoice.ustSatz.trim() || '0'} % {t('freeInvoice', 'ust')}
            </Text>
            <Text style={styles.amount}>{totals.ust !== null ? `€ ${formatAmount(totals.ust)}` : '—'}</Text>
          </View>
          <View style={styles.totalRow}>
            <Text style={[styles.label, styles.bold]}>{t('freeInvoice', 'end')}</Text>
            <Text style={styles.amount}>{totals.end !== null ? `€ ${formatAmount(totals.end)}` : '—'}</Text>
          </View>
        </View>

        <View style={styles.buttonRow}>
          <FluidPressable
            style={[styles.saveButton, isBusy && styles.disabled]}
            onPress={handleSave}
            disabled={isBusy}
          >
            <Text style={styles.saveButtonText}>
              {busy === 'saving' ? t('freeInvoice', 'saving') : t('freeInvoice', 'save')}
            </Text>
          </FluidPressable>
          <FluidPressable
            style={[styles.exportButton, isBusy && styles.disabled]}
            onPress={handleExport}
            disabled={isBusy}
          >
            <Text style={styles.exportButtonText}>
              {busy === 'exporting' ? t('freeInvoice', 'exporting') : t('freeInvoice', 'export')}
            </Text>
          </FluidPressable>
        </View>
      </ScrollView>

      <Modal
        visible={pickerItem !== null}
        transparent
        animationType="slide"
        onRequestClose={() => setOrderPickerFor(null)}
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
              <Text style={styles.modalTitle}>{t('freeInvoice', 'orderLabel')}</Text>
              <FluidPressable onPress={() => setOrderPickerFor(null)}>
                <MaterialIcons name="close" style={styles.closeButton} />
              </FluidPressable>
            </View>
            {input(orderSearch, setOrderSearch, t('freeInvoice', 'orderSearch'))}
            <FlatList
              data={visibleOrders}
              keyExtractor={(order) => order.id}
              keyboardShouldPersistTaps="handled"
              ListHeaderComponent={
                pickerItem && metaOf(pickerItem.key).order ? (
                  <FluidPressable style={styles.option} onPress={() => pickerItem && pickOrder(pickerItem, null)}>
                    <Text style={styles.optionText}>{t('freeInvoice', 'noOrder')}</Text>
                  </FluidPressable>
                ) : null
              }
              renderItem={({ item: order }) => (
                <FluidPressable style={styles.option} onPress={() => pickerItem && pickOrder(pickerItem, order)}>
                  <Text style={styles.optionText} numberOfLines={2}>
                    {order.label}
                  </Text>
                </FluidPressable>
              )}
            />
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
    content: u.column,
    card: { ...u.card, marginBottom: Spacing.md },
    itemCard: { ...u.card, marginBottom: Spacing.sm },
    sectionTitle: { ...u.sectionTitle, marginBottom: Spacing.xs },
    label: { ...Typography.footnote, fontWeight: '600', color: c.textSecondary, marginTop: Spacing.sm, marginBottom: Spacing.xxs },
    bold: { color: c.text, fontWeight: '700' },
    hint: { ...u.hint, marginTop: Spacing.xs },
    input: { ...u.input, marginBottom: Spacing.xs },
    multiline: { minHeight: 96, textAlignVertical: 'top' },
    itemHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: Spacing.sm },
    itemTitle: { ...Typography.headline, color: c.text, flexShrink: 1 },
    removeLink: {
      ...Typography.subhead,
      fontWeight: '600',
      color: c.danger,
      minHeight: Layout.minTouch,
      lineHeight: Layout.minTouch,
      paddingHorizontal: Spacing.xs,
    },
    selectField: { ...u.field, marginBottom: Spacing.xs },
    selectValue: { ...u.fieldValue, flexShrink: 1 },
    selectPlaceholder: { ...u.fieldPlaceholder, flexShrink: 1 },
    chevron: u.chevron,
    lineRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'flex-start', columnGap: Spacing.xs },
    lineSmall: { flexBasis: 80, flexGrow: 1, minWidth: 70 },
    lineText: { flexBasis: 180, flexGrow: 3, minWidth: 140 },
    linePrice: { flexBasis: 110, flexGrow: 1, minWidth: 90 },
    lineRemove: { minHeight: Layout.minTouch, justifyContent: 'center', paddingHorizontal: Spacing.xs },
    lineRemoveIcon: { fontSize: 20, color: c.danger },
    textButton: { paddingVertical: Spacing.xs, alignSelf: 'flex-start' },
    textButtonText: { ...Typography.footnote, fontWeight: '600', color: c.tint },
    totalRow: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'baseline',
      gap: Spacing.sm,
      paddingVertical: Spacing.xxs,
    },
    amount: { ...Typography.subhead, fontWeight: '700', color: c.text, fontVariant: ['tabular-nums'] },
    addButton: { ...u.tintedButton, minHeight: 48, marginBottom: Spacing.md },
    addButtonText: u.tintedButtonText,
    segmented: { ...u.segmented, marginBottom: Spacing.xs },
    segment: u.segment,
    segmentActive: u.segmentActive,
    segmentText: { ...u.segmentText, textAlign: 'center' },
    segmentTextActive: u.segmentTextActive,
    checkRow: { flexDirection: 'row', alignItems: 'center', minHeight: Layout.minTouch, marginTop: Spacing.sm },
    checkbox: { fontSize: 22, color: c.tint, marginRight: Spacing.sm },
    checkText: { ...Typography.subhead, fontWeight: '600', color: c.text, flexShrink: 1 },
    buttonRow: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.xs, marginBottom: Spacing.xl },
    saveButton: { ...u.secondaryButton, flexGrow: 1, flexBasis: 160 },
    saveButtonText: u.secondaryButtonText,
    exportButton: { ...u.primaryButton, flexGrow: 1, flexBasis: 160 },
    exportButtonText: u.primaryButtonText,
    disabled: u.disabled,
    loading: { marginTop: Spacing.xl },
    errorText: { ...Typography.subhead, color: c.danger, textAlign: 'center', marginTop: Spacing.lg },
    modalOverlay: u.modalOverlay,
    modalContent: u.modalSheet,
    modalHeader: u.modalHeader,
    modalTitle: u.modalTitle,
    closeButton: u.closeButton,
    option: u.option,
    optionText: u.optionText,
  });
};
