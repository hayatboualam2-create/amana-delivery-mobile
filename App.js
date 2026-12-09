import React, { useCallback, useEffect, useState } from 'react';
import {
  View,
  Text,
  TouchableOpacity,
  StyleSheet,
  ActivityIndicator,
  Platform,
  Alert,
  Dimensions,
} from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import NetInfo from '@react-native-community/netinfo';
import { Ionicons } from '@expo/vector-icons';
import { CameraView, useCameraPermissions } from 'expo-camera';
import { supabase } from './supabase';
import {
  getPendingLivraisons,
  sauvegarderColisEnCache,
  synchroniserLivraisonsEnAttente,
} from './utils/offlineSync';

import LoginScreen from './screens/LoginScreen';
import HistoriqueScreen from './screens/HistoriqueScreen';
import ColisLivresScreen from './screens/ColisLivresScreen';
import ScanLivraisonScreen from './screens/ScanLivraisonScreen';
import ProfilFacteurScreen from './screens/ProfilFacteurScreen';

const { width: SCREEN_WIDTH, height: SCREEN_HEIGHT } = Dimensions.get('window');

const TABS = [
  { key: 'scan', label: 'Scan', icon: 'qr-code-outline', activeIcon: 'qr-code' },
  { key: 'livres', label: 'Livrés <24h', icon: 'time-outline', activeIcon: 'time' },
  { key: 'historique', label: 'Historique', icon: 'archive-outline', activeIcon: 'archive' },
  { key: 'profil', label: 'Profil', icon: 'person-outline', activeIcon: 'person' },
];

export default function App() {
  const [facteur, setFacteur] = useState(null);
  const [checkingSession, setCheckingSession] = useState(true);
  const [activeTab, setActiveTab] = useState('scan');

  const [isOnline, setIsOnline] = useState(true);
  const [pendingCount, setPendingCount] = useState(0);
  const [syncing, setSyncing] = useState(false);

  const [scannerOpen, setScannerOpen] = useState(false);
  const [scannedCallback, setScannedCallback] = useState(null);
  const [scannedLocked, setScannedLocked] = useState(false);

  const [cameraPermission, requestCameraPermission] = useCameraPermissions();

  const rafraichirCompteurPending = useCallback(async () => {
    const list = await getPendingLivraisons();
    setPendingCount(list.length);
  }, []);

  const prechargerCacheColis = useCallback(async () => {
    try {
      const { data, error } = await supabase
        .from('colis')
        .select('*')
        .neq('statut', 'Livré')
        .limit(200);

      if (!error && Array.isArray(data)) {
        await sauvegarderColisEnCache(data);
      }
    } catch {
      // Ignorer si hors-ligne
    }
  }, []);

  const lancerSynchronisation = useCallback(
    async (afficherAlerte = false) => {
      setSyncing(true);
      try {
        const res = await synchroniserLivraisonsEnAttente();
        await rafraichirCompteurPending();
        if (afficherAlerte && res.syncedCount > 0) {
          Alert.alert(
            'Synchronisation réussie',
            `${res.syncedCount} livraison(s) hors-ligne ont été synchronisées avec le serveur.`
          );
        }
      } finally {
        setSyncing(false);
      }
    },
    [rafraichirCompteurPending]
  );

  useEffect(() => {
    async function loadSession() {
      try {
        const savedSession = await AsyncStorage.getItem('facteur_session');
        if (savedSession) {
          const parsed = JSON.parse(savedSession);
          setFacteur(parsed);
          if (parsed?.must_change_password) {
            setActiveTab('profil');
          }
        }
      } catch (err) {
        console.error('Erreur chargement session :', err);
      } finally {
        setCheckingSession(false);
      }
    }

    loadSession();
    rafraichirCompteurPending();
  }, [rafraichirCompteurPending]);

  useEffect(() => {
    const unsubscribe = NetInfo.addEventListener((state) => {
      const connected = Boolean(
        state.isConnected && state.isInternetReachable !== false
      );
      setIsOnline(connected);

      if (connected && facteur) {
        lancerSynchronisation(false);
        prechargerCacheColis();
      }
    });

    return () => unsubscribe();
  }, [facteur, lancerSynchronisation, prechargerCacheColis]);

  async function handleLogout() {
    try {
      const pending = await getPendingLivraisons();
      if (pending.length > 0) {
        Alert.alert(
          'Synchronisation requise',
          `Vous avez ${pending.length} livraison(s) hors-ligne non envoyée(s). Connectez-vous à Internet et synchronisez avant de vous déconnecter.`
        );
        return;
      }

      await AsyncStorage.removeItem('facteur_session');
      setScannerOpen(false);
      setFacteur(null);
      setActiveTab('scan');
    } catch (err) {
      console.error('Erreur déconnexion :', err);
    }
  }

  async function ouvrirScannerGlobal(onCodeDetected) {
    let granted = cameraPermission?.granted;
    if (!granted) {
      const res = await requestCameraPermission();
      granted = res.granted;
    }

    if (!granted) {
      Alert.alert(
        'Permission caméra requise',
        'Autorisez l’accès à la caméra pour scanner le QR code.'
      );
      return;
    }

    setScannedLocked(false);
    setScannedCallback(() => onCodeDetected);
    setScannerOpen(true);
  }

  function fermerScanner() {
    setScannedLocked(true);
    setScannerOpen(false);
  }

  function handleBarcodeDetected({ data }) {
    if (!scannerOpen || scannedLocked) return;
    const code = String(data || '').trim();
    if (!code) return;

    setScannedLocked(true);
    setScannerOpen(false);
    const cb = scannedCallback;
    setScannedCallback(null);
    if (cb) {
      cb(code);
    }
  }

  if (checkingSession) {
    return (
      <View style={styles.loadingContainer}>
        <ActivityIndicator size="large" color="#26297D" />
        <Text style={styles.loadingText}>Chargement de la session...</Text>
      </View>
    );
  }

  if (!facteur) {
    return (
      <LoginScreen
        onLoginSuccess={(loggedFacteur) => {
          setFacteur(loggedFacteur);
          setActiveTab(loggedFacteur?.must_change_password ? 'profil' : 'scan');
          if (isOnline) {
            prechargerCacheColis();
          }
        }}
      />
    );
  }

  return (
    <View style={styles.screen}>
      {(!isOnline || pendingCount > 0) && (
        <View
          style={[
            styles.networkBanner,
            !isOnline ? styles.offlineBanner : styles.pendingBanner,
          ]}
        >
          <Ionicons
            name={!isOnline ? 'cloud-offline-outline' : 'sync-outline'}
            size={16}
            color="#FFFFFF"
          />
          <Text style={styles.networkBannerText}>
            {!isOnline
              ? `Mode hors-ligne actif${
                  pendingCount > 0 ? ` · ${pendingCount} en attente` : ''
                }`
              : `${pendingCount} livraison(s) à synchroniser`}
          </Text>
          {isOnline && pendingCount > 0 && (
            <TouchableOpacity
              onPress={() => lancerSynchronisation(true)}
              disabled={syncing}
              style={styles.syncNowBtn}
            >
              <Text style={styles.syncNowText}>
                {syncing ? 'Envoi...' : 'Synchroniser'}
              </Text>
            </TouchableOpacity>
          )}
        </View>
      )}

      <View style={styles.content}>
        {activeTab === 'livres' && (
          <ColisLivresScreen
            facteur={facteur}
            onOfflineUpdated={rafraichirCompteurPending}
          />
        )}
        {activeTab === 'scan' && (
          <ScanLivraisonScreen
            facteur={facteur}
            onRequestScan={ouvrirScannerGlobal}
            isOnline={isOnline}
            onOfflineSaved={rafraichirCompteurPending}
          />
        )}
        {activeTab === 'historique' && <HistoriqueScreen facteur={facteur} />}
        {activeTab === 'profil' && (
          <ProfilFacteurScreen
            facteur={facteur}
            onLogout={handleLogout}
            onFacteurUpdated={setFacteur}
          />
        )}
      </View>

      {!scannerOpen && (
        <View style={styles.tabBar}>
          {TABS.map((tab) => {
            const isActive = activeTab === tab.key;
            return (
              <TouchableOpacity
                key={tab.key}
                style={styles.tabItem}
                onPress={() => setActiveTab(tab.key)}
                activeOpacity={0.8}
              >
                <Ionicons
                  name={isActive ? tab.activeIcon : tab.icon}
                  size={21}
                  color={isActive ? '#E56723' : '#64748B'}
                />
                <Text style={[styles.tabLabel, isActive && styles.tabLabelActive]}>
                  {tab.label}
                </Text>
              </TouchableOpacity>
            );
          })}
        </View>
      )}

      {scannerOpen && cameraPermission?.granted && (
        <View style={styles.scannerFullScreen}>
          <CameraView
            style={StyleSheet.absoluteFillObject}
            facing="back"
            barcodeScannerSettings={{
              barcodeTypes: ['qr', 'code128', 'code39', 'ean13', 'ean8'],
            }}
            onBarcodeScanned={scannedLocked ? undefined : handleBarcodeDetected}
          />

          <View style={styles.scannerOverlay} pointerEvents="box-none">
            <Text style={styles.scannerTitle}>Scanner le QR code du colis</Text>

            <View style={styles.centerBlock}>
              <View style={styles.scannerFrame} />
              <Text style={styles.scannerHint}>
                Placez le code QR ou code-barres dans le cadre
              </Text>
            </View>

            <TouchableOpacity
              style={styles.closeScannerBtn}
              onPress={fermerScanner}
              activeOpacity={0.85}
            >
              <Ionicons name="close" size={20} color="#FFFFFF" />
              <Text style={styles.closeScannerText}>Fermer la caméra</Text>
            </TouchableOpacity>
          </View>
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    backgroundColor: '#F4F6FA',
  },
  content: {
    flex: 1,
  },
  loadingContainer: {
    flex: 1,
    backgroundColor: '#F4F6FA',
    justifyContent: 'center',
    alignItems: 'center',
  },
  loadingText: {
    marginTop: 12,
    fontSize: 14,
    color: '#475569',
    fontWeight: '500',
  },
  networkBanner: {
    paddingTop: Platform.OS === 'android' ? 30 : 46,
    paddingBottom: 8,
    paddingHorizontal: 14,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
  },
  offlineBanner: {
    backgroundColor: '#B45309',
  },
  pendingBanner: {
    backgroundColor: '#26297D',
  },
  networkBannerText: {
    color: '#FFFFFF',
    fontSize: 12,
    fontWeight: '700',
  },
  syncNowBtn: {
    backgroundColor: '#E56723',
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 6,
  },
  syncNowText: {
    color: '#FFFFFF',
    fontSize: 11,
    fontWeight: '800',
  },
  tabBar: {
    flexDirection: 'row',
    backgroundColor: '#FFFFFF',
    borderTopWidth: 1,
    borderTopColor: '#E2E8F0',
    paddingTop: 8,
    paddingBottom: Platform.OS === 'android' ? 10 : 20,
  },
  tabItem: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 3,
  },
  tabLabel: {
    fontSize: 11,
    fontWeight: '600',
    color: '#64748B',
  },
  tabLabelActive: {
    color: '#E56723',
    fontWeight: '700',
  },
  scannerFullScreen: {
    position: 'absolute',
    top: 0,
    left: 0,
    width: SCREEN_WIDTH,
    height: SCREEN_HEIGHT,
    backgroundColor: '#000000',
    zIndex: 999,
    elevation: 999,
  },
  scannerOverlay: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    paddingHorizontal: 24,
  },
  scannerTitle: {
    position: 'absolute',
    top: 60,
    color: '#FFFFFF',
    fontSize: 18,
    fontWeight: '800',
    textAlign: 'center',
    backgroundColor: 'rgba(0,0,0,0.45)',
    paddingHorizontal: 14,
    paddingVertical: 6,
    borderRadius: 10,
  },
  centerBlock: {
    alignItems: 'center',
    justifyContent: 'center',
    gap: 20,
    marginTop: -30,
  },
  scannerFrame: {
    width: 240,
    height: 240,
    borderWidth: 2.5,
    borderColor: '#E56723',
    borderRadius: 20,
    backgroundColor: 'transparent',
  },
  scannerHint: {
    color: '#F8FAFC',
    fontSize: 13,
    textAlign: 'center',
    backgroundColor: 'rgba(0,0,0,0.45)',
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 10,
  },
  closeScannerBtn: {
    position: 'absolute',
    bottom: 50,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: '#26297D',
    paddingHorizontal: 18,
    paddingVertical: 12,
    borderRadius: 12,
  },
  closeScannerText: {
    color: '#FFFFFF',
    fontWeight: '700',
    fontSize: 14,
  },
});