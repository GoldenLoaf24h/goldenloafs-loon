// GitHub Mirror Auto-Selector & Direct Accelerator for Loon 3.5+
// Dual-stage DIRECT probe (tiny Raw + tiny Release asset) with 302 redirect.

const STORE_KEY = "goldenloaf.github_mirror.state.v1";
const CACHE_MAX_AGE_MS = 6 * 60 * 60 * 1000;
const NET_CHANGE_DEBOUNCE_MS = 60 * 1000;
const STAGE2_TOP_N = 3;

const DEFAULT_MIRRORS = [
  "https://hk.gh-proxy.org",
  "https://cdn.gh-proxy.org",
  "https://edgeone.gh-proxy.org",
  "https://gh-proxy.org",
  "https://gh-proxy.com",
  "https://ghfile.geekertao.top",
  "https://ghproxy.net",
  "https://ghfast.top",
];

const PROBE_RAW_URL =
  "https://raw.githubusercontent.com/GoldenLoaf24h/goldenloafs-loon/main/icons/iconset.json";
const PROBE_RELEASE_URL =
  "https://github.com/Loyalsoldier/v2ray-rules-dat/releases/latest/download/geoip.dat.sha256sum";

const RAW_PATTERN =
  /^https:\/\/(?:raw\.githubusercontent\.com|gist\.githubusercontent\.com|github\.com\/[^\/]+\/[^\/]+\/raw)\//i;
const RELEASE_PATTERN =
  /^https:\/\/(?:codeload\.github\.com|github\.com\/[^\/]+\/[^\/]+\/(?:releases\/(?:latest\/)?download|archive))\//i;
const MIRROR_URL_PATTERN = /^https:\/\/[a-z0-9.-]+\.[a-z]{2,}(?::\d+)?(?:\/[^\s?#]*)?$/i;
const SHA256SUM_PATTERN = /^[0-9a-f]{64}\s+geoip\.dat$/i;

function readArgs() {
  const raw = typeof $argument === "object" && $argument !== null ? $argument : {};
  const parsedTimeout = Number(raw.timeout);
  const timeout =
    isFinite(parsedTimeout) && parsedTimeout >= 1500 && parsedTimeout <= 15000
      ? Math.round(parsedTimeout)
      : 4000;
  return {
    mode: typeof raw.mode === "string" && raw.mode ? raw.mode : "自动最快镜像",
    manualMirror: normalizeMirror(raw.manual_mirror) || DEFAULT_MIRRORS[0],
    scope:
      typeof raw.scope === "string" && raw.scope
        ? raw.scope
        : "全部下载（Raw + Release + 源码包）",
    customMirrors: typeof raw.custom_mirrors === "string" ? raw.custom_mirrors : "",
    timeout: timeout,
    notify: raw.notify === true || raw.notify === "true",
  };
}

function normalizeMirror(value) {
  if (typeof value !== "string") return "";
  const trimmed = value.trim().replace(/\/+$/, "");
  if (!trimmed || !MIRROR_URL_PATTERN.test(trimmed)) return "";
  return trimmed;
}

function buildMirrorPool(customText) {
  const pool = [];
  const seen = Object.create(null);
  const extras = customText
    ? customText
        .split(/[\n,]+/)
        .map(normalizeMirror)
        .filter(Boolean)
    : [];
  const combined = extras.concat(DEFAULT_MIRRORS);
  for (let i = 0; i < combined.length; i += 1) {
    const item = combined[i];
    const key = item.toLowerCase();
    if (!seen[key]) {
      seen[key] = true;
      pool.push(item);
    }
  }
  return pool;
}

function getHeader(headers, name) {
  if (!headers || typeof headers !== "object") return "";
  const target = name.toLowerCase();
  const keys = Object.keys(headers);
  for (let i = 0; i < keys.length; i += 1) {
    if (keys[i].toLowerCase() === target) {
      const val = headers[keys[i]];
      return val === undefined || val === null ? "" : String(val);
    }
  }
  return "";
}

function extractHost(url) {
  const m = /^https?:\/\/([^\/:?#]+)/i.exec(url || "");
  return m ? m[1] : url || "";
}

function classifyUrl(url) {
  if (RAW_PATTERN.test(url)) return "raw";
  if (RELEASE_PATTERN.test(url)) return "release";
  return "";
}

function matchesScope(kind, scope) {
  if (!kind) return false;
  if (scope === "仅 Raw 文件") return kind === "raw";
  if (scope === "仅 Release 与源码包") return kind === "release";
  return true;
}

function loadState() {
  try {
    const text = $persistentStore.read(STORE_KEY);
    if (!text) return null;
    const data = JSON.parse(text);
    return data && typeof data === "object" ? data : null;
  } catch (e) {
    return null;
  }
}

function saveState(state) {
  try {
    $persistentStore.write(JSON.stringify(state), STORE_KEY);
  } catch (e) {
    console.log("[GitHub-Mirror] saveState failed: " + e);
  }
}

function directProbe(mirror, targetUrl, timeoutMs, validator, cb) {
  const started = Date.now();
  let settled = false;
  function finish(result) {
    if (settled) return;
    settled = true;
    cb(result);
  }

  setTimeout(function () {
    finish({
      mirror: mirror,
      ok: false,
      ms: Date.now() - started,
      status: 0,
      reason: "timeout",
    });
  }, timeoutMs + 500);

  $httpClient.get(
    {
      url: mirror + "/" + targetUrl,
      node: "DIRECT",
      timeout: timeoutMs,
      "auto-redirect": true,
      "auto-cookie": false,
      insecure: false,
      headers: {
        "Cache-Control": "no-cache",
        Pragma: "no-cache",
        "User-Agent": "Loon-GitHub-Mirror-Probe/1.0",
      },
    },
    function (error, response, data) {
      const ms = Date.now() - started;
      if (error || !response) {
        finish({
          mirror: mirror,
          ok: false,
          ms: ms,
          status: 0,
          reason: error ? String(error) : "no-response",
        });
        return;
      }
      const status = Number(response.status || 0);
      const ct = getHeader(response.headers, "content-type").toLowerCase();
      const body = typeof data === "string" ? data : "";
      const valid = status === 200 && ct.indexOf("text/html") === -1 && validator(body);
      finish({
        mirror: mirror,
        ok: valid,
        ms: ms,
        status: status,
        reason: valid ? "ok" : status !== 200 ? "http-" + status : "bad-body",
      });
    }
  );
}

function probeRawValidator(body) {
  return body.indexOf("GoldenLoaf") !== -1 && body.indexOf("icons") !== -1;
}

function probeReleaseValidator(body) {
  return SHA256SUM_PATTERN.test(body.trim());
}

function probeAll(mirrors, timeoutMs, checkRelease, cb) {
  if (!mirrors.length) {
    cb({
      bestAll: "",
      bestRaw: "",
      bestMs: 0,
      updatedAt: Date.now(),
      results: [],
    });
    return;
  }

  const stage1 = new Array(mirrors.length);
  let pending1 = mirrors.length;

  for (let i = 0; i < mirrors.length; i += 1) {
    (function (idx, mirror) {
      directProbe(mirror, PROBE_RAW_URL, timeoutMs, probeRawValidator, function (res) {
        stage1[idx] = {
          mirror: mirror,
          rawOk: res.ok,
          rawMs: res.ms,
          rawReason: res.reason,
          relOk: false,
          relMs: 0,
          relReason: "skipped",
        };
        pending1 -= 1;
        if (pending1 === 0) {
          afterStage1();
        }
      });
    })(i, mirrors[i]);
  }

  function afterStage1() {
    const rawWinners = stage1
      .filter(function (item) {
        return item.rawOk;
      })
      .sort(function (a, b) {
        return a.rawMs - b.rawMs;
      });

    if (!rawWinners.length || !checkRelease) {
      const bestRaw = rawWinners.length ? rawWinners[0].mirror : "";
      const bestMs = rawWinners.length ? rawWinners[0].rawMs : 0;
      cb({
        bestAll: checkRelease ? "" : bestRaw,
        bestRaw: bestRaw,
        bestMs: bestMs,
        updatedAt: Date.now(),
        results: sortResults(stage1),
      });
      return;
    }

    const finalists = rawWinners.slice(0, STAGE2_TOP_N);
    let pending2 = finalists.length;

    for (let j = 0; j < finalists.length; j += 1) {
      (function (entry) {
        directProbe(
          entry.mirror,
          PROBE_RELEASE_URL,
          timeoutMs,
          probeReleaseValidator,
          function (res) {
            entry.relOk = res.ok;
            entry.relMs = res.ms;
            entry.relReason = res.reason;
            pending2 -= 1;
            if (pending2 === 0) {
              const fullWinners = finalists
                .filter(function (item) {
                  return item.relOk;
                })
                .sort(function (a, b) {
                  return a.rawMs + a.relMs - (b.rawMs + b.relMs);
                });
              const bestAll = fullWinners.length ? fullWinners[0].mirror : "";
              const bestRaw = rawWinners[0].mirror;
              const bestMs = fullWinners.length
                ? Math.round((fullWinners[0].rawMs + fullWinners[0].relMs) / 2)
                : rawWinners[0].rawMs;
              cb({
                bestAll: bestAll,
                bestRaw: bestRaw,
                bestMs: bestMs,
                updatedAt: Date.now(),
                results: sortResults(stage1),
              });
            }
          }
        );
      })(finalists[j]);
    }
  }
}

function sortResults(items) {
  return items.slice().sort(function (a, b) {
    const rankA = a.rawOk && a.relOk ? 0 : a.rawOk ? 1 : 2;
    const rankB = b.rawOk && b.relOk ? 0 : b.rawOk ? 1 : 2;
    if (rankA !== rankB) return rankA - rankB;
    const scoreA = rankA === 0 ? a.rawMs + a.relMs : a.rawMs;
    const scoreB = rankB === 0 ? b.rawMs + b.relMs : b.rawMs;
    return scoreA - scoreB;
  });
}

function selectMirrorForKind(state, kind) {
  if (!state) return "";
  if (kind === "release") return normalizeMirror(state.bestAll);
  return normalizeMirror(state.bestAll) || normalizeMirror(state.bestRaw);
}

function formatSummary(state, args) {
  const active =
    args.mode === "手动指定镜像"
      ? args.manualMirror
      : state.bestAll || state.bestRaw || "";
  const lines = [];
  if (args.mode === "手动指定镜像") {
    lines.push("当前模式：手动指定 → " + extractHost(active));
  } else if (state.bestAll) {
    lines.push("当前最快直连：" + extractHost(state.bestAll) + "（Raw + Release）");
  } else if (state.bestRaw) {
    lines.push("当前可用直连：" + extractHost(state.bestRaw) + "（仅 Raw，Release 走原策略）");
  } else {
    lines.push("暂无可用直连镜像，下载将自动回退原 GitHub 策略");
  }

  const rows = state.results || [];
  for (let i = 0; i < rows.length; i += 1) {
    const r = rows[i];
    const host = extractHost(r.mirror);
    if (r.rawOk && r.relOk) {
      lines.push("✓ " + host + " · Raw " + r.rawMs + "ms / Rel " + r.relMs + "ms");
    } else if (r.rawOk) {
      const relTag = r.relReason === "skipped" ? "未测 Rel" : "Rel " + r.relReason;
      lines.push("△ " + host + " · Raw " + r.rawMs + "ms / " + relTag);
    } else {
      lines.push("✗ " + host + " · " + r.rawReason);
    }
  }
  return lines.join("\n");
}

function redirectTo(mirror, originalUrl) {
  const location = mirror + "/" + originalUrl;
  console.log("[GitHub-Mirror] 302 DIRECT -> " + extractHost(mirror) + " | " + originalUrl);
  $done({
    response: {
      status: 302,
      headers: {
        Location: location,
        "Cache-Control": "no-store",
      },
      body: "",
    },
  });
}

function handleHttpRequest(args) {
  const url = $request.url || "";
  const method = ($request.method || "GET").toUpperCase();
  if (method !== "GET" && method !== "HEAD") {
    $done({});
    return;
  }
  if (getHeader($request.headers, "authorization")) {
    $done({});
    return;
  }
  if (/[?&]direct_github=1(?:&|$)/i.test(url)) {
    $done({});
    return;
  }

  const kind = classifyUrl(url);
  if (!matchesScope(kind, args.scope)) {
    $done({});
    return;
  }

  if (args.mode === "手动指定镜像") {
    if (args.manualMirror) {
      redirectTo(args.manualMirror, url);
    } else {
      $done({});
    }
    return;
  }

  const state = loadState();
  const now = Date.now();
  if (state && state.updatedAt && now - state.updatedAt < CACHE_MAX_AGE_MS) {
    const cached = selectMirrorForKind(state, kind);
    if (cached) {
      redirectTo(cached, url);
    } else {
      $done({});
    }
    return;
  }

  // Cold start or stale cache: run a bounded fast DIRECT probe before redirecting.
  const mirrors = buildMirrorPool(args.customMirrors);
  const fastTimeout = Math.min(args.timeout, 2800);
  let doneCalled = false;
  function finishReq(mirror) {
    if (doneCalled) return;
    doneCalled = true;
    if (mirror) {
      redirectTo(mirror, url);
    } else {
      $done({});
    }
  }

  setTimeout(function () {
    const staleFallback = selectMirrorForKind(state, kind);
    finishReq(staleFallback);
  }, fastTimeout * 2 + 1200);

  const needRelease = args.scope !== "仅 Raw 文件";
  probeAll(mirrors, fastTimeout, needRelease, function (freshState) {
    saveState(freshState);
    finishReq(selectMirrorForKind(freshState, kind));
  });
}

function detectProbeTrigger() {
  const raw = typeof $argument === "object" && $argument !== null ? $argument : null;
  if (raw) {
    const hasCron = Object.prototype.hasOwnProperty.call(raw, "cron");
    const hasNotify = Object.prototype.hasOwnProperty.call(raw, "notify");
    if (hasCron) return "cron";
    if (hasNotify) return "network-changed";
    if (Object.keys(raw).length > 0) return "manual";
  }
  const scriptName =
    typeof $script !== "undefined" && $script && $script.name ? String($script.name) : "";
  if (scriptName.indexOf("切网") !== -1) return "network-changed";
  if (scriptName.indexOf("定时") !== -1) return "cron";
  return "manual";
}

function handleProbeTask(args) {
  const trigger = detectProbeTrigger();
  const isNetworkChange = trigger === "network-changed";
  const isManual = trigger === "manual";

  const prevState = loadState();
  if (
    isNetworkChange &&
    prevState &&
    prevState.updatedAt &&
    Date.now() - prevState.updatedAt < NET_CHANGE_DEBOUNCE_MS
  ) {
    console.log("[GitHub-Mirror] network-changed debounced");
    $done();
    return;
  }

  const mirrors = buildMirrorPool(args.customMirrors);
  const needRelease = args.scope !== "仅 Raw 文件";
  probeAll(mirrors, args.timeout, needRelease, function (state) {
    saveState(state);
    const summary = formatSummary(state, args);
    console.log("[GitHub-Mirror]\n" + summary);

    const prevBest = prevState ? prevState.bestAll || prevState.bestRaw || "" : "";
    const newBest = state.bestAll || state.bestRaw || "";
    const subtitle = newBest
      ? "最快直连：" + extractHost(newBest) + "（" + state.bestMs + "ms）"
      : "暂无可用直连镜像";

    if (isManual) {
      $notification.post("GitHub 镜像测速", subtitle, summary);
      $done({ title: "GitHub 镜像测速", content: summary });
      return;
    }

    if (args.notify && newBest !== prevBest) {
      $notification.post("GitHub 镜像已切换", subtitle, summary);
    }
    $done();
  });
}

(function main() {
  const args = readArgs();
  if (typeof $request !== "undefined" && $request && $request.url) {
    handleHttpRequest(args);
  } else {
    handleProbeTask(args);
  }
})();
