import React, { useCallback, useEffect, useState } from 'react';
import {
  View,
  Text,
  TextInput,
  TouchableOpacity,
  StyleSheet,
  Image,
  ScrollView,
  RefreshControl,
  StatusBar,
  Platform,
  Modal,
  Alert,
  ActivityIndicator,
} from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { Ionicons } from '@expo/vector-icons';
import { supabase } from '../supabase';

const STATS_CACHE_PREFIX = '@amana_profil_stats_';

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

export default function ProfilFacteurScreen({
  facteur,
  onLogout,
  onFacteurUpdated,
  onWorkBlockChange,
}) {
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

  // Règle des 24h : souple pendant 24h, bloquant + modal auto après expiration
  const isDeadlineExpired = Boolean(
    facteur?.must_change_password &&
      facteur?.activation_deadline &&
      new Date(facteur.activation_deadline).getTime() <= Date.now()
  );

  // Travail bloqué uniquement si le changement est requis ET que les 24h sont dépassées
  const isWorkBlocked = isDeadlineExpired;

  // Ouverture automatique de la fiche de changement dès que les 24h sont dépassées
  const forcePasswordModal = isDeadlineExpired;

  // États changement de mot de passe
  const [pwdModalVisible, setPwdModalVisible] = useState(forcePasswordModal);
  const [oldPassword, setOldPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPasswords, setShowPasswords] = useState(false);
  const [changingPwd, setChangingPwd] = useState(false);

  useEffect(() => {
    if (forcePasswordModal) {
      setPwdModalVisible(true);
    }
  }, [forcePasswordModal]);

  useEffect(() => {
    if (typeof onWorkBlockChange === 'function') {
      onWorkBlockChange(isWorkBlocked);
    }
  }, [isWorkBlocked, onWorkBlockChange]);

  const chargerStats = useCallback(async () => {
    if (!facteurId) {
      setStats({ moins24h: 0, plus24h: 0 });
      setRefreshing(false);
      return;
    }

    const cacheKey = `${STATS_CACHE_PREFIX}${facteurId}`;

    try {
      const cachedRaw = await AsyncStorage.getItem(cacheKey);
      if (cachedRaw) {
        const cachedStats = JSON.parse(cachedRaw);
        if (
          typeof cachedStats?.moins24h === 'number' &&
          typeof cachedStats?.plus24h === 'number'
        ) {
          setStats({
            moins24h: cachedStats.moins24h,
            plus24h: cachedStats.plus24h,
          });
        }
      }
    } catch {
      // Ignorer si lecture cache impossible
    }

    try {
      const { data: mesColis, error: colisError } = await supabase
        .from('colis')
        .select('colis_id')
        .eq('facteur_id', Number(facteurId));

      if (colisError) throw colisError;

      if (!mesColis || mesColis.length === 0) {
        const emptyStats = { moins24h: 0, plus24h: 0 };
        setStats(emptyStats);
        await AsyncStorage.setItem(cacheKey, JSON.stringify(emptyStats));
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

      const nextStats = { moins24h, plus24h };
      setStats(nextStats);
      await AsyncStorage.setItem(cacheKey, JSON.stringify(nextStats));
    } catch (err) {
      if (!isNetworkFailure(err)) {
        console.warn('Stats profil indisponibles :', err?.message || err);
      }
    } finally {
      setRefreshing(false);
    }
  }, [facteurId]);

  useEffect(() => {
    chargerStats();
  }, [chargerStats]);

  function fermerModalMotDePasse() {
    if (forcePasswordModal) {
      Alert.alert(
        'Délai de 24h dépassé',
        'Le délai de 24h pour changer votre mot de passe est dépassé. Veuillez définir un mot de passe personnel pour débloquer votre travail.'
      );
      return;
    }
    setPwdModalVisible(false);
    setOldPassword('');
    setNewPassword('');
    setConfirmPassword('');
  }

  async function handleChangerMotDePasse() {
    const cleanOld = oldPassword.trim();
    const cleanNew = newPassword.trim();
    const cleanConfirm = confirmPassword.trim();

    if (!cleanOld || !cleanNew || !cleanConfirm) {
      Alert.alert('Champs requis', 'Veuillez remplir tous les champs.');
      return;
    }

    if (cleanNew.length < 6) {
      Alert.alert(
        'Mot de passe trop court',
        'Le nouveau mot de passe doit contenir au moins 6 caractères.'
      );
      return;
    }

    if (cleanNew !== cleanConfirm) {
      Alert.alert(
        'Confirmation invalide',
        'Le nouveau mot de passe et sa confirmation ne correspondent pas.'
      );
      return;
    }

    setChangingPwd(true);
    try {
      const { data: res, error } = await supabase.rpc(
        'changer_mot_de_passe_facteur',
        {
          p_facteur_id: Number(facteurId),
          p_ancien_password: cleanOld,
          p_nouveau_password: cleanNew,
        }
      );

      if (error) {
        if (isNetworkFailure(error)) {
          Alert.alert(
            'Connexion requise',
            'Le changement de mot de passe nécessite une connexion Internet.'
          );
        } else {
          Alert.alert('Erreur serveur', error.message);
        }
        return;
      }

      if (!res || !res.ok) {
        Alert.alert(
          'Modification refusée',
          res?.message || 'Impossible de modifier le mot de passe.'
        );
        return;
      }

      const updatedFacteur = {
        ...facteur,
        must_change_password: false,
        activation_deadline: null,
      };
      await AsyncStorage.setItem(
        'facteur_session',
        JSON.stringify(updatedFacteur)
      );
      if (onFacteurUpdated) {
        onFacteurUpdated(updatedFacteur);
      }

      setPwdModalVisible(false);
      setOldPassword('');
      setNewPassword('');
      setConfirmPassword('');
      Alert.alert('Succès', 'Votre mot de passe personnel a été mis à jour.');
    } catch (err) {
      if (isNetworkFailure(err)) {
        Alert.alert(
          'Connexion requise',
          'Le changement de mot de passe nécessite une connexion Internet.'
        );
      } else {
        Alert.alert(
          'Erreur',
          err?.message || 'Erreur lors de la mise à jour du mot de passe.'
        );
      }
    } finally {
      setChangingPwd(false);
    }
  }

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

      {/* Bandeau d'alerte si le délai de 24h est expiré et le travail bloqué */}
      {isWorkBlocked && (
        <View style={styles.blockedBanner}>
          <Ionicons name="warning-outline" size={20} color="#B91C1C" />
          <View style={styles.blockedBannerTextBox}>
            <Text style={styles.blockedBannerTitle}>
              Activité bloquée (délai de 24h dépassé)
            </Text>
            <Text style={styles.blockedBannerDesc}>
              Changez votre mot de passe personnel pour reprendre vos tournées et scans.
            </Text>
          </View>
        </View>
      )}

      {/* Rappel discret si changement recommandé avant 24h */}
      {Boolean(facteur?.must_change_password) && !isDeadlineExpired && (
        <View style={styles.reminderBanner}>
          <Ionicons name="time-outline" size={18} color="#92400E" />
          <Text style={styles.reminderBannerText}>
            Code provisoire actif : pensez à définir votre mot de passe personnel avant l'expiration des 24h.
          </Text>
        </View>
      )}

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

        {/* Bouton Changer mot de passe */}
        <TouchableOpacity
          style={styles.changePwdButton}
          onPress={() => setPwdModalVisible(true)}
          activeOpacity={0.85}
        >
          <Ionicons name="key-outline" size={18} color="#26297D" />
          <Text style={styles.changePwdButtonText}>
            Changer mon mot de passe
          </Text>
        </TouchableOpacity>

        {/* Bouton Déconnexion */}
        <TouchableOpacity
          style={styles.logoutButton}
          onPress={onLogout}
          activeOpacity={0.85}
        >
          <Ionicons name="log-out-outline" size={19} color="#FFFFFF" />
          <Text style={styles.logoutButtonText}>Se déconnecter</Text>
        </TouchableOpacity>
      </View>

      {/* Modal Changement de mot de passe */}
      <Modal
        visible={pwdModalVisible}
        transparent
        animationType="slide"
        onRequestClose={fermerModalMotDePasse}
      >
        <View style={styles.modalBackdrop}>
          <View style={styles.modalCard}>
            <View style={styles.modalHeader}>
              <Ionicons name="shield-checkmark" size={22} color="#26297D" />
              <Text style={styles.modalTitle}>
                {forcePasswordModal
                  ? 'Changement obligatoire (24h dépassées)'
                  : 'Modifier le mot de passe'}
              </Text>
            </View>

            <Text style={styles.modalAccountLabel}>
              Compte concerné : {facteur?.matricule || '—'}
            </Text>

            <Text style={styles.modalHint}>
              {forcePasswordModal
                ? 'Le délai de 24h est écoulé et votre travail est bloqué. Définissez votre mot de passe personnel (minimum 6 caractères).'
                : facteur?.must_change_password
                ? 'Vous pouvez changer votre code provisoire dès maintenant ou avant 24h (minimum 6 caractères).'
                : 'Saisissez votre mot de passe actuel puis votre nouveau mot de passe.'}
            </Text>

            <Text style={styles.inputLabel}>Mot de passe actuel</Text>
            <TextInput
              style={styles.modalInput}
              placeholder="••••••••"
              placeholderTextColor="#94A3B8"
              secureTextEntry={!showPasswords}
              value={oldPassword}
              onChangeText={setOldPassword}
              editable={!changingPwd}
            />

            <Text style={styles.inputLabel}>Nouveau mot de passe</Text>
            <TextInput
              style={styles.modalInput}
              placeholder="Minimum 6 caractères"
              placeholderTextColor="#94A3B8"
              secureTextEntry={!showPasswords}
              value={newPassword}
              onChangeText={setNewPassword}
              editable={!changingPwd}
            />

            <Text style={styles.inputLabel}>Confirmer le nouveau</Text>
            <TextInput
              style={styles.modalInput}
              placeholder="Retapez le nouveau mot de passe"
              placeholderTextColor="#94A3B8"
              secureTextEntry={!showPasswords}
              value={confirmPassword}
              onChangeText={setConfirmPassword}
              editable={!changingPwd}
            />

            <TouchableOpacity
              style={styles.togglePwdRow}
              onPress={() => setShowPasswords(!showPasswords)}
            >
              <Ionicons
                name={showPasswords ? 'eye-off-outline' : 'eye-outline'}
                size={18}
                color="#475569"
              />
              <Text style={styles.togglePwdText}>
                {showPasswords
                  ? 'Masquer les mots de passe'
                  : 'Afficher les mots de passe'}
              </Text>
            </TouchableOpacity>

            <View style={styles.modalActions}>
              {!forcePasswordModal ? (
                <TouchableOpacity
                  style={styles.cancelBtn}
                  onPress={fermerModalMotDePasse}
                  disabled={changingPwd}
                >
                  <Text style={styles.cancelBtnText}>Annuler</Text>
                </TouchableOpacity>
              ) : (
                onLogout && (
                  <TouchableOpacity
                    style={styles.cancelBtn}
                    onPress={() => {
                      setPwdModalVisible(false);
                      onLogout();
                    }}
                    disabled={changingPwd}
                  >
                    <Text style={styles.cancelBtnText}>Se déconnecter</Text>
                  </TouchableOpacity>
                )
              )}

              <TouchableOpacity
                style={styles.saveBtn}
                onPress={handleChangerMotDePasse}
                disabled={changingPwd}
              >
                {changingPwd ? (
                  <ActivityIndicator size="small" color="#FFFFFF" />
                ) : (
                  <Text style={styles.saveBtnText}>Enregistrer</Text>
                )}
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>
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
  blockedBanner: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 10,
    backgroundColor: '#FEF2F2',
    borderWidth: 1,
    borderColor: '#FECACA',
    borderRadius: 14,
    padding: 12,
    marginBottom: 14,
  },
  blockedBannerTextBox: {
    flex: 1,
  },
  blockedBannerTitle: {
    fontSize: 13,
    fontWeight: '800',
    color: '#B91C1C',
  },
  blockedBannerDesc: {
    fontSize: 12,
    color: '#991B1B',
    marginTop: 2,
    lineHeight: 16,
  },
  reminderBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: '#FFFBEB',
    borderWidth: 1,
    borderColor: '#FDE68A',
    borderRadius: 14,
    padding: 12,
    marginBottom: 14,
  },
  reminderBannerText: {
    flex: 1,
    fontSize: 12,
    color: '#92400E',
    fontWeight: '600',
    lineHeight: 16,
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
    marginBottom: 16,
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
  changePwdButton: {
    flexDirection: 'row',
    backgroundColor: '#EEF2FF',
    borderWidth: 1,
    borderColor: '#C7D2FE',
    height: 46,
    borderRadius: 12,
    justifyContent: 'center',
    alignItems: 'center',
    marginBottom: 12,
  },
  changePwdButtonText: {
    color: '#26297D',
    fontSize: 14,
    fontWeight: '700',
    marginLeft: 8,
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
  modalBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(15, 23, 42, 0.5)',
    justifyContent: 'center',
    padding: 20,
  },
  modalCard: {
    backgroundColor: '#FFFFFF',
    borderRadius: 18,
    padding: 20,
  },
  modalHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginBottom: 4,
  },
  modalTitle: {
    fontSize: 17,
    fontWeight: '800',
    color: '#26297D',
    flexShrink: 1,
  },
  modalAccountLabel: {
    fontSize: 12,
    fontWeight: '700',
    color: '#26297D',
    marginBottom: 6,
  },
  modalHint: {
    fontSize: 12,
    color: '#64748B',
    marginBottom: 14,
    lineHeight: 17,
  },
  inputLabel: {
    fontSize: 12,
    fontWeight: '700',
    color: '#334155',
    marginBottom: 6,
  },
  modalInput: {
    backgroundColor: '#F8FAFC',
    borderWidth: 1,
    borderColor: '#CBD5E1',
    borderRadius: 10,
    paddingHorizontal: 12,
    height: 44,
    fontSize: 14,
    color: '#0F172A',
    marginBottom: 12,
  },
  togglePwdRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    marginBottom: 16,
  },
  togglePwdText: {
    fontSize: 12,
    color: '#475569',
    fontWeight: '600',
  },
  modalActions: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    gap: 10,
  },
  cancelBtn: {
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderRadius: 10,
    backgroundColor: '#E2E8F0',
  },
  cancelBtnText: {
    color: '#334155',
    fontWeight: '700',
    fontSize: 13,
  },
  saveBtn: {
    paddingHorizontal: 18,
    paddingVertical: 10,
    borderRadius: 10,
    backgroundColor: '#E56723',
    minWidth: 110,
    alignItems: 'center',
  },
  saveBtnText: {
    color: '#FFFFFF',
    fontWeight: '700',
    fontSize: 13,
  },
});