// On-demand GitHub download mirror selection for Loon.
const PROBE_KEY_PREFIX = "goldenloaf.github_mirror.probe.";
const CACHE_TTL_MS = 5 * 60 * 1000;
const DIRECT_DOMAINS = [
  "gh-proxy.org", "gh-proxy.com", "ghfile.geekertao.top", "ghproxy.net", "ghfast.top",
];
const MIRRORS = [
  "https://hk.gh-proxy.org",
  "https://cdn.gh-proxy.org",
  "https://edgeone.gh-proxy.org",
  "https://gh-proxy.org",
  "https://gh-proxy.com",
  "https://ghfile.geekertao.top",
  "https://ghproxy.net",
  "https://ghfast.top",
];
const PROBES = {
  raw: "https://raw.githubusercontent.com/GoldenLoaf24h/goldenloafs-loon/main/icons/iconset.json",
  release: "https://github.com/Loyalsoldier/v2ray-rules-dat/releases/latest/download/geoip.dat.sha256sum",
  archive: "https://codeload.github.com/octocat/Hello-World/zip/refs/heads/master",
};

function header(headers, name) {
  if (!headers) return "";
  const key = Object.keys(headers).find((key) => key.toLowerCase() === name);
  return key ? String(headers[key] || "") : "";
}

function directOrigin(url) {
  const match = /^https:\/\/([a-z0-9.-]+)(?:\/|$)/i.exec(url);
  if (!match) return "";
  const host = match[1].toLowerCase();
  return DIRECT_DOMAINS.some((domain) => host === domain || host.endsWith("." + domain))
    ? "https://" + host
    : "";
}

function mirrorPrefix(value) {
  const url = typeof value === "string" ? value.trim().replace(/\/+$/, "") : "";
  return /^https:\/\/[a-z0-9.-]+(?:\/[a-z0-9._/-]+)?$/i.test(url) && directOrigin(url)
    ? url
    : "";
}

function downloadKind(url) {
  // The mirror receives the URL. Leave signed URLs and our own configuration updates on GitHub.
  if (/[?#]/.test(url.replace(/\?(?:raw|download)=1$/i, ""))) return "";
  if (/^https:\/\/[^/]+\/goldenloaf24h\/goldenloafs-loon(?:\/|$)/i.test(url)) return "";
  if (/^https:\/\/(?:raw\.githubusercontent\.com|gist\.githubusercontent\.com)\//i.test(url)
      || /^https:\/\/github\.com\/[^/]+\/[^/]+\/raw\//i.test(url)) return "raw";
  if (/^https:\/\/github\.com\/[^/]+\/[^/]+\/releases\/(?:latest\/)?download\//i.test(url)) return "release";
  if (/^https:\/\/codeload\.github\.com\//i.test(url)
      || /^https:\/\/github\.com\/[^/]+\/[^/]+\/archive\//i.test(url)) return "archive";
  return "";
}

function validBody(kind, data) {
  if (kind === "archive") {
    return data && data.length >= 4 && data[0] === 0x50 && data[1] === 0x4b
      && data[2] === 0x03 && data[3] === 0x04;
  }
  if (typeof data !== "string") return false;
  if (kind === "release") return /^[0-9a-f]{64}\s+geoip\.dat$/i.test(data.trim());
  try {
    const json = JSON.parse(data);
    return json.name === "GoldenLoaf's Loon" && Array.isArray(json.icons)
      && json.icons.some((icon) => icon.name === "Siri.png");
  } catch (_) {
    return false;
  }
}

function probe(mirror, kind, timeout) {
  const started = Date.now();
  return new Promise((resolve) => {
    function get(url, redirects) {
      const origin = directOrigin(url);
      const remaining = timeout - (Date.now() - started);
      if (!origin || remaining <= 0) return resolve(null);
      $httpClient.get({
        url,
        node: "DIRECT",
        timeout: remaining,
        "auto-redirect": false,
        "auto-cookie": false,
        "binary-mode": kind === "archive",
        insecure: false,
      }, (error, response, data) => {
        if (error || !response) return resolve(null);
        const status = Number(response.status);
        const location = header(response.headers, "location");
        if ([301, 302, 303, 307, 308].includes(status) && location && redirects < 3) {
          const next = /^\/(?!\/)/.test(location) ? origin + location : location;
          return get(next, redirects + 1);
        }
        if (status !== 200 || !validBody(kind, data)) return resolve(null);
        resolve({ mirror, ms: Date.now() - started });
      });
    }
    get(mirror + "/" + PROBES[kind], 0);
  });
}

function readProbe(key) {
  try {
    return JSON.parse($persistentStore.read(key) || "null");
  } catch (_) {
    return null;
  }
}

function writeProbe(key, state) {
  $persistentStore.write(JSON.stringify(state), key);
}

function finish(mirror, url) {
  if (!mirror) return $done({});
  $done({
    response: {
      status: 302,
      headers: { Location: mirror + "/" + url, "Cache-Control": "no-store" },
      body: "",
    },
  });
}

async function onRequest(request, args) {
  const url = request.url || "";
  const method = (request.method || "GET").toUpperCase();
  if (!["GET", "HEAD"].includes(method) || header(request.headers, "authorization")
      || header(request.headers, "proxy-authorization") || header(request.headers, "cookie")) {
    return finish("", url);
  }
  const kind = downloadKind(url);
  if (!kind || (args.scope === "仅 Raw 文件" && kind !== "raw")
      || (args.scope === "仅 Release 与源码包" && kind === "raw")) return finish("", url);

  const extras = String(args.custom_mirrors || "").split(/[,\n]+/).map(mirrorPrefix).filter(Boolean);
  const candidates = [...new Set([...MIRRORS, ...extras])].slice(0, 10);
  const pool = candidates.join(",");
  const timeout = Math.min(4000, Math.max(1000, Number(args.timeout) || 2500));
  const key = PROBE_KEY_PREFIX + kind;
  const previous = readProbe(key);
  const now = Date.now();
  const cachedMirror = previous && !previous.pending && previous.pool === pool && previous.result
    && previous.result.expiresAt > now ? mirrorPrefix(previous.result.mirror) : "";
  if (cachedMirror) {
    return finish(cachedMirror, url);
  }
  if (previous && previous.pool === pool && previous.pending && previous.until > now) {
    // Share an active probe round among concurrent requests of the same kind.
    let current = previous;
    while (current && current.id === previous.id && current.pending && previous.until > Date.now()) {
      await new Promise((resolve) => setTimeout(resolve, 150));
      current = readProbe(key);
    }
    const result = current && current.result;
    return finish(result && result.id === previous.id ? mirrorPrefix(result.mirror) : "", url);
  }

  const id = Date.now() + "-" + Math.random().toString(36).slice(2);
  writeProbe(key, { id, pool, pending: true, until: Date.now() + timeout + 500, result: previous && previous.result });
  const results = await Promise.all(candidates.map((mirror) => probe(mirror, kind, timeout)));
  const best = results.filter(Boolean).sort((a, b) => a.ms - b.ms)[0];
  const mirror = best ? best.mirror : "";
  const current = readProbe(key);
  if (current && current.id === id) {
    writeProbe(key, {
      ...current,
      pending: false,
      result: { id, mirror, expiresAt: mirror ? Date.now() + CACHE_TTL_MS : 0 },
    });
  }
  if (best) console.log("[GitHub-Mirror] " + kind + " → " + directOrigin(mirror) + " (" + best.ms + " ms)");
  return finish(mirror, url);
}

// Also makes old cached Cron / network-change entries inert during plugin updates.
if (typeof $request === "undefined" || !$request) {
  $done();
} else {
  const args = typeof $argument === "object" && $argument !== null ? $argument : {};
  onRequest($request, args).catch(() => $done({}));
}
