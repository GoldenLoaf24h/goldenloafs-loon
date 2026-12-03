/**
 * 节点检测 · 443 HTTPS 极速自适应测速模块
 *
 * 优先采用 Cloudflare 443 边缘节点，不可达（如 CF Workers 节点或线路受限）时自动切换非 CF 备选端点：
 * 1) 并发探测 Cloudflare 443 与 Google 204 首包延迟，按连通性选路并计算抖动
 * 2) 自适应二进制下载：先测 128 KB，高速节点自动升级 512 KB / 1 MB；主链路失败自动回退 Google Edge / Fastly
 * 3) 自适应上传：先测 64 KB，高速节点自动升级 256 KB；主链路失败自动回退 Google Edge / httpbingo / httpbin
 *
 * @Project: GoldenLoaf's Loon (https://github.com/GoldenLoaf24h/goldenloafs-loon)
 * @Version: 1.2.0
 */

"use strict";

const VERSION = "1.2.0";
const SESSION_KEY = "myloon.ipq.session";
const SESSION_TTL_MS = 30 * 60 * 1000;
const TOTAL_BUDGET_MS = 15500;
const TTFB_TIMEOUT_MS = 2600;
const SMALL_DL_BYTES = 131072;
const MED_DL_BYTES = 524288;
const LARGE_DL_BYTES = 1048576;
const SMALL_UL_BYTES = 65536;
const LARGE_UL_BYTES = 262144;
const USER_AGENT = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.4 Mobile/15E148 Safari/604.1";

const PROVIDER_LABELS = {
    cf: "Cloudflare 443",
    google: "Google Edge 443",
    fastly: "Fastly CDN 443",
    httpbingo: "Fly.io 443",
    httpbin: "AWS 443",
    gstatic: "Google Edge 443",
};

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

    // 1) Parallel TTFB & route selection (Cloudflare primary + Google 204 non-CF fallback)
    const route = await selectTtfbProvider(node, Math.min(TTFB_TIMEOUT_MS, Math.max(1200, remaining())));
    const okTtfbs = route.samples.slice();
    let ttfbProvider = route.provider;
    if (ttfbProvider === "google" && okTtfbs.length === 1 && remaining() > 5500) {
        const second = await probeGoogleTtfb(node, Math.min(1800, remaining()));
        if (second.ok) okTtfbs.push(second);
    }

    const ttfbMsList = okTtfbs.map((p) => p.ms);
    const ttfbMin = ttfbMsList.length ? Math.min(...ttfbMsList) : null;
    const ttfbAvg = ttfbMsList.length
        ? Math.round(ttfbMsList.reduce((a, b) => a + b, 0) / ttfbMsList.length)
        : null;
    const ttfbJitter = ttfbMsList.length >= 2
        ? Math.abs(ttfbMsList[0] - ttfbMsList[1])
        : null;
    const colo = (okTtfbs.find((p) => p.colo) || {}).colo || "";
    const ttfbError = ttfbMin !== null ? "" : (route.error || "无法连通测速端点");

    // 2) Adaptive download test
    let down = { ok: false, error: ttfbProvider ? "时间预算不足，跳过下载" : "测速节点不可达" };
    if (ttfbProvider && remaining() >= 1500) {
        const dlFirstTimeout = Math.min(5000, Math.max(2200, remaining() - 4500));
        if (ttfbProvider === "cf") {
            down = await measureDownload(node, "cf", SMALL_DL_BYTES, dlFirstTimeout);
            if (down.ok && down.durationMs < 400 && remaining() >= 5500) {
                const nextBytes = down.durationMs < 220 ? LARGE_DL_BYTES : MED_DL_BYTES;
                const upgraded = await measureDownload(node, "cf", nextBytes, Math.min(3800, remaining() - 4000));
                if (upgraded.ok) down = upgraded;
            } else if (!down.ok && remaining() >= 2600) {
                const googleDown = await measureDownload(node, "google", SMALL_DL_BYTES, Math.min(4200, Math.max(2000, remaining() - 3200)));
                if (googleDown.ok) {
                    down = googleDown;
                } else if (remaining() >= 2200) {
                    const fastlyDown = await measureDownload(node, "fastly", SMALL_DL_BYTES, Math.min(4200, Math.max(1800, remaining() - 2600)));
                    if (fastlyDown.ok) down = fastlyDown;
                }
            }
        } else {
            down = await measureDownload(node, "google", SMALL_DL_BYTES, dlFirstTimeout);
            if (down.ok && down.durationMs < 400 && remaining() >= 5500) {
                const nextBytes = down.durationMs < 220 ? LARGE_DL_BYTES : MED_DL_BYTES;
                const upgraded = await measureDownload(node, "google", nextBytes, Math.min(3800, remaining() - 4000));
                if (upgraded.ok) down = upgraded;
            } else if (!down.ok && remaining() >= 2400) {
                const fastlyDown = await measureDownload(node, "fastly", SMALL_DL_BYTES, Math.min(4500, Math.max(2000, remaining() - 3000)));
                if (fastlyDown.ok) down = fastlyDown;
            }
        }
    }

    // 3) Adaptive upload test
    let up = { ok: false, error: ttfbProvider ? "时间预算不足，跳过上传" : "测速节点不可达" };
    if (ttfbProvider && remaining() >= 1300) {
        const ulFirstTimeout = Math.min(4800, remaining());
        const useCfUpload = ttfbProvider === "cf" && (!down.ok || down.provider === "cf");
        if (useCfUpload) {
            up = await measureUpload(node, "cf", SMALL_UL_BYTES, ulFirstTimeout);
            if (up.ok && up.durationMs < 380 && remaining() >= 2600) {
                const upgraded = await measureUpload(node, "cf", LARGE_UL_BYTES, Math.min(3400, remaining()));
                if (upgraded.ok) up = upgraded;
            } else if (!up.ok && remaining() >= 2000) {
                const gstaticUp = await measureUpload(node, "gstatic", SMALL_UL_BYTES, Math.min(3600, remaining()));
                if (gstaticUp.ok) {
                    up = gstaticUp;
                } else if (remaining() >= 1800) {
                    const fallbackUp = await measureUpload(node, "httpbingo", SMALL_UL_BYTES, Math.min(3600, remaining()));
                    if (fallbackUp.ok) up = fallbackUp;
                }
            }
        } else {
            up = await measureUpload(node, "gstatic", SMALL_UL_BYTES, Math.min(4200, remaining()));
            if (up.ok && up.durationMs < 380 && remaining() >= 2600) {
                const upgraded = await measureUpload(node, "gstatic", LARGE_UL_BYTES, Math.min(3400, remaining()));
                if (upgraded.ok) up = upgraded;
            } else if (!up.ok && remaining() >= 2000) {
                const backupUp = await measureUpload(node, "httpbingo", SMALL_UL_BYTES, Math.min(3800, remaining()));
                if (backupUp.ok) {
                    up = backupUp;
                } else if (remaining() >= 1800) {
                    const awsUp = await measureUpload(node, "httpbin", SMALL_UL_BYTES, Math.min(3400, remaining()));
                    if (awsUp.ok) up = awsUp;
                }
            }
        }
    }

    const totalMs = Date.now() - startedAt;
    const usedFallback = ttfbProvider === "google" || (down.ok && down.provider !== "cf") || (up.ok && up.provider !== "cf");
    const metrics = {
        colo,
        provider: ttfbProvider || "none",
        usedFallback,
        ttfbMinMs: ttfbMin,
        ttfbAvgMs: ttfbAvg,
        jitterMs: ttfbJitter,
        downloadMbps: down.ok ? down.mbps : null,
        downloadMBps: down.ok ? down.mBps : null,
        downloadBytes: down.ok ? down.bytes : 0,
        downloadDurationMs: down.ok ? down.durationMs : null,
        downloadProvider: down.ok ? down.provider : "",
        uploadMbps: up.ok ? up.mbps : null,
        uploadMBps: up.ok ? up.mBps : null,
        uploadBytes: up.ok ? up.bytes : 0,
        uploadDurationMs: up.ok ? up.durationMs : null,
        uploadProvider: up.ok ? up.provider : "",
    };

    const html = renderSpeedHtml(metrics, down, up, totalMs, ttfbError);
    const headerLabel = !ttfbProvider ? "443 测速" : (usedFallback ? "非 CF 备选 443" : "Cloudflare 443");
    const textLines = [
        `【HTTPS 极速测速 (${headerLabel})】`,
        `TTFB: ${ttfbMin !== null ? `${ttfbMin}ms (均值 ${ttfbAvg}ms${ttfbJitter !== null ? ` / 抖动 ${ttfbJitter}ms` : ""})` : ttfbError}${colo ? ` · 接入 ${colo}` : ""}`,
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

function selectTtfbProvider(node, timeout) {
    return new Promise((resolve) => {
        const cfResults = [];
        let googleResult = null;
        let done = false;
        let graceTimer = null;
        let googleGraceTimer = null;

        const finish = (provider, samples, error) => {
            if (done) return;
            done = true;
            if (graceTimer) clearTimeout(graceTimer);
            if (googleGraceTimer) clearTimeout(googleGraceTimer);
            resolve({ provider, samples, error: error || "" });
        };

        const evaluate = () => {
            if (done) return;
            const okCf = cfResults.filter((p) => p.ok);
            if (cfResults.length === 2 && okCf.length > 0) {
                return finish("cf", okCf);
            }
            if (cfResults.length === 1 && okCf.length === 1 && !graceTimer) {
                graceTimer = setTimeout(() => {
                    const latestOk = cfResults.filter((p) => p.ok);
                    if (latestOk.length > 0) finish("cf", latestOk);
                }, 650);
            }
            if (googleResult && googleResult.ok && okCf.length === 0 && !googleGraceTimer) {
                googleGraceTimer = setTimeout(() => {
                    const latestOk = cfResults.filter((p) => p.ok);
                    if (latestOk.length > 0) finish("cf", latestOk);
                    else finish("google", [googleResult]);
                }, 750);
            }
            if (cfResults.length === 2 && okCf.length === 0 && googleResult) {
                if (googleResult.ok) return finish("google", [googleResult]);
                return finish(null, [], googleResult.error || (cfResults[0] && cfResults[0].error) || "无法连通测速端点");
            }
        };

        const onCf = (res) => {
            cfResults.push(res);
            evaluate();
        };

        probeCfTtfb(node, timeout).then(onCf);
        probeCfTtfb(node, timeout).then(onCf);
        probeGoogleTtfb(node, timeout).then((res) => {
            googleResult = res;
            evaluate();
        });
    });
}

function probeCfTtfb(node, timeout) {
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
            return { ok: false, error: humanizeSpeedError(res.error || `HTTP ${res.status || "?"}`, true) };
        }
        const cfRay = headerValue(res.headers, "cf-ray");
        const colo = cfRay && cfRay.includes("-") ? cfRay.split("-").pop() : "";
        return { ok: true, provider: "cf", ms, colo };
    });
}

function probeGoogleTtfb(node, timeout) {
    const t0 = Date.now();
    const url = `https://www.gstatic.com/generate_204?r=${t0}-${Math.random().toString(36).slice(2, 7)}`;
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
            return { ok: false, error: humanizeSpeedError(res.error || `HTTP ${res.status || "?"}`, false) };
        }
        return { ok: true, provider: "google", ms, colo: "" };
    });
}

function measureDownload(node, provider, expectedBytes, timeout) {
    const t0 = Date.now();
    const nonce = `${t0}-${Math.random().toString(36).slice(2, 7)}`;
    const isCf = provider === "cf";
    const headers = {
        "User-Agent": USER_AGENT,
        "Accept-Encoding": "identity",
        "Cache-Control": "no-cache",
    };
    let url;
    if (provider === "cf") {
        url = `https://speed.cloudflare.com/__down?bytes=${expectedBytes}&r=${nonce}`;
    } else if (provider === "fastly") {
        url = `https://fastly.jsdelivr.net/npm/three@0.170.0/build/three.module.min.js?r=${nonce}`;
        headers.Range = `bytes=0-${expectedBytes - 1}`;
    } else {
        url = `https://dl.google.com/chrome/mac/universal/stable/GGRO/googlechrome.dmg?r=${nonce}`;
        headers.Range = `bytes=0-${expectedBytes - 1}`;
    }

    return httpRequest("GET", {
        url,
        node,
        timeout,
        "binary-mode": true,
        headers,
    }).then((res) => {
        const durationMs = Math.max(1, Date.now() - t0);
        if (!res.ok || res.status < 200 || res.status >= 300) {
            return { ok: false, provider, error: humanizeSpeedError(res.error || `HTTP ${res.status || "?"}`, isCf) };
        }
        const actualBytes = byteLength(res.body);
        if (actualBytes < expectedBytes * 0.9) {
            return { ok: false, provider, error: `返回体不完整 (${fmtBytes(actualBytes)}/${fmtBytes(expectedBytes)})` };
        }
        const mbps = round((actualBytes * 8) / (durationMs / 1000) / 1e6, 2);
        const mBps = round(actualBytes / (durationMs / 1000) / (1024 * 1024), 2);
        return { ok: true, provider, bytes: actualBytes, durationMs, mbps, mBps };
    });
}

function measureUpload(node, provider, payloadBytes, timeout) {
    const payload = buildPayload(payloadBytes);
    const t0 = Date.now();
    const nonce = `${t0}-${Math.random().toString(36).slice(2, 7)}`;
    const isCf = provider === "cf";
    let url;
    if (provider === "cf") {
        url = `https://speed.cloudflare.com/__up?r=${nonce}`;
    } else if (provider === "httpbin") {
        url = `https://httpbin.org/status/204?r=${nonce}`;
    } else if (provider === "gstatic") {
        url = `https://www.gstatic.com/generate_204?r=${nonce}`;
    } else {
        url = `https://httpbingo.org/status/204?r=${nonce}`;
    }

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
            return { ok: false, provider, error: humanizeSpeedError(res.error || `HTTP ${res.status || "?"}`, isCf) };
        }
        const mbps = round((payloadBytes * 8) / (durationMs / 1000) / 1e6, 2);
        const mBps = round(payloadBytes / (durationMs / 1000) / (1024 * 1024), 2);
        return { ok: true, provider, bytes: payloadBytes, durationMs, mbps, mBps };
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

function renderSpeedHtml(m, down, up, totalMs, ttfbError) {
    const ttfbText = m.ttfbMinMs !== null
        ? `${m.ttfbMinMs} ms`
        : "失败";
    const ttfbSub = m.ttfbAvgMs !== null
        ? `均值 ${m.ttfbAvgMs} ms${m.jitterMs !== null ? ` · 抖动 ${m.jitterMs} ms` : ""}${m.colo ? ` · 边缘 ${esc(m.colo)}` : (m.provider === "google" ? " · Google 204" : "")}`
        : esc(ttfbError || "无法连通测速端点");

    const dlMain = down.ok ? `${m.downloadMbps.toFixed(1)} Mbps` : "未完成";
    const dlClass = down.ok ? "ipq-accent" : "ipq-txt-bad";
    const dlSub = down.ok
        ? `${m.downloadMBps.toFixed(2)} MB/s · ${fmtBytes(m.downloadBytes)} / ${m.downloadDurationMs} ms${m.downloadProvider && m.downloadProvider !== "cf" ? ` · ${esc(PROVIDER_LABELS[m.downloadProvider] || m.downloadProvider)}` : ""}`
        : esc(down.error || "下载失败");

    const ulMain = up.ok ? `${m.uploadMbps.toFixed(1)} Mbps` : "未完成";
    const ulClass = up.ok ? "ipq-good" : "ipq-txt-bad";
    const ulSub = up.ok
        ? `${m.uploadMBps.toFixed(2)} MB/s · ${fmtBytes(m.uploadBytes)} / ${m.uploadDurationMs} ms${m.uploadProvider && m.uploadProvider !== "cf" ? ` · ${esc(PROVIDER_LABELS[m.uploadProvider] || m.uploadProvider)}` : ""}`
        : esc(up.error || "上传失败");

    const ttfbClass = m.ttfbMinMs !== null ? "" : "ipq-txt-bad";
    const sourceParts = [];
    if (m.downloadProvider && PROVIDER_LABELS[m.downloadProvider]) sourceParts.push(PROVIDER_LABELS[m.downloadProvider]);
    if (m.uploadProvider && PROVIDER_LABELS[m.uploadProvider] && !sourceParts.includes(PROVIDER_LABELS[m.uploadProvider])) {
        sourceParts.push(PROVIDER_LABELS[m.uploadProvider]);
    }
    const sourceDesc = m.provider === "none"
        ? `Cloudflare 与非 CF 备选测速端点均未响应（总耗时 ${totalMs} ms），请检查节点连通性。`
        : (m.usedFallback
            ? `Cloudflare 不可达或超时，已自动切换非 CF 备选测速（${sourceParts.join(" / ") || "Google Edge"}，总耗时 ${totalMs} ms）。`
            : `基于 Cloudflare 443 单流自适应采样（总耗时 ${totalMs} ms），反映单连接突发吞吐能力。`);

    return [
        `<div class="ipq-grid3">`,
        `<div class="ipq-kpi"><div class="ipq-kpi-l">下载速率</div><div class="ipq-kpi-v ${dlClass}">${dlMain}</div><div class="ipq-kpi-s">${dlSub}</div></div>`,
        `<div class="ipq-kpi"><div class="ipq-kpi-l">上传速率</div><div class="ipq-kpi-v ${ulClass}">${ulMain}</div><div class="ipq-kpi-s">${ulSub}</div></div>`,
        `<div class="ipq-kpi"><div class="ipq-kpi-l">首包延迟 TTFB</div><div class="ipq-kpi-v ${ttfbClass}">${ttfbText}</div><div class="ipq-kpi-s">${ttfbSub}</div></div>`,
        `</div>`,
        `<div class="ipq-note">${sourceDesc}</div>`,
    ].join("");
}

function humanizeSpeedError(err, isCf) {
    const text = String(err || "").trim();
    if (!text) return "连接失败";
    if (/超时|timeout|timed out|Code=1\b|Code=-1001/i.test(text)) {
        return isCf ? "Cloudflare 请求超时" : "请求超时";
    }
    if (/Code=-1200|Code=-1202|ssl|tls|cert/i.test(text)) {
        return isCf ? "Cloudflare TLS 握手失败" : "TLS 握手失败";
    }
    if (/HTTP\s+(403|503|52\d)/i.test(text)) {
        return isCf ? "Cloudflare 拒绝连接" : "测速节点拒绝请求";
    }
    if (/LNHTTPClientDomain|NSURLErrorDomain|HTTPClient request failed|Code=-100[459]|ECONN|reset|refused|socket|EOF|network/i.test(text)) {
        return isCf ? "节点无法连通 Cloudflare" : "连接被拒或中断";
    }
    return text.length > 36 ? `${text.slice(0, 35)}…` : text;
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
