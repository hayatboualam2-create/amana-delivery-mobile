import React, { useCallback, useEffect, useState } from 'react';
import {
  View,
  Text,
  FlatList,
  TouchableOpacity,
  Modal,
  StyleSheet,
  ActivityIndicator,
  Alert,
  RefreshControl,
  StatusBar,
  Platform,
  Image,
  ScrollView,
} from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { Ionicons } from '@expo/vector-icons';
import * as ImagePicker from 'expo-image-picker';
import * as FileSystem from 'expo-file-system/legacy';
import { decode } from 'base64-arraybuffer';
import { supabase } from '../supabase';
import {
  getPendingLivraisons,
  mettreAJourPhotosHorsLigne,
} from '../utils/offlineSync';

const BUCKET_NAME = 'preuves-photos';
const MAX_PHOTOS = 3;
const LIVRES_24H_CACHE_PREFIX = '@amana_livres_24h_v1_';

function isNetworkFailure(err) {
  const raw = [
    err?.message,
    err?.details,
    err?.hint,
    typeof err === 'string' ? err : '',
  ]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();

  return (
    raw.includes('network request failed') ||
    raw.includes('fetch failed') ||
    raw.includes('unknownhostexception') ||
    raw.includes('unable to resolve host') ||
    raw.includes('networkerror') ||
    raw.includes('timed out')
  );
}

function formatTempsRestant(dateLimiteIso) {
  const diffMs = new Date(dateLimiteIso).getTime() - Date.now();
  if (diffMs <= 0) return 'Expiré';
  const totalMinutes = Math.floor(diffMs / 60000);
  const heures = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  return `${heures}h ${minutes}min restantes`;
}

function formatDateFr(dateIso) {
  if (!dateIso) return '-';
  try {
    return new Date(dateIso).toLocaleString('fr-FR', {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return dateIso;
  }
}

function extraireCheminStorage(publicUrl) {
  if (!publicUrl || typeof publicUrl !== 'string') return null;
  const marker = `/object/public/${BUCKET_NAME}/`;
  const idx = publicUrl.indexOf(marker);
  if (idx === -1) return null;
  const rawPath = publicUrl.slice(idx + marker.length).split('?')[0];
  return decodeURIComponent(rawPath);
}

function mapPendingToLivraison(p) {
  return {
    preuve_id: p.offline_id,
    colis_id: p.colis_id,
    date_livraison: p.date_livraison,
    date_limite_modification: p.date_limite_modification,
    statut_validation: 'HORS_LIGNE',
    isOfflinePending: true,
    colis: p.colis_snapshot || {
      colis_id: p.colis_id,
      code_envoi: p.code_envoi,
      destinataire_nom: 'Destinataire',
      adresse: '-',
    },
    photos_preuve: (p.photo_uris || []).map((uri, idx) => ({
      photo_id: `local_${p.offline_id}_${idx}`,
      photo_url: uri,
    })),
  };
}

export default function ColisLivresScreen({ facteur, onOfflineUpdated }) {
  const facteurId = facteur?.facteur_id ?? facteur?.id;

  const [livraisons, setLivraisons] = useState([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);

  const [selectedItem, setSelectedItem] = useState(null);
  const [editPhotos, setEditPhotos] = useState([]);
  const [removedPhotos, setRemovedPhotos] = useState([]);
  const [saving, setSaving] = useState(false);

  const chargerLivraisons24h = useCallback(async () => {
    if (!facteurId) {
      setLivraisons([]);
      setLoading(false);
      setRefreshing(false);
      return;
    }

    const cacheKey = `${LIVRES_24H_CACHE_PREFIX}${facteurId}`;

    try {
      const nowIso = new Date().toISOString();

      const pendingRaw = await getPendingLivraisons();
      const pendingItems = (pendingRaw || [])
        .filter(
          (p) => new Date(p.date_limite_modification).getTime() > Date.now()
        )
        .map(mapPendingToLivraison);

      const pendingColisIds = new Set(
        pendingItems.map((p) => String(p.colis_id))
      );

      let cachedOnlineItems = [];
      try {
        const cachedRaw = await AsyncStorage.getItem(cacheKey);
        if (cachedRaw) {
          const parsed = JSON.parse(cachedRaw);
          if (Array.isArray(parsed)) {
            cachedOnlineItems = parsed.filter(
              (item) =>
                new Date(item.date_limite_modification).getTime() > Date.now() &&
                !pendingColisIds.has(String(item.colis_id))
            );
          }
        }
      } catch {
        // Ignorer si lecture cache impossible
      }

      if (cachedOnlineItems.length > 0 || pendingItems.length > 0) {
        setLivraisons([...pendingItems, ...cachedOnlineItems]);
        setLoading(false);
      }

      const { data, error } = await supabase
        .from('preuves_livraison')
        .select(`
          preuve_id,
          colis_id,
          date_livraison,
          date_limite_modification,
          statut_validation,
          colis!inner (
            colis_id,
            code_envoi,
            destinataire_nom,
            destinataire_telephone,
            adresse,
            statut,
            facteur_id
          ),
          photos_preuve (
            photo_id,
            photo_url,
            created_at
          )
        `)
        .eq('colis.facteur_id', facteurId)
        .gt('date_limite_modification', nowIso)
        .order('date_livraison', { ascending: false });

      if (error) throw error;

      const validesMoins24h = (data || []).filter(
        (item) =>
          new Date(item.date_limite_modification).getTime() > Date.now() &&
          !pendingColisIds.has(String(item.colis_id))
      );

      await AsyncStorage.setItem(cacheKey, JSON.stringify(validesMoins24h));
      setLivraisons([...pendingItems, ...validesMoins24h]);
    } catch (err) {
      const pendingRaw = await getPendingLivraisons();
      const pendingItems = (pendingRaw || [])
        .filter(
          (p) => new Date(p.date_limite_modification).getTime() > Date.now()
        )
        .map(mapPendingToLivraison);

      let cachedOnlineItems = [];
      try {
        const cachedRaw = await AsyncStorage.getItem(cacheKey);
        if (cachedRaw) {
          const parsed = JSON.parse(cachedRaw);
          if (Array.isArray(parsed)) {
            const pendingColisIds = new Set(
              pendingItems.map((p) => String(p.colis_id))
            );
            cachedOnlineItems = parsed.filter(
              (item) =>
                new Date(item.date_limite_modification).getTime() > Date.now() &&
                !pendingColisIds.has(String(item.colis_id))
            );
          }
        }
      } catch {
        // Ignorer
      }

      const fallbackList = [...pendingItems, ...cachedOnlineItems];
      if (fallbackList.length > 0) {
        setLivraisons(fallbackList);
      } else if (!isNetworkFailure(err)) {
        Alert.alert(
          'Erreur',
          err?.message || 'Impossible de charger les colis livrés (<24h).'
        );
      }
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [facteurId]);

  useEffect(() => {
    chargerLivraisons24h();
  }, [chargerLivraisons24h]);

  function ouvrirModification(item) {
    if (new Date(item.date_limite_modification).getTime() <= Date.now()) {
      Alert.alert(
        'Délai dépassé',
        'Les 24h de modification sont écoulées pour ce colis.'
      );
      chargerLivraisons24h();
      return;
    }

    const existantes = Array.isArray(item.photos_preuve)
      ? item.photos_preuve.slice(0, MAX_PHOTOS).map((p, idx) => ({
          photo_id: p.photo_id ?? `local_${idx}`,
          uri: p.photo_url,
          isNew: Boolean(item.isOfflinePending),
        }))
      : [];

    setSelectedItem(item);
    setEditPhotos(existantes);
    setRemovedPhotos([]);
  }

  async function prendrePhotoModification() {
    if (editPhotos.length >= MAX_PHOTOS) {
      Alert.alert(
        'Limite atteinte',
        `Maximum ${MAX_PHOTOS} photos autorisées par preuve.`
      );
      return;
    }

    try {
      const permission = await ImagePicker.requestCameraPermissionsAsync();
      if (!permission.granted) {
        Alert.alert(
          'Permission caméra requise',
          'Autorisez l’accès à la caméra pour prendre une photo.'
        );
        return;
      }

      const result = await ImagePicker.launchCameraAsync({
        mediaTypes: ['images'],
        quality: 0.7,
        allowsEditing: false,
      });

      if (!result.canceled && result.assets && result.assets.length > 0) {
        const newUri = result.assets[0].uri;
        setEditPhotos((prev) =>
          [...prev, { photo_id: null, uri: newUri, isNew: true }].slice(
            0,
            MAX_PHOTOS
          )
        );
      }
    } catch (err) {
      Alert.alert(
        'Erreur caméra',
        err?.message || 'Impossible d’ouvrir la caméra.'
      );
    }
  }

  function retirerPhotoModif(index) {
    const target = editPhotos[index];
    if (target && !target.isNew && target.photo_id) {
      setRemovedPhotos((prev) => [
        ...prev,
        { photo_id: target.photo_id, uri: target.uri },
      ]);
    }
    setEditPhotos((prev) => prev.filter((_, idx) => idx !== index));
  }

  async function uploaderPhotoVersStorage(localUri, codeRef, indexSuffix = 0) {
    const ext = localUri.split('.').pop()?.toLowerCase() || 'jpg';
    const contentType = ext === 'png' ? 'image/png' : 'image/jpeg';
    const safeCode = (codeRef || 'COLIS').replace(/[^a-zA-Z0-9_-]/g, '_');
    const filePath = `livraisons/${safeCode}_modif_${Date.now()}_${indexSuffix}.${ext}`;

    const base64 = await FileSystem.readAsStringAsync(localUri, {
      encoding: 'base64',
    });

    const { error: uploadError } = await supabase.storage
      .from(BUCKET_NAME)
      .upload(filePath, decode(base64), {
        contentType,
        upsert: true,
      });

    if (uploadError) {
      throw uploadError;
    }

    const { data } = supabase.storage.from(BUCKET_NAME).getPublicUrl(filePath);
    return data.publicUrl;
  }

  async function enregistrerModificationPreuve() {
    if (!selectedItem) return;

    if (new Date(selectedItem.date_limite_modification).getTime() <= Date.now()) {
      Alert.alert(
        'Modification verrouillée',
        'La limite des 24 heures est dépassée.'
      );
      setSelectedItem(null);
      chargerLivraisons24h();
      return;
    }

    if (editPhotos.length === 0) {
      Alert.alert(
        'Photo requise',
        'Ajoutez au moins une photo de preuve (jusqu’à 3 maximum) avant d’enregistrer.'
      );
      return;
    }

    setSaving(true);
    try {
      // Modification en mode hors-ligne : mise à jour locale dans la file d'attente
      if (selectedItem.isOfflinePending) {
        const updatedUris = editPhotos.map((p) => p.uri).slice(0, MAX_PHOTOS);
        await mettreAJourPhotosHorsLigne(selectedItem.preuve_id, updatedUris);
        if (onOfflineUpdated) await onOfflineUpdated();

        Alert.alert(
          'Modification enregistrée hors-ligne',
          'Les photos sont mises à jour en local et seront synchronisées dès le retour d’Internet.'
        );
        setSelectedItem(null);
        setEditPhotos([]);
        setRemovedPhotos([]);
        await chargerLivraisons24h();
        return;
      }

      // Modification en ligne : suppression en base + Storage, puis upload des nouvelles photos
      if (removedPhotos.length > 0) {
        const idsToDelete = removedPhotos.map((p) => p.photo_id);
        const { error: delError } = await supabase
          .from('photos_preuve')
          .delete()
          .in('photo_id', idsToDelete);
        if (delError) throw delError;

        const storagePaths = removedPhotos
          .map((p) => extraireCheminStorage(p.uri))
          .filter(Boolean);

        if (storagePaths.length > 0) {
          const { error: storageDelError } = await supabase.storage
            .from(BUCKET_NAME)
            .remove(storagePaths);
          if (storageDelError) {
            console.warn('Nettoyage Storage partiel:', storageDelError.message);
          }
        }
      }

      const nouvellesPhotos = editPhotos.filter((p) => p.isNew);
      if (nouvellesPhotos.length > 0) {
        const nowIso = new Date().toISOString();
        const rowsToInsert = [];

        for (let i = 0; i < nouvellesPhotos.length; i++) {
          const publicUrl = await uploaderPhotoVersStorage(
            nouvellesPhotos[i].uri,
            selectedItem.colis?.code_envoi,
            i + 1
          );
          rowsToInsert.push({
            preuve_id: selectedItem.preuve_id,
            photo_url: publicUrl,
            created_at: nowIso,
          });
        }

        const { error: insError } = await supabase
          .from('photos_preuve')
          .insert(rowsToInsert);
        if (insError) throw insError;
      }

      Alert.alert(
        'Preuves mises à jour',
        'Les photos de preuve ont bien été enregistrées.'
      );
      setSelectedItem(null);
      setEditPhotos([]);
      setRemovedPhotos([]);
      await chargerLivraisons24h();
    } catch (err) {
      Alert.alert(
        'Erreur modification',
        err?.message || 'Impossible de mettre à jour la preuve.'
      );
    } finally {
      setSaving(false);
    }
  }

  function renderItem({ item }) {
    const colisInfo = item.colis;
    const photos = Array.isArray(item.photos_preuve) ? item.photos_preuve : [];

    return (
      <View style={styles.card}>
        <View style={styles.cardHeader}>
          <Text style={styles.codeEnvoi}>{colisInfo?.code_envoi}</Text>
          <View
            style={[
              styles.badge24h,
              item.isOfflinePending && styles.badgeOffline,
            ]}
          >
            <Ionicons
              name={
                item.isOfflinePending ? 'cloud-offline-outline' : 'time-outline'
              }
              size={14}
              color={item.isOfflinePending ? '#9A3412' : '#B45309'}
            />
            <Text
              style={[
                styles.badge24hText,
                item.isOfflinePending && styles.badgeOfflineText,
              ]}
            >
              {item.isOfflinePending
                ? 'Hors-ligne · À sync'
                : formatTempsRestant(item.date_limite_modification)}
            </Text>
          </View>
        </View>

        <Text style={styles.destinataire}>
          {colisInfo?.destinataire_nom || 'Destinataire'}
        </Text>
        <Text style={styles.adresse}>{colisInfo?.adresse || '-'}</Text>
        <Text style={styles.dateText}>
          Livré le : {formatDateFr(item.date_livraison)}
        </Text>

        <View style={styles.preuveBox}>
          <Text style={styles.preuveLabel}>
            Photos enregistrées : {photos.length}/{MAX_PHOTOS}
          </Text>
          {photos.length > 0 ? (
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              style={styles.thumbsRow}
            >
              {photos.map((p) => (
                <Image
                  key={String(p.photo_id)}
                  source={{ uri: p.photo_url }}
                  style={styles.cardThumb}
                />
              ))}
            </ScrollView>
          ) : (
            <Text style={styles.preuveValue}>
              Aucune photo enregistrée (ajout possible sous 24h)
            </Text>
          )}
        </View>

        <TouchableOpacity
          style={styles.editButton}
          onPress={() => ouvrirModification(item)}
          activeOpacity={0.85}
        >
          <Ionicons name="create-outline" size={18} color="#FFFFFF" />
          <Text style={styles.editButtonText}>
            {item.isOfflinePending
              ? 'Modifier les photos (hors-ligne)'
              : 'Modifier les photos'}
          </Text>
        </TouchableOpacity>
      </View>
    );
  }

  if (loading) {
    return (
      <View style={styles.centerContainer}>
        <ActivityIndicator size="large" color="#26297D" />
        <Text style={styles.loadingText}>
          Chargement des livraisons &lt; 24h...
        </Text>
      </View>
    );
  }

  const canTakeMore = editPhotos.length < MAX_PHOTOS;

  return (
    <View style={styles.container}>
      <View style={styles.header}>
        <Text style={styles.title}>Livrés &lt; 24h</Text>
        <Text style={styles.subtitle}>
          Vos colis livrés modifiables avant expiration du délai de 24 heures
          (max 3 photos).
        </Text>
      </View>

      <FlatList
        data={livraisons}
        keyExtractor={(item) => String(item.preuve_id)}
        renderItem={renderItem}
        contentContainerStyle={styles.listContent}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={() => {
              setRefreshing(true);
              chargerLivraisons24h();
            }}
            colors={['#26297D']}
          />
        }
        ListEmptyComponent={
          <View style={styles.emptyBox}>
            <Ionicons name="cube-outline" size={40} color="#94A3B8" />
            <Text style={styles.emptyTitle}>
              Aucun colis modifiable (&lt; 24h)
            </Text>
            <Text style={styles.emptySub}>
              Les colis que vous validez apparaîtront ici pendant 24 heures.
            </Text>
          </View>
        }
      />

      <Modal
        visible={!!selectedItem}
        transparent
        animationType="slide"
        onRequestClose={() => setSelectedItem(null)}
      >
        <View style={styles.modalBackdrop}>
          <View style={styles.modalCard}>
            <Text style={styles.modalTitle}>
              Modifier les photos — {selectedItem?.colis?.code_envoi}
            </Text>
            <Text style={styles.modalHint}>
              Limite : {formatDateFr(selectedItem?.date_limite_modification)} (
              {editPhotos.length}/{MAX_PHOTOS} photos)
            </Text>

            <TouchableOpacity
              style={[styles.camModifBtn, !canTakeMore && styles.disabledBtn]}
              onPress={prendrePhotoModification}
              disabled={!canTakeMore || saving}
            >
              <Ionicons name="camera-outline" size={18} color="#FFFFFF" />
              <Text style={styles.camModifBtnText}>
                {canTakeMore
                  ? 'Prendre une photo'
                  : `Limite de ${MAX_PHOTOS} photos atteinte`}
              </Text>
            </TouchableOpacity>

            <ScrollView style={styles.modalPhotosScroll}>
              {editPhotos.map((p, index) => (
                <View key={`${p.uri}_${index}`} style={styles.modalPhotoRow}>
                  <Image source={{ uri: p.uri }} style={styles.modalThumb} />
                  <View style={styles.flexOne}>
                    <Text style={styles.modalPhotoLabel}>
                      Photo {index + 1}{' '}
                      {p.isNew ? '(Nouvelle)' : '(Enregistrée)'}
                    </Text>
                  </View>
                  <TouchableOpacity
                    onPress={() => retirerPhotoModif(index)}
                    disabled={saving}
                  >
                    <Ionicons name="trash-outline" size={20} color="#DC2626" />
                  </TouchableOpacity>
                </View>
              ))}
            </ScrollView>

            <View style={styles.modalActions}>
              <TouchableOpacity
                style={styles.cancelBtn}
                onPress={() => setSelectedItem(null)}
                disabled={saving}
              >
                <Text style={styles.cancelBtnText}>Annuler</Text>
              </TouchableOpacity>

              <TouchableOpacity
                style={styles.saveBtn}
                onPress={enregistrerModificationPreuve}
                disabled={saving}
              >
                {saving ? (
                  <ActivityIndicator size="small" color="#FFFFFF" />
                ) : (
                  <Text style={styles.saveBtnText}>Enregistrer</Text>
                )}
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#F4F6FA' },
  flexOne: { flex: 1 },
  centerContainer: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    backgroundColor: '#F4F6FA',
  },
  loadingText: { marginTop: 10, color: '#475569', fontSize: 14 },
  header: {
    backgroundColor: '#FFFFFF',
    paddingTop:
      Platform.OS === 'android' ? (StatusBar.currentHeight || 24) + 14 : 48,
    paddingHorizontal: 16,
    paddingBottom: 16,
    borderBottomWidth: 1,
    borderBottomColor: '#E2E8F0',
  },
  title: { fontSize: 20, fontWeight: '800', color: '#26297D' },
  subtitle: { fontSize: 13, color: '#64748B', marginTop: 4 },
  listContent: { padding: 16, gap: 12 },
  card: {
    backgroundColor: '#FFFFFF',
    borderRadius: 14,
    padding: 14,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    gap: 6,
  },
  cardHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  codeEnvoi: { fontSize: 15, fontWeight: '800', color: '#26297D' },
  badge24h: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: '#FEF3C7',
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 999,
  },
  badgeOffline: {
    backgroundColor: '#FFEDD5',
  },
  badge24hText: { fontSize: 11, fontWeight: '700', color: '#B45309' },
  badgeOfflineText: { color: '#9A3412' },
  destinataire: { fontSize: 15, fontWeight: '700', color: '#0F172A' },
  adresse: { fontSize: 13, color: '#475569' },
  dateText: { fontSize: 12, color: '#64748B' },
  preuveBox: {
    backgroundColor: '#F8FAFC',
    padding: 10,
    borderRadius: 8,
    marginTop: 4,
  },
  preuveLabel: { fontSize: 11, fontWeight: '700', color: '#475569' },
  preuveValue: { fontSize: 12, color: '#0F172A', marginTop: 2 },
  thumbsRow: { flexDirection: 'row', marginTop: 8 },
  cardThumb: { width: 64, height: 64, borderRadius: 8, marginRight: 8 },
  editButton: {
    marginTop: 8,
    backgroundColor: '#E56723',
    borderRadius: 10,
    paddingVertical: 11,
    flexDirection: 'row',
    justifyContent: 'center',
    alignItems: 'center',
    gap: 6,
  },
  editButtonText: { color: '#FFFFFF', fontWeight: '700', fontSize: 14 },
  emptyBox: {
    alignItems: 'center',
    paddingVertical: 50,
    paddingHorizontal: 24,
    gap: 8,
  },
  emptyTitle: { fontSize: 16, fontWeight: '700', color: '#334155' },
  emptySub: { fontSize: 13, color: '#64748B', textAlign: 'center' },
  modalBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(15, 23, 42, 0.45)',
    justifyContent: 'center',
    padding: 20,
  },
  modalCard: {
    backgroundColor: '#FFFFFF',
    borderRadius: 16,
    padding: 18,
    gap: 12,
    maxHeight: '85%',
  },
  modalTitle: { fontSize: 17, fontWeight: '800', color: '#26297D' },
  modalHint: { fontSize: 12, color: '#64748B' },
  camModifBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    backgroundColor: '#26297D',
    paddingVertical: 11,
    borderRadius: 10,
  },
  camModifBtnText: { color: '#FFFFFF', fontWeight: '700', fontSize: 13 },
  modalPhotosScroll: { maxHeight: 240 },
  modalPhotoRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingVertical: 8,
    borderBottomWidth: 1,
    borderBottomColor: '#E2E8F0',
  },
  modalThumb: { width: 56, height: 56, borderRadius: 8 },
  modalPhotoLabel: { fontSize: 13, fontWeight: '600', color: '#0F172A' },
  modalActions: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    gap: 10,
    marginTop: 4,
  },
  cancelBtn: {
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderRadius: 8,
    backgroundColor: '#E2E8F0',
  },
  cancelBtnText: { color: '#334155', fontWeight: '700' },
  saveBtn: {
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderRadius: 8,
    backgroundColor: '#E56723',
  },
  saveBtnText: { color: '#FFFFFF', fontWeight: '700' },
  disabledBtn: { opacity: 0.6 },
});