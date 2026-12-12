<?php
declare(strict_types=1);

// 安全响应头（对应原项目 public/_headers 的页面级规则）
header('Content-Type: text/html; charset=utf-8');
header('X-Content-Type-Options: nosniff');
header('Referrer-Policy: strict-origin-when-cross-origin');
header('Permissions-Policy: geolocation=(self), camera=(), microphone=()');
header('X-Frame-Options: DENY');
// 内容安全策略：页面只允许加载本站资源；样式与脚本全部走外链文件，页面内无内联脚本/样式。
// 若日后需要引入外部字体或第三方脚本，必须同步修改这里的 connect-src / font-src / script-src。
header("Content-Security-Policy: default-src 'self'; base-uri 'self'; object-src 'none'; frame-ancestors 'none'; form-action 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; connect-src 'self'; font-src 'self'; manifest-src 'self'; worker-src 'self'");

/**
 * 静态资源版本化：把文件修改时间作为查询参数附加在资源地址后。
 * 这样 .htaccess 里“静态资源缓存 24 小时”的强缓存不会让老访客继续使用旧文件——
 * 文件一变，地址就变，浏览器必然重新下载。
 */
function asset(string $relativePath): string
{
    $file = __DIR__ . '/' . ltrim($relativePath, '/');
    clearstatcache(true, $file);
    $version = is_file($file) ? (string)filemtime($file) : '1';
    return $relativePath . '?v=' . $version;
}
?>
<!doctype html>
<html lang="zh-CN">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover" />
    <meta name="theme-color" content="#263b54" />
    <meta name="description" content="四序天气：真实天气、四季主题与昼夜动态场景，支持城市搜索、自动定位、24 小时与 7 天预报。" />
    <link rel="icon" type="image/svg+xml" href="<?= asset('assets/favicon.svg') ?>" />
    <link rel="manifest" href="<?= asset('manifest.json') ?>" />
    <link rel="apple-touch-icon" href="<?= asset('assets/icons/icon-192.png') ?>" />
    <link rel="stylesheet" href="<?= asset('assets/css/app.css') ?>" />
    <title>四序天气 · 此刻的天空</title>
  </head>
  <body>
    <div id="app" class="app" data-season="summer" data-phase="day" data-kind="clear">
      <div class="atmosphere" aria-hidden="true">
        <div class="sky-aurora"></div>
        <div class="cloud cloud-one"></div>
        <div class="cloud cloud-two"></div>
        <div class="cloud cloud-three"></div>
        <div class="mist" id="atmos-mist" hidden></div>
        <div class="heat-haze" id="atmos-heat" hidden></div>
        <canvas class="weather-canvas" id="weather-canvas"></canvas>
        <div class="landscape landscape-back"></div>
        <div class="landscape landscape-front"></div>
      </div>
      <a class="skip-link" href="#main-content">跳至天气内容</a>

      <header class="site-header">
        <a href="#overview" class="brand" aria-label="四序天气首页">
          <span class="brand-mark"><i></i><i></i><i></i><i></i></span>
          <span><strong>四序</strong><small>SIXU WEATHER</small></span>
        </a>
        <nav class="desktop-nav" aria-label="主导航">
          <a href="#overview">此刻</a><a href="#hourly">逐时</a><a href="#daily">七日</a>
        </nav>
        <div class="header-actions">
          <button type="button" class="city-trigger" data-action="open-city">
            <svg width="17" height="17"><use href="#i-map-pin"></use></svg><span id="header-city">北京</span><svg width="15" height="15"><use href="#i-search"></use></svg>
          </button>
          <button type="button" class="icon-button header-icon" data-action="locate" aria-label="定位当前位置">
            <svg width="19" height="19"><use href="#i-locate-fixed"></use></svg>
          </button>
          <button type="button" class="icon-button header-icon" data-action="open-settings" aria-label="打开设置">
            <svg width="19" height="19"><use href="#i-settings"></use></svg>
          </button>
        </div>
      </header>

      <div id="status-banner-slot"></div>

      <main id="main-content"></main>

      <footer class="site-footer page-shell">
        <div class="footer-brand"><span class="brand-mark"><i></i><i></i><i></i><i></i></span><strong>四序天气</strong><p>让每一次抬头，都有迹可循。</p></div>
        <div class="footer-meta">
          <p>天气与地理编码：Open-Meteo · 反向城市识别：BigDataCloud · 服务端代理：PHP</p>
          <p>无需密钥 · 本地偏好仅保存在此浏览器 · 不展示无可靠来源的空气质量数据</p>
        </div>
        <button type="button" class="text-button" data-action="open-settings">偏好与隐私 <svg width="14" height="14"><use href="#i-settings"></use></svg></button>
      </footer>

      <nav class="mobile-nav" aria-label="移动端导航">
        <a href="#overview"><svg width="19" height="19"><use href="#i-cloud-sun"></use></svg><span>此刻</span></a>
        <a href="#hourly"><svg width="19" height="19"><use href="#i-menu"></use></svg><span>逐时</span></a>
        <button type="button" data-action="open-city"><svg width="19" height="19"><use href="#i-search"></use></svg><span>城市</span></button>
        <a href="#daily"><svg width="19" height="19"><use href="#i-sun"></use></svg><span>七日</span></a>
      </nav>

      <div id="dialog-root"></div>
      <div id="toast-slot"></div>

      <div class="modal-backdrop notice-backdrop" id="location-notice" hidden>
        <section class="dialog location-notice" role="dialog" aria-modal="true" aria-labelledby="location-title">
          <div class="location-illustration"><svg width="30" height="30"><use href="#i-navigation"></use></svg><span></span></div>
          <span class="section-kicker">YOUR LOCAL SKY</span>
          <h2 id="location-title">看看你头顶的天气</h2>
          <p>允许浏览器定位后，我们会将经纬度发送至服务端（BigDataCloud）识别城市，并通过 Open-Meteo 请求天气。位置不会保存在服务器。</p>
          <p class="privacy-small">你可以拒绝并手动搜索。选择的城市、收藏与偏好仅存储在当前浏览器。</p>
          <div class="notice-actions">
            <button type="button" class="primary-button" data-action="locate"><svg width="17" height="17"><use href="#i-locate-fixed"></use></svg>允许定位</button>
            <button type="button" class="secondary-button" data-action="dismiss-notice">暂不，手动选择</button>
          </div>
        </section>
      </div>
    </div>

    <div id="svg-defs" hidden></div>
    <script src="<?= asset('assets/js/icons.js') ?>"></script>
    <script src="<?= asset('assets/js/app.js') ?>"></script>
  </body>
</html>
