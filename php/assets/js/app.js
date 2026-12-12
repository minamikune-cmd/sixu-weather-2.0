/*!
 * 四序天气 · PHP 版前端
 * 原 React + TypeScript 实现的逐行移植（原生 JS，无构建步骤）。
 * 数据流：浏览器 -> api.php（服务端代理 + 缓存）-> Open-Meteo / BigDataCloud
 */
(function () {
  'use strict';

  // ---------------------------------------------------------------------------
  // 常量与本地存储
  // ---------------------------------------------------------------------------
  var KEYS = {
    data: 'sixu-weather-data-v1',
    city: 'sixu-city-v1',
    prefs: 'sixu-preferences-v1',
    favorites: 'sixu-favorites-v1',
    recent: 'sixu-recent-v1',
    notice: 'sixu-location-notice-v1'
  };
  var CACHE_TTL = 10 * 60 * 1000;

  var DEFAULT_CITY = {
    id: '101010100', name: '北京', admin1: '北京市', country: '中国', countryCode: 'CN',
    latitude: 39.9042, longitude: 116.4074, timezone: 'Asia/Shanghai'
  };
  var DEFAULT_PREFERENCES = {
    temperatureUnit: 'c', windUnit: 'kmh', season: 'auto', animations: true, visualStyle: 'scene'
  };

  function readLocal(key, fallback) {
    try {
      var stored = localStorage.getItem(key);
      return stored ? JSON.parse(stored) : fallback;
    } catch (e) { return fallback; }
  }
  function writeLocal(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); } catch (e) { /* 隐私模式 */ }
  }
  function removeLocal(key) {
    try { localStorage.removeItem(key); } catch (e) { /* ignore */ }
  }

  // ---------------------------------------------------------------------------
  // 工具库（移植自 src/lib/weather.ts）
  // ---------------------------------------------------------------------------
  var weatherText = {
    0: '晴朗', 1: '大部晴朗', 2: '局部多云', 3: '阴天', 45: '有雾', 48: '雾凇',
    51: '轻微毛毛雨', 53: '毛毛雨', 55: '较强毛毛雨', 56: '冻毛毛雨', 57: '强冻毛毛雨',
    61: '小雨', 63: '中雨', 65: '大雨', 66: '冻雨', 67: '强冻雨', 71: '小雪',
    73: '中雪', 75: '大雪', 77: '雪粒', 80: '小阵雨', 81: '阵雨', 82: '强阵雨',
    85: '小阵雪', 86: '强阵雪', 95: '雷暴', 96: '雷暴伴冰雹', 99: '强雷暴伴冰雹'
  };

  function weatherDescription(code) { return weatherText[code] || '天气变化中'; }

  function weatherKind(code) {
    if (code === 95 || code === 96 || code === 99) return 'thunder';
    if (code === 71 || code === 73 || code === 75 || code === 77 || code === 85 || code === 86) return 'snow';
    if (code === 51 || code === 53 || code === 55 || code === 56 || code === 57 || code === 61 || code === 63 || code === 65 || code === 66 || code === 67 || code === 80 || code === 81 || code === 82) return 'rain';
    if (code === 45 || code === 48) return 'fog';
    if (code === 3) return 'overcast';
    if (code === 2) return 'cloud';
    return 'clear';
  }

  function getSeason(month, latitude) {
    var northern = latitude >= 0;
    if (month >= 3 && month <= 5) return northern ? 'spring' : 'autumn';
    if (month >= 6 && month <= 8) return northern ? 'summer' : 'winter';
    if (month >= 9 && month <= 11) return northern ? 'autumn' : 'spring';
    return northern ? 'winter' : 'summer';
  }

  var seasonNames = { spring: '春', summer: '夏', autumn: '秋', winter: '冬' };
  var phaseLabels = { dawn: '晨曦', day: '白昼', dusk: '日暮', night: '夜色' };
  var seasonEnglish = { spring: 'SPRING', summer: 'SUMMER', autumn: 'AUTUMN', winter: 'WINTER' };

  function getCityParts(timeZone, date) {
    var parts = new Intl.DateTimeFormat('zh-CN', {
      timeZone: timeZone,
      year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit',
      hourCycle: 'h23', weekday: 'long'
    }).formatToParts(date || new Date());
    var map = {};
    parts.forEach(function (part) { map[part.type] = part.value; });
    return map;
  }

  function getLocalMinutes(timeZone, date) {
    var parts = getCityParts(timeZone, date);
    return Number(parts.hour) * 60 + Number(parts.minute);
  }

  function minutesOfLocalIso(value) {
    if (!value || value.indexOf('T') === -1) return null;
    var hm = value.split('T')[1].split(':');
    return Number(hm[0]) * 60 + Number(hm[1]);
  }

  function getDayPhase(data) {
    var now = getLocalMinutes(data.timezone);
    var today = getCityParts(data.timezone);
    var dateKey = today.year + '-' + today.month + '-' + today.day;
    var solar = null;
    for (var i = 0; i < data.daily.length; i += 1) {
      if (data.daily[i].date === dateKey) { solar = data.daily[i]; break; }
    }
    solar = solar || data.daily[0];
    var sunrise = minutesOfLocalIso(solar && solar.sunrise);
    var sunset = minutesOfLocalIso(solar && solar.sunset);
    if (sunrise === null || sunset === null) return data.current.isDay ? 'day' : 'night';
    if (now >= sunrise - 45 && now < sunrise + 45) return 'dawn';
    if (now >= sunrise + 45 && now < sunset - 45) return 'day';
    if (now >= sunset - 45 && now < sunset + 45) return 'dusk';
    return 'night';
  }

  function getDayProgress(data) {
    var now = getLocalMinutes(data.timezone);
    var today = getCityParts(data.timezone);
    var dateKey = today.year + '-' + today.month + '-' + today.day;
    var solar = null;
    for (var i = 0; i < data.daily.length; i += 1) {
      if (data.daily[i].date === dateKey) { solar = data.daily[i]; break; }
    }
    solar = solar || data.daily[0];
    var sunrise = minutesOfLocalIso(solar && solar.sunrise);
    var sunset = minutesOfLocalIso(solar && solar.sunset);
    if (sunrise === null) sunrise = 360;
    if (sunset === null) sunset = 1080;
    return Math.max(0, Math.min(1, (now - sunrise) / Math.max(1, sunset - sunrise)));
  }

  function convertTemperature(celsius, unit) {
    return unit === 'f' ? celsius * 9 / 5 + 32 : celsius;
  }
  function formatTemperature(celsius, unit, withUnit) {
    var value = Math.round(convertTemperature(celsius, unit));
    return value + '°' + (withUnit ? unit.toUpperCase() : '');
  }
  function formatWind(kmh, unit) {
    return unit === 'ms' ? (kmh / 3.6).toFixed(1) + ' m/s' : Math.round(kmh) + ' km/h';
  }
  function windDirection(degrees) {
    var labels = ['北', '东北', '东', '东南', '南', '西南', '西', '西北'];
    return labels[Math.round(degrees / 45) % 8] + '风';
  }
  function uvDescription(value) {
    if (value < 3) return '低';
    if (value < 6) return '中等';
    if (value < 8) return '较高';
    if (value < 11) return '很高';
    return '极高';
  }
  function visibilityText(meters) {
    return meters >= 1000 ? (meters / 1000).toFixed(meters >= 10000 ? 0 : 1) + ' km' : Math.round(meters) + ' m';
  }
  function localTimeFromIso(value) {
    var t = value.split('T')[1];
    return t ? t.slice(0, 5) : '--:--';
  }
  function formatHour(value) { return localTimeFromIso(value); }
  function formatDay(value, index) {
    if (index === 0) return '今天';
    var date = new Date(value + 'T12:00:00');
    return new Intl.DateTimeFormat('zh-CN', { weekday: 'short' }).format(date);
  }
  function formatMonthDay(value) {
    var parts = value.split('-');
    return Number(parts[1]) + '月' + Number(parts[2]) + '日';
  }

  // ---------------------------------------------------------------------------
  // API 客户端（经 api.php 服务端代理）
  // ---------------------------------------------------------------------------
  function apiFetch(action, params, timeout, signal) {
    var qs = 'action=' + encodeURIComponent(action);
    Object.keys(params).forEach(function (key) {
      qs += '&' + encodeURIComponent(key) + '=' + encodeURIComponent(params[key]);
    });
    var controller = new AbortController();
    var timer = setTimeout(function () { controller.abort(); }, timeout || 12000);
    var abort = function () { controller.abort(); };
    if (signal) {
      if (signal.aborted) controller.abort();
      else signal.addEventListener('abort', abort, { once: true });
    }
    return fetch('api.php?' + qs, { signal: controller.signal, headers: { Accept: 'application/json' } })
      .then(function (response) {
        if (response.status === 429) throw new Error('天气服务请求较频繁，请稍后再试。');
        if (!response.ok) {
          return response.json().then(function (body) {
            throw new Error((body && body.error) || ('服务暂时不可用（' + response.status + '），请稍后重试。'));
          }).catch(function (err) {
            if (err instanceof SyntaxError) throw new Error('服务暂时不可用（' + response.status + '），请稍后重试。');
            throw err;
          });
        }
        return response.json();
      })
      .catch(function (error) {
        if (error && error.name === 'AbortError') throw new Error('请求超时，请检查网络后重试。');
        if (typeof navigator !== 'undefined' && !navigator.onLine) throw new Error('当前网络已断开，正在尝试使用缓存数据。');
        throw error;
      })
      .finally(function () {
        clearTimeout(timer);
        if (signal) signal.removeEventListener('abort', abort);
      });
  }

  function fetchWeather(city, signal) {
    return apiFetch('forecast', { lat: city.latitude, lon: city.longitude }, 12000, signal)
      .then(function (raw) {
        var currentHourKey = raw.current.time.slice(0, 13) + ':00';
        var nowIndex = Math.max(0, raw.hourly.time.findIndex(function (time) { return time >= currentHourKey; }));
        return {
          timezone: raw.timezone,
          timezoneAbbreviation: raw.timezone_abbreviation,
          utcOffsetSeconds: raw.utc_offset_seconds,
          fetchedAt: Date.now(),
          current: {
            time: raw.current.time,
            temperature: raw.current.temperature_2m,
            apparentTemperature: raw.current.apparent_temperature,
            humidity: raw.current.relative_humidity_2m,
            precipitation: raw.current.precipitation,
            weatherCode: raw.current.weather_code,
            cloudCover: raw.current.cloud_cover,
            pressure: raw.current.pressure_msl,
            windSpeed: raw.current.wind_speed_10m,
            windDirection: raw.current.wind_direction_10m,
            visibility: raw.current.visibility,
            isDay: raw.current.is_day === 1
          },
          hourly: raw.hourly.time.slice(nowIndex, nowIndex + 24).map(function (time, offset) {
            var index = nowIndex + offset;
            return {
              time: time,
              temperature: raw.hourly.temperature_2m[index],
              precipitationProbability: raw.hourly.precipitation_probability[index] || 0,
              weatherCode: raw.hourly.weather_code[index],
              isDay: raw.hourly.is_day[index] === 1,
              uvIndex: raw.hourly.uv_index[index] || 0
            };
          }),
          daily: raw.daily.time.slice(0, 7).map(function (date, index) {
            return {
              date: date,
              weatherCode: raw.daily.weather_code[index],
              temperatureMax: raw.daily.temperature_2m_max[index],
              temperatureMin: raw.daily.temperature_2m_min[index],
              sunrise: raw.daily.sunrise[index],
              sunset: raw.daily.sunset[index],
              uvIndexMax: raw.daily.uv_index_max[index] || 0,
              precipitationProbabilityMax: raw.daily.precipitation_probability_max[index] || 0
            };
          })
        };
      });
  }

  function searchCities(query, signal) {
    return apiFetch('search', { q: query.trim() }, 10000, signal).then(function (raw) {
      return (raw.results || []).map(function (item) {
        return {
          id: String(item.id), name: item.name, admin1: item.admin1, country: item.country,
          countryCode: item.country_code, latitude: item.latitude, longitude: item.longitude, timezone: item.timezone
        };
      });
    });
  }

  function reverseGeocode(latitude, longitude, signal) {
    return apiFetch('reverse', { lat: latitude, lon: longitude }, 10000, signal).then(function (raw) {
      var name = raw.city || raw.locality;
      if (!name) throw new Error('已获取位置，但无法识别城市，请手动搜索。');
      return {
        id: 'geo-' + latitude.toFixed(4) + '-' + longitude.toFixed(4),
        name: name,
        admin1: raw.principalSubdivision,
        country: raw.countryName,
        countryCode: raw.countryCode,
        latitude: latitude,
        longitude: longitude
      };
    });
  }

  // ---------------------------------------------------------------------------
  // 天气图标（移植自 src/components/WeatherIcon.tsx）
  // ---------------------------------------------------------------------------
  var iconUid = 0;
  function weatherIconSvg(code, isDay, size, className) {
    isDay = isDay !== false;
    size = size || 48;
    className = className || '';
    var id = 'wi' + (iconUid += 1);
    var kind = weatherKind(code);
    var sun = isDay ? '#ffe4a3' : '#dce9ff';
    var cloud = '#e8f0f2';
    var shadow = '#a9bec8';
    var rain = '#8bd8ef';
    var cls = className ? ' class="' + className + '"' : '';
    var open = '<svg' + cls + ' width="' + size + '" height="' + size + '" viewBox="0 0 64 64" fill="none" aria-hidden="true">';

    if (kind === 'clear') {
      return open +
        '<defs><radialGradient id="s' + id + '"><stop stop-color="#fff8d9"/><stop offset="1" stop-color="' + sun + '"/></radialGradient></defs>' +
        '<g stroke="' + sun + '" stroke-width="2" stroke-linecap="round" opacity=".75">' +
        '<path d="M32 5v6M32 53v6M5 32h6M53 32h6M13 13l4 4M47 47l4 4M51 13l-4 4M17 47l-4 4"/></g>' +
        '<circle cx="32" cy="32" r="13" fill="url(#s' + id + ')"/>' +
        (isDay ? '' : '<circle cx="38" cy="26" r="12" fill="#253554"/>') +
        '</svg>';
    }
    if (kind === 'thunder') {
      return open +
        '<path d="M20 39a12 12 0 1 1 2-23 15 15 0 0 1 28 7 9 9 0 0 1-2 18H22" fill="' + shadow + '"/>' +
        '<path d="M18 38a10 10 0 0 1 2-20 13 13 0 0 1 25 7 8 8 0 0 1 0 16H22" fill="' + cloud + '"/>' +
        '<path d="m34 36-9 14h8l-3 10 12-16h-8l5-8Z" fill="#ffe080"/>' +
        '</svg>';
    }
    var body = '';
    if (kind === 'cloud' || kind === 'overcast' || kind === 'rain' || kind === 'snow' || kind === 'fog') {
      body += (kind === 'cloud' ? '<circle cx="23" cy="23" r="11" fill="' + sun + '" opacity=".95"/>' : '') +
        '<path d="M17 43a11 11 0 0 1 1-22 14 14 0 0 1 27 6 9 9 0 0 1 1 18H20" fill="' + shadow + '" opacity=".8"/>' +
        '<path d="M15 39a10 10 0 0 1 2-20 13 13 0 0 1 25 7 8 8 0 0 1 0 16H20" fill="' + cloud + '"/>';
    }
    if (kind === 'rain') body += '<g stroke="' + rain + '" stroke-width="3" stroke-linecap="round"><path d="m22 47-2 6M33 47l-2 6M44 47l-2 6"/></g>';
    if (kind === 'snow') body += '<g fill="#eefaff"><circle cx="22" cy="51" r="2.5"/><circle cx="33" cy="48" r="2.5"/><circle cx="44" cy="52" r="2.5"/></g>';
    if (kind === 'fog') body += '<g stroke="#d8e4e8" stroke-width="3" stroke-linecap="round"><path d="M15 48h34M20 55h29"/></g>';
    return open + body + '</svg>';
  }

  // ---------------------------------------------------------------------------
  // 应用状态
  // ---------------------------------------------------------------------------
  var state = {
    city: readLocal(KEYS.city, null) || DEFAULT_CITY,
    prefs: Object.assign({}, DEFAULT_PREFERENCES, readLocal(KEYS.prefs, {})),
    favorites: readLocal(KEYS.favorites, []),
    recent: readLocal(KEYS.recent, []),
    data: null,
    loading: true,
    refreshing: false,
    error: null,
    fromCache: false,
    toast: '',
    toastTimer: null,
    selectedHour: 0,
    dialog: null, // 'city' | 'settings' | null
    notice: readLocal(KEYS.notice, null) === null,
    locationDenied: false,
    bannerDismissed: false,
    locating: false
  };

  var weatherRequest = { controller: null, lastKey: '' };
  var searchState = { timer: null, controller: null, query: '' };
  var renderedDialog = null; // 当前 dialogRoot 中渲染的是哪个对话框
  var dialogFocus = { active: false, opener: null }; // 模态弹窗的焦点管理状态
  var prevDialogOpen = false;                        // 上一轮渲染时是否存在 role=dialog 弹窗

  // 实时值供动画引擎读取（避免粒子重启）
  var live = { windSpeed: 10 };

  function getCachedWeather(cityId) {
    var cached = readLocal(KEYS.data, null);
    return cached && cached.city && cached.city.id === cityId ? cached : null;
  }

  function saveCity(city) { writeLocal(KEYS.city, city); }

  function setPatch(patch) {
    Object.keys(patch).forEach(function (key) { state[key] = patch[key]; });
    renderChrome();
  }

  // ---------------------------------------------------------------------------
  // 天气加载（移植自 src/hooks/useWeather.ts）
  // ---------------------------------------------------------------------------
  function loadWeather(force) {
    var requestKey = state.city.id + ':' + (force ? 'force' : 'normal');
    if (weatherRequest.lastKey === requestKey && weatherRequest.controller && !weatherRequest.controller.signal.aborted) return;
    weatherRequest.lastKey = requestKey;
    if (weatherRequest.controller) weatherRequest.controller.abort();
    var controller = new AbortController();
    weatherRequest.controller = controller;
    var city = state.city;
    var cached = getCachedWeather(city.id);
    if (cached) {
      setPatch({ data: cached.data, fromCache: Date.now() - cached.data.fetchedAt >= CACHE_TTL, loading: false });
    } else {
      setPatch({ loading: true });
    }
    setPatch({ refreshing: true, error: null });
    fetchWeather(city, controller.signal).then(function (result) {
      writeLocal(KEYS.data, { city: city, data: result });
      if (controller.signal.aborted) return;
      setPatch({ data: result, fromCache: false });
    }).catch(function (err) {
      if (controller.signal.aborted) return;
      if (cached) {
        setPatch({ data: cached.data, fromCache: true, error: '实时数据暂时不可用，已显示上次缓存。' });
      } else {
        setPatch({ error: (err && err.message) || '天气加载失败，请稍后重试。' });
      }
    }).finally(function () {
      if (!controller.signal.aborted) {
        setPatch({ loading: false, refreshing: false });
        weatherRequest.lastKey = '';
      }
    });
  }

  function refreshWeather() { loadWeather(true); }

  // ---------------------------------------------------------------------------
  // 场景计算
  // ---------------------------------------------------------------------------
  function computeScene() {
    var data = state.data;
    var timeZone = (data && data.timezone) || state.city.timezone || 'Asia/Shanghai';
    var local = getCityParts(timeZone);
    var month = Number(local.month);
    var automaticSeason = getSeason(month, state.city.latitude);
    var season = state.prefs.season === 'auto' ? automaticSeason : state.prefs.season;
    var phase = data ? getDayPhase(data) : 'day';
    var kind = data ? weatherKind(data.current.weatherCode) : 'clear';
    var styleClass = state.prefs.visualStyle === 'scene'
      ? (phase === 'night' || phase === 'dusk' ? 'style-dark' : 'style-scene')
      : 'style-' + state.prefs.visualStyle;
    return { timeZone: timeZone, local: local, season: season, phase: phase, kind: kind, styleClass: styleClass };
  }

  // ---------------------------------------------------------------------------
  // 渲染：外壳（header/banner/notice/toast/dialog 容器）
  // ---------------------------------------------------------------------------
  var appEl = document.getElementById('app');
  var mainEl = document.getElementById('main-content');
  var bannerSlot = document.getElementById('status-banner-slot');
  var dialogRoot = document.getElementById('dialog-root');
  var toastSlot = document.getElementById('toast-slot');
  var noticeEl = document.getElementById('location-notice');
  var headerCityEl = document.getElementById('header-city');
  var mistEl = document.getElementById('atmos-mist');
  var heatEl = document.getElementById('atmos-heat');

  function renderChrome() {
    var scene = computeScene();
    appEl.className = 'app ' + scene.styleClass + (state.prefs.animations ? ' animations-on' : ' animations-off');
    appEl.setAttribute('data-season', scene.season);
    appEl.setAttribute('data-phase', scene.phase);
    appEl.setAttribute('data-kind', scene.kind);
    headerCityEl.textContent = state.city.name;
    renderBanner();
    renderNotice();
    renderToast();
    renderAtmosphere(scene);
    renderMain(scene);
    if (state.dialog === 'city') {
      // 城市对话框含文本输入，仅在首次打开时整体构建；后续状态更新只刷新结果列表，避免输入失焦丢值
      if (renderedDialog !== 'city') renderCityDialog();
      else renderCityResults();
    } else if (state.dialog === 'settings') {
      renderSettingsDialog();
    } else {
      renderedDialog = null;
      dialogRoot.innerHTML = '';
    }
    syncModalFocus();
  }

  // ---------------------------------------------------------------------------
  // 模态弹窗焦点管理：打开时记录来源焦点，关闭时还原；Tab 循环限制在弹窗内
  // ---------------------------------------------------------------------------
  function activeModal() {
    if (state.dialog) {
      var dialog = dialogRoot.querySelector('[role="dialog"]');
      if (dialog) return dialog;
    }
    if (noticeEl && !noticeEl.hidden) {
      var notice = noticeEl.querySelector('[role="dialog"]');
      if (notice) return notice;
    }
    return null;
  }

  function focusablesIn(container) {
    var nodes = container.querySelectorAll(
      'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
    );
    return Array.prototype.slice.call(nodes);
  }

  /**
   * 弹窗从“无”到“有”时记录当前焦点，从“有”到“无”时把焦点还回去。
   * 键盘与读屏用户因此不会在弹窗关闭后丢失位置。
   * 只在开合转换时动作：弹窗内部的重新渲染不会抢走焦点（否则改设置时焦点会乱跳）。
   */
  function syncModalFocus() {
    var dialogEl = state.dialog ? dialogRoot.querySelector('[role="dialog"]') : null;
    var noticeOpen = !!(noticeEl && !noticeEl.hidden);
    var open = !!(dialogEl || noticeOpen);

    if (!open) {
      if (dialogFocus.active) {
        dialogFocus.active = false;
        var opener = dialogFocus.opener;
        dialogFocus.opener = null;
        if (opener && opener !== document.body && typeof opener.focus === 'function' && document.contains(opener)) {
          try { opener.focus(); } catch (e) { /* 元素已不可聚焦时忽略 */ }
        }
      }
    } else if (!dialogFocus.active) {
      dialogFocus.active = true;
      dialogFocus.opener = document.activeElement;
    } else if (!dialogEl && prevDialogOpen && noticeOpen) {
      // 上层弹窗关闭、但首次访问的定位说明仍然打开：把焦点移到说明里的第一个可操作按钮
      var remaining = noticeEl.querySelector('[role="dialog"]');
      var remainingItems = remaining ? focusablesIn(remaining) : [];
      if (remainingItems.length > 0) {
        try { remainingItems[0].focus(); } catch (e) { /* 忽略 */ }
      }
    }

    prevDialogOpen = !!dialogEl;
  }

  function renderBanner() {
    var show = !state.bannerDismissed && !!(state.error || state.locationDenied || state.fromCache);
    if (!show) { bannerSlot.innerHTML = ''; return; }
    var text = state.locationDenied ? '定位不可用，手动搜索同样方便。' : (state.error || '正在显示缓存天气。');
    var action = state.locationDenied
      ? '<button type="button" data-action="open-city">搜索城市</button>'
      : '<button type="button" data-action="refresh">重新获取</button>';
    bannerSlot.innerHTML =
      '<div class="status-banner" role="status"><span>' + escapeHtml(text) + '</span>' + action +
      '<button type="button" data-action="dismiss-banner" aria-label="关闭提示">' + icon('x', 15) + '</button></div>';
  }

  function renderNotice() {
    noticeEl.hidden = !state.notice;
  }

  function renderToast() {
    if (!state.toast) { toastSlot.innerHTML = ''; return; }
    toastSlot.innerHTML =
      '<div class="toast" role="status">' + icon('check', 17) + '<span>' + escapeHtml(state.toast) +
      '</span><button type="button" data-action="dismiss-toast" aria-label="关闭通知">' + icon('x', 15) + '</button></div>';
  }

  function showToast(message) {
    state.toast = message;
    if (state.toastTimer) clearTimeout(state.toastTimer);
    state.toastTimer = setTimeout(function () { state.toast = ''; renderToast(); }, 3600);
    renderToast();
  }

  function renderAtmosphere(scene) {
    var temp = state.data ? state.data.current.temperature : 20;
    live.windSpeed = state.data ? state.data.current.windSpeed : 10;
    mistEl.hidden = !(scene.kind === 'fog' || scene.kind === 'overcast' || (scene.season === 'winter' && temp < 4));
    heatEl.hidden = !(scene.kind === 'clear' && scene.season === 'summer' && scene.phase === 'day' && temp >= 28 && state.prefs.animations);
    startAtmosphere(scene.season, scene.phase, scene.kind, state.prefs.animations);
  }

  // ---------------------------------------------------------------------------
  // 渲染：主内容
  // ---------------------------------------------------------------------------
  function renderMain(scene) {
    if (state.loading && !state.data) { renderLoading(); return; }
    if (!state.data) { renderEmpty(); return; }
    var scrollLeft = 0;
    var scrollHost = document.getElementById('hourly-scroll');
    if (scrollHost) scrollLeft = scrollHost.scrollLeft;
    mainEl.innerHTML = heroHtml(scene) + metricsHtml() + hourlyHtml() + dailyHtml(scene);
    var newScrollHost = document.getElementById('hourly-scroll');
    if (newScrollHost) newScrollHost.scrollLeft = scrollLeft;
    applyRangeTracks();
  }

  /**
   * 七日高低温区间条的位置与宽度改由脚本赋值（CSSOM），页面里不再出现内联 style 属性。
   * 原因：内容安全策略（style-src 'self'）会拦截内联样式属性，但不拦截脚本对
   * element.style 的赋值，因此这样改之后严格 CSP 也能正常渲染。
   */
  function applyRangeTracks() {
    var bars = mainEl.querySelectorAll('.range-track > i[data-range-left]');
    for (var i = 0; i < bars.length; i++) {
      var bar = bars[i];
      bar.style.left = bar.getAttribute('data-range-left') + '%';
      bar.style.width = bar.getAttribute('data-range-width') + '%';
      bar.removeAttribute('data-range-left');
      bar.removeAttribute('data-range-width');
    }
  }

  function renderLoading() {
    mainEl.innerHTML =
      '<section class="loading-scene page-shell" aria-busy="true" aria-label="正在加载' + escapeHtml(state.city.name) + '天气">' +
      '<div class="skeleton skeleton-meta"></div><div class="skeleton skeleton-temperature"></div>' +
      '<div class="skeleton skeleton-copy"></div>' +
      '<div class="loading-label"><span class="loader-dot"></span>正在读取 ' + escapeHtml(state.city.name) + ' 的天空…</div></section>';
  }

  function renderEmpty() {
    mainEl.innerHTML =
      '<section class="empty-state" id="overview">' + icon('cloud-sun', 56) +
      '<h1>暂时看不见这片天空</h1><p>' + escapeHtml(state.error || '天气数据尚未就绪，请重试或换一个城市。') + '</p>' +
      '<div><button type="button" class="primary-button" data-action="refresh">' + icon('refresh-cw', 17) + '重新加载</button>' +
      '<button type="button" class="secondary-button" data-action="open-city">选择城市</button></div></section>';
  }

  function weatherNarrative(kind, temperature, rain) {
    if (kind === 'thunder') return '雷雨正在附近活动，尽量减少户外停留，注意短时强降水。';
    if (kind === 'snow') return '雪花让城市慢了下来，外出注意防滑与保暖。';
    if (kind === 'rain') return rain >= 60 ? '雨水到访的可能性较高，出门记得带伞。' : '局部可能有雨，随身备一把轻便雨伞。';
    if (kind === 'fog') return '雾气降低了能见度，出行请预留更多时间。';
    if (kind === 'overcast') return '云层铺满天际，光线柔和，适合放慢一点节奏。';
    if (temperature >= 30) return '阳光热力十足，注意补水与防晒，避开正午长时间暴晒。';
    if (temperature <= 3) return '空气带着清冽寒意，外出请添衣保暖。';
    return rain >= 40 ? '天空总体平静，晚些时候仍有降水可能。' : '此刻天色正好，适合出门走走，感受风与光。';
  }

  function daylightDuration(sunrise, sunset) {
    if (!sunrise || !sunset) return '暂无数据';
    var start = localTimeFromIso(sunrise).split(':').map(Number);
    var end = localTimeFromIso(sunset).split(':').map(Number);
    var minutes = Math.max(0, (end[0] * 60 + end[1]) - (start[0] * 60 + start[1]));
    return Math.floor(minutes / 60) + ' 小时 ' + (minutes % 60) + ' 分';
  }

  function heroHtml(scene) {
    var data = state.data;
    var city = state.city;
    var prefs = state.prefs;
    var local = scene.local;
    var timeZone = scene.timeZone;
    var today = data.daily[0];
    var uv = (data.hourly[0] && data.hourly[0].uvIndex) || (today && today.uvIndexMax) || 0;
    var updatedAt = new Intl.DateTimeFormat('zh-CN', { timeZone: timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(data.fetchedAt);
    var dateKey = local.year + '-' + local.month + '-' + local.day;
    var todaySolar = null;
    data.daily.forEach(function (day) { if (day.date === dateKey) todaySolar = day; });
    if (!todaySolar) todaySolar = today;
    var isFavorite = state.favorites.some(function (item) { return item.id === city.id; });

    return '<section class="hero page-shell" id="overview">' +
      '<div class="hero-meta">' +
      '<div class="place-line"><span class="live-dot"></span>' + escapeHtml(city.country || '当前位置') + ' · ' + escapeHtml(city.admin1 || city.name) + '</div>' +
      '<div class="local-clock" id="local-clock" aria-label="当地时间"><span>' + local.hour + ':' + local.minute + '</span><small>:' + local.second + '</small></div>' +
      '<p id="hero-date">' + local.year + ' 年 ' + Number(local.month) + ' 月 ' + Number(local.day) + ' 日 · ' + local.weekday + ' · ' + timeZone.replace(/_/g, ' ') + '</p>' +
      '</div>' +
      '<div class="hero-grid">' +
      '<div class="hero-copy">' +
      '<div class="season-stamp"><span>' + seasonEnglish[scene.season] + '</span><i></i>' + seasonNames[scene.season] + '季 · ' + phaseLabels[scene.phase] + '</div>' +
      '<div class="temperature-lockup">' +
      '<span class="current-temperature">' + formatTemperature(data.current.temperature, prefs.temperatureUnit) + '</span>' +
      '<div class="temperature-side">' +
      weatherIconSvg(data.current.weatherCode, data.current.isDay, 76) +
      '<strong>' + weatherDescription(data.current.weatherCode) + '</strong>' +
      '<span>体感 ' + formatTemperature(data.current.apparentTemperature, prefs.temperatureUnit, true) + '</span>' +
      '</div></div>' +
      '<div class="high-low">' +
      '<span>' + icon('arrow-up', 15) + '最高 ' + formatTemperature(todaySolar ? todaySolar.temperatureMax : data.current.temperature, prefs.temperatureUnit) + '</span>' +
      '<span>' + icon('arrow-down', 15) + '最低 ' + formatTemperature(todaySolar ? todaySolar.temperatureMin : data.current.temperature, prefs.temperatureUnit) + '</span>' +
      '</div>' +
      '<p class="weather-note">' + weatherNarrative(scene.kind, data.current.temperature, (data.hourly[0] && data.hourly[0].precipitationProbability) || 0) + '</p>' +
      '</div>' +
      '<div class="celestial-panel" aria-hidden="true">' +
      '<div class="celestial-orb ' + scene.phase + '"><span></span><i></i></div>' +
      '<div class="orbital-ring ring-one"></div><div class="orbital-ring ring-two"></div>' +
      '<div class="weather-glyph">' + weatherIconSvg(data.current.weatherCode, data.current.isDay, 154) + '</div>' +
      '<span class="scene-caption">' + (scene.kind === 'clear' ? (scene.phase === 'night' ? 'MOONLIT SKY' : 'OPEN SKY') : weatherDescription(data.current.weatherCode).toUpperCase()) + '</span>' +
      '</div></div>' +
      '<div class="hero-bottom">' +
      '<div class="quick-actions">' +
      '<button type="button" class="secondary-button" data-action="open-city">' + icon('search', 17) + '切换城市</button>' +
      '<button type="button" class="icon-button bordered' + (isFavorite ? ' is-favorite' : '') + '" data-action="toggle-favorite" aria-label="' + (isFavorite ? '取消收藏当前城市' : '收藏当前城市') + '">' + icon('star', 18) + '</button>' +
      '<button type="button" class="icon-button bordered" data-action="refresh" aria-label="刷新天气">' + icon('refresh-cw', 18, state.refreshing ? 'spin' : '') + '</button>' +
      '</div>' +
      '<div class="update-note"><span class="' + (state.refreshing ? 'live-dot refreshing' : 'live-dot') + '"></span>' +
      (state.refreshing ? '正在更新气象数据' : (state.fromCache ? '缓存' : '更新') + '于 ' + updatedAt) + '<small>Open-Meteo</small></div>' +
      '</div></section>';
  }

  function metricHtml(iconName, label, value, detail) {
    return '<article class="metric-card"><div class="metric-icon">' + icon(iconName, 21) + '</div>' +
      '<span>' + label + '</span><strong>' + value + '</strong><small>' + detail + '</small></article>';
  }

  function metricsHtml() {
    var data = state.data;
    var prefs = state.prefs;
    var uv = (data.hourly[0] && data.hourly[0].uvIndex) || (data.daily[0] && data.daily[0].uvIndexMax) || 0;
    return '<section class="metrics-section page-shell" aria-label="当前天气详情">' +
      metricHtml('droplets', '相对湿度', data.current.humidity + '%',
        data.current.humidity > 70 ? '空气湿润' : data.current.humidity < 35 ? '空气偏干' : '体感舒适') +
      metricHtml('wind', '风', formatWind(data.current.windSpeed, prefs.windUnit),
        windDirection(data.current.windDirection) + ' · ' + Math.round(data.current.windDirection) + '°') +
      metricHtml('umbrella', '降水概率', ((data.hourly[0] && data.hourly[0].precipitationProbability) || 0) + '%',
        '过去一小时 ' + data.current.precipitation + ' mm') +
      metricHtml('sun', '紫外线', uv.toFixed(1), uvDescription(uv)) +
      metricHtml('eye', '能见度', visibilityText(data.current.visibility),
        data.current.visibility >= 10000 ? '视野清晰' : '注意视野变化') +
      metricHtml('gauge', '海平面气压', String(Math.round(data.current.pressure)), 'hPa') +
      '</section>';
  }

  function hourlyHtml() {
    var data = state.data;
    var prefs = state.prefs;
    var hours = data.hourly;
    var width = 1120, height = 150, padX = 32;
    var values = hours.map(function (h) { return h.temperature; });
    var min = Math.min.apply(null, values);
    var max = Math.max.apply(null, values);
    var range = Math.max(2, max - min);
    var selected = Math.min(state.selectedHour, hours.length - 1);
    var points = hours.map(function (hour, index) {
      return {
        x: padX + index * ((width - padX * 2) / Math.max(1, hours.length - 1)),
        y: 24 + (max - hour.temperature) / range * (height - 62),
        value: hour.temperature
      };
    });
    var line = points.map(function (p, index) { return (index === 0 ? 'M' : 'L') + p.x + ',' + p.y; }).join(' ');
    var area = line + ' L' + (points.length ? points[points.length - 1].x : width) + ',' + height + ' L' + (points.length ? points[0].x : 0) + ',' + height + ' Z';
    var active = hours[selected];

    var chartPoints = points.map(function (p, index) {
      return '<g><circle cx="' + p.x + '" cy="' + p.y + '" r="' + (selected === index ? 5 : 3) + '" fill="var(--chart-color)" stroke="var(--surface-solid)" stroke-width="2"/>' +
        '<text x="' + p.x + '" y="' + (p.y - 13) + '" text-anchor="middle" class="chart-temp">' + formatTemperature(p.value, prefs.temperatureUnit) + '</text></g>';
    }).join('');

    var hourButtons = hours.map(function (hour, index) {
      return '<button type="button" class="hour-item' + (selected === index ? ' is-selected' : '') + '" data-action="select-hour" data-index="' + index + '" aria-pressed="' + (selected === index) + '" aria-label="' +
        formatHour(hour.time) + '，' + weatherDescription(hour.weatherCode) + '，' + formatTemperature(hour.temperature, prefs.temperatureUnit, true) + '，降水概率' + hour.precipitationProbability + '%">' +
        '<span>' + (index === 0 ? '现在' : formatHour(hour.time)) + '</span>' +
        weatherIconSvg(hour.weatherCode, hour.isDay, 32) +
        '<span class="hour-rain">' + (hour.precipitationProbability > 0 ? hour.precipitationProbability + '%' : '—') + '</span></button>';
    }).join('');

    return '<section class="forecast-section page-shell" id="hourly">' +
      '<header class="section-heading"><div><span class="section-kicker">NEXT 24 HOURS</span><h2>一天，由此展开</h2></div><p>逐小时温度与降水趋势</p></header>' +
      '<div class="hourly-shell">' +
      '<div class="hourly-summary" aria-live="polite"><span>' + (selected === 0 ? '现在' : formatHour(active.time)) + '</span>' +
      '<strong>' + formatTemperature(active.temperature, prefs.temperatureUnit, true) + '</strong>' +
      '<span>' + weatherDescription(active.weatherCode) + '</span>' +
      '<span class="rain-prob">降水 ' + active.precipitationProbability + '%</span></div>' +
      '<div class="hourly-scroll" id="hourly-scroll" tabIndex="0" aria-label="未来二十四小时预报，可横向滚动">' +
      '<div class="hourly-chart-wrap">' +
      '<svg class="temperature-chart" viewBox="0 0 ' + width + ' ' + height + '" role="img" aria-label="二十四小时温度变化曲线">' +
      '<defs><linearGradient id="chartArea" x1="0" y1="0" x2="0" y2="1">' +
      '<stop offset="0" stop-color="var(--chart-color)" stop-opacity=".24"/>' +
      '<stop offset="1" stop-color="var(--chart-color)" stop-opacity="0"/></linearGradient></defs>' +
      '<path d="' + area + '" fill="url(#chartArea)"/>' +
      '<path d="' + line + '" fill="none" stroke="var(--chart-color)" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/>' +
      chartPoints + '</svg>' +
      '<div class="hourly-items">' + hourButtons + '</div>' +
      '</div></div></div></section>';
  }

  function dailyHtml(scene) {
    var data = state.data;
    var prefs = state.prefs;
    var days = data.daily;
    var local = scene.local;
    var dateKey = local.year + '-' + local.month + '-' + local.day;
    var todaySolar = null;
    days.forEach(function (day) { if (day.date === dateKey) todaySolar = day; });
    if (!todaySolar) todaySolar = days[0];

    var overallMin = Math.min.apply(null, days.map(function (d) { return d.temperatureMin; }));
    var overallMax = Math.max.apply(null, days.map(function (d) { return d.temperatureMax; }));
    var range = Math.max(1, overallMax - overallMin);

    var rows = days.map(function (day, index) {
      var left = (day.temperatureMin - overallMin) / range * 100;
      var widthPct = Math.max(8, (day.temperatureMax - day.temperatureMin) / range * 100);
      var barWidth = Math.min(widthPct, 100 - left);
      return '<article class="day-row">' +
        '<div class="day-date"><strong>' + formatDay(day.date, index) + '</strong><span>' + formatMonthDay(day.date) + '</span></div>' +
        '<div class="day-condition">' + weatherIconSvg(day.weatherCode, true, 38) + '<span>' + weatherDescription(day.weatherCode) + '</span></div>' +
        '<div class="day-rain" title="降水概率">' + icon('droplets', 14) + day.precipitationProbabilityMax + '%</div>' +
        '<div class="day-range"><span>' + formatTemperature(day.temperatureMin, prefs.temperatureUnit) + '</span>' +
        '<div class="range-track" aria-hidden="true"><i data-range-left="' + left.toFixed(2) + '" data-range-width="' + barWidth.toFixed(2) + '"></i></div>' +
        '<strong>' + formatTemperature(day.temperatureMax, prefs.temperatureUnit) + '</strong></div>' +
        '<div class="day-sun"><span>' + icon('sunrise', 14) + localTimeFromIso(day.sunrise) + '</span>' +
        '<span>' + icon('sunset', 14) + localTimeFromIso(day.sunset) + '</span></div></article>';
    }).join('');

    var sunArcDays = [todaySolar].concat(days.filter(function (d) { return d.date !== todaySolar.date; }));
    var sunData = Object.assign({}, data, { daily: sunArcDays });
    var progress = getDayProgress(sunData);
    var angle = Math.PI * progress;
    var orbX = 18 + 164 * progress;
    var orbY = 77 - Math.sin(angle) * 56;

    return '<section class="forecast-section daily-section page-shell" id="daily">' +
      '<header class="section-heading"><div><span class="section-kicker">NEXT 7 DAYS</span><h2>未来一周的节奏</h2></div><p>每日温度、降水与日照</p></header>' +
      '<div class="daily-layout">' +
      '<div class="daily-list">' + rows + '</div>' +
      '<aside class="solar-column">' +
      '<div class="sun-arc-card">' +
      '<div class="sun-arc-heading"><span>日照轨迹</span><strong>' + Math.round(progress * 100) + '%</strong></div>' +
      '<svg viewBox="0 0 200 94" role="img" aria-label="日出' + localTimeFromIso(todaySolar.sunrise) + '，日落' + localTimeFromIso(todaySolar.sunset) + '，当前日照进度' + Math.round(progress * 100) + '%">' +
      '<defs><linearGradient id="sunArcGradient" x1="0" x2="1"><stop stop-color="#f5bd8b"/><stop offset=".5" stop-color="#ffe6a7"/><stop offset="1" stop-color="#e99781"/></linearGradient></defs>' +
      '<path d="M18 77 Q100 -35 182 77" class="sun-arc-base"/>' +
      '<path d="M18 77 Q100 -35 182 77" pathLength="100" stroke-dasharray="' + (progress * 100) + ' 100" class="sun-arc-progress"/>' +
      '<line x1="10" y1="77" x2="190" y2="77" class="sun-arc-horizon"/>' +
      '<g transform="translate(' + orbX + ' ' + orbY + ')" class="sun-arc-orb">' +
      '<circle r="9" fill="#ffe6a7" opacity=".18"/><circle r="4.5" fill="#fff0be"/></g></svg>' +
      '<div class="sun-times">' +
      '<span>' + icon('sunrise', 16) + '<small>日出</small><strong>' + localTimeFromIso(todaySolar.sunrise) + '</strong></span>' +
      icon('moon', 15, 'sun-moon') +
      '<span>' + icon('sunset', 16) + '<small>日落</small><strong>' + localTimeFromIso(todaySolar.sunset) + '</strong></span>' +
      '</div></div>' +
      '<div class="daylight-note"><span>今日日照</span><strong>' + daylightDuration(todaySolar.sunrise, todaySolar.sunset) + '</strong>' +
      '<p>太阳轨迹按所选城市的当地日出、日落时间计算。</p></div>' +
      '</aside></div></section>';
  }

  // ---------------------------------------------------------------------------
  // 城市搜索对话框（移植自 src/components/CityDialog.tsx）
  // ---------------------------------------------------------------------------
  function renderCityDialog() {
    renderedDialog = 'city';
    dialogRoot.innerHTML =
      '<div class="modal-backdrop" data-backdrop="city">' +
      '<section class="dialog city-dialog" role="dialog" aria-modal="true" aria-labelledby="city-dialog-title">' +
      '<header class="dialog-header"><div><span class="section-kicker">PLACES</span><h2 id="city-dialog-title">你想看哪里的天空？</h2></div>' +
      '<button type="button" class="icon-button" data-action="close-dialog" aria-label="关闭城市搜索">' + icon('x', 21) + '</button></header>' +
      '<div class="search-field">' + icon('search', 20) +
      '<input id="city-search-input" placeholder="搜索城市，或输入纬度, 经度" aria-label="搜索城市或经纬度" autocomplete="off" />' +
      '<button type="button" class="clear-search" id="city-search-clear" data-action="clear-search" aria-label="清空搜索" hidden>' + icon('x', 17) + '</button></div>' +
      '<button type="button" class="locate-row" data-action="locate">' +
      icon('locate-fixed', 19, state.locating ? 'spin' : '') +
      '<span><strong>' + (state.locating ? '正在获取位置…' : '使用我的当前位置') + '</strong><small>仅在你确认后请求浏览器定位权限</small></span>' +
      icon('navigation', 17) + '</button>' +
      '<div class="city-results" id="city-results" aria-live="polite"></div>' +
      '</section></div>';

    var input = document.getElementById('city-search-input');
    input.value = searchState.query || '';
    input.addEventListener('input', onSearchInput);
    setTimeout(function () { input.focus(); }, 80);
    renderCityResults();
  }

  function onSearchInput() {
    var input = document.getElementById('city-search-input');
    var clearBtn = document.getElementById('city-search-clear');
    var query = input ? input.value : '';
    searchState.query = query;
    if (clearBtn) clearBtn.hidden = !query;
    if (searchState.timer) clearTimeout(searchState.timer);
    if (searchState.controller) searchState.controller.abort();
    searchState.controller = null;

    var value = query.trim();
    if (!value) { renderCityResults(); return; }

    var coordinates = value.match(/^(-?\d+(?:\.\d+)?)\s*[,，\s]\s*(-?\d+(?:\.\d+)?)$/);
    if (coordinates) {
      var latitude = Number(coordinates[1]);
      var longitude = Number(coordinates[2]);
      if (Math.abs(latitude) <= 90 && Math.abs(longitude) <= 180) {
        searchState.coordResult = [{
          id: 'coord-' + latitude + '-' + longitude,
          name: latitude.toFixed(3) + ', ' + longitude.toFixed(3),
          admin1: '经纬度位置',
          latitude: latitude,
          longitude: longitude
        }];
        renderCityResults();
        return;
      }
      searchState.coordResult = null;
    } else {
      searchState.coordResult = null;
    }

    if (value.length < 2) {
      searchState.pendingMessage = '请输入至少两个字符，或输入“纬度, 经度”。';
      renderCityResults();
      return;
    }
    searchState.pendingMessage = null;
    searchState.searching = true;
    renderCityResults();
    searchState.timer = setTimeout(function () {
      if (searchState.controller) searchState.controller.abort();
      var controller = new AbortController();
      searchState.controller = controller;
      searchCities(value, controller.signal).then(function (cities) {
        if (controller.signal.aborted) return;
        searchState.searching = false;
        searchState.results = cities;
        searchState.pendingMessage = cities.length ? null : '未找到匹配城市，试试完整城市名或经纬度。';
        renderCityResults();
      }).catch(function (err) {
        if (controller.signal.aborted) return;
        searchState.searching = false;
        searchState.results = [];
        searchState.pendingMessage = (err && err.message) || '搜索失败，请重试。';
        renderCityResults();
      });
    }, 380);
  }

  function cityResultHtml(city) {
    var isCurrent = state.city.id === city.id;
    var favorite = state.favorites.some(function (item) { return item.id === city.id; });
    var sub = [city.admin1, city.country].filter(Boolean).join(' · ') ||
      city.latitude.toFixed(2) + ', ' + city.longitude.toFixed(2);
    return '<div class="city-result' + (isCurrent ? ' is-current' : '') + '">' +
      '<button type="button" class="city-select" data-action="select-city" data-city=\'' + escapeAttr(JSON.stringify(city)) + '\'>' +
      icon('map-pin', 18) +
      '<span><strong>' + escapeHtml(city.name) + '</strong><small>' + escapeHtml(sub) + '</small></span>' +
      (isCurrent ? '<em>当前</em>' : '') + '</button>' +
      '<button type="button" class="icon-button favorite-button' + (favorite ? ' is-favorite' : '') + '" data-action="toggle-favorite-dialog" data-city=\'' + escapeAttr(JSON.stringify(city)) + '\' aria-label="' + (favorite ? '取消收藏' : '收藏') + escapeHtml(city.name) + '">' +
      icon('star', 18) + '</button></div>';
  }

  function renderCityResults() {
    var host = document.getElementById('city-results');
    if (!host) return;
    var input = document.getElementById('city-search-input');
    var query = (input ? input.value : (searchState.query || '')).trim();
    var html = '';

    if (searchState.searching) {
      html += '<div class="search-status"><span class="loader-dot"></span>正在寻找城市…</div>';
    } else if (searchState.pendingMessage) {
      html += '<p class="search-status">' + escapeHtml(searchState.pendingMessage) + '</p>';
    } else if (searchState.coordResult) {
      html += '<div class="city-group"><h3>搜索结果</h3>' + searchState.coordResult.map(cityResultHtml).join('') + '</div>';
    } else if (query && searchState.results && searchState.results.length > 0) {
      html += '<div class="city-group"><h3>搜索结果</h3>' + searchState.results.map(cityResultHtml).join('') + '</div>';
    }

    if (!query) {
      if (state.favorites.length > 0) {
        html += '<div class="city-group"><h3>' + icon('star', 15) + '收藏城市</h3>' + state.favorites.map(cityResultHtml).join('') + '</div>';
      }
      var recentFiltered = state.recent.filter(function (city) {
        return !state.favorites.some(function (item) { return item.id === city.id; });
      });
      if (recentFiltered.length > 0) {
        html += '<div class="city-group"><h3>' + icon('clock-3', 15) + '最近使用</h3>' + recentFiltered.map(cityResultHtml).join('') + '</div>';
      }
      if (!state.favorites.length && !state.recent.length) {
        html += '<div class="city-empty">' + icon('navigation', 30) + '<p>搜索城市后，可将其加入收藏。<br>最近访问会自动保存在此浏览器。</p></div>';
      }
    }
    host.innerHTML = html;
  }

  // ---------------------------------------------------------------------------
  // 设置对话框（移植自 src/components/SettingsDialog.tsx）
  // ---------------------------------------------------------------------------
  function renderSettingsDialog() {
    renderedDialog = 'settings';
    var prefs = state.prefs;
    function seg(current, key, options) {
      return '<div class="segmented-control' + (options.length === 3 ? ' three' : '') + '">' + options.map(function (opt) {
        return '<button type="button" class="' + (current === opt[0] ? 'active' : '') + '" data-action="set-pref" data-key="' + key + '" data-value="' + opt[0] + '">' + opt[1] + '</button>';
      }).join('') + '</div>';
    }
    var seasonOpts = [['auto', '自动'], ['spring', '春'], ['summer', '夏'], ['autumn', '秋'], ['winter', '冬']];
    var seasonButtons = '<div class="season-options">' + seasonOpts.map(function (opt) {
      var active = prefs.season === opt[0];
      return '<button type="button" class="season-option ' + opt[0] + (active ? ' active' : '') + '" data-action="set-pref" data-key="season" data-value="' + opt[0] + '" aria-pressed="' + active + '">' +
        '<span class="season-swatch"></span>' + opt[1] + (active ? icon('check', 15) : '') + '</button>';
    }).join('') + '</div>';

    dialogRoot.innerHTML =
      '<div class="modal-backdrop" data-backdrop="settings">' +
      '<section class="dialog settings-dialog" role="dialog" aria-modal="true" aria-labelledby="settings-title">' +
      '<header class="dialog-header"><div><span class="section-kicker">PREFERENCES</span><h2 id="settings-title">让天空合你心意</h2></div>' +
      '<button type="button" class="icon-button" data-action="close-dialog" aria-label="关闭设置">' + icon('x', 21) + '</button></header>' +
      '<div class="setting-group"><div class="setting-label"><strong>温度单位</strong><span>预报与当前温度同步切换</span></div>' +
      seg(prefs.temperatureUnit, 'temperatureUnit', [['c', '摄氏度 °C'], ['f', '华氏度 °F']]) + '</div>' +
      '<div class="setting-group"><div class="setting-label"><strong>风速单位</strong><span>气象数据始终按公制请求，本地换算</span></div>' +
      seg(prefs.windUnit, 'windUnit', [['kmh', 'km/h'], ['ms', 'm/s']]) + '</div>' +
      '<div class="setting-group"><div class="setting-label"><strong>季节主题</strong><span>自动模式按当地月份与南北半球判断</span></div>' + seasonButtons + '</div>' +
      '<div class="setting-group"><div class="setting-label"><strong>视觉风格</strong><span>与场景协调，也可固定浅色或深色</span></div>' +
      seg(prefs.visualStyle, 'visualStyle', [['scene', '跟随场景'], ['light', '浅色'], ['dark', '深色']]) + '</div>' +
      '<div class="setting-row"><div><strong>环境动画</strong><span>关闭后保留静态场景；系统减少动态效果设置优先</span></div>' +
      '<button type="button" role="switch" aria-checked="' + prefs.animations + '" class="switch' + (prefs.animations ? ' is-on' : '') + '" data-action="toggle-animations"><span></span></button></div>' +
      '<div class="storage-note"><strong>本地存储说明</strong>' +
      '<p>城市、收藏、最近访问、偏好及最近天气缓存仅保存在当前浏览器，不会跨设备同步。清除浏览器数据会将其删除。</p>' +
      '<div class="settings-actions">' +
      '<button type="button" class="text-button" data-action="reset-prefs">' + icon('rotate-ccw', 15) + '恢复默认偏好</button>' +
      '<button type="button" class="text-button danger" data-action="clear-data">清除本地数据</button>' +
      '</div></div></section></div>';
  }

  // ---------------------------------------------------------------------------
  // 动画引擎（移植自 src/components/Atmosphere.tsx）
  // ---------------------------------------------------------------------------
  var atmosphere = { key: '', stop: null };

  function startAtmosphere(season, phase, kind, animations) {
    var key = season + '|' + phase + '|' + kind + '|' + (animations ? 'on' : 'off');
    if (atmosphere.key === key) return;
    atmosphere.key = key;
    if (atmosphere.stop) { atmosphere.stop(); atmosphere.stop = null; }

    var canvas = document.getElementById('weather-canvas');
    if (!canvas) return;
    var context = canvas.getContext('2d');
    if (!context) return;

    var width = 0, height = 0, frame = 0, lastFrame = 0;
    var particles = [];
    var visible = !document.hidden;
    var lightningAt = performance.now() + 7000 + Math.random() * 7000;
    var flashUntil = 0;
    var reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    var active = animations && !reduced;
    var mobile = window.innerWidth < 700;
    var particleType = kind === 'rain' || kind === 'thunder' ? 'rain'
      : kind === 'snow' ? 'snow'
      : kind === 'clear' && season === 'spring' ? 'petal'
      : kind === 'clear' && season === 'autumn' ? 'leaf'
      : kind === 'clear' && phase === 'night' ? 'star' : 'mote';
    var baseCount = particleType === 'rain' ? 64 : particleType === 'snow' ? 46 : particleType === 'star' ? 52 : 22;
    var count = active ? (mobile ? Math.round(baseCount * 0.55) : baseCount) : 0;

    function makeParticle(index, initial) {
      var type = particleType;
      var star = type === 'star';
      return {
        x: Math.random() * width,
        y: initial ? Math.random() * height : star ? Math.random() * height * 0.65 : -20 - index * 2,
        vx: type === 'rain' ? 0.7 + live.windSpeed / 40 : (Math.random() - 0.5) * 0.45,
        vy: type === 'rain' ? 8 + Math.random() * 6 : type === 'snow' ? 0.6 + Math.random() : star ? 0 : 0.25 + Math.random() * 0.5,
        size: type === 'rain' ? 7 + Math.random() * 12 : type === 'petal' || type === 'leaf' ? 3 + Math.random() * 4 : 1 + Math.random() * 2.4,
        rotation: Math.random() * Math.PI * 2,
        spin: (Math.random() - 0.5) * 0.035,
        opacity: 0.25 + Math.random() * 0.6,
        type: type
      };
    }

    function resize() {
      width = window.innerWidth;
      height = window.innerHeight;
      var ratio = Math.min(window.devicePixelRatio || 1, 1.5);
      canvas.width = Math.round(width * ratio);
      canvas.height = Math.round(height * ratio);
      canvas.style.width = width + 'px';
      canvas.style.height = height + 'px';
      context.setTransform(ratio, 0, 0, ratio, 0, 0);
      particles = [];
      for (var i = 0; i < count; i += 1) particles.push(makeParticle(i));
    }

    function drawPetal(particle) {
      context.save();
      context.translate(particle.x, particle.y);
      context.rotate(particle.rotation);
      context.globalAlpha = particle.opacity;
      context.fillStyle = particle.type === 'leaf' ? '#e3a14d' : '#ffd2dc';
      context.beginPath();
      context.ellipse(0, 0, particle.size * 1.5, particle.size * 0.7, 0, 0, Math.PI * 2);
      context.fill();
      context.restore();
    }

    function render(now) {
      if (!visible || !active) return;
      frame = requestAnimationFrame(render);
      if (now - lastFrame < 1000 / 30) return;
      lastFrame = now;
      context.clearRect(0, 0, width, height);
      var wind = Math.sin(now * 0.00035) * 0.35 + Math.min(live.windSpeed / 45, 1.4);

      for (var index = 0; index < particles.length; index += 1) {
        var particle = particles[index];
        if (particle.type === 'star') {
          context.globalAlpha = particle.opacity * (0.55 + Math.sin(now * 0.001 + index) * 0.35);
          context.fillStyle = '#e6f0ff';
          context.beginPath();
          context.arc(particle.x, particle.y, particle.size * 0.65, 0, Math.PI * 2);
          context.fill();
          continue;
        }
        particle.x += particle.vx + wind * (particle.type === 'rain' ? 0.2 : 1);
        particle.y += particle.vy;
        particle.rotation += particle.spin;
        if (particle.y > height + 30 || particle.x > width + 40 || particle.x < -40) particles[index] = makeParticle(index, false);
        if (particle.type === 'rain') {
          context.globalAlpha = particle.opacity * 0.65;
          context.strokeStyle = '#b9e5f2';
          context.lineWidth = 1;
          context.beginPath();
          context.moveTo(particle.x, particle.y);
          context.lineTo(particle.x - wind * 2, particle.y - particle.size);
          context.stroke();
        } else if (particle.type === 'snow') {
          context.globalAlpha = particle.opacity;
          context.fillStyle = '#f2f8ff';
          context.beginPath();
          context.arc(particle.x, particle.y, particle.size, 0, Math.PI * 2);
          context.fill();
        } else if (particle.type === 'petal' || particle.type === 'leaf') {
          drawPetal(particle);
        } else {
          context.globalAlpha = particle.opacity * 0.25;
          context.fillStyle = '#fff6d6';
          context.beginPath();
          context.arc(particle.x, particle.y, particle.size, 0, Math.PI * 2);
          context.fill();
        }
      }
      context.globalAlpha = 1;
      if (kind === 'thunder' && now > lightningAt) {
        flashUntil = now + 90;
        lightningAt = now + 10000 + Math.random() * 9000;
      }
      if (now < flashUntil) {
        context.fillStyle = 'rgba(220, 232, 255, 0.13)';
        context.fillRect(0, 0, width, height);
      }
    }

    function onVisibility() {
      visible = !document.hidden;
      if (visible && active) {
        lastFrame = 0;
        frame = requestAnimationFrame(render);
      } else {
        cancelAnimationFrame(frame);
      }
    }

    resize();
    if (active) frame = requestAnimationFrame(render);
    window.addEventListener('resize', resize, { passive: true });
    document.addEventListener('visibilitychange', onVisibility);
    atmosphere.stop = function () {
      cancelAnimationFrame(frame);
      window.removeEventListener('resize', resize);
      document.removeEventListener('visibilitychange', onVisibility);
      context.clearRect(0, 0, width, height);
    };
  }

  // ---------------------------------------------------------------------------
  // 时钟（每秒更新，仅 touch 局部 DOM）
  // ---------------------------------------------------------------------------
  function tickClock() {
    var clock = document.getElementById('local-clock');
    if (!clock || !state.data) return;
    var local = getCityParts(state.data.timezone);
    clock.innerHTML = '<span>' + local.hour + ':' + local.minute + '</span><small>:' + local.second + '</small>';
    clock.setAttribute('aria-label', '当地时间' + local.hour + '时' + local.minute + '分' + local.second + '秒');
    var dateEl = document.getElementById('hero-date');
    if (dateEl) {
      dateEl.textContent = local.year + ' 年 ' + Number(local.month) + ' 月 ' + Number(local.day) + ' 日 · ' + local.weekday + ' · ' + state.data.timezone.replace(/_/g, ' ');
    }
  }
  setInterval(tickClock, 1000);

  // ---------------------------------------------------------------------------
  // 城市 / 定位 / 收藏
  // ---------------------------------------------------------------------------
  function selectCity(nextCity) {
    state.selectedHour = 0;
    state.bannerDismissed = false;
    setPatch({ city: nextCity, locationDenied: false });
    saveCity(nextCity);
    state.recent = [nextCity].concat(state.recent.filter(function (item) { return item.id !== nextCity.id; })).slice(0, 6);
    writeLocal(KEYS.recent, state.recent);
    state.dialog = null;
    renderChrome();
    loadWeather(false);
  }

  function requestLocation() {
    setPatch({ notice: false, locationDenied: false });
    writeLocal(KEYS.notice, 'seen');
    if (!('geolocation' in navigator)) {
      setPatch({ locationDenied: true, dialog: 'city' });
      showToast('此浏览器不支持定位，请手动搜索城市。');
      return;
    }
    if (!window.isSecureContext) {
      setPatch({ locationDenied: true, dialog: 'city' });
      showToast('定位需要 HTTPS 安全环境，请使用手动搜索。');
      return;
    }
    setPatch({ locating: true });
    navigator.geolocation.getCurrentPosition(function (position) {
      reverseGeocode(position.coords.latitude, position.coords.longitude).then(function (located) {
        setPatch({ locating: false });
        selectCity(located);
        showToast('已定位到' + located.name);
      }).catch(function (err) {
        setPatch({ locating: false, locationDenied: true, dialog: 'city' });
        showToast((err && err.message) || '定位失败，请手动选择城市。');
      });
    }, function (geoError) {
      setPatch({ locating: false, locationDenied: true, dialog: 'city' });
      showToast(geoError.code === geoError.PERMISSION_DENIED ? '定位权限未开启，你可以手动搜索城市。' : '暂时无法获取位置，请手动搜索城市。');
    }, { enableHighAccuracy: false, timeout: 10000, maximumAge: 10 * 60 * 1000 });
  }

  function toggleFavorite(target) {
    var exists = state.favorites.some(function (item) { return item.id === target.id; });
    state.favorites = exists
      ? state.favorites.filter(function (item) { return item.id !== target.id; })
      : [target].concat(state.favorites).slice(0, 12);
    writeLocal(KEYS.favorites, state.favorites);
    showToast(exists ? '已取消收藏' + target.name : '已收藏' + target.name);
    renderChrome();
  }

  function clearData() {
    [KEYS.data, KEYS.city, KEYS.prefs, KEYS.favorites, KEYS.recent].forEach(removeLocal);
    state.favorites = [];
    state.recent = [];
    state.prefs = Object.assign({}, DEFAULT_PREFERENCES);
    state.city = DEFAULT_CITY;
    state.selectedHour = 0;
    saveCity(DEFAULT_CITY);
    state.dialog = null;
    showToast('本地数据已清除，已恢复默认城市与偏好。');
    renderChrome();
    loadWeather(true);
  }

  // ---------------------------------------------------------------------------
  // 全局事件（事件委托）
  // ---------------------------------------------------------------------------
  document.addEventListener('click', function (event) {
    var backdrop = event.target.closest ? event.target.closest('[data-backdrop]') : null;
    if (backdrop && event.target === backdrop) { state.dialog = null; renderChrome(); return; }

    var el = event.target.closest ? event.target.closest('[data-action]') : null;
    if (!el) return;
    var action = el.getAttribute('data-action');

    switch (action) {
      case 'open-city':
        state.dialog = 'city';
        searchState.results = null; searchState.coordResult = null; searchState.pendingMessage = null; searchState.searching = false;
        renderChrome();
        break;
      case 'open-settings':
        state.dialog = 'settings';
        renderChrome();
        break;
      case 'close-dialog':
        state.dialog = null;
        renderChrome();
        break;
      case 'refresh':
        refreshWeather();
        break;
      case 'dismiss-banner':
        setPatch({ bannerDismissed: true, locationDenied: false });
        break;
      case 'dismiss-toast':
        state.toast = '';
        if (state.toastTimer) clearTimeout(state.toastTimer);
        renderToast();
        break;
      case 'dismiss-notice':
        writeLocal(KEYS.notice, 'seen');
        setPatch({ notice: false, locationDenied: true, dialog: 'city' });
        break;
      case 'locate':
        requestLocation();
        break;
      case 'toggle-favorite':
        toggleFavorite(state.city);
        break;
      case 'toggle-favorite-dialog': {
        var city = JSON.parse(el.getAttribute('data-city'));
        toggleFavorite(city);
        break;
      }
      case 'select-city': {
        var chosen = JSON.parse(el.getAttribute('data-city'));
        var input = document.getElementById('city-search-input');
        if (input) input.value = '';
        searchState.results = null; searchState.coordResult = null; searchState.pendingMessage = null;
        selectCity(chosen);
        break;
      }
      case 'clear-search': {
        var field = document.getElementById('city-search-input');
        if (field) { field.value = ''; }
        el.hidden = true;
        searchState.query = '';
        searchState.results = null; searchState.coordResult = null; searchState.pendingMessage = null; searchState.searching = false;
        renderCityResults();
        if (field) field.focus();
        break;
      }
      case 'select-hour':
        state.selectedHour = Number(el.getAttribute('data-index'));
        renderMain(computeScene());
        break;
      case 'set-pref': {
        var key = el.getAttribute('data-key');
        var value = el.getAttribute('data-value');
        if (key === 'animations') state.prefs.animations = value === 'true';
        else state.prefs[key] = value;
        writeLocal(KEYS.prefs, state.prefs);
        renderChrome();
        break;
      }
      case 'toggle-animations':
        state.prefs.animations = !state.prefs.animations;
        writeLocal(KEYS.prefs, state.prefs);
        renderChrome();
        break;
      case 'reset-prefs':
        state.prefs = Object.assign({}, DEFAULT_PREFERENCES);
        writeLocal(KEYS.prefs, state.prefs);
        showToast('已恢复默认偏好。');
        renderChrome();
        break;
      case 'clear-data':
        clearData();
        break;
    }
  });

  document.addEventListener('keydown', function (event) {
    if (event.key === 'Escape' && state.dialog) {
      state.dialog = null;
      renderChrome();
      return;
    }
    if (event.key !== 'Tab') return;
    var modal = activeModal();
    if (!modal) return;
    var items = focusablesIn(modal);
    if (items.length === 0) return;
    var first = items[0];
    var last = items[items.length - 1];
    var current = document.activeElement;
    if (!modal.contains(current)) {
      event.preventDefault();
      first.focus();
      return;
    }
    if (event.shiftKey && current === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && current === last) {
      event.preventDefault();
      first.focus();
    }
  });

  // ---------------------------------------------------------------------------
  // HTML 转义
  // ---------------------------------------------------------------------------
  function escapeHtml(text) {
    return String(text).replace(/[&<>"']/g, function (ch) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch];
    });
  }
  function escapeAttr(text) {
    return String(text).replace(/'/g, '&#39;').replace(/"/g, '&quot;');
  }

  // ---------------------------------------------------------------------------
  // 初始化
  // ---------------------------------------------------------------------------
  // ---------------------------------------------------------------------------
  // 离线壳（Service Worker）：仅在安全上下文（HTTPS / localhost）注册，失败静默降级
  // ---------------------------------------------------------------------------
  function registerServiceWorker() {
    // Service Worker 接口本身只在安全上下文（HTTPS / localhost）暴露，
    // 因此不需要再判断 isSecureContext：不支持时直接跳过，注册失败静默降级。
    if (!('serviceWorker' in navigator)) return;
    window.addEventListener('load', function () {
      navigator.serviceWorker.register('sw.js').catch(function () {
        /* 注册失败不影响在线使用，只是没有离线能力 */
      });
    });
  }

  function init() {
    registerServiceWorker();
    var cached = getCachedWeather(state.city.id);
    var fresh = cached && (Date.now() - cached.data.fetchedAt < CACHE_TTL);
    if (fresh) {
      setPatch({ data: cached.data, fromCache: false, loading: false, refreshing: false, error: null });
    } else {
      renderChrome();
      loadWeather(false);
    }
    // 场景随时间推移可能跨日出/日落边界，每分钟重算一次
    setInterval(function () {
      if (state.data) renderChrome();
    }, 60 * 1000);
  }

  init();
})();
