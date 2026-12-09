import React, { useCallback, useEffect, useState } from 'react';
import {
  View,
  Text,
  FlatList,
  StyleSheet,
  ActivityIndicator,
  Alert,
  RefreshControl,
  StatusBar,
  Platform,
} from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { Ionicons } from '@expo/vector-icons';
import { supabase } from '../supabase';

const HISTORIQUE_CACHE_PREFIX = '@amana_historique_v1_';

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

function getStatutBadgeStyle(statutValidation) {
  switch (statutValidation) {
    case 'VALIDE':
      return { bg: '#DCFCE7', text: '#166534', label: 'Validée' };
    case 'REJETE':
      return { bg: '#FEE2E2', text: '#991B1B', label: 'Rejetée' };
    default:
      return {
        bg: '#FEF3C7',
        text: '#92400E',
        label: statutValidation || 'En attente',
      };
  }
}

export default function HistoriqueScreen({ facteur }) {
  const facteurId = facteur?.facteur_id ?? facteur?.id;

  const [historique, setHistorique] = useState([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);

  const chargerHistorique = useCallback(async () => {
    if (!facteurId) {
      setHistorique([]);
      setLoading(false);
      setRefreshing(false);
      return;
    }

    const cacheKey = `${HISTORIQUE_CACHE_PREFIX}${facteurId}`;
    let hasCachedData = false;

    try {
      const cachedRaw = await AsyncStorage.getItem(cacheKey);
      if (cachedRaw) {
        const parsed = JSON.parse(cachedRaw);
        if (Array.isArray(parsed)) {
          setHistorique(parsed);
          hasCachedData = true;
          setLoading(false);
        }
      }
    } catch {
      // Ignorer si lecture cache impossible
    }

    try {
      const nowIso = new Date().toISOString();

      // 1. Récupérer uniquement les colis du facteur connecté
      const { data: mesColis, error: colisError } = await supabase
        .from('colis')
        .select(
          'colis_id, code_envoi, destinataire_nom, destinataire_telephone, adresse, statut, facteur_id'
        )
        .eq('facteur_id', Number(facteurId));

      if (colisError) throw colisError;

      if (!mesColis || mesColis.length === 0) {
        setHistorique([]);
        await AsyncStorage.setItem(cacheKey, JSON.stringify([]));
        return;
      }

      const colisIds = mesColis.map((c) => c.colis_id);
      const colisMap = new Map(mesColis.map((c) => [c.colis_id, c]));

      // 2. Récupérer les preuves dont le délai de 24h est expiré (lecture seule)
      const { data: preuves, error: preuvesError } = await supabase
        .from('preuves_livraison')
        .select(
          'preuve_id, colis_id, date_livraison, date_limite_modification, statut_validation'
        )
        .in('colis_id', colisIds)
        .lte('date_limite_modification', nowIso)
        .order('date_livraison', { ascending: false });

      if (preuvesError) throw preuvesError;

      if (!preuves || preuves.length === 0) {
        setHistorique([]);
        await AsyncStorage.setItem(cacheKey, JSON.stringify([]));
        return;
      }

      const preuveIds = preuves.map((p) => p.preuve_id);

      // 3. Récupérer les photos associées
      const { data: photos, error: photosError } = await supabase
        .from('photos_preuve')
        .select('photo_id, preuve_id, photo_url, created_at')
        .in('preuve_id', preuveIds);

      if (photosError) throw photosError;

      const photosByPreuve = new Map();
      (photos || []).forEach((ph) => {
        const list = photosByPreuve.get(ph.preuve_id) || [];
        list.push(ph);
        photosByPreuve.set(ph.preuve_id, list);
      });

      const resultat = preuves
        .filter(
          (p) => new Date(p.date_limite_modification).getTime() <= Date.now()
        )
        .map((p) => ({
          ...p,
          colis: colisMap.get(p.colis_id),
          photos_preuve: photosByPreuve.get(p.preuve_id) || [],
        }));

      setHistorique(resultat);
      await AsyncStorage.setItem(cacheKey, JSON.stringify(resultat));
    } catch (err) {
      if (!isNetworkFailure(err) && !hasCachedData) {
        Alert.alert(
          'Erreur',
          err?.message || "Impossible de charger l'historique."
        );
      }
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [facteurId]);

  useEffect(() => {
    chargerHistorique();
  }, [chargerHistorique]);

  function renderItem({ item }) {
    const colisInfo = item.colis;
    const badge = getStatutBadgeStyle(item.statut_validation);
    const photoUrl =
      Array.isArray(item.photos_preuve) && item.photos_preuve.length > 0
        ? item.photos_preuve[0].photo_url
        : 'Aucune preuve enregistrée';

    return (
      <View style={styles.card}>
        <View style={styles.cardHeader}>
          <Text style={styles.codeEnvoi}>{colisInfo?.code_envoi}</Text>
          <View style={[styles.badge, { backgroundColor: badge.bg }]}>
            <Text style={[styles.badgeText, { color: badge.text }]}>
              {badge.label}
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
        <Text style={styles.dateLimiteText}>
          Verrouillé le : {formatDateFr(item.date_limite_modification)}
        </Text>

        <View style={styles.preuveBox}>
          <Text style={styles.preuveLabel}>Preuve archivée :</Text>
          <Text style={styles.preuveValue} numberOfLines={2}>
            {photoUrl}
          </Text>
        </View>

        <View style={styles.readonlyFooter}>
          <Ionicons name="lock-closed-outline" size={14} color="#64748B" />
          <Text style={styles.readonlyText}>
            Lecture seule — Délai de 24h dépassé
          </Text>
        </View>
      </View>
    );
  }

  if (loading) {
    return (
      <View style={styles.centerContainer}>
        <ActivityIndicator size="large" color="#26297D" />
        <Text style={styles.loadingText}>Chargement de l'historique...</Text>
      </View>
    );
  }

  return (
    <View style={styles.container}>
      <View style={styles.header}>
        <Text style={styles.title}>Historique</Text>
        <Text style={styles.subtitle}>
          Vos livraisons archivées dont le délai de modification de 24h est
          expiré.
        </Text>
      </View>

      <FlatList
        data={historique}
        keyExtractor={(item) => String(item.preuve_id)}
        renderItem={renderItem}
        contentContainerStyle={styles.listContent}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={() => {
              setRefreshing(true);
              chargerHistorique();
            }}
            colors={['#26297D']}
          />
        }
        ListEmptyComponent={
          <View style={styles.emptyBox}>
            <Ionicons name="archive-outline" size={40} color="#94A3B8" />
            <Text style={styles.emptyTitle}>Aucune livraison archivée</Text>
            <Text style={styles.emptySub}>
              Les colis livrés depuis plus de 24 heures apparaîtront ici en
              lecture seule.
            </Text>
          </View>
        }
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#F4F6FA' },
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
  badge: {
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 999,
  },
  badgeText: { fontSize: 11, fontWeight: '700' },
  destinataire: { fontSize: 15, fontWeight: '700', color: '#0F172A' },
  adresse: { fontSize: 13, color: '#475569' },
  dateText: { fontSize: 12, color: '#64748B' },
  dateLimiteText: { fontSize: 12, color: '#64748B' },
  preuveBox: {
    backgroundColor: '#F8FAFC',
    padding: 10,
    borderRadius: 8,
    marginTop: 4,
  },
  preuveLabel: { fontSize: 11, fontWeight: '700', color: '#475569' },
  preuveValue: { fontSize: 12, color: '#0F172A', marginTop: 2 },
  readonlyFooter: {
    marginTop: 6,
    paddingTop: 8,
    borderTopWidth: 1,
    borderTopColor: '#F1F5F9',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  readonlyText: { fontSize: 12, color: '#64748B', fontWeight: '600' },
  emptyBox: {
    alignItems: 'center',
    paddingVertical: 50,
    paddingHorizontal: 24,
    gap: 8,
  },
  emptyTitle: { fontSize: 16, fontWeight: '700', color: '#334155' },
  emptySub: { fontSize: 13, color: '#64748B', textAlign: 'center' },
});