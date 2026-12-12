<?php
declare(strict_types=1);

/**
 * PHP 版逻辑测试入口：php tests/php/run.php
 *
 * api.php 被 include 时不会执行请求分发，因此可以直接调用其中的函数。
 * 本脚本把 api.php 与 api_test.php 拼成一个临时文件再执行，避免在测试文件里
 * 重复声明 <?php 与 strict_types，也免去改动 api.php 的结构。
 *
 * 需要 PHP 7.4+（无需数据库、无需网络、无需 Web 服务器）。
 */

$root = dirname(__DIR__, 2);
$apiFile = $root . '/php/api.php';
$testFile = __DIR__ . '/api_test.php';

foreach ([$apiFile, $testFile] as $file) {
    if (!is_file($file)) {
        fwrite(STDERR, "找不到文件：{$file}\n");
        exit(1);
    }
}

$api = (string)file_get_contents($apiFile);
$test = (string)file_get_contents($testFile);
$test = (string)preg_replace('/^\xEF\xBB\xBF/', '', $test);          // 去掉 BOM
$test = (string)preg_replace('/^\s*<\?php\s*/i', '', $test, 1);       // 去掉测试文件的 open tag
$test = (string)preg_replace('/declare\s*\(\s*strict_types\s*=\s*1\s*\)\s*;/i', '', $test, 1);

$tmp = tempnam(sys_get_temp_dir(), 'sixu-api-test-');
if ($tmp === false) {
    fwrite(STDERR, "无法创建临时文件\n");
    exit(1);
}
$target = $tmp . '.php';
if (rename($tmp, $target) === false) {
    $target = $tmp;
}
file_put_contents($target, $api . "\n\n// ==== 测试主体 ====\n" . $test);

$command = escapeshellarg(PHP_BINARY) . ' ' . escapeshellarg($target);
$output = [];
$code = 0;
exec($command, $output, $code);
unlink($target);

echo implode("\n", $output) . "\n";
fwrite($code === 0 ? STDOUT : STDERR, $code === 0 ? "PHP_TESTS_OK\n" : "PHP_TESTS_FAILED\n");
exit($code);
