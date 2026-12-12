<?php
declare(strict_types=1);

/**
 * 四序天气 · 服务端 API 代理
 *
 * 将浏览器请求转发到以下公开服务（仅服务器出站，前端不再直连外部域名）：
 *   - Open-Meteo Forecast API   https://api.open-meteo.com/v1/forecast
 *   - Open-Meteo Geocoding API  https://geocoding-api.open-meteo.com/v1/search
 *   - BigDataCloud Reverse Geocode Client  https://api.bigdatacloud.net/data/reverse-geocode-client
 *
 * 接口：
 *   GET api.php?action=forecast&lat=..&lon=..
 *   GET api.php?action=search&q=..
 *   GET api.php?action=reverse&lat=..&lon=..
 *
 * 返回：与上游一致的 JSON；出错时返回 {"error":"中文提示"} 及对应 HTTP 状态码。
 *
 * 本文件同时可被测试脚本 include：只有“作为入口脚本被直接请求”时才执行分发，
 * 被 include 时仅提供函数与常量，便于不上线就单测缓存回收、限流、缓存键等纯逻辑。
 */

// ---------------------------------------------------------------------------
// 常量
// ---------------------------------------------------------------------------

/** 上游请求超时（秒）。必须小于前端 12s，留出回传余量，避免“客户端先超时、服务端仍在等待”。 */
const UPSTREAM_TIMEOUT = 9;

const CACHE_TTL_FORECAST = 600;   // 预报 10 分钟
const CACHE_TTL_SEARCH = 86400;   // 搜索 24 小时
const CACHE_TTL_REVERSE = 86400;  // 反向定位 24 小时

/** 每写入多少次缓存触发一次回收，避免目录无限增长。 */
const GC_EVERY_WRITES = 200;
/** 缓存条目超过该年龄（秒）即视为可回收。 */
const GC_MAX_AGE = 604800;        // 7 天
/** 半成品临时文件超过该年龄（秒）即视为残留。 */
const GC_TMP_MAX_AGE = 3600;      // 1 小时
/** 单次回收最多检查的目录项数量（避免大目录一次性遍历拖慢请求）。 */
const GC_SCAN_LIMIT = 500;
/** 单次回收最多删除的文件数量。 */
const GC_DELETE_LIMIT = 100;

/** 限流窗口（秒）与窗口内允许的请求数。 */
const RATE_LIMIT_WINDOW = 60;
const RATE_LIMIT_MAX = 240;        // 单个客户端 IP 每分钟
const RATE_LIMIT_MAX_PROXY = 1200; // 反向代理 / CDN 回源（多个用户共用同一 IP）时放宽
/** 限流计数文件的保留时长（秒），超过即由回收清理。 */
const RATE_LIMIT_KEEP = 86400;

// ---------------------------------------------------------------------------
// 响应头
// ---------------------------------------------------------------------------

header('Content-Type: application/json; charset=utf-8');
header('Cache-Control: no-store');
header('X-Content-Type-Options: nosniff');

// ---------------------------------------------------------------------------
// 错误
// ---------------------------------------------------------------------------

/**
 * 请求级错误。抛出后由入口统一转成 {"error": ...} 与对应状态码；
 * 用异常而不是 exit 结束，测试脚本 include 本文件后才能继续执行。
 */
final class ApiError extends RuntimeException
{
    /** @var int */
    public $status;

    public function __construct(int $status, string $message)
    {
        $this->status = $status;
        parent::__construct($message);
    }
}

function fail(int $status, string $message): void
{
    throw new ApiError($status, $message);
}

// ---------------------------------------------------------------------------
// 参数
// ---------------------------------------------------------------------------

function param_float(array $query, string $name): ?float
{
    if (!isset($query[$name])) {
        return null;
    }
    $value = $query[$name];
    if (!is_scalar($value) || !is_numeric($value)) {
        return null;
    }
    $number = (float)$value;
    if (!is_finite($number)) {
        return null;
    }
    return $number;
}

/**
 * 搜索关键词归一化：去首尾空白、压缩内部连续空白、按字符截断。
 * 归一化结果同时用于缓存键与上游请求，避免同一关键词的不同写法各占一份缓存。
 */
function normalize_search_query(string $query): string
{
    $query = trim($query);
    $collapsed = preg_replace('/\s+/u', ' ', $query);
    if (is_string($collapsed)) {
        $query = $collapsed;
    }
    if ($query === '') {
        return '';
    }
    if (function_exists('mb_substr')) {
        return mb_substr($query, 0, 60);
    }
    return substr($query, 0, 180);
}

// ---------------------------------------------------------------------------
// 缓存键（定点格式化，不依赖 locale 的浮点转字符串）
// ---------------------------------------------------------------------------

function cache_key_forecast(float $lat, float $lon): string
{
    // %.3f 约 110m 粒度；文件名只含数字、点、下划线与短横线。
    return 'forecast_' . sprintf('%.3f', $lat) . '_' . sprintf('%.3f', $lon);
}

function cache_key_reverse(float $lat, float $lon): string
{
    return 'reverse_' . sprintf('%.2f', $lat) . '_' . sprintf('%.2f', $lon);
}

function cache_key_search(string $query): string
{
    return 'search_' . md5($query);
}

// ---------------------------------------------------------------------------
// 磁盘缓存
// ---------------------------------------------------------------------------

function cache_get(string $cacheDir, string $key, int $ttl): ?string
{
    $path = $cacheDir . '/' . $key . '.json';
    if (!is_file($path)) {
        return null;
    }
    $modified = @filemtime($path);
    if ($modified === false || (time() - $modified) > $ttl) {
        return null;
    }
    $body = @file_get_contents($path);
    return $body === false ? null : $body;
}

/**
 * 写入磁盘缓存（临时文件 + 原子改名，避免并发读到半文件）。
 * 成功写入后累计计数，达到阈值时顺带做一次有界回收。
 */
function cache_set(string $cacheDir, string $key, string $body): void
{
    if (!is_dir($cacheDir) || !is_writable($cacheDir)) {
        return;
    }
    $tmp = $cacheDir . '/' . $key . '.' . bin2hex(random_bytes(4)) . '.tmp';
    if (@file_put_contents($tmp, $body, LOCK_EX) === false) {
        @unlink($tmp);
        return;
    }
    if (!@rename($tmp, $cacheDir . '/' . $key . '.json')) {
        @unlink($tmp);
        return;
    }
    cache_write_counter_bump($cacheDir);
}

/** 缓存写入计数（用于触发回收）。计数文件在 cache/ 内，已被 .htaccess 拒绝外部访问。 */
function cache_write_counter_bump(string $cacheDir): int
{
    $path = $cacheDir . '/gc-counter';
    $handle = @fopen($path, 'c+');
    if (!$handle) {
        return 0;
    }
    $count = 0;
    if (flock($handle, LOCK_EX)) {
        $raw = stream_get_contents($handle);
        $count = (int)trim($raw === false ? '' : $raw) + 1;
        if ($count >= GC_EVERY_WRITES) {
            cache_gc($cacheDir);
            $count = 0;
        }
        ftruncate($handle, 0);
        rewind($handle);
        fwrite($handle, (string)$count);
        fflush($handle);
        flock($handle, LOCK_UN);
    }
    fclose($handle);
    return $count;
}

/**
 * 有界回收：删除过期缓存条目、残留临时文件与过期限流计数。
 * 单次最多检查 GC_SCAN_LIMIT 个目录项、最多删除 GC_DELETE_LIMIT 个文件，
 * 最坏情况下也不会把一次普通请求拖成全目录遍历。
 *
 * @return int 实际删除的文件数
 */
function cache_gc(string $cacheDir): int
{
    $deleted = 0;
    $deleted += cache_gc_scan($cacheDir, time(), GC_SCAN_LIMIT, GC_DELETE_LIMIT);
    $rateDir = $cacheDir . '/rate';
    if (is_dir($rateDir)) {
        $deleted += cache_gc_scan($rateDir, time(), 200, 50);
    }
    return $deleted;
}

function cache_gc_scan(string $dir, int $now, int $scanLimit, int $deleteLimit): int
{
    $handle = @opendir($dir);
    if (!$handle) {
        return 0;
    }
    $deleted = 0;
    $scanned = 0;
    while (($entry = readdir($handle)) !== false) {
        if ($entry === '.' || $entry === '..') {
            continue;
        }
        $scanned++;
        if ($scanned > $scanLimit || $deleted >= $deleteLimit) {
            break;
        }
        $path = $dir . '/' . $entry;
        if (!is_file($path)) {
            continue;
        }
        $modified = @filemtime($path);
        if ($modified === false) {
            continue;
        }
        $age = $now - $modified;
        $extension = strtolower((string)pathinfo($entry, PATHINFO_EXTENSION));
        $expired = false;
        if ($extension === 'json' && $age > GC_MAX_AGE) {
            $expired = true;
        } elseif ($extension === 'tmp' && $age > GC_TMP_MAX_AGE) {
            $expired = true;
        }
        if ($expired && @unlink($path)) {
            $deleted++;
        }
    }
    closedir($handle);
    return $deleted;
}

// ---------------------------------------------------------------------------
// 限流
// ---------------------------------------------------------------------------

function client_ip(): string
{
    // 只信任 REMOTE_ADDR；X-Forwarded-For 可被伪造，用它做限流等于没有限流。
    $ip = isset($_SERVER['REMOTE_ADDR']) ? (string)$_SERVER['REMOTE_ADDR'] : '';
    return $ip === '' ? 'unknown' : $ip;
}

/** 是否为本地 / 私有 / 保留地址（通常意味着前面有一层反向代理或 CDN 回源）。 */
function is_proxy_like_ip(string $ip): bool
{
    if ($ip === '' || $ip === 'unknown' || $ip === '::1') {
        return true;
    }
    return filter_var($ip, FILTER_VALIDATE_IP, FILTER_FLAG_NO_PRIV_RANGE | FILTER_FLAG_NO_RES_RANGE) === false;
}

/**
 * 固定窗口计数限流。用 flock 串行化同一 IP 的计数写入，避免并发请求互相覆盖。
 * 计数目录不可写时直接放行——限流是保护措施，不能因为它自身故障而阻断正常访问。
 */
function rate_limit_allow(string $cacheDir, string $ip, int $limit, int $window): bool
{
    $dir = $cacheDir . '/rate';
    if (!is_dir($dir) && !@mkdir($dir, 0775, true) && !is_dir($dir)) {
        return true;
    }
    if (!is_writable($dir)) {
        return true;
    }
    $path = $dir . '/rl_' . md5($ip) . '.json';
    $handle = @fopen($path, 'c+');
    if (!$handle) {
        return true;
    }
    $allowed = true;
    if (flock($handle, LOCK_EX)) {
        $raw = stream_get_contents($handle);
        $state = json_decode($raw === false ? '' : $raw, true);
        $now = time();
        if (!is_array($state) || !isset($state['start'], $state['count'])) {
            $state = ['start' => $now, 'count' => 0];
        }
        if (($now - (int)$state['start']) >= $window) {
            $state = ['start' => $now, 'count' => 0];
        }
        $state['count'] = (int)$state['count'] + 1;
        $allowed = $state['count'] <= $limit;
        ftruncate($handle, 0);
        rewind($handle);
        fwrite($handle, json_encode($state));
        fflush($handle);
        flock($handle, LOCK_UN);
    }
    fclose($handle);
    return $allowed;
}

// ---------------------------------------------------------------------------
// 上游请求
// ---------------------------------------------------------------------------

/**
 * 请求上游并回传结果；命中缓存时直接返回缓存。
 * 失败一律转成对应状态码的中文错误，不把上游错误原文暴露给前端。
 */
function proxy(string $url, string $cacheKey, int $ttl, string $cacheDir): string
{
    $cached = cache_get($cacheDir, $cacheKey, $ttl);
    if ($cached !== null) {
        return $cached;
    }

    list($status, $body) = http_get($url, UPSTREAM_TIMEOUT);

    if ($body === null) {
        fail(502, '无法连接到天气服务，请稍后重试。');
    }
    if ($status === 429) {
        fail(429, '天气服务请求较频繁，请稍后再试。');
    }
    if ($status < 200 || $status >= 300) {
        fail(502, "服务暂时不可用（{$status}），请稍后重试。");
    }

    cache_set($cacheDir, $cacheKey, $body);
    return $body;
}

/**
 * 优先 cURL，退化为 stream context；返回 [HTTP 状态码, 响应体]。
 */
function http_get(string $url, int $timeout): array
{
    if (function_exists('curl_init')) {
        $ch = curl_init($url);
        curl_setopt_array($ch, [
            CURLOPT_RETURNTRANSFER => true,
            CURLOPT_FOLLOWLOCATION => true,
            CURLOPT_MAXREDIRS => 3,
            CURLOPT_CONNECTTIMEOUT => 5,
            CURLOPT_TIMEOUT => $timeout,
            CURLOPT_USERAGENT => 'sixu-weather-php/1.1 (+https://open-meteo.com)',
            CURLOPT_ENCODING => '',
        ]);
        $body = curl_exec($ch);
        $status = (int)curl_getinfo($ch, CURLINFO_RESPONSE_CODE);
        $error = curl_errno($ch);
        curl_close($ch);
        if ($body === false || $error !== 0) {
            return [0, null];
        }
        return [$status, (string)$body];
    }

    $context = stream_context_create([
        'http' => [
            'method' => 'GET',
            'timeout' => $timeout,
            'user_agent' => 'sixu-weather-php/1.1',
            'ignore_errors' => true,
        ],
    ]);
    $body = @file_get_contents($url, false, $context);
    if ($body === false) {
        return [0, null];
    }
    $status = 0;
    foreach (($http_response_header ?? []) as $line) {
        if (preg_match('#^HTTP/\S+\s+(\d{3})#', $line, $matches)) {
            $status = (int)$matches[1];
        }
    }
    return [$status, $body];
}

// ---------------------------------------------------------------------------
// 分发
// ---------------------------------------------------------------------------

/**
 * 处理一次请求并返回响应体（成功时）。失败抛 ApiError。
 *
 * @param array<string, mixed> $query
 */
function dispatch(array $query, string $method, string $cacheDir, bool $enforceRateLimit = true): string
{
    if ($method !== 'GET') {
        fail(405, '仅支持 GET 请求。');
    }

    if ($enforceRateLimit) {
        $ip = client_ip();
        $limit = is_proxy_like_ip($ip) ? RATE_LIMIT_MAX_PROXY : RATE_LIMIT_MAX;
        if (!rate_limit_allow($cacheDir, $ip, $limit, RATE_LIMIT_WINDOW)) {
            fail(429, '请求过于频繁，请稍后再试。');
        }
    }

    $action = isset($query['action']) && is_scalar($query['action']) ? (string)$query['action'] : '';

    switch ($action) {
        case 'forecast': {
            $lat = param_float($query, 'lat');
            $lon = param_float($query, 'lon');
            if ($lat === null || $lon === null || abs($lat) > 90 || abs($lon) > 180) {
                fail(400, '经纬度参数无效。');
            }
            $params = [
                'latitude' => $lat,
                'longitude' => $lon,
                'current' => 'temperature_2m,relative_humidity_2m,apparent_temperature,is_day,precipitation,weather_code,cloud_cover,pressure_msl,wind_speed_10m,wind_direction_10m,visibility',
                'hourly' => 'temperature_2m,precipitation_probability,weather_code,is_day,uv_index',
                'daily' => 'weather_code,temperature_2m_max,temperature_2m_min,sunrise,sunset,uv_index_max,precipitation_probability_max',
                'timezone' => 'auto',
                'forecast_days' => '8',
                'temperature_unit' => 'celsius',
                'wind_speed_unit' => 'kmh',
            ];
            $url = 'https://api.open-meteo.com/v1/forecast?' . http_build_query($params);
            return proxy($url, cache_key_forecast($lat, $lon), CACHE_TTL_FORECAST, $cacheDir);
        }

        case 'search': {
            $raw = isset($query['q']) && is_scalar($query['q']) ? (string)$query['q'] : '';
            $q = normalize_search_query($raw);
            if ($q === '') {
                fail(400, '搜索关键词不能为空。');
            }
            $params = [
                'name' => $q,
                'count' => '8',
                'language' => 'zh',
                'format' => 'json',
            ];
            $url = 'https://geocoding-api.open-meteo.com/v1/search?' . http_build_query($params);
            return proxy($url, cache_key_search($q), CACHE_TTL_SEARCH, $cacheDir);
        }

        case 'reverse': {
            $lat = param_float($query, 'lat');
            $lon = param_float($query, 'lon');
            if ($lat === null || $lon === null || abs($lat) > 90 || abs($lon) > 180) {
                fail(400, '经纬度参数无效。');
            }
            $params = [
                'latitude' => $lat,
                'longitude' => $lon,
                'localityLanguage' => 'zh',
            ];
            $url = 'https://api.bigdatacloud.net/data/reverse-geocode-client?' . http_build_query($params);
            return proxy($url, cache_key_reverse($lat, $lon), CACHE_TTL_REVERSE, $cacheDir);
        }

        default:
            fail(400, '未知的 action 参数。');
    }
}

/** 是否作为入口脚本被直接请求（被 include 时不执行分发，便于测试）。 */
function is_entry_point(): bool
{
    if (PHP_SAPI === 'cli') {
        return false;
    }
    $script = isset($_SERVER['SCRIPT_FILENAME']) ? (string)$_SERVER['SCRIPT_FILENAME'] : '';
    if ($script === '') {
        return false;
    }
    $self = realpath(__FILE__);
    return $self !== false && realpath($script) === $self;
}

// ---------------------------------------------------------------------------
// 入口
// ---------------------------------------------------------------------------

if (is_entry_point()) {
    try {
        echo dispatch(
            $_GET,
            isset($_SERVER['REQUEST_METHOD']) ? (string)$_SERVER['REQUEST_METHOD'] : 'GET',
            __DIR__ . '/cache'
        );
    } catch (ApiError $error) {
        http_response_code($error->status);
        echo json_encode(['error' => $error->getMessage()], JSON_UNESCAPED_UNICODE);
    }
}
