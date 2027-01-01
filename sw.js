/* 도로시떡집 공식몰 PWA 서비스 워커
 * - HTML 문서는 network-first: 항상 최신 가격·품절·결제 로직을 즉시 반영하고, 오프라인일 때만 캐시 사용
 * - 외부 도메인(payapp.kr, lite.payapp.kr 등 결제 관련)은 절대 가로채거나 캐시하지 않음
 * - 아이콘·매니페스트·효과음은 stale-while-revalidate (cache-first + 백그라운드 갱신)
 * - 상품 이미지·배너·상세페이지·알림음도 stale-while-revalidate로 오프라인 대비
 */
const VERSION = 'v73';
const CACHE = 'dorothy-pwa-' + VERSION;
const BASE = new URL('./', self.location).pathname; // 커스텀 도메인에선 '/', github.io/dorothy/에선 '/dorothy/'

const CORE_ASSETS = [
  BASE,
  BASE + 'index.html',
  BASE + 'track.html',
  BASE + 'admin.html',
  BASE + 'manifest.webmanifest',
  BASE + 'manifest-admin.webmanifest',
  BASE + 'icons/icon-192.png',
  BASE + 'icons/icon-512.png',
  BASE + 'icons/icon-maskable-512.png',
  BASE + 'icons/apple-touch-icon.png',
  BASE + 'img/logo-retro.png'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE)
      .then((cache) => cache.addAll(CORE_ASSETS.map((u) => new Request(u, { cache: 'reload' }))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(
        keys
          .filter((key) => key.startsWith('dorothy-pwa-') && key !== CACHE)
          .map((key) => caches.delete(key))
      ))
      .then(() => self.clients.claim())
  );
});

/* HTML: network-first, 실패 시 캐시 fallback */
async function networkFirstHTML(request) {
  const cache = await caches.open(CACHE);
  try {
    const response = await fetch(request, { cache: 'no-store' });
    if (response && response.ok && response.type === 'basic') {
      cache.put(request, response.clone()).catch(() => {});
    }
    return response;
  } catch (err) {
    const cached =
      (await cache.match(request)) ||
      (await cache.match(BASE)) ||
      (await cache.match(BASE + 'index.html'));
    if (cached) return cached;
    return new Response(
      '<!DOCTYPE html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>도로시떡집</title></head><body style="font-family:sans-serif;text-align:center;padding:48px 20px;color:#3E2D24;background:#FFF9F2"><h2>지금은 오프라인 상태예요</h2><p>인터넷에 연결한 뒤 다시 열어주세요.</p></body></html>',
      { status: 503, headers: { 'Content-Type': 'text/html; charset=utf-8' } }
    );
  }
}

/* 정적 자산: stale-while-revalidate */
function staleWhileRevalidate(event, request) {
  const update = caches.open(CACHE).then(async (cache) => {
    const cached = await cache.match(request);
    const network = fetch(request)
      .then((response) => {
        if (response && response.ok && response.type === 'basic') {
          cache.put(request, response.clone()).catch(() => {});
        }
        return response;
      })
      .catch(() => null);
    if (cached) {
      event.waitUntil(network.catch(() => {}));
      return cached;
    }
    return (await network) || new Response('', { status: 504, statusText: 'Offline' });
  });
  event.respondWith(update);
}

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;

  let url;
  try {
    url = new URL(request.url);
  } catch (err) {
    return;
  }

  // 외부 도메인(페이앱 결제 등)은 절대 가로채지 않는다
  if (url.origin !== self.location.origin) return;
  // 서비스 워커 범위(BASE) 밖도 건드리지 않는다
  if (!url.pathname.startsWith(BASE)) return;

  const path = url.pathname.slice(BASE.length);

  // HTML 문서: network-first
  const isHTML =
    request.mode === 'navigate' ||
    request.destination === 'document' ||
    path === '' ||
    path === 'index.html' ||
    path.endsWith('.html');
  if (isHTML) {
    event.respondWith(networkFirstHTML(request));
    return;
  }

  // 서비스 워커 스크립트 자체는 가로채지 않음
  if (path === 'sw.js') return;

  // 아이콘·매니페스트·효과음 엔진: stale-while-revalidate
  if (path === 'manifest.webmanifest' || path === 'sound.js' || path.startsWith('icons/')) {
    staleWhileRevalidate(event, request);
    return;
  }

  // 상품 이미지·배너·상세페이지·알림음(도로시 차임벨): stale-while-revalidate
  if (path.startsWith('img/') || path.startsWith('banners/') || path.startsWith('detail/') || path.startsWith('audio/')) {
    staleWhileRevalidate(event, request);
    return;
  }

  // 그 외 요청은 브라우저 기본 네트워크 동작에 맡긴다
});
