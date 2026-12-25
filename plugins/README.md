# Loon 插件

面向 Loon **3.5.1 (978)+** 新版声明式 Rewrite 语法维护的个人插件集合。

## 插件列表

### 节点检测（`IPQuality-Pro.lpx`）

[Raw 安装地址](https://raw.githubusercontent.com/GoldenLoaf24h/goldenloafs-loon/main/plugins/IPQuality-Pro.lpx)

基于 [`MaYIHEI/paperclip`](https://github.com/MaYIHEI/paperclip/tree/main/loon/ipquality-web-test) 重构的节点质量检测插件。Loon 节点菜单提供「综合概览」「风险详情」「AI 与流媒体」三个原生检测选项，以及「网页工作台」与「清除缓存」入口。现有订阅地址为 `IPQuality-Pro.lpx`。

- **节点本地缓存**：再次打开同一节点的「综合概览」「风险详情」「AI 与流媒体」时复用已保存结果，并显示缓存时间。概览与风险详情共用缓存，全项超时的流媒体结果不保存。最多保留最近 80 个节点的结果。
- **缓存管理**：启用插件和 Loon 后，打开「配置 → 插件 → 节点检测」，点击作者栏的「缓存管理」链接可查看缓存节点数量，确认后清空本插件的检测缓存。详情页的「显示清缓存快捷项」开关默认为开启。长按节点选择「节点检测 · 清除缓存」可删除该节点的记录，20 秒内在同一节点再点一次可清空全部。
- **网页工作台**采用固定日间配色，地球背景由深蓝灰过渡到白色。检测面板默认占屏幕高度的 70%，拖动上沿可向上展开或向下收起。地球在面板后自转，检测到估算坐标时转向出口。圆环弧长与分数同步增长，柱形与折线进入视野后播放。隐藏 IP 与复制报告位于面板底部。地球地形与海岸数据内置，动画遵循系统的减少动态效果设置。[Natural Earth 地形数据](https://www.naturalearthdata.com/downloads/50m-raster-data/50m-shaded-relief/)

- **IPPure 对齐校准评分（v2.0.0）**：Phase 1 改为以 IPPure（`my.ippure.com/v1/info`，精简请求头与自动重试）为首选主出口，同步探测非 Cloudflare 常规出口与 IPv6。单出口与全局访问 `ippure.com` 完全一致；Cloudflare Workers `/proxyip=` 双出口节点自动锚定 IPPure/CF 出口并单独列出常规非 CF 出口，不再随机跳变。综合风险分以 IPPure 实测系数为基准，结合 IP2Location.io、proxycheck v3、Scamalytics 做非对称交叉校准（副库漏报最多仅下修 3 分，副库命中高危住宅代理/VPN 则向上预警），DNSBL/Tor/滥用采用纯累加机制（洁净黑名单不再稀释高风险分），分档严格对齐 `ippure.com` 六档标准（0–15 极度纯净、16–25 纯净、26–40 中性可用、41–50 轻度风险、51–70 中度风险、71–100 极度风险）。
- **直观中文展示**：原生弹窗与网页端统一展示等级、综合风险分、IPPure 官方系数、数据可信度与直白中文风险结论（如“多家标记为代理”“无滥用记录”“全部洁净”），去除 `VPN(1/3)`、`4/4`、`10/13` 等抽象分数比值；入口地名精简展示避免截断。
- **架构提速**：移除上游每次点击先从 GitHub 拉取 123 KB 远程脚本的开销；核心、媒体、测速、网络拆分为 5 个独立脚本（`scripts/ipq-*.js`），直接由 Loon 本地缓存执行。网页工作台复用预览锚点，同会话 7 个核心面板（`basic`、`types`、`scores`、`factors`、`dnsbl`、`egress`、`status`）共享一次采集，其余 6 面板缓存命中仅 ~1ms；节点持久化缓存带算法版本号，升级后自动失效旧算法缓存。
- **独立高准度多源采集**：Phase 2 移除漏报严重的 `ipquery` 与 `ip-api` 套壳源 `ip968`，改为 Loon 默认路由优先（避免 Cloudflare Workers 节点向 `proxycheck.io` / `ipinfo.io` 死等超时），RIR 注册地优先单跳 `RIPEstat-RIR` 并以 `RDAP` 兜底，PTR 反解与 4 路实时 DNSBL 升级为 SNI 域名直连 `dns.alidns.com/resolve`（并配 `doh.pub` / `223.6.6.6` 自动回退），同时扩充移动网络 Phase 2 窗口至 9.2s（快网仍提前收敛）确保多源高命中率。
- **入口 + 落地双端链路探测**：读取 Loon Build 411+ 原生 `$environment.params.nodeInfo`（节点地址、协议、端口、TLS），与 Phase 1 并行通过 `dns.alidns.com/resolve` 解析入口 IP 并识别归属，自动区分**直连节点、国内中转/专线、Cloudflare 优选入口与跨境链式转发**，零增加主流程耗时。
- **AI、流媒体与网络模块**：以 4 路并发池探测 Claude、ChatGPT（Web+iOS）、Gemini、Grok、Google 过盾、Netflix（优先取 `X-Originating-URL` 响应头判定区服并区分全剧/自制）、YouTube Premium、Disney+、TikTok、Spotify、Reddit；原生弹窗采用无白底、无 Flex、单行紧凑对齐的纯排版样式；BGP 模块复用核心缓存 ASN 并行查询 RIPEstat + PeeringDB + RPKI；测速模块采用 15.5s 预算与 128KB/64KB 起始自适应分级（CF 超时 750ms 快速切非 CF，下载 `CF -> Google Edge -> Fastly`，上传 `CF -> Google Edge -> httpbingo -> httpbin`）；三网 Ping / 路由 / MTR 优先解析节点真实入口（`nodeInfo` IP 与端口，不向外暴露域名）经 Globalping 中国电信/联通/移动多点探针做 TCP 探测（UDP 协议或失败自动回退 ICMP），按运营商中位数聚合结果并分离 TCP SYN 重传与透明代理劫持探针。
- **实测边界**：桌面 Node 模拟实测下，7 个核心网页面板合计约 **1.6s**（对比上游 6 核心面板实测 17.5s，耗时降至约 **9.3%**）；单次原生全景卡片受国内→海外物理 RTT 限制约 **1.6~1.9s**，单次测速约 **0.7~1.7s**。免费免密钥第三方库存在限流或字段差异，结论与 iPhone 实机 UI 展示需以客户端实际运行为准。

### 银行直连兼容（`Bank-Direct.lpx`）

[Raw 安装地址](https://raw.githubusercontent.com/GoldenLoaf24h/goldenloafs-loon/main/plugins/Bank-Direct.lpx)

为建行及指定国内金融服务配置 `bypass-tun`、`skip-proxy`、`real-ip`、域名直连和 MITM 排除，保留原始 TLS。建行覆盖参考 [CCB 域名集合](https://github.com/blackmatrix7/ios_rule_script/blob/master/rule/Loon/CCB/CCB.list)。插件没有脚本、请求重写或风控接口拦截。

若建行仍提示正在使用 VPN，原因通常是 iOS 银行风控 SDK 直接检测系统默认路由 `utun` 隧道或 HTTP 代理（不同于仅路由单个 `/32` 地址的 LocalDevVPN），与 DNS 是否泄露无关，任何规则或插件都无法隐藏活跃的默认路由 `utun`。实测建议按顺序排查：先将 Loon 切至「仅 TUN」（`loon://proxymode=tun`，用 `loon://proxymode=mix` 切回）消除 HTTP 代理特征；若仍触发，用 iOS 快捷指令制作建行启动器（执行 `loon://off` → 等待 1 秒 → 打开建行）并配合「关闭建行时执行 `loon://on`」自动化，或在建行 App 内切换英文界面。[Loon 切换说明](https://nsloon.app/docs/Scheme/)

### DNS 防绕行（`DNS-Guard.lpx`）

定位是阻止 App 内置的第三方 DoH/DoT 解析端点绕过 Loon 的 FakeIP、域名分流与去广告规则，而不是替代主配置去拦截运营商明文 DNS。当前共 37 条精确规则，覆盖 Cloudflare、Google、NextDNS、Quad9、AdGuard、Control D、OpenDNS、Mullvad、DNSPod（`doh.pub`/`dot.pub`）、360、DNS.SB 的常见 DoH/DoT 专用域名，以及 Quad9 和 Control D 的专用 IPv4 解析地址。

[Raw 安装地址](https://raw.githubusercontent.com/GoldenLoaf24h/goldenloafs-loon/main/plugins/DNS-Guard.lpx)

配合 `MyLoon.lcf` 的国内加密直连 DNS（`dns.alidns.com`，普通 DNS `223.5.5.5,223.6.6.6`，App 侧 DoH 流量模式设为 `DIRECT`）、`hijack-dns = *:53`、`disable-udp-ports = 853,784,8853`、TCP 53/853 拦截，以及关闭“包含系统 DNS 地址”与“查询回落”一起使用；国内 App 的 HTTPDNS 由主配置中的 `Block_HTTPDNS.lpx` 互补处理。

明确放行的范围与边界：

- **放行主配置 DoH**：默认仅放行 `dns.alidns.com`；如果你自己的主配置改用了插件拦截列表里的解析器，请先移除对应拦截条目。
- **不拦截裸 IP**：不拦截 `1.1.1.1`、`8.8.8.8` 等公共裸 IP，避免误伤测速、WARP 或普通 HTTPS 访问。
- **不拦截 Apple 系统解析**：不拦截 `doh.dns.apple.com`、`mask.icloud.com` 等系统与 iCloud/Private Relay 相关域名。
- **不加入 Firefox Canary 域名**：未加入 `use-application-dns.net`，因为主配置使用 `dns-reject-mode = LoopbackIP`（返回回环地址而非 `NXDOMAIN`），拦截后无法触发 Firefox 自动关闭内置 DoH 的机制。
- **适用边界**：插件仅对进入 Loon 隧道的已知第三方 DoH/DoT 端点生效，用于防止绕过 FakeIP，不等同于阻止一切形式的 DNS 暴露。若应用将 DoH 放在自有业务域名、共享 CDN 上，或绕过系统 VPN 直连，仍需通过实际连接日志核对；自带解析器的 App 被拒后可能回退系统解析，也可能直接报错。

专用 IP 资料见 [Quad9](https://docs.quad9.net/services/) 和 [Control D](https://docs.controld.com/docs/control-d-ip-ranges/)。

### GitHub 镜像加速（`GitHub-Mirror.lpx`）

有公开 GitHub 文件下载时才进行直连探测，通过 `302` 将请求交给该类型测速最快的可用镜像。

- **Raw 地址**：
  ```text
  https://raw.githubusercontent.com/GoldenLoaf24h/goldenloafs-loon/main/plugins/GitHub-Mirror.lpx
  ```
- **一键导入 Scheme**：
  ```text
  loon://import?plugin=https%3A%2F%2Fraw.githubusercontent.com%2FGoldenLoaf24h%2Fgoldenloafs-loon%2Fmain%2Fplugins%2FGitHub-Mirror.lpx
  ```
- **对应脚本**：[`scripts/github-mirror.js`](../scripts/github-mirror.js)

#### 工作方式与边界

- **按类型测速并缓存 5 分钟**。Raw、Release 和源码包分别检测小样本，按有效响应耗时选镜像；成功结果在 5 分钟内直接复用，不重复探测；镜像池变化会立即失效重测，全失败结果不缓存。同类并发请求共用当前这一轮测速，测速窗口默认 2.5 秒，插件没有定时或切网任务。
- **直连候选**。内置 8 个 HTTPS 镜像，候选域名和探测跳转地址均限制在插件已标为 `DIRECT` 的 5 个域名范围内。全挂时沿用原 GitHub 策略。小样本测速反映当时的可用性和响应时间，单个下载的跳转和带宽由镜像决定。
- **公开文件范围**。处理 `GET`/`HEAD` 下载路径。鉴权头、Cookie、带签名或其他非普通查询参数的 URL、本仓库配置和脚本下载均按原策略。添加 `direct_github=1` 可跳过加速。
- **使用条件**。Loon **3.5.1 (983)** 或以上版本，启用 MitM 并信任 Loon CA。镜像会收到公开下载地址。下载可执行文件时应校验上游签名或散列。

### 本地回环

[`Local-Loopback.lpx`](https://raw.githubusercontent.com/GoldenLoaf24h/goldenloafs-loon/main/plugins/Local-Loopback.lpx) 默认接管 `10.7.0.1/32`，通过 Loon 的 `reflect` 把报文回注本机。需要 iOS 或 iPadOS 上的 Loon **Build 1007+**。因 SideStore 会忽略带 IPv6 地址的 VPN 接口，本插件启用时会强制设置 `ipv6-vif = off`；为避免 5G 双栈网络下 IPv6 DNS 绕过 Loon 隧道泄露到运营商，日常请保持关闭（建议置顶），仅刷新 SideStore 时临时开启，刷新完成后关回。

启用插件并连接 Loon。然后在 SideStore 的 **Settings → Connection Config** 关闭 **Use Local VPN**，手动填写 **Device IP = 10.7.0.1** 并保存。先看连接状态是否显示可达，再刷新一个已安装的 App。LiveContainer 内使用 SideStore 的版本也需要由该 SideStore 实例确认可达。配对文件、Apple 账号和系统版本要求仍由 SideStore 决定。

自定义时，选一个未占用的私网 IPv4，把插件副本的 `include-tun = 地址/32` 和 `地址 = reflect` 改成同一个值。也可以在仓库根目录用 Python 直接生成副本：

```sh
python scripts/make-loopback.py 10.7.0.2
```

把生成的 `Local-Loopback-Custom.lpx` 发布到你可访问的 HTTPS 地址，用该地址替换 Loon 里的原回环插件，再同步修改 SideStore 的 **Device IP**。Loon 要求这两个字段使用写在插件里的字面地址，所以它们不能由插件参数面板实时修改。

[Loon IP Rewrite 文档](https://nsloon.app/docs/Plugin/#ip-rewrite) · [SideStore 错误和连接说明](https://docs.sidestore.io/docs/troubleshooting/error-codes)

### 支付宝 U 净（`Alipay-UJing.lpx`）

支付宝 U 净的广告配置由 `api-marketing.zhinengxiyifang.cn` 提供。插件等待服务器正常返回后，只将 `data.showAlipayAds` 从 `true` 改为 `false`。业务错误、其余字段和扫码请求照常处理。请更新插件以替换旧版的空响应拦截。

- **Raw 地址**：
  ```text
  https://raw.githubusercontent.com/GoldenLoaf24h/goldenloafs-loon/main/plugins/Alipay-UJing.lpx
  ```
- **一键导入 Scheme**：
  ```text
  loon://import?plugin=https%3A%2F%2Fraw.githubusercontent.com%2FGoldenLoaf24h%2Fgoldenloafs-loon%2Fmain%2Fplugins%2FAlipay-UJing.lpx
  ```

### Google One（`GoogleOne.lpx`）

对 `https://one.google.com/ai`（含查询参数）的响应 Body 执行套餐 SKU 替换，将默认的 `g1.ios.30tb.ai.pro.m` 替换为下拉菜单选中的目标 SKU，并支持自定义 SKU 输入。

- **Raw 地址**：
  ```text
  https://raw.githubusercontent.com/GoldenLoaf24h/goldenloafs-loon/main/plugins/GoogleOne.lpx
  ```
- **jsDelivr 地址**：
  ```text
  https://cdn.jsdelivr.net/gh/GoldenLoaf24h/goldenloafs-loon@main/plugins/GoogleOne.lpx
  ```
- **一键导入 Scheme**：
  ```text
  loon://import?plugin=https%3A%2F%2Fraw.githubusercontent.com%2FGoldenLoaf24h%2Fgoldenloafs-loon%2Fmain%2Fplugins%2FGoogleOne.lpx
  ```

#### 参数说明

- **`target_sku`（目标套餐 SKU）**：单选下拉菜单，选项名以中文标签直观区分优惠类型、套餐归属与真实 SKU ID，按优先级分组排序：
  1. **免费试用（排最前，默认首项为 `「免费12月」Ultra · g1.ai.ultra.12months_eft`）**：涵盖 Ultra / Pro / Play 20TB / Play Pro 的 12 个月与 1 个月免费试用（8 项）
  2. **首 3 个月折扣**：按 90% off → 85% off → 80% off → 75% off 排序（16 项）
  3. **常规年付 / 月付**：Ultra、Pro、Play 20TB、Play Pro 年付及 Ultra 月付（5 项）
  4. **自定义**：选择 `「自定义」使用下方自定义SKU` 后由 `custom_sku` 生效
- **`custom_sku`（自定义 SKU）**：仅当 `target_sku` 选为自定义项且填入非空无空格 SKU 字符串时生效；留空不执行替换。

#### 使用注意

- 需在 Loon 中开启 **MitM** 并信任已安装的 CA 证书，插件会自动将 `one.google.com` 合并到 MitM 主机名列表。
- 需要 Loon **3.5.1 (978)** 及以上版本（使用新版声明式 `[Rewrite]` 语法，严格遵循官方正则 Flag 与比较操作符规范）。
- 标有 `Play` 的条目对应 Google Play 渠道 SKU，在 iOS / 网页端可能无法匹配或下单。
- 仅在需要时开启，用完建议关闭插件以减少不必要的 HTTPS 解密。
