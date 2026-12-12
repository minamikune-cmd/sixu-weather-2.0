<?php
declare(strict_types=1);

/**
 * api.php 纯逻辑单元测试（不需要网络，不需要 Web 服务器）。
 *
 * 运行方式：把 api.php 与本文件按顺序拼接后交给 php 执行（见 tools/run-php-tests.js），
 * api.php 检测到自己是被 include 时不会执行请求分发，因此可以直接调用其中的函数。
 */

$sixuFailures = 0;
$sixuPasses = 0;

function ok(bool $condition, string $label, string $detail = ''): void
{
    global $sixuFailures, $sixuPasses;
    if ($condition) {
        $sixuPasses++;
        echo "PASS {$label}\n";
        return;
    }
    $sixuFailures++;
    echo "FAIL {$label}" . ($detail === '' ? '' : " —— {$detail}") . "\n";
}

function same($expected, $actual, string $label): void
{
    ok(
        $expected === $actual,
        $label,
        '期望 ' . var_export($expected, true) . '，实际 ' . var_export($actual, true)
    );
}

function make_temp_dir(string $tag): string
{
    $dir = sys_get_temp_dir() . '/sixu-test-' . $tag . '-' . bin2hex(random_bytes(4));
    mkdir($dir, 0775, true);
    return $dir;
}

function remove_tree(string $dir): void
{
    if (!is_dir($dir)) {
        return;
    }
    foreach (scandir($dir) ?: [] as $entry) {
        if ($entry === '.' || $entry === '..') {
            continue;
        }
        $path = $dir . '/' . $entry;
        is_dir($path) ? remove_tree($path) : @unlink($path);
    }
    @rmdir($dir);
}

/** 捕获 ApiError，返回状态码；没有抛错时返回 null。 */
function dispatch_status(array $query, string $method = 'GET', ?string $dir = null): ?int
{
    try {
        dispatch($query, $method, $dir === null ? make_temp_dir('dispatch') : $dir, false);
        return null;
    } catch (ApiError $error) {
        return $error->status;
    }
}

// ---------------------------------------------------------------------------
// 1. 参数解析
// ---------------------------------------------------------------------------

same(39.9042, param_float(['lat' => '39.9042'], 'lat'), 'param_float 接受数字字符串');
same(0.0, param_float(['lat' => '0'], 'lat'), 'param_float 接受 0');
same(-12.5, param_float(['lat' => -12.5], 'lat'), 'param_float 接受负数浮点');
same(null, param_float([], 'lat'), 'param_float 缺参数返回 null');
same(null, param_float(['lat' => 'abc'], 'lat'), 'param_float 非数字返回 null');
same(null, param_float(['lat' => ['1']], 'lat'), 'param_float 数组返回 null');
same(null, param_float(['lat' => '1e400'], 'lat'), 'param_float 溢出为无穷时返回 null');

// ---------------------------------------------------------------------------
// 2. 关键词归一化
// ---------------------------------------------------------------------------

same('上海', normalize_search_query('  上海  '), 'normalize 去掉首尾空白');
same('a b', normalize_search_query("a \t\n b"), 'normalize 压缩内部空白');
same('', normalize_search_query('   '), 'normalize 纯空白返回空串');
same(60, mb_strlen(normalize_search_query(str_repeat('城', 80))), 'normalize 截断到 60 字符');
same('New York', normalize_search_query('New York'), 'normalize 保留英文原样（不做大小写折叠）');

// ---------------------------------------------------------------------------
// 3. 缓存键（定点格式化，不出现逗号小数点）
// ---------------------------------------------------------------------------

same('forecast_39.904_116.407', cache_key_forecast(39.9042, 116.4074), 'forecast 键格式固定三位小数');
same('forecast_-33.869_151.209', cache_key_forecast(-33.8688, 151.2093), 'forecast 键保留负号');
same('reverse_31.23_121.47', cache_key_reverse(31.2304, 121.4737), 'reverse 键格式固定两位小数');
same('search_' . md5('上海'), cache_key_search('上海'), 'search 键为 md5');

$key = cache_key_forecast(48.137, 11.575);
ok(strpos($key, ',') === false, '缓存键不含逗号（不受 locale 小数点影响）', $key);
ok(preg_match('/^[A-Za-z0-9_.\-]+$/', $key) === 1, '缓存键只含安全字符', $key);
same($key, cache_key_forecast(48.1370001, 11.575), '同一坐标微小偏移落在同一缓存桶');

// ---------------------------------------------------------------------------
// 4. 缓存读写与过期
// ---------------------------------------------------------------------------

$dir = make_temp_dir('cache');
cache_set($dir, 'forecast_1.000_2.000', '{"ok":1}');
same('{"ok":1}', cache_get($dir, 'forecast_1.000_2.000', 600), '写入后可读回');
same(null, cache_get($dir, 'forecast_9.000_9.000', 600), '未写入的键返回 null');
ok(count(glob($dir . '/*.tmp')) === 0, '写入后不残留临时文件');

$cached = $dir . '/forecast_1.000_2.000.json';
touch($cached, time() - 700);
same(null, cache_get($dir, 'forecast_1.000_2.000', 600), '超过 TTL 视为未命中');
ok(is_file($cached), '过期条目不读取但文件仍在（由回收清理）');

// ---------------------------------------------------------------------------
// 5. 有界回收
// ---------------------------------------------------------------------------

$gcDir = make_temp_dir('gc');
$old = $gcDir . '/forecast_old.json';
$fresh = $gcDir . '/forecast_fresh.json';
$oldTmp = $gcDir . '/forecast_x.abcd.tmp';
$freshTmp = $gcDir . '/forecast_y.ef01.tmp';
$keep = $gcDir . '/.htaccess';
file_put_contents($old, '{}');
file_put_contents($fresh, '{}');
file_put_contents($oldTmp, '');
file_put_contents($freshTmp, '');
file_put_contents($keep, 'Deny');
touch($old, time() - (GC_MAX_AGE + 60));
touch($oldTmp, time() - (GC_TMP_MAX_AGE + 60));

$deleted = cache_gc($gcDir);
same(2, $deleted, '回收删除 1 个过期缓存 + 1 个残留临时文件');
ok(!is_file($old), '过期缓存已删除');
ok(!is_file($oldTmp), '残留临时文件已删除');
ok(is_file($fresh), '未过期缓存保留');
ok(is_file($freshTmp), '新鲜临时文件保留（可能是并发写入中）');
ok(is_file($keep), '.htaccess 不被回收删除');

// 写入计数触发回收：计数到阈值时自动清一次并归零
$trigDir = make_temp_dir('gctrigger');
$stale = $trigDir . '/forecast_stale.json';
file_put_contents($stale, '{}');
touch($stale, time() - (GC_MAX_AGE + 60));
file_put_contents($trigDir . '/gc-counter', (string)(GC_EVERY_WRITES - 1));
cache_set($trigDir, 'forecast_new_1', '{}');
ok(!is_file($stale), '写入次数达到阈值时自动触发回收');
same('0', trim((string)file_get_contents($trigDir . '/gc-counter')), '触发回收后计数归零');

// ---------------------------------------------------------------------------
// 6. 限流
// ---------------------------------------------------------------------------

$rlDir = make_temp_dir('rate');
$allowed = 0;
for ($i = 0; $i < 4; $i++) {
    if (rate_limit_allow($rlDir, '203.0.113.9', 3, 60)) {
        $allowed++;
    }
}
same(3, $allowed, '窗口内超过上限的请求被拒绝');
ok(is_file($rlDir . '/rate/rl_' . md5('203.0.113.9') . '.json'), '限流计数文件落在 rate 子目录');
ok(rate_limit_allow($rlDir, '198.51.100.7', 3, 60), '不同 IP 互不影响');

$stateFile = $rlDir . '/rate/rl_' . md5('203.0.113.9') . '.json';
file_put_contents($stateFile, json_encode(['start' => time() - 120, 'count' => 3]));
ok(rate_limit_allow($rlDir, '203.0.113.9', 3, 60), '窗口过期后重新计数放行');

$blockerDir = make_temp_dir('blocker');
$blocker = $blockerDir . '/not-a-dir';
file_put_contents($blocker, 'x');
ok(rate_limit_allow($blocker, '1.1.1.1', 1, 60), '计数目录不可用时放行（不因限流自身故障阻断服务）');
remove_tree($blockerDir);

// ---------------------------------------------------------------------------
// 7. 代理 / 私有地址识别（决定限流宽松度）
// ---------------------------------------------------------------------------

ok(is_proxy_like_ip('127.0.0.1') === true, '127.0.0.1 视为代理');
ok(is_proxy_like_ip('10.1.2.3') === true, '10/8 私有地址视为代理');
ok(is_proxy_like_ip('192.168.1.5') === true, '192.168/16 视为代理');
ok(is_proxy_like_ip('::1') === true, 'IPv6 本地地址视为代理');
ok(is_proxy_like_ip('unknown') === true, '未知来源视为代理');
ok(is_proxy_like_ip('8.8.8.8') === false, '公网地址按普通用户限流');
ok(is_proxy_like_ip('203.0.113.9') === false, '公网地址按普通用户限流（二）');

// ---------------------------------------------------------------------------
// 8. 分发：方法与参数校验
// ---------------------------------------------------------------------------

same(405, dispatch_status(['action' => 'forecast'], 'POST'), '非 GET 返回 405');
same(400, dispatch_status([]), '缺少 action 返回 400');
same(400, dispatch_status(['action' => 'nope']), '未知 action 返回 400');
same(400, dispatch_status(['action' => 'forecast']), 'forecast 缺经纬度返回 400');
same(400, dispatch_status(['action' => 'forecast', 'lat' => '91', 'lon' => '0']), '纬度越界返回 400');
same(400, dispatch_status(['action' => 'forecast', 'lat' => '0', 'lon' => '181']), '经度越界返回 400');
same(400, dispatch_status(['action' => 'reverse', 'lat' => 'x', 'lon' => '0']), 'reverse 非数字返回 400');
same(400, dispatch_status(['action' => 'search', 'q' => '   ']), 'search 空关键词返回 400');

// ---------------------------------------------------------------------------
// 9. 分发：命中缓存时不触网（验证键与上游参数真的对上了）
// ---------------------------------------------------------------------------

$hitDir = make_temp_dir('hit');
cache_set($hitDir, cache_key_forecast(39.9042, 116.4074), '{"marker":"forecast-hit"}');
$body = dispatch(['action' => 'forecast', 'lat' => '39.9042', 'lon' => '116.4074'], 'GET', $hitDir, false);
same('{"marker":"forecast-hit"}', $body, 'forecast 命中预先写入的缓存');

$q = '  上海 ';
cache_set($hitDir, cache_key_search(normalize_search_query($q)), '{"marker":"search-hit"}');
$body = dispatch(['action' => 'search', 'q' => $q], 'GET', $hitDir, false);
same('{"marker":"search-hit"}', $body, 'search 归一化后命中同一缓存桶');

cache_set($hitDir, cache_key_reverse(31.2304, 121.4737), '{"marker":"reverse-hit"}');
$body = dispatch(['action' => 'reverse', 'lat' => '31.2304', 'lon' => '121.4737'], 'GET', $hitDir, false);
same('{"marker":"reverse-hit"}', $body, 'reverse 命中预先写入的缓存');

// ---------------------------------------------------------------------------
// 10. 超时与结构约束
// ---------------------------------------------------------------------------

same(9, UPSTREAM_TIMEOUT, '上游超时为 9 秒（小于前端 12 秒）');
ok(UPSTREAM_TIMEOUT < 12, '上游超时必须留出回传余量');
ok(is_entry_point() === false, '被 include 时不执行请求分发');

// ---------------------------------------------------------------------------

foreach ([$dir, $gcDir, $trigDir, $rlDir, $hitDir] as $tmp) {
    remove_tree($tmp);
}

echo "\nRESULT {$sixuPasses} passed, {$sixuFailures} failed\n";
exit($sixuFailures === 0 ? 0 : 1);
