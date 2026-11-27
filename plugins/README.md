# Loon 插件

面向 Loon **3.5.1 (978)+** 新版声明式 Rewrite 语法维护的个人插件集合。

## 插件列表

### DNS 防绕行（`DNS-Guard.lpx`）

在主配置接管普通 DNS 的基础上，拦截常见第三方解析器的专用域名及部分专用 IP。自带解析器的 App 可能改用系统解析，也可能报错，取决于 App 是否支持回退。

[Raw 安装地址](https://raw.githubusercontent.com/GoldenLoaf24h/goldenloafs-loon/main/plugins/DNS-Guard.lpx)

配合 Loon 的加密 DNS、`hijack-dns = *:53` 和关闭“查询回落”使用。若自己的主配置使用插件列出的解析器，请先更换解析器或移除相应的拦截条目。规则可对进入 Loon 的已知端点生效。应用把 DoH 放在自定义 HTTPS 域名、共享 CDN 或绕过 VPN 的连接上时，仍需核对实际流量。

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
