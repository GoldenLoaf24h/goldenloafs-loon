/**
 * IP 质量体检 Pro · 443 HTTPS 极速自适应测速模块
 *
 * 采用 Cloudflare 443 边缘节点：
 * 1) 2 路并发 0-byte TTFB 与抖动探测
 * 2) 自适应下载：先测 256 KB，若耗时 < 380ms 自动升级 1 MB 精确采样
 * 3) 自适应上传：先测 128 KB，若耗时 < 380ms 自动升级 384 KB 精确采样
 * 总预算严格控制在 3.8s 内，避免阻塞或触发脚本超时。
 *
 * @Project: GoldenLoaf's Loon (https://github.com/GoldenLoaf24h/goldenloafs-loon)
 * @Version: 1.1.1
 */

"use strict";

const VERSION = "1.1.1";
const SESSION_KEY = "myloon.ipq.session";
const SESSION_TTL_MS = 30 * 60 * 1000;
const TOTAL_BUDGET_MS = 2400;
const USER_AGENT = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.4 Mobile/15E148 Safari/604.1";

const startedAt = Date.now();
const requestUrl = typeof $request !== "undefined" && $request && $request.url ? String($request.url) : "";
const runId = queryValue(requestUrl, "run");

main().catch((err) => {
    respondJson(500, {
        ok: false,
        module: "speed",
        title: "HTTPS 极速测速",
        durationMs: Date.now() - startedAt,
        error: err && err.message ? err.message : String(err || "测速异常"),
    });
});

async function main() {
    const session = readSession();
    if (!session || !session.node || !runId || runId !== session.id) {
        return respondJson(409, {
            ok: false,
            module: "speed",
            title: "HTTPS 极速测速",
            error: "检测会话无效，请返回 Loon 重新启动",
        });
    }
    if (Date.now() - Number(session.createdAt || 0) > SESSION_TTL_MS) {
        return respondJson(410, {
            ok: false,
            module: "speed",
            title: "HTTPS 极速测速",
            error: "检测会话已过期，请返回 Loon 重新启动",
        });
    }

    const node = session.node;
    const deadline = startedAt + TOTAL_BUDGET_MS;
    const remaining = () => Math.max(0, deadline - Date.now());

    // 1) 2-way parallel TTFB probes
    const ttfbProbes = await Promise.all([
        probeTtfb(node, Math.min(1000, Math.max(600, remaining()))),
        probeTtfb(node, Math.min(1000, Math.max(600, remaining()))),
    ]);
    const okTtfbs = ttfbProbes.filter((p) => p.ok);
    const ttfbMsList = okTtfbs.map((p) => p.ms);
    const ttfbMin = ttfbMsList.length ? Math.min(...ttfbMsList) : null;
    const ttfbAvg = ttfbMsList.length
        ? Math.round(ttfbMsList.reduce((a, b) => a + b, 0) / ttfbMsList.length)
        : null;
    const ttfbJitter = ttfbMsList.length >= 2
        ? Math.abs(ttfbMsList[0] - ttfbMsList[1])
        : null;
    const colo = (okTtfbs.find((p) => p.colo) || {}).colo || "";

    // 2) Adaptive download test
    let down = { ok: false, error: "预算不足跳过下载" };
    if (remaining() > 500) {
        const d1 = await measureDownload(node, 262144, Math.min(1100, remaining()));
        down = d1;
        if (d1.ok && d1.durationMs < 180 && remaining() > 900) {
            const d2 = await measureDownload(node, 524288, Math.min(900, remaining()));
            if (d2.ok) down = d2;
        }
    }

    // 3) Adaptive upload test
    let up = { ok: false, error: "预算不足跳过上传" };
    if (remaining() > 450) {
        const u1 = await measureUpload(node, 131072, Math.min(950, remaining()));
        up = u1;
    }

    const totalMs = Date.now() - startedAt;
    const metrics = {
        colo,
        ttfbMinMs: ttfbMin,
        ttfbAvgMs: ttfbAvg,
        jitterMs: ttfbJitter,
        downloadMbps: down.ok ? down.mbps : null,
        downloadMBps: down.ok ? down.mBps : null,
        downloadBytes: down.ok ? down.bytes : 0,
        downloadDurationMs: down.ok ? down.durationMs : null,
        uploadMbps: up.ok ? up.mbps : null,
        uploadMBps: up.ok ? up.mBps : null,
        uploadBytes: up.ok ? up.bytes : 0,
        uploadDurationMs: up.ok ? up.durationMs : null,
    };

    const html = renderSpeedHtml(metrics, down, up, totalMs);
    const textLines = [
        "【HTTPS 极速测速 (Cloudflare 443)】",
        `TTFB: ${ttfbMin !== null ? `${ttfbMin}ms (均值 ${ttfbAvg}ms${ttfbJitter !== null ? ` / 抖动 ${ttfbJitter}ms` : ""})` : "失败"}${colo ? ` · 接入 ${colo}` : ""}`,
        `下载: ${down.ok ? `${down.mbps.toFixed(1)} Mbps (${down.mBps.toFixed(2)} MB/s · ${fmtBytes(down.bytes)} / ${down.durationMs}ms)` : (down.error || "失败")}`,
        `上传: ${up.ok ? `${up.mbps.toFixed(1)} Mbps (${up.mBps.toFixed(2)} MB/s · ${fmtBytes(up.bytes)} / ${up.durationMs}ms)` : (up.error || "失败")}`,
    ];

    respondJson(200, {
        ok: true,
        module: "speed",
        title: "HTTPS 极速测速",
        version: VERSION,
        node,
        durationMs: totalMs,
        metrics,
        html,
        text: textLines.join("\n"),
    });
}

function probeTtfb(node, timeout) {
    const t0 = Date.now();
    const url = `https://speed.cloudflare.com/__down?bytes=0&r=${t0}-${Math.random().toString(36).slice(2, 7)}`;
    return httpRequest("GET", {
        url,
        node,
        timeout,
        headers: {
            "User-Agent": USER_AGENT,
            "Cache-Control": "no-cache",
        },
    }).then((res) => {
        const ms = Math.max(1, Date.now() - t0);
        if (!res.ok || res.status < 200 || res.status >= 400) {
            return { ok: false, error: res.error || `HTTP ${res.status || "?"}` };
        }
        const cfRay = headerValue(res.headers, "cf-ray");
        const colo = cfRay && cfRay.includes("-") ? cfRay.split("-").pop() : "";
        return { ok: true, ms, colo };
    });
}

function measureDownload(node, expectedBytes, timeout) {
    const t0 = Date.now();
    const url = `https://speed.cloudflare.com/__down?bytes=${expectedBytes}&r=${t0}-${Math.random().toString(36).slice(2, 7)}`;
    return httpRequest("GET", {
        url,
        node,
        timeout,
        headers: {
            "User-Agent": USER_AGENT,
            "Accept-Encoding": "identity",
            "Cache-Control": "no-cache",
        },
    }).then((res) => {
        const durationMs = Math.max(1, Date.now() - t0);
        if (!res.ok || res.status < 200 || res.status >= 300) {
            return { ok: false, error: res.error || `HTTP ${res.status || "?"}` };
        }
        const actualBytes = byteLength(res.body);
        if (actualBytes < expectedBytes * 0.9) {
            return { ok: false, error: `返回体不完整 (${actualBytes}/${expectedBytes} B)` };
        }
        const mbps = round((actualBytes * 8) / (durationMs / 1000) / 1e6, 2);
        const mBps = round(actualBytes / (durationMs / 1000) / (1024 * 1024), 2);
        return { ok: true, bytes: actualBytes, durationMs, mbps, mBps };
    });
}

function measureUpload(node, payloadBytes, timeout) {
    const payload = buildPayload(payloadBytes);
    const t0 = Date.now();
    const url = `https://speed.cloudflare.com/__up?r=${t0}-${Math.random().toString(36).slice(2, 7)}`;
    return httpRequest("POST", {
        url,
        node,
        timeout,
        headers: {
            "User-Agent": USER_AGENT,
            "Content-Type": "application/octet-stream",
            "Cache-Control": "no-cache",
        },
        body: payload,
    }).then((res) => {
        const durationMs = Math.max(1, Date.now() - t0);
        if (!res.ok || res.status < 200 || res.status >= 300) {
            return { ok: false, error: res.error || `HTTP ${res.status || "?"}` };
        }
        const mbps = round((payloadBytes * 8) / (durationMs / 1000) / 1e6, 2);
        const mBps = round(payloadBytes / (durationMs / 1000) / (1024 * 1024), 2);
        return { ok: true, bytes: payloadBytes, durationMs, mbps, mBps };
    });
}

function buildPayload(size) {
    let chunk = "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ-_";
    while (chunk.length < size) chunk += chunk;
    return chunk.slice(0, size);
}

function byteLength(body) {
    if (!body) return 0;
    if (typeof body === "string") return body.length;
    if (typeof body.byteLength === "number") return body.byteLength;
    if (typeof body.length === "number") return body.length;
    return 0;
}

function renderSpeedHtml(m, down, up, totalMs) {
    const dlBar = m.downloadMbps !== null ? Math.min(100, Math.round((m.downloadMbps / 200) * 100)) : 0;
    const ulBar = m.uploadMbps !== null ? Math.min(100, Math.round((m.uploadMbps / 100) * 100)) : 0;
    const ttfbText = m.ttfbMinMs !== null
        ? `${m.ttfbMinMs} ms`
        : "失败";
    const ttfbSub = m.ttfbAvgMs !== null
        ? `均值 ${m.ttfbAvgMs} ms${m.jitterMs !== null ? ` · 抖动 ${m.jitterMs} ms` : ""}${m.colo ? ` · 边缘 ${esc(m.colo)}` : ""}`
        : "无法连通 Cloudflare 443";

    const dlMain = down.ok ? `${m.downloadMbps.toFixed(1)} Mbps` : "未完成";
    const dlSub = down.ok
        ? `${m.downloadMBps.toFixed(2)} MB/s · ${fmtBytes(m.downloadBytes)} / ${m.downloadDurationMs} ms`
        : esc(down.error || "下载失败");

    const ulMain = up.ok ? `${m.uploadMbps.toFixed(1)} Mbps` : "未完成";
    const ulSub = up.ok
        ? `${m.uploadMBps.toFixed(2)} MB/s · ${fmtBytes(m.uploadBytes)} / ${m.uploadDurationMs} ms`
        : esc(up.error || "上传失败");

    return [
        `<div class="ipq-grid3">`,
        `<div class="ipq-kpi"><div class="ipq-kpi-l">下载速率</div><div class="ipq-kpi-v ipq-accent">${dlMain}</div><div class="ipq-bar"><i style="width:${dlBar}%;background:#0A84FF"></i></div><div class="ipq-kpi-s">${dlSub}</div></div>`,
        `<div class="ipq-kpi"><div class="ipq-kpi-l">上传速率</div><div class="ipq-kpi-v ipq-good">${ulMain}</div><div class="ipq-bar"><i style="width:${ulBar}%;background:#30D158"></i></div><div class="ipq-kpi-s">${ulSub}</div></div>`,
        `<div class="ipq-kpi"><div class="ipq-kpi-l">首包延迟 TTFB</div><div class="ipq-kpi-v">${ttfbText}</div><div class="ipq-kpi-s">${ttfbSub}</div></div>`,
        `</div>`,
        `<div class="ipq-note">基于 Cloudflare 443 单流自适应采样（总耗时 ${totalMs} ms），反映单连接突发吞吐能力。</div>`,
    ].join("");
}

function httpRequest(method, options) {
    return new Promise((resolve) => {
        const fn = method === "POST" ? $httpClient.post : $httpClient.get;
        let settled = false;
        const guardMs = Math.max(600, Number(options.timeout || 2000) + 500);
        const timer = setTimeout(() => {
            if (settled) return;
            settled = true;
            resolve({ ok: false, status: 0, headers: {}, body: "", error: "请求超时" });
        }, guardMs);

        try {
            fn(options, (error, response, body) => {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                if (error) {
                    return resolve({ ok: false, status: 0, headers: {}, body: "", error: String(error) });
                }
                const status = Number((response && (response.status || response.statusCode)) || 0);
                resolve({
                    ok: true,
                    status,
                    headers: (response && response.headers) || {},
                    body: body || "",
                    error: "",
                });
            });
        } catch (err) {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            resolve({ ok: false, status: 0, headers: {}, body: "", error: err && err.message ? err.message : String(err) });
        }
    });
}

function readSession() {
    try {
        const raw = $persistentStore.read(SESSION_KEY);
        return raw ? JSON.parse(raw) : null;
    } catch (_) {
        return null;
    }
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

function headerValue(headers, target) {
    if (!headers || typeof headers !== "object") return "";
    const lower = target.toLowerCase();
    const keys = Object.keys(headers);
    for (let i = 0; i < keys.length; i += 1) {
        if (keys[i].toLowerCase() === lower) return String(headers[keys[i]] || "");
    }
    return "";
}

function fmtBytes(bytes) {
    if (bytes >= 1048576) return `${(bytes / 1048576).toFixed(2)} MB`;
    if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
    return `${bytes} B`;
}

function round(n, digits) {
    const f = Math.pow(10, digits);
    return Math.round(n * f) / f;
}

function esc(str) {
    return String(str || "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;");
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
