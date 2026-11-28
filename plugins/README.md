# Loon 插件

面向 Loon **3.5.1 (978)+** 新版声明式 Rewrite 语法维护的个人插件集合。

## 插件列表

### DNS 防绕行（`DNS-Guard.lpx`）

定位是阻止 App 内置的第三方 DoH/DoT 解析端点绕过 Loon 的 FakeIP、域名分流与去广告规则，而不是替代主配置去拦截运营商明文 DNS。当前共 35 条精确规则，覆盖 Cloudflare、Google、NextDNS、Quad9、AdGuard、Control D、OpenDNS、Mullvad、360、DNS.SB 的常见 DoH/DoT 专用域名，以及 Quad9 和 Control D 的专用 IPv4 解析地址。

[Raw 安装地址](https://raw.githubusercontent.com/GoldenLoaf24h/goldenloafs-loon/main/plugins/DNS-Guard.lpx)

配合 `MyLoon.lcf` 的国内加密直连 DNS（`dns.alidns.com`、`doh.pub`，App 侧 DoH 流量模式设为 `DIRECT`）、`hijack-dns = *:53`、`disable-udp-ports = 853,784,8853`、TCP 53/853 拦截，以及关闭“包含系统 DNS 地址”与“查询回落”一起使用；国内 App 的 HTTPDNS 由主配置中的 `Block_HTTPDNS.lpx` 互补处理。

明确放行的范围与边界：

- **放行主配置 DoH**：默认放行 `dns.alidns.com` 与 `doh.pub`；如果你自己的主配置改用了插件拦截列表里的解析器，请先移除对应拦截条目。
- **不拦截裸 IP**：不拦截 `1.1.1.1`、`8.8.8.8` 等公共裸 IP，避免误伤测速、WARP 或普通 HTTPS 访问。
- **不拦截 Apple 系统解析**：不拦截 `doh.dns.apple.com`、`mask.icloud.com` 等系统与 iCloud/Private Relay 相关域名。
- **不加入 Firefox Canary 域名**：未加入 `use-application-dns.net`，因为主配置使用 `dns-reject-mode = LoopbackIP`（返回回环地址而非 `NXDOMAIN`），拦截后无法触发 Firefox 自动关闭内置 DoH 的机制。
- **适用边界**：插件仅对进入 Loon 隧道的已知第三方 DoH/DoT 端点生效，用于防止绕过 FakeIP，不等同于阻止一切形式的 DNS 暴露。若应用将 DoH 放在自有业务域名、共享 CDN 上，或绕过系统 VPN 直连，仍需通过实际连接日志核对；自带解析器的 App 被拒后可能回退系统解析，也可能直接报错。

专用 IP 资料见 [Quad9](https://docs.quad9.net/services/) 和 [Control D](https://docs.controld.com/docs/control-d-ip-ranges/)。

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
