# Loon 自定义图标

## Siri

![Siri](siri.png)

- 文件：`siri.png`
- 格式：PNG
- 尺寸：`144×144`
- 色彩：RGBA
- 完整保留原始白色圆角矩形背景和中央 Siri 球

在 Loon 策略组中使用：

```text
img-url = https://cdn.jsdelivr.net/gh/GoldenLoaf24h/goldenloafs-loon@main/icons/siri.png
```

## 考考鸭

![考考鸭](kaokaoya.png)

- 文件：`kaokaoya.png`
- 格式：PNG
- 尺寸：`144×144`
- 色彩：RGBA（已去除原图四角白底，保留圆角透明边缘）

在 Loon 策略组或插件中使用：

```text
img-url = https://cdn.jsdelivr.net/gh/GoldenLoaf24h/goldenloafs-loon@main/icons/kaokaoya.png
```

## 网络插件

![本地回环](local-loopback.png) ![DNS 防绕行](dns-guard.png) ![银行直连兼容](bank-direct.png) ![节点检测](ipquality-pro.png)

`local-loopback.png`、`dns-guard.png`、`bank-direct.png` 和 `ipquality-pro.png` 均为 144×144 RGBA PNG，已绑定到对应插件。

## 代码

![代码](code.png)

`code.png` 为 144×144 RGBA PNG，四角透明，可在 Loon 插件中引用：

```text
#!icon = https://raw.githubusercontent.com/GoldenLoaf24h/goldenloafs-loon/main/icons/code.png
```

## 导入图标集

如果要把整个目录作为 Loon 图标集合导入，请使用 JSON 索引：

```text
https://raw.githubusercontent.com/GoldenLoaf24h/goldenloafs-loon/main/icons/iconset.json
```

Raw 访问缓慢时的 CDN 地址：

```text
https://cdn.jsdelivr.net/gh/GoldenLoaf24h/goldenloafs-loon@main/icons/iconset.json
```
