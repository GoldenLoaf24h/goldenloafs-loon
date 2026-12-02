/**
 * 节点检测 · AI 与流媒体解锁 + 地区一致性引擎
 *
 * 同时服务于：
 * 1) Loon 原生快捷入口：quick-media
 * 2) Safari 网页工作台 API：media / regions
 *
 * 11 项核心服务限流并发执行（默认并发 4，避免单代理隧道 TLS 握手拥塞；覆盖 Claude、ChatGPT、Gemini、Grok、Google 过盾、
 * Netflix 全剧/自制分级、YouTube Premium、Disney+、TikTok、Spotify、Reddit），
 * 原生快捷检测按节点持久化缓存，同节点下次直接读取不重复请求；网页会话下共享 90s 缓存。
 *
 * @Project: GoldenLoaf's Loon (https://github.com/GoldenLoaf24h/goldenloafs-loon)
 * @Version: 1.1.3
 */

"use strict";

const VERSION = "1.1.3";
const SESSION_KEY = "myloon.ipq.session";
const CORE_CACHE_KEY = "myloon.ipq.core";
const MEDIA_CACHE_KEY = "myloon.ipq.media";
const NODE_MEDIA_CACHE_KEY = "myloon.ipq.nodeCache.media";
const MAX_CACHED_NODES = 80;
const SESSION_TTL_MS = 30 * 60 * 1000;
const CACHE_TTL_MS = 90 * 1000;
const USER_AGENT = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.4 Mobile/15E148 Safari/604.1";
const DISNEY_CLIENT_TOKEN = "ZGlzbmV5JmJyb3dzZXImMS4wLjA.Cu56AgSfBTDag5NiRA81oLHkDZfu5L3CKadnefEAY84";

const AI_BLOCKED_ISO2 = new Set(["CN", "HK", "MO", "RU", "BY", "KP", "IR", "SY", "CU", "VE", "AF"]);
const ISO3_TO_ISO2 = {
    USA: "US", JPN: "JP", SGP: "SG", KOR: "KR", GBR: "GB", DEU: "DE", FRA: "FR",
    CAN: "CA", AUS: "AU", TWN: "TW", HKG: "HK", MAC: "MO", CHN: "CN", NLD: "NL",
    CHE: "CH", SWE: "SE", NOR: "NO", FIN: "FI", DNK: "DK", IRL: "IE", ITA: "IT",
    ESP: "ES", PRT: "PT", POL: "PL", AUT: "AT", BEL: "BE", LUX: "LU", IND: "IN",
    IDN: "ID", MYS: "MY", THA: "TH", VNM: "VN", PHL: "PH", BRA: "BR", MEX: "MX",
    ARG: "AR", CHL: "CL", TUR: "TR", ARE: "AE", ISR: "IL", ZAF: "ZA", NZL: "NZ",
    RUS: "RU", UKR: "UA", BLR: "BY", IRN: "IR", PRK: "KP", SYR: "SY", CUB: "CU",
};

const startedAt = Date.now();
const mode = normalizeArg(typeof $argument !== "undefined" ? $argument : "");
const isWebRequest = typeof $request !== "undefined" && $request && typeof $request.url === "string";

main().catch((err) => {
    const msg = err && err.message ? err.message : String(err || "解锁检测异常");
    if (isWebRequest) {
        respondJson(500, {
            ok: false,
            module: mode || "media",
            title: mode === "regions" ? "服务地区一致性" : "AI 与流媒体解锁",
            durationMs: Date.now() - startedAt,
            error: msg,
        });
    } else {
        $done({
            title: "节点检测 · AI 与流媒体",
            content: `检测失败：${msg}`,
            icon: "exclamationmark.triangle",
            "title-color": "#FF453A",
        });
    }
});

async function main() {
    if (isWebRequest) return handleWeb();
    return handleNative();
}

async function handleNative() {
    const envParams = typeof $environment !== "undefined" && $environment && $environment.params
        ? $environment.params
        : {};
    const node = String(envParams.node || "").trim();
    if (!node) {
        return $done({
            title: "节点检测 · AI 与流媒体",
            content: "未获取到目标节点，请从 Loon 节点或策略组页面运行。",
            icon: "network.slash",
        });
    }
    let data = null;
    let cacheMeta = { hit: false, savedAt: 0, cached: false };
    const nodeCache = readNodeCacheMap(NODE_MEDIA_CACHE_KEY);
    const entry = nodeCache[node];
    if (entry && entry.data && Array.isArray(entry.data.items) && entry.data.items.length > 0) {
        data = entry.data;
        cacheMeta = { hit: true, savedAt: Number(entry.savedAt || Date.now()), cached: true };
    }

    if (!data) {
        data = await collectMediaSuite(node);
        const hasResolved = Array.isArray(data.items) && data.items.some((x) => x.status !== "unknown");
        const savedAt = Date.now();
        if (hasResolved) {
            writeNodeCacheEntry(NODE_MEDIA_CACHE_KEY, node, { savedAt, data });
        }
        cacheMeta = { hit: false, savedAt, cached: hasResolved };
    }

    const html = renderNativeHtml(data, cacheMeta);
    const aiYes = data.items.filter((x) => x.group === "AI" && x.status === "yes").length;
    $done({
        title: "\u200B",
        htmlMessage: html,
        icon: "play.tv.fill",
        "title-color": aiYes >= 3 ? "#30D158" : aiYes >= 1 ? "#FF9F0A" : "#FF453A",
    });
}

async function handleWeb() {
    const mod = mode === "regions" ? "regions" : "media";
    const url = String($request.url || "");
    const runId = queryValue(url, "run");
    const forceFresh = queryValue(url, "fresh") === "1";

    const session = readJsonStore(SESSION_KEY);
    if (!session || !session.node || !runId || runId !== session.id) {
        return respondJson(409, {
            ok: false,
            module: mod,
            title: mod === "regions" ? "服务地区一致性" : "AI 与流媒体解锁",
            error: "检测会话无效，请返回 Loon 重新启动",
        });
    }
    if (Date.now() - Number(session.createdAt || 0) > SESSION_TTL_MS) {
        return respondJson(410, {
            ok: false,
            module: mod,
            title: mod === "regions" ? "服务地区一致性" : "AI 与流媒体解锁",
            error: "检测会话已过期，请返回 Loon 重新启动",
        });
    }

    let data = null;
    let cacheHit = false;
    if (!forceFresh) {
        const cached = readJsonStore(MEDIA_CACHE_KEY);
        if (
            cached
            && cached.sessionId === session.id
            && cached.node === session.node
            && cached.data
            && (Date.now() - Number(cached.savedAt || 0) <= CACHE_TTL_MS)
        ) {
            data = cached.data;
            cacheHit = true;
        }
    }

    if (!data) {
        data = await collectMediaSuite(session.node);
        const savedAt = Date.now();
        writeJsonStore(MEDIA_CACHE_KEY, {
            sessionId: session.id,
            node: session.node,
            savedAt,
            data,
        });
        if (Array.isArray(data.items) && data.items.some((x) => x.status !== "unknown")) {
            writeNodeCacheEntry(NODE_MEDIA_CACHE_KEY, session.node, { savedAt, data });
        }
    }

    let refCountry = data.refCountry || "";
    const coreCached = readJsonStore(CORE_CACHE_KEY);
    if (coreCached && coreCached.sessionId === session.id && coreCached.report && coreCached.report.identity) {
        refCountry = coreCached.report.identity.countryCode || refCountry;
    }

    const rendered = mod === "regions"
        ? renderRegionsWeb(data, refCountry, cacheHit)
        : renderMediaWeb(data, cacheHit);

    respondJson(200, {
        ok: true,
        module: mod,
        title: mod === "regions" ? "服务地区一致性" : "AI 与流媒体解锁",
        version: VERSION,
        node: session.node,
        cacheHit,
        durationMs: Date.now() - startedAt,
        html: rendered.html,
        text: rendered.text,
    });
}

// ============================================================================
// 11-Platform Parallel Unlock Suite
// ============================================================================

async function collectMediaSuite(node) {
    const t0 = Date.now();
    const suiteDeadline = t0 + 12500;
    const runTask = (fn, name, group, maxMs) => () => {
        const taskStart = Date.now();
        const budget = Math.max(1500, Math.min(maxMs, suiteDeadline - taskStart));
        return new Promise((resolve) => {
            let done = false;
            const timer = setTimeout(() => {
                if (done) return;
                done = true;
                resolve(item(name, group, "unknown", "", "探测超时", Date.now() - taskStart));
            }, budget);
            Promise.resolve().then(fn).then((val) => {
                if (done) return;
                done = true;
                clearTimeout(timer);
                resolve(val);
            }, (err) => {
                if (done) return;
                done = true;
                clearTimeout(timer);
                resolve(item(name, group, "unknown", "", String(err && err.message || err || "异常"), Date.now() - taskStart));
            });
        });
    };
    const tasks = [
        runTask(() => checkGemini(node), "Gemini", "AI", 7000),
        runTask(() => checkClaude(node), "Claude", "AI", 4500),
        runTask(() => checkChatGPT(node), "ChatGPT", "AI", 4800),
        runTask(() => checkGrok(node), "Grok (xAI)", "AI", 4200),
        runTask(() => checkGoogleCaptcha(node), "Google 搜索", "AI", 4500),
        runTask(() => checkNetflix(node), "Netflix", "流媒体", 5500),
        runTask(() => checkYouTube(node), "YouTube Premium", "流媒体", 4800),
        runTask(() => checkDisneyPlus(node), "Disney+", "流媒体", 6800),
        runTask(() => checkTikTok(node), "TikTok", "流媒体", 4800),
        runTask(() => checkSpotify(node), "Spotify", "流媒体", 4800),
        runTask(() => checkReddit(node), "Reddit", "社区", 4500),
    ];
    const rawResults = await runWithConcurrency(tasks, 4);
    const order = ["Claude", "ChatGPT", "Gemini", "Grok (xAI)", "Google 搜索", "Netflix", "YouTube Premium", "Disney+", "TikTok", "Spotify", "Reddit"];
    const results = order.map((n) => rawResults.find((r) => r && r.name === n)).filter(Boolean);

    const counts = {};
    results.forEach((r) => {
        if (r.region && /^[A-Z]{2}$/.test(r.region)) {
            counts[r.region] = (counts[r.region] || 0) + 1;
        }
    });
    const refCountry = Object.keys(counts).sort((a, b) => counts[b] - counts[a])[0] || "";
    return {
        node,
        totalMs: Date.now() - t0,
        refCountry,
        items: results,
    };
}

async function checkClaude(node) {
    const t0 = Date.now();
    const [traceRes, apiRes] = await Promise.all([
        req("GET", "https://claude.ai/cdn-cgi/trace", node, 3800),
        req("GET", "https://claude.ai/api/organizations", node, 4000),
    ]);
    const ms = Date.now() - t0;
    const trace = parseTrace(traceRes.body);
    const loc = cleanCountry(trace.loc);

    if (loc && AI_BLOCKED_ISO2.has(loc)) {
        return item("Claude", "AI", "no", loc, `地区 ${loc} 不支持`, ms);
    }
    if (apiRes.ok && apiRes.status === 401) {
        return item("Claude", "AI", "yes", loc, "API 可达 (未登录 401)", ms);
    }
    if (apiRes.ok && /unavailable|not available|app_unavailable/i.test(apiRes.body)) {
        return item("Claude", "AI", "no", loc, "明确返回地区不可用", ms);
    }
    if (apiRes.ok && apiRes.status === 403 && /just a moment|challenge/i.test(apiRes.body)) {
        return item("Claude", "AI", loc ? "partial" : "warn", loc, "边缘可达 · 触发 CF 盾 (建议家宽)", ms);
    }
    if (traceRes.ok && loc) {
        return item("Claude", "AI", "yes", loc, `边缘可达 (${trace.colo || loc})`, ms);
    }
    return item("Claude", "AI", "unknown", loc, humanizeHttpError(traceRes.error || apiRes.error, true), ms);
}

async function checkChatGPT(node) {
    const t0 = Date.now();
    const [traceRes, compRes, iosRes] = await Promise.all([
        req("GET", "https://chatgpt.com/cdn-cgi/trace", node, 3800),
        req("GET", "https://api.openai.com/compliance/cookie_requirements", node, 4000),
        req("GET", "https://ios.chat.openai.com/", node, 4000),
    ]);
    const ms = Date.now() - t0;
    const trace = parseTrace(traceRes.body);
    const loc = cleanCountry(trace.loc);
    const compBody = lower(compRes.body);
    const iosBody = lower(iosRes.body);

    if (compBody.includes("unsupported_country") || (loc && AI_BLOCKED_ISO2.has(loc))) {
        return item("ChatGPT", "AI", "no", loc, "地区不支持 (unsupported_country)", ms);
    }
    if (iosBody.includes("disallowed isp")) {
        return item("ChatGPT", "AI", "partial", loc, "Web 可达 · App 拒接当前 ISP", ms);
    }
    if (iosBody.includes("sorry, you have been blocked")) {
        return item("ChatGPT", "AI", "partial", loc, "Web 可达 · iOS 入口被 CF 拦截", ms);
    }
    const iosOk = iosBody.includes("request is not allowed") || (iosRes.status >= 200 && iosRes.status < 400);
    const webOk = compRes.status >= 200 && compRes.status < 400;
    if (webOk && iosOk) {
        return item("ChatGPT", "AI", "yes", loc, "全解锁 (Web + iOS App)", ms);
    }
    if (webOk) {
        return item("ChatGPT", "AI", "partial", loc, "仅 Web 合规端点可达", ms);
    }
    return item("ChatGPT", "AI", "unknown", loc, compRes.error || traceRes.error ? humanizeHttpError(compRes.error || traceRes.error, true) : `HTTP ${compRes.status}`, ms);
}

async function checkGemini(node) {
    const t0 = Date.now();
    const res = await req("GET", "https://gemini.google.com/", node, 6500, {
        "Accept-Language": "en-US,en;q=0.9",
        Cookie: "SOCS=CAESHAgBEhJnd3NfMjAyNDAxMDEtMF9SQzIaAmVuIAEaBgiA_LyaBg",
    });
    const ms = Date.now() - t0;
    if (!res.ok) return item("Gemini", "AI", "unknown", "", humanizeHttpError(res.error, false), ms);

    const body = res.body;
    const m3 = body.match(/4,"([A-Z]{3})"/)
        || body.match(/"([A-Z]{3})",\s*null,\s*null/)
        || body.match(/"countryCode"\s*:\s*"([A-Z]{2,3})"/);
    const rawCode = m3 ? m3[1].toUpperCase() : "";
    const loc = rawCode.length === 3 ? (ISO3_TO_ISO2[rawCode] || "") : cleanCountry(rawCode);

    if (/not available in your country|unsupported/i.test(body) || (loc && AI_BLOCKED_ISO2.has(loc))) {
        return item("Gemini", "AI", "no", loc, `地区受限 (${rawCode || loc || "Blocked"})`, ms);
    }
    if (res.status === 200 && body.includes("WIZ_global_data")) {
        return item("Gemini", "AI", "yes", loc, loc ? `已解锁 (${rawCode || loc})` : "页面初始化正常", ms);
    }
    return item("Gemini", "AI", "unknown", loc, `HTTP ${res.status}`, ms);
}

async function checkGrok(node) {
    const t0 = Date.now();
    const res = await req("GET", "https://grok.com/cdn-cgi/trace", node, 3800);
    const ms = Date.now() - t0;
    if (!res.ok) return item("Grok (xAI)", "AI", "unknown", "", humanizeHttpError(res.error, true), ms);
    const trace = parseTrace(res.body);
    const loc = cleanCountry(trace.loc);
    if (loc && AI_BLOCKED_ISO2.has(loc)) {
        return item("Grok (xAI)", "AI", "no", loc, `地区 ${loc} 受限`, ms);
    }
    if (loc) {
        return item("Grok (xAI)", "AI", "yes", loc, `边缘可达 (${trace.colo || loc})`, ms);
    }
    return item("Grok (xAI)", "AI", "unknown", "", "未识别地区", ms);
}

async function checkGoogleCaptcha(node) {
    const t0 = Date.now();
    const res = await req("GET", "https://www.google.com/webhp?hl=en&gws_rd=cr", node, 4000, {
        "Accept-Language": "en-US,en;q=0.9",
        Cookie: "CONSENT=YES+cb.20220301-11-p0.en+FX+700",
    });
    const ms = Date.now() - t0;
    if (!res.ok) return item("Google 搜索", "AI", "unknown", "", humanizeHttpError(res.error, false), ms);
    const body = res.body;
    const locMatch = body.match(/"gl"\s*:\s*"([A-Z]{2})"/i) || body.match(/country_code['"]?\s*[:=]\s*['"]([A-Z]{2})['"]/i);
    const loc = cleanCountry(locMatch && locMatch[1]);
    if (res.status === 429 || /\/sorry\/index|unusual traffic|g-recaptcha/i.test(body)) {
        return item("Google 搜索", "AI", "no", loc, "触发 Google 人机验证 (Sorry/429)", ms);
    }
    if (res.status >= 200 && res.status < 400) {
        return item("Google 搜索", "AI", "yes", loc, "直通无验证", ms);
    }
    return item("Google 搜索", "AI", "unknown", loc, `HTTP ${res.status}`, ms);
}

async function checkNetflix(node) {
    const t0 = Date.now();
    const [nonOrig, orig] = await Promise.all([
        req("GET", "https://www.netflix.com/title/70143836", node, 4800),
        req("GET", "https://www.netflix.com/title/80018499", node, 4800),
    ]);
    const ms = Date.now() - t0;
    if (!nonOrig.ok && !orig.ok) {
        return item("Netflix", "流媒体", "unknown", "", humanizeHttpError(nonOrig.error || orig.error, false), ms);
    }
    if (nonOrig.status === 403 && orig.status === 403) {
        return item("Netflix", "流媒体", "no", "", "IP 被封锁 (HTTP 403)", ms);
    }

    const headerLoc = netflixRegionFromHeader(nonOrig) || netflixRegionFromHeader(orig);
    const combined = `${nonOrig.body || ""}\n${orig.body || ""}`;
    const regionMatch = combined.match(/"countryCode"\s*:\s*"([A-Z]{2})"/i)
        || combined.match(/netflix\.com\/([a-z]{2})-[a-z]{2}\/title/i)
        || combined.match(/"id"\s*:\s*"([A-Z]{2})"\s*,\s*"countryName"/i);
    const loc = headerLoc || cleanCountry(regionMatch && regionMatch[1]);

    const isAvail = (r) => r.ok && r.status === 200 && !/Oh no!|NSEZ-404|Lost your way/i.test(r.body);
    const nonOrigOk = isAvail(nonOrig);
    const origOk = isAvail(orig);

    if (nonOrigOk) {
        return item("Netflix", "流媒体", "yes", loc, "全解锁 (非自制 + 自制)", ms);
    }
    if (origOk) {
        return item("Netflix", "流媒体", "partial", loc, "仅解锁自制剧 (Originals)", ms);
    }
    return item("Netflix", "流媒体", "no", loc, `未解锁 (HTTP ${nonOrig.status}/${orig.status})`, ms);
}

function netflixRegionFromHeader(res) {
    if (!res || !res.headers || typeof res.headers !== "object") return "";
    const key = Object.keys(res.headers).find((k) => k.toLowerCase() === "x-originating-url");
    if (!key) return "";
    const raw = String(res.headers[key] || "").trim();
    if (!raw) return "";
    const parts = raw.split("/");
    const seg = String(parts[3] || "").split("-")[0].toLowerCase();
    if (!seg) return "";
    if (seg === "title") return "US";
    return cleanCountry(seg);
}

async function checkYouTube(node) {
    const t0 = Date.now();
    const res = await req("GET", "https://m.youtube.com/premium", node, 4200, {
        "Accept-Language": "en-US,en;q=0.9",
        Cookie: "CONSENT=YES+cb.20220301-11-p0.en+FX+700",
    });
    const ms = Date.now() - t0;
    if (!res.ok) return item("YouTube Premium", "流媒体", "unknown", "", humanizeHttpError(res.error, false), ms);
    const body = res.body;
    if (/www\.google\.cn/i.test(body)) {
        return item("YouTube Premium", "流媒体", "no", "CN", "送中 (重定向至 google.cn)", ms);
    }
    const locMatch = body.match(/"GL"\s*:\s*"([A-Z]{2})"/)
        || body.match(/"countryCode"\s*:\s*"([A-Z]{2})"/)
        || body.match(/"contentRegion"\s*:\s*"([A-Z]{2})"/);
    const loc = cleanCountry(locMatch && locMatch[1]);
    if (/Premium is not available in your country|isn.?t available in your country/i.test(body)) {
        return item("YouTube Premium", "流媒体", "no", loc, "当前地区不支持 Premium", ms);
    }
    if (res.status >= 200 && res.status < 400) {
        return item("YouTube Premium", "流媒体", "yes", loc, loc ? `已解锁 (${loc} 区)` : "页面可达", ms);
    }
    return item("YouTube Premium", "流媒体", "unknown", loc, `HTTP ${res.status}`, ms);
}

async function checkDisneyPlus(node) {
    const t0 = Date.now();
    const dev = await req("POST", "https://disney.api.edge.bamgrid.com/devices", node, 2600, {
        Authorization: `Bearer ${DISNEY_CLIENT_TOKEN}`,
        "Content-Type": "application/json; charset=UTF-8",
    }, JSON.stringify({
        deviceFamily: "browser",
        applicationRuntime: "chrome",
        deviceProfile: "windows",
        attributes: {},
    }));
    const devJson = safeJson(dev.body);
    if (!dev.ok || !devJson || !devJson.assertion) {
        return item("Disney+", "流媒体", "unknown", "", humanizeHttpError(dev.error || "设备注册超时", false), Date.now() - t0);
    }

    const tok = await req("POST", "https://disney.api.edge.bamgrid.com/token", node, 2600, {
        Authorization: `Bearer ${DISNEY_CLIENT_TOKEN}`,
        "Content-Type": "application/x-www-form-urlencoded",
    }, [
        "grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Atoken-exchange",
        "latitude=0",
        "longitude=0",
        "platform=browser",
        `subject_token=${encodeURIComponent(devJson.assertion)}`,
        "subject_token_type=urn%3Abamtech%3Aparams%3Aoauth%3Atoken-type%3Adevice",
    ].join("&"));
    const tokJson = safeJson(tok.body);
    if (tokJson && tokJson.error_description === "forbidden-location") {
        return item("Disney+", "流媒体", "no", "", "地区受限 (forbidden-location)", Date.now() - t0);
    }
    if (!tok.ok || !tokJson || !tokJson.refresh_token) {
        return item("Disney+", "流媒体", "unknown", "", tok.error || "令牌获取失败", Date.now() - t0);
    }

    const gql = await req("POST", "https://disney.api.edge.bamgrid.com/graph/v1/device/graphql", node, 2600, {
        Authorization: DISNEY_CLIENT_TOKEN,
        "Content-Type": "application/json",
    }, JSON.stringify({
        query: "mutation refreshToken($input: RefreshTokenInput!) { refreshToken(refreshToken: $input) { activeSession { sessionId } } }",
        variables: { input: { refreshToken: tokJson.refresh_token } },
    }));
    const ms = Date.now() - t0;
    const gqlJson = safeJson(gql.body);
    const session = gqlJson && gqlJson.extensions && gqlJson.extensions.sdk ? (gqlJson.extensions.sdk.session || {}) : {};
    const loc = cleanCountry(session.location && session.location.countryCode);
    if (session.inSupportedLocation === true) {
        return item("Disney+", "流媒体", "yes", loc, "原生解锁 (inSupportedLocation)", ms);
    }
    if (session.inSupportedLocation === false) {
        return item("Disney+", "流媒体", "no", loc, "当前地区未上线", ms);
    }
    return item("Disney+", "流媒体", "unknown", loc, "会话状态未识别", ms);
}

async function checkTikTok(node) {
    const t0 = Date.now();
    const res = await req("GET", "https://www.tiktok.com/", node, 4200, {
        "Accept-Language": "en-US,en;q=0.9",
    });
    const ms = Date.now() - t0;
    if (!res.ok) return item("TikTok", "流媒体", "unknown", "", humanizeHttpError(res.error, false), ms);
    const m = res.body.match(/"region"\s*:\s*"([A-Z]{2})"/i)
        || res.body.match(/"countryCode"\s*:\s*"([A-Z]{2})"/i);
    const loc = cleanCountry(m && m[1]);
    if (loc === "HK" || loc === "CN") {
        return item("TikTok", "流媒体", "no", loc, `地区 ${loc} 不支持`, ms);
    }
    if (res.status === 200 && loc) {
        return item("TikTok", "流媒体", "yes", loc, `已解锁 (${loc} 区)`, ms);
    }
    if (res.status === 200) {
        return item("TikTok", "流媒体", "yes", "", "首页可达", ms);
    }
    return item("TikTok", "流媒体", "unknown", loc, `HTTP ${res.status}`, ms);
}

async function checkSpotify(node) {
    const t0 = Date.now();
    const res = await req("GET", "https://www.spotify.com/", node, 4200, {
        "Accept-Language": "en-US,en;q=0.9",
    });
    const ms = Date.now() - t0;
    if (!res.ok) return item("Spotify", "流媒体", "unknown", "", humanizeHttpError(res.error, false), ms);
    const m = res.body.match(/"market"\s*:\s*"([A-Z]{2})"/i)
        || res.body.match(/"country"\s*:\s*"([A-Z]{2})"/i)
        || res.body.match(/spotify\.com\/([a-z]{2})-(?:en|[a-z]{2})\//i);
    const loc = cleanCountry(m && m[1]);
    if (res.status >= 200 && res.status < 400) {
        return item("Spotify", "流媒体", "yes", loc, loc ? `可达 (${loc} 区)` : "网页端可达", ms);
    }
    return item("Spotify", "流媒体", "no", loc, `HTTP ${res.status}`, ms);
}

async function checkReddit(node) {
    const t0 = Date.now();
    const res = await req("GET", "https://www.reddit.com/", node, 4000);
    const ms = Date.now() - t0;
    if (!res.ok) return item("Reddit", "流媒体", "unknown", "", humanizeHttpError(res.error, false), ms);
    const m = res.body.match(/country\s*=\s*"([A-Z]{2})"/i) || res.body.match(/"countryCode"\s*:\s*"([A-Z]{2})"/i);
    const loc = cleanCountry(m && m[1]);
    if (res.status === 200) return item("Reddit", "流媒体", "yes", loc, "可达 (HTTP 200)", ms);
    if (res.status === 403) return item("Reddit", "流媒体", "no", loc, "IP 触发反爬拦截 (403)", ms);
    return item("Reddit", "流媒体", "unknown", loc, `HTTP ${res.status}`, ms);
}

function item(name, group, status, region, detail, ms) {
    return { name, group, status, region: cleanCountry(region), detail, ms };
}

// ============================================================================
// Renderers
// ============================================================================

function renderMediaWeb(data, cacheHit) {
    const renderGroup = (title, items) => {
        const rows = items.map((it) => {
            const cls = it.status === "yes" ? "ok" : (it.status === "partial" || it.status === "warn") ? "warn" : it.status === "no" ? "bad" : "muted";
            const badge = it.status === "yes" ? "解锁" : it.status === "partial" ? "部分" : it.status === "no" ? "受限" : "未知";
            const reg = it.region ? `${flagEmoji(it.region)} ${it.region}` : "";
            return `<tr><td><strong>${esc(it.name)}</strong></td><td><span class="ipq-badge ipq-b-${cls}">${badge}${reg ? ` · ${esc(reg)}` : ""}</span></td><td>${esc(it.detail)}</td><td class="ipq-td-r">${it.ms}ms</td></tr>`;
        }).join("");
        return `<div class="ipq-subhead">${esc(title)}</div><table class="ipq-tbl"><thead><tr><th>服务</th><th>结论</th><th>细节</th><th class="ipq-td-r">耗时</th></tr></thead><tbody>${rows}</tbody></table>`;
    };

    const aiItems = data.items.filter((x) => x.group === "AI");
    const streamItems = data.items.filter((x) => x.group !== "AI");
    const yesCount = data.items.filter((x) => x.status === "yes").length;
    const html = [
        `<div class="ipq-banner"><strong>11 项全并发完成：${yesCount} 项完全解锁</strong>（总耗时 ${data.totalMs} ms${cacheHit ? " · 会话缓存" : ""}）</div>`,
        renderGroup("AI 与核心搜索", aiItems),
        renderGroup("流媒体与社媒", streamItems),
    ].join("");

    const text = [
        `【AI 与流媒体解锁】(${yesCount}/${data.items.length} 解锁 · ${data.totalMs}ms)`,
        ...data.items.map((it) => `  - ${it.name}: ${it.status.toUpperCase()}${it.region ? ` [${it.region}]` : ""} · ${it.detail}`),
    ].join("\n");
    return { html, text };
}

function renderRegionsWeb(data, refCountry, cacheHit) {
    const withRegion = data.items.filter((x) => x.region);
    const matched = withRegion.filter((x) => !refCountry || x.region === refCountry);
    const diff = withRegion.filter((x) => refCountry && x.region !== refCountry);
    const chips = withRegion.map((x) => {
        const same = !refCountry || x.region === refCountry;
        return `<span class="ipq-chip ipq-b-${same ? "ok" : "warn"}">${esc(x.name)}: ${flagEmoji(x.region)} ${esc(x.region)}</span>`;
    }).join("");
    const html = [
        `<div class="ipq-banner"><strong>基准地区：${refCountry ? `${flagEmoji(refCountry)} ${esc(refCountry)}` : "未知"}</strong> · 一致 ${matched.length}/${withRegion.length} 项${diff.length ? ` · 偏移 ${diff.length} 项` : " · 全平台定位一致"}</div>`,
        `<div class="ipq-chip-wrap">${chips || '<span class="ipq-badge ipq-b-muted">未识别到明确地区标签</span>'}</div>`,
        `<div class="ipq-note">${cacheHit ? "复用 AI/流媒体会话缓存 (<10ms)" : `实时采集 ${data.totalMs}ms`}。</div>`,
    ].join("");
    const text = [
        `【服务地区一致性】基准 ${refCountry || "未知"} | 一致 ${matched.length}/${withRegion.length}`,
        ...withRegion.map((x) => `  - ${x.name}: ${x.region}`),
    ].join("\n");
    return { html, text };
}

function renderNativeHtml(data, cacheMeta) {
    const shortName = (name) => ({
        "Grok (xAI)": "Grok",
        "Google 搜索": "Google",
        "YouTube Premium": "YouTube",
    }[name] || name);

    const shortStatus = (it) => {
        const reg = it.region ? ` · ${flagEmoji(it.region)} ${it.region}` : "";
        const d = String(it.detail || "");
        if (it.status === "yes") {
            if (it.name === "Netflix") return `全解锁${reg}`;
            if (it.name === "Google 搜索") return `直通${reg}`;
            if (it.name === "ChatGPT") return `全解锁${reg}`;
            if (it.name === "Spotify") return it.region ? `解锁${reg}` : "可达";
            if (it.name === "Reddit") return `可达${reg}`;
            return `解锁${reg}`;
        }
        if (it.status === "partial" || it.status === "warn") {
            if (it.name === "Netflix") return `仅自制${reg}`;
            if (it.name === "Claude") return `CF 盾${reg}`;
            if (it.name === "ChatGPT") return `仅 Web${reg}`;
            return `部分${reg}`;
        }
        if (it.status === "no") {
            if (it.name === "Google 搜索") return "人机验证";
            if (it.name === "YouTube Premium" && it.region === "CN") return "送中 · CN";
            if (it.name === "Netflix") {
                const hm = d.match(/HTTP\s+([\d/]+)/i);
                return `未解锁${reg}${hm ? ` (${hm[1]})` : ""}`;
            }
            if (it.name === "Reddit") return "受限 (403)";
            return `受限${reg}`;
        }
        if (d.includes("CF 节点不通")) return "CF 节点不通";
        if (d.includes("超时")) return "探测超时";
        if (d.includes("TLS")) return "TLS 失败";
        return truncate(d || "不可达", 14);
    };

    const renderSec = (title, items) => {
        const rows = items.map((it) => {
            const c = it.status === "yes" ? "#30D158" : (it.status === "partial" || it.status === "warn") ? "#FF9F0A" : it.status === "no" ? "#FF453A" : "#8E8E93";
            return `<div class="r-line"><span style="color:${c}">●</span>&nbsp;<span class="r-name">${esc(shortName(it.name))}</span>&nbsp;&nbsp;<span class="r-val" style="color:${c}">${esc(shortStatus(it))}</span></div>`;
        }).join("");
        return `<div class="r-sec">▮ ${esc(title)}</div>${rows}`;
    };

    const aiItems = data.items.filter((x) => x.group === "AI");
    const streamItems = data.items.filter((x) => x.group !== "AI");
    const yesCount = data.items.filter((x) => x.status === "yes").length;
    const partialCount = data.items.filter((x) => x.status === "partial" || x.status === "warn").length;
    const noCount = data.items.filter((x) => x.status === "no").length;
    const unkCount = data.items.length - yesCount - partialCount - noCount;
    const headlineParts = [`已解锁 ${yesCount} 项`];
    if (partialCount > 0) headlineParts.push(`部分 ${partialCount} 项`);
    if (noCount > 0) headlineParts.push(`受限 ${noCount} 项`);
    if (unkCount > 0) headlineParts.push(`未响应 ${unkCount} 项`);
    const headline = yesCount === data.items.length ? `全部 ${yesCount} 项已解锁` : headlineParts.join(" · ");
    const secSec = (data.totalMs / 1000).toFixed(1);
    const isCacheHit = Boolean(cacheMeta && cacheMeta.hit);
    const savedAt = cacheMeta ? Number(cacheMeta.savedAt || 0) : 0;
    const savedOk = cacheMeta ? Boolean(cacheMeta.cached) : false;
    const footTiming = isCacheHit
        ? `本地缓存 (${formatCacheTime(savedAt)})`
        : savedOk
            ? `实测 ${secSec}s · 已存缓存`
            : `实测 ${secSec}s · 未响应未缓存`;

    return [
        `<style>`,
        `.r-root{font-family:-apple-system,BlinkMacSystemFont;font-size:13px;line-height:1.45;text-align:left;word-break:break-word;padding:6px 0 28px}`,
        `.r-node{color:#8E8E93;font-size:11px;margin-bottom:3px}`,
        `.r-score{font-size:16px;font-weight:800;color:#0A84FF;line-height:1.25;margin-bottom:6px}`,
        `.r-sec{font-size:13px;font-weight:700;color:#0A84FF;margin:12px 0 6px;line-height:1.3}`,
        `.r-line{margin-bottom:5px;line-height:1.4;font-size:13px}`,
        `.r-name{font-weight:600}`,
        `.r-val{font-weight:600}`,
        `.r-foot{font-size:11px;color:#8E8E93;margin-top:10px;line-height:1.35}`,
        `</style>`,
        `<div class="r-root">`,
        `<div class="r-node">节点 · ${esc(truncate(data.node, 32))}</div>`,
        `<div class="r-score">${esc(headline)}</div>`,
        renderSec("AI 与 Google", aiItems),
        renderSec("流媒体与社媒", streamItems),
        `<div class="r-foot">节点检测 v${VERSION} · ${esc(footTiming)}</div>`,
        `</div>`,
    ].join("");
}

// ============================================================================
// HTTP & Helpers
// ============================================================================

function runWithConcurrency(taskFns, limit) {
    const results = new Array(taskFns.length);
    let nextIdx = 0;
    const worker = async () => {
        while (nextIdx < taskFns.length) {
            const cur = nextIdx;
            nextIdx += 1;
            results[cur] = await taskFns[cur]();
        }
    };
    const workers = [];
    const n = Math.max(1, Math.min(limit || 6, taskFns.length));
    for (let i = 0; i < n; i += 1) workers.push(worker());
    return Promise.all(workers).then(() => results);
}

function humanizeHttpError(err, isCfSite) {
    const s = String(err || "").trim();
    if (!s) return "连接失败";
    if (/超时|timeout|timed out|Code=-1001/i.test(s)) return "探测超时";
    if (/Code=-1200|Code=-1202|ssl|tls|cert/i.test(s)) return isCfSite ? "CF 节点不通 (TLS 失败)" : "TLS 握手失败";
    if (/NSURLErrorDomain|HTTPClient request failed|Code=-100[459]|ECONN|reset|refused|socket|EOF|network/i.test(s)) {
        return isCfSite ? "CF 节点不通 (节点限制访问 CF 站点)" : "连接被拒/断开";
    }
    return truncate(s, 36);
}

function req(method, url, node, timeout, extraHeaders, body) {
    return new Promise((resolve) => {
        const fn = method === "POST" ? $httpClient.post : $httpClient.get;
        const headers = Object.assign({ "User-Agent": USER_AGENT }, extraHeaders || {});
        const opts = { url, node, timeout, headers };
        if (body !== undefined) opts.body = body;
        let settled = false;
        const timer = setTimeout(() => {
            if (settled) return;
            settled = true;
            resolve({ ok: false, status: 0, body: "", headers: {}, error: "超时" });
        }, Math.max(1000, Number(timeout || 3500) + 600));

        try {
            fn(opts, (error, response, resBody) => {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                if (error) return resolve({ ok: false, status: 0, body: "", headers: {}, error: String(error).slice(0, 120) });
                const status = Number((response && (response.status || response.statusCode)) || 0);
                resolve({
                    ok: true,
                    status,
                    headers: (response && response.headers) || {},
                    body: typeof resBody === "string" ? resBody : String(resBody || ""),
                    error: "",
                });
            });
        } catch (err) {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            resolve({ ok: false, status: 0, body: "", headers: {}, error: err && err.message ? err.message : String(err) });
        }
    });
}

function parseTrace(text) {
    const map = {};
    String(text || "").split(/\r?\n/).forEach((line) => {
        const i = line.indexOf("=");
        if (i > 0) map[line.slice(0, i).trim()] = line.slice(i + 1).trim();
    });
    return map;
}

function cleanCountry(v) {
    const s = String(v || "").trim().toUpperCase();
    return /^[A-Z]{2}$/.test(s) ? s : "";
}

function flagEmoji(code) {
    const c = cleanCountry(code);
    if (!c) return "🌐";
    return String.fromCodePoint(0x1f1e6 + c.charCodeAt(0) - 65, 0x1f1e6 + c.charCodeAt(1) - 65);
}

function normalizeArg(v) { return String(v || "").trim().replace(/^['"]|['"]$/g, "").toLowerCase(); }
function lower(v) { return String(v || "").toLowerCase(); }
function safeJson(t) { try { return JSON.parse(String(t || "")); } catch (_) { return null; } }
function truncate(s, n) { const t = String(s || ""); return t.length > n ? `${t.slice(0, n - 1)}…` : t; }
function esc(s) { return String(s || "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;"); }
function readJsonStore(k) { try { const r = $persistentStore.read(k); return r ? JSON.parse(r) : null; } catch (_) { return null; } }
function writeJsonStore(k, v) { try { $persistentStore.write(JSON.stringify(v), k); } catch (_) {} }
function readNodeCacheMap(key) {
    const stored = readJsonStore(key);
    if (!stored || typeof stored !== "object" || !stored.nodes || typeof stored.nodes !== "object") {
        return {};
    }
    return stored.nodes;
}
function writeNodeCacheEntry(key, node, entry) {
    if (!node) return;
    const nodes = readNodeCacheMap(key);
    nodes[node] = entry;
    const keys = Object.keys(nodes);
    if (keys.length > MAX_CACHED_NODES) {
        keys.sort((a, b) => Number((nodes[a] && nodes[a].savedAt) || 0) - Number((nodes[b] && nodes[b].savedAt) || 0));
        const dropCount = keys.length - MAX_CACHED_NODES;
        for (let i = 0; i < dropCount; i += 1) {
            delete nodes[keys[i]];
        }
    }
    writeJsonStore(key, { version: 1, nodes });
}
function formatCacheTime(ts) {
    const n = Number(ts || 0);
    if (!Number.isFinite(n) || n <= 0) return "已保存";
    const d = new Date(n);
    const pad = (v) => String(v).padStart(2, "0");
    return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
function queryValue(url, key) {
    const q = String(url || "").split("?")[1] || "";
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
