import React, { useCallback, useEffect, useState } from 'react';
import {
  View,
  Text,
  TouchableOpacity,
  StyleSheet,
  Image,
  ScrollView,
  RefreshControl,
  StatusBar,
  Platform,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { supabase } from '../supabase';

export default function ProfilFacteurScreen({ facteur, onLogout }) {
  const facteurId = facteur?.facteur_id ?? facteur?.id;

  const fullName =
    [facteur?.prenom, facteur?.nom].filter(Boolean).join(' ') ||
    facteur?.nom_complet ||
    'Facteur Amana';

  const telephone = facteur?.telephone || facteur?.tel || '—';
  const agenceZone =
    facteur?.agence_zone || facteur?.agence || facteur?.zone || '—';

  const [stats, setStats] = useState({
    moins24h: 0,
    plus24h: 0,
  });
  const [refreshing, setRefreshing] = useState(false);

  const chargerStats = useCallback(async () => {
    if (!facteurId) {
      setStats({ moins24h: 0, plus24h: 0 });
      setRefreshing(false);
      return;
    }

    try {
      const { data: mesColis, error: colisError } = await supabase
        .from('colis')
        .select('colis_id')
        .eq('facteur_id', Number(facteurId));

      if (colisError) throw colisError;

      if (!mesColis || mesColis.length === 0) {
        setStats({ moins24h: 0, plus24h: 0 });
        return;
      }

      const colisIds = mesColis.map((c) => c.colis_id);

      const { data: preuves, error: preuvesError } = await supabase
        .from('preuves_livraison')
        .select('preuve_id, date_limite_modification')
        .in('colis_id', colisIds);

      if (preuvesError) throw preuvesError;

      const nowMs = Date.now();
      let moins24h = 0;
      let plus24h = 0;

      (preuves || []).forEach((p) => {
        if (new Date(p.date_limite_modification).getTime() > nowMs) {
          moins24h += 1;
        } else {
          plus24h += 1;
        }
      });

      setStats({ moins24h, plus24h });
    } catch (err) {
      console.error('Erreur chargement stats profil :', err);
    } finally {
      setRefreshing(false);
    }
  }, [facteurId]);

  useEffect(() => {
    chargerStats();
  }, [chargerStats]);

  return (
    <ScrollView
      style={styles.screen}
      contentContainerStyle={styles.content}
      refreshControl={
        <RefreshControl
          refreshing={refreshing}
          onRefresh={() => {
            setRefreshing(true);
            chargerStats();
          }}
          colors={['#E56723']}
        />
      }
    >
      <StatusBar barStyle="dark-content" backgroundColor="#FFFFFF" />

      {/* En-tête avec logo Amana */}
      <View style={styles.topCard}>
        <Image
          source={require('../assets/amanadeliv.jpg')}
          style={styles.logoImage}
          resizeMode="contain"
        />
        <View style={styles.badge}>
          <Ionicons name="checkmark-circle" size={14} color="#E56723" />
          <Text style={styles.badgeText}>PROFIL FACTEUR • SESSION ACTIVE</Text>
        </View>
      </View>

      {/* Carte Infos Facteur */}
      <View style={styles.welcomeCard}>
        <Text style={styles.welcomeLabel}>Bienvenue,</Text>
        <Text style={styles.welcomeName}>{fullName}</Text>

        <View style={styles.statsRow}>
          <View style={styles.statBox}>
            <Text style={styles.statValue}>{stats.moins24h}</Text>
            <Text style={styles.statLabel}>Livrés &lt; 24h</Text>
          </View>
          <View style={styles.statBox}>
            <Text style={styles.statValue}>{stats.plus24h}</Text>
            <Text style={styles.statLabel}>Historique (&gt; 24h)</Text>
          </View>
        </View>

        <View style={styles.infoBox}>
          <View style={styles.infoRow}>
            <View style={styles.infoLeft}>
              <Ionicons name="id-card-outline" size={18} color="#26297D" />
              <Text style={styles.infoLabel}>Matricule</Text>
            </View>
            <Text style={styles.infoValue}>{facteur?.matricule || '—'}</Text>
          </View>

          <View style={styles.divider} />

          <View style={styles.infoRow}>
            <View style={styles.infoLeft}>
              <Ionicons name="call-outline" size={18} color="#26297D" />
              <Text style={styles.infoLabel}>Téléphone</Text>
            </View>
            <Text style={styles.infoValue}>{telephone}</Text>
          </View>

          <View style={styles.divider} />

          <View style={styles.infoRow}>
            <View style={styles.infoLeft}>
              <Ionicons name="business-outline" size={18} color="#26297D" />
              <Text style={styles.infoLabel}>Agence / Zone</Text>
            </View>
            <Text style={styles.infoValue}>{agenceZone}</Text>
          </View>

          <View style={styles.divider} />

          <View style={styles.infoRow}>
            <View style={styles.infoLeft}>
              <Ionicons name="phone-portrait-outline" size={18} color="#26297D" />
              <Text style={styles.infoLabel}>Appareil lié</Text>
            </View>
            <Text style={styles.infoValueMono} numberOfLines={1}>
              {facteur?.device_id || 'Non renseigné'}
            </Text>
          </View>
        </View>

        <TouchableOpacity
          style={styles.logoutButton}
          onPress={onLogout}
          activeOpacity={0.85}
        >
          <Ionicons name="log-out-outline" size={19} color="#FFFFFF" />
          <Text style={styles.logoutButtonText}>Se déconnecter</Text>
        </TouchableOpacity>
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    backgroundColor: '#F4F6FA',
  },
  content: {
    flexGrow: 1,
    justifyContent: 'center',
    paddingHorizontal: 20,
    paddingTop: Platform.OS === 'android' ? 28 : 40,
    paddingBottom: 20,
  },
  topCard: {
    backgroundColor: '#FFFFFF',
    borderRadius: 22,
    paddingVertical: 18,
    paddingHorizontal: 20,
    alignItems: 'center',
    marginBottom: 16,
    shadowColor: '#0F172A',
    shadowOffset: { width: 0, height: 6 },
    shadowOpacity: 0.06,
    shadowRadius: 14,
    elevation: 4,
  },
  logoImage: {
    width: '82%',
    height: 76,
  },
  badge: {
    flexDirection: 'row',
    alignItems: 'center',
    marginTop: 8,
    backgroundColor: '#FFF7ED',
    borderWidth: 1,
    borderColor: '#FED7AA',
    paddingHorizontal: 12,
    paddingVertical: 5,
    borderRadius: 999,
  },
  badgeText: {
    fontSize: 11,
    fontWeight: '700',
    color: '#E56723',
    marginLeft: 6,
    letterSpacing: 0.5,
  },
  welcomeCard: {
    backgroundColor: '#FFFFFF',
    borderRadius: 22,
    padding: 24,
    shadowColor: '#0F172A',
    shadowOffset: { width: 0, height: 10 },
    shadowOpacity: 0.08,
    shadowRadius: 20,
    elevation: 6,
  },
  welcomeLabel: {
    fontSize: 15,
    color: '#64748B',
    fontWeight: '500',
  },
  welcomeName: {
    fontSize: 25,
    fontWeight: '800',
    color: '#26297D',
    marginTop: 2,
    marginBottom: 16,
  },
  statsRow: {
    flexDirection: 'row',
    gap: 10,
    marginBottom: 16,
  },
  statBox: {
    flex: 1,
    backgroundColor: '#F8FAFC',
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    paddingVertical: 10,
    alignItems: 'center',
  },
  statValue: {
    fontSize: 18,
    fontWeight: '800',
    color: '#26297D',
  },
  statLabel: {
    fontSize: 11,
    fontWeight: '600',
    color: '#64748B',
    marginTop: 2,
  },
  infoBox: {
    backgroundColor: '#F8FAFC',
    borderRadius: 14,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    padding: 14,
    marginBottom: 22,
  },
  infoRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: 4,
  },
  infoLeft: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  infoLabel: {
    fontSize: 14,
    color: '#334155',
    fontWeight: '600',
    marginLeft: 8,
  },
  infoValue: {
    fontSize: 14,
    fontWeight: '700',
    color: '#0F172A',
  },
  infoValueMono: {
    maxWidth: 155,
    fontSize: 12,
    fontWeight: '600',
    color: '#475569',
  },
  divider: {
    height: 1,
    backgroundColor: '#E2E8F0',
    marginVertical: 10,
  },
  logoutButton: {
    flexDirection: 'row',
    backgroundColor: '#E56723',
    height: 50,
    borderRadius: 12,
    justifyContent: 'center',
    alignItems: 'center',
    shadowColor: '#E56723',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.25,
    shadowRadius: 8,
    elevation: 4,
  },
  logoutButtonText: {
    color: '#FFFFFF',
    fontSize: 15,
    fontWeight: '700',
    marginLeft: 8,
  },
});