# 四序天气 · PHP 版（SIXU Weather PHP）

原项目 [minamikune-cmd/sixu-weather](https://github.com/minamikune-cmd/sixu-weather)（Vite + React + TypeScript，部署于 Cloudflare Pages）的 **PHP 移植版**。

界面、交互、动画、四季/昼夜场景、城市搜索、收藏、设置、24 小时 / 7 天预报等功能与原版一致，但**完全不需要 Node.js 构建**：前端改写为原生 JavaScript + CSS，API 请求改由 `api.php` 在服务端代理转发并缓存。

## 环境要求

- PHP **>= 7.4**（推荐 8.x），需要 `curl` 扩展（没有时会自动退回 `file_get_contents`）
- Apache 或 Nginx 均可；`.htaccess` 仅为可选的静态资源缓存增强，Nginx 可忽略
- **无需数据库、无需 API 密钥、无需 Composer**

## 部署方法（面板通用）

1. 上传 `sixu-weather-php.zip` 到站点根目录（如 `public_html` 或 `/www/wwwroot/你的站点`）。
2. 在面板中**解压到当前目录**，确保 `index.php`、`api.php`、`assets/`、`cache/` 位于站点根目录下。
3. 确认 `cache/` 目录可写（PHP 需要写入缓存；不可写时代理仍可工作，只是没有服务端缓存）。
4. 浏览器访问站点即可。

> 宝塔面板注意：新建 PHP 站点 → 上传 zip → 解压（选择“解压到当前目录”）→ 访问域名。

## 目录结构

```text
├── index.php            # 页面入口（HTML 外壳 + 安全响应头 + 资源版本号）
├── api.php              # 服务端 API 代理（Open-Meteo 预报/城市搜索 + BigDataCloud 反向定位）
├── manifest.json        # PWA 清单（可添加到主屏）
├── sw.js                # 离线壳 Service Worker（仅接管页面与静态资源，不缓存接口）
├── .htaccess            # Apache 可选：静态资源缓存（Nginx 忽略）
├── cache/               # 服务端响应缓存目录（含 .htaccess 禁止直接访问）
│   └── .htaccess
├── assets/
│   ├── css/app.css      # 全部样式（移植自原 App.css + index.css）
│   ├── js/icons.js      # Lucide 图标 SVG sprite（ISC 许可）
│   ├── js/app.js        # 全部前端逻辑（原 React 代码的逐行移植）
│   ├── icons/           # PWA 图标（192 / 512 PNG）
│   └── favicon.svg
└── README.md
```

## API 接口

前端只与本站 `api.php` 通信：

```text
GET api.php?action=forecast&lat=39.9042&lon=116.4074
GET api.php?action=search&q=上海
GET api.php?action=reverse&lat=31.2304&lon=121.4737
```

- 预报缓存 **10 分钟**（与原版策略一致）；搜索与反向定位缓存 24 小时。
- 仅允许 GET；经纬度与关键词在服务端校验，不是开放式代理。
- 出错时返回 `{"error":"中文提示"}` 与对应 HTTP 状态码（429 限流有专门提示）。
- **限流**：同一来源 IP 每分钟 240 次（若来源是本地/私有地址，说明前面有反向代理或 CDN，放宽到 1200 次）。计数文件在 `cache/rate/` 内，目录不可写时自动放行，不会因限流自身故障阻断访问。
- **缓存回收**：每写入 200 次缓存触发一次有界回收，删除超过 7 天的缓存条目、超过 1 小时的残留临时文件与过期限流计数；单次最多检查 500 个目录项、最多删除 100 个文件。

## 安全与离线能力

- **内容安全策略（CSP）**：页面只允许加载本站资源，脚本与样式全部走外链文件，页面内没有任何内联脚本/样式（七日区间条的位置由脚本在渲染后赋值）。若日后要引入外部字体或第三方脚本，必须同步调整 `index.php` 里的 `connect-src` / `font-src` / `script-src`。
- **资源版本化**：`index.php` 里的 `asset()` 会把文件修改时间作为查询参数附在资源地址后，因此 `.htaccess` 的 24 小时强缓存不会让老访客继续使用旧文件；`sw.js` 与 `manifest.json` 额外设为每次回源校验。
- **离线壳**：访问一次后，断网时仍可打开页面（页面走网络优先、失败回退到上次副本；静态资源先用缓存再静默更新）。天气接口不缓存，天气数据的 10 分钟新鲜度由应用自身控制。
- **无障碍**：弹窗打开时记录来源焦点、关闭后还原，Tab 键循环限制在弹窗内；设置开关与系统"减少动态效果"双路径都能关断动画。

## 与原版的差异

| 项目 | 原版（Cloudflare Pages） | PHP 版 |
| --- | --- | --- |
| 前端 | React 19 + TypeScript + Vite 构建 | 原生 JS + CSS，无构建步骤 |
| API 调用 | 浏览器直连 Open-Meteo / BigDataCloud | 经 `api.php` 服务端代理 + 磁盘缓存 |
| 定位 | 浏览器 geolocation（需 HTTPS） | 一致（geolocation 仍需 HTTPS 或 localhost） |
| 偏好/收藏存储 | localStorage | 一致（仅当前浏览器） |

## 许可与致谢

- 原项目代码：以原仓库许可为准。
- 图标：[Lucide](https://lucide.dev)（ISC）。
- 数据：Open-Meteo（预报与地理编码）、BigDataCloud（反向城市识别），使用前请阅读各自服务条款。
