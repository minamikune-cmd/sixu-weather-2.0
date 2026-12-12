/*!
 * 四序天气 · 离线壳 Service Worker
 *
 * 策略：
 *   1. 页面导航（HTML）：网络优先，失败时回退到最近一次成功的副本 —— 保证拿到最新版本，离线也能打开。
 *   2. 静态资源（/assets/）：先用缓存立即渲染，同时后台静默更新（stale-while-revalidate）。
 *      资源地址带文件修改时间版本参数，一次部署就是一个新地址，旧副本不会被继续使用。
 *   3. api.php：完全不接管。天气数据的 10 分钟缓存与错误文案由应用自身处理，
 *      Service Worker 不缓存接口响应，避免把过期天气当作新数据展示。
 *   4. 切换版本时清掉其它缓存桶，避免旧版本资源长期驻留。
 */
'use strict';

var CACHE_PREFIX = 'sixu-weather-';
var CACHE_VERSION = 'v1';
var ASSET_CACHE = CACHE_PREFIX + 'assets-' + CACHE_VERSION;

self.addEventListener('install', function () {
  self.skipWaiting();
});

self.addEventListener('activate', function (event) {
  event.waitUntil(
    caches.keys().then(function (keys) {
      return Promise.all(
        keys.map(function (key) {
          if (key !== ASSET_CACHE && key.indexOf(CACHE_PREFIX) === 0) {
            return caches.delete(key);
          }
          return null;
        })
      );
    }).then(function () {
      return self.clients.claim();
    })
  );
});

self.addEventListener('fetch', function (event) {
  var request = event.request;
  if (request.method !== 'GET') return;

  var url;
  try {
    url = new URL(request.url);
  } catch (error) {
    return;
  }
  if (url.origin !== self.location.origin) return;
  // 天气接口不缓存：数据新鲜度由应用自己的 10 分钟策略决定
  if (/\/api\.php$/.test(url.pathname)) return;

  if (request.mode === 'navigate') {
    event.respondWith(networkFirst(request));
    return;
  }
  if (url.pathname.indexOf('/assets/') !== -1) {
    event.respondWith(cacheFirst(request));
  }
});

function networkFirst(request) {
  return fetch(request).then(function (response) {
    if (response && response.ok) {
      var copy = response.clone();
      caches.open(ASSET_CACHE).then(function (cache) {
        cache.put(request, copy);
      }).catch(function () { /* 缓存写入失败不影响本次响应 */ });
    }
    return response;
  }).catch(function () {
    return caches.match(request).then(function (cached) {
      if (cached) return cached;
      return new Response(
        '<!doctype html><meta charset="utf-8"><title>离线</title>' +
        '<body style="font-family:system-ui;padding:40px;text-align:center">' +
        '<h1>当前处于离线状态</h1><p>四序天气需要网络获取最新天气，请恢复网络后重试。</p>',
        { status: 503, headers: { 'Content-Type': 'text/html; charset=utf-8' } }
      );
    });
  });
}

function cacheFirst(request) {
  return caches.open(ASSET_CACHE).then(function (cache) {
    return cache.match(request).then(function (cached) {
      var network = fetch(request).then(function (response) {
        if (response && response.ok) {
          cache.put(request, response.clone()).catch(function () { /* 忽略配额错误 */ });
        }
        return response;
      }).catch(function () {
        return cached;
      });
      return cached || network;
    });
  });
}
