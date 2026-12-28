import { supabase } from '@/integrations/supabase/client';

/**
 * Web Push para avisos de sinal B3 com o app fechado.
 *
 * O navegador se inscreve no serviço de push (FCM/APNs/Mozilla) e guarda a
 * inscrição em `push_subscriptions` (RLS por usuário). Quando o webhook grava
 * um sinal B3, a edge function `tradingview-webhook` envia o aviso cifrado
 * (RFC 8291 + VAPID). Stops e saídas do paper continuam sendo avaliados no
 * navegador: com o app fechado, só o sinal que passou pelo webhook é avisado.
 * Nada aqui envia ordem.
 */

export const B3_PUSH_SW_URL = '/sw.js';

/** Chave pública VAPID (pública, vai no bundle); nunca é segredo. */
export const B3_PUSH_VAPID_KEY = String(
  (import.meta.env as Record<string, string | undefined>).VITE_VAPID_PUBLIC_KEY ?? '',
).trim();

export function urlBase64ToUint8Array(value: string): Uint8Array {
  const normalized = value.trim().replace(/-/g, '+').replace(/_/g, '/');
  if (!normalized || !/^[A-Za-z0-9+/]*={0,2}$/.test(normalized)) throw new Error('Chave VAPID inválida');
  const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4);
  const raw = atob(padded);
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i += 1) out[i] = raw.charCodeAt(i);
  return out;
}

export type B3PushSupport = 'ready' | 'insecure' | 'no-vapid' | 'unsupported';

/** Diz por que o Web Push está (ou não) disponível neste build/navegador. */
export function b3PushSupport(): B3PushSupport {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return 'unsupported';
  // Configuração de build vem primeiro: sem VAPID nenhum navegador consegue assinar.
  if (!B3_PUSH_VAPID_KEY) return 'no-vapid';
  let key: Uint8Array;
  try {
    key = urlBase64ToUint8Array(B3_PUSH_VAPID_KEY);
  } catch {
    return 'no-vapid';
  }
  if (key.length !== 65 || key[0] !== 0x04) return 'no-vapid';
  const supported = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
  if (!supported) return 'unsupported';
  if (!window.isSecureContext) return 'insecure';
  return 'ready';
}

/** Inscrição já existente neste navegador (não registra SW nem pede permissão). */
export async function hasB3PushSubscription(): Promise<boolean> {
  try {
    if (typeof navigator === 'undefined' || !('serviceWorker' in navigator) || !('PushManager' in window)) return false;
    const registration = await navigator.serviceWorker.getRegistration();
    const subscription = await registration?.pushManager.getSubscription();
    return !!subscription;
  } catch {
    return false;
  }
}

export type B3PushResult = 'subscribed' | 'denied' | B3PushSupport | 'store-error' | 'error';

/**
 * Pede permissão, registra `/sw.js`, assina o PushManager e grava a inscrição
 * na conta. Se a gravação falhar (ex.: migration pendente), desfaz a inscrição
 * local para não deixar o navegador recebendo avisos que o servidor não conhece.
 */
export async function subscribeB3Push(): Promise<B3PushResult> {
  const support = b3PushSupport();
  if (support !== 'ready') return support;
  try {
    const permission = Notification.permission === 'granted' ? 'granted' : await Notification.requestPermission();
    if (permission !== 'granted') return 'denied';
    const registration = await navigator.serviceWorker.register(B3_PUSH_SW_URL, { scope: '/' });
    await navigator.serviceWorker.ready;
    const applicationServerKey = urlBase64ToUint8Array(B3_PUSH_VAPID_KEY);
    const existing = await registration.pushManager.getSubscription();
    const subscription = existing ?? await registration.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: applicationServerKey as BufferSource,
    });
    const json = subscription.toJSON();
    const endpoint = json.endpoint ?? subscription.endpoint;
    const p256dh = json.keys?.p256dh;
    const auth = json.keys?.auth;
    if (!endpoint || !p256dh || !auth) {
      try { await subscription.unsubscribe(); } catch { /* ignora */ }
      return 'error';
    }
    const { error } = await supabase.rpc('register_push_subscription', {
      p_endpoint: endpoint,
      p_p256dh: p256dh,
      p_auth: auth,
    });
    if (error) {
      try { await subscription.unsubscribe(); } catch { /* ignora */ }
      return 'store-error';
    }
    return 'subscribed';
  } catch {
    return 'error';
  }
}

/** Remove a inscrição do servidor (best-effort) e desfaz a assinatura no navegador. */
export async function unsubscribeB3Push(): Promise<boolean> {
  try {
    const registration = await navigator.serviceWorker.getRegistration();
    const subscription = await registration?.pushManager.getSubscription();
    if (!subscription) return true;
    try {
      await supabase.rpc('unregister_push_subscription', { p_endpoint: subscription.endpoint });
    } catch {
      // Se o servidor não responder, a assinatura local ainda é removida; o
      // webhook limpa a linha órfã quando o serviço de push responder 404/410.
    }
    return await subscription.unsubscribe();
  } catch {
    return false;
  }
}
