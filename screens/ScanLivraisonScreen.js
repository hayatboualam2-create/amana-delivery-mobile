import React, { useState } from 'react';
import {
  View,
  Text,
  TextInput,
  TouchableOpacity,
  StyleSheet,
  ActivityIndicator,
  Alert,
  ScrollView,
  KeyboardAvoidingView,
  Platform,
  Image,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { CameraView } from 'expo-camera';
import * as ImagePicker from 'expo-image-picker';
import * as FileSystem from 'expo-file-system/legacy';
import { decode } from 'base64-arraybuffer';
import { supabase } from '../supabase';
import {
  ajouterLivraisonHorsLigne,
  rechercherColisEnCache,
  sauvegarderColisEnCache,
} from '../utils/offlineSync';

const BUCKET_NAME = 'preuves-photos';
const MAX_PHOTOS = 3;

export default function ScanLivraisonScreen({
  facteur,
  onRequestScan,
  isOnline = true,
  onOfflineSaved,
}) {
  const [codeEnvoi, setCodeEnvoi] = useState('');
  const [codeSecret, setCodeSecret] = useState('');
  const [photoUris, setPhotoUris] = useState([]);
  const [colisTrouve, setColisTrouve] = useState(null);

  const [searching, setSearching] = useState(false);
  const [scanningQr, setScanningQr] = useState(false);
  const [uploadingPhoto, setUploadingPhoto] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const currentFacteurId = facteur?.facteur_id ?? facteur?.id;
  const statutColisLower = (colisTrouve?.statut || '').toLowerCase();
  const estDejaLivre =
    statutColisLower === 'livré' || statutColisLower === 'livre';
  const livreParMemeFacteur = Boolean(
    colisTrouve &&
      estDejaLivre &&
      currentFacteurId != null &&
      String(colisTrouve.facteur_id) === String(currentFacteurId)
  );

  const cleanSecret = codeSecret.trim();
  const codeSecretValide = Boolean(
    colisTrouve &&
      !livreParMemeFacteur &&
      cleanSecret.length > 0 &&
      (!colisTrouve.code_secret_client ||
        String(colisTrouve.code_secret_client).trim() === cleanSecret)
  );

  const canTakePhoto = codeSecretValide && photoUris.length < MAX_PHOTOS;

  async function rechercherColisParCode(rawCode) {
    const cleanCode = (rawCode || '').trim();
    if (!cleanCode) {
      Alert.alert(
        'Code requis',
        'Veuillez scanner ou saisir le code d’envoi du colis.'
      );
      return;
    }

    setSearching(true);
    setColisTrouve(null);

    try {
      let data = null;

      if (isOnline) {
        const res = await supabase
          .from('colis')
          .select('*')
          .ilike('code_envoi', cleanCode)
          .maybeSingle();

        if (!res.error) {
          data = res.data;
        }

        if (!data) {
          const matchId =
            cleanCode.match(/\/colis\/(\d+)\/?$/i) || cleanCode.match(/^(\d+)$/);
          if (matchId && matchId[1]) {
            const resById = await supabase
              .from('colis')
              .select('*')
              .eq('colis_id', Number(matchId[1]))
              .maybeSingle();

            if (!resById.error) {
              data = resById.data;
            }
          }
        }

        if (data) {
          await sauvegarderColisEnCache([data]);
        }
      }

      if (!data) {
        data = await rechercherColisEnCache(cleanCode);
      }

      if (!data) {
        Alert.alert(
          'Colis introuvable',
          isOnline
            ? `Aucun colis trouvé avec le code "${cleanCode}".`
            : `Mode hors-ligne : colis "${cleanCode}" non présent dans le cache local.`
        );
        return;
      }

      setCodeEnvoi(data.code_envoi || cleanCode);
      setCodeSecret('');
      setPhotoUris([]);
      setColisTrouve(data);
    } catch (err) {
      const cached = await rechercherColisEnCache(cleanCode);
      if (cached) {
        setCodeEnvoi(cached.code_envoi || cleanCode);
        setCodeSecret('');
        setPhotoUris([]);
        setColisTrouve(cached);
      } else {
        Alert.alert(
          'Erreur',
          err?.message || 'Impossible de rechercher le colis.'
        );
      }
    } finally {
      setSearching(false);
    }
  }

  async function scannerQrDepuisPhoto() {
    try {
      const permission = await ImagePicker.requestCameraPermissionsAsync();
      if (!permission.granted) {
        Alert.alert(
          'Permission caméra requise',
          'Autorisez l’accès à la caméra pour scanner le QR code du colis.'
        );
        return;
      }

      const result = await ImagePicker.launchCameraAsync({
        mediaTypes: ['images'],
        quality: 0.8,
        allowsEditing: false,
      });

      if (result.canceled || !result.assets || result.assets.length === 0) {
        return;
      }

      setScanningQr(true);
      const uri = result.assets[0].uri;

      const barcodes = await CameraView.scanFromURLAsync(uri, [
        'qr',
        'code128',
        'code39',
        'ean13',
        'ean8',
      ]);

      const detected = barcodes?.[0]?.rawValue || barcodes?.[0]?.data;
      if (detected) {
        const cleanDetected = String(detected).trim();
        setCodeEnvoi(cleanDetected);
        await rechercherColisParCode(cleanDetected);
      } else {
        Alert.alert(
          'Aucun QR détecté',
          'Aucun QR code ou code-barres n’a été reconnu sur la photo.'
        );
      }
    } catch (err) {
      Alert.alert(
        'Erreur scan QR',
        err?.message || 'Impossible de lire le QR code sur la photo.'
      );
    } finally {
      setScanningQr(false);
    }
  }

  function ouvrirScannerQr() {
    if (onRequestScan) {
      onRequestScan((detectedCode) => {
        setCodeEnvoi(detectedCode);
        rechercherColisParCode(detectedCode);
      });
    } else {
      scannerQrDepuisPhoto();
    }
  }

  async function prendrePhotoPreuve() {
    if (!codeSecretValide) {
      Alert.alert(
        'Code confidentiel requis',
        'Saisissez et validez d’abord le code confidentiel du client pour débloquer la photo.'
      );
      return;
    }

    if (photoUris.length >= MAX_PHOTOS) {
      Alert.alert(
        'Limite atteinte',
        `Vous pouvez prendre au maximum ${MAX_PHOTOS} photos de preuve par livraison.`
      );
      return;
    }

    try {
      const permission = await ImagePicker.requestCameraPermissionsAsync();
      if (!permission.granted) {
        Alert.alert(
          'Permission caméra requise',
          'Autorisez l’accès à la caméra pour prendre une photo de preuve.'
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
        setPhotoUris((prev) => [...prev, newUri].slice(0, MAX_PHOTOS));
      }
    } catch (err) {
      Alert.alert(
        'Erreur caméra',
        err?.message || 'Impossible d’ouvrir la caméra.'
      );
    }
  }

  function supprimerPhotoAt(indexToRemove) {
    setPhotoUris((prev) => prev.filter((_, idx) => idx !== indexToRemove));
  }

  async function uploaderPhotoVersStorage(localUri, codeRef, indexSuffix = 0) {
    const ext = localUri.split('.').pop()?.toLowerCase() || 'jpg';
    const contentType = ext === 'png' ? 'image/png' : 'image/jpeg';
    const safeCode = (codeRef || 'COLIS').replace(/[^a-zA-Z0-9_-]/g, '_');
    const filePath = `livraisons/${safeCode}_${Date.now()}_${indexSuffix}.${ext}`;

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

  async function handleValiderLivraison() {
    if (!colisTrouve) {
      Alert.alert('Colis non chargé', 'Recherchez ou scannez d’abord un colis.');
      return;
    }

    if (livreParMemeFacteur) {
      Alert.alert(
        'Déjà livré par vous',
        'Ce colis est déjà livré. Vous pouvez ajouter ou modifier ses photos depuis « Livrés <24h ».'
      );
      return;
    }

    if (estDejaLivre) {
      Alert.alert('Déjà livré', 'Ce colis est déjà marqué comme livré.');
      return;
    }

    if (!cleanSecret) {
      Alert.alert(
        'Code confidentiel requis',
        'Demandez le code confidentiel au destinataire avant de valider.'
      );
      return;
    }

    if (!codeSecretValide) {
      Alert.alert(
        'Code confidentiel incorrect',
        'Le code saisi ne correspond pas au code secret du client.'
      );
      return;
    }

    setSubmitting(true);
    const now = new Date();
    const limite24h = new Date(now.getTime() + 24 * 60 * 60 * 1000);
    const activeFacteurId =
      facteur?.facteur_id ?? facteur?.id ?? colisTrouve.facteur_id;

    const enregistrerEnLocal = async () => {
      await ajouterLivraisonHorsLigne({
        colis_id: colisTrouve.colis_id,
        code_envoi: colisTrouve.code_envoi,
        facteur_id: activeFacteurId,
        date_livraison: now.toISOString(),
        date_limite_modification: limite24h.toISOString(),
        photo_uris: photoUris,
        colis_snapshot: colisTrouve,
      });

      if (onOfflineSaved) await onOfflineSaved();

      Alert.alert(
        'Livraison enregistrée hors-ligne',
        `Le colis ${colisTrouve.code_envoi} est tracé comme livré à ${now.toLocaleTimeString(
          'fr-FR',
          { hour: '2-digit', minute: '2-digit' }
        )}. Il sera synchronisé automatiquement dès le retour d'Internet.`
      );

      setCodeEnvoi('');
      setCodeSecret('');
      setPhotoUris([]);
      setColisTrouve(null);
    };

    try {
      if (!isOnline) {
        await enregistrerEnLocal();
        return;
      }

      const uploadedUrls = [];
      if (photoUris.length > 0) {
        setUploadingPhoto(true);
        for (let i = 0; i < photoUris.length; i++) {
          const publicPhotoUrl = await uploaderPhotoVersStorage(
            photoUris[i],
            colisTrouve.code_envoi,
            i + 1
          );
          uploadedUrls.push(publicPhotoUrl);
        }
        setUploadingPhoto(false);
      }

      const { data: preuveData, error: preuveError } = await supabase
        .from('preuves_livraison')
        .insert({
          colis_id: colisTrouve.colis_id,
          date_livraison: now.toISOString(),
          date_limite_modification: limite24h.toISOString(),
          statut_validation: 'VALIDE',
        })
        .select()
        .single();

      if (preuveError) throw preuveError;

      if (preuveData?.preuve_id && uploadedUrls.length > 0) {
        const rowsToInsert = uploadedUrls.map((publicPhotoUrl) => ({
          preuve_id: preuveData.preuve_id,
          photo_url: publicPhotoUrl,
          created_at: now.toISOString(),
        }));

        const { error: photoError } = await supabase
          .from('photos_preuve')
          .insert(rowsToInsert);

        if (photoError) throw photoError;
      }

      const { error: colisError } = await supabase
        .from('colis')
        .update({
          statut: 'Livré',
          facteur_id: activeFacteurId,
        })
        .eq('colis_id', colisTrouve.colis_id);

      if (colisError) throw colisError;

      const resumePhotos =
        uploadedUrls.length > 0
          ? `avec ${uploadedUrls.length} photo(s) de preuve`
          : 'sans photo (ajout possible pendant 24h dans « Livrés <24h »)';

      Alert.alert(
        'Livraison validée',
        `Le colis ${colisTrouve.code_envoi} est marqué comme livré ${resumePhotos}.`
      );

      setCodeEnvoi('');
      setCodeSecret('');
      setPhotoUris([]);
      setColisTrouve(null);
    } catch {
      await enregistrerEnLocal();
    } finally {
      setUploadingPhoto(false);
      setSubmitting(false);
    }
  }

  const remainingPhotos = MAX_PHOTOS - photoUris.length;

  return (
    <View style={styles.screen}>
      <KeyboardAvoidingView
        style={styles.flexOne}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      >
        <ScrollView
          contentContainerStyle={styles.content}
          keyboardShouldPersistTaps="handled"
        >
          <View style={styles.headerCard}>
            <View style={styles.iconCircle}>
              <Ionicons name="qr-code" size={28} color="#26297D" />
            </View>
            <Text style={styles.title}>Scan &amp; Validation Livraison</Text>
            <Text style={styles.subtitle}>
              Scannez le QR du colis, vérifiez le code client et ajoutez
              jusqu’à 3 photos (optionnel, modifiables sous 24h).
            </Text>
          </View>

          <View style={styles.card}>
            <Text style={styles.label}>1. Code d’envoi (QR Code)</Text>
            <View style={styles.rowInput}>
              <TextInput
                style={styles.inputFlex}
                placeholder="Ex: AMN-2026-001"
                placeholderTextColor="#94A3B8"
                value={codeEnvoi}
                onChangeText={setCodeEnvoi}
                autoCapitalize="characters"
              />
              <TouchableOpacity
                style={styles.scanIconBtn}
                onPress={ouvrirScannerQr}
                disabled={scanningQr}
                activeOpacity={0.85}
              >
                {scanningQr ? (
                  <ActivityIndicator size="small" color="#FFFFFF" />
                ) : (
                  <Ionicons name="qr-code-outline" size={22} color="#FFFFFF" />
                )}
              </TouchableOpacity>
              <TouchableOpacity
                style={styles.secondaryBtn}
                onPress={() => rechercherColisParCode(codeEnvoi)}
                disabled={searching}
              >
                {searching ? (
                  <ActivityIndicator size="small" color="#FFFFFF" />
                ) : (
                  <Text style={styles.secondaryBtnText}>Vérifier</Text>
                )}
              </TouchableOpacity>
            </View>

            {colisTrouve && (
              <View style={styles.colisBox}>
                <Text style={styles.colisTitle}>
                  Colis : {colisTrouve.code_envoi} (
                  {colisTrouve.statut || 'En cours'})
                </Text>
                <Text style={styles.colisMeta}>
                  Destinataire : {colisTrouve.destinataire_nom || '—'}
                </Text>
                <Text style={styles.colisMeta}>
                  Adresse : {colisTrouve.adresse || '—'}
                </Text>
                {livreParMemeFacteur && (
                  <Text style={styles.alreadyDeliveredNote}>
                    Déjà livré par vous : code confidentiel non requis. Ajoutez ou
                    modifiez les photos dans « Livrés &lt;24h ».
                  </Text>
                )}
              </View>
            )}

            {!livreParMemeFacteur && (
              <>
                <Text style={styles.label}>2. Code confidentiel client</Text>
                <TextInput
                  style={styles.input}
                  placeholder="Code communiqué au client au dépôt"
                  placeholderTextColor="#94A3B8"
                  value={codeSecret}
                  onChangeText={setCodeSecret}
                  keyboardType="number-pad"
                />
                {colisTrouve && cleanSecret.length > 0 && !codeSecretValide && (
                  <Text style={styles.errorHelper}>
                    Code confidentiel incorrect pour ce colis.
                  </Text>
                )}
                {codeSecretValide && (
                  <Text style={styles.validHelper}>
                    Code confidentiel vérifié — vous pouvez valider ou ajouter
                    des photos.
                  </Text>
                )}

                <Text style={styles.label}>
                  3. Photos de preuve (optionnel, {photoUris.length}/{MAX_PHOTOS})
                </Text>
                <TouchableOpacity
                  style={[
                    styles.photoBtn,
                    !canTakePhoto && styles.photoBtnDisabled,
                  ]}
                  onPress={prendrePhotoPreuve}
                  disabled={!canTakePhoto}
                  activeOpacity={0.85}
                >
                  <Ionicons
                    name="camera-outline"
                    size={19}
                    color={canTakePhoto ? '#26297D' : '#94A3B8'}
                  />
                  <Text
                    style={[
                      styles.photoBtnText,
                      !canTakePhoto && styles.photoBtnTextDisabled,
                    ]}
                    numberOfLines={1}
                    adjustsFontSizeToFit
                  >
                    {!codeSecretValide
                      ? 'Code confidentiel requis'
                      : remainingPhotos > 0
                      ? `Prendre une photo (${remainingPhotos} restante${
                          remainingPhotos > 1 ? 's' : ''
                        })`
                      : `Maximum de ${MAX_PHOTOS} photos atteint`}
                  </Text>
                </TouchableOpacity>

                {photoUris.length > 0 && (
                  <View style={styles.photosList}>
                    {photoUris.map((uri, index) => (
                      <View key={`${uri}_${index}`} style={styles.previewBox}>
                        <Image
                          source={{ uri }}
                          style={styles.previewImage}
                        />
                        <View style={styles.previewFooter}>
                          <Text style={styles.photoIndexText}>
                            Photo {index + 1}
                          </Text>
                          <TouchableOpacity
                            style={styles.removePhotoBtn}
                            onPress={() => supprimerPhotoAt(index)}
                          >
                            <Ionicons
                              name="trash-outline"
                              size={16}
                              color="#DC2626"
                            />
                            <Text style={styles.removePhotoText}>Supprimer</Text>
                          </TouchableOpacity>
                        </View>
                      </View>
                    ))}
                  </View>
                )}

                <TouchableOpacity
                  style={[styles.primaryBtn, submitting && styles.disabledBtn]}
                  onPress={handleValiderLivraison}
                  disabled={submitting}
                  activeOpacity={0.85}
                >
                  {submitting ? (
                    <View style={styles.submittingRow}>
                      <ActivityIndicator color="#FFFFFF" />
                      <Text style={styles.primaryBtnText}>
                        {uploadingPhoto
                          ? 'Envoi des photos...'
                          : 'Validation en cours...'}
                      </Text>
                    </View>
                  ) : (
                    <>
                      <Ionicons
                        name="checkmark-circle-outline"
                        size={20}
                        color="#FFFFFF"
                      />
                      <Text style={styles.primaryBtnText}>
                        Valider la livraison
                      </Text>
                    </>
                  )}
                </TouchableOpacity>
              </>
            )}
          </View>
        </ScrollView>
      </KeyboardAvoidingView>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: '#F4F6FA' },
  flexOne: { flex: 1 },
  content: {
    padding: 18,
    paddingTop: Platform.OS === 'android' ? 36 : 48,
    paddingBottom: 30,
  },
  headerCard: {
    backgroundColor: '#FFFFFF',
    borderRadius: 18,
    padding: 18,
    alignItems: 'center',
    marginBottom: 14,
    borderWidth: 1,
    borderColor: '#E2E8F0',
  },
  iconCircle: {
    width: 52,
    height: 52,
    borderRadius: 16,
    backgroundColor: '#EEF2FF',
    justifyContent: 'center',
    alignItems: 'center',
    marginBottom: 8,
  },
  title: {
    fontSize: 19,
    fontWeight: '800',
    color: '#26297D',
    textAlign: 'center',
  },
  subtitle: {
    fontSize: 13,
    color: '#64748B',
    textAlign: 'center',
    marginTop: 4,
    lineHeight: 18,
  },
  card: {
    backgroundColor: '#FFFFFF',
    borderRadius: 18,
    padding: 18,
    borderWidth: 1,
    borderColor: '#E2E8F0',
  },
  label: {
    fontSize: 13,
    fontWeight: '700',
    color: '#334155',
    marginBottom: 8,
    marginTop: 12,
  },
  rowInput: { flexDirection: 'row', gap: 8, alignItems: 'center' },
  inputFlex: {
    flex: 1,
    height: 48,
    backgroundColor: '#F8FAFC',
    borderWidth: 1.5,
    borderColor: '#E2E8F0',
    borderRadius: 12,
    paddingHorizontal: 14,
    fontSize: 14,
    color: '#0F172A',
  },
  input: {
    height: 48,
    backgroundColor: '#F8FAFC',
    borderWidth: 1.5,
    borderColor: '#E2E8F0',
    borderRadius: 12,
    paddingHorizontal: 14,
    fontSize: 14,
    color: '#0F172A',
  },
  errorHelper: {
    marginTop: 6,
    fontSize: 12,
    fontWeight: '600',
    color: '#DC2626',
  },
  validHelper: {
    marginTop: 6,
    fontSize: 12,
    fontWeight: '600',
    color: '#15803D',
  },
  scanIconBtn: {
    width: 48,
    height: 48,
    borderRadius: 12,
    backgroundColor: '#E56723',
    justifyContent: 'center',
    alignItems: 'center',
  },
  secondaryBtn: {
    height: 48,
    paddingHorizontal: 14,
    borderRadius: 12,
    backgroundColor: '#26297D',
    justifyContent: 'center',
    alignItems: 'center',
  },
  secondaryBtnText: { color: '#FFFFFF', fontWeight: '700', fontSize: 13 },
  colisBox: {
    marginTop: 12,
    backgroundColor: '#FFF7ED',
    borderWidth: 1,
    borderColor: '#FED7AA',
    borderRadius: 12,
    padding: 12,
  },
  colisTitle: {
    fontSize: 14,
    fontWeight: '800',
    color: '#26297D',
    marginBottom: 4,
  },
  colisMeta: { fontSize: 12, color: '#334155', marginTop: 2 },
  alreadyDeliveredNote: {
    marginTop: 8,
    fontSize: 12,
    fontWeight: '700',
    color: '#B45309',
  },
  photoBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    minHeight: 48,
    paddingHorizontal: 14,
    borderRadius: 12,
    borderWidth: 1.5,
    borderColor: '#26297D',
    backgroundColor: '#EEF2FF',
  },
  photoBtnDisabled: {
    borderColor: '#CBD5E1',
    backgroundColor: '#E2E8F0',
  },
  photoBtnText: {
    color: '#26297D',
    fontWeight: '700',
    fontSize: 13.5,
    flexShrink: 1,
  },
  photoBtnTextDisabled: {
    color: '#94A3B8',
    fontSize: 13,
    fontWeight: '600',
  },
  photosList: { marginTop: 12, gap: 10 },
  previewBox: {
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    backgroundColor: '#F8FAFC',
    padding: 10,
  },
  previewImage: {
    width: '100%',
    height: 170,
    borderRadius: 10,
  },
  previewFooter: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginTop: 8,
  },
  photoIndexText: { fontSize: 12, fontWeight: '700', color: '#26297D' },
  removePhotoBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingVertical: 2,
  },
  removePhotoText: { color: '#DC2626', fontSize: 12, fontWeight: '700' },
  primaryBtn: {
    flexDirection: 'row',
    gap: 8,
    marginTop: 20,
    height: 50,
    borderRadius: 12,
    backgroundColor: '#E56723',
    justifyContent: 'center',
    alignItems: 'center',
  },
  submittingRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  primaryBtnText: { color: '#FFFFFF', fontSize: 15, fontWeight: '700' },
  disabledBtn: { opacity: 0.7 },
});