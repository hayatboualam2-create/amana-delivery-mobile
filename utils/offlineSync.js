import AsyncStorage from '@react-native-async-storage/async-storage';
import * as FileSystem from 'expo-file-system/legacy';
import { decode } from 'base64-arraybuffer';
import { supabase } from '../supabase';

const CACHE_COLIS_KEY = 'amana_cache_colis_v1';
const PENDING_QUEUE_KEY = 'amana_pending_livraisons_v1';
const PENDING_MODIFS_KEY = 'amana_pending_modifs_v1';
const BUCKET_NAME = 'preuves-photos';

export async function sauvegarderColisEnCache(listeColis) {
  if (!Array.isArray(listeColis) || listeColis.length === 0) return;
  try {
    const existingRaw = await AsyncStorage.getItem(CACHE_COLIS_KEY);
    const existingMap = existingRaw ? JSON.parse(existingRaw) : {};

    for (const c of listeColis) {
      if (c && c.code_envoi) {
        existingMap[c.code_envoi.trim().toUpperCase()] = c;
      }
    }

    await AsyncStorage.setItem(CACHE_COLIS_KEY, JSON.stringify(existingMap));
  } catch (err) {
    console.warn('Erreur sauvegarde cache colis:', err?.message);
  }
}

export async function rechercherColisEnCache(rawCode) {
  const cleanCode = (rawCode || '').trim().toUpperCase();
  if (!cleanCode) return null;

  try {
    const existingRaw = await AsyncStorage.getItem(CACHE_COLIS_KEY);
    if (!existingRaw) return null;
    const existingMap = JSON.parse(existingRaw);

    if (existingMap[cleanCode]) {
      return existingMap[cleanCode];
    }

    const matchId =
      cleanCode.match(/\/COLIS\/(\d+)\/?$/i) || cleanCode.match(/^(\d+)$/);
    if (matchId && matchId[1]) {
      const targetId = Number(matchId[1]);
      const all = Object.values(existingMap);
      return all.find((c) => Number(c.colis_id) === targetId) || null;
    }

    return null;
  } catch {
    return null;
  }
}

export async function getPendingLivraisons() {
  try {
    const raw = await AsyncStorage.getItem(PENDING_QUEUE_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
}

export async function ajouterLivraisonHorsLigne(payload) {
  const queue = await getPendingLivraisons();

  const filtered = queue.filter(
    (item) => String(item.colis_id) !== String(payload.colis_id)
  );

  const nouvelleEntree = {
    offline_id: `offline_${payload.colis_id}_${Date.now()}`,
    ...payload,
    sync_status: 'PENDING',
  };

  filtered.unshift(nouvelleEntree);
  await AsyncStorage.setItem(PENDING_QUEUE_KEY, JSON.stringify(filtered));

  if (payload.colis_snapshot) {
    await sauvegarderColisEnCache([
      {
        ...payload.colis_snapshot,
        statut: 'Livré',
        facteur_id: payload.facteur_id,
      },
    ]);
  }

  return nouvelleEntree;
}

export async function mettreAJourPhotosHorsLigne(offlineId, nouvellesPhotoUris) {
  const queue = await getPendingLivraisons();
  const updated = queue.map((item) => {
    if (String(item.offline_id) === String(offlineId)) {
      return {
        ...item,
        photo_uris: (nouvellesPhotoUris || []).slice(0, 3),
      };
    }
    return item;
  });

  await AsyncStorage.setItem(PENDING_QUEUE_KEY, JSON.stringify(updated));
  return updated;
}

export async function getPendingModifs() {
  try {
    const raw = await AsyncStorage.getItem(PENDING_MODIFS_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
}

export async function ajouterModifPreuveHorsLigne(payload) {
  const modifs = await getPendingModifs();
  const filtered = modifs.filter(
    (m) => String(m.preuve_id) !== String(payload.preuve_id)
  );

  const entry = {
    modif_id: `modif_${payload.preuve_id}_${Date.now()}`,
    ...payload,
    sync_status: 'PENDING',
  };

  filtered.unshift(entry);
  await AsyncStorage.setItem(PENDING_MODIFS_KEY, JSON.stringify(filtered));
  return entry;
}

async function uploaderPhotoVersStorage(localUri, codeRef, indexSuffix = 0) {
  const ext = localUri.split('.').pop()?.toLowerCase() || 'jpg';
  const contentType = ext === 'png' ? 'image/png' : 'image/jpeg';
  const safeCode = (codeRef || 'COLIS').replace(/[^a-zA-Z0-9_-]/g, '_');
  const filePath = `livraisons/${safeCode}_sync_${Date.now()}_${indexSuffix}.${ext}`;

  const base64 = await FileSystem.readAsStringAsync(localUri, {
    encoding: 'base64',
  });

  const { error: uploadError } = await supabase.storage
    .from(BUCKET_NAME)
    .upload(filePath, decode(base64), {
      contentType,
      upsert: true,
    });

  if (uploadError) throw uploadError;

  const { data } = supabase.storage.from(BUCKET_NAME).getPublicUrl(filePath);
  return data.publicUrl;
}

export async function synchroniserLivraisonsEnAttente() {
  // 1. Synchroniser les nouvelles livraisons hors-ligne
  const queue = await getPendingLivraisons();
  const restantes = [];
  let syncedCount = 0;

  for (const item of queue) {
    try {
      const uploadedUrls = [];
      if (Array.isArray(item.photo_uris) && item.photo_uris.length > 0) {
        for (let i = 0; i < item.photo_uris.length; i++) {
          const url = await uploaderPhotoVersStorage(
            item.photo_uris[i],
            item.code_envoi,
            i + 1
          );
          uploadedUrls.push(url);
        }
      }

      const { data: preuveData, error: preuveError } = await supabase
        .from('preuves_livraison')
        .insert({
          colis_id: item.colis_id,
          date_livraison: item.date_livraison,
          date_limite_modification: item.date_limite_modification,
          statut_validation: 'VALIDE',
        })
        .select()
        .single();

      if (preuveError) throw preuveError;

      if (preuveData?.preuve_id && uploadedUrls.length > 0) {
        const rows = uploadedUrls.map((photoUrl) => ({
          preuve_id: preuveData.preuve_id,
          photo_url: photoUrl,
          created_at: item.date_livraison,
        }));

        const { error: photoError } = await supabase
          .from('photos_preuve')
          .insert(rows);

        if (photoError) throw photoError;
      }

      const { error: colisError } = await supabase
        .from('colis')
        .update({
          statut: 'Livré',
          facteur_id: item.facteur_id,
        })
        .eq('colis_id', item.colis_id);

      if (colisError) throw colisError;

      syncedCount += 1;
    } catch (err) {
      console.warn(
        `Échec sync livraison ${item.code_envoi}:`,
        err?.message
      );
      restantes.push(item);
    }
  }

  await AsyncStorage.setItem(PENDING_QUEUE_KEY, JSON.stringify(restantes));

  // 2. Synchroniser les modifications de photos (<24h) faites hors-ligne
  const modifs = await getPendingModifs();
  const modifsRestantes = [];

  for (const m of modifs) {
    try {
      if (Array.isArray(m.removedPhotoIds) && m.removedPhotoIds.length > 0) {
        const { error: delError } = await supabase
          .from('photos_preuve')
          .delete()
          .in('photo_id', m.removedPhotoIds);
        if (delError) throw delError;
      }

      if (
        Array.isArray(m.removedStoragePaths) &&
        m.removedStoragePaths.length > 0
      ) {
        const { error: stErr } = await supabase.storage
          .from(BUCKET_NAME)
          .remove(m.removedStoragePaths);
        if (stErr) {
          console.warn('Nettoyage Storage modif partiel:', stErr.message);
        }
      }

      if (Array.isArray(m.newPhotoUris) && m.newPhotoUris.length > 0) {
        const nowIso = new Date().toISOString();
        const rows = [];

        for (let i = 0; i < m.newPhotoUris.length; i++) {
          const url = await uploaderPhotoVersStorage(
            m.newPhotoUris[i],
            m.code_envoi,
            i + 1
          );
          rows.push({
            preuve_id: m.preuve_id,
            photo_url: url,
            created_at: nowIso,
          });
        }

        const { error: insError } = await supabase
          .from('photos_preuve')
          .insert(rows);
        if (insError) throw insError;
      }

      syncedCount += 1;
    } catch (err) {
      console.warn(`Échec sync modif preuve ${m.preuve_id}:`, err?.message);
      modifsRestantes.push(m);
    }
  }

  await AsyncStorage.setItem(PENDING_MODIFS_KEY, JSON.stringify(modifsRestantes));

  return {
    syncedCount,
    remainingCount: restantes.length + modifsRestantes.length,
  };
}