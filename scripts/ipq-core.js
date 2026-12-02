/**
 * IP 质量体检 Pro · 核心法医级多源检测引擎
 *
 * 同时服务于：
 * 1) Loon 节点/策略组原生快捷入口：quick-overview / quick-risk
 * 2) Safari 网页工作台 API：basic / types / scores / factors / dnsbl / egress / status
 *
 * 性能与准确度设计：
 * - 零远程脚本二次拉取（消除上游每次点击先下 123KB JS 的 1~3 秒开销）
 * - Phase 1 出口竞速：5 路 IPv4（3 路非 Cloudflare + IPPure + CF Trace）+ 1 路 IPv6 并发，首个有效 IPv4 返回即刻触发 Phase 2
 * - Phase 2 零排队全并发：11 个实测可用免密钥情报源 + 4 路实时 DoH DNSBL + DoH PTR + RDAP 并发
 * - 会话快照缓存（90s）：同一网页会话下多个模块共享一次采集，其余模块 <10ms 返回
 *
 * @Project: GoldenLoaf's Loon (https://github.com/GoldenLoaf24h/goldenloafs-loon)
 * @Version: 1.1.1
 */

"use strict";

const VERSION = "1.1.1";
const SESSION_KEY = "myloon.ipq.session";
const CORE_CACHE_KEY = "myloon.ipq.core";
const SESSION_TTL_MS = 30 * 60 * 1000;
const CACHE_TTL_MS = 90 * 1000;
const HARD_DEADLINE_QUICK_MS = 3400;
const HARD_DEADLINE_WEB_MS = 3800;
const USER_AGENT = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.4 Mobile/15E148 Safari/604.1";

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
    basic: "基础身份与定位共识",
    types: "IP 性质与家宽鉴别",
    scores: "多引擎风险评分",
    factors: "风险因子矩阵",
    dnsbl: "实时黑名单与反解",
    egress: "双栈与分流出口",
    status: "数据源审计与耗时",
};

const QUICK_MODULES = {
    "quick-overview": "IP 体检 · 极速全景",
    "quick-risk": "IP 体检 · 风险与黑名单",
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
            title: QUICK_MODULES[mode] || "IP 质量体检 Pro",
            content: `检测失败：${msg}`,
            icon: "exclamationmark.triangle",
            "title-color": "#FF453A",
        });
    }
});

async function main() {
    if (isWebRequest) {
        return handleWebModule();
    }
    return handleQuickNative();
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

    const report = await collectFullReport(node, { quick: true, nodeInfo: envParams.nodeInfo });
    const html = renderNativeHtml(report, quickMode);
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

    let report = null;
    let cacheHit = false;
    if (!forceFresh) {
        const cached = readJsonStore(CORE_CACHE_KEY);
        if (
            cached
            && cached.sessionId === session.id
            && cached.node === session.node
            && cached.report
            && (Date.now() - Number(cached.savedAt || 0) <= CACHE_TTL_MS)
        ) {
            report = cached.report;
            cacheHit = true;
        }
    }

    if (!report) {
        report = await collectFullReport(session.node, { quick: false, nodeInfo: session.nodeInfo });
        writeJsonStore(CORE_CACHE_KEY, {
            sessionId: session.id,
            node: session.node,
            savedAt: Date.now(),
            report,
        });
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
            asn: report.identity.asn,
            org: report.identity.org,
            nature: report.nature.label,
            nativeLabel: report.identity.nativeLabel,
            purityScore: report.verdict.purityScore,
            riskScore: report.verdict.riskScore,
            grade: report.verdict.grade,
            level: report.verdict.level,
            color: report.verdict.color,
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

async function collectFullReport(node, opts) {
    const isQuick = !!(opts && opts.quick);
    const nodeInfo = opts && opts.nodeInfo && typeof opts.nodeInfo === "object" ? opts.nodeInfo : null;
    const entryHost = nodeInfo ? cleanStr(nodeInfo.address) : "";
    const tStart = Date.now();
    const telemetry = [];

    // Parallel entry resolution (Loon nodeInfo.address via AliDNS JSON DoH, 0ms added to Phase 1)
    const entryIpPromise = !entryHost
        ? Promise.resolve("")
        : isIPv4(entryHost)
            ? Promise.resolve(entryHost)
            : timedRequest("Entry-DoH", "GET", {
                url: `https://223.6.6.6/resolve?name=${encodeURIComponent(entryHost)}&type=A&short=1`,
                node: "DIRECT",
                timeout: 800,
                headers: { Accept: "application/dns-json", "User-Agent": USER_AGENT },
            }, telemetry).then((r) => {
                if (!r.ok) return "";
                const arr = safeJson(r.body);
                if (!Array.isArray(arr)) return "";
                const hit = arr.find((x) => isIPv4(normalizeIP(x)));
                return hit ? normalizeIP(hit) : "";
            });

    // Phase 1: Race 5 IPv4 probes (3 non-CF + IPPure + CF Trace) + 1 IPv6 probe concurrently through target node
    const cfTracePromise = timedRequest("cf-trace", "GET", {
        url: "https://1.1.1.1/cdn-cgi/trace",
        node,
        timeout: 2500,
        headers: { "User-Agent": USER_AGENT, "Cache-Control": "no-cache" },
    }, telemetry).then((res) => {
        if (!res.ok) return { ok: false, error: res.error };
        const fields = parseTrace(res.body);
        const ip = normalizeIP(fields.ip);
        return isIPv4(ip)
            ? { ok: true, source: "Cloudflare Trace", ip, loc: cleanStr(fields.loc).toUpperCase(), colo: cleanStr(fields.colo), warp: cleanStr(fields.warp), ms: res.ms }
            : { ok: false, error: "未返回 IPv4" };
    });

    const ippurePromise = timedRequest("IPPure", "GET", {
        url: "https://my.ippure.com/v1/info",
        node,
        timeout: 3200,
        headers: { "User-Agent": USER_AGENT, Accept: "application/json" },
    }, telemetry).then((res) => {
        if (!res.ok) return { ok: false, error: res.error };
        const json = safeJson(res.body);
        const ip = normalizeIP(json && json.ip);
        return json && isIPv4(ip)
            ? { ok: true, source: "IPPure", ip, data: json, ms: res.ms }
            : { ok: false, error: "IPPure JSON 无效" };
    });

    const ipifyPromise = timedRequest("ipify-v4", "GET", {
        url: "https://api4.ipify.org?format=json",
        node,
        timeout: 3500,
        headers: { "User-Agent": USER_AGENT, Accept: "application/json" },
    }, telemetry).then((res) => {
        if (!res.ok) return { ok: false, error: res.error };
        const json = safeJson(res.body);
        const ip = normalizeIP(json && json.ip);
        return isIPv4(ip)
            ? { ok: true, source: "ipify", ip, ms: res.ms }
            : { ok: false, error: "ipify 无效" };
    });

    const identPromise = timedRequest("ident-v4", "GET", {
        url: "https://v4.ident.me/",
        node,
        timeout: 3500,
        headers: { "User-Agent": USER_AGENT, Accept: "text/plain" },
    }, telemetry).then((res) => {
        if (!res.ok) return { ok: false, error: res.error };
        const ip = normalizeIP(res.body);
        return isIPv4(ip)
            ? { ok: true, source: "ident.me", ip, ms: res.ms }
            : { ok: false, error: "ident.me 无效" };
    });

    const awsPromise = timedRequest("aws-checkip", "GET", {
        url: "https://checkip.amazonaws.com/",
        node,
        timeout: 3500,
        headers: { "User-Agent": USER_AGENT, Accept: "text/plain" },
    }, telemetry).then((res) => {
        if (!res.ok) return { ok: false, error: res.error };
        const ip = normalizeIP(res.body);
        return isIPv4(ip)
            ? { ok: true, source: "AWS checkip", ip, ms: res.ms }
            : { ok: false, error: "AWS checkip 无效" };
    });

    const ipv6Promise = timedRequest("ipify-v6", "GET", {
        url: "https://api6.ipify.org?format=json",
        node,
        timeout: 1100,
        headers: { "User-Agent": USER_AGENT, Accept: "application/json" },
    }, telemetry).then((res) => {
        if (!res.ok) return { ok: false, ip: "" };
        const json = safeJson(res.body);
        const ip = normalizeIP(json && json.ip);
        return isIPv6(ip) ? { ok: true, ip, ms: res.ms } : { ok: false, ip: "" };
    });

    // Wait ONLY for the first valid IPv4 to launch Phase 2 immediately
    const firstHit = await firstValidIPv4([ipifyPromise, identPromise, awsPromise, ippurePromise, cfTracePromise]);
    const phase1Ms = Date.now() - tStart;
    if (!firstHit || !isIPv4(firstHit.ip)) {
        throw new Error("未检测到节点有效 IPv4 出口（请检查节点连通性）");
    }

    const hardBudget = isQuick ? HARD_DEADLINE_QUICK_MS : HARD_DEADLINE_WEB_MS;
    const deadline = Math.min(tStart + (isQuick ? 8500 : 9500), Date.now() + hardBudget);
    const rem = (cap, floor) => Math.max(floor || 800, Math.min(cap, deadline - Date.now()));

    const ip = firstHit.ip;
    const encodedIp = encodeURIComponent(ip);
    const revIp = ip.split(".").reverse().join(".");
    const loonLocal = loonLocalLookup(ip);

    // Phase 2: Fire ALL verified keyless intelligence sources concurrently via DIRECT
    const p2Timeout = rem(isQuick ? 3200 : 3600, 1200);
    const phase2Map = {
        ipinfo: timedRequest("IPinfo", "GET", {
            url: `https://ipinfo.io/widget/demo/${encodedIp}`,
            node: "DIRECT",
            timeout: p2Timeout,
            headers: { "User-Agent": USER_AGENT, Accept: "application/json", Referer: "https://ipinfo.io/" },
        }, telemetry).then((r) => {
            if (r.ok) {
                const j = safeJson(r.body);
                if (j && j.data && normalizeIP(j.data.ip || j.input) === ip) return j.data;
            }
            const leftMs = deadline - Date.now();
            if (leftMs < 700) return null;
            return timedRequest("IPinfo-json", "GET", {
                url: `https://ipinfo.io/${encodedIp}/json`,
                node: "DIRECT",
                timeout: Math.min(2000, leftMs),
                headers: { "User-Agent": USER_AGENT, Accept: "application/json" },
            }, telemetry).then((r2) => {
                if (!r2.ok) return null;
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
                };
            });
        }),

        ipquery: timedRequest("ipquery", "GET", {
            url: `https://api.ipquery.io/${encodedIp}`,
            node: "DIRECT",
            timeout: p2Timeout,
            headers: { "User-Agent": USER_AGENT, Accept: "application/json" },
        }, telemetry).then((r) => {
            if (!r.ok) return null;
            const j = safeJson(r.body);
            return j && normalizeIP(j.ip) === ip ? j : null;
        }),

        proxycheck: timedRequest("proxycheck", "GET", {
            url: `https://proxycheck.io/v2/${encodedIp}?vpn=1&asn=1&risk=1`,
            node: "DIRECT",
            timeout: p2Timeout,
            headers: { "User-Agent": USER_AGENT, Accept: "application/json" },
        }, telemetry).then((r) => {
            if (!r.ok) return null;
            const j = safeJson(r.body);
            return j && j.status === "ok" && j[ip] ? j[ip] : null;
        }),

        ipapi: timedRequest("ip-api", "GET", {
            url: `http://ip-api.com/json/${encodedIp}?fields=66846719`,
            node: "DIRECT",
            timeout: p2Timeout,
            headers: { "User-Agent": USER_AGENT, Accept: "application/json" },
        }, telemetry).then((r) => {
            if (!r.ok) return null;
            const j = safeJson(r.body);
            return j && j.status === "success" && normalizeIP(j.query) === ip ? j : null;
        }),

        ip968: timedRequest("ip968", "GET", {
            url: `https://ip968.com/api/v1/lookup?ip=${encodedIp}`,
            node: "DIRECT",
            timeout: p2Timeout,
            headers: { "User-Agent": USER_AGENT, Accept: "application/json" },
        }, telemetry).then((r) => {
            if (!r.ok) return null;
            const j = safeJson(r.body);
            return j && normalizeIP(j.ip) === ip ? j : null;
        }),

        ip2location: timedRequest("IP2Location", "GET", {
            url: `https://www.ip2location.io/${encodedIp}`,
            node: "DIRECT",
            timeout: rem(isQuick ? 3400 : 3800, 1200),
            headers: { "User-Agent": USER_AGENT, Accept: "text/html,application/xhtml+xml" },
        }, telemetry).then((r) => (r.ok ? parseIp2LocationHtml(r.body, ip) : null)),

        scamalytics: timedRequest("Scamalytics", "GET", {
            url: `https://scamalytics.com/ip/${encodedIp}`,
            node: "DIRECT",
            timeout: rem(isQuick ? 3400 : 3800, 1200),
            headers: { "User-Agent": USER_AGENT, Accept: "text/html,application/xhtml+xml" },
        }, telemetry).then((r) => (r.ok ? parseScamalyticsHtml(r.body, ip) : null)),

        rdap: timedRequest("RDAP", "GET", {
            url: `https://rdap.org/ip/${encodedIp}`,
            node: "DIRECT",
            timeout: rem(isQuick ? 3400 : 3800, 1200),
            headers: { "User-Agent": USER_AGENT, Accept: "application/rdap+json, application/json" },
        }, telemetry).then((r) => (r.ok ? parseRdap(safeJson(r.body)) : null)),

        ptr: timedRequest("DoH-PTR", "GET", {
            url: `https://223.5.5.5/resolve?name=${encodeURIComponent(`${revIp}.in-addr.arpa`)}&type=PTR`,
            node: "DIRECT",
            timeout: rem(1800, 800),
            headers: { Accept: "application/dns-json", "User-Agent": USER_AGENT },
        }, telemetry).then((r) => (r.ok ? parseDohPtr(safeJson(r.body)) : null)),

        sfs: timedRequest("StopForumSpam", "GET", {
            url: `https://api.stopforumspam.org/api?ip=${encodedIp}&json`,
            node: "DIRECT",
            timeout: rem(isQuick ? 3000 : 3400, 1100),
            headers: { "User-Agent": USER_AGENT, Accept: "application/json" },
        }, telemetry).then((r) => {
            if (!r.ok) return null;
            const j = safeJson(r.body);
            return j && j.success === 1 && j.ip ? j.ip : null;
        }),

        dnsbl: Promise.all(DNSBL_ZONES.map((entry) =>
            timedRequest(`DNSBL:${entry.label}`, "GET", {
                url: `https://223.5.5.5/resolve?name=${encodeURIComponent(`${revIp}.${entry.zone}`)}&type=A`,
                node: "DIRECT",
                timeout: rem(2200, 900),
                headers: { Accept: "application/dns-json", "User-Agent": USER_AGENT },
            }, telemetry).then((r) => parseDnsblResult(entry, r))
        )),

        entrance: entryIpPromise.then((entryIp) => {
            if (!entryIp || entryIp === ip) {
                return { ip: entryIp || "", geo: null };
            }
            return timedRequest("Entry-Geo", "GET", {
                url: `http://ip-api.com/json/${encodeURIComponent(entryIp)}?fields=status,countryCode,country,regionName,city,isp,org,as,query&lang=zh-CN`,
                node: "DIRECT",
                timeout: rem(2200, 900),
                headers: { "User-Agent": USER_AGENT, Accept: "application/json" },
            }, telemetry).then((r) => {
                if (!r.ok) return { ip: entryIp, geo: null };
                const j = safeJson(r.body);
                return { ip: entryIp, geo: j && j.status === "success" ? j : null };
            });
        }),
    };

    const p2Keys = Object.keys(phase2Map);
    const p2BarrierMs = Math.max(1200, Math.min(isQuick ? 3400 : 3800, deadline - Date.now()));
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
    // Remaining Phase 1 probes are optional after firstHit so CF-Worker nodes never stall on CF-owned endpoints
    const p1Count = 6;
    const optionalIndices = new Set([
        0, 1, 2, 3, 4, 5,
        p1Count + p2Keys.indexOf("rdap"),
        p1Count + p2Keys.indexOf("entrance"),
    ]);
    const [cfTrace, ippureRes, ipifyRes, identRes, awsRes, ipv6Res, ...p2Values] = await settleWithinWindow(allPromises, allDefaults, p2BarrierMs, optionalIndices, 150);

    const raw = { loonLocal };
    p2Keys.forEach((k, idx) => { raw[k] = p2Values[idx]; });

    const observations = [];
    if (cfTrace.ok) observations.push({ source: "Cloudflare Trace", ip: cfTrace.ip, detail: [cfTrace.loc, cfTrace.colo].filter(Boolean).join(" · ") });
    if (ipifyRes.ok) observations.push({ source: "ipify", ip: ipifyRes.ip, detail: "" });
    if (identRes.ok) observations.push({ source: "ident.me", ip: identRes.ip, detail: "" });
    if (awsRes.ok) observations.push({ source: "AWS checkip", ip: awsRes.ip, detail: "" });
    if (ippureRes.ok) observations.push({ source: "IPPure", ip: ippureRes.ip, detail: ippureRes.data && ippureRes.data.countryCode ? ippureRes.data.countryCode : "" });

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
    const factors = buildRiskFactors(raw);
    const dnsbl = buildDnsblSummary(raw.dnsbl || [], raw.sfs, ptrInfo, raw.rdap);
    const verdict = computeForensicVerdict(identity, types, scores, factors, dnsbl, egress);
    const audit = buildAudit(raw, telemetry, phase1Ms, Date.now() - tStart);

    return {
        version: VERSION,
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
    const countryVotes = [];
    const addVote = (source, code, weight) => {
        const c = cleanCountry(code);
        if (c) countryVotes.push({ source, code: c, weight });
    };

    addVote("IPinfo", raw.ipinfo && raw.ipinfo.country, 2.2);
    addVote("ipquery", raw.ipquery && raw.ipquery.location && raw.ipquery.location.country_code, 1.5);
    addVote("proxycheck", raw.proxycheck && raw.proxycheck.isocode, 1.5);
    addVote("ip-api", raw.ipapi && raw.ipapi.countryCode, 1.5);
    addVote("ip968", raw.ip968 && raw.ip968.countryCode, 1.2);
    addVote("IP2Location", raw.ip2location && raw.ip2location.country_code, 1.4);
    addVote("Scamalytics", raw.scamalytics && raw.scamalytics.countryCode, 1.3);
    addVote("IPPure", ippureSame && ippureSame.countryCode, 1.5);
    addVote("CF Trace", raw.cfTrace && raw.cfTrace.loc, 1.8);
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
        cleanASN(raw.ipquery && raw.ipquery.isp && raw.ipquery.isp.asn),
        cleanASN(raw.proxycheck && raw.proxycheck.asn),
        cleanASN(raw.ip2location && (raw.ip2location.asn || (raw.ip2location.as_info && raw.ip2location.as_info.as_number))),
        cleanASN(raw.ipapi && raw.ipapi.as),
        cleanASN(ippureSame && ippureSame.asn),
        cleanASN(raw.ip968 && raw.ip968.asn),
        cleanASN(raw.loonLocal && raw.loonLocal.asn),
    ]);

    const org = firstNonEmpty([
        cleanStr(raw.ipinfo && raw.ipinfo.asn && raw.ipinfo.asn.name),
        cleanStr(raw.proxycheck && raw.proxycheck.provider),
        cleanStr(raw.ipquery && raw.ipquery.isp && raw.ipquery.isp.org),
        cleanStr(raw.ip2location && raw.ip2location.as),
        cleanStr(ippureSame && ippureSame.asOrganization),
        cleanStr(raw.ip968 && raw.ip968.asOrganization),
        cleanStr(raw.ipapi && raw.ipapi.org),
        cleanStr(raw.loonLocal && raw.loonLocal.org),
    ]);

    const isp = firstNonEmpty([
        cleanStr(raw.ipapi && raw.ipapi.isp),
        cleanStr(raw.proxycheck && raw.proxycheck.organisation),
        cleanStr(raw.ip2location && raw.ip2location.isp),
        cleanStr(raw.ip968 && raw.ip968.isp),
        org,
    ]);

    const route = firstNonEmpty([
        cleanStr(raw.ipinfo && raw.ipinfo.asn && raw.ipinfo.asn.route),
        cleanStr(raw.ip2location && raw.ip2location.as_info && raw.ip2location.as_info.as_cidr),
        cleanStr(raw.proxycheck && raw.proxycheck.range),
        cleanStr(raw.rdap && raw.rdap.cidr),
    ]);

    const city = firstNonEmpty([
        cleanStr(raw.ipinfo && raw.ipinfo.city),
        cleanStr(raw.ipapi && raw.ipapi.city),
        cleanStr(raw.ipquery && raw.ipquery.location && raw.ipquery.location.city),
        cleanStr(raw.proxycheck && raw.proxycheck.city),
        cleanStr(raw.ip968 && raw.ip968.city),
    ]);

    const region = firstNonEmpty([
        cleanStr(raw.ipinfo && raw.ipinfo.region),
        cleanStr(raw.ipapi && raw.ipapi.regionName),
        cleanStr(raw.proxycheck && raw.proxycheck.region),
        cleanStr(raw.ip968 && raw.ip968.region),
    ]);

    const timezone = firstNonEmpty([
        cleanStr(raw.ipinfo && raw.ipinfo.timezone),
        cleanStr(raw.ipapi && raw.ipapi.timezone),
        cleanStr(raw.proxycheck && raw.proxycheck.timezone),
        cleanStr(raw.ipquery && raw.ipquery.location && raw.ipquery.location.timezone),
    ]);

    let lat = null;
    let lon = null;
    if (raw.ipinfo && typeof raw.ipinfo.loc === "string" && raw.ipinfo.loc.includes(",")) {
        const parts = raw.ipinfo.loc.split(",");
        lat = numOrNull(parts[0]);
        lon = numOrNull(parts[1]);
    }
    if (lat === null && raw.ipapi) {
        lat = numOrNull(raw.ipapi.lat);
        lon = numOrNull(raw.ipapi.lon);
    }

    const anycastVendor = ANYCAST_CDN_ASNS[asn] || "";
    const broadcastSignals = [];
    if (ippureSame && ippureSame.isBroadcast === true) broadcastSignals.push("IPPure 标记广播");
    if (raw.ip968 && raw.ip968.isBroadcast === true) broadcastSignals.push("ip968 标记广播");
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
    } else if (registeredCode && countryCode && registeredCode === countryCode) {
        nativeStatus = "native";
        nativeLabel = "原生 IP (Native · RIR 一致)";
    } else if (ippureSame && ippureSame.isBroadcast === false) {
        nativeStatus = "native";
        nativeLabel = "原生 IP (Native)";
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
        cfColo: cleanStr(raw.cfTrace && raw.cfTrace.colo),
    };
}

function buildTypes(raw, ptrInfo, identity) {
    const ippureSame = raw.ippure && !raw.ippure._egressMismatch ? raw.ippure : null;
    const rows = [];

    if (raw.ipinfo && ((raw.ipinfo.asn && raw.ipinfo.asn.type) || (raw.ipinfo.company && raw.ipinfo.company.type) || (raw.ipinfo.privacy && raw.ipinfo.privacy.hosting))) {
        rows.push({
            source: "IPinfo",
            usage: normType(raw.ipinfo.asn && raw.ipinfo.asn.type),
            company: normType(raw.ipinfo.company && raw.ipinfo.company.type),
            note: raw.ipinfo.privacy && raw.ipinfo.privacy.hosting ? "privacy.hosting=true" : "",
        });
    }
    if (raw.ip2location) {
        rows.push({
            source: "IP2Location",
            usage: normType(raw.ip2location.usage_type),
            company: normType(raw.ip2location.as_info && raw.ip2location.as_info.as_usage_type),
            note: raw.ip2location.net_speed ? `速率:${raw.ip2location.net_speed}` : "",
        });
    }
    if (raw.proxycheck) {
        const subDev = raw.proxycheck.devices && numOrNull(raw.proxycheck.devices.subnet);
        rows.push({
            source: "proxycheck",
            usage: normType(raw.proxycheck.type),
            company: raw.proxycheck.proxy === "yes" ? "代理 (proxy)" : "非代理",
            note: subDev !== null ? `同段活跃设备 ${subDev}` : "",
        });
    }
    if (raw.ipquery && raw.ipquery.risk) {
        const rk = raw.ipquery.risk;
        const u = rk.is_mobile ? "移动网络 (mobile)" : rk.is_datacenter ? "机房 (datacenter)" : "宽带/常规 (isp)";
        rows.push({ source: "ipquery", usage: u, company: "", note: "" });
    }
    if (raw.ipapi) {
        const u = raw.ipapi.mobile ? "移动网络 (mobile)" : raw.ipapi.hosting ? "机房 (hosting)" : "宽带/常规 (isp)";
        rows.push({ source: "ip-api", usage: u, company: "", note: raw.ipapi.proxy ? "proxy=true" : "" });
    }
    if (ippureSame) {
        const u = ippureSame.isResidential === true ? "住宅/家宽 (residential)" : "机房/商用 (hosting)";
        rows.push({ source: "IPPure", usage: u, company: "", note: ippureSame.isBroadcast ? "广播段" : "原生段" });
    }
    if (raw.ip968) {
        const u = raw.ip968.isResidential ? "住宅/家宽 (residential)" : raw.ip968.isDatacenter ? "机房 (datacenter)" : "商用/宽带";
        rows.push({ source: "ip968", usage: u, company: "", note: "" });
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
    if (raw.ipinfo) {
        const at = lower(raw.ipinfo.asn && raw.ipinfo.asn.type);
        const ct = lower(raw.ipinfo.company && raw.ipinfo.company.type);
        const host = !!(raw.ipinfo.privacy && raw.ipinfo.privacy.hosting);
        if (at === "isp" && ct === "isp" && !host) resScore += 2.6;
        else if (at === "hosting" || ct === "hosting" || host) dchScore += 2.6;
        else if (at === "business" || ct === "business") bizScore += 1.8;
        signals += 1;
    }
    if (raw.ip2location) {
        const u1 = upper(raw.ip2location.usage_type);
        const u2 = upper(raw.ip2location.as_info && raw.ip2location.as_info.as_usage_type);
        const combined = `${u1}/${u2}`;
        if (combined.includes("CDN")) cdnScore += 2.2;
        if (combined.includes("DCH")) dchScore += 2.2;
        if (combined.includes("MOB")) mobScore += 2.2;
        if (combined.includes("ISP") && !combined.includes("DCH")) resScore += 2.0;
        if (combined.includes("COM") || combined.includes("ORG")) bizScore += 1.4;
        signals += 1;
    }
    if (raw.proxycheck) {
        const pt = lower(raw.proxycheck.type);
        if (pt.includes("residential")) resScore += 2.0;
        else if (pt.includes("hosting") || pt.includes("vpn") || pt.includes("datacenter")) dchScore += 2.0;
        else if (pt.includes("wireless") || pt.includes("mobile")) mobScore += 2.0;
        else if (pt.includes("business")) bizScore += 1.5;
        signals += 1;
    }
    if (raw.ipquery && raw.ipquery.risk) {
        if (raw.ipquery.risk.is_mobile) mobScore += 1.5;
        else if (raw.ipquery.risk.is_datacenter) dchScore += 1.5;
        else resScore += 1.0;
        signals += 1;
    }
    if (raw.ipapi) {
        if (raw.ipapi.mobile) mobScore += 1.5;
        else if (raw.ipapi.hosting) dchScore += 1.5;
        else resScore += 1.0;
        signals += 1;
    }
    if (ippureSame) {
        if (ippureSame.isResidential === true) resScore += 1.8;
        else dchScore += 1.5;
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
    } else if (resScore >= 4.0 && dchScore <= 1.6) {
        kind = "residential";
        label = "真住宅家宽 (Residential ISP)";
        detail = `多库强一致 (${signals} 路信号)，适合高风控服务`;
    } else if (resScore >= 2.2 && dchScore >= 2.0) {
        kind = "dual_isp";
        label = "疑似双 ISP / 伪家宽 (Hybrid)";
        detail = "部分库标 ISP、部分库标机房，以目标站点实测为准";
    } else if (dchScore >= 2.0) {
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

function buildRiskScores(raw) {
    const list = [];

    if (raw.ippure && numOrNull(raw.ippure.fraudScore) !== null) {
        const sc = numOrNull(raw.ippure.fraudScore);
        list.push({
            name: raw.ippure._egressMismatch ? "IPPure (分流出口)" : "IPPure",
            available: true,
            score: sc,
            weight: raw.ippure._egressMismatch ? 0 : 0.22,
            level: levelFromBands(sc, [[80, "极高风险", 4], [70, "高风险", 3], [40, "中风险", 2], [0, "低风险", 0]]),
            detail: raw.ippure._egressMismatch ? `${sc} · 出口 ${raw.ippure.ip}` : `${sc} / 100`,
        });
    } else {
        list.push(missingScore("IPPure"));
    }

    if (raw.scamalytics && numOrNull(raw.scamalytics.score) !== null) {
        const sc = numOrNull(raw.scamalytics.score);
        list.push({
            name: "Scamalytics",
            available: true,
            score: sc,
            weight: 0.24,
            level: levelFromBands(sc, [[90, "极高风险", 4], [60, "高风险", 3], [20, "中风险", 2], [0, "低风险", 0]]),
            detail: `${sc} / 100${raw.scamalytics.isBlacklisted ? " · 外部黑名单" : ""}`,
        });
    } else {
        list.push(missingScore("Scamalytics"));
    }

    if (raw.ip2location && numOrNull(raw.ip2location.fraud_score) !== null) {
        const sc = numOrNull(raw.ip2location.fraud_score);
        list.push({
            name: "IP2Location",
            available: true,
            score: sc,
            weight: 0.18,
            level: levelFromBands(sc, [[66, "高风险", 3], [33, "中风险", 2], [0, "低风险", 0]]),
            detail: `${sc} / 100`,
        });
    } else {
        list.push(missingScore("IP2Location"));
    }

    if (raw.proxycheck && numOrNull(raw.proxycheck.risk) !== null) {
        const sc = numOrNull(raw.proxycheck.risk);
        list.push({
            name: "proxycheck",
            available: true,
            score: sc,
            weight: 0.16,
            level: levelFromBands(sc, [[66, "高风险", 3], [33, "中风险", 2], [0, "低风险", 0]]),
            detail: `${sc} / 100${raw.proxycheck.proxy === "yes" ? " · Proxy" : ""}`,
        });
    } else {
        list.push(missingScore("proxycheck"));
    }

    if (raw.ip968 && numOrNull(raw.ip968.fraudScore) !== null) {
        const sc = numOrNull(raw.ip968.fraudScore);
        list.push({
            name: "ip968",
            available: true,
            score: sc,
            weight: 0.10,
            level: levelFromBands(sc, [[75, "高风险", 3], [40, "中风险", 2], [0, "低风险", 0]]),
            detail: `${sc} / 100`,
        });
    } else {
        list.push(missingScore("ip968"));
    }

    if (raw.ipquery && raw.ipquery.risk && numOrNull(raw.ipquery.risk.risk_score) !== null) {
        const sc = numOrNull(raw.ipquery.risk.risk_score);
        list.push({
            name: "ipquery",
            available: true,
            score: sc,
            weight: 0.10,
            level: levelFromBands(sc, [[70, "高风险", 3], [35, "中风险", 2], [0, "低风险", 0]]),
            detail: `${sc} / 100`,
        });
    } else {
        list.push(missingScore("ipquery"));
    }

    return list;
}

function buildRiskFactors(raw) {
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
        pushSource("IP2Location", raw.ip2location.country_code, {
            代理: anyTrue([raw.ip2location.is_proxy, p.is_public_proxy, p.is_web_proxy]),
            VPN: p.is_vpn,
            Tor: p.is_tor,
            机房: p.is_data_center,
            滥用: p.is_spammer,
            机器人: anyTrue([p.is_web_crawler, p.is_scanner, p.is_botnet]),
        });
    }

    if (raw.scamalytics && raw.scamalytics.flags) {
        const f = raw.scamalytics.flags;
        pushSource("Scamalytics", raw.scamalytics.countryCode, {
            VPN: f.vpn,
            代理: anyTrue([f.publicProxy, f.webProxy]),
            Tor: f.tor,
            机房: f.datacenter,
            中继: f.appleRelay,
            黑名单: anyTrue([raw.scamalytics.isBlacklisted, f.firehol]),
            机器人: f.robot,
        });
    }

    if (raw.proxycheck) {
        const isProxy = raw.proxycheck.proxy === "yes";
        const pt = lower(raw.proxycheck.type);
        pushSource("proxycheck", raw.proxycheck.isocode, {
            代理: isProxy,
            VPN: pt.includes("vpn"),
            机房: pt.includes("hosting") || pt.includes("datacenter"),
        });
    }

    if (raw.ipquery && raw.ipquery.risk) {
        const r = raw.ipquery.risk;
        pushSource("ipquery", raw.ipquery.location && raw.ipquery.location.country_code, {
            VPN: r.is_vpn,
            代理: r.is_proxy,
            Tor: r.is_tor,
            机房: r.is_datacenter,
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
        let hit = 0;
        let total = 0;
        sources.forEach((s) => {
            if (typeof s.checks[dim] === "boolean") {
                total += 1;
                if (s.checks[dim]) hit += 1;
            }
        });
        return { dim, hit, total };
    }).filter((d) => d.total > 0);

    return { sources, summary };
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
                country: loc.countryCode,
                asn: loc.asn,
                org: loc.org,
            };
        }
        map[o.ip].sources.push(o.detail ? `${o.source} (${o.detail})` : o.source);
    });
    const groups = Object.keys(map).map((k) => map[k]).sort((a, b) => Number(b.primary) - Number(a.primary));
    return {
        primaryIp,
        ipv6,
        dualStack: !!ipv6,
        splitDetected: groups.length > 1,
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

function computeForensicVerdict(identity, types, scores, factors, dnsbl, egress) {
    const weighted = scores.filter((s) => s.available && s.weight > 0 && s.score !== null);
    let baseRisk = 25;
    if (weighted.length > 0) {
        const wSum = weighted.reduce((acc, s) => acc + s.weight, 0);
        baseRisk = weighted.reduce((acc, s) => acc + s.score * (s.weight / wSum), 0);
    }

    let penalty = 0;
    const dimMap = {};
    factors.summary.forEach((d) => { dimMap[d.dim] = d; });

    const ratio = (name) => (dimMap[name] && dimMap[name].total ? dimMap[name].hit / dimMap[name].total : 0);
    if (ratio("Tor") > 0) penalty += 35;
    if (ratio("黑名单") > 0) penalty += 22;
    if (ratio("滥用") > 0) penalty += Math.round(20 * ratio("滥用"));
    if (ratio("VPN") >= 0.4) penalty += Math.round(18 * ratio("VPN"));
    if (ratio("代理") >= 0.4) penalty += Math.round(16 * ratio("代理"));
    if (ratio("机器人") > 0) penalty += 14;
    if (dnsbl.listedCount > 0) penalty += Math.min(35, dnsbl.listedCount * 16);
    if (dnsbl.sfs && dnsbl.sfs.appears > 0) penalty += Math.min(18, 8 + dnsbl.sfs.frequency);

    if (types.verdict.kind === "cdn") penalty += 14;
    else if (types.verdict.kind === "datacenter") penalty += 6;
    else if (types.verdict.kind === "residential" && baseRisk < 20 && dnsbl.listedCount === 0) penalty -= 6;

    const riskScore = Math.max(0, Math.min(100, Math.round(baseRisk * 0.78 + penalty)));
    const purityScore = Math.max(0, Math.min(100, 100 - riskScore));

    let grade = "B";
    let level = "中等可用";
    let color = "#FF9F0A";
    if (purityScore >= 86) { grade = "S"; level = "极纯净"; color = "#30D158"; }
    else if (purityScore >= 72) { grade = "A"; level = "优质纯净"; color = "#32D74B"; }
    else if (purityScore >= 55) { grade = "B"; level = "中风险 / 可用"; color = "#FF9F0A"; }
    else if (purityScore >= 35) { grade = "C"; level = "高风险"; color = "#FF6961"; }
    else { grade = "D"; level = "极高风险"; color = "#FF453A"; }

    const cc = identity.countryCode;
    const aiCountryOk = cc && !AI_RESTRICTED_COUNTRIES.has(cc);
    const scenarios = [
        {
            name: "Claude / 严风控 AI",
            status: !aiCountryOk
                ? "no"
                : (types.verdict.kind === "residential" || types.verdict.kind === "mobile") && purityScore >= 72
                    ? "yes"
                    : types.verdict.kind === "cdn" || purityScore < 55
                        ? "no"
                        : "warn",
            reason: !aiCountryOk
                ? `地区 ${cc || "未知"} 受限`
                : types.verdict.kind === "cdn"
                    ? "CDN 共享出口易被拒"
                    : purityScore >= 72 && (types.verdict.kind === "residential" || types.verdict.kind === "mobile")
                        ? "家宽低风控，极佳"
                        : purityScore >= 55
                            ? "机房/商宽可用，建议备家宽"
                            : "风险分偏高，易触发风控",
        },
        {
            name: "Google / CF 过盾",
            status: dnsbl.listedCount > 0 || purityScore < 45
                ? "no"
                : types.verdict.kind === "cdn" || purityScore < 70
                    ? "warn"
                    : "yes",
            reason: dnsbl.listedCount > 0
                ? `命中 ${dnsbl.listedCount} 个黑名单，易弹验证`
                : purityScore >= 70 && types.verdict.kind !== "cdn"
                    ? "黑名单洁净，过盾顺畅"
                    : "偶发人机验证",
        },
        {
            name: "流媒体 / 社媒",
            status: identity.nativeStatus === "native" && purityScore >= 65 ? "yes" : "warn",
            reason: identity.nativeStatus === "native" && purityScore >= 65
                ? "原生定位一致，解锁潜力高"
                : identity.nativeStatus === "broadcast"
                    ? "广播 IP，具体看流媒体实测"
                    : "需结合流媒体模块实测",
        },
        {
            name: "GitHub / 日常浏览",
            status: purityScore >= 30 ? "yes" : "warn",
            reason: purityScore >= 30 ? "完全胜任" : "IP 污点较重",
        },
    ];

    return {
        purityScore,
        riskScore,
        grade,
        level,
        color,
        numericEngines: weighted.length,
        factorEngines: factors.sources.length,
        scenarios,
        egressWarning: egress.splitDetected ? "检测到多出口分流（不同站点落地 IP 不一致）" : "",
    };
}

function buildAudit(raw, telemetry, phase1Ms, totalMs) {
    const checks = [
        ["Cloudflare Trace", !!raw.cfTrace],
        ["IPPure", !!raw.ippure],
        ["IPinfo", !!raw.ipinfo],
        ["ipquery", !!raw.ipquery],
        ["proxycheck", !!raw.proxycheck],
        ["ip-api", !!raw.ipapi],
        ["ip968", !!raw.ip968],
        ["IP2Location", !!raw.ip2location],
        ["Scamalytics", !!raw.scamalytics],
        ["RDAP RIR", !!raw.rdap],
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
        flags: {
            datacenter: yn(rowMap["datacenter"]),
            vpn: yn(rowMap["anonymizing vpn"] || rowMap["vpn"]),
            tor: yn(rowMap["tor exit node"]),
            publicProxy: yn(rowMap["public proxy"]),
            webProxy: yn(rowMap["web proxy"]),
            robot: yn(rowMap["search engine robot"]),
            appleRelay: yn(rowMap["apple icloud private relay"]),
            firehol: yn(rowMap["firehol"]),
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
            : `全源一致 (${id.countryConsensus.matched}/${id.countryConsensus.total} 库)`;
        const mapLink = id.lat !== null && id.lon !== null
            ? `<a class="ipq-link" href="https://maps.apple.com/?ll=${id.lat},${id.lon}" target="_blank" rel="noopener">Apple 地图 (${id.lat.toFixed(2)}, ${id.lon.toFixed(2)})</a>`
            : "无坐标";
        const scenariosHtml = v.scenarios.map((s) =>
            `<div class="ipq-sc"><span class="ipq-dot ipq-dot-${s.status}"></span><span class="ipq-sc-n">${esc(s.name)}</span><span class="ipq-sc-r">${esc(s.reason)}</span></div>`
        ).join("");

        const html = [
            `<div class="ipq-kpi-grid">`,
            `<div class="ipq-kpi"><div class="ipq-kpi-l">综合纯净度</div><div class="ipq-kpi-v" style="color:${v.color}">${v.grade} · ${v.purityScore}<span class="ipq-unit">/100</span></div><div class="ipq-kpi-s">${esc(v.level)} · 风险分 ${v.riskScore}</div></div>`,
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
            `纯净度: ${v.grade} ${v.purityScore}/100 (${v.level}) | 性质: ${report.nature.label} | ${id.nativeLabel}`,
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
            `<div class="ipq-banner"><strong>加权综合风险分：${v.riskScore} / 100</strong>（纯净度 ${v.purityScore} · ${v.grade} 级 · 基于 ${v.numericEngines} 引擎）</div>`,
            `<div class="ipq-score-list">${rows}</div>`,
            `<div class="ipq-note">${esc(cacheTag)} · 权重经可用引擎动态归一化。</div>`,
        ].join("");
        const text = [
            `【多引擎风险评分】综合风险 ${v.riskScore}/100 (纯净度 ${v.purityScore})`,
            ...report.scores.map((s) => `  - ${s.name}: ${s.available ? `${s.detail} (${s.level.label})` : "未返回"}`),
        ].join("\n");
        return { html, text };
    }

    if (mod === "factors") {
        const chips = report.factors.summary.map((d) => {
            const cls = d.hit === 0 ? "ok" : (d.dim === "机房" ? "warn" : "bad");
            return `<span class="ipq-chip ipq-b-${cls}">${esc(d.dim)} ${d.hit}/${d.total}</span>`;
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
            `【风险因子共识】` + report.factors.summary.map((d) => `${d.dim}:${d.hit}/${d.total}`).join(" · "),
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
            const label = !z.checked ? `${z.label}: 跳过` : z.listed ? `${z.label}: 命中 (${z.code})` : `${z.label}: 洁净`;
            return `<span class="ipq-chip ipq-b-${cls}">${esc(label)}</span>`;
        }).join("");
        const sfsText = d.sfs
            ? (d.sfs.appears > 0 ? `命中 (${d.sfs.frequency} 次举报${d.sfs.lastSeen ? ` · 最近 ${d.sfs.lastSeen}` : ""})` : "洁净 (0 次举报)")
            : "未返回";
        const rdapText = d.rdap
            ? [d.rdap.country ? `${flagEmoji(d.rdap.country)} ${d.rdap.country}` : "", d.rdap.cidr || d.rdap.range, d.rdap.name].filter(Boolean).join(" · ")
            : "未返回";
        const html = [
            `<div class="ipq-banner">${d.listedCount === 0 ? `<strong class="ipq-txt-ok">4 路实时 DNSBL 全绿洁净</strong>` : `<strong class="ipq-txt-bad">警告：命中 ${d.listedCount} 个实时黑名单</strong>`}</div>`,
            `<div class="ipq-chip-wrap">${zoneChips}</div>`,
            `<div class="ipq-kv-list">`,
            kvRow("StopForumSpam", sfsText),
            kvRow("PTR 反向解析", d.ptr.hostname ? `${d.ptr.hostname} · ${d.ptr.label}` : "无 PTR 记录"),
            kvRow("RDAP 权威分配", rdapText),
            `</div>`,
            `<div class="ipq-note">通过 Google/Cloudflare DoH 实时查询，已过滤公共解析器策略误报码。</div>`,
        ].join("");
        const text = [
            `【实时黑名单与反解】DNSBL 命中 ${d.listedCount}/${d.checkedCount} | StopForumSpam: ${sfsText}`,
            `PTR: ${d.ptr.hostname || "无"} (${d.ptr.label}) | RDAP: ${rdapText}`,
        ].join("\n");
        return { html, text };
    }

    if (mod === "egress") {
        const e = report.egress;
        const rows = e.groups.map((g) => {
            const addr = maskIP ? maskIPAddress(g.ip) : g.ip;
            return `<div class="ipq-fcard"><div class="ipq-fcard-h"><span>${esc(addr)}${g.primary ? ' <span class="ipq-badge ipq-b-ok">主出口</span>' : ' <span class="ipq-badge ipq-b-warn">分流出口</span>'}</span><span>${g.country ? `${flagEmoji(g.country)} ${esc(g.country)}` : ""} ${esc(g.asn)}</span></div><div class="ipq-fcard-b">${esc(g.sources.join(" · "))}</div></div>`;
        }).join("");
        const html = [
            `<div class="ipq-banner">${e.splitDetected ? '<strong class="ipq-txt-warn">检测到多出口分流</strong>：不同目标域名经过了不同落地 IP。' : '<strong class="ipq-txt-ok">出口一致</strong>：各探针落地 IP 完全一致。'}</div>`,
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
        `<tr><td>${esc(r.name)}</td><td>${r.ok ? `<span class="ipq-txt-ok">HTTP ${r.status}</span>` : `<span class="ipq-txt-bad">${esc(r.error || `HTTP ${r.status}`)}</span>`}</td><td>${r.ms} ms</td></tr>`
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

function renderNativeHtml(report, quickMode) {
    const id = report.identity;
    const v = report.verdict;
    const d = report.dnsbl;
    const isRiskOnly = quickMode === "quick-risk";

    const kv = (label, valueHtml) =>
        `<div class="r-line"><span class="r-lbl">${esc(label)}</span>&nbsp;&nbsp;<span class="r-val">${valueHtml}</span></div>`;

    const shortNature = (label) => String(label || "")
        .replace(/\s*\((?:Datacenter|Residential|Business|Mobile)\)/gi, "")
        .replace("CDN / Anycast 边缘", "CDN / Anycast")
        .trim();
    const shortNative = (label) => String(label || "")
        .replace(/\s*\((?:Native|Broadcast)\)/gi, "")
        .replace("Anycast / CDN 出口", "Anycast 共享出口")
        .trim();
    const shortScore = (s) => {
        const num = s.score !== null && s.score !== undefined ? `${s.score}` : esc(s.detail);
        return s.name.includes("分流") ? `分流 ${num}` : num;
    };
    const shortEngineName = (name) => String(name || "").replace(/\s*\(分流出口\)/, "");

    const scoreRows = report.scores.filter((s) => s.available).map((s) => {
        const c = s.level.sev >= 3 ? "#FF453A" : s.level.sev === 2 ? "#FF9F0A" : "#30D158";
        return `<div class="r-line"><span style="color:${c}">●</span>&nbsp;<span class="r-val">${esc(shortEngineName(s.name))}</span>&nbsp;&nbsp;<span class="r-val" style="color:${c}">${esc(shortScore(s))} · ${esc(s.level.label)}</span></div>`;
    }).join("");

    const hitFactors = report.factors.summary.filter((item) => item.hit > 0);
    const cleanFactors = report.factors.summary.filter((item) => item.hit === 0);
    const factorHitText = hitFactors.map((item) => `${item.dim}(${item.hit}/${item.total})`).join(" · ");
    const factorCleanText = cleanFactors.map((item) => item.dim).join(" · ");

    const dnsblPairs = [];
    for (let i = 0; i < d.zones.length; i += 2) {
        const pair = d.zones.slice(i, i + 2).map((z) => {
            const c = !z.checked ? "#8E8E93" : z.listed ? "#FF453A" : "#30D158";
            const st = !z.checked ? "超时" : z.listed ? "命中" : "洁净";
            return `<span style="color:${c};font-weight:600">● ${esc(z.label)} ${st}</span>`;
        }).join("&nbsp;&nbsp;&nbsp;");
        dnsblPairs.push(`<div class="r-line">${pair}</div>`);
    }
    const dnsblSummaryHtml = d.checkedCount === 0
        ? `<span style="color:#8E8E93">未返回</span>`
        : d.listedCount > 0
            ? `<span style="color:#FF453A">命中 ${d.listedCount}/${d.checkedCount} (${esc(d.zones.filter((z) => z.listed).map((z) => z.label).join(","))})</span>`
            : `<span style="color:#30D158">${d.checkedCount}/${d.zones.length} 洁净</span>`;

    const shortScenName = (name) => ({
        "Claude / 严风控 AI": "Claude / AI",
        "Google / CF 过盾": "Google 过盾",
        "流媒体 / 社媒": "流媒体",
        "GitHub / 日常浏览": "日常 / GitHub",
    }[name] || name);
    const shortScenReason = (reason) => String(reason || "")
        .replace("需结合流媒体模块实测", "结合流媒体实测")
        .replace("广播 IP，具体看流媒体实测", "广播段，看实测")
        .replace("纯净度与风险控制优秀", "风控表现优秀")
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
        const compactLoc = String(ent.locationLabel || "").replace(/\s+[A-Z]{2}\s*·\s*/, " ").trim();
        const loc = compactLoc ? ` · ${truncate(compactLoc, 16)}` : "";
        const subIp = ent.ip ? `<div class="r-sub">入口 IP · ${esc(ent.ip)}${ent.protocol ? ` · ${esc(ent.protocol)}` : ""}</div>` : "";
        return kv("入口", esc(`${topo}${loc}`)) + subIp;
    })();

    const asnLine = [id.asn, truncate(id.org, 24)].filter(Boolean).join(" · ");
    const locLine = `${id.locationLabel} (${id.countryConsensus.matched}/${id.countryConsensus.total}库)`;
    const secSec = (report.timing.totalMs / 1000).toFixed(1);

    const bodySections = isRiskOnly
        ? [
            `<div class="r-sec">▮ 多库风险评分 (${v.numericEngines}库)</div>${scoreRows || '<div class="r-muted">暂无可用评分</div>'}`,
            `<div class="r-sec">▮ 风险因子 (${v.factorEngines}库)</div>`
                + (factorHitText ? `<div class="r-line"><span style="color:#FF453A;font-weight:600">命中</span>&nbsp;&nbsp;<span style="color:#FF453A;font-weight:600">${esc(factorHitText)}</span></div>` : "")
                + (factorCleanText ? `<div class="r-line"><span style="color:#30D158;font-weight:600">未命中</span>&nbsp;&nbsp;<span style="color:#30D158">${esc(factorCleanText)}</span></div>` : ""),
            `<div class="r-sec">▮ 黑名单与反解</div>`
                + dnsblPairs.join("")
                + kv("SFS 论坛", d.sfs ? (d.sfs.appears > 0 ? `<span style="color:#FF453A">命中 ${d.sfs.frequency} 次</span>` : `<span style="color:#30D158">洁净</span>`) : `<span style="color:#8E8E93">未返回</span>`)
                + kv("PTR 反解", esc(truncate(id.ptr || "无", 28))),
        ]
        : [
            `<div class="r-sec">▮ 基础画像</div>`
                + kv("性质", esc(shortNature(report.nature.label)))
                + kv("原生", esc(shortNative(id.nativeLabel)))
                + entranceRows
                + (report.ipv6 ? kv("IPv6", esc(truncate(report.ipv6, 26))) : "")
                + (report.egress.splitDetected ? kv("分流", `<span style="color:#FF9F0A">多出口落地不一致</span>`) : ""),
            `<div class="r-sec">▮ 风险与黑名单</div>`
                + (scoreRows || '<div class="r-muted">暂无可用评分</div>')
                + kv("黑名单", dnsblSummaryHtml)
                + kv("风险项", factorHitText ? `<span style="color:#FF453A">${esc(factorHitText)}</span>` : `<span style="color:#30D158">全部未命中</span>`),
            `<div class="r-sec">▮ 场景建议</div>${scenarioRows}`,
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
        `<div class="r-grade" style="color:${v.color}">● ${v.grade} 级 · 纯净度 ${v.purityScore} · ${esc(v.level)}</div>`,
        `<div class="r-loc">${esc(locLine)}</div>`,
        asnLine ? `<div class="r-asn">${esc(asnLine)}</div>` : "",
        bodySections.join(""),
        `<div class="r-foot">IP 质量体检 Pro v${VERSION} · ${report.audit.okCount}/${report.audit.totalCount} · ${secSec}s</div>`,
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
            telemetry.push({ name, ok: false, status: 0, ms, error: "超时" });
            resolve({ ok: false, status: 0, ms, body: "", headers: {}, error: "超时" });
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
                    telemetry.push({ name, ok: false, status, ms, error: errStr.slice(0, 48) });
                    return resolve({ ok: false, status, ms, body: "", headers: {}, error: errStr });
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
            telemetry.push({ name, ok: false, status: 0, ms, error: errStr.slice(0, 48) });
            resolve({ ok: false, status: 0, ms, body: "", headers: {}, error: errStr });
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
