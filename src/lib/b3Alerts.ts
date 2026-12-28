/**
 * Avisos locais do painel B3: bipe opcional e notificação do navegador (aba em
 * segundo plano). O aviso com o app fechado fica em b3Push.ts (Web Push do
 * sinal B3 gravado pelo webhook). Nada aqui envia ordem, push ou e-mail.
 */

export const B3_SOUND_KEY = 'b3_signal_sound';
export const B3_NOTIFY_KEY = 'b3_browser_notifications';

export type B3BeepKind = 'signal' | 'close' | 'alert' | 'stop';

const BEEP_TONES: Record<B3BeepKind, { frequency: number; duration: number }> = {
  signal: { frequency: 880, duration: 0.18 },
  close: { frequency: 660, duration: 0.22 },
  stop: { frequency: 330, duration: 0.3 },
  alert: { frequency: 440, duration: 0.35 },
};

export const readB3SoundOn = (): boolean => {
  try {
    return localStorage.getItem(B3_SOUND_KEY) !== 'off';
  } catch {
    return true;
  }
};

export const writeB3SoundOn = (on: boolean): void => {
  try { localStorage.setItem(B3_SOUND_KEY, on ? 'on' : 'off'); } catch { /* sem storage, sem persistência */ }
};

export const b3NotificationsSupported = (): boolean =>
  typeof window !== 'undefined' && typeof Notification !== 'undefined';

/** O sino só fica ativo com a permissão do navegador concedida; sem permissão, ele pede ao clicar. */
export const readB3NotifyOn = (): boolean => {
  try {
    return localStorage.getItem(B3_NOTIFY_KEY) === 'on'
      && b3NotificationsSupported()
      && Notification.permission === 'granted';
  } catch {
    return false;
  }
};

export const writeB3NotifyOn = (on: boolean): void => {
  try { localStorage.setItem(B3_NOTIFY_KEY, on ? 'on' : 'off'); } catch { /* sem storage, sem persistência */ }
};

/** Bipe curto e opcional; o navegador pode bloquear áudio sem interação antes. */
export const playB3Beep = (kind: B3BeepKind = 'signal'): void => {
  try {
    const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctx) return;
    const context = new Ctx();
    const oscillator = context.createOscillator();
    const gain = context.createGain();
    const tone = BEEP_TONES[kind];
    oscillator.type = kind === 'close' || kind === 'stop' ? 'triangle' : 'sine';
    oscillator.frequency.value = tone.frequency;
    gain.gain.value = 0.06;
    oscillator.connect(gain);
    gain.connect(context.destination);
    oscillator.start();
    oscillator.stop(context.currentTime + tone.duration);
    oscillator.onended = () => void context.close();
  } catch {
    // Som é opcional: sem áudio, o toast continua avisando.
  }
};

/** Notificação do navegador (aba em segundo plano); nunca lança nem bloqueia o aviso do painel. */
export const showB3BrowserNotification = (title: string, body: string, tagPrefix = 'b3'): void => {
  try {
    if (!b3NotificationsSupported() || Notification.permission !== 'granted') return;
    new Notification(title, { body, tag: `${tagPrefix}-${Date.now()}` });
  } catch {
    // Notificação é opcional: sem permissão/suporte o toast e o bipe continuam.
  }
};

/** Só vale notificar quando a aba está em segundo plano (aba ativa já tem toast). */
export const b3TabHidden = (): boolean =>
  typeof document !== 'undefined' && document.visibilityState !== 'visible';
