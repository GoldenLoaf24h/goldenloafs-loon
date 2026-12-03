/**
 * 节点检测 · 深度网络 / BGP / PeeringDB / RPKI / 稳定性 / 三网探针模块
 *
 * 服务于 Safari 网页工作台 API：bgp / stability / inbound / ping / mtr
 * - 自动复用核心快照与预览缓存（免重复探测）
 * - BGP 集成 RIPEstat + PeeringDB 权威网络类型 + RPKI 路由签章校验
 * - 三网 Ping / 路由 / MTR 优先对节点真实入口（nodeInfo IP:Port）发起 TCP 探测，UDP 节点或失败时自动回退 ICMP
 * - Globalping 中国三网多探针并发采集，中位数聚合结果并过滤透明代理劫持探针与未完成探针
 *
 * @Project: GoldenLoaf's Loon (https://github.com/GoldenLoaf24h/goldenloafs-loon)
 * @Version: 2.0.0
 */

"use strict";

const VERSION = "2.0.0";
const SESSION_KEY = "myloon.ipq.session";
const CORE_CACHE_KEY = "myloon.ipq.core";
const PREVIEW_CACHE_KEY = "myloon.ipq.preview";
const SESSION_TTL_MS = 30 * 60 * 1000;
const SCRIPT_BUDGET_MS = 17500;
const USER_AGENT = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.4 Mobile/15E148 Safari/604.1";
const GLOBALPING_UA = "myloon-ipquality-pro/2.0";

const TITLES = {
    bgp: "BGP / PeeringDB / RPKI",
    stability: "HTTPS 连通与抖动",
    inbound: "三网入站路由",
    ping: "三网 Ping",
    mtr: "三网 MTR",
};

const CARRIER_ORDER = ["中国电信", "中国联通", "中国移动"];
const CT_ASNS = new Set(["4134", "4809", "4812", "23724", "58466", "134768", "141679"]);
const CU_ASNS = new Set(["4837", "9929", "4808", "17621", "17622", "17623"]);
const CM_ASNS = new Set(["9808", "58453", "56040", "56041", "56042", "56044", "56045", "56046", "56047", "56048", "24444", "24445"]);
const CITY_ZH = {
    Beijing: "北京", Shanghai: "上海", Guangzhou: "广州", Shenzhen: "深圳", Dongguan: "东莞",
    Wuhan: "武汉", Changsha: "长沙", Chengdu: "成都", Chongqing: "重庆", Nanning: "南宁",
    Guilin: "桂林", Fuzhou: "福州", Wuxi: "无锡", Wuhu: "芜湖", "Xi'an": "西安",
    Taishan: "台山", Nanchang: "南昌", Zhengzhou: "郑州", Puyang: "濮阳", Hangzhou: "杭州",
    Nanjing: "南京", Guiyang: "贵阳", Jinan: "济南", Ningbo: "宁波", Shiyan: "十堰",
};

const GLOBALPING_PING_LOCATIONS = [
    { magic: "AS4134+China", limit: 3 },
    { magic: "AS4837+China", limit: 3 },
    { magic: "China Mobile+China", limit: 3 },
];
const GLOBALPING_TRACE_LOCATIONS = [
    { magic: "AS4134+China", limit: 2 },
    { magic: "AS4837+China", limit: 2 },
    { magic: "China Mobile+China", limit: 2 },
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

    if (mod === "bgp") {
        const exitIp = await resolveExitIp(session);
        if (!isIPv4(exitIp)) {
            return respondJson(502, { ok: false, module: mod, title: TITLES[mod], error: "未能获取节点 IPv4 出口" });
        }
        const out = await runBgp(exitIp, session);
        return respondJson(200, {
            ok: true,
            module: mod,
            title: TITLES[mod],
            version: VERSION,
            node: session.node,
            ip: maskIP ? maskIPAddress(exitIp) : exitIp,
            durationMs: Date.now() - startedAt,
            html: out.html,
            text: out.text,
        });
    }

    const plan = await resolveProbePlan(session);
    if (!plan.targetIp) {
        return respondJson(502, { ok: false, module: mod, title: TITLES[mod] || mod, error: "未能获取节点入口或出口 IPv4 地址" });
    }

    const gpType = mod === "ping" ? "ping" : mod === "mtr" ? "mtr" : "traceroute";
    const out = await runGlobalpingPlan(gpType, plan, maskIP);
    respondJson(200, {
        ok: true,
        module: mod,
        title: TITLES[mod] || mod,
        version: VERSION,
        node: session.node,
        ip: maskIP ? maskIPAddress(plan.targetIp) : plan.targetIp,
        durationMs: Date.now() - startedAt,
        html: out.html,
        text: out.text,
        meta: out.meta,
    });
}

function readSessionCaches(session) {
    const cached = readJsonStore(CORE_CACHE_KEY);
    const coreRep = cached && cached.sessionId === session.id && cached.report ? cached.report : null;
    const preview = readJsonStore(PREVIEW_CACHE_KEY);
    const previewHit = preview && preview.sessionId === session.id && isIPv4(preview.ip) ? preview : null;
    return { coreRep, previewHit };
}

async function resolveExitIp(session) {
    const { coreRep, previewHit } = readSessionCaches(session);
    if (coreRep && isIPv4(coreRep.ip)) return coreRep.ip;
    if (previewHit && isIPv4(previewHit.ip)) return previewHit.ip;
    const probes = [
        req("GET", "https://my.ippure.com/v1/info", session.node, 3000, { Accept: "application/json", "User-Agent": "curl/8.7.1" }).then((r) => {
            const j = r.ok ? safeJson(r.body) : null;
            return j && isIPv4(j.ip) ? j.ip : "";
        }),
        req("GET", "https://api4.ipify.org?format=json", session.node, 2800).then((r) => {
            const j = r.ok ? safeJson(r.body) : null;
            return j && isIPv4(j.ip) ? j.ip : "";
        }),
        req("GET", "https://v4.ident.me/", session.node, 2800).then((r) => {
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

async function resolveHostIPv4(hostname) {
    const host = cleanStr(hostname).replace(/^\[|\]$/g, "");
    if (!host || host.includes(":")) return "";
    if (isPublicIPv4(host)) return host;
    if (isIPv4(host)) return "";
    const endpoints = [
        `https://223.5.5.5/resolve?name=${encodeURIComponent(host)}&type=A&short=1`,
        `https://223.6.6.6/resolve?name=${encodeURIComponent(host)}&type=A&short=1`,
    ];
    for (let i = 0; i < endpoints.length; i += 1) {
        const res = await req("GET", endpoints[i], "DIRECT", 1800, { Accept: "application/dns-json" });
        if (!res.ok) continue;
        const parsed = safeJson(res.body);
        if (Array.isArray(parsed)) {
            const found = parsed.find((item) => isPublicIPv4(item));
            if (found) return String(found).trim();
        } else if (parsed && Array.isArray(parsed.Answer)) {
            const ans = parsed.Answer.find((item) => Number(item.type) === 1 && isPublicIPv4(item.data));
            if (ans) return String(ans.data).trim();
        }
    }
    return "";
}

async function resolveProbePlan(session) {
    const { coreRep, previewHit } = readSessionCaches(session);
    let exitIp = (coreRep && isIPv4(coreRep.ip) ? coreRep.ip : "")
        || (previewHit && isIPv4(previewHit.ip) ? previewHit.ip : "");
    const exitCountry = cleanStr(
        (coreRep && coreRep.identity && coreRep.identity.countryCode)
        || (previewHit && previewHit.countryCode)
    ).toUpperCase();

    const nodeInfo = session && session.nodeInfo && typeof session.nodeInfo === "object" ? session.nodeInfo : null;
    const rawAddress = cleanStr(nodeInfo && nodeInfo.address);
    const portNum = nodeInfo && nodeInfo.port ? Number(nodeInfo.port) : 0;
    const port = Number.isInteger(portNum) && portNum >= 1 && portNum <= 65535 ? portNum : 0;
    const protoType = cleanStr(nodeInfo && nodeInfo.type).toLowerCase();
    const isUdpOnly = /^(?:hysteria2?|hy2|tuic|wireguard|wg|quic|masque)$/i.test(protoType);

    let entryIp = "";
    let entryCountry = "";
    if (coreRep && coreRep.entrance && isPublicIPv4(coreRep.entrance.ip)) {
        entryIp = coreRep.entrance.ip;
        entryCountry = cleanStr(coreRep.entrance.countryCode).toUpperCase();
    } else if (rawAddress) {
        entryIp = await resolveHostIPv4(rawAddress);
    }

    if (!entryIp && !exitIp) {
        exitIp = await resolveExitIp(session);
    }

    if (entryIp) {
        const isDirect = !!(exitIp && entryIp === exitIp);
        const role = isDirect ? "direct" : "entry";
        const country = entryCountry || (isDirect ? exitCountry : "");
        const isTargetOverseas = country ? country !== "CN" : null;
        const attempts = [];
        if (port > 0 && !isUdpOnly) {
            attempts.push({ ip: entryIp, protocol: "TCP", port, role });
            attempts.push({ ip: entryIp, protocol: "ICMP", port: 0, role });
        } else {
            attempts.push({ ip: entryIp, protocol: "ICMP", port: 0, role });
            attempts.push({ ip: entryIp, protocol: "TCP", port: port > 0 ? port : 443, role });
        }
        return {
            targetIp: entryIp,
            exitIp,
            role,
            protoType,
            isUdpOnly,
            hasNodeInfo: true,
            isTargetOverseas,
            outboundOnlyCf: false,
            attempts,
        };
    }

    const validExit = isPublicIPv4(exitIp) ? exitIp : "";
    const isTargetOverseas = exitCountry ? exitCountry !== "CN" : null;
    const outboundOnlyCf = isCloudflareOutboundOnly(validExit);
    const attempts = validExit && !outboundOnlyCf
        ? [
            { ip: validExit, protocol: "ICMP", port: 0, role: "exit" },
            { ip: validExit, protocol: "TCP", port: 443, role: "exit" },
        ]
        : [];
    return {
        targetIp: validExit,
        exitIp: validExit,
        role: "exit",
        protoType,
        isUdpOnly: false,
        hasNodeInfo: Boolean(nodeInfo && rawAddress),
        isTargetOverseas,
        outboundOnlyCf,
        attempts,
    };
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
        overseasReq("GET", `https://stat.ripe.net/data/network-info/data.json?resource=${encodeURIComponent(ip)}`, 3000),
        /^\d+$/.test(cachedAsn)
            ? overseasReq("GET", `https://www.peeringdb.com/api/net?asn=${encodeURIComponent(cachedAsn)}&fields=id,name,asn,info_type,info_types,info_scope,info_traffic,policy_general`, 3000)
            : Promise.resolve({ ok: false }),
        /^\d+$/.test(cachedAsn) && cachedCidr
            ? overseasReq("GET", `https://stat.ripe.net/data/rpki-validation/data.json?resource=${encodeURIComponent(cachedAsn)}&prefix=${encodeURIComponent(cachedCidr)}`, 3000)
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
                ? overseasReq("GET", `https://www.peeringdb.com/api/net?asn=${encodeURIComponent(primaryAsn)}&fields=id,name,asn,info_type,info_types,info_scope,info_traffic,policy_general`, 2500)
                : Promise.resolve(pdbEarlyRes),
            needRpki
                ? overseasReq("GET", `https://stat.ripe.net/data/rpki-validation/data.json?resource=${encodeURIComponent(primaryAsn)}&prefix=${encodeURIComponent(prefix)}`, 2500)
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
// Globalping China 3-Carrier Probes (Entry-Aware TCP/ICMP + Multi-Probe Consensus)
// ============================================================================

function classifyCarrier(asn, network) {
    const num = String(asn || "").trim();
    if (CT_ASNS.has(num)) return "中国电信";
    if (CU_ASNS.has(num)) return "中国联通";
    if (CM_ASNS.has(num)) return "中国移动";
    const net = String(network || "").toLowerCase();
    if (net.includes("telecom") || net.includes("chinanet")) return "中国电信";
    if (net.includes("unicom") || net.includes("china169")) return "中国联通";
    if (net.includes("mobile")) return "中国移动";
    return num ? `AS${num}` : "未知运营商";
}

function formatCity(city) {
    const clean = cleanStr(city);
    if (!clean) return "中国";
    return CITY_ZH[clean] || clean;
}

function medianValue(values) {
    if (!values.length) return null;
    const sorted = values.slice().sort((a, b) => a - b);
    const mid = Math.floor(sorted.length / 2);
    return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function isSuspectHijackPing(avg, globalMedian, sampleCount, isTargetOverseas) {
    if (typeof avg !== "number" || !Number.isFinite(avg)) return false;
    if (isTargetOverseas === true) {
        return avg < 4 && (avg < 1.5 || (globalMedian !== null && globalMedian >= 20));
    }
    if (isTargetOverseas === false) return false;
    return sampleCount >= 3 && globalMedian !== null && globalMedian >= 45 && avg < 4 && avg < globalMedian * 0.08;
}

function aggregatePingResults(rawResults, opts) {
    const isTargetOverseas = opts && opts.isTargetOverseas !== undefined ? opts.isTargetOverseas : null;
    const isTcp = Boolean(opts && opts.protocol === "TCP");
    const parsed = (Array.isArray(rawResults) ? rawResults : []).map((entry) => {
        const probe = entry && entry.probe ? entry.probe : {};
        const result = entry && entry.result ? entry.result : {};
        const stats = result.stats && typeof result.stats === "object" ? result.stats : {};
        const timings = Array.isArray(result.timings)
            ? result.timings.map((item) => Number(item && item.rtt)).filter((n) => Number.isFinite(n) && n > 0)
            : [];
        const status = cleanStr(result.status) || "unknown";
        const finished = status === "finished";
        const total = typeof stats.total === "number" && stats.total > 0 ? stats.total : 3;
        const rcv = typeof stats.rcv === "number" ? stats.rcv : timings.length;
        const drop = typeof stats.drop === "number" ? stats.drop : Math.max(0, total - rcv);
        const baseMin = timings.length ? Math.min(...timings) : null;
        const retransmits = isTcp && timings.length >= 2 && baseMin !== null
            ? timings.filter((rtt) => rtt >= 950 && (rtt - baseMin) >= 850).length
            : 0;
        const cleanTimings = retransmits > 0
            ? timings.filter((rtt) => !(rtt >= 950 && (rtt - baseMin) >= 850))
            : timings;
        const avg = cleanTimings.length
            ? medianValue(cleanTimings)
            : (typeof stats.avg === "number" && Number.isFinite(stats.avg) ? stats.avg : null);
        const min = typeof stats.min === "number" && Number.isFinite(stats.min)
            ? stats.min
            : baseMin;
        const max = typeof stats.max === "number" && Number.isFinite(stats.max)
            ? stats.max
            : (timings.length ? Math.max(...timings) : null);
        const loss = typeof stats.loss === "number" && Number.isFinite(stats.loss)
            ? stats.loss
            : (finished && total > 0 ? (drop / total) * 100 : null);
        const reachable = finished && avg !== null && avg > 0 && rcv > 0;
        return {
            carrier: classifyCarrier(probe.asn, probe.network),
            city: formatCity(probe.city),
            asn: probe.asn ? `AS${probe.asn}` : "",
            status,
            finished,
            reachable,
            avg,
            min,
            max,
            total,
            rcv,
            drop,
            retransmits,
            loss,
        };
    });

    const reachableAvgs = parsed.filter((item) => item.reachable).map((item) => item.avg);
    const globalMedian = medianValue(reachableAvgs);
    parsed.forEach((item) => {
        item.suspectHijack = item.reachable && isSuspectHijackPing(item.avg, globalMedian, reachableAvgs.length, isTargetOverseas);
    });

    const carriers = CARRIER_ORDER.map((carrierName) => {
        const all = parsed.filter((item) => item.carrier === carrierName);
        const finished = all.filter((item) => item.finished);
        const pending = all.filter((item) => item.status === "in-progress");
        const reachableAll = finished.filter((item) => item.reachable);
        const cleanReachable = reachableAll.filter((item) => !item.suspectHijack);
        const usedReachable = cleanReachable.length > 0 ? cleanReachable : reachableAll;
        const filteredCount = cleanReachable.length > 0 ? reachableAll.length - cleanReachable.length : 0;
        const keptHijackOnly = cleanReachable.length === 0 && reachableAll.length > 0 && reachableAll.some((item) => item.suspectHijack);
        const dropped = finished.filter((item) => !item.reachable);

        if (usedReachable.length > 0) {
            const medAvg = medianValue(usedReachable.map((item) => item.avg));
            const minRtt = Math.min(...usedReachable.map((item) => item.min !== null ? item.min : item.avg));
            const maxRtt = Math.max(...usedReachable.map((item) => item.max !== null ? item.max : item.avg));
            const sumDrop = usedReachable.reduce((sum, item) => sum + item.drop, 0);
            const sumRetrans = usedReachable.reduce((sum, item) => sum + (item.retransmits || 0), 0);
            const sumTotal = usedReachable.reduce((sum, item) => sum + item.total, 0);
            const effectiveLoss = sumTotal > 0 ? Math.round((sumDrop / sumTotal) * 100) : 0;
            const retransRate = sumTotal > 0 ? Math.round(((sumDrop + sumRetrans) / sumTotal) * 100) : 0;
            const partialUnreachable = dropped.length > 0;
            let cls = "ok";
            if (effectiveLoss >= 35 || retransRate >= 50 || medAvg >= 260) cls = "bad";
            else if (effectiveLoss > 0 || retransRate > 0 || medAvg >= 120 || partialUnreachable || keptHijackOnly) cls = "warn";

            const cityParts = usedReachable.map((item) => `${item.city} ${Math.round(item.avg)}ms${item.retransmits > 0 ? "(重传)" : ""}`);
            if (dropped.length > 0) {
                const dropCities = dropped.map((item) => item.city).slice(0, 2).join("/");
                cityParts.push(`${dropCities}无响应`);
            }
            if (filteredCount > 0) cityParts.push(`已剔除异常探针 ${filteredCount} 个`);
            if (keptHijackOnly) cityParts.push("疑似探针本地代理劫持");
            const lossLabel = effectiveLoss > 0
                ? `丢包 ${effectiveLoss}%`
                : sumRetrans > 0
                    ? `重传 ${retransRate}%`
                    : "丢包 0%";
            return {
                carrier: carrierName,
                reachable: true,
                avg: Number(medAvg.toFixed(1)),
                min: Number(minRtt.toFixed(1)),
                max: Number(maxRtt.toFixed(1)),
                loss: effectiveLoss,
                retransRate,
                cls,
                summary: `${Math.round(medAvg)} ms · ${lossLabel}`,
                detail: cityParts.join(" · "),
                filteredCount,
                probeCount: all.length,
                reachableCount: usedReachable.length,
            };
        }

        if (dropped.length > 0) {
            const cities = dropped.map((item) => item.city).join("/");
            return {
                carrier: carrierName,
                reachable: false,
                avg: null,
                min: null,
                max: null,
                loss: 100,
                cls: "bad",
                summary: "无响应 · 丢包 100%",
                detail: `${cities} 探针均无回应`,
                filteredCount: 0,
                probeCount: all.length,
                reachableCount: 0,
            };
        }

        if (pending.length > 0) {
            return {
                carrier: carrierName,
                reachable: false,
                avg: null,
                min: null,
                max: null,
                loss: null,
                cls: "muted",
                summary: "探针超时未完",
                detail: "外部探针未在时限内回传",
                filteredCount: 0,
                probeCount: all.length,
                reachableCount: 0,
            };
        }

        return {
            carrier: carrierName,
            reachable: false,
            avg: null,
            min: null,
            max: null,
            loss: null,
            cls: "muted",
            summary: "暂无在线探针",
            detail: "Globalping 当前无该运营商探针",
            filteredCount: 0,
            probeCount: 0,
            reachableCount: 0,
        };
    });

    const reachableCarriers = carriers.filter((item) => item.reachable);
    return {
        carriers,
        reachableCarriers: reachableCarriers.length,
        totalFiltered: carriers.reduce((sum, item) => sum + item.filteredCount, 0),
    };
}

function aggregateTraceResults(rawResults, targetIp, opts) {
    const isTargetOverseas = opts && opts.isTargetOverseas !== undefined ? opts.isTargetOverseas : null;
    const parsed = (Array.isArray(rawResults) ? rawResults : []).map((entry) => {
        const probe = entry && entry.probe ? entry.probe : {};
        const result = entry && entry.result ? entry.result : {};
        const hops = Array.isArray(result.hops) ? result.hops : [];
        const asns = [];
        hops.forEach((hop) => {
            const list = Array.isArray(hop && hop.asn) ? hop.asn : [];
            list.forEach((asn) => {
                const tag = `AS${asn}`;
                if (asns.indexOf(tag) === -1) asns.push(tag);
            });
        });
        const lastHop = hops.slice().reverse().find((hop) => hop && (hop.resolvedAddress || (hop.stats && typeof hop.stats.avg === "number")));
        const reached = Boolean(lastHop && lastHop.resolvedAddress === targetIp);
        const suspectHijack = isTargetOverseas !== false && reached && hops.length <= 2;
        return {
            carrier: classifyCarrier(probe.asn, probe.network),
            city: formatCity(probe.city),
            status: cleanStr(result.status),
            finished: cleanStr(result.status) === "finished",
            hopsCount: hops.length,
            reached,
            suspectHijack,
            asns,
        };
    });

    const rows = CARRIER_ORDER.map((carrierName) => {
        const all = parsed.filter((item) => item.carrier === carrierName);
        const finished = all.filter((item) => item.finished);
        const clean = finished.filter((item) => !item.suspectHijack);
        const pool = clean.length > 0 ? clean : finished;
        if (!pool.length) {
            const pending = all.some((item) => item.status === "in-progress");
            return {
                carrier: carrierName,
                loc: "中国",
                reached: false,
                cls: "muted",
                summary: pending ? "探针超时未完" : "暂无在线探针",
                detail: pending ? "外部探针未在时限内回传" : "Globalping 当前无该运营商探针",
            };
        }
        pool.sort((a, b) => {
            if (a.reached !== b.reached) return a.reached ? -1 : 1;
            if (a.asns.length !== b.asns.length) return b.asns.length - a.asns.length;
            return b.hopsCount - a.hopsCount;
        });
        const best = pool[0];
        const cls = best.reached ? "ok" : best.hopsCount ? "warn" : "bad";
        return {
            carrier: carrierName,
            loc: best.city,
            reached: best.reached,
            cls,
            summary: `${best.hopsCount} 跳${best.reached ? " · 抵达目标" : " · 未达/禁入站"}`,
            detail: best.asns.length ? `途径 ASN：${best.asns.slice(0, 8).join(" → ")}` : "无 ASN 路径数据",
        };
    });
    return {
        rows,
        reachedCarriers: rows.filter((item) => item.reached).length,
    };
}

async function globalpingReq(method, path, body, timeoutMs) {
    const urlStr = `https://api.globalping.io${path}`;
    const headers = {
        Accept: "application/json",
        "User-Agent": GLOBALPING_UA,
    };
    if (body !== undefined) headers["Content-Type"] = "application/json";
    const first = await req(method, urlStr, "", timeoutMs, headers, body);
    if (first.ok || (first.status >= 400 && first.status < 500)) return first;
    if (Date.now() - startedAt > SCRIPT_BUDGET_MS - 1500) return first;
    return req(method, urlStr, "DIRECT", Math.min(timeoutMs, 2600), headers, body);
}

function enoughPingProbesFinished(results) {
    const counts = { "中国电信": 0, "中国联通": 0, "中国移动": 0 };
    const seen = { "中国电信": 0, "中国联通": 0, "中国移动": 0 };
    (Array.isArray(results) ? results : []).forEach((entry) => {
        const probe = entry && entry.probe ? entry.probe : {};
        const carrier = classifyCarrier(probe.asn, probe.network);
        if (seen[carrier] !== undefined) {
            seen[carrier] += 1;
            if (entry && entry.result && entry.result.status === "finished") counts[carrier] += 1;
        }
    });
    return CARRIER_ORDER.every((carrier) => seen[carrier] === 0 || counts[carrier] >= Math.min(2, seen[carrier]));
}

async function executeGlobalpingAttempt(type, attempt, maxPollMs) {
    const locations = type === "ping" ? GLOBALPING_PING_LOCATIONS : GLOBALPING_TRACE_LOCATIONS;
    const measurementOptions = {};
    if (type === "ping") {
        measurementOptions.packets = 3;
        measurementOptions.protocol = attempt.protocol;
        if (attempt.protocol === "TCP" && attempt.port > 0) measurementOptions.port = attempt.port;
    } else if (type === "mtr") {
        measurementOptions.protocol = attempt.protocol;
        measurementOptions.packets = 3;
        if (attempt.protocol === "TCP" && attempt.port > 0) measurementOptions.port = attempt.port;
    } else {
        measurementOptions.protocol = attempt.protocol;
        if (attempt.protocol === "TCP" && attempt.port > 0) measurementOptions.port = attempt.port;
    }

    const created = await globalpingReq("POST", "/v1/measurements", JSON.stringify({
        type,
        target: attempt.ip,
        locations,
        measurementOptions,
    }), 3500);

    const createJson = safeJson(created.body);
    if (!created.ok || !createJson || !createJson.id) {
        const rawErr = (createJson && createJson.error && createJson.error.message) || created.error || `HTTP ${created.status}`;
        const friendly = created.status === 429
            ? "Globalping 公共探针小时额度已用尽，请稍后重试（非节点故障）"
            : rawErr;
        return { ok: false, status: created.status, error: friendly, attempt };
    }

    const pollStart = Date.now();
    const pollDelays = [500, 650, 850, 1050, 1200, 1400, 1500];
    let measurement = null;
    for (let i = 0; i < pollDelays.length; i += 1) {
        const leftGlobal = SCRIPT_BUDGET_MS - (Date.now() - startedAt);
        const leftAttempt = maxPollMs - (Date.now() - pollStart);
        if (leftGlobal < 1200 || leftAttempt < 400) break;
        await sleep(Math.min(pollDelays[i], Math.max(200, leftAttempt - 300)));
        const polled = await globalpingReq("GET", `/v1/measurements/${encodeURIComponent(createJson.id)}`, undefined, 2500);
        const pj = safeJson(polled.body);
        if (pj && Array.isArray(pj.results)) {
            measurement = pj;
            if (pj.status !== "in-progress") break;
            if (type === "ping" && Date.now() - pollStart >= 2600 && enoughPingProbesFinished(pj.results)) break;
        }
    }

    if (!measurement || !Array.isArray(measurement.results)) {
        return { ok: false, status: 0, error: "Globalping 探针结果未在时限内返回", attempt };
    }
    return { ok: true, id: createJson.id, measurement, attempt };
}

function formatTargetDesc(attempt, mask) {
    const roleLabel = attempt.role === "entry" ? "节点入口" : attempt.role === "direct" ? "节点直连" : "节点出口";
    const shownIp = mask ? maskIPAddress(attempt.ip) : attempt.ip;
    const portSuffix = attempt.protocol === "TCP" && attempt.port > 0 ? `:${attempt.port}` : "";
    return `${roleLabel} ${shownIp}${portSuffix} (${attempt.protocol})`;
}

async function runGlobalpingPlan(type, plan, mask) {
    if (plan.outboundOnlyCf) {
        const shownIp = mask ? maskIPAddress(plan.targetIp) : plan.targetIp;
        const html = [
            `<div class="ipq-banner warn"><strong>未探测到节点入口地址</strong><div class="ipq-banner-sub">当前从策略组启动，出口 ${esc(shownIp)} 属于 Cloudflare 只出不进地址段，无法接收公网入站探测。</div></div>`,
            `<div class="ipq-note">请在 Loon 节点列表中长按单个节点打开网页工作台，系统将自动对节点真实入口地址发起三网 TCP Ping。</div>`,
        ].join("");
        return {
            html,
            text: `【${TITLES[type === "traceroute" ? "inbound" : type] || type}】当前为策略组会话，出口 ${shownIp} 不接受公网入站探测；请长按单个节点检测入口`,
            meta: { targetRole: "exit", outboundOnlyCf: true, reachableCarriers: 0 },
        };
    }

    let chosen = null;
    let agg = null;
    const triedProtocols = [];
    let lastError = "";

    for (let idx = 0; idx < plan.attempts.length; idx += 1) {
        const remaining = SCRIPT_BUDGET_MS - (Date.now() - startedAt);
        if (idx > 0 && remaining < 5200) break;
        const attempt = plan.attempts[idx];
        triedProtocols.push(attempt.protocol === "TCP" && attempt.port > 0 ? `TCP:${attempt.port}` : attempt.protocol);
        const maxPollMs = idx === 0 ? Math.min(7800, Math.max(3800, remaining - 2500)) : Math.min(5800, remaining - 1500);
        const res = await executeGlobalpingAttempt(type, attempt, maxPollMs);
        if (!res.ok) {
            lastError = res.error;
            if (res.status === 429) break;
            continue;
        }
        if (type === "ping") {
            const currentAgg = aggregatePingResults(res.measurement.results, { isTargetOverseas: plan.isTargetOverseas, protocol: attempt.protocol });
            chosen = res;
            agg = currentAgg;
            if (currentAgg.reachableCarriers > 0) break;
        } else {
            const currentAgg = aggregateTraceResults(res.measurement.results, attempt.ip, { isTargetOverseas: plan.isTargetOverseas });
            chosen = res;
            agg = currentAgg;
            if (currentAgg.reachedCarriers > 0) break;
        }
    }

    if (!chosen || !agg) {
        const errMsg = lastError || "Globalping 探针服务暂不可用";
        return {
            html: `<div class="ipq-warn">三网探针请求失败：${esc(errMsg)}</div>`,
            text: `【三网 ${type}】请求失败: ${errMsg}`,
            meta: { targetRole: plan.role, error: errMsg },
        };
    }

    const targetDesc = formatTargetDesc(chosen.attempt, mask);
    const splitHint = plan.role === "entry" && plan.exitIp && plan.exitIp !== chosen.attempt.ip
        ? "已自动探测节点真实入口，避开只出不进的落地出口 IP。"
        : "";

    if (type === "ping") {
        if (agg.reachableCarriers === 0) {
            const reason = !plan.hasNodeInfo
                ? `当前未获取到具体节点入口，仅探测了出口 IP（尝试 ${triedProtocols.join(" / ")}）；该出口 IP 拒绝公网入站探测，并非节点断网。请长按单个节点启动工作台。`
                : plan.isUdpOnly
                    ? `该节点为 UDP 协议（${plan.protoType.toUpperCase()}），入口主机同时禁止了 ICMP 与 TCP 探测，请以「稳定性 / 测速」端到端结果为准。`
                    : `三网探针已尝试 ${triedProtocols.join(" 与 ")}，但目标主机未返回公网入站响应（可能开启了防火墙禁 Ping 或限源访问，请结合「稳定性」判断实际可用性）。`;
            const html = [
                `<div class="ipq-banner warn"><strong>探测目标：${esc(targetDesc)}</strong><div class="ipq-banner-sub">目标拒绝公网入站探测（非真实 100% 丢包）</div></div>`,
                `<div class="ipq-note">${esc(reason)}</div>`,
            ].join("");
            return {
                html,
                text: `【三网 Ping】${targetDesc} · 目标拒绝公网入站探测 (${triedProtocols.join("/")})`,
                meta: {
                    targetRole: chosen.attempt.role,
                    protocol: chosen.attempt.protocol,
                    port: chosen.attempt.port,
                    reachableCarriers: 0,
                    blockedInbound: true,
                },
            };
        }

        const reachableList = agg.carriers.filter((item) => item.reachable).sort((a, b) => a.avg - b.avg);
        const fastest = reachableList[0];
        const bannerCls = agg.reachableCarriers === 3 ? "ok" : "warn";
        const bannerSub = fastest
            ? `${agg.reachableCarriers === 3 ? "三网均可达" : "部分运营商可达"} · ${fastest.carrier}最快 (${Math.round(fastest.avg)} ms)${splitHint ? ` · ${splitHint}` : ""}`
            : splitHint;

        const cards = agg.carriers.map((item) => {
            const pct = item.reachable ? Math.max(8, Math.min(100, Math.round((item.avg / 280) * 100))) : 0;
            const barHtml = item.reachable
                ? `<div class="ipq-bar"><div class="ipq-bar-f ipq-f-${item.cls}" style="width:${pct}%"></div></div>`
                : "";
            return `<div class="ipq-fcard"><div class="ipq-fcard-h"><strong>${esc(item.carrier)}</strong><span class="ipq-badge ipq-b-${item.cls}">${esc(item.summary)}</span></div>${barHtml}<div class="ipq-fcard-b">${esc(item.detail)}</div></div>`;
        }).join("");

        const html = [
            `<div class="ipq-banner ${bannerCls}"><strong>探测目标：${esc(targetDesc)}</strong><div class="ipq-banner-sub">${esc(bannerSub)}</div></div>`,
            `<div class="ipq-fgrid">${cards}</div>`,
            `<div class="ipq-note">由 Globalping 中国三网多点探针实测（每运营商最多 3 处中位数聚合，自动剔除本地代理异常探针）；方向为中国宽带 → 节点。</div>`,
        ].join("");
        const text = [
            `【三网 Ping】${targetDesc}`,
            ...agg.carriers.map((item) => `  - ${item.carrier}: ${item.summary} · ${item.detail}`),
        ].join("\n");
        return {
            html,
            text,
            meta: {
                targetRole: chosen.attempt.role,
                protocol: chosen.attempt.protocol,
                port: chosen.attempt.port,
                reachableCarriers: agg.reachableCarriers,
                filteredProbes: agg.totalFiltered,
                carriers: agg.carriers.map((item) => ({ carrier: item.carrier, reachable: item.reachable, avg: item.avg, loss: item.loss })),
            },
        };
    }

    const cards = agg.rows.map((item) =>
        `<div class="ipq-fcard"><div class="ipq-fcard-h"><span><strong>${esc(item.carrier)}</strong> (${esc(item.loc)})</span><span class="ipq-badge ipq-b-${item.cls}">${esc(item.summary)}</span></div><div class="ipq-fcard-b">${esc(item.detail)}</div></div>`
    ).join("");
    const html = [
        `<div class="ipq-banner ${agg.reachedCarriers > 0 ? "ok" : "warn"}"><strong>探测目标：${esc(targetDesc)}</strong>${splitHint ? `<div class="ipq-banner-sub">${esc(splitHint)}</div>` : ""}</div>`,
        `<div class="ipq-fgrid">${cards || '<div class="ipq-warn">暂无可用中国探针</div>'}</div>`,
        `<div class="ipq-note">Globalping 为中国三网探针到节点目标的入站路径采样，已自动过滤异常短跳探针。</div>`,
    ].join("");
    const text = [
        `【三网 ${type === "mtr" ? "MTR" : "路由"}】${targetDesc}`,
        ...agg.rows.map((item) => `  - ${item.carrier} (${item.loc}): ${item.summary} · ${item.detail}`),
    ].join("\n");
    return {
        html,
        text,
        meta: {
            targetRole: chosen.attempt.role,
            protocol: chosen.attempt.protocol,
            port: chosen.attempt.port,
            reachedCarriers: agg.reachedCarriers,
        },
    };
}

// ============================================================================
// Helpers
// ============================================================================

async function overseasReq(method, urlStr, timeout, extraHeaders, body) {
    const first = await req(method, urlStr, "", timeout, extraHeaders, body);
    if (first.ok || (first.status >= 400 && first.status < 500)) return first;
    return req(method, urlStr, "DIRECT", Math.min(timeout, 2200), extraHeaders, body);
}

function req(method, urlStr, node, timeout, extraHeaders, body) {
    return new Promise((resolve) => {
        const fn = method === "POST" ? $httpClient.post : $httpClient.get;
        const headers = Object.assign({ "User-Agent": USER_AGENT }, extraHeaders || {});
        const opts = { url: urlStr, timeout, headers };
        if (node) opts.node = node;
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
function isPublicIPv4(v) {
    if (!isIPv4(v)) return false;
    const p = String(v).split(".").map(Number);
    if (p[0] === 0 || p[0] === 10 || p[0] === 127 || p[0] >= 224) return false;
    if (p[0] === 169 && p[1] === 254) return false;
    if (p[0] === 172 && p[1] >= 16 && p[1] <= 31) return false;
    if (p[0] === 192 && p[1] === 168) return false;
    if (p[0] === 100 && p[1] >= 64 && p[1] <= 127) return false;
    return true;
}
function isCloudflareOutboundOnly(v) {
    if (!isIPv4(v)) return false;
    const p = String(v).split(".").map(Number);
    return p[0] === 104 && p[1] === 28;
}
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
