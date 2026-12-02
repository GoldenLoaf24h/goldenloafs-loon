/**
 * 节点检测 · 深度网络 / BGP / PeeringDB / RPKI / 稳定性 / 三网探针模块
 *
 * 服务于 Safari 网页工作台 API：bgp / stability / inbound / ping / mtr
 * - 自动复用核心快照缓存中的出口 IP（免重复探测）
 * - BGP 集成 RIPEstat + PeeringDB 权威网络类型 + RPKI 路由签章校验
 * - Globalping 三网（电信 AS4134 / 联通 AS4837 / 移动 AS9808）快轮询，显著压缩等待时间
 *
 * @Project: GoldenLoaf's Loon (https://github.com/GoldenLoaf24h/goldenloafs-loon)
 * @Version: 1.1.2
 */

"use strict";

const VERSION = "1.1.2";
const SESSION_KEY = "myloon.ipq.session";
const CORE_CACHE_KEY = "myloon.ipq.core";
const SESSION_TTL_MS = 30 * 60 * 1000;
const USER_AGENT = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.4 Mobile/15E148 Safari/604.1";

const TITLES = {
    bgp: "BGP / PeeringDB / RPKI",
    stability: "HTTPS 连通与抖动",
    inbound: "三网入站路由 (Globalping)",
    ping: "三网探针 Ping (Globalping)",
    mtr: "三网探针 MTR (Globalping)",
};

const GLOBALPING_LOCATIONS = [
    { magic: "AS4134+China", limit: 1 },
    { magic: "AS4837+China", limit: 1 },
    { magic: "AS9808+China", limit: 1 },
];

const STABILITY_TARGETS = [
    { name: "Cloudflare 204", url: "https://cp.cloudflare.com/generate_204" },
    { name: "Google 204", url: "https://www.gstatic.com/generate_204" },
    { name: "Apple Captive", url: "https://captive.apple.com/hotspot-detect.html" },
];

const startedAt = Date.now();
const mod = normalizeArg(typeof $argument !== "undefined" ? $argument : "") || "bgp";
const url = typeof $request !== "undefined" && $request && $request.url ? String($request.url) : "";
const runId = queryValue(url, "run");
const maskIP = queryValue(url, "mask") === "1";

main().catch((err) => {
    respondJson(500, {
        ok: false,
        module: mod,
        title: TITLES[mod] || "网络检测",
        durationMs: Date.now() - startedAt,
        error: err && err.message ? err.message : String(err || "检测异常"),
    });
});

async function main() {
    const session = readJsonStore(SESSION_KEY);
    if (!session || !session.node || !runId || runId !== session.id) {
        return respondJson(409, { ok: false, module: mod, title: TITLES[mod] || mod, error: "检测会话无效，请返回 Loon 重新启动" });
    }
    if (Date.now() - Number(session.createdAt || 0) > SESSION_TTL_MS) {
        return respondJson(410, { ok: false, module: mod, title: TITLES[mod] || mod, error: "检测会话已过期，请返回 Loon 重新启动" });
    }

    if (mod === "stability") {
        const out = await runStability(session.node);
        return respondJson(200, {
            ok: true, module: mod, title: TITLES[mod], version: VERSION, node: session.node,
            durationMs: Date.now() - startedAt, html: out.html, text: out.text, samples: out.samples,
        });
    }

    const ip = await resolveTargetIp(session);
    if (!isIPv4(ip)) {
        return respondJson(502, { ok: false, module: mod, title: TITLES[mod] || mod, error: "未能获取节点 IPv4 出口" });
    }

    let out;
    if (mod === "bgp") out = await runBgp(ip, session);
    else if (mod === "ping") out = await runGlobalping("ping", ip, { packets: 3 });
    else if (mod === "mtr") out = await runGlobalping("mtr", ip, { protocol: "ICMP", packets: 3 });
    else out = await runGlobalping("traceroute", ip, { protocol: "ICMP" });

    respondJson(200, {
        ok: true,
        module: mod,
        title: TITLES[mod] || mod,
        version: VERSION,
        node: session.node,
        ip: maskIP ? maskIPAddress(ip) : ip,
        durationMs: Date.now() - startedAt,
        html: out.html,
        text: out.text,
    });
}

async function resolveTargetIp(session) {
    const cached = readJsonStore(CORE_CACHE_KEY);
    if (cached && cached.sessionId === session.id && cached.report && isIPv4(cached.report.ip)) {
        return cached.report.ip;
    }
    const probes = [
        req("GET", "https://api4.ipify.org?format=json", session.node, 3000).then((r) => {
            const j = r.ok ? safeJson(r.body) : null;
            return j && isIPv4(j.ip) ? j.ip : "";
        }),
        req("GET", "https://v4.ident.me/", session.node, 3000).then((r) => {
            const s = r.ok ? String(r.body || "").trim() : "";
            return isIPv4(s) ? s : "";
        }),
        req("GET", "https://1.1.1.1/cdn-cgi/trace", session.node, 2200).then((r) => {
            const m = r.ok ? r.body.match(/^ip=([^\s]+)$/m) : null;
            return m && isIPv4(m[1].trim()) ? m[1].trim() : "";
        }),
    ];
    return new Promise((resolve) => {
        let pending = probes.length;
        let done = false;
        probes.forEach((p) => p.then((ip) => {
            if (!done && ip) { done = true; resolve(ip); return; }
            pending -= 1;
            if (!done && pending === 0) resolve("");
        }, () => {
            pending -= 1;
            if (!done && pending === 0) resolve("");
        }));
    });
}

// ============================================================================
// BGP + PeeringDB + RPKI
// ============================================================================

async function runBgp(ip, session) {
    const cached = readJsonStore(CORE_CACHE_KEY);
    const coreRep = cached && cached.sessionId === session.id && cached.report ? cached.report : null;
    const cachedAsn = coreRep && coreRep.identity && coreRep.identity.asn
        ? String(coreRep.identity.asn).replace(/^AS/i, "").trim()
        : "";
    const cachedOrg = coreRep && coreRep.identity ? cleanStr(coreRep.identity.org) : "";
    const cachedCidr = coreRep && coreRep.dnsbl && coreRep.dnsbl.rdap ? cleanStr(coreRep.dnsbl.rdap.cidr) : "";

    // Wave 1: Query RIPEstat network-info + PeeringDB (cached ASN) in parallel
    const [netRes, pdbEarlyRes, rpkiEarlyRes] = await Promise.all([
        req("GET", `https://stat.ripe.net/data/network-info/data.json?resource=${encodeURIComponent(ip)}`, "DIRECT", 3000),
        /^\d+$/.test(cachedAsn)
            ? req("GET", `https://www.peeringdb.com/api/net?asn=${encodeURIComponent(cachedAsn)}&fields=id,name,asn,info_type,info_types,info_scope,info_traffic,policy_general`, "DIRECT", 3000)
            : Promise.resolve({ ok: false }),
        /^\d+$/.test(cachedAsn) && cachedCidr
            ? req("GET", `https://stat.ripe.net/data/rpki-validation/data.json?resource=${encodeURIComponent(cachedAsn)}&prefix=${encodeURIComponent(cachedCidr)}`, "DIRECT", 3000)
            : Promise.resolve({ ok: false }),
    ]);

    const netJson = safeJson(netRes.body);
    const prefix = (netJson && netJson.data ? cleanStr(netJson.data.prefix) : "") || cachedCidr;
    const asns = netJson && netJson.data && Array.isArray(netJson.data.asns)
        ? netJson.data.asns.map((a) => String(a).replace(/^AS/i, "")).filter((a) => /^\d+$/.test(a))
        : [];
    const primaryAsn = asns[0] || cachedAsn;

    if (!prefix && !primaryAsn) {
        return {
            html: `<div class="ipq-warn">RIPEstat 未返回 BGP 前缀（${esc(netRes.error || "接口超时")}）</div>`,
            text: "【BGP】未返回前缀",
        };
    }

    // Wave 2 (only if cache missed or BGP prefix differs from RDAP block)
    const needPdb = primaryAsn && primaryAsn !== cachedAsn;
    const needRpki = primaryAsn && prefix && !(primaryAsn === cachedAsn && prefix === cachedCidr && rpkiEarlyRes.ok);
    const [pdbLateRes, rpkiLateRes] = (needPdb || needRpki)
        ? await Promise.all([
            needPdb
                ? req("GET", `https://www.peeringdb.com/api/net?asn=${encodeURIComponent(primaryAsn)}&fields=id,name,asn,info_type,info_types,info_scope,info_traffic,policy_general`, "DIRECT", 2500)
                : Promise.resolve(pdbEarlyRes),
            needRpki
                ? req("GET", `https://stat.ripe.net/data/rpki-validation/data.json?resource=${encodeURIComponent(primaryAsn)}&prefix=${encodeURIComponent(prefix)}`, "DIRECT", 2500)
                : Promise.resolve(rpkiEarlyRes),
        ])
        : [pdbEarlyRes, rpkiEarlyRes];

    const rpki = safeJson(rpkiLateRes.body);
    const pdb = safeJson(pdbLateRes.body);

    const rpkiStatus = rpki && rpki.data ? cleanStr(rpki.data.status) : "";
    const pdbNet = pdb && Array.isArray(pdb.data) && pdb.data[0] ? pdb.data[0] : null;
    const holder = (pdbNet && cleanStr(pdbNet.name)) || cachedOrg || "";
    const pdbType = pdbNet
        ? (Array.isArray(pdbNet.info_types) && pdbNet.info_types.length ? pdbNet.info_types.join(" / ") : cleanStr(pdbNet.info_type))
        : "";

    const rpkiCls = rpkiStatus === "valid" ? "ok" : rpkiStatus === "invalid" ? "bad" : "muted";
    const rpkiText = rpkiStatus === "valid" ? "Valid (ROA 有效)" : rpkiStatus === "invalid" ? "Invalid (劫持风险)" : (rpkiStatus || "未注册/超时");

    const html = [
        `<div class="ipq-kpi-grid">`,
        `<div class="ipq-kpi"><div class="ipq-kpi-l">BGP 宣告前缀</div><div class="ipq-kpi-v ipq-v-sm">${esc(prefix || "未返回")}</div><div class="ipq-kpi-s">AS${esc(primaryAsn || "-")}</div></div>`,
        `<div class="ipq-kpi"><div class="ipq-kpi-l">PeeringDB 网络类型</div><div class="ipq-kpi-v ipq-v-sm">${esc(pdbType || "未收录")}</div><div class="ipq-kpi-s">${esc(pdbNet ? (pdbNet.info_scope || pdbNet.policy_general || "") : "小众或未登记 ASN")}</div></div>`,
        `<div class="ipq-kpi"><div class="ipq-kpi-l">RPKI 路由签章</div><div class="ipq-kpi-v ipq-v-sm"><span class="ipq-badge ipq-b-${rpkiCls}">${esc(rpkiText)}</span></div><div class="ipq-kpi-s">${esc(cachedCidr && prefix && cachedCidr !== prefix ? `RDAP ${cachedCidr}` : "RIPEstat ROA")}</div></div>`,
        `</div>`,
        `<div class="ipq-kv-list">`,
        kv("宣告机构", holder || "未知"),
        pdbNet ? kv("PeeringDB 规模", `${pdbNet.info_traffic || "-"} · 对等策略 ${pdbNet.policy_general || "-"}`) : "",
        cachedCidr ? kv("RIR 分配段", cachedCidr) : "",
        `</div>`,
        `<div class="ipq-note">PeeringDB 为自治系统自报属性：Cable/DSL/ISP 指向消费级宽带，NSP/Content 多指向托管或云网。</div>`,
    ].join("");

    const text = [
        `【BGP / PeeringDB / RPKI】前缀 ${prefix || "-"} · AS${primaryAsn || "-"} (${holder || "未知"})`,
        `PeeringDB 类型: ${pdbType || "未收录"} | RPKI: ${rpkiText}`,
    ].join("\n");
    return { html, text };
}

// ============================================================================
// HTTPS Stability (2-round parallel 204 probes)
// ============================================================================

async function runStability(node) {
    const round1 = await Promise.all(STABILITY_TARGETS.map((t) => probe204(node, t)));
    const round2 = await Promise.all(STABILITY_TARGETS.map((t) => probe204(node, t)));
    const samples = STABILITY_TARGETS.map((target, index) => ({
        name: target.name,
        ms: [round1[index], round2[index]].map((probe) => probe.ok ? probe.ms : null),
    }));

    const rows = STABILITY_TARGETS.map((t, i) => {
        const samples = [round1[i], round2[i]];
        const ok = samples.filter((s) => s.ok);
        const avg = ok.length ? Math.round(ok.reduce((a, b) => a + b.ms, 0) / ok.length) : null;
        const jitter = ok.length === 2 ? Math.abs(ok[0].ms - ok[1].ms) : null;
        return { name: t.name, okCount: ok.length, avg, jitter, err: ok.length ? "" : (samples[0].error || "失败") };
    });

    const totalOk = rows.reduce((a, r) => a + r.okCount, 0);
    const trs = rows.map((r) => {
        const cls = r.okCount === 2 ? "ok" : r.okCount === 1 ? "warn" : "bad";
        return `<tr><td><strong>${esc(r.name)}</strong></td><td><span class="ipq-badge ipq-b-${cls}">${r.okCount}/2 成功</span></td><td>${r.avg !== null ? `${r.avg} ms` : esc(r.err)}</td><td>${r.jitter !== null ? `±${r.jitter} ms` : "-"}</td></tr>`;
    }).join("");

    const html = [
        `<div class="ipq-banner"><strong>端到端 HTTPS 连通率：${totalOk}/6</strong>（2 轮并发无缓存 204 采样）</div>`,
        `<table class="ipq-tbl"><thead><tr><th>目标</th><th>状态</th><th>均值 RTT</th><th>抖动</th></tr></thead><tbody>${trs}</tbody></table>`,
    ].join("");
    const text = [
        `【HTTPS 稳定性】连通 ${totalOk}/6`,
        ...rows.map((r) => `  - ${r.name}: ${r.okCount}/2 · ${r.avg === null ? r.err : `${r.avg}ms${r.jitter !== null ? ` (抖动 ${r.jitter}ms)` : ""}`}`),
    ].join("\n");
    return { html, text, samples };
}

function probe204(node, target) {
    const t0 = Date.now();
    const sep = target.url.includes("?") ? "&" : "?";
    const u = `${target.url}${sep}t=${t0}-${Math.random().toString(36).slice(2, 6)}`;
    return req("GET", u, node, 1800, { "Cache-Control": "no-cache" }).then((r) => {
        const ms = Math.max(1, Date.now() - t0);
        if (r.ok && r.status >= 200 && r.status < 400) return { ok: true, ms, error: "" };
        return { ok: false, ms, error: r.error || `HTTP ${r.status}` };
    });
}

// ============================================================================
// Globalping China 3-Carrier Probes (Fast Poll)
// ============================================================================

async function runGlobalping(type, ip, measurementOptions) {
    const created = await req("POST", "https://api.globalping.io/v1/measurements", "DIRECT", 3000, {
        Accept: "application/json",
        "Content-Type": "application/json",
        "User-Agent": "myloon-ipquality-pro/1.0",
    }, JSON.stringify({
        type,
        target: ip,
        locations: GLOBALPING_LOCATIONS,
        measurementOptions: measurementOptions || {},
    }));

    const createJson = safeJson(created.body);
    if (!created.ok || !createJson || !createJson.id) {
        const errMsg = (createJson && createJson.error && createJson.error.message) || created.error || `HTTP ${created.status}`;
        return {
            html: `<div class="ipq-warn">Globalping 任务创建失败：${esc(errMsg)}</div>`,
            text: `【Globalping ${type}】创建失败: ${errMsg}`,
        };
    }

    const pollDelays = [550, 700, 900, 1100, 1200];
    let measurement = null;
    for (let i = 0; i < pollDelays.length; i += 1) {
        await sleep(pollDelays[i]);
        const polled = await req("GET", `https://api.globalping.io/v1/measurements/${encodeURIComponent(createJson.id)}`, "DIRECT", 2500, {
            Accept: "application/json",
            "User-Agent": "myloon-ipquality-pro/1.0",
        });
        const pj = safeJson(polled.body);
        if (pj && Array.isArray(pj.results)) {
            measurement = pj;
            if (pj.status !== "in-progress") break;
        }
    }

    if (!measurement || !Array.isArray(measurement.results)) {
        return {
            html: `<div class="ipq-warn">Globalping 探针结果未在时限内返回</div>`,
            text: `【Globalping ${type}】超时未返回`,
        };
    }

    const carrierName = (asn) => {
        const n = String(asn || "");
        if (n === "4134" || n === "4809") return "中国电信";
        if (n === "4837" || n === "9929") return "中国联通";
        if (n === "9808" || n === "58453") return "中国移动";
        return `AS${n || "?"}`;
    };

    const rows = measurement.results.map((entry) => {
        const p = entry.probe || {};
        const r = entry.result || {};
        const carrier = carrierName(p.asn);
        const loc = [p.city, p.state].filter(Boolean).join("·") || "中国";

        if (type === "ping") {
            const st = r.stats || {};
            const avg = typeof st.avg === "number" ? `${st.avg.toFixed(1)} ms` : "无响应";
            const loss = typeof st.loss === "number" ? `${st.loss.toFixed(0)}%` : "-";
            const cls = typeof st.avg === "number" && st.loss < 50 ? (st.avg < 120 ? "ok" : "warn") : "bad";
            return {
                carrier, loc, asn: `AS${p.asn || "?"}`, cls,
                summary: `${avg} / 丢包 ${loss}`,
                detail: typeof st.min === "number" ? `最小 ${st.min.toFixed(1)}ms · 最大 ${st.max.toFixed(1)}ms` : (r.status || ""),
            };
        }

        const hops = Array.isArray(r.hops) ? r.hops : [];
        const asns = [];
        hops.forEach((h) => {
            const list = Array.isArray(h.asn) ? h.asn : [];
            list.forEach((a) => {
                const tag = `AS${a}`;
                if (asns.indexOf(tag) === -1) asns.push(tag);
            });
        });
        const lastHop = hops.slice().reverse().find((h) => h && (h.resolvedAddress || (h.stats && typeof h.stats.avg === "number")));
        const reached = lastHop && lastHop.resolvedAddress === ip;
        const cls = reached ? "ok" : hops.length ? "warn" : "bad";
        return {
            carrier, loc, asn: `AS${p.asn || "?"}`, cls,
            summary: `${hops.length} 跳${reached ? " · 抵达目标" : " · 未达/禁 ICMP"}`,
            detail: asns.length ? `途径 ASN：${asns.slice(0, 8).join(" → ")}` : "无 ASN 路径数据",
        };
    });

    const cards = rows.map((x) =>
        `<div class="ipq-fcard"><div class="ipq-fcard-h"><span><strong>${esc(x.carrier)}</strong> (${esc(x.loc)})</span><span class="ipq-badge ipq-b-${x.cls}">${esc(x.summary)}</span></div><div class="ipq-fcard-b">${esc(x.detail)}</div></div>`
    ).join("");

    const html = [
        `<div class="ipq-fgrid">${cards || '<div class="ipq-warn">暂无可用中国探针</div>'}</div>`,
        `<div class="ipq-note">Globalping 为外部探针到出口 IP 的入站方向测量，不等同于机场节点回程。</div>`,
    ].join("");
    const text = [
        `【Globalping ${type}】`,
        ...rows.map((x) => `  - ${x.carrier} (${x.loc}): ${x.summary} · ${x.detail}`),
    ].join("\n");
    return { html, text };
}

// ============================================================================
// Helpers
// ============================================================================

function req(method, urlStr, node, timeout, extraHeaders, body) {
    return new Promise((resolve) => {
        const fn = method === "POST" ? $httpClient.post : $httpClient.get;
        const headers = Object.assign({ "User-Agent": USER_AGENT }, extraHeaders || {});
        const opts = { url: urlStr, node, timeout, headers };
        if (body !== undefined) opts.body = body;
        let settled = false;
        const timer = setTimeout(() => {
            if (settled) return;
            settled = true;
            resolve({ ok: false, status: 0, body: "", error: "超时" });
        }, Math.max(600, Number(timeout || 2500) + 350));

        try {
            fn(opts, (error, response, resBody) => {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                if (error) return resolve({ ok: false, status: 0, body: "", error: String(error).slice(0, 48) });
                const status = Number((response && (response.status || response.statusCode)) || 0);
                resolve({
                    ok: status >= 200 && status < 300,
                    status,
                    body: typeof resBody === "string" ? resBody : String(resBody || ""),
                    error: status >= 200 && status < 300 ? "" : `HTTP ${status}`,
                });
            });
        } catch (err) {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            resolve({ ok: false, status: 0, body: "", error: err && err.message ? err.message : String(err) });
        }
    });
}

function kv(k, v) { return `<div class="ipq-kv"><span class="ipq-k">${esc(k)}</span><span class="ipq-v">${esc(v)}</span></div>`; }
function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }
function normalizeArg(v) { return String(v || "").trim().replace(/^['"]|['"]$/g, "").toLowerCase(); }
function cleanStr(v) { const s = String(v === null || v === undefined ? "" : v).trim(); return /^(?:null|undefined|n\/a|-)$/i.test(s) ? "" : s; }
function isIPv4(v) { return /^(\d{1,3}\.){3}\d{1,3}$/.test(String(v || "")) && String(v).split(".").every((p) => Number(p) <= 255); }
function maskIPAddress(ip) { const p = String(ip).split("."); return p.length === 4 ? `${p[0]}.${p[1]}.*.*` : ip; }
function safeJson(t) { try { return JSON.parse(String(t || "")); } catch (_) { return null; } }
function esc(s) { return String(s || "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;"); }
function readJsonStore(k) { try { const r = $persistentStore.read(k); return r ? JSON.parse(r) : null; } catch (_) { return null; } }
function queryValue(u, key) {
    const q = String(u || "").split("?")[1] || "";
    const parts = q.split("&");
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
