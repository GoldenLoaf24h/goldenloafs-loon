# GoldenLoaf's Loon

GoldenLoaf 的 Loon 配置与自定义策略组图标。

## 文件

- [`MyLoon.lcf`](MyLoon.lcf)：公开、脱敏版 Loon 主配置。
- [`plugins/`](plugins/)：节点检测、DNS 防绕行、银行直连兼容、GitHub 镜像加速、本地回环、支付宝 U 净与 Google One 订阅切换。
- [`scripts/`](scripts/)：自研插件配套脚本（含 `ipq-*.js` 与 `github-mirror.js`）。
- [`rules/`](rules/)：Loon 独立分流规则订阅（含 `SiriAI.list`、服务补充规则等）。
- [`icons/`](icons/)：Loon 策略组自定义图标。

## 使用

1. 下载或复制 `MyLoon.lcf`（Raw 地址：`https://raw.githubusercontent.com/GoldenLoaf24h/goldenloafs-loon/main/MyLoon.lcf`）。
2. 在 `[Remote Proxy]` 段填写自己的三条订阅，分别命名为 `🍁枫叶`、`MESL` 和 `免费`。如需改名，同时更新 `[Remote Filter]` 中的订阅来源。
3. 导入 Loon 后，建议在 App 中核对以下设置：
   - 运行模式：`RULE`
   - 代理模式：`TUN Only`（仅 TUN，减少银行 App 代理检测并使 `domain-reject-mode = DNS` 完整生效）
   - DoH 流量模式：`DIRECT`（主配置默认使用 `dns.alidns.com` 国内加密直连，普通 DNS 使用 `223.5.5.5,223.6.6.6`；海外与兜底域名走节点远端解析）
   - 包含系统 DNS 地址：关闭（`OFF`）
   - DNS 查询回落：关闭（`OFF`）
   - 持久化 DNS 缓存：关闭（`OFF`）

公开配置已删除真实机场订阅、机场专用解析域名和个人 MitM 证书。导入后仅保留规则、策略组和插件结构，因此需要自行添加订阅才能获得节点。

节点分配原则：`Sub-*` 过滤器与 `时延优选`、`全部节点`、`故障转移` 及各地区组仅涵盖付费订阅（`🍁枫叶`、`MESL`），`低倍率` 与 `家宽组` 仅限 `MESL`；免费订阅隔离在 `Free-*` 过滤器与 `Free 时延` / `Free 优选` 中；新增 `日常优选`（`fallback,Free 时延,时延优选`），日常流量优先走免费节点、失效自动回落付费节点，并移除 `负载均衡`。`高质量` 收敛为美/日/新三国测速（移除韩国）；`GitHub`、`海外流媒体`、`X`、`Telegram`、`Instagram`、`Microsoft`、`Game`、`兜底分流` 以及 `Social` / `SharedInfrastructure` / `Loyalsoldier-GFW` 默认 `日常优选`；`SteamCN` 走 `DIRECT`，`Bilibili` 归 `Bilibili` 策略组（默认 `DIRECT`）；`AI`、`Siri AI`、`ChatGPT`、`Gemini`、`Google` 默认 `高质量`（`Google` 备选含 `日常优选`），`Claude`、`TikTok` 默认 `家宽组`（且 AI 专组与 `TikTok` 均含 `美国节点`）。国内直连已接入 `Loyalsoldier/surge-rules`（`gfw.txt` / `private.txt` / `direct.txt`）与本仓库自维护 `rules/Direct-Extra.list`（覆盖 `.cn` / `.edu.cn` / `szut.edu.cn` 等），避免国内域名漏进兜底分流；本地规则前置固定 `tailscale.com` / `onedrive.live.com`（`时延优选`）、`challenges.cloudflare.com` / `recaptcha.net` / `photon.codes`（`高质量`）及 `browserleaks.com` / `ippure.com`（`日常优选`）。

导入后请核对已有策略组选项。Loon 若沿用了旧选项，手动切换到本配置的首项即可。`Local-Loopback.lpx` 默认停用（已置顶），仅刷新 SideStore 时临时开启，避免长期关闭 IPv6 TUN 引起 5G 双栈 IPv6 DNS 泄露；GitHub 镜像插件默认停用，需要时可单独启用。

## 图标集合

图标统一按常见 Loon/Qure 资源规格整理为 `144×144` RGBA PNG。
仓库中的 `MyLoon.lcf` 已将 `Siri AI` 策略组直接绑定到 `siri.png`。

在 Loon 的“策略 → 图标集合 → 添加”中，应导入 JSON 索引，而不是单张 PNG：

```text
https://raw.githubusercontent.com/GoldenLoaf24h/goldenloafs-loon/main/icons/iconset.json
```

GitHub Raw 较慢时可以使用 jsDelivr：

```text
https://cdn.jsdelivr.net/gh/GoldenLoaf24h/goldenloafs-loon@main/icons/iconset.json
```

如果只给某个策略组设置图标，则在策略组配置中使用单张 PNG：

```text
img-url = https://cdn.jsdelivr.net/gh/GoldenLoaf24h/goldenloafs-loon@main/icons/siri.png
```

每个图标的具体说明见 [`icons/README.md`](icons/README.md)。
