# Siri AI 规则订阅

同目录另有从 Astra 本地规则迁出的独立订阅。通过 `[Remote Rule]` 绑定原策略组。

| 规则文件 | 策略组 |
| --- | --- |
| [Bybit.list](https://raw.githubusercontent.com/GoldenLoaf24h/goldenloafs-loon/main/rules/Bybit.list) | `Bybit` |
| [TikTok.list](https://raw.githubusercontent.com/GoldenLoaf24h/goldenloafs-loon/main/rules/TikTok.list) | `TikTok` |
| [Game.list](https://raw.githubusercontent.com/GoldenLoaf24h/goldenloafs-loon/main/rules/Game.list) | `Game` |
| [GitHub-Extra.list](https://raw.githubusercontent.com/GoldenLoaf24h/goldenloafs-loon/main/rules/GitHub-Extra.list) | `GitHub` |
| [Telegram-Extra.list](https://raw.githubusercontent.com/GoldenLoaf24h/goldenloafs-loon/main/rules/Telegram-Extra.list) | `Telegram` |
| [YouTube-Extra.list](https://raw.githubusercontent.com/GoldenLoaf24h/goldenloafs-loon/main/rules/YouTube-Extra.list) | `YouTube` |
| [Google-Extra.list](https://raw.githubusercontent.com/GoldenLoaf24h/goldenloafs-loon/main/rules/Google-Extra.list) | `Google` |
| [ChatGPT-Extra.list](https://raw.githubusercontent.com/GoldenLoaf24h/goldenloafs-loon/main/rules/ChatGPT-Extra.list) | `ChatGPT` |
| [Media.list](https://raw.githubusercontent.com/GoldenLoaf24h/goldenloafs-loon/main/rules/Media.list) | `海外流媒体` |
| [Social.list](https://raw.githubusercontent.com/GoldenLoaf24h/goldenloafs-loon/main/rules/Social.list) | `故障转移` |

GitHub、Telegram 的补充订阅可与同组主规则集一起使用。

YouTube 与 Google 的顺序是 `YouTube-Extra → Google-Extra → LoonKit YouTube → 通用 Google`。YouTube 专用主机先匹配，`gvt1.com`、`gvt2.com` 等共享 CDN 交给 Google。AppleIntelligence 放在 ChatGPT-Extra 前面，负责两者共用的 OpenAI 域名。

`Media.list` 覆盖 Disney+、Hulu、HBO Max、Prime Video、Twitch、Spotify、巴哈姆特、Crunchyroll 和 DAZN 的主要服务及部分专用 CDN，Netflix 单独订阅后绑定同组。所有 CDN 条目按服务域名或主机匹配。

规则目录参考 [ShuntRules](https://github.com/luestr/ShuntRules) 和 [wool_scripts](https://github.com/fmz200/wool_scripts/blob/main/README-RULE.md)。具体域名对照 [LoonKit](https://github.com/YohakuSama/loonkit)、[MetaCubeX](https://github.com/MetaCubeX/meta-rules-dat/tree/meta/geo/geosite)、[blackmatrix7](https://github.com/blackmatrix7/ios_rule_script/tree/master/rule/Loon)、[v2fly](https://github.com/v2fly/domain-list-community/blob/master/data/bybit) 和 [Bybit REST](https://bybit-exchange.github.io/docs/v5/guide)／[WebSocket 文档](https://bybit-exchange.github.io/docs/v5/ws/connect)。

面向 Loon 的 Siri、Apple Intelligence、Private Cloud Compute 和 ChatGPT 扩展兼容规则，共 70 条。按使用者要求，保留相关 iCloud、CloudKit、Apple Account 及第三方共享依赖，不把它们仅因“与其他服务共用”而排除。

## 使用

订阅地址：

```text
https://raw.githubusercontent.com/GoldenLoaf24h/goldenloafs-loon/main/rules/SiriAI.list
```

在 `[Remote Rule]` 中**替换原 AppleIntelligence 订阅**，绑定已有的 `Siri AI` 策略组，无需重复创建策略组：

```ini
https://raw.githubusercontent.com/GoldenLoaf24h/goldenloafs-loon/main/rules/SiriAI.list, policy=Siri AI, tag=SiriAI, enabled=true
```

把这条订阅放在 Apple、iCloud、ChatGPT 和通用直连规则之前。若本地规则已有更早的 Apple/iCloud 直连或拒绝项，还需调整它们的顺序；订阅的排列无法覆盖已经命中的更早规则。

规则文件仅使用 `DOMAIN,域名` 与 `DOMAIN-SUFFIX,域名`，不带 `PROXY` 等策略列。使用 UTF-8 文本和 `#` 注释；无需 MitM、重写或脚本。本次只新增独立订阅与说明，未修改仓库原配置和插件。

## 范围与去重

- Siri/PCC 核心：Siri 请求、Search、Cloudflare/Fastly/Akamai Apple Relay 与 Apple Intelligence 扩展。
- 共享依赖：CloudKit、iCloud 内容、Private Relay、Apple DNS、账户认证，以及原清单中的定位、内容和更新服务。后者作为社区兼容项保留，不宣称全是 Apple 官方认定的 Siri 必需域名。
- ChatGPT：OpenAI、登录/验证、附件/静态资源、语音、功能开关及官方列明的支持和诊断依赖。官方 ChatGPT 通用网络清单也不等于 Siri 的每次请求都会使用所有这些域名。
- 语义去重：`apple-dns.net` 覆盖 `mask-api.fe/fe2.apple-dns.net`、`mask-t.apple-dns.net`、`apple-relay.mask.apple-dns.net` 等；`ls.apple.com` 覆盖 `gspe1-ssl.ls.apple.com`；`itunes.apple.com` 覆盖 `bag.itunes.apple.com`；`apple-cloudkit.com` 覆盖其 `api`/`cdn` 子域；`openai.com` 覆盖 `auth0.openai.com`。不重复写这些子项。
- 修正 OCR/拼写：`smoot. apple.com` → `smoot.apple.com`；`gspe1-Ss1.1s.apple.com` → `gspe1-ssl.ls.apple.com`；`authO.com` → `auth0.com`；Azure Front Door 主机使用两份维护规则共同采用的 `.z01.azurefd.net`。
- `aapps.mzstatic.com` 本次公共 DNS 查询为 NXDOMAIN，按疑似笔误移除，保留正常的 `apps.mzstatic.com`。DNS 存在与否不能单独证明某主机是 Siri 必需项。
- 未加入 `smp-device-content.apple.com`：Apple 官方用途是 ID Verifier；未加入 `ai.com`：截至整理日期，官网为独立 AI 产品，并非 OpenAI 的 Siri 扩展依赖。
- 将原 `DOMAIN-KEYWORD,siri` 改为明确的 Siri 域名，避免任意包含 `siri` 字符的无关网站命中。没有扩大到整个 Apple、iCloud、Cloudflare、Amazon 域名空间或云服务商 ASN/IP 段。

## 2026-11-13 补充核对

- 对照 ddgksf2013 的 11 条规则，将 `api-siri-prod.apple.com`、`guzzoni.apple.com` 从精确匹配改为后缀匹配，覆盖其本域及子域；其余条目均已覆盖。总数仍为 70 条。
- 对照 RocM301 的 19 条规则，17 条域名规则已覆盖；`DOMAIN-KEYWORD,siri` 仍采用上文的明确域名方案。
- RocM301 额外列出的 `wps.apple.com` 暂不收录。现有技术观察将其识别为 Apple Web Privacy Service，用于 Safari/WebPrivacy 隐私保护列表更新；尚未找到它是 Siri/PCC 必需依赖的证据。不是所有 Apple 隐私服务都等同于 Apple Intelligence 中继。
- 此次只调整两条规则的匹配范围，现有 iCloud/CloudKit 和 ChatGPT 兼容依赖全部保留。未通过 iPhone 实际调用验证这些子域是否被使用；该调整用于与维护规则的匹配范围对齐。

## 影响与边界

前置使用时，匹配到的 iCloud/CloudKit 同步、Apple 登录、地图定位、部分商店/更新请求、独立 ChatGPT 及第三方共享服务也会走 `Siri AI`，可能增加代理流量。这是为完整兼容保留共享依赖的结果；按域名无法区分同一服务由 Siri 还是其他 App 调用。

这是联网分流规则，不会改变设备销售地区、Apple Account 资格、系统功能开关或节点 IP 信誉，不能保证解锁。不要对 Apple Intelligence/认证流量进行 HTTPS 解密。未在 iPhone 上实际调用 Siri/ChatGPT 验收；不会因上游更新自动生成新规则，本文件由本仓库独立维护。

## 来源

整理日期：2026-11-13。

- [Apple 官方：企业网络所需主机](https://support.apple.com/en-us/101555)：Siri/PCC、iCloud、账户、内容和设备验证用途。
- [OpenAI 官方：ChatGPT 网络建议](https://help.openai.com/en/articles/9247338-network-recommendations-for-chatgpt-errors-on-web-and-apps)：共享登录、资源、支持和验证依赖。
- [Serein1202 原 AppleIntelligence 规则](https://github.com/Serein1202/ProxyHome/blob/main/Loon/Rule/AppleIntelligence/AppleIntelligence.list)：原配置使用的 21 项及兼容域名参考。
- [RocM301 Apple-AI 规则](https://raw.githubusercontent.com/RocM301/Apple-Rule/refs/heads/main/Apple-AI.list)：补充核对 19 条规则。
- [ddgksf2013 AppleIntelligence 规则](https://raw.githubusercontent.com/ddgksf2013/Filter/refs/heads/master/AppleIntelligence.list)：补充核对 11 条规则及 Siri 主机的后缀匹配范围。
- [Jeff Johnson 的 Safari 连接观察](https://www.lapcatsoftware.com/articles/2026/9/10.html)及 [WebPrivacy 技术说明](https://bytetally.app/en/process/webprivacyd/)：`wps.apple.com` 的用途参考，属于第三方技术观察而非 Apple 官方 Siri 必需域名清单。
- [blackmatrix7 OpenAI 规则](https://raw.githubusercontent.com/blackmatrix7/ios_rule_script/master/rule/Loon/OpenAI/OpenAI.list)：OpenAI 第三方依赖及资源主机参考。
- [MetaCubeX OpenAI 规则](https://raw.githubusercontent.com/MetaCubeX/meta-rules-dat/meta/geo/geosite/openai.list)：Azure、存储、语音等主机交叉核对。
- [ai.com 官方产品说明](https://ai.com/company-news/ai-com-launch)：确认其现为独立产品。
- 使用者提供的补充域名，已按以上资料修正和去重。
