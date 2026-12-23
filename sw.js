/* Aya Clean — service worker prudent.
   Stratégie : network-first pour la page (jamais de vieille version bloquée),
   cache en secours hors-ligne seulement.
   Les appels API Supabase ne sont JAMAIS mis en cache (synchro toujours fraîche). */
const CACHE = 'ayaclean-v1';
const CORE = [
  './',
  './index.html',
  './manifest.webmanifest',
  './icons/apple-touch-icon.png',
  './icons/icon-192.png',
  './icons/icon-512.png',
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
