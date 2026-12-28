/* Ayana Clean — service worker prudent.
   Stratégie : network-first pour la page (jamais de vieille version bloquée),
   cache en secours hors-ligne seulement.
   Les appels API Supabase ne sont JAMAIS mis en cache (synchro toujours fraîche). */
const CACHE = 'ayanaclean-v8';
const CORE = [
  './',
  './index.html',
  './manifest.webmanifest',
  './icons/icon.svg'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE).then((cache) => cache.addAll(CORE)).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);

  // Jamais de cache pour Supabase ni pour les requêtes non-GET.
  if (event.request.method !== 'GET' || url.hostname.endsWith('.supabase.co')) {
    return;
  }

  // Navigation / page : réseau d'abord, cache seulement si hors-ligne.
  if (event.request.mode === 'navigate' || url.pathname.endsWith('/index.html') || url.pathname.endsWith('/ayacleanapp/')) {
    event.respondWith(
      fetch(event.request)
        .then((response) => {
          const copy = response.clone();
          caches.open(CACHE).then((cache) => cache.put('./index.html', copy));
          return response;
        })
        .catch(() => caches.match('./index.html'))
    );
    return;
  }

  // Ressources statiques du même site (icônes, manifest) : cache d'abord, réseau en secours.
  if (url.origin === self.location.origin) {
    event.respondWith(
      caches.match(event.request).then((cached) => cached || fetch(event.request).then((response) => {
        const copy = response.clone();
        caches.open(CACHE).then((cache) => cache.put(event.request, copy));
        return response;
      }))
    );
  }
  // Le reste (CDN, polices) passe directement par le réseau.
});

/* Notifications push (Web Push) : réception même appli fermée.
   Le contenu arrive chiffré depuis l'Edge Function notifications-push. */
self.addEventListener('push', (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch (e) {
    data = { title: 'Ayana Clean', body: event.data ? event.data.text() : '' };
  }
  const title = data.title || 'Ayana Clean';
  const options = {
    body: data.body || '',
    icon: './icons/icon.svg',
    badge: './icons/icon.svg',
    tag: data.tag || 'ayana-clean',
    data: { url: data.url || './' }
  };
  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const target = (event.notification.data && event.notification.data.url) || './';
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clients) => {
      for (const client of clients) {
        if ('focus' in client) return client.focus();
      }
      if (self.clients.openWindow) return self.clients.openWindow(target);
      return null;
    })
  );
});

/* Si le service push renouvelle l'abonnement, se réabonner avec la même
   clé et réenregistrer l'appareil dans Supabase. La clé ci-dessous est la
   clé publique publishable, déjà présente dans le code de l'appli. */
self.addEventListener('pushsubscriptionchange', (event) => {
  const oldSubscription = event.oldSubscription;
  const applicationServerKey = oldSubscription && oldSubscription.options
    ? oldSubscription.options.applicationServerKey
    : null;
  if (!applicationServerKey) return;
  event.waitUntil(
    self.registration.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: applicationServerKey
    }).then((subscription) => {
      const json = subscription.toJSON();
      return fetch(
        'https://yookohpsfxdkltwvyrcm.supabase.co/rest/v1/push_subscriptions?on_conflict=endpoint',
        {
          method: 'POST',
          headers: {
            'apikey': 'sb_publishable_3e9cdp4BE7_BhMuOcCic1Q_RldLT36x',
            'Authorization': 'Bearer sb_publishable_3e9cdp4BE7_BhMuOcCic1Q_RldLT36x',
            'Content-Type': 'application/json',
            'Prefer': 'resolution=merge-duplicates,return=minimal'
          },
          body: JSON.stringify({
            endpoint: json.endpoint,
            p256dh: json.keys && json.keys.p256dh,
            auth: json.keys && json.keys.auth,
            updated_at: new Date().toISOString()
          })
        }
      );
    }).catch(() => {})
  );
});
