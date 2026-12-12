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
 */

header('Content-Type: application/json; charset=utf-8');
header('Cache-Control: no-store');
header('X-Content-Type-Options: nosniff');

if (($_SERVER['REQUEST_METHOD'] ?? 'GET') !== 'GET') {
    fail(405, '仅支持 GET 请求。');
}

$action = (string)($_GET['action'] ?? '');
$cacheDir = __DIR__ . '/cache';

switch ($action) {
    case 'forecast': {
        $lat = paramFloat('lat');
        $lon = paramFloat('lon');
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
        $cacheKey = 'forecast_' . round($lat, 3) . '_' . round($lon, 3);
        proxy($url, $cacheKey, 600, $cacheDir);
        break;
    }

    case 'search': {
        $q = trim((string)($_GET['q'] ?? ''));
        if ($q === '') {
            fail(400, '搜索关键词不能为空。');
        }
        if (function_exists('mb_substr')) {
            $q = mb_substr($q, 0, 60);
        } else {
            $q = substr($q, 0, 180);
        }
        $params = [
            'name' => $q,
            'count' => '8',
            'language' => 'zh',
            'format' => 'json',
        ];
        $url = 'https://geocoding-api.open-meteo.com/v1/search?' . http_build_query($params);
        $cacheKey = 'search_' . md5($q);
        proxy($url, $cacheKey, 86400, $cacheDir);
        break;
    }

    case 'reverse': {
        $lat = paramFloat('lat');
        $lon = paramFloat('lon');
        if ($lat === null || $lon === null || abs($lat) > 90 || abs($lon) > 180) {
            fail(400, '经纬度参数无效。');
        }
        $params = [
            'latitude' => $lat,
            'longitude' => $lon,
            'localityLanguage' => 'zh',
        ];
        $url = 'https://api.bigdatacloud.net/data/reverse-geocode-client?' . http_build_query($params);
        $cacheKey = 'reverse_' . round($lat, 2) . '_' . round($lon, 2);
        proxy($url, $cacheKey, 86400, $cacheDir);
        break;
    }

    default:
        fail(400, '未知的 action 参数。');
}

// ---------------------------------------------------------------------------

function paramFloat(string $name): ?float
{
    if (!isset($_GET[$name])) {
        return null;
    }
    $value = $_GET[$name];
    if (!is_numeric($value)) {
        return null;
    }
    return (float)$value;
}

function fail(int $status, string $message): void
{
    http_response_code($status);
    echo json_encode(['error' => $message], JSON_UNESCAPED_UNICODE);
    exit;
}

/**
 * 读取磁盘缓存（原始上游响应体）。
 */
function cache_get(string $cacheDir, string $key, int $ttl): ?string
{
    $path = $cacheDir . '/' . $key . '.json';
    if (!is_file($path)) {
        return null;
    }
    if ((time() - (int)filemtime($path)) > $ttl) {
        return null;
    }
    $body = @file_get_contents($path);
    return $body === false ? null : $body;
}

/**
 * 写入磁盘缓存（临时文件 + 原子改名，避免并发读到半文件）。
 */
function cache_set(string $cacheDir, string $key, string $body): void
{
    if (!is_dir($cacheDir) || !is_writable($cacheDir)) {
        return;
    }
    $tmp = $cacheDir . '/' . $key . '.' . bin2hex(random_bytes(4)) . '.tmp';
    if (@file_put_contents($tmp, $body, LOCK_EX) !== false) {
        @rename($tmp, $cacheDir . '/' . $key . '.json');
    }
}

/**
 * 请求上游并回传结果；命中缓存时直接返回缓存。
 */
function proxy(string $url, string $cacheKey, int $ttl, string $cacheDir): void
{
    $cached = cache_get($cacheDir, $cacheKey, $ttl);
    if ($cached !== null) {
        echo $cached;
        exit;
    }

    [$status, $body] = http_get($url, 12);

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
    echo $body;
    exit;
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
            CURLOPT_USERAGENT => 'sixu-weather-php/1.0 (+https://open-meteo.com)',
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
            'user_agent' => 'sixu-weather-php/1.0',
            'ignore_errors' => true,
        ],
    ]);
    $body = @file_get_contents($url, false, $context);
    if ($body === false) {
        return [0, null];
    }
    $status = 0;
    foreach (($http_response_header ?? []) as $line) {
        if (preg_match('#^HTTP/\S+\s+(\d{3})#', $line, $m)) {
            $status = (int)$m[1];
        }
    }
    return [$status, $body];
}
