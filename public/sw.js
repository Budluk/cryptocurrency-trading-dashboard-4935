// Service worker mínimo do painel: só exibe avisos Web Push de sinal B3 e
// devolve o foco/abre o app quando a notificação é clicada. Não faz cache,
// não intercepta fetch e nunca executa ordem.
self.addEventListener('push', (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = {};
  }
  const title = typeof data.title === 'string' && data.title ? data.title.slice(0, 120) : 'Sinal B3';
  const body = typeof data.body === 'string' && data.body
    ? data.body.slice(0, 300)
    : 'Novo sinal B3 recebido (paper, sem ordem real).';
  const url = typeof data.url === 'string' && data.url.startsWith('/') ? data.url : '/';
  const tag = typeof data.tag === 'string' && data.tag ? data.tag.slice(0, 120) : 'b3-signal';
  event.waitUntil(self.registration.showNotification(title, {
    body,
    tag,
    icon: '/favicon.ico',
    badge: '/favicon.ico',
    data: { url },
  }));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const rawUrl = event.notification.data && event.notification.data.url;
  const url = typeof rawUrl === 'string' && rawUrl.startsWith('/') ? rawUrl : '/';
  event.waitUntil((async () => {
    const clients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const client of clients) {
      if ('focus' in client) {
        if ('navigate' in client) {
          try { await client.navigate(url); } catch { /* janela pode não permitir navegação */ }
        }
        return client.focus();
      }
    }
    if (self.clients.openWindow) return self.clients.openWindow(url);
    return undefined;
  })());
});
