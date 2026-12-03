/**
 * 节点检测 · 核心多源评估引擎
 *
 * 同时服务于：
 * 1) Loon 节点/策略组原生快捷入口：quick-overview / quick-risk / clear-cache
 * 2) Safari 网页工作台 API：basic / types / scores / factors / dnsbl / egress / status
 *
 * 性能与准确度设计：
 * - 零远程脚本二次拉取（消除上游每次点击先下 123KB JS 的 1~3 秒开销）
 * - Phase 1 双通道确定性锚定：以 IPPure（my.ippure.com/v1/info，精简请求头+自动重试）为首选主出口，同步探测非 CF 常规出口与 IPv6，解决双出口/Workers 节点随机跳变与与 ippure.com 不一致的问题
 * - Phase 2 独立高准度情报源并发：IPinfo、IP2Location.io、proxycheck v3、Scamalytics、ip-api、ipwho.is、RDAP/RIPEstat RIR、StopForumSpam 与阿里 DoH PTR/4区 DNSBL，移除 ipquery/ip968 误差源
 * - IPPure 对齐校准模型：以 IPPure 实测系数为基准，结合独立多库非对称交叉验证与硬威胁累加（洁净 DNSBL 不稀释高风险，机房/住宅不反向抹平风险），分档严格对齐 ippure.com 六档标准
 * - 持久化节点缓存：同节点首次检测后持久化保存核心结果，综合概览与风险详情共享本地缓存直接读取，并支持单节点/全量清除；网页会话与预览锚点一致
 *
 * @Project: GoldenLoaf's Loon (https://github.com/GoldenLoaf24h/goldenloafs-loon)
 * @Version: 2.0.0
 */

"use strict";

const VERSION = "2.1.1";
const ALGO_VERSION = 2;
const SESSION_KEY = "myloon.ipq.session";
const CORE_CACHE_KEY = "myloon.ipq.core";
const PREVIEW_CACHE_KEY = "myloon.ipq.preview";
const QUICK_CACHE_KEY = "myloon.ipq.quick";
const NODE_CORE_CACHE_KEY = "myloon.ipq.nodeCache.core";
const NODE_MEDIA_CACHE_KEY = "myloon.ipq.nodeCache.media";
const CLEAR_ARM_KEY = "myloon.ipq.clearAllArm";
const MEDIA_CACHE_KEY = "myloon.ipq.media";
const CACHE_SETTINGS_ORIGIN = "http://myloon.test";
const MAX_CACHED_NODES = 80;
const CLEAR_ALL_CONFIRM_MS = 20 * 1000;
const SESSION_TTL_MS = 30 * 60 * 1000;
const CACHE_TTL_MS = 90 * 1000;
const PREVIEW_TTL_MS = 60 * 1000;
const HARD_DEADLINE_QUICK_MS = 7200;
const HARD_DEADLINE_WEB_MS = 9200;
const USER_AGENT = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.4 Mobile/15E148 Safari/604.1";
const IPPURE_UA = "curl/8.5.0";

const ANYCAST_CDN_ASNS = {
    "AS13335": "Cloudflare",
    "AS209242": "Cloudflare",
    "AS15169": "Google",
    "AS396982": "Google Cloud",
    "AS16509": "Amazon AWS",
    "AS14618": "Amazon AWS",
    "AS20940": "Akamai",
    "AS16625": "Akamai",
    "AS54113": "Fastly",
    "AS8075": "Microsoft Azure",
    "AS13238": "Yandex",
    "AS45102": "Alibaba Cloud",
    "AS132203": "Tencent Cloud",
};

const DNSBL_ZONES = [
    { zone: "bl.spamcop.net", label: "SpamCop" },
    { zone: "b.barracudacentral.org", label: "Barracuda" },
    { zone: "dnsbl.dronebl.org", label: "DroneBL" },
    { zone: "psbl.surriel.com", label: "PSBL" },
];

const AI_RESTRICTED_COUNTRIES = new Set(["CN", "HK", "MO", "RU", "BY", "KP", "IR", "SY", "CU", "VE", "AF"]);

const WEB_MODULES = {
    ip: "出口 IP 定位",
    basic: "基础身份与定位共识",
    types: "IP 性质与家宽鉴别",
    scores: "多引擎风险评分",
    factors: "风险因子矩阵",
    dnsbl: "实时黑名单与反解",
    egress: "双栈与分流出口",
    status: "数据源审计与耗时",
};

const QUICK_MODULES = {
    "quick-overview": "节点检测 · 综合概览",
    "quick-risk": "节点检测 · 风险详情",
    "clear-cache": "节点检测 · 清除缓存",
};

const startedAt = Date.now();
const mode = normalizeArg(typeof $argument !== "undefined" ? $argument : "");
const isWebRequest = typeof $request !== "undefined" && $request && typeof $request.url === "string";

main().catch((err) => {
    const msg = err && err.message ? err.message : String(err || "检测异常");
    if (isWebRequest) {
        respondJson(500, {
            ok: false,
            module: mode || "core",
            title: WEB_MODULES[mode] || "IP 核心检测",
            durationMs: Date.now() - startedAt,
            error: msg,
        });
    } else {
        $done({
            title: QUICK_MODULES[mode] || "节点检测",
            content: `检测失败：${msg}`,
            icon: "exclamationmark.triangle",
            "title-color": "#FF453A",
        });
    }
});

async function main() {
    if (isWebRequest) {
        return mode === "cache-settings" ? handleCacheSettings() : handleWebModule();
    }
    if (mode === "clear-cache") {
        return handleClearCache();
    }
    return handleQuickNative();
}

function cachedNodes(coreMap = readNodeCacheMap(NODE_CORE_CACHE_KEY), mediaMap = readNodeCacheMap(NODE_MEDIA_CACHE_KEY)) {
    return new Set([...Object.keys(coreMap), ...Object.keys(mediaMap)]);
}

function clearAllCaches() {
    return [NODE_CORE_CACHE_KEY, NODE_MEDIA_CACHE_KEY, QUICK_CACHE_KEY, CORE_CACHE_KEY, PREVIEW_CACHE_KEY, MEDIA_CACHE_KEY, CLEAR_ARM_KEY]
        .map(deleteStoreKey)
        .every(Boolean);
}

function handleCacheSettings() {
    const method = String($request.method || "GET").toUpperCase();
    if (method === "POST") {
        const headers = Object.fromEntries(Object.entries($request.headers || {}).map(([key, value]) => [key.toLowerCase(), value]));
        // A custom header prevents another website from triggering this action with a form.
        if (headers["x-myloon-cache"] !== "clear" || (headers.origin && headers.origin !== CACHE_SETTINGS_ORIGIN)) {
            return respondJson(403, { ok: false, error: "请在节点检测的缓存管理页操作。" });
        }
        const count = cachedNodes().size;
        const ok = clearAllCaches();
        return respondJson(ok ? 200 : 500, {
            ok,
            cleared: ok ? count : 0,
            remaining: cachedNodes().size,
            error: ok ? "" : "有缓存未能删除，请重试。",
        });
    }
    if (method !== "GET") return respondJson(405, { ok: false, error: "不支持的请求方式。" });

    const body = `<!doctype html>
<html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>节点检测 · 缓存管理</title>
<style>
*{box-sizing:border-box}body{margin:0;padding:36px 20px;background:#f2f4f8;color:#1b2435;font:16px/1.55 -apple-system,BlinkMacSystemFont,sans-serif}
main{max-width:440px;margin:auto}h1{font-size:28px;line-height:1.2;margin:0 0 18px}.card{background:#fff;border:1px solid #e1e6ef;border-radius:20px;padding:20px;box-shadow:0 8px 24px #2337500d}
p{margin:0 0 16px;color:#536078}button{width:100%;min-height:48px;border:0;border-radius:12px;background:#fcecee;color:#9e1630;font:inherit;font-weight:650;cursor:pointer}button:disabled{opacity:.55;cursor:default}#status{margin-top:12px;min-height:1.55em}
</style>
<main><h1>缓存管理</h1><section class="card">
<p id="count">已保存 ${cachedNodes().size} 个节点的结果</p>
<p>清除综合概览、风险详情和 AI 与流媒体的记录。下次打开检测项时会重新测量。</p>
<button id="clear" type="button">清空全部检测缓存</button>
</section><p id="status" role="status"></p></main>
<script>
const button = document.getElementById('clear');
const feedback = document.getElementById('status');
button.addEventListener('click', async () => {
    if (!confirm('清空全部节点检测缓存？')) return;
    button.disabled = true;
    feedback.textContent = '正在清空…';
    try {
        const response = await fetch('/ipquality/cache', { method: 'POST', headers: { 'X-MyLoon-Cache': 'clear' } });
        const result = await response.json();
        if (Number.isInteger(result.remaining)) {
            document.getElementById('count').textContent = '已保存 ' + result.remaining + ' 个节点的结果';
        }
        if (!response.ok || !result.ok) throw new Error(result.error || '清空失败');
        feedback.textContent = '已清空检测缓存。';
    } catch (error) {
        feedback.textContent = '未能完成清空，请刷新页面后重试。';
    } finally {
        button.disabled = false;
    }
});
</script></html>`;
    return $done({ response: { status: 200, headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
        "Content-Security-Policy": "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'",
        "X-Frame-Options": "DENY",
        "X-Content-Type-Options": "nosniff",
    }, body } });
}

function handleClearCache() {
    const envParams = typeof $environment !== "undefined" && $environment && $environment.params
        ? $environment.params
        : {};
    const node = String(envParams.node || "").trim();
    const coreMap = readNodeCacheMap(NODE_CORE_CACHE_KEY);
    const mediaMap = readNodeCacheMap(NODE_MEDIA_CACHE_KEY);
    const allNodes = cachedNodes(coreMap, mediaMap);

    if (!node) {
        const total = allNodes.size;
        if (!clearAllCaches()) throw new Error("有缓存未能删除，请重试。");
        return $done({
            title: total > 0 ? "已清空全部缓存" : "暂无缓存数据",
            content: total > 0
                ? `已清除全部 ${total} 个节点的本地检测缓存（含综合概览、风险详情与 AI / 流媒体记录）。`
                : "当前没有任何已保存的节点检测缓存。",
            icon: "trash",
            "title-color": total > 0 ? "#30D158" : "#8E8E93",
        });
    }

    const hadCore = Object.prototype.hasOwnProperty.call(coreMap, node);
    const hadMedia = Object.prototype.hasOwnProperty.call(mediaMap, node);
    if (hadCore || hadMedia) {
        const clearedItems = [];
        if (hadCore) {
            delete coreMap[node];
            writeNodeCacheMap(NODE_CORE_CACHE_KEY, coreMap);
            clearedItems.push("综合概览与风险");
        }
        if (hadMedia) {
            delete mediaMap[node];
            writeNodeCacheMap(NODE_MEDIA_CACHE_KEY, mediaMap);
            clearedItems.push("AI 与流媒体");
        }
        const legacyQuick = readJsonStore(QUICK_CACHE_KEY);
        if (legacyQuick && legacyQuick.node === node) deleteStoreKey(QUICK_CACHE_KEY);

        const remaining = cachedNodes(coreMap, mediaMap).size;
        if (remaining > 0) {
            writeJsonStore(CLEAR_ARM_KEY, { at: Date.now() });
        } else {
            deleteStoreKey(CLEAR_ARM_KEY);
        }
        const lines = [
            `节点：${truncate(node, 36)}`,
            `已清除：${clearedItems.join("、")}`,
            remaining > 0
                ? `其余已缓存节点：${remaining} 个（20 秒内再点一次可清空全部，也可使用插件详情页的「缓存管理」）`
                : "全部节点缓存均已清空。",
        ];
        return $done({
            title: "已清除当前节点缓存",
            content: lines.join("\n"),
            icon: "trash",
            "title-color": "#30D158",
        });
    }

    if (allNodes.size === 0) {
        if (!clearAllCaches()) throw new Error("有缓存未能删除，请重试。");
        return $done({
            title: "暂无缓存数据",
            content: `节点「${truncate(node, 28)}」及其他节点当前均无本地缓存。`,
            icon: "trash",
            "title-color": "#8E8E93",
        });
    }

    const arm = readJsonStore(CLEAR_ARM_KEY);
    if (arm && (Date.now() - Number(arm.at || 0) <= CLEAR_ALL_CONFIRM_MS)) {
        const total = allNodes.size;
        if (!clearAllCaches()) throw new Error("有缓存未能删除，请重试。");
        return $done({
            title: "已清空全部缓存",
            content: `已清除全部 ${total} 个节点的本地检测缓存（含综合概览、风险详情与 AI / 流媒体记录）。`,
            icon: "trash",
            "title-color": "#30D158",
        });
    }

    writeJsonStore(CLEAR_ARM_KEY, { at: Date.now() });
    return $done({
        title: "本节点暂无缓存",
        content: `节点「${truncate(node, 28)}」目前没有缓存，其余共缓存 ${allNodes.size} 个节点。\n20 秒内再次点按「清除缓存」可清空全部，也可使用插件详情页的「缓存管理」。`,
        icon: "trash",
        "title-color": "#FF9F0A",
    });
}

async function handleQuickNative() {
    const quickMode = QUICK_MODULES[mode] ? mode : "quick-overview";
    const envParams = typeof $environment !== "undefined" && $environment && $environment.params
        ? $environment.params
        : {};
    const node = String(envParams.node || "").trim();
    if (!node) {
        return $done({
            title: QUICK_MODULES[quickMode],
            content: "未获取到目标节点，请从 Loon 节点或策略组页面运行。",
            icon: "network.slash",
        });
    }

    // 同一节点首次检测后持久化保存核心结果；综合概览与风险详情共享该节点缓存，下次直接读取。
    let report = null;
    let cacheMeta = { hit: false, savedAt: 0 };
    const nodeCache = readNodeCacheMap(NODE_CORE_CACHE_KEY);
    const entry = nodeCache[node];
    if (entry && entry.report && entry.report.algoVersion === ALGO_VERSION && isIPv4(entry.report.ip)) {
        report = entry.report;
        cacheMeta = { hit: true, savedAt: Number(entry.savedAt || report.collectedAt || Date.now()) };
    }

    if (!report) {
        report = await collectFullReport(node, { quick: true, nodeInfo: envParams.nodeInfo });
        const savedAt = report.collectedAt || Date.now();
        writeNodeCacheEntry(NODE_CORE_CACHE_KEY, node, {
            savedAt,
            report: compactCoreReport(report),
        });
        cacheMeta = { hit: false, savedAt };
    }

    const html = renderNativeHtml(report, quickMode, cacheMeta);
    $done({
        title: "\u200B",
        htmlMessage: html,
        icon: "shield.lefthalf.filled",
        "title-color": report.verdict.color,
    });
}

async function handleWebModule() {
    const mod = WEB_MODULES[mode] ? mode : "basic";
    const url = String($request.url || "");
    const runId = queryValue(url, "run");
    const maskIP = queryValue(url, "mask") === "1";
    const forceFresh = queryValue(url, "fresh") === "1";

    const session = readJsonStore(SESSION_KEY);
    if (!session || !session.node || !runId || runId !== session.id) {
        return respondJson(409, {
            ok: false,
            module: mod,
            title: WEB_MODULES[mod],
            error: "检测会话无效，请返回 Loon 重新启动",
        });
    }
    if (Date.now() - Number(session.createdAt || 0) > SESSION_TTL_MS) {
        return respondJson(410, {
            ok: false,
            module: mod,
            title: WEB_MODULES[mod],
            error: "检测会话已过期，请返回 Loon 重新启动",
        });
    }

    if (mod === "ip") {
        const preview = await collectIpPreview(session.node, session.id);
        return respondJson(200, {
            ok: true,
            module: "ip",
            title: WEB_MODULES.ip,
            version: VERSION,
            node: session.node,
            ip: maskIP ? maskIPAddress(preview.ip) : preview.ip,
            durationMs: Date.now() - startedAt,
            preview: {
                ip: maskIP ? maskIPAddress(preview.ip) : preview.ip,
                ipv6: preview.ipv6 ? (maskIP ? maskIPAddress(preview.ipv6) : preview.ipv6) : "",
                nonCfIp: preview.nonCfIp ? (maskIP ? maskIPAddress(preview.nonCfIp) : preview.nonCfIp) : "",
                countryCode: preview.countryCode,
                countryFlag: flagEmoji(preview.countryCode),
                location: preview.location,
                latitude: preview.lat,
                longitude: preview.lon,
                asn: preview.asn,
                org: preview.org,
                source: preview.source,
            },
        });
    }

    let report = null;
    let cacheHit = false;
    if (!forceFresh) {
        const cached = readJsonStore(CORE_CACHE_KEY);
        if (
            cached
            && cached.sessionId === session.id
            && cached.node === session.node
            && cached.report
            && cached.report.algoVersion === ALGO_VERSION
            && (Date.now() - Number(cached.savedAt || 0) <= CACHE_TTL_MS)
        ) {
            report = cached.report;
            cacheHit = true;
        }
    }

    if (!report) {
        let previewSeed = null;
        if (!forceFresh) {
            const pv = readJsonStore(PREVIEW_CACHE_KEY);
            if (
                pv
                && pv.sessionId === session.id
                && pv.node === session.node
                && isIPv4(pv.ip)
                && (Date.now() - Number(pv.savedAt || 0) <= PREVIEW_TTL_MS)
            ) {
                previewSeed = pv;
            }
        }
        report = await collectFullReport(session.node, { quick: false, nodeInfo: session.nodeInfo, previewSeed });
        const savedAt = report.collectedAt || Date.now();
        writeJsonStore(CORE_CACHE_KEY, {
            sessionId: session.id,
            node: session.node,
            savedAt,
            report,
        });
        if (isIPv4(report.ip)) {
            writeNodeCacheEntry(NODE_CORE_CACHE_KEY, session.node, {
                savedAt,
                report: compactCoreReport(report),
            });
        }
    }

    const rendered = renderWebModule(report, mod, maskIP, cacheHit);
    respondJson(200, {
        ok: true,
        module: mod,
        title: WEB_MODULES[mod],
        version: VERSION,
        node: session.node,
        ip: maskIP ? maskIPAddress(report.ip) : report.ip,
        cacheHit,
        durationMs: Date.now() - startedAt,
        summary: {
            ip: maskIP ? maskIPAddress(report.ip) : report.ip,
            ipv6: report.ipv6 ? (maskIP ? maskIPAddress(report.ipv6) : report.ipv6) : "",
            countryCode: report.identity.countryCode,
            countryFlag: flagEmoji(report.identity.countryCode),
            location: report.identity.locationLabel,
            latitude: report.identity.lat,
            longitude: report.identity.lon,
            asn: report.identity.asn,
            org: report.identity.org,
            nature: report.nature.label,
            nativeLabel: report.identity.nativeLabel,
            purityScore: report.verdict.purityScore,
            riskScore: report.verdict.riskScore,
            ippureScore: report.verdict.ippureScore,
            ippureLevel: report.verdict.ippureLevel,
            grade: report.verdict.grade,
            level: report.verdict.level,
            color: report.verdict.color,
            confidence: report.verdict.confidence.level,
            confidenceLabel: report.verdict.confidence.label,
            sourcesOk: report.audit.okCount,
            sourcesTotal: report.audit.totalCount,
            collectMs: report.timing.totalMs,
        },
        html: rendered.html,
        text: rendered.text,
    });
}

// ============================================================================
// Dual-Phase Zero-Queue Parallel Collector
// ============================================================================

async function fetchIppureThroughNode(node, telemetry) {
    const attempts = [
        { name: "IPPure", timeout: 2800, headers: { "User-Agent": IPPURE_UA, Accept: "application/json" } },
        { name: "IPPure-retry", timeout: 2200, headers: {} },
    ];
    let lastErr = "IPPure 请求失败";
    for (let i = 0; i < attempts.length; i += 1) {
        const cfg = attempts[i];
        const res = await timedRequest(cfg.name, "GET", {
            url: "https://my.ippure.com/v1/info",
            node,
            timeout: cfg.timeout,
            headers: cfg.headers,
        }, telemetry);
        if (res.ok) {
            const json = safeJson(res.body);
            const ip = normalizeIP(json && json.ip);
            const fraud = numOrNull(json && json.fraudScore);
            if (json && isIPv4(ip) && fraud !== null && fraud >= 0 && fraud <= 100) {
                return { ok: true, source: "IPPure", ip, data: json, ms: res.ms };
            }
            lastErr = "IPPure JSON 无效";
        } else {
            lastErr = res.error || lastErr;
        }
    }
    return { ok: false, error: lastErr };
}

function launchPhase1Probes(node, telemetry) {
    const ippurePromise = fetchIppureThroughNode(node, telemetry);

    const ipifyPromise = timedRequest("ipify-v4", "GET", {
        url: "https://api4.ipify.org?format=json",
        node,
        timeout: 3200,
        headers: { "User-Agent": IPPURE_UA, Accept: "application/json" },
    }, telemetry).then((res) => {
        if (!res.ok) return { ok: false, error: res.error };
        const json = safeJson(res.body);
        const ip = normalizeIP(json && json.ip);
        return isIPv4(ip) ? { ok: true, source: "ipify", ip, ms: res.ms } : { ok: false, error: "ipify 无效" };
    });

    const identPromise = timedRequest("ident-v4", "GET", {
        url: "https://v4.ident.me/",
        node,
        timeout: 3200,
        headers: { "User-Agent": IPPURE_UA, Accept: "text/plain" },
    }, telemetry).then((res) => {
        if (!res.ok) return { ok: false, error: res.error };
        const ip = normalizeIP(res.body);
        return isIPv4(ip) ? { ok: true, source: "ident.me", ip, ms: res.ms } : { ok: false, error: "ident.me 无效" };
    });

    const awsPromise = timedRequest("aws-checkip", "GET", {
        url: "https://checkip.amazonaws.com/",
        node,
        timeout: 3200,
        headers: { "User-Agent": IPPURE_UA, Accept: "text/plain" },
    }, telemetry).then((res) => {
        if (!res.ok) return { ok: false, error: res.error };
        const ip = normalizeIP(res.body);
        return isIPv4(ip) ? { ok: true, source: "AWS checkip", ip, ms: res.ms } : { ok: false, error: "AWS checkip 无效" };
    });

    const cfTracePromise = timedRequest("cf-trace", "GET", {
        url: "https://1.1.1.1/cdn-cgi/trace",
        node,
        timeout: 2400,
        headers: { "User-Agent": IPPURE_UA, "Cache-Control": "no-cache" },
    }, telemetry).then((res) => {
        if (!res.ok) return { ok: false, error: res.error };
        const fields = parseTrace(res.body);
        const ip = normalizeIP(fields.ip);
        return isIPv4(ip)
            ? { ok: true, source: "Cloudflare Trace", ip, loc: cleanStr(fields.loc).toUpperCase(), colo: cleanStr(fields.colo), warp: cleanStr(fields.warp), ms: res.ms }
            : { ok: false, error: "未返回 IPv4" };
    });

    const ipv6Promise = timedRequest("ipify-v6", "GET", {
        url: "https://api6.ipify.org?format=json",
        node,
        timeout: 1200,
        headers: { "User-Agent": IPPURE_UA, Accept: "application/json" },
    }, telemetry).then((res) => {
        if (!res.ok) return { ok: false, ip: "" };
        const json = safeJson(res.body);
        const ip = normalizeIP(json && json.ip);
        return isIPv6(ip) ? { ok: true, ip, ms: res.ms } : { ok: false, ip: "" };
    });

    return { ippurePromise, ipifyPromise, identPromise, awsPromise, cfTracePromise, ipv6Promise };
}

function resolvePrimaryAnchor(ippurePromise, nonCfPromise, cfTracePromise, waitMs) {
    return new Promise((resolve) => {
        let resolved = false;
        let ippureSettled = false;
        let fallbackHit = null;
        let fallbackSettledCount = 0;
        let waitExpired = false;

        const finish = (hit) => {
            if (resolved) return;
            resolved = true;
            if (typeof clearTimeout === "function") clearTimeout(waitTimer);
            resolve(hit);
        };

        const maybeFinishFallback = () => {
            if (resolved) return;
            if (fallbackHit && (ippureSettled || waitExpired)) {
                finish(fallbackHit);
            } else if (ippureSettled && fallbackSettledCount >= 2) {
                finish(null);
            }
        };

        const waitTimer = setTimeout(() => {
            waitExpired = true;
            maybeFinishFallback();
        }, Math.max(800, waitMs || 2600));

        Promise.resolve(ippurePromise).then((res) => {
            ippureSettled = true;
            if (res && res.ok && isIPv4(res.ip)) {
                finish(res);
            } else {
                maybeFinishFallback();
            }
        }, () => {
            ippureSettled = true;
            maybeFinishFallback();
        });

        const registerFallback = (p) => {
            Promise.resolve(p).then((res) => {
                fallbackSettledCount += 1;
                if (!fallbackHit && res && res.ok && isIPv4(res.ip)) {
                    fallbackHit = res;
                }
                maybeFinishFallback();
            }, () => {
                fallbackSettledCount += 1;
                maybeFinishFallback();
            });
        };

        registerFallback(nonCfPromise);
        registerFallback(cfTracePromise);
    });
}

function parseProxycheckV3(json, expectedIp) {
    if (!json || typeof json !== "object") return null;
    if (json.status !== "ok" && json.status !== "warning") return null;
    const raw = json[expectedIp];
    if (!raw || typeof raw !== "object") return null;
    const net = raw.network || {};
    const loc = raw.location || {};
    const det = raw.detections || {};
    const dev = raw.device_estimate || {};
    return {
        version: 3,
        asn: cleanASN(net.asn || raw.asn),
        range: cleanStr(net.range || raw.range),
        hostname: cleanStr(net.hostname || raw.hostname),
        provider: cleanStr(net.provider || raw.provider),
        organisation: cleanStr(net.organisation || raw.organisation),
        type: cleanStr(net.type || raw.type),
        isocode: cleanCountry(loc.country_code || raw.isocode),
        country: cleanStr(loc.country_name || raw.country),
        region: cleanStr(loc.region_name || raw.region),
        city: cleanStr(loc.city_name || raw.city),
        timezone: cleanStr(loc.timezone || raw.timezone),
        lat: numOrNull(loc.latitude),
        lon: numOrNull(loc.longitude),
        devices: { subnet: numOrNull(dev.subnet), address: numOrNull(dev.address) },
        risk: numOrNull(det.risk !== undefined ? det.risk : raw.risk),
        confidence: numOrNull(det.confidence),
        proxy: det.proxy === true || String(raw.proxy || "").toLowerCase() === "yes",
        vpn: det.vpn === true,
        tor: det.tor === true,
        hosting: det.hosting === true,
        compromised: det.compromised === true,
        scraper: det.scraper === true,
        anonymous: det.anonymous === true,
    };
}

function parseRipeRir(json) {
    if (!json || typeof json !== "object" || !json.data) return null;
    if (Array.isArray(json.data.located_resources) && json.data.located_resources.length > 0) {
        const entry = json.data.located_resources.find((e) => e && cleanCountry(e.location)) || json.data.located_resources[0];
        const country = cleanCountry(entry && entry.location);
        const cidr = cleanStr(entry && entry.resource);
        if (!country && !cidr) return null;
        return {
            country,
            rir: "RIR",
            name: "RIPEstat 权威注册库",
            handle: "",
            type: "RIR",
            cidr,
            range: "",
        };
    }
    if (!Array.isArray(json.data.rirs)) return null;
    const entry = json.data.rirs[0];
    if (!entry) return null;
    const country = cleanCountry(entry.country);
    const rir = upper(entry.rir);
    if (!country && !rir) return null;
    return {
        country,
        rir,
        name: rir ? `${rir} 权威注册库` : "",
        handle: "",
        type: "RIR",
        cidr: cleanStr(json.data.resource),
        range: "",
    };
}

async function collectIpPreview(node, sessionId) {
    const telemetry = [];
    const { ippurePromise, ipifyPromise, identPromise, awsPromise, cfTracePromise, ipv6Promise } = launchPhase1Probes(node, telemetry);
    const nonCfPromise = firstValidIPv4([ipifyPromise, identPromise, awsPromise]);

    // Deterministic IPPure-first anchor: aligns preview IP directly with https://ippure.com
    const anchor = await resolvePrimaryAnchor(ippurePromise, nonCfPromise, cfTracePromise, 2600);
    if (!anchor || !isIPv4(anchor.ip)) {
        throw new Error("未检测到节点有效 IPv4 出口（请检查节点连通性）");
    }

    const ip = anchor.ip;
    let countryCode = cleanStr(anchor.loc).toUpperCase();
    let region = "";
    let city = "";
    let lat = null;
    let lon = null;
    let asn = "";
    let org = "";

    if (anchor.data && typeof anchor.data === "object") {
        const d = anchor.data;
        countryCode = cleanStr(d.countryCode || countryCode).toUpperCase();
        region = cleanStr(d.region);
        city = cleanStr(d.city);
        if (Number.isFinite(Number(d.latitude)) && Number.isFinite(Number(d.longitude))) {
            lat = Number(d.latitude);
            lon = Number(d.longitude);
        }
        if (d.asn) asn = /^AS/i.test(String(d.asn)) ? String(d.asn).toUpperCase() : `AS${d.asn}`;
        org = cleanStr(d.asOrganization);
    }

    if (!Number.isFinite(lat) || !Number.isFinite(lon) || !countryCode) {
        const geo = await timedRequest("ip-api-preview", "GET", {
            url: `http://ip-api.com/json/${encodeURIComponent(ip)}?fields=status,countryCode,regionName,city,lat,lon,as,isp,org,query`,
            timeout: 2200,
            headers: { "User-Agent": IPPURE_UA, Accept: "application/json" },
        }, telemetry).then((r) => {
            if (!r.ok) return null;
            const j = safeJson(r.body);
            return j && j.status === "success" && normalizeIP(j.query) === ip ? j : null;
        });
        if (geo) {
            countryCode = cleanStr(geo.countryCode || countryCode).toUpperCase();
            region = cleanStr(geo.regionName || region);
            city = cleanStr(geo.city || city);
            if (Number.isFinite(Number(geo.lat)) && Number.isFinite(Number(geo.lon))) {
                lat = Number(geo.lat);
                lon = Number(geo.lon);
            }
            const asMatch = cleanStr(geo.as).match(/^(AS\d+)\s*(.*)$/i);
            if (!asn && asMatch) asn = asMatch[1].toUpperCase();
            if (!org) org = cleanStr(geo.org || geo.isp || (asMatch ? asMatch[2] : ""));
        } else {
            const loonLocal = loonLocalLookup(ip);
            if (!countryCode && loonLocal.countryCode) countryCode = loonLocal.countryCode;
            if (!asn && loonLocal.asn) asn = loonLocal.asn;
            if (!org && loonLocal.org) org = loonLocal.org;
        }
    }

    const [ipv6Res, nonCfRes, cfTraceRes] = await Promise.all([
        Promise.race([ipv6Promise, new Promise((resolve) => setTimeout(() => resolve({ ok: false, ip: "" }), 220))]),
        Promise.race([nonCfPromise, new Promise((resolve) => setTimeout(() => resolve(null), 260))]),
        Promise.race([cfTracePromise, new Promise((resolve) => setTimeout(() => resolve({ ok: false }), 220))]),
    ]);
    const ipv6 = ipv6Res && ipv6Res.ok ? ipv6Res.ip : "";
    const nonCfIp = nonCfRes && nonCfRes.ok && isIPv4(nonCfRes.ip) ? nonCfRes.ip : "";

    if (sessionId) {
        writeJsonStore(PREVIEW_CACHE_KEY, {
            sessionId,
            node,
            ip,
            ipv6,
            ippure: anchor.source === "IPPure" ? anchor : null,
            nonCf: nonCfRes && nonCfRes.ok ? nonCfRes : null,
            cfTrace: cfTraceRes && cfTraceRes.ok ? cfTraceRes : null,
            savedAt: Date.now(),
        });
    }

    const parts = [countryCode ? `${flagEmoji(countryCode)} ${countryCode}` : ""];
    if (region && region !== city) parts.push(region);
    if (city) parts.push(city);
    const location = parts.filter(Boolean).join(" · ") || "位置未知";

    return {
        ip,
        ipv6,
        nonCfIp: nonCfIp && nonCfIp !== ip ? nonCfIp : "",
        countryCode,
        location,
        lat: Number.isFinite(lat) ? lat : null,
        lon: Number.isFinite(lon) ? lon : null,
        asn,
        org,
        source: anchor.source || "IP 探测",
    };
}

async function collectFullReport(node, opts) {
    const isQuick = !!(opts && opts.quick);
    const nodeInfo = opts && opts.nodeInfo && typeof opts.nodeInfo === "object" ? opts.nodeInfo : null;
    const previewSeed = opts && opts.previewSeed && typeof opts.previewSeed === "object" ? opts.previewSeed : null;
    const entryHost = nodeInfo ? cleanStr(nodeInfo.address) : "";
    const tStart = Date.now();
    const telemetry = [];

    // Parallel entry resolution (Loon nodeInfo.address via AliDNS JSON DoH, 0ms added to Phase 1)
    const entryIpPromise = !entryHost
        ? Promise.resolve("")
        : isIPv4(entryHost)
            ? Promise.resolve(entryHost)
            : resolveEntryIPv4(entryHost, telemetry);

    // Phase 1: Deterministic IPPure-first dual-channel egress probe (or reuse fresh workbench preview anchor)
    let ippurePromise;
    let ipifyPromise;
    let identPromise;
    let awsPromise;
    let cfTracePromise;
    let ipv6Promise;
    let anchor;

    if (previewSeed && previewSeed.ippure && previewSeed.ippure.ok && isIPv4(previewSeed.ip)) {
        ippurePromise = Promise.resolve(previewSeed.ippure);
        cfTracePromise = previewSeed.cfTrace && previewSeed.cfTrace.ok
            ? Promise.resolve(previewSeed.cfTrace)
            : timedRequest("cf-trace", "GET", {
                url: "https://1.1.1.1/cdn-cgi/trace",
                node,
                timeout: 2200,
                headers: { "User-Agent": IPPURE_UA, "Cache-Control": "no-cache" },
            }, telemetry).then((res) => {
                if (!res.ok) return { ok: false, error: res.error };
                const fields = parseTrace(res.body);
                const traceIp = normalizeIP(fields.ip);
                return isIPv4(traceIp)
                    ? { ok: true, source: "Cloudflare Trace", ip: traceIp, loc: cleanStr(fields.loc).toUpperCase(), colo: cleanStr(fields.colo), warp: cleanStr(fields.warp), ms: res.ms }
                    : { ok: false, error: "未返回 IPv4" };
            });
        ipifyPromise = previewSeed.nonCf && previewSeed.nonCf.ok
            ? Promise.resolve(previewSeed.nonCf)
            : timedRequest("ipify-v4", "GET", {
                url: "https://api4.ipify.org?format=json",
                node,
                timeout: 2600,
                headers: { "User-Agent": IPPURE_UA, Accept: "application/json" },
            }, telemetry).then((res) => {
                if (!res.ok) return { ok: false, error: res.error };
                const json = safeJson(res.body);
                const v4 = normalizeIP(json && json.ip);
                return isIPv4(v4) ? { ok: true, source: "ipify", ip: v4, ms: res.ms } : { ok: false, error: "ipify 无效" };
            });
        identPromise = Promise.resolve({ ok: false, error: "跳过" });
        awsPromise = Promise.resolve({ ok: false, error: "跳过" });
        ipv6Promise = Promise.resolve(previewSeed.ipv6 ? { ok: true, ip: previewSeed.ipv6, ms: 0 } : { ok: false, ip: "" });
        anchor = previewSeed.ippure;
    } else {
        const probes = launchPhase1Probes(node, telemetry);
        ippurePromise = probes.ippurePromise;
        ipifyPromise = probes.ipifyPromise;
        identPromise = probes.identPromise;
        awsPromise = probes.awsPromise;
        cfTracePromise = probes.cfTracePromise;
        ipv6Promise = probes.ipv6Promise;
        const nonCfPromise = firstValidIPv4([ipifyPromise, identPromise, awsPromise]);
        anchor = await resolvePrimaryAnchor(ippurePromise, nonCfPromise, cfTracePromise, isQuick ? 2400 : 2800);
    }

    const phase1Ms = Date.now() - tStart;
    if (!anchor || !isIPv4(anchor.ip)) {
        throw new Error("未检测到节点有效 IPv4 出口（请检查节点连通性）");
    }

    const hardBudget = isQuick ? HARD_DEADLINE_QUICK_MS : HARD_DEADLINE_WEB_MS;
    const deadline = Math.min(tStart + (isQuick ? 13000 : 15000), Date.now() + hardBudget);
    const rem = (cap, floor) => Math.max(floor || 800, Math.min(cap, deadline - Date.now()));

    const ip = anchor.ip;
    const encodedIp = encodeURIComponent(ip);
    const revIp = ip.split(".").reverse().join(".");
    const loonLocal = loonLocalLookup(ip);

    // Phase 2: Independent high-precision sources with smart anti-429 / anti-GFW routing
    const p2Timeout = rem(isQuick ? 4600 : 5400, 1800);
    const parseIpinfoWidget = (r) => {
        if (!r || !r.ok) return null;
        const j = safeJson(r.body);
        return j && j.data && normalizeIP(j.data.ip || j.input) === ip ? j.data : null;
    };
    const parseIpinfoBasic = (r2) => {
        if (!r2 || !r2.ok) return null;
        const j2 = safeJson(r2.body);
        if (!j2 || normalizeIP(j2.ip) !== ip) return null;
        const orgStr = cleanStr(j2.org);
        const m = orgStr.match(/^(AS\d+)\s*(.*)$/i);
        return {
            ip: j2.ip,
            city: j2.city,
            region: j2.region,
            country: j2.country,
            loc: j2.loc,
            timezone: j2.timezone,
            hostname: j2.hostname,
            asn: m ? { asn: m[1].toUpperCase(), name: m[2].trim() } : null,
            _basicFallback: true,
        };
    };

    const phase2Map = {
        ipinfo: timedRequest("IPinfo", "GET", {
            url: `https://ipinfo.io/widget/demo/${encodedIp}`,
            timeout: Math.min(p2Timeout, 3600),
            headers: { "User-Agent": USER_AGENT, Accept: "application/json", Referer: "https://ipinfo.io/" },
        }, telemetry).then((r) => {
            const parsed = parseIpinfoWidget(r);
            if (parsed) return parsed;
            const leftMs = deadline - Date.now();
            if (leftMs < 1200) return null;
            if (r.status >= 400) {
                return timedRequest("IPinfo-json", "GET", {
                    url: `https://ipinfo.io/${encodedIp}/json`,
                    timeout: Math.min(3000, leftMs),
                    headers: { "User-Agent": IPPURE_UA, Accept: "application/json" },
                }, telemetry).then((r2) => {
                    const basic = parseIpinfoBasic(r2);
                    if (basic) return basic;
                    const left2 = deadline - Date.now();
                    if (left2 < 1200) return null;
                    return timedRequest("IPinfo-node", "GET", {
                        url: `https://ipinfo.io/widget/demo/${encodedIp}`,
                        node,
                        timeout: Math.min(3000, left2),
                        headers: { "User-Agent": USER_AGENT, Accept: "application/json", Referer: "https://ipinfo.io/" },
                    }, telemetry).then(parseIpinfoWidget);
                });
            }
            return timedRequest("IPinfo-node", "GET", {
                url: `https://ipinfo.io/widget/demo/${encodedIp}`,
                node,
                timeout: Math.min(3200, leftMs),
                headers: { "User-Agent": USER_AGENT, Accept: "application/json", Referer: "https://ipinfo.io/" },
            }, telemetry).then((r2) => {
                const parsed2 = parseIpinfoWidget(r2);
                if (parsed2) return parsed2;
                const left2 = deadline - Date.now();
                if (left2 < 1200) return null;
                return timedRequest("IPinfo-json", "GET", {
                    url: `https://ipinfo.io/${encodedIp}/json`,
                    node,
                    timeout: Math.min(2800, left2),
                    headers: { "User-Agent": IPPURE_UA, Accept: "application/json" },
                }, telemetry).then(parseIpinfoBasic);
            });
        }),

        proxycheck: timedRequest("proxycheck-v3", "GET", {
            url: `https://proxycheck.io/v3/${encodedIp}`,
            timeout: Math.min(p2Timeout, 4200),
            headers: { "User-Agent": "Mozilla/5.0", Accept: "application/json" },
        }, telemetry).then((r) => {
            if (r.ok) {
                const parsed = parseProxycheckV3(safeJson(r.body), ip);
                if (parsed) return parsed;
            }
            const leftMs = deadline - Date.now();
            if (leftMs < 1200) return null;
            return timedRequest("proxycheck-direct", "GET", {
                url: `https://proxycheck.io/v3/${encodedIp}`,
                node: "DIRECT",
                timeout: Math.min(2800, leftMs),
                headers: { "User-Agent": "Mozilla/5.0", Accept: "application/json" },
            }, telemetry).then((r2) => (r2.ok ? parseProxycheckV3(safeJson(r2.body), ip) : null));
        }),

        ipapi: timedRequest("ip-api", "GET", {
            url: `http://ip-api.com/json/${encodedIp}?fields=66846719`,
            timeout: p2Timeout,
            headers: { "User-Agent": IPPURE_UA, Accept: "application/json" },
        }, telemetry).then((r) => {
            if (!r.ok) return null;
            const j = safeJson(r.body);
            return j && j.status === "success" && normalizeIP(j.query) === ip ? j : null;
        }),

        ipwhois: timedRequest("ipwho.is", "GET", {
            url: `https://ipwho.is/${encodedIp}`,
            timeout: Math.min(p2Timeout, 3800),
            headers: { "User-Agent": IPPURE_UA, Accept: "application/json" },
        }, telemetry).then((r) => {
            if (r.ok) {
                const j = safeJson(r.body);
                if (j && j.success === true && normalizeIP(j.ip) === ip) return j;
            }
            const leftMs = deadline - Date.now();
            if (leftMs < 1200) return null;
            return timedRequest("ipwho.is-direct", "GET", {
                url: `https://ipwho.is/${encodedIp}`,
                node: "DIRECT",
                timeout: Math.min(2800, leftMs),
                headers: { "User-Agent": IPPURE_UA, Accept: "application/json" },
            }, telemetry).then((r2) => {
                if (!r2.ok) return null;
                const j2 = safeJson(r2.body);
                return j2 && j2.success === true && normalizeIP(j2.ip) === ip ? j2 : null;
            });
        }),

        ip2location: timedRequest("IP2Location", "GET", {
            url: `https://www.ip2location.io/${encodedIp}`,
            timeout: rem(isQuick ? 4800 : 5800, 1800),
            headers: { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/126.0.0.0", Accept: "text/html,application/xhtml+xml" },
        }, telemetry).then((r) => {
            const parsed = r.ok ? parseIp2LocationHtml(r.body, ip) : null;
            if (parsed) return parsed;
            const leftMs = deadline - Date.now();
            if (leftMs < 1100 || r.status === 429) return null;
            return timedRequest("IP2Location-direct", "GET", {
                url: `https://www.ip2location.io/${encodedIp}`,
                node: "DIRECT",
                timeout: Math.min(2400, leftMs),
                headers: { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/126.0.0.0", Accept: "text/html,application/xhtml+xml" },
            }, telemetry).then((r2) => (r2.ok ? parseIp2LocationHtml(r2.body, ip) : null));
        }),

        scamalytics: timedRequest("Scamalytics", "GET", {
            url: `https://scamalytics.com/ip/${encodedIp}`,
            timeout: rem(isQuick ? 4800 : 5800, 1800),
            headers: { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/126.0.0.0", Accept: "text/html,application/xhtml+xml" },
        }, telemetry).then((r) => {
            const parsed = r.ok ? parseScamalyticsHtml(r.body, ip) : null;
            if (parsed) return parsed;
            const leftMs = deadline - Date.now();
            if (leftMs < 1100 || r.status === 429) return null;
            return timedRequest("Scamalytics-direct", "GET", {
                url: `https://scamalytics.com/ip/${encodedIp}`,
                node: "DIRECT",
                timeout: Math.min(2400, leftMs),
                headers: { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/126.0.0.0", Accept: "text/html,application/xhtml+xml" },
            }, telemetry).then((r2) => (r2.ok ? parseScamalyticsHtml(r2.body, ip) : null));
        }),

        rdap: timedRequest("RIPEstat-RIR", "GET", {
            url: `https://stat.ripe.net/data/rir-stats-country/data.json?resource=${encodedIp}`,
            timeout: rem(4600, 1600),
            headers: { "User-Agent": IPPURE_UA, Accept: "application/json" },
        }, telemetry).then((r) => {
            const parsed = r.ok ? parseRipeRir(safeJson(r.body)) : null;
            if (parsed && parsed.country) return parsed;
            const leftMs = deadline - Date.now();
            if (leftMs < 1300) return parsed;
            return timedRequest("RIPEstat-direct", "GET", {
                url: `https://stat.ripe.net/data/rir-stats-country/data.json?resource=${encodedIp}`,
                node: "DIRECT",
                timeout: Math.min(3200, leftMs),
                headers: { "User-Agent": IPPURE_UA, Accept: "application/json" },
            }, telemetry).then((r2) => {
                const parsed2 = r2.ok ? parseRipeRir(safeJson(r2.body)) : null;
                if (parsed2 && parsed2.country) return parsed2;
                const left2 = deadline - Date.now();
                if (left2 < 1400) return parsed2 || parsed;
                return timedRequest("RDAP", "GET", {
                    url: `https://rdap.org/ip/${encodedIp}`,
                    timeout: Math.min(3400, left2),
                    headers: { "User-Agent": IPPURE_UA, Accept: "application/rdap+json, application/json" },
                }, telemetry).then((r3) => (r3.ok ? (parseRdap(safeJson(r3.body)) || parsed2 || parsed) : (parsed2 || parsed)));
            });
        }),

        ptr: timedRequest("DoH-PTR", "GET", {
            url: `https://dns.alidns.com/resolve?name=${encodeURIComponent(`${revIp}.in-addr.arpa`)}&type=PTR`,
            node: "DIRECT",
            timeout: rem(3400, 1200),
            headers: { Accept: "application/dns-json", "User-Agent": IPPURE_UA },
        }, telemetry).then((r) => {
            if (r.ok) return parseDohPtr(safeJson(r.body));
            const leftMs = deadline - Date.now();
            if (leftMs < 1000) return null;
            return timedRequest("DoH-PTR-alt", "GET", {
                url: `https://223.6.6.6/resolve?name=${encodeURIComponent(`${revIp}.in-addr.arpa`)}&type=PTR`,
                node: "DIRECT",
                timeout: Math.min(2400, leftMs),
                headers: { Accept: "application/dns-json", "User-Agent": IPPURE_UA },
            }, telemetry).then((r2) => (r2.ok ? parseDohPtr(safeJson(r2.body)) : null));
        }),

        sfs: timedRequest("StopForumSpam", "GET", {
            url: `https://api.stopforumspam.org/api?ip=${encodedIp}&json`,
            timeout: rem(isQuick ? 4400 : 5000, 1500),
            headers: { "User-Agent": IPPURE_UA, Accept: "application/json" },
        }, telemetry).then((r) => {
            if (r.ok) {
                const j = safeJson(r.body);
                if (j && j.success === 1 && j.ip) return j.ip;
            }
            const leftMs = deadline - Date.now();
            if (leftMs < 1200) return null;
            return timedRequest("StopForumSpam-direct", "GET", {
                url: `https://api.stopforumspam.org/api?ip=${encodedIp}&json`,
                node: "DIRECT",
                timeout: Math.min(2600, leftMs),
                headers: { "User-Agent": IPPURE_UA, Accept: "application/json" },
            }, telemetry).then((r2) => {
                if (!r2.ok) return null;
                const j2 = safeJson(r2.body);
                return j2 && j2.success === 1 && j2.ip ? j2.ip : null;
            });
        }),

        dnsbl: Promise.all(DNSBL_ZONES.map((entry) =>
            timedRequest(`DNSBL:${entry.label}`, "GET", {
                url: `https://dns.alidns.com/resolve?name=${encodeURIComponent(`${revIp}.${entry.zone}`)}&type=A`,
                node: "DIRECT",
                timeout: rem(3400, 1200),
                headers: { Accept: "application/dns-json", "User-Agent": IPPURE_UA },
            }, telemetry).then((r) => {
                const primary = parseDnsblResult(entry, r);
                if (primary.checked) return primary;
                const leftMs = deadline - Date.now();
                if (leftMs < 1100) return primary;
                return timedRequest(`DNSBL:${entry.label}-alt`, "GET", {
                    url: `https://doh.pub/resolve?name=${encodeURIComponent(`${revIp}.${entry.zone}`)}&type=A`,
                    node: "DIRECT",
                    timeout: Math.min(2400, leftMs),
                    headers: { Accept: "application/dns-json", "User-Agent": IPPURE_UA },
                }, telemetry).then((r2) => {
                    const backup = parseDnsblResult(entry, r2);
                    return backup.checked ? backup : primary;
                });
            })
        )),

        entrance: entryIpPromise.then((entryIp) => {
            if (!entryIp || entryIp === ip) {
                return { ip: entryIp || "", geo: null };
            }
            return timedRequest("Entry-Geo", "GET", {
                url: `http://ip-api.com/json/${encodeURIComponent(entryIp)}?fields=status,countryCode,country,regionName,city,isp,org,as,query&lang=zh-CN`,
                timeout: rem(3800, 1200),
                headers: { "User-Agent": IPPURE_UA, Accept: "application/json" },
            }, telemetry).then((r) => {
                if (!r.ok) return { ip: entryIp, geo: null };
                const j = safeJson(r.body);
                return { ip: entryIp, geo: j && j.status === "success" ? j : null };
            });
        }),
    };

    const p2Keys = Object.keys(phase2Map);
    const p2BarrierMs = Math.max(1400, Math.min(hardBudget, deadline - Date.now()));
    const allPromises = [
        cfTracePromise,
        ippurePromise,
        ipifyPromise,
        identPromise,
        awsPromise,
        ipv6Promise,
        ...p2Keys.map((k) => phase2Map[k]),
    ];
    const allDefaults = [
        { ok: false, error: "超时" },
        { ok: false, error: "超时" },
        { ok: false, error: "超时" },
        { ok: false, error: "超时" },
        { ok: false, error: "超时" },
        { ok: false, ip: "" },
        ...p2Keys.map((k) => (k === "dnsbl" ? DNSBL_ZONES.map((entry) => ({ zone: entry.zone, label: entry.label, checked: false, listed: false, code: "", error: "超时" })) : null)),
    ];
    // IPPure (index 1) is NOT optional so it is never cut off prematurely; secondary Phase 1 & slow RIR/entry remain optional
    const p1Count = 6;
    const optionalIndices = new Set([
        0, 2, 3, 4, 5,
        p1Count + p2Keys.indexOf("rdap"),
        p1Count + p2Keys.indexOf("entrance"),
    ]);
    const [cfTrace, ippureRes, ipifyRes, identRes, awsRes, ipv6Res, ...p2Values] = await settleWithinWindow(allPromises, allDefaults, p2BarrierMs, optionalIndices, 450);

    const raw = { loonLocal };
    p2Keys.forEach((k, idx) => { raw[k] = p2Values[idx]; });

    const observations = [];
    if (ippureRes.ok) observations.push({ source: "IPPure", channel: "cf", ip: ippureRes.ip, detail: ippureRes.data && ippureRes.data.countryCode ? ippureRes.data.countryCode : "" });
    if (cfTrace.ok) observations.push({ source: "Cloudflare Trace", channel: "cf", ip: cfTrace.ip, detail: [cfTrace.loc, cfTrace.colo].filter(Boolean).join(" · ") });
    if (ipifyRes.ok) observations.push({ source: "ipify", channel: "non_cf", ip: ipifyRes.ip, detail: "" });
    if (identRes.ok) observations.push({ source: "ident.me", channel: "non_cf", ip: identRes.ip, detail: "" });
    if (awsRes.ok) observations.push({ source: "AWS checkip", channel: "non_cf", ip: awsRes.ip, detail: "" });

    const ippureSplit = !!(ippureRes.ok && ippureRes.ip !== ip);
    raw.ippure = ippureRes.ok
        ? Object.assign({}, ippureRes.data, { _egressMismatch: ippureSplit })
        : null;
    raw.cfTrace = cfTrace.ok ? cfTrace : null;

    const egress = buildEgress(observations, ip, ipv6Res.ok ? ipv6Res.ip : "", cfTrace.ok ? cfTrace : null);
    const ptrInfo = analyzePtr(raw.ptr || (raw.ipapi && raw.ipapi.reverse) || "");
    const identity = buildIdentity(ip, raw, ptrInfo);
    const entrance = buildEntrance(nodeInfo, raw.entrance, ip, identity.countryCode);
    const types = buildTypes(raw, ptrInfo, identity);
    const scores = buildRiskScores(raw);
    const factors = buildRiskFactors(raw, types.verdict.kind);
    const dnsbl = buildDnsblSummary(raw.dnsbl || [], raw.sfs, ptrInfo, raw.rdap);
    const audit = buildAudit(raw, telemetry, phase1Ms, Date.now() - tStart);
    const verdict = computeForensicVerdict(identity, types, scores, factors, dnsbl, egress, audit, raw);

    return {
        version: VERSION,
        algoVersion: ALGO_VERSION,
        node,
        ip,
        ipv6: ipv6Res.ok ? ipv6Res.ip : "",
        collectedAt: Date.now(),
        timing: {
            phase1Ms,
            totalMs: Date.now() - tStart,
        },
        identity,
        entrance,
        nature: types.verdict,
        types: types.rows,
        scores,
        factors,
        dnsbl,
        egress,
        verdict,
        audit,
    };
}

// ============================================================================
// Forensic Consensus & Classification Models
// ============================================================================

function buildIdentity(ip, raw, ptrInfo) {
    const ippureSame = raw.ippure && !raw.ippure._egressMismatch ? raw.ippure : null;
    const cfTraceSame = raw.cfTrace && raw.cfTrace.ip === ip ? raw.cfTrace : null;
    const countryVotes = [];
    const addVote = (source, code, weight) => {
        const c = cleanCountry(code);
        if (c) countryVotes.push({ source, code: c, weight });
    };

    addVote("IPPure", ippureSame && ippureSame.countryCode, 2.4);
    addVote("IPinfo", raw.ipinfo && raw.ipinfo.country, 2.2);
    addVote("proxycheck", raw.proxycheck && raw.proxycheck.isocode, 1.6);
    addVote("ip-api", raw.ipapi && raw.ipapi.countryCode, 1.6);
    addVote("ipwho.is", raw.ipwhois && raw.ipwhois.country_code, 1.4);
    addVote("IP2Location", raw.ip2location && raw.ip2location.country_code, 1.1);
    addVote("Scamalytics", raw.scamalytics && raw.scamalytics.countryCode, 1.0);
    addVote("CF Trace", cfTraceSame && cfTraceSame.loc, 1.6);
    addVote("Loon GeoIP", raw.loonLocal && raw.loonLocal.countryCode, 1.0);

    const voteTotals = {};
    const voteCounts = {};
    countryVotes.forEach((v) => {
        voteTotals[v.code] = (voteTotals[v.code] || 0) + v.weight;
        voteCounts[v.code] = (voteCounts[v.code] || 0) + 1;
    });
    const sortedCodes = Object.keys(voteTotals).sort((a, b) => voteTotals[b] - voteTotals[a]);
    const countryCode = sortedCodes[0] || "";
    const matchedVotes = countryCode ? (voteCounts[countryCode] || 0) : 0;
    const divergedSources = countryVotes.filter((v) => v.code !== countryCode);

    const rdapCountry = cleanCountry(raw.rdap && raw.rdap.country);
    const abuseCountry = cleanCountry(raw.ipinfo && raw.ipinfo.abuse && raw.ipinfo.abuse.country);
    const registeredCode = rdapCountry || abuseCountry || "";
    const registeredSource = rdapCountry ? "RDAP RIR" : (abuseCountry ? "IPinfo Abuse" : "");

    const asn = firstNonEmpty([
        cleanASN(raw.ipinfo && raw.ipinfo.asn && raw.ipinfo.asn.asn),
        cleanASN(ippureSame && ippureSame.asn),
        cleanASN(raw.proxycheck && raw.proxycheck.asn),
        cleanASN(raw.ip2location && (raw.ip2location.asn || (raw.ip2location.as_info && raw.ip2location.as_info.as_number))),
        cleanASN(raw.ipapi && raw.ipapi.as),
        cleanASN(raw.ipwhois && raw.ipwhois.connection && raw.ipwhois.connection.asn),
        cleanASN(raw.loonLocal && raw.loonLocal.asn),
    ]);

    const org = firstNonEmpty([
        cleanStr(raw.ipinfo && raw.ipinfo.asn && raw.ipinfo.asn.name),
        cleanStr(ippureSame && ippureSame.asOrganization),
        cleanStr(raw.proxycheck && raw.proxycheck.provider),
        cleanStr(raw.ip2location && raw.ip2location.as),
        cleanStr(raw.ipwhois && raw.ipwhois.connection && raw.ipwhois.connection.org),
        cleanStr(raw.ipapi && raw.ipapi.org),
        cleanStr(raw.loonLocal && raw.loonLocal.org),
    ]);

    const isp = firstNonEmpty([
        cleanStr(raw.ipwhois && raw.ipwhois.connection && raw.ipwhois.connection.isp),
        cleanStr(raw.ipapi && raw.ipapi.isp),
        cleanStr(raw.proxycheck && raw.proxycheck.organisation),
        cleanStr(raw.ip2location && raw.ip2location.isp),
        org,
    ]);

    const route = firstNonEmpty([
        cleanStr(raw.ipinfo && raw.ipinfo.asn && raw.ipinfo.asn.route),
        cleanStr(raw.ip2location && raw.ip2location.as_info && raw.ip2location.as_info.as_cidr),
        cleanStr(raw.proxycheck && raw.proxycheck.range),
        cleanStr(raw.rdap && raw.rdap.cidr),
    ]);

    const city = firstNonEmpty([
        cleanStr(ippureSame && ippureSame.city),
        cleanStr(raw.ipinfo && raw.ipinfo.city),
        cleanStr(raw.ipapi && raw.ipapi.city),
        cleanStr(raw.ipwhois && raw.ipwhois.city),
        cleanStr(raw.proxycheck && raw.proxycheck.city),
    ]);

    const region = firstNonEmpty([
        cleanStr(ippureSame && ippureSame.region),
        cleanStr(raw.ipinfo && raw.ipinfo.region),
        cleanStr(raw.ipapi && raw.ipapi.regionName),
        cleanStr(raw.ipwhois && raw.ipwhois.region),
        cleanStr(raw.proxycheck && raw.proxycheck.region),
    ]);

    const timezone = firstNonEmpty([
        cleanStr(ippureSame && ippureSame.timezone),
        cleanStr(raw.ipinfo && raw.ipinfo.timezone),
        cleanStr(raw.ipapi && raw.ipapi.timezone),
        cleanStr(raw.ipwhois && raw.ipwhois.timezone && raw.ipwhois.timezone.id),
        cleanStr(raw.proxycheck && raw.proxycheck.timezone),
    ]);

    let lat = null;
    let lon = null;
    if (ippureSame && numOrNull(ippureSame.latitude) !== null && numOrNull(ippureSame.longitude) !== null) {
        lat = numOrNull(ippureSame.latitude);
        lon = numOrNull(ippureSame.longitude);
    }
    if (lat === null && raw.ipinfo && typeof raw.ipinfo.loc === "string" && raw.ipinfo.loc.includes(",")) {
        const parts = raw.ipinfo.loc.split(",");
        lat = numOrNull(parts[0]);
        lon = numOrNull(parts[1]);
    }
    if (lat === null && raw.ipapi) {
        lat = numOrNull(raw.ipapi.lat);
        lon = numOrNull(raw.ipapi.lon);
    }
    if (lat === null && raw.ipwhois) {
        lat = numOrNull(raw.ipwhois.latitude);
        lon = numOrNull(raw.ipwhois.longitude);
    }

    const anycastVendor = ANYCAST_CDN_ASNS[asn] || "";
    const broadcastSignals = [];
    if (ippureSame && ippureSame.isBroadcast === true) broadcastSignals.push("IPPure 标记广播");
    if (registeredCode && countryCode && registeredCode !== countryCode) {
        broadcastSignals.push(`注册地 ${registeredCode} ≠ 使用地 ${countryCode}`);
    }

    let nativeStatus = "unknown";
    let nativeLabel = "归属待确认";
    if (anycastVendor) {
        nativeStatus = "anycast";
        nativeLabel = `Anycast / CDN 出口 (${anycastVendor})`;
    } else if (broadcastSignals.length > 0) {
        nativeStatus = "broadcast";
        nativeLabel = "广播 IP (Broadcast)";
    } else if (ippureSame && ippureSame.isBroadcast === false && registeredCode && countryCode && registeredCode === countryCode) {
        nativeStatus = "native";
        nativeLabel = "原生 IP (Native · IPPure & RIR 一致)";
    } else if (ippureSame && ippureSame.isBroadcast === false) {
        nativeStatus = "native";
        nativeLabel = "原生 IP (Native · IPPure)";
    } else if (registeredCode && countryCode && registeredCode === countryCode) {
        nativeStatus = "native";
        nativeLabel = "原生 IP (Native · RIR 一致)";
    }

    const locationParts = uniqueStrings([
        countryCode ? `${flagEmoji(countryCode)} ${countryCode}` : "",
        region && region !== city ? region : "",
        city,
    ]);

    return {
        countryCode,
        registeredCode,
        registeredSource,
        locationLabel: locationParts.join(" · ") || "未知",
        countryConsensus: {
            matched: matchedVotes,
            total: countryVotes.length,
            diverged: divergedSources,
        },
        asn: asn || "未知",
        org: org || "未知",
        isp: isp || "未知",
        route: route || "未知",
        timezone: timezone || "未知",
        lat,
        lon,
        ptr: ptrInfo.hostname,
        ptrClass: ptrInfo,
        anycastVendor,
        nativeStatus,
        nativeLabel,
        broadcastSignals,
        rdapName: cleanStr(raw.rdap && raw.rdap.name),
        rdapRange: cleanStr(raw.rdap && raw.rdap.range),
        cfColo: cleanStr(cfTraceSame && cfTraceSame.colo),
    };
}

function buildTypes(raw, ptrInfo, identity) {
    const ippureSame = raw.ippure && !raw.ippure._egressMismatch ? raw.ippure : null;
    const rows = [];

    if (ippureSame) {
        const u = ippureSame.isResidential === true ? "住宅/家宽 (residential)" : "机房/商用 (hosting)";
        rows.push({ source: "IPPure", usage: u, company: "", note: ippureSame.isBroadcast ? "广播段" : "原生段" });
    }
    const ipinfoHasType = !!(raw.ipinfo && !raw.ipinfo._basicFallback && (
        (raw.ipinfo.asn && raw.ipinfo.asn.type)
        || (raw.ipinfo.company && raw.ipinfo.company.type)
        || (raw.ipinfo.privacy && typeof raw.ipinfo.privacy.hosting === "boolean")
        || typeof raw.ipinfo.is_hosting === "boolean"
        || typeof raw.ipinfo.is_mobile === "boolean"
    ));
    if (ipinfoHasType) {
        const isHost = !!(raw.ipinfo.is_hosting || (raw.ipinfo.privacy && raw.ipinfo.privacy.hosting));
        rows.push({
            source: "IPinfo",
            usage: normType(raw.ipinfo.asn && raw.ipinfo.asn.type),
            company: normType(raw.ipinfo.company && raw.ipinfo.company.type),
            note: isHost ? "hosting=true" : (raw.ipinfo.is_mobile ? "mobile=true" : ""),
        });
    }
    if (raw.ip2location) {
        const px = raw.ip2location.proxy || {};
        const notes = [];
        if (px.is_residential_proxy) notes.push("住宅代理");
        if (px.provider && px.provider !== "-") notes.push(px.provider);
        else if (raw.ip2location.net_speed) notes.push(`速率:${raw.ip2location.net_speed}`);
        rows.push({
            source: "IP2Location",
            usage: normType(raw.ip2location.usage_type),
            company: normType(raw.ip2location.as_info && raw.ip2location.as_info.as_usage_type),
            note: notes.join(" · "),
        });
    }
    if (raw.proxycheck) {
        const subDev = raw.proxycheck.devices && numOrNull(raw.proxycheck.devices.subnet);
        const isPx = raw.proxycheck.proxy === true || raw.proxycheck.proxy === "yes";
        rows.push({
            source: "proxycheck v3",
            usage: normType(raw.proxycheck.type),
            company: isPx ? "代理 (proxy)" : (raw.proxycheck.hosting ? "机房 (hosting)" : "非代理"),
            note: subDev !== null ? `同段活跃设备 ${subDev}` : "",
        });
    }
    if (raw.ipapi && (raw.ipapi.mobile || raw.ipapi.hosting || raw.ipapi.proxy)) {
        const u = raw.ipapi.mobile ? "移动网络 (mobile)" : raw.ipapi.hosting ? "机房 (hosting)" : "常规/未标机房";
        rows.push({ source: "ip-api", usage: u, company: "", note: raw.ipapi.proxy ? "proxy=true" : "" });
    }
    if (raw.scamalytics && raw.scamalytics.flags && (typeof raw.scamalytics.flags.datacenter === "boolean" || raw.scamalytics.flags.residentialProxy === true)) {
        const u = raw.scamalytics.flags.datacenter ? "机房/服务器 (Server)" : "非服务器";
        rows.push({ source: "Scamalytics", usage: u, company: "", note: raw.scamalytics.flags.residentialProxy ? "标记住宅代理" : "" });
    }
    if (ptrInfo.hostname) {
        rows.push({ source: "PTR 反解", usage: ptrInfo.label, company: "", note: ptrInfo.hostname });
    }

    let resScore = 0;
    let dchScore = 0;
    let mobScore = 0;
    let cdnScore = 0;
    let bizScore = 0;
    let signals = 0;

    if (identity.anycastVendor) { cdnScore += 4.0; dchScore += 1.5; signals += 1; }
    if (ippureSame) {
        if (ippureSame.isResidential === true) resScore += 3.0;
        else dchScore += 2.8;
        signals += 1;
    }
    if (ipinfoHasType) {
        const at = lower(raw.ipinfo.asn && raw.ipinfo.asn.type);
        const ct = lower(raw.ipinfo.company && raw.ipinfo.company.type);
        const host = !!(raw.ipinfo.is_hosting || (raw.ipinfo.privacy && raw.ipinfo.privacy.hosting));
        const mob = !!raw.ipinfo.is_mobile;
        if (mob) mobScore += 2.4;
        else if (host || at === "hosting" || ct === "hosting") dchScore += 2.6;
        else if (at === "isp" && (ct === "isp" || !ct)) resScore += 2.6;
        else if (at === "business" || ct === "business") bizScore += 1.8;
        signals += 1;
    }
    if (raw.ip2location) {
        const u1 = upper(raw.ip2location.usage_type);
        const u2 = upper(raw.ip2location.as_info && raw.ip2location.as_info.as_usage_type);
        const px = raw.ip2location.proxy || {};
        const combined = `${u1}/${u2}`;
        if (combined.includes("CDN")) cdnScore += 2.4;
        if (combined.includes("DCH") || px.is_data_center) dchScore += 2.6;
        if (combined.includes("MOB")) mobScore += 2.2;
        if (combined.includes("ISP") && !combined.includes("DCH") && !combined.includes("CDN") && !px.is_data_center) resScore += 2.2;
        if (combined.includes("COM") || combined.includes("ORG")) bizScore += 1.4;
        signals += 1;
    }
    if (raw.proxycheck) {
        const pt = lower(raw.proxycheck.type);
        if (pt.includes("wireless") || pt.includes("mobile")) { mobScore += 2.2; signals += 1; }
        else if (raw.proxycheck.hosting === true || pt.includes("hosting") || pt.includes("vpn") || pt.includes("datacenter")) { dchScore += 2.4; signals += 1; }
        else if (pt.includes("residential")) { resScore += 2.2; signals += 1; }
        else if (pt.includes("business")) { bizScore += 1.6; signals += 1; }
    }
    if (raw.ipapi) {
        // Never award residential points solely from hosting===false (ip-api misses many hosting ASNs)
        if (raw.ipapi.mobile) { mobScore += 1.6; signals += 1; }
        else if (raw.ipapi.hosting) { dchScore += 1.8; signals += 1; }
    }
    if (raw.scamalytics && raw.scamalytics.flags && raw.scamalytics.flags.datacenter === true) {
        dchScore += 1.8;
        signals += 1;
    }
    if (ptrInfo.kind === "residential") { resScore += 1.5; signals += 1; }
    else if (ptrInfo.kind === "hosting") { dchScore += 1.5; signals += 1; }
    else if (ptrInfo.kind === "cdn") { cdnScore += 1.5; signals += 1; }

    let kind = "unknown";
    let label = "类型待确认";
    let detail = "";
    if (cdnScore >= 3.0) {
        kind = "cdn";
        label = `CDN / Anycast 边缘 (${identity.anycastVendor || "中继"})`;
        detail = "高共享度边缘出口，风控易触发人机校验";
    } else if (mobScore >= 2.5 && mobScore >= resScore && mobScore >= dchScore) {
        kind = "mobile";
        label = "移动蜂窝网络 (Mobile ISP)";
        detail = "运营商蜂窝出口，风控容忍度高";
    } else if (resScore >= 4.5 && dchScore <= 1.8) {
        kind = "residential";
        label = "真住宅家宽 (Residential ISP)";
        detail = `多库强一致 (${signals} 路信号)，适合高风控服务`;
    } else if (resScore >= 2.2 && dchScore >= 2.2) {
        kind = "dual_isp";
        label = "疑似双 ISP / 伪家宽 (Hybrid)";
        detail = "部分库标 ISP、部分库标机房，以目标站点实测为准";
    } else if (dchScore >= 2.4) {
        kind = "datacenter";
        label = "机房托管 IP (Datacenter)";
        detail = "明确数据中心属性，不建议当作纯家宽使用";
    } else if (bizScore >= 1.8) {
        kind = "business";
        label = "商用专线 / 企业宽带 (Business)";
        detail = "企业级网络出口，纯净度通常优于普通机房";
    } else if (resScore > 0) {
        kind = "residential";
        label = "偏住宅 / 宽带 (ISP)";
        detail = "可用信号偏住宅，但交叉库数量有限";
    }

    return {
        verdict: { kind, label, detail, signals },
        rows,
    };
}

function ippureLevelFromScore(sc) {
    // Official ippure.com 6-tier scale: [0,15,25,40,50,70,100]
    return levelFromBands(sc, [
        [71, "极度风险", 4],
        [51, "中度风险", 3],
        [41, "轻度风险", 2],
        [26, "中性", 1],
        [16, "纯净", 0],
        [0, "极度纯净", 0],
    ]);
}

function buildRiskScores(raw) {
    const list = [];

    if (raw.ippure && numOrNull(raw.ippure.fraudScore) !== null) {
        const sc = numOrNull(raw.ippure.fraudScore);
        const attr = [
            raw.ippure.isResidential === true ? "住宅" : "机房",
            raw.ippure.isBroadcast === true ? "广播" : "原生",
        ].join("·");
        list.push({
            name: raw.ippure._egressMismatch ? "IPPure (分流出口)" : "IPPure",
            available: true,
            score: sc,
            weight: raw.ippure._egressMismatch ? 0 : 0.50,
            level: ippureLevelFromScore(sc),
            detail: raw.ippure._egressMismatch ? `${sc} · 出口 ${raw.ippure.ip}` : `${sc} / 100 · ${attr}`,
        });
    } else {
        list.push(missingScore("IPPure"));
    }

    if (raw.ip2location && numOrNull(raw.ip2location.fraud_score) !== null) {
        const sc = numOrNull(raw.ip2location.fraud_score);
        const px = raw.ip2location.proxy || {};
        const tags = [];
        if (px.is_residential_proxy) tags.push("住宅代理");
        else if (px.proxy_type && px.proxy_type !== "-") tags.push(px.proxy_type);
        if (px.provider && px.provider !== "-") tags.push(px.provider);
        list.push({
            name: "IP2Location",
            available: true,
            score: sc,
            weight: 0.20,
            level: levelFromBands(sc, [[66, "高风险", 3], [33, "中风险", 2], [0, "低风险", 0]]),
            detail: `${sc} / 100${tags.length ? ` · ${tags.join(" ")}` : ""}`,
        });
    } else {
        list.push(missingScore("IP2Location"));
    }

    if (raw.proxycheck && numOrNull(raw.proxycheck.risk) !== null) {
        const sc = numOrNull(raw.proxycheck.risk);
        const tags = [];
        if (raw.proxycheck.compromised) tags.push("受控");
        if (raw.proxycheck.vpn) tags.push("VPN");
        else if (raw.proxycheck.proxy === true || raw.proxycheck.proxy === "yes") tags.push("Proxy");
        else if (raw.proxycheck.hosting) tags.push("Hosting");
        list.push({
            name: "proxycheck",
            available: true,
            score: sc,
            weight: 0.20,
            level: levelFromBands(sc, [[66, "高风险", 3], [33, "中风险", 2], [0, "低风险", 0]]),
            detail: `${sc} / 100${tags.length ? ` · ${tags.join("/")}` : ""}`,
        });
    } else {
        list.push(missingScore("proxycheck"));
    }

    if (raw.scamalytics && numOrNull(raw.scamalytics.score) !== null) {
        const sc = numOrNull(raw.scamalytics.score);
        const f = raw.scamalytics.flags || {};
        const tags = [];
        if (raw.scamalytics.isBlacklisted) tags.push("外部黑名单");
        if (f.residentialProxy) tags.push("住宅代理");
        else if (f.vpn) tags.push("匿名VPN");
        list.push({
            name: "Scamalytics",
            available: true,
            score: sc,
            weight: 0.10,
            level: levelFromBands(sc, [[75, "极高风险", 4], [50, "高风险", 3], [20, "中风险", 2], [0, "低风险", 0]]),
            detail: `${sc} / 100${tags.length ? ` · ${tags.join(" / ")}` : ""}`,
        });
    } else {
        list.push(missingScore("Scamalytics"));
    }

    return list;
}

function buildRiskFactors(raw, natureKind) {
    const sources = [];
    const pushSource = (name, country, checks) => {
        const cleaned = {};
        let count = 0;
        Object.keys(checks).forEach((k) => {
            const val = boolOrNull(checks[k]);
            if (val !== null) {
                cleaned[k] = val;
                count += 1;
            }
        });
        if (count > 0) sources.push({ name, country: cleanCountry(country), checks: cleaned });
    };

    if (raw.ipinfo && raw.ipinfo.privacy) {
        const p = raw.ipinfo.privacy;
        pushSource("IPinfo", raw.ipinfo.country, {
            VPN: p.vpn,
            代理: p.proxy,
            Tor: p.tor,
            中继: p.relay,
            机房: p.hosting,
        });
    }

    if (raw.ip2location) {
        const p = raw.ip2location.proxy || {};
        const usage = upper(`${raw.ip2location.usage_type || ""} ${(raw.ip2location.as_info && raw.ip2location.as_info.as_usage_type) || ""}`);
        pushSource("IP2Location", raw.ip2location.country_code, {
            代理: anyTrue([raw.ip2location.is_proxy, p.is_public_proxy, p.is_web_proxy, p.is_residential_proxy, p.is_consumer_privacy_network]),
            VPN: p.is_vpn,
            Tor: p.is_tor,
            机房: anyTrue([p.is_data_center, /\b(DCH|CDN)\b/.test(usage)]),
            滥用: p.is_spammer,
            机器人: anyTrue([p.is_web_crawler, p.is_ai_crawler, p.is_scanner, p.is_botnet]),
        });
    }

    if (raw.scamalytics && raw.scamalytics.flags) {
        const f = raw.scamalytics.flags;
        pushSource("Scamalytics", raw.scamalytics.countryCode, {
            VPN: f.vpn,
            代理: anyTrue([f.publicProxy, f.webProxy, f.residentialProxy]),
            Tor: f.tor,
            机房: f.datacenter,
            中继: f.appleRelay,
            黑名单: anyTrue([raw.scamalytics.isBlacklisted, f.firehol, f.ip2proxyLite]),
            机器人: f.robot,
        });
    }

    if (raw.proxycheck) {
        const isProxy = raw.proxycheck.proxy === true || raw.proxycheck.proxy === "yes" || raw.proxycheck.anonymous === true;
        const pt = lower(raw.proxycheck.type);
        pushSource("proxycheck", raw.proxycheck.isocode, {
            代理: isProxy,
            VPN: raw.proxycheck.vpn === true || pt.includes("vpn"),
            Tor: raw.proxycheck.tor === true,
            机房: raw.proxycheck.hosting === true || pt.includes("hosting") || pt.includes("datacenter"),
            滥用: anyTrue([raw.proxycheck.compromised, raw.proxycheck.scraper]),
        });
    }

    if (raw.ipapi) {
        pushSource("ip-api", raw.ipapi.countryCode, {
            代理: raw.ipapi.proxy,
            机房: raw.ipapi.hosting,
        });
    }

    if (raw.sfs) {
        pushSource("StopForumSpam", raw.sfs.country, {
            滥用: Number(raw.sfs.appears || 0) > 0,
        });
    }

    const dimensions = ["VPN", "代理", "Tor", "中继", "机房", "滥用", "黑名单", "机器人"];
    const summary = dimensions.map((dim) => {
        const hitSources = [];
        let total = 0;
        sources.forEach((s) => {
            if (typeof s.checks[dim] === "boolean") {
                total += 1;
                if (s.checks[dim]) hitSources.push(s.name);
            }
        });
        const hit = hitSources.length;
        const status = hit === 0
            ? "clean"
            : (hit >= 2 || (hit === 1 && total === 1))
                ? "confirmed"
                : "suspected";
        const verdictLabel = status === "clean"
            ? "未发现"
            : status === "confirmed"
                ? (hit >= 2 ? "多家标记" : "已标记")
                : "个别库标记";
        return { dim, hit, total, status, hitSources, verdictLabel };
    }).filter((d) => d.total > 0);

    const collectGroup = (dims) => {
        const hitNames = [];
        const checkedNames = [];
        sources.forEach((s) => {
            let hasAny = false;
            let hitAny = false;
            dims.forEach((d) => {
                if (typeof s.checks[d] === "boolean") {
                    hasAny = true;
                    if (s.checks[d]) hitAny = true;
                }
            });
            if (hasAny) {
                checkedNames.push(s.name);
                if (hitAny) hitNames.push(s.name);
            }
        });
        return { hit: hitNames.length, total: checkedNames.length, hitSources: hitNames };
    };

    const vpGroup = collectGroup(["VPN", "代理"]);
    const vpnOnly = collectGroup(["VPN"]);
    const proxyOnly = collectGroup(["代理"]);
    const relayOnly = collectGroup(["中继"]);
    const dcGroup = collectGroup(["机房"]);
    const abuseGroup = collectGroup(["滥用", "机器人", "黑名单"]);
    const botOnly = collectGroup(["机器人"]);
    const blOnly = collectGroup(["黑名单"]);
    const torGroup = collectGroup(["Tor"]);

    const vpCat = (() => {
        if (vpGroup.hit >= 2 || (vpGroup.hit === 1 && vpGroup.total === 1)) {
            const text = vpnOnly.hit > 0 && proxyOnly.hit > 0
                ? "多家标记为代理/VPN"
                : vpnOnly.hit > 0
                    ? "明确 VPN 特征"
                    : "多家标记为代理";
            return { key: "vpn_proxy", name: "代理 / VPN", status: "confirmed", sev: "bad", label: text, hit: vpGroup.hit, total: vpGroup.total, hitSources: vpGroup.hitSources };
        }
        if (vpGroup.hit === 1) {
            const text = vpnOnly.hit > 0 ? "个别库标记 VPN" : "个别库标记代理";
            return { key: "vpn_proxy", name: "代理 / VPN", status: "suspected", sev: "warn", label: text, hit: vpGroup.hit, total: vpGroup.total, hitSources: vpGroup.hitSources };
        }
        if (relayOnly.hit > 0) {
            return { key: "vpn_proxy", name: "代理 / VPN", status: "clean", sev: "warn", label: "中继网络特征", hit: 0, total: Math.max(vpGroup.total, relayOnly.total), hitSources: relayOnly.hitSources };
        }
        if (vpGroup.total > 0) {
            return { key: "vpn_proxy", name: "代理 / VPN", status: "clean", sev: "ok", label: "未发现代理特征", hit: 0, total: vpGroup.total, hitSources: [] };
        }
        return { key: "vpn_proxy", name: "代理 / VPN", status: "unknown", sev: "muted", label: "暂未获取到数据", hit: 0, total: 0, hitSources: [] };
    })();

    const dcCat = (() => {
        if (natureKind === "cdn") {
            return { key: "datacenter", name: "机房属性", status: dcGroup.hit >= 2 ? "confirmed" : dcGroup.hit === 1 ? "suspected" : "clean", sev: "warn", label: "CDN 共享出口", hit: dcGroup.hit, total: dcGroup.total, hitSources: dcGroup.hitSources };
        }
        if (dcGroup.hit >= 2 || (dcGroup.hit === 1 && dcGroup.total === 1)) {
            return { key: "datacenter", name: "机房属性", status: "confirmed", sev: "warn", label: "机房托管 IP", hit: dcGroup.hit, total: dcGroup.total, hitSources: dcGroup.hitSources };
        }
        if (dcGroup.hit === 1) {
            return { key: "datacenter", name: "机房属性", status: "suspected", sev: "warn", label: "个别库标记机房", hit: dcGroup.hit, total: dcGroup.total, hitSources: dcGroup.hitSources };
        }
        if (dcGroup.total > 0) {
            return { key: "datacenter", name: "机房属性", status: "clean", sev: "ok", label: "非机房网络", hit: 0, total: dcGroup.total, hitSources: [] };
        }
        return { key: "datacenter", name: "机房属性", status: "unknown", sev: "muted", label: "暂未获取到数据", hit: 0, total: 0, hitSources: [] };
    })();

    const abuseCat = (() => {
        if (abuseGroup.hit >= 2) {
            const text = botOnly.hit > 0 ? "存在滥用与机器人标记" : "多家标记滥用记录";
            return { key: "abuse_rep", name: "滥用记录", status: "confirmed", sev: "bad", label: text, hit: abuseGroup.hit, total: abuseGroup.total, hitSources: abuseGroup.hitSources };
        }
        if (abuseGroup.hit === 1) {
            const text = botOnly.hit > 0
                ? "存在机器人流量标记"
                : blOnly.hit > 0
                    ? "外部黑名单有记录"
                    : "存在轻度滥用记录";
            return { key: "abuse_rep", name: "滥用记录", status: "suspected", sev: "warn", label: text, hit: abuseGroup.hit, total: abuseGroup.total, hitSources: abuseGroup.hitSources };
        }
        if (abuseGroup.total > 0) {
            return { key: "abuse_rep", name: "滥用记录", status: "clean", sev: "ok", label: "无滥用记录", hit: 0, total: abuseGroup.total, hitSources: [] };
        }
        return { key: "abuse_rep", name: "滥用记录", status: "unknown", sev: "muted", label: "暂未获取到数据", hit: 0, total: 0, hitSources: [] };
    })();

    const torCat = (() => {
        if (torGroup.hit >= 2 || (torGroup.hit === 1 && torGroup.total === 1)) {
            return { key: "tor", name: "Tor 出口", status: "confirmed", sev: "bad", label: "确认为 Tor 出口", hit: torGroup.hit, total: torGroup.total, hitSources: torGroup.hitSources };
        }
        if (torGroup.hit === 1) {
            return { key: "tor", name: "Tor 出口", status: "suspected", sev: "warn", label: "疑似 Tor 出口", hit: torGroup.hit, total: torGroup.total, hitSources: torGroup.hitSources };
        }
        if (torGroup.total > 0) {
            return { key: "tor", name: "Tor 出口", status: "clean", sev: "ok", label: "未发现 Tor 特征", hit: 0, total: torGroup.total, hitSources: [] };
        }
        return { key: "tor", name: "Tor 出口", status: "unknown", sev: "muted", label: "暂未获取到数据", hit: 0, total: 0, hitSources: [] };
    })();

    return {
        sources,
        summary,
        categories: [vpCat, dcCat, abuseCat, torCat],
    };
}

function buildDnsblSummary(dnsblList, sfs, ptrInfo, rdap) {
    const listed = dnsblList.filter((d) => d.listed === true);
    const checked = dnsblList.filter((d) => d.checked === true);
    const sfsAppears = sfs ? Number(sfs.appears || 0) : null;
    const sfsFreq = sfs ? Number(sfs.frequency || 0) : null;
    return {
        zones: dnsblList,
        listedCount: listed.length,
        checkedCount: checked.length,
        sfs: sfs ? { appears: sfsAppears, frequency: sfsFreq, lastSeen: cleanStr(sfs.lastseen) } : null,
        ptr: ptrInfo,
        rdap: rdap || null,
    };
}

function buildEgress(observations, primaryIp, ipv6, cfTrace) {
    const map = {};
    observations.forEach((o) => {
        if (!map[o.ip]) {
            const loc = loonLocalLookup(o.ip);
            map[o.ip] = {
                ip: o.ip,
                primary: o.ip === primaryIp,
                sources: [],
                channels: [],
                country: loc.countryCode,
                asn: loc.asn,
                org: loc.org,
            };
        }
        map[o.ip].sources.push(o.detail ? `${o.source} (${o.detail})` : o.source);
        if (o.channel && map[o.ip].channels.indexOf(o.channel) === -1) {
            map[o.ip].channels.push(o.channel);
        }
    });
    const groups = Object.keys(map).map((k) => map[k]).sort((a, b) => Number(b.primary) - Number(a.primary));
    const nonCfGroup = groups.find((g) => !g.primary && g.channels.indexOf("non_cf") !== -1) || groups.find((g) => !g.primary) || null;
    const nonCfAnycast = nonCfGroup && nonCfGroup.asn ? (ANYCAST_CDN_ASNS[nonCfGroup.asn] || "") : "";
    const primaryHasCf = !!(groups[0] && groups[0].channels.indexOf("cf") !== -1);
    const isCfWorkerDualEgress = !!(groups.length > 1 && primaryHasCf && nonCfGroup && (nonCfAnycast === "Cloudflare" || /^104\.28\./.test(nonCfGroup.ip)));
    return {
        primaryIp,
        ipv6,
        dualStack: !!ipv6,
        splitDetected: groups.length > 1,
        nonCfIp: nonCfGroup ? nonCfGroup.ip : "",
        nonCfCountry: nonCfGroup ? nonCfGroup.country : "",
        nonCfAsn: nonCfGroup ? nonCfGroup.asn : "",
        nonCfAnycast,
        isCfWorkerDualEgress,
        groups,
        cfEdge: cfTrace ? { loc: cfTrace.loc, colo: cfTrace.colo, warp: cfTrace.warp } : null,
    };
}

function buildEntrance(nodeInfo, rawEntrance, landingIp, landingCountry) {
    if (!nodeInfo || !cleanStr(nodeInfo.address)) return null;
    const address = cleanStr(nodeInfo.address);
    const ip = (rawEntrance && isIPv4(rawEntrance.ip)) ? rawEntrance.ip : (isIPv4(address) ? address : "");
    const geo = rawEntrance && rawEntrance.geo ? rawEntrance.geo : null;
    const protoParts = [];
    if (nodeInfo.type) protoParts.push(cleanStr(nodeInfo.type).toUpperCase());
    if (nodeInfo.port) protoParts.push(`:${Number(nodeInfo.port)}`);
    if (nodeInfo.tls) protoParts.push("TLS");
    const protocol = protoParts.join(" ");

    const asnMatch = geo && geo.as ? String(geo.as).match(/AS\d+/i) : null;
    const asn = asnMatch ? asnMatch[0].toUpperCase() : "";
    const cc = cleanCountry(geo && geo.countryCode);
    const locParts = geo ? [geo.regionName, geo.city].map(cleanStr).filter(Boolean) : [];
    const uniqLoc = locParts.filter((v, idx, arr) => arr.indexOf(v) === idx);
    const isp = geo ? cleanStr(geo.isp || geo.org) : "";

    let topology = "中转链路";
    if (ip && ip === landingIp) {
        topology = "直连节点 (入口 = 落地)";
    } else if (cc === "CN" && landingCountry && landingCountry !== "CN") {
        topology = "国内中转 / 专线";
    } else if (asn && ANYCAST_CDN_ASNS[asn]) {
        topology = `${ANYCAST_CDN_ASNS[asn]} 优选入口`;
    } else if (ip && ip !== landingIp) {
        topology = "跨境中转 / 链式落地";
    } else {
        topology = "域名入口 (待解析)";
    }

    const locLabel = cc
        ? `${flagEmoji(cc)} ${cc}${uniqLoc.length ? ` · ${uniqLoc.join(" ")}` : ""}${isp ? ` (${isp})` : ""}`
        : (isp || "");

    return {
        address,
        ip,
        protocol,
        topology,
        countryCode: cc,
        asn,
        isp,
        locationLabel: locLabel,
        isDirect: !!(ip && ip === landingIp),
    };
}

function weightedMedian(items) {
    if (!items.length) return 0;
    const sorted = items.slice().sort((a, b) => a.score - b.score);
    const totalW = sorted.reduce((acc, x) => acc + x.weight, 0);
    let acc = 0;
    for (let i = 0; i < sorted.length; i += 1) {
        acc += sorted[i].weight;
        if (acc >= totalW / 2) return sorted[i].score;
    }
    return sorted[sorted.length - 1].score;
}

function computeForensicVerdict(identity, types, scores, factors, dnsbl, egress, audit, raw) {
    const ippureEntry = scores.find((s) => s.name === "IPPure" && s.available && s.weight > 0 && s.score !== null);
    const ippureScore = ippureEntry ? ippureEntry.score : null;
    const ippureLevel = ippureEntry && ippureEntry.level ? ippureEntry.level.label : "";
    const ippureSame = raw && raw.ippure && !raw.ippure._egressMismatch ? raw.ippure : null;

    const isNative = identity.nativeStatus === "native";
    const natureRiskMap = {
        residential: isNative ? 8 : 16,
        mobile: 14,
        business: isNative ? 24 : 32,
        dual_isp: 38,
        datacenter: isNative ? 36 : 48,
        cdn: 60,
        unknown: 45,
    };
    const natureRisk = natureRiskMap[types.verdict.kind] !== undefined ? natureRiskMap[types.verdict.kind] : 45;

    const weightedAll = scores.filter((s) => s.available && s.weight > 0 && s.score !== null);
    const otherScores = scores
        .filter((s) => s.name !== "IPPure" && s.available && s.weight > 0 && s.score !== null)
        .map((s) => {
            let effWeight = s.weight;
            if (s.name === "Scamalytics") {
                const scamHighFlag = !!(raw && raw.scamalytics && (
                    raw.scamalytics.isBlacklisted
                    || (raw.scamalytics.flags && (
                        raw.scamalytics.flags.vpn
                        || raw.scamalytics.flags.residentialProxy
                        || raw.scamalytics.flags.tor
                        || raw.scamalytics.flags.firehol
                    ))
                ));
                const peerElevated = (ippureScore !== null && ippureScore >= 40)
                    || scores.some((o) => o.name !== "Scamalytics" && o.available && o.weight > 0 && o.score >= 33);
                if (s.score >= 25 || scamHighFlag) effWeight = 0.15;
                else if (peerElevated && s.score < 25) effWeight = 0.05;
                else effWeight = 0.10;
            }
            return Object.assign({}, s, { effWeight });
        });

    const catMap = {};
    (factors.categories || []).forEach((c) => { catMap[c.key] = c; });
    const vp = catMap.vpn_proxy;
    const ab = catMap.abuse_rep;
    const tor = catMap.tor;
    const resProxyHit = !!(
        (raw && raw.ip2location && raw.ip2location.proxy && raw.ip2location.proxy.is_residential_proxy)
        || (raw && raw.scamalytics && raw.scamalytics.flags && raw.scamalytics.flags.residentialProxy)
    );

    // Core reputation risk: IPPure-anchored calibration (matches ippure.com while guarding against single-DB blind spots)
    let coreRisk = natureRisk;
    let vendorRisk = natureRisk;
    if (ippureScore !== null) {
        if (otherScores.length > 0) {
            const wSum = otherScores.reduce((acc, s) => acc + s.effWeight, 0);
            const otherMean = otherScores.reduce((acc, s) => acc + s.score * s.effWeight, 0) / wSum;
            const otherMax = Math.max(...otherScores.map((s) => s.score));
            const otherShare = otherScores.length >= 2 ? 0.26 : 0.16;
            const blended = ippureScore * (1 - otherShare) + otherMean * otherShare;
            // Downward clamp: lagging secondary DBs cannot drag score more than 3 pts below IPPure
            let adjusted = Math.max(ippureScore - 3, blended);
            // Upward guard: if independent DB detects severe proxy/VPN threat missed by IPPure, lift proportionally
            if (ippureScore < 35 && otherMax >= 75 && ((vp && vp.hit >= 1) || resProxyHit || (ab && ab.hit >= 1))) {
                adjusted = Math.max(adjusted, ippureScore * 0.55 + otherMax * 0.45);
            }
            coreRisk = adjusted;
            vendorRisk = adjusted;
        } else {
            coreRisk = ippureScore;
            vendorRisk = ippureScore;
        }
    } else if (otherScores.length > 0) {
        // Fallback when IPPure is unreachable: pure multi-vendor with tail-risk guard (no nature prior dilution)
        const wItems = otherScores.map((s) => ({ score: s.score, weight: s.effWeight }));
        const wSum = wItems.reduce((acc, s) => acc + s.weight, 0);
        const wMean = wItems.reduce((acc, s) => acc + s.score * s.weight, 0) / wSum;
        const wMed = weightedMedian(wItems);
        const maxSc = Math.max(...wItems.map((s) => s.score));
        vendorRisk = 0.45 * wMean + 0.35 * wMed + 0.20 * maxSc;
        coreRisk = otherScores.length >= 2
            ? vendorRisk * 0.85 + natureRisk * 0.15
            : vendorRisk * 0.70 + natureRisk * 0.30;
    } else {
        coreRisk = Math.max(45, natureRisk);
        vendorRisk = coreRisk;
    }

    let factorRisk = 0;
    if (vp && vp.status === "confirmed") factorRisk += 38;
    else if (vp && vp.status === "suspected") factorRisk += 18;
    if (resProxyHit) factorRisk += 22;
    if (ab && ab.status === "confirmed") factorRisk += 28;
    else if (ab && ab.status === "suspected") factorRisk += 14;
    if (tor && tor.status === "confirmed") factorRisk += 55;
    else if (tor && tor.status === "suspected") factorRisk += 25;
    factorRisk = Math.min(100, factorRisk);

    // DNSBL & hard threat escalators: ADDITIVE ONLY (clean DNSBL adds 0 and never discounts proxy risk!)
    let dnsblRisk = null;
    if (dnsbl.checkedCount > 0) {
        if (dnsbl.listedCount === 0) dnsblRisk = 0;
        else if (dnsbl.listedCount === 1) dnsblRisk = 42;
        else if (dnsbl.listedCount === 2) dnsblRisk = 74;
        else dnsblRisk = 100;
    }

    let escalation = 0;
    const dnsblScale = ippureScore !== null && ippureScore >= 40 ? 0.75 : 1.0;
    if (dnsbl.listedCount === 1) escalation += Math.round(8 * dnsblScale);
    else if (dnsbl.listedCount === 2) escalation += Math.round(16 * dnsblScale);
    else if (dnsbl.listedCount >= 3) escalation += 24;

    // StopForumSpam is already counted inside abuse_rep (no double-counting)
    const damp = ippureScore !== null ? (ippureScore >= 50 ? 0.25 : ippureScore >= 40 ? 0.40 : 1.0) : 0.70;
    if (tor && tor.status === "confirmed") {
        coreRisk = Math.max(coreRisk, 75);
        escalation += 15;
    } else if (tor && tor.status === "suspected") {
        escalation += Math.round(12 * damp);
    }
    if (resProxyHit && (ippureScore === null || ippureScore < 50)) {
        escalation += Math.round(14 * damp);
    }
    if (ab && ab.status === "confirmed") {
        escalation += Math.round(12 * damp);
    } else if (ab && ab.status === "suspected") {
        escalation += Math.round(6 * damp);
    }
    if (vp && vp.status === "confirmed" && (ippureScore === null || ippureScore < 40)) {
        escalation += Math.round(10 * damp);
    } else if (vp && vp.status === "suspected" && ippureScore === null) {
        escalation += 5;
    }
    // When IPPure already scored >= 40 and no Tor / >= 3 DNSBL hits, cap secondary escalation to avoid overshooting ippure.com
    if (ippureScore !== null && ippureScore >= 40 && (!tor || tor.hit === 0) && dnsbl.listedCount < 3) {
        escalation = Math.min(14, escalation);
    }

    const riskScore = Math.max(0, Math.min(100, Math.round(coreRisk + escalation)));
    const purityScore = Math.max(0, Math.min(100, 100 - riskScore));

    // Aligned to ippure.com official 6-tier scale: [0,15,25,40,50,70,100]
    let grade = "B";
    let level = "中性可用";
    let color = "#FF9F0A";
    if (riskScore <= 15) {
        if (dnsbl.listedCount === 0 && (!tor || tor.hit === 0) && !resProxyHit) {
            grade = "S"; level = "极度纯净"; color = "#30D158";
        } else {
            grade = "A"; level = "纯净"; color = "#32D74B";
        }
    } else if (riskScore <= 25) {
        grade = "A"; level = "纯净"; color = "#32D74B";
    } else if (riskScore <= 40) {
        grade = "B"; level = "中性可用"; color = "#FF9F0A";
    } else if (riskScore <= 50) {
        grade = "C"; level = "轻度风险"; color = "#FF9F0A";
    } else if (riskScore <= 70) {
        grade = "C"; level = "中度风险"; color = "#FF6961";
    } else {
        grade = "D"; level = "极度风险"; color = "#FF453A";
    }

    const okCount = audit ? audit.okCount : weightedAll.length + factors.sources.length;
    const confidence = ippureScore !== null && weightedAll.length >= 3 && okCount >= 8
        ? { level: "high", label: "高" }
        : (ippureScore !== null && okCount >= 5) || (weightedAll.length >= 2 && okCount >= 6)
            ? { level: "medium", label: "中" }
            : { level: "low", label: "低" };

    const cc = identity.countryCode;
    const aiCountryOk = cc && !AI_RESTRICTED_COUNTRIES.has(cc);
    const isResOrMob = types.verdict.kind === "residential" || types.verdict.kind === "mobile";
    const scenarios = [
        {
            name: "Claude / 严风控 AI",
            status: !aiCountryOk
                ? "no"
                : isResOrMob && riskScore <= 25 && !resProxyHit
                    ? "yes"
                    : types.verdict.kind === "cdn" || riskScore > 40 || resProxyHit
                        ? "no"
                        : "warn",
            reason: !aiCountryOk
                ? `地区 ${cc || "未知"} 不支持`
                : resProxyHit
                    ? "已被标记为住宅代理，易被拦截"
                    : types.verdict.kind === "cdn"
                        ? "共享出口易被拒"
                        : isResOrMob && riskScore <= 25
                            ? (egress.isCfWorkerDualEgress ? "CF/AI 走纯净家宽出口，推荐使用" : "家宽低风控，推荐使用")
                            : riskScore <= 40
                                ? "机房/商宽可用，建议备家宽"
                                : "风险偏高，易触发风控",
        },
        {
            name: "Google / CF 过盾",
            status: dnsbl.listedCount >= 2 || riskScore >= 71
                ? "no"
                : dnsbl.listedCount === 1 || types.verdict.kind === "cdn" || egress.isCfWorkerDualEgress || riskScore > 30
                    ? "warn"
                    : "yes",
            reason: dnsbl.listedCount >= 2 || riskScore >= 71
                ? "污点较重，频繁弹验证"
                : egress.isCfWorkerDualEgress
                    ? "CF 走主出口，Google 等非 CF 走 CF 边缘"
                    : dnsbl.listedCount === 1
                        ? "偶发黑名单，可能弹验证"
                        : riskScore <= 30 && types.verdict.kind !== "cdn"
                            ? "黑名单洁净，过盾顺畅"
                            : "偶发人机验证",
        },
        {
            name: "流媒体 / 社媒",
            status: identity.nativeStatus === "native" && riskScore <= 35 && !egress.isCfWorkerDualEgress ? "yes" : "warn",
            reason: egress.isCfWorkerDualEgress
                ? "非 CF 流媒体走常规出口，看实测"
                : identity.nativeStatus === "native" && riskScore <= 35
                    ? "原生 IP，解锁潜力高"
                    : identity.nativeStatus === "broadcast"
                        ? "广播 IP，需结合实测"
                        : "需结合流媒体实测",
        },
        {
            name: "GitHub / 日常浏览",
            status: riskScore < 71 ? "yes" : "warn",
            reason: riskScore < 71 ? "完全可用" : "污点较重，偶发限流",
        },
    ];

    const egressWarning = egress.isCfWorkerDualEgress
        ? `双出口分流：IPPure/CF 站点走主出口，非 CF 常规站点走 ${egress.nonCfIp}（Cloudflare 边缘）`
        : egress.splitDetected
            ? `检测到多出口分流：主出口（IPPure）与常规出口（${egress.nonCfIp || "另一落地"}）不同`
            : "";

    return {
        purityScore,
        riskScore,
        ippureScore,
        ippureLevel,
        ippureResidential: ippureSame ? ippureSame.isResidential === true : null,
        ippureBroadcast: ippureSame ? ippureSame.isBroadcast === true : null,
        grade,
        level,
        color,
        confidence,
        breakdown: {
            natureRisk: Math.round(natureRisk),
            vendorRisk: Math.round(vendorRisk),
            factorRisk: Math.round(factorRisk),
            dnsblRisk,
            escalation: Math.round(escalation),
        },
        numericEngines: weightedAll.length,
        factorEngines: factors.sources.length,
        scenarios,
        egressWarning,
    };
}

function buildAudit(raw, telemetry, phase1Ms, totalMs) {
    const checks = [
        ["IPPure", !!raw.ippure],
        ["Cloudflare Trace", !!raw.cfTrace],
        ["IPinfo", !!raw.ipinfo],
        ["IP2Location", !!raw.ip2location],
        ["proxycheck v3", !!raw.proxycheck],
        ["Scamalytics", !!raw.scamalytics],
        ["ip-api", !!raw.ipapi],
        ["ipwho.is", !!raw.ipwhois],
        ["RDAP / RIR", !!raw.rdap],
        ["DoH PTR", raw.ptr !== null],
        ["DNSBL (4区)", Array.isArray(raw.dnsbl) && raw.dnsbl.some((z) => z.checked)],
        ["StopForumSpam", !!raw.sfs],
    ];
    const okList = checks.filter((c) => c[1]).map((c) => c[0]);
    const failList = checks.filter((c) => !c[1]).map((c) => c[0]);
    return {
        okCount: okList.length,
        totalCount: checks.length,
        okList,
        failList,
        phase1Ms,
        totalMs,
        requests: telemetry.slice(0, 24),
    };
}

// ============================================================================
// Parsers
// ============================================================================

function parseIp2LocationHtml(html, expectedIp) {
    const raw = String(html || "");
    if (!raw) return null;
    const match = raw.match(/<code[^>]*id=["']demo-response["'][^>]*>([\s\S]*?)<\/code>/i)
        || raw.match(/<pre[^>]*>(?:(?!<\/pre>)[\s\S])*?&quot;ip&quot;(?:(?!<\/pre>)[\s\S])*?<\/pre>/i)
        || raw.match(/(\{[\s\S]{0,60}&quot;ip&quot;[\s\S]{0,6000}?\})/i);
    if (!match) return null;
    const rawBlock = match[1] !== undefined ? match[1] : match[0];
    const unescaped = decodeHtmlEntities(rawBlock).replace(/<[^>]+>/g, "").trim();
    const start = unescaped.indexOf("{");
    const end = unescaped.lastIndexOf("}");
    const json = safeJson(start >= 0 && end > start ? unescaped.slice(start, end + 1) : unescaped);
    if (!json || normalizeIP(json.ip) !== expectedIp) return null;
    return json;
}

function parseScamalyticsHtml(html, expectedIp) {
    const raw = String(html || "");
    if (!raw) return null;
    const preMatch = raw.match(/<pre[^>]*>([\s\S]*?)<\/pre>/i);
    let score = null;
    let risk = "";
    let isBlacklisted = null;
    if (preMatch) {
        const preText = preMatch[1];
        const ipM = preText.match(/"ip"\s*:\s*"([^"]+)"/);
        if (ipM && normalizeIP(ipM[1]) !== expectedIp) return null;
        const scM = preText.match(/"score"\s*:\s*"?(\d+)"?/);
        const rkM = preText.match(/"risk"\s*:\s*"([^"]+)"/);
        const blM = preText.match(/"is_blacklisted_external"\s*:\s*(true|false)/i);
        if (scM) score = Number(scM[1]);
        if (rkM) risk = rkM[1];
        if (blM) isBlacklisted = blM[1].toLowerCase() === "true";
    }

    const rowMap = {};
    const rowRe = /<th[^>]*>([\s\S]*?)<\/th>\s*<td[^>]*>([\s\S]*?)<\/td>/gi;
    let m;
    while ((m = rowRe.exec(raw)) !== null) {
        const k = stripTags(m[1]).toLowerCase();
        const v = stripTags(m[2]);
        if (k && !(k in rowMap)) rowMap[k] = v;
    }

    const yn = (val) => {
        const s = lower(val);
        if (!s || s === "unknown" || s === "n/a") return null;
        if (s === "yes" || s === "true") return true;
        if (s === "no" || s === "false") return false;
        return null;
    };

    if (score === null && !Object.keys(rowMap).length) return null;
    return {
        score,
        risk,
        isBlacklisted,
        countryCode: cleanCountry(rowMap["country code"]),
        proxyProvider: cleanStr(rowMap["last proxy provider"]),
        flags: {
            datacenter: yn(rowMap["server"] || rowMap["datacenter"]),
            vpn: yn(rowMap["anonymizing vpn"] || rowMap["vpn"]),
            tor: yn(rowMap["tor exit node"]),
            publicProxy: yn(rowMap["public proxy"]),
            webProxy: yn(rowMap["web proxy"]),
            residentialProxy: yn(rowMap["residential proxy"]),
            robot: yn(rowMap["search engine robot"]),
            appleRelay: yn(rowMap["apple icloud private relay"]),
            firehol: yn(rowMap["firehol"]),
            ip2proxyLite: yn(rowMap["ip2proxylite"]),
        },
    };
}

function parseRdap(json) {
    if (!json || typeof json !== "object") return null;
    let cidr = "";
    if (Array.isArray(json.cidr0_cidrs) && json.cidr0_cidrs[0]) {
        const c = json.cidr0_cidrs[0];
        if (c.v4prefix && c.length !== undefined) cidr = `${c.v4prefix}/${c.length}`;
        else if (c.v6prefix && c.length !== undefined) cidr = `${c.v6prefix}/${c.length}`;
    }
    const start = cleanStr(json.startAddress);
    const end = cleanStr(json.endAddress);
    let country = cleanCountry(json.country);
    if (!country && Array.isArray(json.entities)) {
        for (const ent of json.entities) {
            const vcard = ent && Array.isArray(ent.vcardArray) && Array.isArray(ent.vcardArray[1]) ? ent.vcardArray[1] : [];
            for (const field of vcard) {
                if (Array.isArray(field) && field[0] === "adr" && field[1] && typeof field[1].label === "string") {
                    const m = field[1].label.match(/\b(United States|Canada|Japan|Singapore|Korea|Hong Kong|Taiwan|United Kingdom|Germany|France|Netherlands)\b/i);
                    if (m) {
                        const map = { "united states": "US", canada: "CA", japan: "JP", singapore: "SG", korea: "KR", "hong kong": "HK", taiwan: "TW", "united kingdom": "GB", germany: "DE", france: "FR", netherlands: "NL" };
                        country = map[m[1].toLowerCase()] || "";
                        if (country) break;
                    }
                }
            }
            if (country) break;
        }
    }
    const port43 = cleanStr(json.port43).toLowerCase();
    const rir = port43.includes("arin") ? "ARIN" : port43.includes("ripe") ? "RIPE" : port43.includes("apnic") ? "APNIC" : port43.includes("lacnic") ? "LACNIC" : port43.includes("afrinic") ? "AFRINIC" : "";
    return {
        country,
        rir,
        name: cleanStr(json.name),
        handle: cleanStr(json.handle),
        type: cleanStr(json.type),
        cidr,
        range: start && end ? `${start} - ${end}` : "",
    };
}

function parseDohPtr(json) {
    if (!json || typeof json !== "object") return "";
    if (Number(json.Status) === 0 && Array.isArray(json.Answer)) {
        const ans = json.Answer.find((a) => Number(a.type) === 12 && a.data);
        if (ans) return String(ans.data).replace(/\.$/, "").trim();
    }
    return "";
}

async function resolveEntryIPv4(entryHost, telemetry) {
    const endpoints = [
        ["Entry-DoH", `https://dns.alidns.com/resolve?name=${encodeURIComponent(entryHost)}&type=A&short=1`, 2200],
        ["Entry-DoH-alt", `https://223.6.6.6/resolve?name=${encodeURIComponent(entryHost)}&type=A&short=1`, 1800],
    ];
    for (let i = 0; i < endpoints.length; i += 1) {
        const [label, url, timeout] = endpoints[i];
        const r = await timedRequest(label, "GET", {
            url,
            node: "DIRECT",
            timeout,
            headers: { Accept: "application/dns-json", "User-Agent": IPPURE_UA },
        }, telemetry);
        if (!r.ok) continue;
        const parsed = safeJson(r.body);
        if (Array.isArray(parsed)) {
            const hit = parsed.find((x) => isIPv4(normalizeIP(x)));
            if (hit) return normalizeIP(hit);
        } else if (parsed && Array.isArray(parsed.Answer)) {
            const ans = parsed.Answer.find((a) => Number(a.type) === 1 && isIPv4(normalizeIP(a.data)));
            if (ans) return normalizeIP(ans.data);
        }
    }
    return "";
}

function parseDnsblResult(entry, res) {
    if (!res.ok) return { zone: entry.zone, label: entry.label, checked: false, listed: false, code: "", error: res.error };
    const json = safeJson(res.body);
    if (!json || typeof json.Status !== "number") {
        return { zone: entry.zone, label: entry.label, checked: false, listed: false, code: "", error: "无效响应" };
    }
    if (json.Status === 3) {
        return { zone: entry.zone, label: entry.label, checked: true, listed: false, code: "洁净", error: "" };
    }
    if (json.Status === 0) {
        const answers = Array.isArray(json.Answer) ? json.Answer : [];
        const ips = answers.filter((a) => Number(a.type) === 1 && typeof a.data === "string").map((a) => a.data.trim());
        if (ips.length === 0) {
            return { zone: entry.zone, label: entry.label, checked: true, listed: false, code: "洁净", error: "" };
        }
        const realHits = ips.filter((addr) => /^127\.(?!255\.255\.)\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(addr));
        if (realHits.length > 0) {
            return { zone: entry.zone, label: entry.label, checked: true, listed: true, code: realHits.join(","), error: "" };
        }
        return { zone: entry.zone, label: entry.label, checked: false, listed: false, code: ips.join(","), error: "解析器策略码" };
    }
    return { zone: entry.zone, label: entry.label, checked: false, listed: false, code: "", error: `DNS ${json.Status}` };
}

function analyzePtr(hostname) {
    const host = cleanStr(hostname).toLowerCase();
    if (!host) {
        return { hostname: "", kind: "none", label: "无 PTR 记录" };
    }
    if (/(cloudflare|akamai|fastly|cloudfront|edgekey|edgesuite|cdn)/i.test(host)) {
        return { hostname: host, kind: "cdn", label: "PTR 命中 CDN 特征" };
    }
    if (/(vps|cloud|colo|server|dedicated|host|hosting|ec2|compute|amazonaws|googleusercontent|vultr|linode|digitalocean|hetzner|ovh|contabo|rack|datacenter|dc\d|proxy|vpn|exit|tor)/i.test(host)) {
        return { hostname: host, kind: "hosting", label: "PTR 命中机房/托管特征" };
    }
    if (/(res|residential|home|cable|dsl|adsl|vdsl|ftth|fiber|fibre|broadband|dynamic|dyn|dhcp|pool|cpe|customer|client|consumer|bbtec|ocn\.ne\.jp|spmode|comcast|verizon|att\.net|charter|spectrum|cox\.net|hkbn|netvigator|hinet|kbro|skbroadband|kt\.co)/i.test(host)) {
        return { hostname: host, kind: "residential", label: "PTR 命中住宅/宽带特征" };
    }
    return { hostname: host, kind: "neutral", label: "PTR 中性主机名" };
}

// ============================================================================
// HTML & Text Renderers (Web Fragments + Native Loon htmlMessage)
// ============================================================================

function renderWebModule(report, mod, maskIP, cacheHit) {
    const ipShow = maskIP ? maskIPAddress(report.ip) : report.ip;
    const ipv6Show = report.ipv6 ? (maskIP ? maskIPAddress(report.ipv6) : report.ipv6) : "";
    const id = report.identity;
    const v = report.verdict;
    const cacheTag = cacheHit ? "会话缓存命中 (<10ms)" : `全并发实测 ${report.timing.totalMs}ms (出口 ${report.timing.phase1Ms}ms)`;

    if (mod === "basic") {
        const divNote = id.countryConsensus.diverged.length
            ? `存在定位分歧：${id.countryConsensus.diverged.map((d) => `${d.source}=${d.code}`).join("、")}`
            : "多库定位一致";
        const mapLink = id.lat !== null && id.lon !== null
            ? `<a class="ipq-link" href="https://maps.apple.com/?ll=${id.lat},${id.lon}" target="_blank" rel="noopener">Apple 地图 (${id.lat.toFixed(2)}, ${id.lon.toFixed(2)})</a>`
            : "无坐标";
        const scenariosHtml = v.scenarios.map((s) =>
            `<div class="ipq-sc"><span class="ipq-dot ipq-dot-${s.status}"></span><span class="ipq-sc-n">${esc(s.name)}</span><span class="ipq-sc-r">${esc(s.reason)}</span></div>`
        ).join("");

        const ippureKpiSub = v.ippureScore !== null && v.ippureScore !== undefined
            ? `${v.level} · IPPure 官方 ${v.ippureScore} 分 (${v.ippureLevel || ""}) · 可信度${v.confidence.label}`
            : `${v.level} · IPPure 未返回 · 可信度${v.confidence.label}`;
        const html = [
            `<div class="ipq-kpi-grid">`,
            `<div class="ipq-kpi"><div class="ipq-kpi-l">综合风险评级</div><div class="ipq-kpi-v" style="color:${v.color}">${v.grade} 级 · ${v.riskScore}<span class="ipq-unit"> 分</span></div><div class="ipq-kpi-s">${esc(ippureKpiSub)}</div></div>`,
            `<div class="ipq-kpi"><div class="ipq-kpi-l">真实属性</div><div class="ipq-kpi-v ipq-v-sm">${esc(report.nature.label)}</div><div class="ipq-kpi-s">${esc(id.nativeLabel)}</div></div>`,
            `<div class="ipq-kpi"><div class="ipq-kpi-l">落地定位</div><div class="ipq-kpi-v ipq-v-sm">${esc(id.locationLabel)}</div><div class="ipq-kpi-s">${esc(divNote)}</div></div>`,
            `</div>`,
            `<div class="ipq-kv-list">`,
            kvRow("出口 IPv4", ipShow + (ipv6Show ? ` · IPv6: ${ipv6Show}` : "")),
            report.entrance ? kvRow("入口链路", formatEntranceSummary(report.entrance, maskIP)) : "",
            kvRow("自治系统", `${id.asn} · ${id.org}`),
            kvRow("路由段 / ISP", `${id.route} · ${id.isp}`),
            kvRow("RIR 注册地", id.registeredCode ? `${flagEmoji(id.registeredCode)} ${id.registeredCode} (${id.registeredSource})` : "未返回"),
            kvRow("时区 / 估算坐标", `${id.timezone} · `, mapLink),
            kvRow("PTR 反解", id.ptr ? `${id.ptr} (${id.ptrClass.label})` : "无 PTR 记录"),
            `</div>`,
            `<div class="ipq-subhead">场景适配评估</div>`,
            `<div class="ipq-sc-grid">${scenariosHtml}</div>`,
            v.egressWarning ? `<div class="ipq-warn">${esc(v.egressWarning)}</div>` : "",
            `<div class="ipq-note">${esc(cacheTag)} · 坐标与归属由多库共识得出。</div>`,
        ].join("");

        const text = [
            `【基础身份与共识】${ipShow} (${id.locationLabel})`,
            `综合评级: ${v.grade} 级 · ${v.level} (综合风险 ${v.riskScore} 分${v.ippureScore !== null && v.ippureScore !== undefined ? ` · IPPure 官方 ${v.ippureScore} 分` : ""} · 可信度${v.confidence.label}) | 性质: ${report.nature.label} | ${id.nativeLabel}`,
            report.entrance ? `入口链路: ${formatEntranceSummary(report.entrance, maskIP)}` : "",
            `ASN: ${id.asn} ${id.org} | 路由: ${id.route}`,
            `定位共识: ${divNote} | RIR 注册地: ${id.registeredCode || "未知"}`,
            ...v.scenarios.map((s) => `  - ${s.name}: ${s.reason}`),
        ].filter(Boolean).join("\n");
        return { html, text };
    }

    if (mod === "types") {
        const trs = report.types.map((r) =>
            `<tr><td>${esc(r.source)}</td><td>${esc(r.usage || "-")}</td><td>${esc(r.company || r.note || "-")}</td></tr>`
        ).join("");
        const html = [
            `<div class="ipq-banner"><strong>综合鉴别：</strong>${esc(report.nature.label)}<div class="ipq-banner-sub">${esc(report.nature.detail)}</div></div>`,
            `<table class="ipq-tbl"><thead><tr><th>情报源</th><th>使用类型</th><th>公司 / 备注</th></tr></thead><tbody>${trs || '<tr><td colspan="3">无数据</td></tr>'}</tbody></table>`,
            `<div class="ipq-note">${esc(cacheTag)}</div>`,
        ].join("");
        const text = [
            `【IP 性质鉴别】${report.nature.label} (${report.nature.detail})`,
            ...report.types.map((r) => `  - ${r.source}: ${r.usage}${r.company ? ` / ${r.company}` : ""}${r.note ? ` (${r.note})` : ""}`),
        ].join("\n");
        return { html, text };
    }

    if (mod === "scores") {
        const rows = report.scores.map((s) => {
            if (!s.available) {
                return `<div class="ipq-score-row"><span class="ipq-score-n">${esc(s.name)}</span><span class="ipq-badge ipq-b-muted">未返回</span></div>`;
            }
            const pct = Math.max(0, Math.min(100, Number(s.score || 0)));
            const cls = s.level.sev >= 3 ? "bad" : s.level.sev === 2 ? "warn" : "ok";
            return `<div class="ipq-score-row"><div class="ipq-score-top"><span class="ipq-score-n">${esc(s.name)}</span><span class="ipq-badge ipq-b-${cls}">${esc(s.level.label)} · ${esc(s.detail)}</span></div><div class="ipq-bar"><div class="ipq-bar-f ipq-f-${cls}" style="width:${pct}%"></div></div></div>`;
        }).join("");
        const html = [
            `<div class="ipq-banner"><strong>综合风险：${v.riskScore} 分</strong>（${v.grade} 级 · ${esc(v.level)}${v.ippureScore !== null && v.ippureScore !== undefined ? ` · IPPure 官方 ${v.ippureScore} 分` : ""} · 数据可信度${esc(v.confidence.label)}）</div>`,
            `<div class="ipq-score-list">${rows}</div>`,
            `<div class="ipq-note">${esc(cacheTag)} · 以 IPPure 实测系数为基准，结合独立多库交叉验证与硬威胁累加计算（洁净 DNSBL 不稀释风险）。</div>`,
        ].join("");
        const text = [
            `【多库风控评分】${v.grade} 级 · ${v.level} · 综合风险 ${v.riskScore} 分 (数据可信度${v.confidence.label})`,
            ...report.scores.map((s) => `  - ${s.name}: ${s.available ? `${s.detail} (${s.level.label})` : "未返回"}`),
        ].join("\n");
        return { html, text };
    }

    if (mod === "factors") {
        const chips = (report.factors.categories || []).map((c) => {
            const cls = c.sev === "bad" ? "bad" : c.sev === "warn" ? "warn" : c.sev === "ok" ? "ok" : "muted";
            return `<span class="ipq-chip ipq-b-${cls}">${esc(c.name)}：${esc(c.label)}</span>`;
        }).join("");
        const cards = report.factors.sources.map((s) => {
            const hits = Object.keys(s.checks).filter((k) => s.checks[k] === true);
            const clean = Object.keys(s.checks).filter((k) => s.checks[k] === false);
            return `<div class="ipq-fcard"><div class="ipq-fcard-h"><span>${esc(s.name)}</span><span>${s.country ? `${flagEmoji(s.country)} ${esc(s.country)}` : ""}</span></div><div class="ipq-fcard-b">${hits.length ? `<span class="ipq-txt-bad">命中：${esc(hits.join("、"))}</span>` : '<span class="ipq-txt-ok">全项洁净</span>'}${clean.length ? `<div class="ipq-fcard-c">未命中：${esc(clean.join("、"))}</div>` : ""}</div></div>`;
        }).join("");
        const html = [
            `<div class="ipq-chip-wrap">${chips || '<span class="ipq-badge ipq-b-muted">无因子数据</span>'}</div>`,
            `<div class="ipq-fgrid">${cards}</div>`,
            `<div class="ipq-note">${esc(cacheTag)}</div>`,
        ].join("");
        const text = [
            `【风险特征判断】` + (report.factors.categories || []).map((c) => `${c.name}：${c.label}`).join(" · "),
            ...report.factors.sources.map((s) => {
                const hits = Object.keys(s.checks).filter((k) => s.checks[k] === true);
                return `  - ${s.name}: ${hits.length ? `命中 ${hits.join("、")}` : "洁净"}`;
            }),
        ].join("\n");
        return { html, text };
    }

    if (mod === "dnsbl") {
        const d = report.dnsbl;
        const zoneChips = d.zones.map((z) => {
            const cls = !z.checked ? "muted" : z.listed ? "bad" : "ok";
            const label = !z.checked ? `${z.label}：未检测` : z.listed ? `${z.label}：已拉黑 (${z.code})` : `${z.label}：洁净`;
            return `<span class="ipq-chip ipq-b-${cls}">${esc(label)}</span>`;
        }).join("");
        const sfsText = d.sfs
            ? (d.sfs.appears > 0 ? `有举报记录（${d.sfs.frequency} 次${d.sfs.lastSeen ? ` · 最近 ${d.sfs.lastSeen}` : ""}）` : "无举报记录")
            : "未获取到数据";
        const rdapText = d.rdap
            ? [d.rdap.country ? `${flagEmoji(d.rdap.country)} ${d.rdap.country}` : "", d.rdap.cidr || d.rdap.range, d.rdap.name].filter(Boolean).join(" · ")
            : "未返回";
        const hitZoneNames = d.zones.filter((z) => z.listed).map((z) => z.label).join("、");
        const dnsblBanner = d.checkedCount === 0
            ? `<strong class="ipq-txt-muted">实时黑名单均未响应，本次未纳入黑名单项</strong>`
            : d.listedCount > 0
                ? `<strong class="ipq-txt-bad">命中黑名单：${esc(hitZoneNames)}</strong>`
                : d.checkedCount < d.zones.length
                    ? `<strong class="ipq-txt-ok">已检测黑名单全部洁净（部分库超时未检测）</strong>`
                    : `<strong class="ipq-txt-ok">实时黑名单全部洁净</strong>`;
        const html = [
            `<div class="ipq-banner">${dnsblBanner}</div>`,
            `<div class="ipq-chip-wrap">${zoneChips}</div>`,
            `<div class="ipq-kv-list">`,
            kvRow("StopForumSpam", sfsText),
            kvRow("PTR 反向解析", d.ptr.hostname ? `${d.ptr.hostname} · ${d.ptr.label}` : "无 PTR 记录"),
            kvRow("RDAP 权威分配", rdapText),
            `</div>`,
            `<div class="ipq-note">通过阿里 DoH 直连实时查询，已过滤解析器策略误报码，超时项标为未检测。</div>`,
        ].join("");
        const text = [
            `【实时黑名单与反解】黑名单: ${d.checkedCount === 0 ? "未检测" : d.listedCount > 0 ? `命中 ${hitZoneNames}` : "洁净"} | 论坛举报: ${sfsText}`,
            `PTR: ${d.ptr.hostname || "无"} (${d.ptr.label}) | RDAP: ${rdapText}`,
        ].join("\n");
        return { html, text };
    }

    if (mod === "egress") {
        const e = report.egress;
        const rows = e.groups.map((g) => {
            const addr = maskIP ? maskIPAddress(g.ip) : g.ip;
            const badge = g.primary
                ? (e.splitDetected ? ' <span class="ipq-badge ipq-b-ok">主出口 · IPPure/CF</span>' : ' <span class="ipq-badge ipq-b-ok">主出口</span>')
                : ' <span class="ipq-badge ipq-b-warn">常规非 CF 出口</span>';
            return `<div class="ipq-fcard"><div class="ipq-fcard-h"><span>${esc(addr)}${badge}</span><span>${g.country ? `${flagEmoji(g.country)} ${esc(g.country)}` : ""} ${esc(g.asn)}</span></div><div class="ipq-fcard-b">${esc(g.sources.join(" · "))}</div></div>`;
        }).join("");
        const html = [
            `<div class="ipq-banner">${e.isCfWorkerDualEgress ? '<strong class="ipq-txt-warn">双出口分流（Workers / ProxyIP 模式）</strong>：IPPure 与 CF 站点走主出口，非 CF 常规站点走 Cloudflare 边缘出口。' : e.splitDetected ? '<strong class="ipq-txt-warn">检测到多出口分流</strong>：不同目标域名经过了不同落地 IP。' : '<strong class="ipq-txt-ok">出口一致</strong>：各探针落地 IP 完全一致。'}</div>`,
            `<div class="ipq-fgrid">${rows}</div>`,
            `<div class="ipq-kv-list">`,
            report.entrance ? kvRow("入口节点", formatEntranceSummary(report.entrance, maskIP)) : "",
            report.entrance && report.entrance.protocol ? kvRow("传输协议", report.entrance.protocol) : "",
            kvRow("IPv6 出口", e.dualStack ? (maskIP ? maskIPAddress(e.ipv6) : e.ipv6) : "无 IPv6 出口（纯 IPv4）"),
            e.cfEdge ? kvRow("Cloudflare 边缘", `${e.cfEdge.loc || "-"} · 机房 ${e.cfEdge.colo || "-"}${e.cfEdge.warp && e.cfEdge.warp !== "off" ? ` · WARP=${e.cfEdge.warp}` : ""}`) : "",
            `</div>`,
        ].join("");
        const text = [
            `【双栈与分流出口】${e.splitDetected ? "存在分流" : "出口一致"} | IPv6: ${e.dualStack ? (maskIP ? maskIPAddress(e.ipv6) : e.ipv6) : "无"}`,
            report.entrance ? `入口链路: ${formatEntranceSummary(report.entrance, maskIP)}${report.entrance.protocol ? ` · ${report.entrance.protocol}` : ""}` : "",
            ...e.groups.map((g) => `  - ${maskIP ? maskIPAddress(g.ip) : g.ip} (${g.primary ? "主" : "分流"}): ${g.sources.join(", ")}`),
        ].filter(Boolean).join("\n");
        return { html, text };
    }

    const a = report.audit;
    const reqRows = a.requests.map((r) =>
        `<tr><td>${esc(r.name)}</td><td>${r.ok ? `<span class="ipq-txt-ok">HTTP ${r.status}</span>` : r.neutral ? `<span class="ipq-txt-muted">${esc(r.error)}</span>` : `<span class="ipq-txt-bad">${esc(r.error || `HTTP ${r.status}`)}</span>`}</td><td>${r.ms} ms</td></tr>`
    ).join("");
    const html = [
        `<div class="ipq-kpi-grid">`,
        `<div class="ipq-kpi"><div class="ipq-kpi-l">情报源命中</div><div class="ipq-kpi-v">${a.okCount}/${a.totalCount}</div><div class="ipq-kpi-s">全并发免密钥架构</div></div>`,
        `<div class="ipq-kpi"><div class="ipq-kpi-l">出口发现</div><div class="ipq-kpi-v">${a.phase1Ms} ms</div><div class="ipq-kpi-s">竞速首包触发</div></div>`,
        `<div class="ipq-kpi"><div class="ipq-kpi-l">核心总耗时</div><div class="ipq-kpi-v">${a.totalMs} ms</div><div class="ipq-kpi-s">${cacheHit ? "本次命中缓存" : "实时采集"}</div></div>`,
        `</div>`,
        `<table class="ipq-tbl"><thead><tr><th>接口</th><th>状态</th><th>耗时</th></tr></thead><tbody>${reqRows}</tbody></table>`,
    ].join("");
    const text = `【数据源审计】命中 ${a.okCount}/${a.totalCount} · 出口 ${a.phase1Ms}ms · 总耗时 ${a.totalMs}ms${a.failList.length ? ` · 未返回: ${a.failList.join(",")}` : ""}`;
    return { html, text };
}

function renderNativeHtml(report, quickMode, cacheMeta) {
    const id = report.identity;
    const v = report.verdict;
    const d = report.dnsbl;
    const isRiskOnly = quickMode === "quick-risk";
    const isCacheHit = typeof cacheMeta === "boolean" ? cacheMeta : Boolean(cacheMeta && cacheMeta.hit);
    const savedAt = cacheMeta && typeof cacheMeta === "object" ? Number(cacheMeta.savedAt || report.collectedAt || 0) : 0;

    const kv = (label, valueHtml) =>
        `<div class="r-line"><span class="r-lbl">${esc(label)}</span>&nbsp;&nbsp;<span class="r-val">${valueHtml}</span></div>`;
    const sevColor = (sev) => (sev === "bad" ? "#FF453A" : sev === "warn" ? "#FF9F0A" : sev === "ok" ? "#30D158" : "#8E8E93");

    const shortNature = (label) => String(label || "")
        .replace(/\s*\((?:Datacenter|Residential ISP|Residential|Business|Mobile|Hybrid|ISP)\)/gi, "")
        .replace("CDN / Anycast 边缘", "CDN 共享出口")
        .replace("机房托管 IP", "机房 IP")
        .trim();
    const shortNative = (label) => String(label || "")
        .replace(/\s*\((?:Native|Broadcast)\)/gi, "")
        .replace(/Anycast\s*\/\s*CDN\s*出口(?:\s*\([^)]*\))?/i, "共享出口（非原生）")
        .replace(/原生 IP\s*\([^)]*\)/i, "原生 IP")
        .replace(/广播 IP\s*\([^)]*\)/i, "广播 IP")
        .trim();
    const shortScore = (s) => {
        const num = s.score !== null && s.score !== undefined ? `${s.score} 分` : esc(s.detail);
        return s.name.includes("分流") ? `分流 ${num}` : num;
    };
    const shortEngineName = (name) => String(name || "").replace(/\s*\(分流出口\)/, "");

    const scoreRows = report.scores.filter((s) => s.available).map((s) => {
        const c = s.level.sev >= 3 ? "#FF453A" : s.level.sev === 2 ? "#FF9F0A" : "#30D158";
        return `<div class="r-line"><span style="color:${c}">●</span>&nbsp;<span class="r-val">${esc(shortEngineName(s.name))}</span>&nbsp;&nbsp;<span class="r-val" style="color:${c}">${esc(shortScore(s))} · ${esc(s.level.label)}</span></div>`;
    }).join("");

    const categories = report.factors.categories || [];
    const catRow = (cat) => {
        const c = sevColor(cat.sev);
        return `<div class="r-line"><span style="color:${c}">●</span>&nbsp;<span class="r-lbl">${esc(cat.name)}</span>&nbsp;&nbsp;<span class="r-val" style="color:${c}">${esc(cat.label)}</span></div>`;
    };
    const overviewCatRows = categories
        .filter((cat) => cat.key !== "tor" || cat.hit > 0)
        .map(catRow)
        .join("");
    const fullCatRows = categories.map(catRow).join("");

    const dnsblPairs = [];
    for (let i = 0; i < d.zones.length; i += 2) {
        const pair = d.zones.slice(i, i + 2).map((z) => {
            const c = !z.checked ? "#8E8E93" : z.listed ? "#FF453A" : "#30D158";
            const st = !z.checked ? "未检测" : z.listed ? "已拉黑" : "洁净";
            return `<span style="color:${c};font-weight:600">● ${esc(z.label)} ${st}</span>`;
        }).join("&nbsp;&nbsp;&nbsp;");
        dnsblPairs.push(`<div class="r-line">${pair}</div>`);
    }
    const dnsblOverviewRow = (() => {
        if (d.checkedCount === 0) {
            return `<div class="r-line"><span style="color:#8E8E93">●</span>&nbsp;<span class="r-lbl">黑名单</span>&nbsp;&nbsp;<span class="r-val" style="color:#8E8E93">检测超时，未获取</span></div>`;
        }
        if (d.listedCount > 0) {
            const names = d.zones.filter((z) => z.listed).map((z) => z.label).join("、");
            return `<div class="r-line"><span style="color:#FF453A">●</span>&nbsp;<span class="r-lbl">黑名单</span>&nbsp;&nbsp;<span class="r-val" style="color:#FF453A">命中 ${esc(names)}</span></div>`;
        }
        const note = d.checkedCount < d.zones.length ? "未命中（部分库超时）" : "全部洁净";
        return `<div class="r-line"><span style="color:#30D158">●</span>&nbsp;<span class="r-lbl">黑名单</span>&nbsp;&nbsp;<span class="r-val" style="color:#30D158">${note}</span></div>`;
    })();

    const vendorSummaryRow = (() => {
        const avail = report.scores.filter((s) => s.available && s.weight > 0);
        if (!avail.length) {
            return `<div class="r-line"><span style="color:#8E8E93">●</span>&nbsp;<span class="r-lbl">风控库</span>&nbsp;&nbsp;<span class="r-val" style="color:#8E8E93">暂未获取到评分</span></div>`;
        }
        const high = avail.filter((s) => s.level.sev >= 3).length;
        const mid = avail.filter((s) => s.level.sev === 2).length;
        const low = avail.filter((s) => s.level.sev <= 1).length;
        let text = "";
        let c = "#30D158";
        if (high === 0 && mid === 0) {
            text = "各库均为低风险";
            c = "#30D158";
        } else if (low === 0 && mid === 0) {
            text = "各库均为高风险";
            c = "#FF453A";
        } else {
            const segs = [];
            if (high > 0) segs.push(`${high} 家高风险`);
            if (mid > 0) segs.push(`${mid} 家中风险`);
            if (low > 0) segs.push(`${low} 家低风险`);
            text = segs.join(" · ");
            c = high >= 2 ? "#FF453A" : (high === 1 || mid > 0) ? "#FF9F0A" : "#30D158";
        }
        return `<div class="r-line"><span style="color:${c}">●</span>&nbsp;<span class="r-lbl">风控库</span>&nbsp;&nbsp;<span class="r-val" style="color:${c}">${esc(text)}</span></div>`;
    })();

    const shortScenName = (name) => ({
        "Claude / 严风控 AI": "Claude / AI",
        "Google / CF 过盾": "Google 过盾",
        "流媒体 / 社媒": "流媒体",
        "GitHub / 日常浏览": "日常 / GitHub",
    }[name] || name);
    const shortScenReason = (reason) => String(reason || "")
        .replace("需结合流媒体模块实测", "结合流媒体实测")
        .replace("广播 IP，需结合实测", "广播 IP，看实测")
        .trim();

    const scenarioRows = v.scenarios.map((s) => {
        const c = s.status === "yes" ? "#30D158" : s.status === "warn" ? "#FF9F0A" : "#FF453A";
        return `<div class="r-line"><span style="color:${c}">●</span>&nbsp;<span class="r-lbl">${esc(shortScenName(s.name))}</span>&nbsp;&nbsp;<span class="r-val" style="color:${c}">${esc(shortScenReason(s.reason))}</span></div>`;
    }).join("");

    const entranceRows = (() => {
        if (!report.entrance) return "";
        const ent = report.entrance;
        const topo = String(ent.topology || "").replace("跨境中转 / 链式落地", "跨境中转").replace("国内中转 / 专线", "国内中转");
        if (ent.isDirect) return kv("入口", esc(`${topo}${ent.protocol ? ` · ${ent.protocol}` : ""}`));
        const compactLoc = String(ent.locationLabel || "")
            .replace(/\s*\([^)]*\)\s*$/, "")
            .replace(/\s+[A-Z]{2}\s*·\s*/, " ")
            .trim();
        const loc = compactLoc ? ` · ${truncate(compactLoc, 18)}` : "";
        const subIp = ent.ip ? `<div class="r-sub">${esc(ent.ip)}${ent.protocol ? ` · ${esc(ent.protocol)}` : ""}</div>` : "";
        return kv("入口", esc(`${topo}${loc}`)) + subIp;
    })();

    const asnLine = [id.asn, truncate(id.org, 24)].filter(Boolean).join(" · ");
    const locLine = id.countryConsensus.diverged.length > 0
        ? `${id.locationLabel} · 定位有分歧`
        : id.locationLabel;
    const secSec = (report.timing.totalMs / 1000).toFixed(1);
    const footTiming = isCacheHit
        ? `本地缓存 (${formatCacheTime(savedAt)})`
        : `实测 ${secSec}s · 已存缓存`;

    const splitEgressRow = (() => {
        if (!report.egress || !report.egress.splitDetected) return "";
        const nonCf = report.egress.nonCfIp || "";
        const nonCfTag = report.egress.isCfWorkerDualEgress
            ? `常规非 CF 走 ${nonCf} · Cloudflare 边缘`
            : nonCf
                ? `常规非 CF 走 ${nonCf}${report.egress.nonCfCountry ? ` (${report.egress.nonCfCountry})` : ""}`
                : "不同站点可能分配不同出口";
        return kv("分流", `<span style="color:#FF9F0A">${report.egress.isCfWorkerDualEgress ? "双出口（IPPure 走主出口）" : "多出口分流"}</span>`)
            + `<div class="r-sub">${esc(nonCfTag)}</div>`;
    })();
    const ippureSubLine = v.ippureScore !== null && v.ippureScore !== undefined
        ? `<div class="r-sub">IPPure 官方系数 ${v.ippureScore} 分 · ${esc(v.ippureLevel || "")}</div>`
        : `<div class="r-sub">IPPure 本次未返回，按独立多库综合评估</div>`;

    const bodySections = isRiskOnly
        ? [
            `<div class="r-sec">▮ 多库风控评分</div>${scoreRows || '<div class="r-muted">暂无可用评分</div>'}`,
            `<div class="r-sec">▮ 风险特征判断</div>${fullCatRows || '<div class="r-muted">暂无特征数据</div>'}`,
            `<div class="r-sec">▮ 黑名单与反解</div>`
                + dnsblPairs.join("")
                + kv("论坛举报", d.sfs ? (d.sfs.appears > 0 ? `<span style="color:#FF453A">有 ${d.sfs.frequency} 次举报</span>` : `<span style="color:#30D158">无记录</span>`) : `<span style="color:#8E8E93">未获取</span>`)
                + kv("反向解析", esc(truncate(id.ptr || "无 PTR 记录", 28))),
        ]
        : [
            `<div class="r-sec">▮ 基础画像</div>`
                + kv("性质", esc(shortNature(report.nature.label)))
                + kv("归属", esc(shortNative(id.nativeLabel)))
                + entranceRows
                + (report.ipv6 ? kv("IPv6", esc(truncate(report.ipv6, 26))) : "")
                + splitEgressRow,
            `<div class="r-sec">▮ 风险判断</div>`
                + overviewCatRows
                + dnsblOverviewRow
                + vendorSummaryRow,
            `<div class="r-sec">▮ 使用建议</div>${scenarioRows}`,
        ];

    return [
        `<style>`,
        `.r-root{font-family:-apple-system,BlinkMacSystemFont;font-size:13px;line-height:1.45;text-align:left;word-break:break-word;padding:6px 0 28px}`,
        `.r-node{color:#8E8E93;font-size:11px;margin-bottom:3px}`,
        `.r-ip{font-size:22px;font-weight:800;line-height:1.18;letter-spacing:.2px}`,
        `.r-grade{font-size:13px;font-weight:700;margin-top:4px}`,
        `.r-loc{font-size:13px;font-weight:600;margin-top:5px}`,
        `.r-asn{color:#8E8E93;font-size:11px;margin-top:2px;margin-bottom:4px}`,
        `.r-sec{font-size:13px;font-weight:700;color:#0A84FF;margin:12px 0 6px;line-height:1.3}`,
        `.r-line{margin-bottom:5px;line-height:1.4;font-size:13px}`,
        `.r-sub{color:#8E8E93;font-size:11px;margin:-2px 0 5px 0;line-height:1.35}`,
        `.r-lbl{color:#8E8E93;font-size:12px}`,
        `.r-val{font-weight:600}`,
        `.r-muted{color:#8E8E93;font-size:12px;margin-bottom:5px}`,
        `.r-foot{font-size:11px;color:#8E8E93;margin-top:10px;line-height:1.35}`,
        `</style>`,
        `<div class="r-root">`,
        `<div class="r-node">节点 · ${esc(truncate(report.node, 32))}</div>`,
        `<div class="r-ip">${esc(report.ip)}</div>`,
        `<div class="r-grade" style="color:${v.color}">● ${v.grade} 级 · ${esc(v.level)} · 综合风险 ${v.riskScore} 分</div>`,
        ippureSubLine,
        `<div class="r-loc">${esc(locLine)}</div>`,
        asnLine ? `<div class="r-asn">${esc(asnLine)}</div>` : "",
        bodySections.join(""),
        `<div class="r-foot">节点检测 v${VERSION} · 数据可信度${esc(v.confidence.label)} · ${esc(footTiming)}</div>`,
        `</div>`,
    ].join("");
}

function kvRow(label, value, rawHtmlSuffix) {
    return `<div class="ipq-kv"><span class="ipq-k">${esc(label)}</span><span class="ipq-v">${esc(value)}${rawHtmlSuffix || ""}</span></div>`;
}

function formatEntranceSummary(ent, maskIP) {
    if (!ent) return "";
    const shownIp = ent.ip ? (maskIP ? maskIPAddress(ent.ip) : ent.ip) : ent.address;
    const parts = [ent.topology];
    if (shownIp && !ent.isDirect) parts.push(shownIp);
    if (ent.locationLabel && !ent.isDirect) parts.push(ent.locationLabel);
    if (ent.protocol) parts.push(ent.protocol);
    return parts.filter(Boolean).join(" · ");
}

// ============================================================================
// Network & Utility Primitives
// ============================================================================

function firstValidIPv4(promises) {
    return new Promise((resolve) => {
        let pending = promises.length;
        let resolved = false;
        promises.forEach((p) => {
            Promise.resolve(p).then((res) => {
                if (!resolved && res && res.ok && isIPv4(res.ip)) {
                    resolved = true;
                    resolve(res);
                    return;
                }
                pending -= 1;
                if (!resolved && pending === 0) resolve(null);
            }, () => {
                pending -= 1;
                if (!resolved && pending === 0) resolve(null);
            });
        });
    });
}

function timedRequest(name, method, options, telemetry) {
    return timedRequestCore(name, method, options, telemetry);
}

function settleWithinWindow(promises, defaults, windowMs, optionalIndices, graceMs) {
    return new Promise((resolve) => {
        const results = defaults.slice();
        const optSet = optionalIndices instanceof Set ? optionalIndices : new Set();
        let pending = promises.length;
        let requiredPending = promises.reduce((acc, _, idx) => acc + (optSet.has(idx) ? 0 : 1), 0);
        let finished = false;
        let graceTimer = null;
        const done = () => {
            if (finished) return;
            finished = true;
            clearTimeout(timer);
            if (graceTimer) clearTimeout(graceTimer);
            resolve(results);
        };
        if (pending === 0) return resolve(results);
        const timer = setTimeout(done, Math.max(300, windowMs));
        const checkEarly = () => {
            if (pending === 0) return done();
            if (requiredPending === 0 && !graceTimer) {
                graceTimer = setTimeout(done, Math.max(50, graceMs || 120));
            }
        };
        promises.forEach((p, idx) => {
            Promise.resolve(p).then((val) => {
                if (!finished) {
                    results[idx] = val;
                    pending -= 1;
                    if (!optSet.has(idx)) requiredPending -= 1;
                    checkEarly();
                }
            }, () => {
                if (!finished) {
                    pending -= 1;
                    if (!optSet.has(idx)) requiredPending -= 1;
                    checkEarly();
                }
            });
        });
    });
}

function humanizeCoreError(name, errStr) {
    const s = String(errStr || "").trim();
    if (name === "ipify-v6") {
        if (!s || /超时|timeout|timed out|Code=1\b|Code=-100[13459]|LNHTTPClientDomain|NSURLErrorDomain|HTTPClient request failed|ENETUNREACH|EHOSTUNREACH|ECONN|reset|refused|socket|EOF|network|cannot find host/i.test(s)) {
            return "无 IPv6 出口";
        }
    }
    if (!s) return "请求失败";
    if (/超时|timeout|timed out|Code=1\b|Code=-1001/i.test(s)) return "超时";
    if (/Code=-1200|Code=-1202|ssl|tls|cert/i.test(s)) return "TLS 失败";
    if (/Code=-1003|cannot find host|ENOTFOUND|dns/i.test(s)) return "DNS 失败";
    if (/LNHTTPClientDomain|NSURLErrorDomain|HTTPClient request failed|Code=-100[459]|ECONN|reset|refused|socket|EOF|network|offline/i.test(s)) {
        return "连接失败";
    }
    return s.length > 24 ? `${s.slice(0, 23)}…` : s;
}

function timedRequestCore(name, method, options, telemetry) {
    const t0 = Date.now();
    return new Promise((resolve) => {
        const fn = method === "POST" ? $httpClient.post : $httpClient.get;
        let settled = false;
        const guardMs = Math.max(500, Number(options.timeout || 2200) + 350);
        const timer = setTimeout(() => {
            if (settled) return;
            settled = true;
            const ms = Date.now() - t0;
            const label = name === "ipify-v6" ? "无 IPv6 出口" : "超时";
            telemetry.push({ name, ok: false, neutral: name === "ipify-v6", status: 0, ms, error: label });
            resolve({ ok: false, status: 0, ms, body: "", headers: {}, error: label });
        }, guardMs);

        try {
            fn(options, (error, response, body) => {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                const ms = Math.max(1, Date.now() - t0);
                const status = Number((response && (response.status || response.statusCode)) || 0);
                if (error) {
                    const errStr = String(error);
                    const label = humanizeCoreError(name, errStr);
                    telemetry.push({ name, ok: false, neutral: name === "ipify-v6" && label === "无 IPv6 出口", status, ms, error: label });
                    return resolve({ ok: false, status, ms, body: "", headers: {}, error: label });
                }
                const ok = status >= 200 && status < 300;
                telemetry.push({ name, ok, status, ms, error: ok ? "" : `HTTP ${status}` });
                resolve({
                    ok,
                    status,
                    ms,
                    headers: (response && response.headers) || {},
                    body: typeof body === "string" ? body : String(body || ""),
                    error: ok ? "" : `HTTP ${status}`,
                });
            });
        } catch (err) {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            const ms = Math.max(1, Date.now() - t0);
            const errStr = err && err.message ? err.message : String(err);
            const label = humanizeCoreError(name, errStr);
            telemetry.push({ name, ok: false, neutral: name === "ipify-v6" && label === "无 IPv6 出口", status: 0, ms, error: label });
            resolve({ ok: false, status: 0, ms, body: "", headers: {}, error: label });
        }
    });
}

function loonLocalLookup(ip) {
    const out = { countryCode: "", asn: "", org: "" };
    if (typeof $utils === "undefined" || !$utils) return out;
    try { if (typeof $utils.geoip === "function") out.countryCode = cleanCountry($utils.geoip(ip)); } catch (_) {}
    try { if (typeof $utils.ipasn === "function") out.asn = cleanASN($utils.ipasn(ip)); } catch (_) {}
    try { if (typeof $utils.ipaso === "function") out.org = cleanStr($utils.ipaso(ip)); } catch (_) {}
    return out;
}

function parseTrace(text) {
    const map = {};
    String(text || "").split(/\r?\n/).forEach((line) => {
        const idx = line.indexOf("=");
        if (idx > 0) map[line.slice(0, idx).trim()] = line.slice(idx + 1).trim();
    });
    return map;
}

function levelFromBands(score, bands) {
    for (let i = 0; i < bands.length; i += 1) {
        if (score >= bands[i][0]) return { label: bands[i][1], sev: bands[i][2] };
    }
    return { label: "低风险", sev: 0 };
}

function missingScore(name) {
    return { name, available: false, score: null, weight: 0, level: { label: "未返回", sev: 0 }, detail: "" };
}

function normType(val) {
    const raw = cleanStr(val);
    if (!raw) return "";
    const u = raw.toUpperCase();
    const map = {
        ISP: "宽带运营商 (ISP)",
        DCH: "机房托管 (DCH)",
        HOSTING: "机房托管 (hosting)",
        CDN: "CDN 边缘 (CDN)",
        MOB: "移动蜂窝 (MOB)",
        MOBILE: "移动蜂窝 (mobile)",
        COM: "商业企业 (COM)",
        BUSINESS: "商业企业 (business)",
        EDU: "教育机构 (EDU)",
        GOV: "政府机构 (GOV)",
        RESIDENTIAL: "住宅家宽 (residential)",
        VPN: "VPN 服务 (VPN)",
    };
    return map[u] || raw;
}

function normalizeArg(v) {
    return String(v || "").trim().replace(/^['"]|['"]$/g, "").toLowerCase();
}

function cleanStr(v) {
    const s = String(v === null || v === undefined ? "" : v).trim();
    return /^(?:null|undefined|n\/a|unknown|-)$/i.test(s) ? "" : s;
}

function cleanCountry(v) {
    const s = cleanStr(v).toUpperCase();
    return /^[A-Z]{2}$/.test(s) ? s : "";
}

function cleanASN(v) {
    const m = String(v || "").match(/(?:AS)?(\d{1,10})/i);
    return m ? `AS${m[1]}` : "";
}

function normalizeIP(v) {
    return String(v || "").trim().replace(/^\[|\]$/g, "");
}

function isIPv4(v) {
    if (!/^(\d{1,3}\.){3}\d{1,3}$/.test(v)) return false;
    return v.split(".").every((p) => Number(p) >= 0 && Number(p) <= 255);
}

function isIPv6(v) {
    return typeof v === "string" && v.includes(":") && /^[0-9a-fA-F:]+$/.test(v);
}

function maskIPAddress(ip) {
    const s = normalizeIP(ip);
    if (isIPv4(s)) {
        const p = s.split(".");
        return `${p[0]}.${p[1]}.*.*`;
    }
    if (isIPv6(s)) {
        const p = s.split(":");
        return `${p.slice(0, 2).join(":")}:****:****`;
    }
    return s;
}

function flagEmoji(code) {
    const c = cleanCountry(code);
    if (!c) return "🌐";
    return String.fromCodePoint(0x1f1e6 + c.charCodeAt(0) - 65, 0x1f1e6 + c.charCodeAt(1) - 65);
}

function numOrNull(v) {
    if (v === null || v === undefined || v === "") return null;
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
}

function boolOrNull(v) {
    if (typeof v === "boolean") return v;
    if (v === 1 || v === "true") return true;
    if (v === 0 || v === "false") return false;
    return null;
}

function anyTrue(arr) {
    let hasBool = false;
    for (let i = 0; i < arr.length; i += 1) {
        const b = boolOrNull(arr[i]);
        if (b === true) return true;
        if (b === false) hasBool = true;
    }
    return hasBool ? false : null;
}

function firstNonEmpty(arr) {
    for (let i = 0; i < arr.length; i += 1) {
        if (arr[i]) return arr[i];
    }
    return "";
}

function uniqueStrings(arr) {
    const out = [];
    arr.forEach((item) => {
        if (item && out.indexOf(item) === -1) out.push(item);
    });
    return out;
}

function lower(v) { return String(v || "").toLowerCase(); }
function upper(v) { return String(v || "").toUpperCase(); }

function safeJson(text) {
    try { return JSON.parse(String(text || "")); } catch (_) { return null; }
}

function decodeHtmlEntities(str) {
    return String(str || "")
        .replace(/&quot;/g, '"')
        .replace(/&#34;/g, '"')
        .replace(/&apos;/g, "'")
        .replace(/&#39;/g, "'")
        .replace(/&lt;/g, "<")
        .replace(/&gt;/g, ">")
        .replace(/&amp;/g, "&");
}

function stripTags(str) {
    return decodeHtmlEntities(String(str || "").replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();
}

function truncate(str, max) {
    const s = String(str || "");
    return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

function esc(str) {
    return String(str || "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;");
}

function readJsonStore(key) {
    try {
        const raw = $persistentStore.read(key);
        return raw ? JSON.parse(raw) : null;
    } catch (_) {
        return null;
    }
}

function writeJsonStore(key, obj) {
    try { $persistentStore.write(JSON.stringify(obj), key); } catch (_) {}
}

function deleteStoreKey(key) {
    try {
        if (!$persistentStore.read(key)) return true;
        $persistentStore.write(null, key);
        return !$persistentStore.read(key);
    } catch (_) {
        return false;
    }
}

function readNodeCacheMap(key) {
    const stored = readJsonStore(key);
    if (!stored || typeof stored !== "object" || !stored.nodes || typeof stored.nodes !== "object") {
        return {};
    }
    return stored.nodes;
}

function writeNodeCacheMap(key, nodes) {
    const keys = Object.keys(nodes || {});
    if (!keys.length) {
        deleteStoreKey(key);
        return;
    }
    if (keys.length > MAX_CACHED_NODES) {
        keys.sort((a, b) => Number((nodes[a] && nodes[a].savedAt) || 0) - Number((nodes[b] && nodes[b].savedAt) || 0));
        const dropCount = keys.length - MAX_CACHED_NODES;
        for (let i = 0; i < dropCount; i += 1) {
            delete nodes[keys[i]];
        }
    }
    writeJsonStore(key, { version: 1, nodes });
}

function writeNodeCacheEntry(key, node, entry) {
    if (!node) return;
    const nodes = readNodeCacheMap(key);
    nodes[node] = entry;
    writeNodeCacheMap(key, nodes);
}

function compactCoreReport(report) {
    if (!report || typeof report !== "object") return report;
    const compactAudit = report.audit && typeof report.audit === "object"
        ? {
            okCount: report.audit.okCount,
            totalCount: report.audit.totalCount,
            phase1Ms: report.audit.phase1Ms,
            totalMs: report.audit.totalMs,
            failList: Array.isArray(report.audit.failList) ? report.audit.failList : [],
        }
        : report.audit;
    return Object.assign({}, report, { audit: compactAudit });
}

function formatCacheTime(ts) {
    const n = Number(ts || 0);
    if (!Number.isFinite(n) || n <= 0) return "已保存";
    const d = new Date(n);
    const pad = (v) => String(v).padStart(2, "0");
    return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function queryValue(url, key) {
    const query = String(url || "").split("?")[1] || "";
    const parts = query.split("&");
    for (let i = 0; i < parts.length; i += 1) {
        const [k, v] = parts[i].split("=");
        if (k === key) return decodeURIComponent(v || "");
    }
    return "";
}

function respondJson(status, payload) {
    $done({
        response: {
            status,
            headers: {
                "Content-Type": "application/json; charset=utf-8",
                "Cache-Control": "no-store, no-cache, must-revalidate",
                "X-Content-Type-Options": "nosniff",
            },
            body: JSON.stringify(payload),
        },
    });
}
