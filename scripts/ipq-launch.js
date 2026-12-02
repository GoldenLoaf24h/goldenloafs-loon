/**
 * IP 质量体检 Pro · Safari 网页体检启动器
 *
 * 为目标节点建立短期会话、清空旧核心快照缓存，并弹出通知一键打开
 * http://myloon.test/ipquality 网页端报告。
 *
 * @Project: GoldenLoaf's Loon (https://github.com/GoldenLoaf24h/goldenloafs-loon)
 * @Version: 1.1.0
 */

"use strict";

const VERSION = "1.1.0";
const VIEWER_URL = "http://myloon.test/ipquality";
const SESSION_KEY = "myloon.ipq.session";
const CORE_CACHE_KEY = "myloon.ipq.core";
const MEDIA_CACHE_KEY = "myloon.ipq.media";

const envParams = typeof $environment !== "undefined" && $environment && $environment.params
    ? $environment.params
    : {};
const nodeName = String(envParams.node || "").trim();
const rawNodeInfo = envParams.nodeInfo && typeof envParams.nodeInfo === "object" ? envParams.nodeInfo : null;
const nodeInfo = rawNodeInfo ? {
    address: String(rawNodeInfo.address || "").trim(),
    port: rawNodeInfo.port ? Number(rawNodeInfo.port) : 0,
    type: String(rawNodeInfo.type || "").trim(),
    tls: rawNodeInfo.tls ? 1 : 0,
} : null;

if (!nodeName) {
    $done({
        title: "IP 质量体检 Pro",
        content: "未获取到目标节点，请从 Loon 节点列表或策略组详情页运行。",
        icon: "network.slash",
    });
} else {
    const session = {
        id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`,
        node: nodeName,
        nodeInfo,
        createdAt: Date.now(),
        version: VERSION,
    };

    try {
        $persistentStore.write("", CORE_CACHE_KEY);
        $persistentStore.write("", MEDIA_CACHE_KEY);
    } catch (_) {
        // Ignore non-fatal cache reset failure.
    }

    const saved = $persistentStore.write(JSON.stringify(session), SESSION_KEY);
    if (!saved) {
        $done({
            title: "IP 质量体检 Pro",
            content: "无法写入会话存储，请检查 Loon 本地存储权限。",
            icon: "exclamationmark.triangle",
        });
    } else {
        const openUrl = `${VIEWER_URL}?run=${encodeURIComponent(session.id)}`;
        console.log(`[IPQ-Pro] Launch session ${session.id} for node ${nodeName}`);
        $notification.post(
            "IP 质量体检 Pro",
            truncate(nodeName, 36),
            "点按进入 Safari 极速体检页",
            { openUrl }
        );
        $done({
            title: "体检页已就绪",
            content: `目标节点：${truncate(nodeName, 44)}\n请点按上方通知进入 Safari 查看多维体检报告。`,
            icon: "safari",
            "title-color": "#0A84FF",
        });
    }
}

function truncate(value, maxLength) {
    const text = String(value || "");
    return text.length > maxLength ? `${text.slice(0, maxLength - 1)}…` : text;
}
