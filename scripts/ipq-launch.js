/**
 * 节点检测 · Safari 网页工作台
 *
 * 在节点菜单中建立短期会话并通知打开 Safari。
 * Safari 访问本地工作台地址时，由同一脚本响应页面。
 *
 * @Project: GoldenLoaf's Loon (https://github.com/GoldenLoaf24h/goldenloafs-loon)
 * @Version: 1.2.1
 */

"use strict";

const VERSION = "1.2.1";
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

if (typeof $request !== "undefined" && $request) {
    serveWorkbench();
} else if (!nodeName) {
    $done({
        title: "节点检测",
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
            title: "节点检测",
            content: "无法写入会话存储，请检查 Loon 本地存储权限。",
            icon: "exclamationmark.triangle",
        });
    } else {
        const openUrl = `${VIEWER_URL}?run=${encodeURIComponent(session.id)}`;
        console.log(`[IPQ-Pro] Launch session ${session.id} for node ${nodeName}`);
        $notification.post(
            "节点检测",
            truncate(nodeName, 36),
            "点按进入 Safari 节点检测页",
            { openUrl }
        );
        $done({
            title: "检测页已就绪",
            content: `目标节点：${truncate(nodeName, 44)}\n请点按上方通知进入 Safari 查看多维检测报告。`,
            icon: "safari",
            "title-color": "#0A84FF",
        });
    }
}

function truncate(value, maxLength) {
    const text = String(value || "");
    return text.length > maxLength ? `${text.slice(0, maxLength - 1)}…` : text;
}

function escapeHtmlText(value) {
    return String(value || "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;");
}

function readStoredSession() {
    try {
        const raw = $persistentStore.read(SESSION_KEY);
        return raw ? JSON.parse(raw) : null;
    } catch (_) {
        return null;
    }
}

function queryParam(url, key) {
    const match = String(url || "").match(new RegExp(`[?&]${key}=([^&#]*)`, "i"));
    if (!match) return "";
    try { return decodeURIComponent(match[1].replace(/\+/g, " ")); }
    catch (_) { return match[1]; }
}

function createRelief(canvas, redraw) {
    const gl = canvas.getContext("webgl", { antialias: true, alpha: true, depth: false, powerPreference: "high-performance" });
    if (!gl) return null;
    function compile(type, source) {
        const shader = gl.createShader(type);
        gl.shaderSource(shader, source);
        gl.compileShader(shader);
        return gl.getShaderParameter(shader, gl.COMPILE_STATUS) ? shader : null;
    }
    const vertex = compile(gl.VERTEX_SHADER, `
        attribute vec2 position;
        void main() { gl_Position = vec4(position, 0.0, 1.0); }
    `);
    const fragment = compile(gl.FRAGMENT_SHADER, `
        precision highp float;
        uniform vec2 resolution;
        uniform float radius;
        uniform vec4 orientation;
        uniform vec2 texelSize;
        uniform sampler2D reliefTex;
        uniform sampler2D landTex;

        vec3 toWorld(vec3 v, vec4 ori) {
            float fwd = v.z * ori.x - v.y * ori.y;
            return vec3(
                fwd * ori.z - v.x * ori.w,
                fwd * ori.w + v.x * ori.z,
                v.z * ori.y + v.y * ori.x
            );
        }

        void main() {
            vec2 p = (gl_FragCoord.xy - resolution * 0.5) / radius;
            float rr = dot(p, p);
            if (rr >= 1.0) discard;
            vec3 n = vec3(p, sqrt(max(0.0, 1.0 - rr)));
            vec3 world = toWorld(n, orientation);
            vec2 geo = vec2(
                atan(world.y, world.x) / 6.28318530718 + 0.5,
                0.5 - asin(clamp(world.z, -1.0, 1.0)) / 3.14159265359
            );

            float landRaw = texture2D(landTex, geo).r;
            float land = smoothstep(0.32, 0.68, landRaw);
            float coast = smoothstep(0.16, 0.50, landRaw) * (1.0 - smoothstep(0.50, 0.84, landRaw));

            float cosPhi = max(0.26, sqrt(max(0.0, 1.0 - world.z * world.z)));
            float du1 = (texelSize.x * 1.6) / cosPhi;
            float dv1 = texelSize.y * 1.6;
            float du2 = (texelSize.x * 4.5) / cosPhi;
            float dv2 = texelSize.y * 4.5;

            float hC = texture2D(reliefTex, geo).r;
            float gx1 = texture2D(reliefTex, vec2(fract(geo.x + du1), geo.y)).r - texture2D(reliefTex, vec2(fract(geo.x - du1), geo.y)).r;
            float gy1 = texture2D(reliefTex, vec2(geo.x, max(0.001, geo.y - dv1))).r - texture2D(reliefTex, vec2(geo.x, min(0.999, geo.y + dv1))).r;
            float gx2 = texture2D(reliefTex, vec2(fract(geo.x + du2), geo.y)).r - texture2D(reliefTex, vec2(fract(geo.x - du2), geo.y)).r;
            float gy2 = texture2D(reliefTex, vec2(geo.x, max(0.001, geo.y - dv2))).r - texture2D(reliefTex, vec2(geo.x, min(0.999, geo.y + dv2))).r;

            float gx = gx1 * 0.62 + gx2 * 0.38;
            float gy = gy1 * 0.62 + gy2 * 0.38;

            vec3 eastW = normalize(vec3(-world.y, world.x, 0.00001));
            vec3 northW = normalize(cross(world, eastW));
            float bumpScale = mix(0.75, 6.2, land);
            vec3 worldN = normalize(world - eastW * (gx * bumpScale) - northW * (gy * bumpScale));

            vec3 lightW = toWorld(normalize(vec3(-0.30, 0.42, 0.85)), orientation);
            vec3 fillW = toWorld(normalize(vec3(0.52, -0.18, 0.83)), orientation);
            vec3 viewW = toWorld(vec3(0.0, 0.0, 1.0), orientation);
            vec3 halfW = normalize(lightW + viewW);

            float keyDiff = clamp(dot(worldN, lightW), 0.0, 1.0);
            float sphereKey = clamp(dot(world, lightW), 0.0, 1.0);
            float fillDiff = clamp(dot(worldN, fillW), 0.0, 1.0);
            float terminator = smoothstep(-0.18, 0.55, dot(world, lightW));

            // Sculptural monochrome Apple Maps palette: deep satin charcoal ocean + luminous carved alabaster continents
            float bathy = (hC - 0.50) * 0.18;
            float seaLum = mix(0.16, 0.42, sphereKey * 0.82 + fillDiff * 0.18) + bathy * (0.35 + 0.65 * terminator);
            float seaSpec = pow(max(dot(worldN, halfW), 0.0), 54.0) * 0.14 * terminator;
            vec3 sea = vec3(seaLum * 0.96, seaLum * 0.975, seaLum) + vec3(seaSpec);

            float reliefTone = (hC - 0.62) * 0.72;
            float landShade = mix(0.58, 0.96, keyDiff * 0.80 + fillDiff * 0.20);
            float landLum = clamp(landShade + reliefTone * (0.60 + 0.40 * terminator), 0.30, 0.99);
            vec3 rock = vec3(landLum * 0.996, landLum * 0.998, landLum);

            vec3 rgb = mix(sea, rock, land);
            // Crisp dark coastal drop shadow + subtle bright shoreline bevel
            rgb -= vec3(coast * (1.0 - land * 0.70) * mix(0.16, 0.28, terminator));
            rgb += vec3(coast * land * 0.08 * terminator);

            // Architectural Fresnel atmosphere rim & sphere horizon depth
            float rim = pow(1.0 - n.z, 3.2);
            float edgeShade = smoothstep(0.0, 0.34, n.z);
            rgb *= mix(0.72, 1.0, edgeShade);
            rgb = mix(rgb, vec3(0.93, 0.95, 0.98), rim * mix(0.24, 0.66, terminator));

            float alpha = 1.0 - smoothstep(1.0 - 2.2 / radius, 1.0, rr);
            gl_FragColor = vec4(clamp(rgb, 0.0, 1.0), alpha);
        }
    `);
    if (!vertex || !fragment) return null;
    const program = gl.createProgram();
    gl.attachShader(program, vertex);
    gl.attachShader(program, fragment);
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return null;
    gl.useProgram(program);
    const quad = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, quad);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    const position = gl.getAttribLocation(program, "position");
    gl.enableVertexAttribArray(position);
    gl.vertexAttribPointer(position, 2, gl.FLOAT, false, 0, 0);

    const resolution = gl.getUniformLocation(program, "resolution");
    const radius = gl.getUniformLocation(program, "radius");
    const orientation = gl.getUniformLocation(program, "orientation");
    const texelSize = gl.getUniformLocation(program, "texelSize");
    const reliefUniform = gl.getUniformLocation(program, "reliefTex");
    const landUniform = gl.getUniformLocation(program, "landTex");
    const anisoExt = gl.getExtension("EXT_texture_filter_anisotropic")
        || gl.getExtension("WEBKIT_EXT_texture_filter_anisotropic");
    const maxAniso = anisoExt ? Math.min(8, gl.getParameter(anisoExt.MAX_TEXTURE_MAX_ANISOTROPY_EXT) || 4) : 0;

    function makeTex(unit) {
        const tex = gl.createTexture();
        gl.activeTexture(gl.TEXTURE0 + unit);
        gl.bindTexture(gl.TEXTURE_2D, tex);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        return tex;
    }

    const reliefTex = makeTex(0);
    const landTex = makeTex(1);
    gl.uniform1i(reliefUniform, 0);
    gl.uniform1i(landUniform, 1);

    let reliefReady = false;
    let landReady = false;
    let texW = 1024;
    let texH = 512;

    function uploadTexture(unit, tex, img, updateSize) {
        try {
            gl.activeTexture(gl.TEXTURE0 + unit);
            gl.bindTexture(gl.TEXTURE_2D, tex);
            gl.texImage2D(gl.TEXTURE_2D, 0, gl.LUMINANCE, gl.LUMINANCE, gl.UNSIGNED_BYTE, img);
            if (gl.getError() !== gl.NO_ERROR) return false;
            const isPot = (img.naturalWidth & (img.naturalWidth - 1)) === 0
                && (img.naturalHeight & (img.naturalHeight - 1)) === 0;
            if (isPot) {
                gl.generateMipmap(gl.TEXTURE_2D);
                gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
                if (anisoExt && maxAniso > 1) {
                    gl.texParameterf(gl.TEXTURE_2D, anisoExt.TEXTURE_MAX_ANISOTROPY_EXT, maxAniso);
                }
            } else {
                gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
            }
            if (updateSize) {
                texW = img.naturalWidth || texW;
                texH = img.naturalHeight || texH;
            }
            return true;
        } catch (_) {
            return false;
        }
    }

    function loadImage(src, cors, onOk, onErr) {
        const img = new Image();
        if (cors) img.crossOrigin = "anonymous";
        img.onload = () => onOk(img);
        img.onerror = () => { if (onErr) onErr(); };
        img.src = src;
    }

    canvas.addEventListener("webglcontextlost", () => {
        reliefReady = false;
        landReady = false;
        redraw();
    });

    // Stage 1: Instant zero-flash 1024x512 monochrome Natural Earth relief & coastline mask
    const inlineRelief = "data:image/jpeg;base64," + [
        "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",
        "UzhTOFM4UzhTOFM45KZxyUzjkv/Z"
    ].join("");
    const inlineLand = "data:image/png;base64," + [
        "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"
    ].join("");

    loadImage(inlineRelief, false, (img) => {
        if (uploadTexture(0, reliefTex, img, texW < 2048)) {
            reliefReady = true;
            if (landReady) redraw();
        }
    });
    loadImage(inlineLand, false, (img) => {
        if (uploadTexture(1, landTex, img, false)) {
            landReady = true;
            if (reliefReady) redraw();
        }
    });

    // Stage 2: Progressive 4096x2048 Apple Maps-grade ultra-sharp texture upgrade
    const customAssets = (typeof window !== "undefined" && window.__IPQ_ASSETS) || null;
    const assetRoots = customAssets && customAssets.base
        ? [customAssets.base]
        : [
            "https://cdn.jsdelivr.net/gh/GoldenLoaf24h/goldenloafs-loon@main/assets",
            "https://raw.githubusercontent.com/GoldenLoaf24h/goldenloafs-loon/main/assets",
        ];

    function loadProgressive(filename, unit, tex, updateSize, idx) {
        if (idx >= assetRoots.length) return;
        const url = `${assetRoots[idx]}/${filename}?v=1`;
        loadImage(url, true, (img) => {
            if (uploadTexture(unit, tex, img, updateSize)) {
                if (unit === 0) reliefReady = true;
                else landReady = true;
                if (reliefReady && landReady) redraw();
            } else {
                loadProgressive(filename, unit, tex, updateSize, idx + 1);
            }
        }, () => loadProgressive(filename, unit, tex, updateSize, idx + 1));
    }
    setTimeout(() => {
        loadProgressive("earth-relief-4k.jpg", 0, reliefTex, true, 0);
        loadProgressive("earth-land-4k.png", 1, landTex, false, 0);
    }, 60);

    return (width, height, r, cosLat, sinLat, cosLon, sinLon) => {
        if (!reliefReady || !landReady) return false;
        if (canvas.width !== width || canvas.height !== height) {
            canvas.width = width;
            canvas.height = height;
            gl.viewport(0, 0, width, height);
        }
        gl.clearColor(0, 0, 0, 0);
        gl.clear(gl.COLOR_BUFFER_BIT);
        gl.uniform2f(resolution, width, height);
        gl.uniform1f(radius, r);
        gl.uniform4f(orientation, cosLat, sinLat, cosLon, sinLon);
        gl.uniform2f(texelSize, 1.0 / texW, 1.0 / texH);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
        return true;
    };
}

function createGlobe(canvas, motion) {
    const ctx = canvas.getContext("2d");
    if (!ctx) return () => {};
    const toRad = Math.PI / 180;
    const unitVector = (lat, lon) => {
        const y = lat * toRad;
        const x = lon * toRad;
        return [Math.cos(y) * Math.cos(x), Math.cos(y) * Math.sin(x), Math.sin(y)];
    };
    const grid = [];
    for (const lat of [-60, -30, 0, 30, 60]) {
        grid.push(Array.from({ length: 91 }, (_, i) => unitVector(lat, i * 4)));
    }
    for (let lon = 0; lon < 360; lon += 30) {
        grid.push(Array.from({ length: 46 }, (_, i) => unitVector(i * 4 - 90, lon)));
    }

    let lat = 26;
    let lon = 118;
    let marker = null;
    let frame = 0;
    let drag = null;
    let size = null;
    let focusing = false;
    let idleTimer = 0;
    let lastSpin = performance.now();
    let resumeAt = 0;
    const sheet = document.getElementById("sheet");
    const relief = createRelief(document.getElementById("terrain"), draw);
    const wrap = (angle) => ((angle + 180) % 360 + 360) % 360 - 180;

    function draw() {
        if (!size) return;
        const { width, height, ratio } = size;
        const cx = width / 2;
        const cy = height / 2;
        const r = Math.min(width * 0.37, height * 0.465);
        const cosLat = Math.cos(lat * toRad);
        const sinLat = Math.sin(lat * toRad);
        const cosLon = Math.cos(lon * toRad);
        const sinLon = Math.sin(lon * toRad);
        const textured = relief && relief(canvas.width, canvas.height, r * ratio, cosLat, sinLat, cosLon, sinLon);

        function project([x, y, z]) {
            const forward = x * cosLon + y * sinLon;
            return [
                cx + r * (y * cosLon - x * sinLon),
                cy - r * (z * cosLat - forward * sinLat),
                z * sinLat + forward * cosLat,
            ];
        }

        ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
        ctx.clearRect(0, 0, width, height);

        // Subtle monochrome outer atmospheric halo
        const halo = ctx.createRadialGradient(cx, cy, r * 0.88, cx, cy, r * 1.24);
        halo.addColorStop(0, "rgba(255,255,255,0.22)");
        halo.addColorStop(0.5, "rgba(210,216,226,0.10)");
        halo.addColorStop(1, "rgba(210,216,226,0)");
        ctx.fillStyle = halo;
        ctx.fillRect(0, 0, width, height);

        ctx.beginPath();
        ctx.arc(cx, cy, r, 0, 2 * Math.PI);
        if (!textured) {
            const ocean = ctx.createRadialGradient(cx - r * 0.36, cy - r * 0.42, r * 0.06, cx + r * 0.2, cy + r * 0.2, r * 1.22);
            ocean.addColorStop(0, "#f5f6f8");
            ocean.addColorStop(0.55, "#d8dce3");
            ocean.addColorStop(0.86, "#a6adb8");
            ocean.addColorStop(1, "#707784");
            ctx.fillStyle = ocean;
            ctx.fill();
        }

        ctx.save();
        ctx.clip();
        ctx.beginPath();
        for (const line of grid) {
            let visible = false;
            for (const p of line) {
                const [x, y, depth] = project(p);
                if (depth < 0) { visible = false; continue; }
                if (visible) ctx.lineTo(x, y);
                else ctx.moveTo(x, y);
                visible = true;
            }
        }
        ctx.strokeStyle = "rgba(88, 96, 110, 0.14)";
        ctx.lineWidth = 0.55;
        ctx.stroke();
        ctx.restore();

        ctx.beginPath();
        ctx.arc(cx, cy, r, 0, 2 * Math.PI);
        ctx.strokeStyle = "rgba(255, 255, 255, 0.48)";
        ctx.lineWidth = 0.85;
        ctx.stroke();

        if (marker) {
            const [x, y, depth] = project(marker);
            if (depth > 0.04) {
                const pulse = motion.matches ? 0.35 : ((performance.now() % 2200) / 2200);
                const ringRadius = 7 + pulse * 18;
                const ringAlpha = (1 - pulse) * 0.42 * Math.min(1, depth * 2);
                ctx.beginPath();
                ctx.arc(x, y, ringRadius, 0, 2 * Math.PI);
                ctx.strokeStyle = `rgba(17, 24, 39, ${ringAlpha.toFixed(3)})`;
                ctx.lineWidth = 1.4;
                ctx.stroke();

                const haloPin = ctx.createRadialGradient(x, y, 2, x, y, 16);
                haloPin.addColorStop(0, "rgba(15, 23, 42, 0.36)");
                haloPin.addColorStop(1, "rgba(15, 23, 42, 0)");
                ctx.fillStyle = haloPin;
                ctx.fillRect(x - 16, y - 16, 32, 32);

                ctx.beginPath();
                ctx.arc(x, y, 5.5, 0, 2 * Math.PI);
                ctx.fillStyle = "#111827";
                ctx.fill();
                ctx.strokeStyle = "#ffffff";
                ctx.lineWidth = 2.2;
                ctx.stroke();
            }
        }
    }

    function sizeCanvas() {
        const rect = canvas.getBoundingClientRect();
        if (!rect.width || !rect.height) return;
        const ratio = Math.min(3, devicePixelRatio || 1);
        size = { width: rect.width, height: rect.height, ratio };
        canvas.width = Math.round(rect.width * ratio);
        canvas.height = Math.round(rect.height * ratio);
        draw();
    }
    if (typeof ResizeObserver === "function") new ResizeObserver(sizeCanvas).observe(canvas);
    else addEventListener("resize", sizeCanvas);
    sizeCanvas();

    function autoRotate() {
        clearTimeout(idleTimer);
        const now = performance.now();
        const step = Math.min(110, now - lastSpin) * 0.0028;
        lastSpin = now;
        if (document.hidden || motion.matches || sheet.dataset.position === "expanded") return;
        if (!drag && !focusing) {
            if (now >= resumeAt) lon = wrap(lon + step);
            draw();
        }
        idleTimer = setTimeout(autoRotate, marker ? 42 : 60);
    }
    document.addEventListener("visibilitychange", autoRotate);
    if (motion.addEventListener) motion.addEventListener("change", autoRotate);
    new MutationObserver(autoRotate).observe(sheet, { attributeFilter: ["data-position"] });
    autoRotate();

    canvas.addEventListener("pointerdown", (event) => {
        if (drag || !event.isPrimary || event.button !== 0) return;
        cancelAnimationFrame(frame);
        focusing = false;
        drag = { id: event.pointerId, x: event.clientX, y: event.clientY, time: performance.now(), pitch: 0, yaw: 0 };
        canvas.setPointerCapture(event.pointerId);
    });
    canvas.addEventListener("pointermove", (event) => {
        if (!drag || drag.id !== event.pointerId) return;
        const now = performance.now();
        const dt = Math.max(8, now - drag.time);
        const pitch = (event.clientY - drag.y) * 0.36;
        const yaw = (drag.x - event.clientX) * 0.42;
        drag.pitch = drag.pitch * 0.3 + (pitch / dt) * 0.7;
        drag.yaw = drag.yaw * 0.3 + (yaw / dt) * 0.7;
        drag.time = now;
        lat = Math.max(-75, Math.min(75, lat + pitch));
        lon = wrap(lon + yaw);
        drag.x = event.clientX;
        drag.y = event.clientY;
        draw();
    });
    canvas.addEventListener("lostpointercapture", (event) => {
        if (!drag || drag.id !== event.pointerId) return;
        const { pitch, yaw, time } = drag;
        drag = null;
        resumeAt = performance.now() + 1400;
        if (motion.matches || performance.now() - time > 95) return;
        glideTo(
            lat + Math.max(-22, Math.min(22, pitch * 100)),
            lon + Math.max(-32, Math.min(32, yaw * 100)),
            460,
            1400
        );
    });

    function glideTo(targetLat, targetLon, duration, pause) {
        const fromLat = lat;
        const fromLon = lon;
        const deltaLat = Math.max(-75, Math.min(75, targetLat)) - fromLat;
        const deltaLon = wrap(targetLon - fromLon);
        const start = performance.now();
        focusing = true;
        function step(now) {
            const t = Math.min(1, (now - start) / duration);
            const eased = 1 - Math.pow(1 - t, 3.6);
            lat = fromLat + deltaLat * eased;
            lon = wrap(fromLon + deltaLon * eased);
            draw();
            if (t < 1) {
                frame = requestAnimationFrame(step);
            } else {
                focusing = false;
                resumeAt = performance.now() + pause;
                autoRotate();
            }
        }
        frame = requestAnimationFrame(step);
    }

    return (summary) => {
        const latitude = summary && summary.latitude;
        const longitude = summary && summary.longitude;
        cancelAnimationFrame(frame);
        focusing = false;
        if (!Number.isFinite(latitude) || !Number.isFinite(longitude) || Math.abs(latitude) > 90 || Math.abs(longitude) > 180) {
            marker = null;
            draw();
            return;
        }
        marker = unitVector(latitude, longitude);
        const toLat = Math.max(-75, Math.min(75, latitude - 8));
        if (motion.matches || drag) {
            if (!drag) { lat = toLat; lon = wrap(longitude - 12); }
            draw();
            return;
        }
        glideTo(toLat, longitude - 12, 980, 4200);
    };
}

function bindSheet(sheet, grab, actionBtn, scroller, motion) {
    const viewport = document.querySelector(".page");
    const scene = document.querySelector(".scene");
    const options = document.getElementById("sheet-options");
    const actionLabel = document.getElementById("sheet-action-label");
    let stops = [];
    let index = 1;
    let y = 0;
    let frame = 0;
    let drag = null;
    let suppressClick = false;
    const states = ["expanded", "regular", "peek"];

    const updateParallax = (pos) => {
        if (!stops.length || !scene) return;
        const span = Math.max(1, stops[1] - stops[0]);
        const expandT = Math.max(0, Math.min(1, (stops[1] - pos) / span));
        viewport.style.setProperty("--expand-t", expandT.toFixed(4));
    };

    const step = (position) => {
        y = position;
        sheet.style.setProperty("--sheet-y", y + "px");
        updateParallax(y);
    };

    function settle(next, speed = 0, animate = true) {
        cancelAnimationFrame(frame);
        index = next;
        const target = stops[next];
        sheet.dataset.position = states[next];
        grab.setAttribute("aria-expanded", next !== 2);
        actionLabel.textContent = next === 0 ? "恢复默认" : next === 2 ? "恢复默认" : "全屏展开";
        actionBtn.setAttribute("aria-label", next === 0 ? "恢复默认高度" : "展开至最高");
        scroller.inert = next === 2;
        options.inert = next === 2;
        if (!animate || motion.matches || Math.abs(y - target) < 0.5) {
            step(target);
            return;
        }
        let velocity = speed * 1000;
        const started = performance.now();
        let last = started;
        function spring(now) {
            if (motion.matches) { step(target); return; }
            const dt = Math.min(0.036, Math.max(0.001, (now - last) / 1000));
            last = now;
            velocity += ((target - y) * 320 - velocity * 31) * dt;
            step(Math.max(stops[0] - 12, Math.min(stops[2] + 16, y + velocity * dt)));
            if (now - started < 850 && (Math.abs(y - target) > 0.35 || Math.abs(velocity) > 5)) {
                frame = requestAnimationFrame(spring);
            } else {
                step(target);
            }
        }
        frame = requestAnimationFrame(spring);
    }

    const resize = () => {
        const h = viewport.clientHeight;
        const topInset = Number.parseFloat(getComputedStyle(viewport).paddingTop) || 0;
        const expanded = Math.min(Math.max(14, Math.ceil(topInset + 8)), Math.round(h * 0.14));
        const peek = Math.max(expanded, h - 116);
        const next = [expanded, Math.max(expanded, Math.min(peek, Math.round(h * 0.30))), peek];
        if (next.every((stop, i) => stop === stops[i])) return;
        stops = next;
        if (!drag) settle(index, 0, false);
    };
    if (typeof ResizeObserver === "function") new ResizeObserver(resize).observe(viewport);
    else addEventListener("resize", resize);
    resize();

    grab.addEventListener("pointerdown", (event) => {
        if (drag || !event.isPrimary || event.button !== 0) return;
        cancelAnimationFrame(frame);
        suppressClick = false;
        drag = { id: event.pointerId, initial: event.clientY, offset: y, lastY: event.clientY, time: performance.now(), speed: 0 };
        grab.setPointerCapture(event.pointerId);
    });
    grab.addEventListener("pointermove", (event) => {
        if (!drag || drag.id !== event.pointerId) return;
        const now = performance.now();
        const desired = drag.offset + event.clientY - drag.initial;
        const boundary = Math.max(stops[0], Math.min(stops[2], desired));
        const overshoot = desired - boundary;
        drag.speed = 0.38 * drag.speed + 0.62 * ((event.clientY - drag.lastY) / Math.max(8, now - drag.time));
        drag.lastY = event.clientY;
        drag.time = now;
        if (Math.abs(event.clientY - drag.initial) > 5) suppressClick = true;
        step(boundary + (overshoot * 0.28) / (1 + Math.abs(overshoot) / 100));
    });
    grab.addEventListener("pointerup", (event) => {
        if (!drag || drag.id !== event.pointerId) return;
        const speed = performance.now() - drag.time > 95 ? 0 : Math.max(-2.5, Math.min(2.5, drag.speed));
        drag = null;
        if (!suppressClick) return;
        const projected = y + speed * 150;
        const next = stops.reduce((nearest, pos, i) => (Math.abs(pos - projected) < Math.abs(stops[nearest] - projected) ? i : nearest), index);
        settle(next, speed);
    });
    grab.addEventListener("lostpointercapture", () => {
        if (!drag) return;
        drag = null;
        suppressClick = false;
        settle(index);
    });
    grab.addEventListener("click", (event) => {
        if (event.detail && suppressClick) {
            suppressClick = false;
            return;
        }
        settle(index === 1 ? 0 : 1);
    });
    grab.addEventListener("keydown", (event) => {
        if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
        event.preventDefault();
        settle(Math.max(0, Math.min(2, index + (event.key === "ArrowUp" ? -1 : 1))));
    });
    actionBtn.addEventListener("click", () => {
        settle(index === 0 ? 1 : index === 2 ? 1 : 0);
    });

    return {
        setPosition: (pos, animate = true) => settle(pos, 0, animate),
        ensureVisible: () => { if (index === 2) settle(1); },
        getPosition: () => states[index],
    };
}

function workbench() {
    const categories = [
        {
            id: "overview", name: "概览", title: "出口与归属",
            icon: '<svg viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round"><circle cx="9" cy="9" r="6.7"/><path d="M2.6 9h12.8M9 2.3c2.1 2.2 2.1 11.2 0 13.4M9 2.3c-2.1 2.2-2.1 11.2 0 13.4"/></svg>',
            modules: [["basic", "出口档案"], ["types", "IP 性质"], ["egress", "双栈出口"]],
        },
        {
            id: "risk", name: "风险", title: "风险与证据",
            icon: '<svg viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round"><path d="M9 2.2l5.6 2.2v4.3c0 3.7-2.4 6.2-5.6 7.3-3.2-1.1-5.6-3.6-5.6-7.3V4.4L9 2.2z"/><path d="M6.7 9.1l1.6 1.6 3.1-3.3"/></svg>',
            modules: [["scores", "多库评分"], ["factors", "风险特征"], ["dnsbl", "黑名单"], ["status", "数据源"]],
        },
        {
            id: "services", name: "服务", title: "服务可用性",
            icon: '<svg viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round"><rect x="2.6" y="3.5" width="12.8" height="9" rx="2"/><path d="M6.4 15h5.2M7.6 6.2l3.6 1.8-3.6 1.8V6.2z" fill="currentColor" stroke="none"/></svg>',
            modules: [["media", "AI 与流媒体"], ["regions", "服务地区"]],
        },
        {
            id: "network", name: "网络", title: "速度与链路",
            icon: '<svg viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round"><path d="M2.5 11.8a6.8 6.8 0 1 1 13 0"/><path d="M9 11.2l3.2-3.6"/><circle cx="9" cy="11.5" r="1.2" fill="currentColor"/></svg>',
            modules: [["speed", "HTTPS 测速"], ["stability", "稳定性"], ["bgp", "BGP 路由"], ["ping", "三网 Ping"], ["inbound", "三网路由"], ["mtr", "三网 MTR"]],
        },
    ];
    const modules = categories.flatMap((group) => group.modules.map(([id, name]) => ({ id, name, group: group.id })));
    const core = modules.filter((item) => item.group === "overview" || item.group === "risk").map((item) => item.id);
    const fast = core.filter((id) => id !== "status");
    const presets = {
        fast,
        ai: ["basic", "media", "regions"],
        full: modules.map((item) => item.id).filter((id) => id !== "inbound" && id !== "mtr"),
    };

    const byId = (id) => document.getElementById(id);
    const workspace = byId("results");
    const scroller = byId("sheet-scroll");
    const runId = new URLSearchParams(location.search).get("run") || "";
    const motion = matchMedia("(prefers-reduced-motion: reduce)");
    const setGlobeLocation = createGlobe(byId("globe"), motion);
    const sheetCtrl = bindSheet(byId("sheet"), byId("sheet-grab"), byId("sheet-action-btn"), scroller, motion);

    const report = new Map();
    const cards = new Map();
    const tabs = new Map();
    const chips = new Map();

    let active = categories[0].id;
    let selected;
    let running = false;
    let probing = false;
    let hasExecuted = false;
    let currentPreview = null;
    let currentSummary = null;
    let lastRun = [];
    let sessionError = "";
    let ringFrame = 0;
    let shownQuality = 0;
    let categoryAnimation;
    let copyTimer = 0;
    let paintChart = null;

    byId("location-focus").onclick = () => setGlobeLocation(currentSummary || currentPreview);
    byId("reprobe-ip").onclick = () => probeIp();

    const reveal = (target, visible = true) => {
        target.classList.toggle(target.classList.contains("result-body") ? "result-in" : "graph-in", visible);
        if (target.classList.contains("latency-chart") && paintChart) paintChart();
    };
    const resultsObserver = typeof IntersectionObserver === "function" ? new IntersectionObserver((entries) => {
        for (const entry of entries) {
            const body = entry.target.classList.contains("result-body");
            const visible = entry.isIntersecting && entry.intersectionRatio >= (body ? 0.04 : 0.18);
            reveal(entry.target, visible);
        }
    }, { root: scroller, threshold: [0.02, 0.18] }) : null;

    function readPref(key, fallback) {
        try { return localStorage.getItem(key) ?? fallback; }
        catch (_) { return fallback; }
    }
    function savePref(key, value) {
        try { localStorage.setItem(key, value); }
        catch (_) { /* Ignore when storage is disabled. */ }
    }
    function maskIpLocal(ip) {
        const s = String(ip || "").trim();
        if (!s) return "";
        if (s.includes(":")) {
            const parts = s.split(":");
            return parts.length >= 3 ? `${parts[0]}:${parts[1]}:*:*` : s;
        }
        const m = s.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
        return m ? `${m[1]}.${m[2]}.*.*` : s;
    }

    try {
        const saved = JSON.parse(readPref("ipq_sel", "null"));
        selected = new Set(Array.isArray(saved) ? saved.filter((id) => modules.some((item) => item.id === id)) : fast);
    } catch (_) { selected = new Set(fast); }
    if (!selected.size) selected = new Set(fast);
    byId("mask").checked = readPref("ipq_mask", "0") === "1";

    function element(tag, className, content) {
        const node = document.createElement(tag);
        if (className) node.className = className;
        if (content != null) node.textContent = content;
        return node;
    }

    for (const group of categories) {
        const tab = element("button", "tab");
        tab.type = "button";
        tab.setAttribute("aria-controls", "results");
        const iconWrap = element("span", "tab-icon");
        iconWrap.innerHTML = group.icon;
        const label = element("span", "tab-label", group.name);
        const badge = element("span", "tab-badge");
        badge.hidden = true;
        tab.append(iconWrap, label, badge);
        tab.onclick = () => showCategory(group.id, true);
        byId("tabs").append(tab);
        tabs.set(group.id, { button: tab, badge });

        const row = element("div", "chip-group");
        const head = element("span", "chip-group-label", group.name);
        const tray = element("div", "chip-tray");
        for (const [id, name] of group.modules) {
            const chip = element("button", "mod-chip");
            chip.type = "button";
            chip.dataset.mod = id;
            chip.append(element("i", "chip-dot"), element("span", "", name));
            chip.onclick = () => {
                if (running) return;
                if (selected.has(id)) selected.delete(id);
                else selected.add(id);
                updateSelection();
            };
            tray.append(chip);
            chips.set(id, chip);
        }
        row.append(head, tray);
        byId("choices").append(row);
    }

    function setDisclosure(id, open) {
        const box = byId(id);
        const toggle = byId(id + "-toggle");
        const panel = byId(id + "-panel");
        box.dataset.open = open ? "true" : "false";
        if (toggle) toggle.setAttribute("aria-expanded", open ? "true" : "false");
        if (panel) panel.inert = !open;
    }

    byId("modules-toggle").onclick = () => {
        const isOpen = byId("modules").dataset.open === "true";
        setDisclosure("modules", !isOpen);
    };

    byId("launcher-toggle").onclick = () => {
        const isOpen = byId("launcher").dataset.open === "true";
        setDisclosure("launcher", !isOpen);
        byId("launcher-toggle").setAttribute("aria-pressed", (!isOpen).toString());
        if (!isOpen) scroller.scrollTo({ top: 0, behavior: motion.matches ? "auto" : "smooth" });
    };

    for (const button of document.querySelectorAll("[data-preset]")) {
        button.onclick = () => {
            if (running) return;
            selected = new Set(presets[button.dataset.preset]);
            updateSelection();
        };
    }

    function updateTabBadges() {
        for (const group of categories) {
            const tabEntry = tabs.get(group.id);
            const chosen = group.modules.map(([id]) => id).filter((id) => cards.has(id));
            if (!chosen.length) {
                tabEntry.badge.hidden = true;
                continue;
            }
            const okCount = chosen.filter((id) => report.get(id) && report.get(id).ok).length;
            tabEntry.badge.hidden = false;
            tabEntry.badge.textContent = `${okCount}/${chosen.length}`;
            tabEntry.badge.dataset.done = okCount === chosen.length ? "true" : "false";
        }
    }

    function updateSelection() {
        savePref("ipq_sel", JSON.stringify([...selected]));
        for (const [id, chip] of chips) {
            chip.setAttribute("aria-pressed", selected.has(id) ? "true" : "false");
            chip.disabled = running;
        }
        for (const button of document.querySelectorAll("[data-preset]")) {
            const set = presets[button.dataset.preset];
            const activePreset = set.length === selected.size && set.every((id) => selected.has(id));
            button.setAttribute("aria-pressed", activePreset ? "true" : "false");
            button.disabled = running || !runId || Boolean(sessionError);
        }
        byId("modules-count").textContent = `${selected.size} 项`;
        byId("run-count").textContent = `${selected.size} 项`;
        byId("run-label").textContent = hasExecuted ? "重新检测" : "开始检测";
        byId("run").disabled = running || !runId || !selected.size || Boolean(sessionError);
        byId("mask").disabled = running;
        byId("reprobe-ip").disabled = running || probing || !runId || Boolean(sessionError);
        byId("copy").disabled = running || ![...report.values()].some((result) => result.ok && result.text);
        byId("run-category").disabled = running || !runId || Boolean(sessionError);
    }

    function renderCategory(id) {
        const group = categories.find((entry) => entry.id === id);
        workspace.dataset.category = id;
        byId("category-title").textContent = group.title;
        byId("run-category-label").textContent = `测${group.name}`;
        for (const { root, item } of cards.values()) root.hidden = item.group !== id;
        const hasCards = group.modules.some(([moduleId]) => cards.has(moduleId));
        byId("empty").hidden = hasCards;
        byId("empty-message").textContent = sessionError || (runId ? `当前未勾选${group.name}项` : "请从 Loon 节点菜单启动");
        byId("empty-run").hidden = !runId || Boolean(sessionError);
        byId("empty-run-label").textContent = `检测${group.name}`;
    }

    function animateWorkspace(from, to, duration) {
        return workspace.animate([from, to], { duration, easing: "cubic-bezier(.22,1,.36,1)", fill: "both" });
    }

    async function showCategory(id, animate = false) {
        active = id;
        const position = categories.findIndex((group) => group.id === id);
        byId("tabs").style.setProperty("--tab-index", position);
        for (const [tabId, entry] of tabs) entry.button.setAttribute("aria-pressed", tabId === id ? "true" : "false");
        const style = getComputedStyle(workspace);
        const start = { opacity: Number(style.opacity), transform: style.transform === "none" ? "translateX(0)" : style.transform };
        if (categoryAnimation) categoryAnimation.cancel();
        if (!animate || motion.matches || typeof workspace.animate !== "function") {
            workspace.inert = false;
            renderCategory(id);
            return;
        }
        const previous = categories.findIndex((group) => group.id === workspace.dataset.category);
        const direction = Math.sign(position - previous);
        const resting = { opacity: 1, transform: "translateX(0)" };
        if (direction) {
            workspace.inert = true;
            const exit = categoryAnimation = animateWorkspace(
                start,
                { opacity: 0, transform: `translateX(${-direction * 12}px)` },
                145
            );
            try { await exit.finished; } catch (_) { return; }
            if (categoryAnimation !== exit) return;
            scroller.scrollTop = Math.min(scroller.scrollTop, byId("hero").offsetHeight);
            renderCategory(id);
            exit.cancel();
        }
        workspace.inert = false;
        const enter = categoryAnimation = animateWorkspace(
            direction ? { opacity: 0, transform: `translateX(${direction * 16}px)` } : start,
            resting,
            290
        );
        try { await enter.finished; } catch (_) { return; }
        enter.cancel();
    }

    byId("run").onclick = () => run(true);
    const runCurrentCategory = () => {
        selected = new Set(categories.find((group) => group.id === active).modules.map(([id]) => id));
        updateSelection();
        run(true);
    };
    byId("run-category").onclick = runCurrentCategory;
    byId("empty-run").onclick = runCurrentCategory;

    function renderIdentity(info) {
        const masked = byId("mask").checked;
        const rawIp = info && info.ip ? String(info.ip) : "";
        const shownIp = masked ? maskIpLocal(rawIp) : rawIp;
        const addrEl = byId("address");
        addrEl.textContent = shownIp || (probing ? "探测出口 IP…" : "未定位");
        byId("ip-pill").dataset.masked = masked && rawIp ? "true" : "false";
        byId("network-name").textContent = info ? [info.asn, info.org].filter(Boolean).join(" · ") : "";
        byId("location").textContent = (info && info.location) || (probing ? "定位中" : runId ? "等待出口定位" : "请从 Loon 启动");
        const located = Boolean(
            info && Number.isFinite(info.latitude) && Number.isFinite(info.longitude)
            && Math.abs(info.latitude) <= 90 && Math.abs(info.longitude) <= 180
        );
        byId("location-focus").disabled = !located;
        byId("location-focus").dataset.located = located ? "true" : "false";
    }

    byId("mask").onchange = () => {
        savePref("ipq_mask", byId("mask").checked ? "1" : "0");
        if (hasExecuted && lastRun.length && !sessionError) {
            run(false, lastRun);
        } else {
            renderIdentity(currentSummary || currentPreview);
        }
    };

    byId("copy").onclick = async () => {
        const text = modules.map(({ id }) => report.get(id)).filter((result) => result && result.ok && result.text).map((result) => result.text).join("\n\n");
        let copied = false;
        try {
            if (navigator.clipboard && window.isSecureContext) {
                await navigator.clipboard.writeText(text);
                copied = true;
            } else {
                const field = element("textarea", "copy-buffer");
                field.value = text;
                document.body.append(field);
                field.select();
                try { copied = document.execCommand("copy"); }
                finally { field.remove(); byId("copy").focus(); }
            }
        } catch (_) { /* On-page button reports outcome. */ }
        const label = byId("copy-label");
        byId("copy").dataset.copied = copied ? "true" : "false";
        label.textContent = copied ? "已复制" : "复制失败";
        clearTimeout(copyTimer);
        copyTimer = setTimeout(() => {
            label.textContent = "复制报告";
            byId("copy").removeAttribute("data-copied");
        }, 2200);
    };

    function setScoreRing(quality, hasScore) {
        const ring = byId("ring");
        const progress = byId("ring-progress");
        const score = byId("quality");
        const spectrum = [
            [0, [174, 49, 72]],
            [48, [204, 75, 87]],
            [58, [187, 113, 19]],
            [68, [159, 124, 32]],
            [72, [41, 143, 84]],
            [85, [31, 148, 97]],
            [100, [19, 124, 92]],
        ];
        const spectrumColor = (value) => {
            const point = Math.max(0, Math.min(100, value));
            const upper = spectrum.findIndex(([position]) => position >= point);
            if (upper <= 0) return `rgb(${spectrum[0][1].join(",")})`;
            const [from, start] = spectrum[upper - 1];
            const [to, end] = spectrum[upper];
            const mix = (point - from) / (to - from);
            const rgb = start.map((channel, index) => Math.round(channel + (end[index] - channel) * mix));
            return `rgb(${rgb.join(",")})`;
        };
        cancelAnimationFrame(ringFrame);
        ring.setAttribute("aria-label", hasScore ? `质量分数 ${quality}` : "待检测");
        const renderScore = (value, showNumber) => {
            shownQuality = value;
            ring.style.setProperty("--score-color", showNumber ? spectrumColor(value) : "var(--quiet)");
            progress.style.strokeDashoffset = String(100 - value);
            progress.style.opacity = value > 0.2 ? "1" : "0";
            const text = showNumber ? String(Math.round(value)) : "—";
            if (score.textContent !== text) score.textContent = text;
        };
        const from = shownQuality;
        if (from === quality || motion.matches) {
            renderScore(quality, hasScore);
            return;
        }
        const start = performance.now();
        const duration = quality < from ? 460 : 980;
        const draw = (now) => {
            const t = motion.matches ? 1 : Math.min(1, Math.max(0, (now - start) / duration));
            const eased = t * t * (3 - 2 * t);
            renderScore(from + (quality - from) * eased, hasScore || t < 1);
            if (t < 1) ringFrame = requestAnimationFrame(draw);
        };
        renderScore(from, hasScore || from > 0);
        ringFrame = requestAnimationFrame(draw);
    }

    function updateSummary(response) {
        if (response && response.node) byId("node").textContent = response.node;
        const summary = response && response.summary;
        if (response && !summary) return;
        currentSummary = summary || null;
        if (summary) {
            setGlobeLocation(summary);
            renderIdentity(summary);
        }
        const hasScore = summary && Number.isFinite(summary.purityScore);
        const quality = hasScore ? Math.max(0, Math.min(100, summary.purityScore)) : 0;
        const tone = hasScore ? ({ S: "good", A: "good", B: "fair", C: "poor", D: "poor" }[summary.grade] || "neutral") : "neutral";
        byId("hero").dataset.tone = tone;
        byId("hero").toggleAttribute("data-scored", Boolean(hasScore));
        byId("grade").textContent = hasScore ? `${summary.grade} 级 · ${summary.level}` : "待检测";
        byId("risk").textContent = hasScore ? `${summary.riskScore}` : "—";
        byId("risk-meter").style.setProperty("--meter", hasScore ? `${Math.min(100, Math.max(0, summary.riskScore))}%` : "0%");
        const confLevel = summary && summary.confidence === "high" ? 3 : summary && summary.confidence === "medium" ? 2 : summary && summary.confidence === "low" ? 1 : 0;
        byId("confidence").textContent = (summary && summary.confidenceLabel) || "—";
        byId("conf-bars").dataset.level = String(confLevel);
        const srcOk = summary && Number.isFinite(summary.sourcesOk) ? summary.sourcesOk : 0;
        const srcTotal = summary && Number.isFinite(summary.sourcesTotal) && summary.sourcesTotal > 0 ? summary.sourcesTotal : 13;
        byId("coverage").textContent = hasScore ? `${srcOk}/${srcTotal}` : "—";
        byId("source-meter").style.setProperty("--meter", hasScore ? `${Math.min(100, Math.round((srcOk / srcTotal) * 100))}%` : "0%");
        setScoreRing(quality, hasScore);
    }

    function createCard(item) {
        const root = element("article", "result-card");
        const head = element("header", "result-head");
        const timing = element("span", "result-time", "检测中");
        const body = element("div", "result-body");
        body.append(element("div", "skeleton"));
        head.append(element("h3", "", item.name), timing);
        root.append(head, body);
        cards.set(item.id, { root, timing, body, item });
        byId("cards").append(root);
    }

    async function fetchApi(endpoint, params) {
        const abort = new AbortController();
        const timer = setTimeout(() => abort.abort(), 22000);
        try {
            const res = await fetch(`/ipquality/api/${endpoint}?${params}`, { cache: "no-store", signal: abort.signal });
            const data = await res.json().catch(() => ({ ok: false, error: `接口返回异常（HTTP ${res.status}）` }));
            if (res.status === 409 || res.status === 410) sessionError = data.error || "会话已失效";
            return data;
        } catch (err) {
            return { ok: false, error: err && err.name === "AbortError" ? "检测超时" : "无法连接检测服务" };
        } finally {
            clearTimeout(timer);
        }
    }

    async function probeIp() {
        if (!runId || probing || running) return;
        probing = true;
        byId("status").dataset.state = "running";
        byId("status").textContent = "定位中";
        byId("reprobe-ip").classList.add("spinning");
        renderIdentity(currentPreview);
        updateSelection();
        const params = new URLSearchParams({ run: runId });
        const res = await fetchApi("ip", params);
        probing = false;
        byId("reprobe-ip").classList.remove("spinning");
        if (res && res.ok && res.preview) {
            if (res.node) byId("node").textContent = res.node;
            currentPreview = res.preview;
            renderIdentity(currentPreview);
            setGlobeLocation(currentPreview);
            byId("status").dataset.state = "ready";
            byId("status").textContent = "已定位";
        } else {
            byId("status").dataset.state = "failed";
            byId("status").textContent = sessionError ? "会话失效" : "定位失败";
            renderIdentity(null);
            if (res && res.error) byId("location").textContent = res.error;
        }
        updateSelection();
    }

    async function fetchModule(id, fresh, mask) {
        const params = new URLSearchParams({ run: runId });
        if (fresh) params.set("fresh", "1");
        if (mask) params.set("mask", "1");
        return fetchApi(id, params);
    }

    function sanitize(markup) {
        const allowed = new Set(["A", "B", "BR", "CODE", "DIV", "EM", "P", "SPAN", "STRONG", "TABLE", "TBODY", "TD", "TH", "THEAD", "TR"]);
        const parsed = new DOMParser().parseFromString(String(markup || ""), "text/html");
        const fragment = document.createDocumentFragment();
        const copy = (source, target) => {
            for (const child of source.childNodes) {
                if (child.nodeType === 3) { target.append(child.textContent); continue; }
                if (child.nodeType !== 1) continue;
                const tag = child.tagName;
                if (tag === "SCRIPT" || tag === "STYLE") continue;
                if (!allowed.has(tag)) { copy(child, target); continue; }
                const clean = document.createElement(tag.toLowerCase());
                for (const attr of ["class", "colspan", "rowspan"]) {
                    if (child.hasAttribute(attr)) clean.setAttribute(attr, child.getAttribute(attr));
                }
                if (child.hasAttribute("style")) {
                    const st = child.getAttribute("style").trim();
                    if (/^width\s*:\s*\d+(?:\.\d+)?%\s*;?$/i.test(st)) {
                        clean.setAttribute("style", st);
                    }
                }
                if (tag === "A") {
                    const href = child.getAttribute("href") || "";
                    if (/^https?:\/\//i.test(href)) {
                        clean.setAttribute("href", href);
                        clean.setAttribute("target", "_blank");
                        clean.setAttribute("rel", "noopener noreferrer");
                    }
                }
                copy(child, clean);
                target.append(clean);
            }
        };
        copy(parsed.body, fragment);
        return fragment;
    }

    function fillCard(id, response) {
        report.set(id, response);
        const card = cards.get(id);
        if (!card) return;
        card.timing.textContent = response.ok ? `${response.durationMs || 0} ms` : "失败";
        card.timing.dataset.ok = response.ok ? "true" : "false";
        const outgoing = card.body.querySelector(".skeleton");
        if (outgoing && !motion.matches && typeof outgoing.animate === "function") {
            outgoing.classList.add("skeleton-exit");
            outgoing.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 150, easing: "ease-out", fill: "forwards" })
                .onfinish = () => outgoing.remove();
        } else if (outgoing) {
            outgoing.remove();
        }
        const content = element("div", "result-content");
        if (response.ok) {
            const stabSeries = Array.isArray(response.samples) ? response.samples
                : Array.isArray(response.rows) ? response.rows : null;
            const chart = id === "speed" && response.metrics ? renderSpeedChart(response.metrics)
                : id === "stability" && stabSeries ? renderStabilityChart(stabSeries) : null;
            if (chart) content.append(chart);
            const detail = element("div", "result-detail");
            detail.append(sanitize(response.html || ""));
            content.append(detail);
        } else {
            content.append(element("p", "error", response.error || "检测失败"));
        }
        card.body.append(content);
        card.body.classList.add("has-result");
        const targets = [card.body, ...card.body.querySelectorAll(".chart, .latency-chart, .ipq-bar, .ipq-score-bar")];
        if (resultsObserver && !motion.matches) targets.forEach((target) => resultsObserver.observe(target));
        else targets.forEach((target) => reveal(target));
        if (response.summary && !currentSummary) updateSummary(response);
        else if (!currentSummary && response.node) byId("node").textContent = response.node;
        updateTabBadges();
    }

    async function run(fresh, ids = [...selected]) {
        if (running || !runId || !ids.length || sessionError) return;
        sheetCtrl.ensureVisible();
        hasExecuted = true;
        lastRun = ids.slice();
        setDisclosure("launcher", false);
        setDisclosure("modules", false);
        byId("launcher-toggle").hidden = false;
        byId("launcher-toggle").setAttribute("aria-pressed", "false");
        byId("results-stage").hidden = false;
        byId("progress").hidden = false;

        const list = modules.filter((item) => ids.includes(item.id));
        const masked = byId("mask").checked;
        running = true;
        updateSelection();
        if (report.size && !masked && !motion.matches && typeof workspace.animate === "function") {
            if (categoryAnimation) categoryAnimation.cancel();
            const exit = categoryAnimation = animateWorkspace(
                { opacity: 1, transform: "translateY(0)" },
                { opacity: 0, transform: "translateY(5px)" },
                140
            );
            try { await exit.finished; } catch (_) { /* Category switch may cancel. */ }
            exit.cancel();
        }
        report.clear();
        if (resultsObserver) resultsObserver.disconnect();
        cards.clear();
        paintChart = null;
        byId("cards").replaceChildren();
        updateSummary(null);
        if (currentPreview) renderIdentity(currentPreview);
        list.forEach(createCard);
        updateTabBadges();
        showCategory(list.some((item) => item.group === active) ? active : list[0].group);
        byId("status").dataset.state = "running";
        byId("status").textContent = "检测中";
        byId("progress").setAttribute("data-running", "");

        const reportProgress = () => {
            const frac = report.size / list.length;
            byId("progress").style.setProperty("--fraction", frac);
            byId("progress").setAttribute("aria-valuenow", Math.round(100 * frac));
        };
        reportProgress();
        const load = async (id, refresh) => {
            if (!id) return;
            const result = sessionError ? { ok: false, error: sessionError } : await fetchModule(id, refresh, masked);
            fillCard(id, result);
            reportProgress();
        };
        const chosenCore = core.filter((id) => ids.includes(id));
        const media = ids.includes("media") ? "media" : ids.includes("regions") ? "regions" : "";

        try {
            await Promise.all([
                load(chosenCore[0], fresh),
                load(media, fresh),
                ...["speed", "stability"].filter((id) => ids.includes(id)).map((id) => load(id, fresh)),
            ]);
            await Promise.all([
                ...chosenCore.slice(1).map((id) => load(id, false)),
                load(media === "media" && ids.includes("regions") ? "regions" : "", false),
                ...["bgp", "ping", "inbound", "mtr"].filter((id) => ids.includes(id)).map((id) => load(id, fresh)),
            ]);
        } finally {
            running = false;
            const completed = [...report.values()].filter((result) => result.ok).length;
            byId("status").dataset.state = completed ? "complete" : "failed";
            byId("progress").removeAttribute("data-running");
            byId("status").textContent = sessionError ? "会话失效" : completed === list.length ? "已完成" : completed ? "部分完成" : "未完成";
            updateSelection();
            if (sessionError) byId("empty-message").textContent = sessionError;
            if (completed > 0 && !sessionError) {
                setTimeout(() => {
                    if (!running) sheetCtrl.setPosition(0, true);
                }, 260);
            }
        }
    }

    function renderSpeedChart(metrics) {
        const values = [["下载", metrics.downloadMbps], ["上传", metrics.uploadMbps]];
        const available = values.map(([, value]) => value).filter((value) => Number.isFinite(value) && value >= 0);
        if (!available.length) return null;
        const chart = element("figure", "chart");
        chart.append(element("figcaption", "chart-title", "上下行吞吐"));
        const max = Math.max(1, ...available);
        const magnitude = 10 ** Math.floor(Math.log10(max));
        const scale = [1, 2, 5, 10].find((step) => step * magnitude >= max) * magnitude;
        const bars = element("div", "throughput");
        for (const [label, value] of values) {
            const valid = Number.isFinite(value) && value >= 0;
            const column = element("div", "throughput-column");
            const track = element("div", "throughput-track");
            const fill = element("div", "throughput-fill");
            fill.style.setProperty("--ratio", valid ? value / scale : 0);
            track.append(fill);
            column.append(element("strong", "", valid ? value.toFixed(1) + " Mbps" : "未测得"), track, element("span", "", label));
            bars.append(column);
        }
        const axis = element("div", "throughput-axis");
        axis.setAttribute("aria-hidden", "true");
        axis.append(...[scale, scale / 2, 0].map((value) => element("span", "", value)));
        const plot = element("div", "throughput-plot");
        plot.append(axis, bars);
        chart.append(plot);
        return chart;
    }

    function renderStabilityChart(rows) {
        const chart = element("figure", "chart");
        chart.append(element("figcaption", "chart-title", "两轮 HTTPS 延迟"));
        const series = rows.filter((row) => Array.isArray(row.ms));
        const values = series.flatMap((row) => row.ms).filter((ms) => Number.isFinite(ms) && ms >= 0);
        if (!values.length) return null;
        const canvas = element("canvas", "latency-chart");
        canvas.setAttribute("aria-hidden", "true");
        const legend = element("ul", "chart-legend");
        const format = (value) => (Number.isFinite(value) ? value + " ms" : "无响应");
        series.forEach((row, index) => {
            const item = element("li", "series series-" + (index % 3));
            item.append(element("span", "series-name", row.name), element("span", "", row.ms.map(format).join(" → ")));
            legend.append(item);
        });
        chart.append(canvas, legend);
        let widthDrawn = 0;
        let targetDrawn = -1;
        let fractionDrawn = 0;
        let frame = 0;
        paintChart = () => {
            const width = canvas.clientWidth;
            const target = canvas.classList.contains("graph-in") ? 1 : 0;
            if (!canvas.isConnected || !width || (target === targetDrawn && width === widthDrawn && !motion.matches)) return;
            cancelAnimationFrame(frame);
            const from = fractionDrawn;
            widthDrawn = width;
            targetDrawn = target;
            const height = canvas.clientHeight;
            const pixelRatio = Math.min(2, window.devicePixelRatio || 1);
            canvas.width = width * pixelRatio;
            canvas.height = height * pixelRatio;
            const ctx = canvas.getContext("2d");
            if (!ctx) return;
            ctx.scale(pixelRatio, pixelRatio);
            const theme = getComputedStyle(canvas);
            const max = Math.max(50, Math.ceil(Math.max(...values) / 50) * 50);
            const left = 54;
            const right = width - 22;
            const top = 15;
            const bottom = height - 31;
            const xs = [left + (right - left) * 0.14, right - (right - left) * 0.14];
            const y = (value) => bottom - (value / max) * (bottom - top);
            const started = performance.now();
            const draw = (now) => {
                if (!canvas.isConnected) return;
                const elapsed = motion.matches || from === target ? 1 : Math.min(1, Math.max(0, (now - started) / (target ? 650 : 270)));
                const fraction = from + (target - from) * (1 - Math.pow(1 - elapsed, 3));
                fractionDrawn = fraction;
                ctx.clearRect(0, 0, width, height);
                ctx.font = "11px -apple-system,BlinkMacSystemFont,sans-serif";
                ctx.strokeStyle = theme.getPropertyValue("--line").trim() || "#e0e7f0";
                ctx.fillStyle = theme.getPropertyValue("--sub").trim() || "#526077";
                ctx.lineWidth = 1;
                for (const level of [0, max / 2, max]) {
                    const py = Math.round(y(level)) + 0.5;
                    ctx.beginPath();
                    ctx.moveTo(left, py);
                    ctx.lineTo(right, py);
                    ctx.stroke();
                    ctx.textAlign = "right";
                    ctx.textBaseline = "middle";
                    ctx.fillText(Math.round(level) + " ms", left - 8, py);
                }
                ctx.textAlign = "center";
                ctx.textBaseline = "top";
                ["首轮", "次轮"].forEach((label, i) => ctx.fillText(label, xs[i], bottom + 10));
                const colors = [0, 1, 2].map((i) => theme.getPropertyValue("--series-" + i).trim() || "#111827");
                series.forEach((row, index) => {
                    const color = colors[index % colors.length];
                    const [first, second] = row.ms;
                    const hasFirst = Number.isFinite(first) && first >= 0;
                    const hasSecond = Number.isFinite(second) && second >= 0;
                    ctx.strokeStyle = color;
                    ctx.fillStyle = color;
                    ctx.lineWidth = 2.4;
                    ctx.lineCap = "round";
                    if (hasFirst && hasSecond && fraction > 0.01) {
                        ctx.beginPath();
                        ctx.moveTo(xs[0], y(first));
                        ctx.lineTo(xs[0] + (xs[1] - xs[0]) * fraction, y(first) + (y(second) - y(first)) * fraction);
                        ctx.stroke();
                    }
                    for (const [i, value] of row.ms.entries()) {
                        if (!Number.isFinite(value) || value < 0) continue;
                        const dotScale = i === 0 ? Math.min(1, fraction * 2.5) : Math.max(0, Math.min(1, (fraction - 0.55) / 0.45));
                        if (dotScale <= 0.01) continue;
                        ctx.beginPath();
                        ctx.arc(xs[i], y(value), 4.2 * dotScale, 0, Math.PI * 2);
                        ctx.fill();
                    }
                });
                if (elapsed < 1) frame = requestAnimationFrame(draw);
            };
            draw(started);
        };
        requestAnimationFrame(() => paintChart && paintChart());
        return chart;
    }

    addEventListener("resize", () => { if (paintChart) paintChart(); });
    showCategory(active);
    updateSelection();
    setDisclosure("launcher", true);
    if (runId) probeIp();
    else renderIdentity(null);
}

function serveWorkbench() {
    const reqRun = queryParam($request && $request.url, "run");
    const storedSession = readStoredSession();
    const initialNode = storedSession && storedSession.id === reqRun && storedSession.node
        ? escapeHtmlText(storedSession.node)
        : "节点检测";

    const html = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="color-scheme" content="light">
<meta name="theme-color" content="#0d1118">
<title>节点检测</title>
<style>
:root {
    color-scheme:light;
    --bg:#f4f5f7; --surface:#ffffff; --panel:#f3f4f6; --ink:#111827; --sub:#5a6270; --line:#e4e7ec;
    --accent:#111827; --accent-soft:#eef0f4; --on-accent:#ffffff;
    --good:#1c8552; --warn:#a16207; --bad:#bf3146;
    --good-bg:#e8f6ee; --warn-bg:#fbf3dc; --bad-bg:#fdecef;
    --series-0:#1f2937; --series-1:#525e72; --series-2:#8b95a7;
    --footer:#f8f9fb; --gutter:clamp(14px,4.5vw,22px);
    --tab-track:#eef0f4; --quiet:#5c6472; --switch-off:#b7bec9; --switch-on:#111827;
    --ring-well:#e8ebf0; --ring-top:#ffffff; --ring-bottom:#f2f4f7; --ring-lip:#ffffff;
    --ring-shadow:#11182722; --digit-light:#ffffff; --digit-shadow:#11182738;
    --duration-quick:150ms; --duration-fast:240ms; --duration-slow:400ms;
    --ease-smooth-out:cubic-bezier(.22,1,.36,1);
    --expand-t:0;
}
* { box-sizing:border-box; }
[hidden] { display:none !important; }
html,body { margin:0; overflow:hidden; background:var(--bg); }
body { color:var(--ink); font:14px/1.45 -apple-system,BlinkMacSystemFont,"SF Pro Display","PingFang SC","Microsoft YaHei",sans-serif; -webkit-font-smoothing:antialiased; }
button,input,summary { font:inherit; -webkit-tap-highlight-color:transparent; }
button { cursor:pointer; touch-action:manipulation; }
button:disabled { cursor:default; opacity:.5; }
button:focus-visible,input:focus-visible,a:focus-visible { outline:2px solid #111827; outline-offset:2px; }
h1,h2,h3,p,figure,dl,dd,ul { margin:0; }

.page {
    position:relative; width:100%; height:100vh; height:100dvh; isolation:isolate; overflow:hidden;
    padding-top:env(safe-area-inset-top);
    background:
        radial-gradient(ellipse 72% 28% at 50% 17%,rgba(226,230,238,.28),transparent 100%),
        linear-gradient(180deg,#0c1018 0%,#1d2330 9%,#474f5e 19%,#939aa6 28%,#d5d8de 37%,#eff1f4 48%,#ffffff 64%);
}
.page::before {
    content:""; position:absolute; inset:0 0 auto; height:24%; pointer-events:none;
    background:
        radial-gradient(circle at 11% 18%,rgba(255,255,255,.72) 0 .55px,transparent 1.4px),
        radial-gradient(circle at 25% 8%,rgba(235,238,245,.55) 0 .45px,transparent 1.2px),
        radial-gradient(circle at 81% 15%,rgba(255,255,255,.78) 0 .68px,transparent 1.6px),
        radial-gradient(circle at 89% 31%,rgba(240,242,248,.58) 0 .45px,transparent 1.2px),
        radial-gradient(circle at 65% 11%,rgba(235,238,245,.5) 0 .45px,transparent 1.3px),
        radial-gradient(circle at 8% 54%,rgba(240,242,248,.42) 0 .45px,transparent 1.2px),
        radial-gradient(circle at 94% 58%,rgba(240,242,248,.42) 0 .4px,transparent 1.25px);
}

.scene {
    position:absolute; top:max(4px,env(safe-area-inset-top)); left:50%;
    transform:translate3d(-50%,calc(var(--expand-t) * -18px),0) scale(calc(1 - var(--expand-t) * .06));
    opacity:calc(1 - var(--expand-t) * .45);
    margin:0; width:min(100%,560px); height:min(44vh,420px); height:min(44dvh,420px);
    will-change:transform,opacity;
}
.earth { position:absolute; inset:0; }
.earth canvas { position:absolute; width:100%; height:100%; inset:0; }
.globe { touch-action:none; cursor:grab; }
.globe:active { cursor:grabbing; }

.sheet {
    position:absolute; z-index:2; top:0; left:50%; transform:translate3d(-50%,var(--sheet-y,30vh),0);
    width:min(calc(100% - 14px),580px); height:calc(100% - var(--sheet-y,30vh)); border-radius:30px 30px 0 0; overflow:hidden;
    display:flex; flex-direction:column;
    border:1px solid rgba(255,255,255,.88);
    background:linear-gradient(180deg,rgba(252,253,254,.96) 0,#ffffff 118px,#ffffff 100%);
    -webkit-backdrop-filter:blur(26px) saturate(1.12); backdrop-filter:blur(26px) saturate(1.12);
    box-shadow:
        inset 0 1px 0 #ffffff,
        0 0 0 1px rgba(17,24,39,.08),
        0 -4px 16px rgba(15,23,42,.12),
        0 -20px 48px -14px rgba(15,23,42,.34),
        0 20px 56px -12px rgba(15,23,42,.24);
}
.sheet-bar {
    position:relative; flex:none; display:flex; align-items:center; justify-content:center; height:42px; padding:0 var(--gutter);
}
.sheet-grab {
    position:absolute; inset:0; display:grid; place-items:center; width:100%; height:100%; padding:0; border:0;
    background:transparent; touch-action:none; cursor:grab;
}
.sheet-grab:active { cursor:grabbing; }
.grip { display:block; width:38px; height:4.5px; border-radius:99px; background:#cbd1db; transition:transform var(--duration-fast) var(--ease-smooth-out),background-color var(--duration-fast); }
.sheet-grab:active .grip { transform:scaleX(1.18); background:#9aa3b2; }
.sheet-action-btn {
    position:relative; z-index:2; margin-left:auto; display:inline-flex; align-items:center; gap:4px;
    height:26px; padding:0 9px; border-radius:99px; border:1px solid var(--line); background:rgba(255,255,255,.88);
    color:var(--sub); font-size:11px; font-weight:660;
    transition:transform var(--duration-quick) var(--ease-smooth-out),background-color var(--duration-fast),color var(--duration-fast);
}
.sheet-action-btn:active { transform:scale(.95); background:var(--accent-soft); color:var(--ink); }
.sheet-action-btn svg { width:12px; height:12px; transition:transform var(--duration-fast) var(--ease-smooth-out); }
.sheet[data-position=expanded] .sheet-action-btn { background:#111827; border-color:#111827; color:#ffffff; }
.sheet[data-position=expanded] .sheet-action-btn svg { transform:rotate(180deg); }

.sheet-scroll {
    flex:1 1 0; min-height:0; overflow-y:auto; overscroll-behavior:contain; padding:0 var(--gutter) 16px; scrollbar-width:none;
    scroll-padding-top:58px;
    transition:opacity var(--duration-fast) var(--ease-smooth-out);
}
.sheet-scroll::-webkit-scrollbar { display:none; }
.sheet[data-position=peek] .sheet-scroll { overflow:hidden; }
.sheet[data-position=peek] .sheet-scroll,.sheet[data-position=peek] .sheet-options { opacity:0; pointer-events:none; }
.sheet[data-position=peek] .sheet-options { transform:translateY(8px); }

.hero { padding:2px 0 12px; --signal:var(--ink); }
.hero[data-tone=good] { --signal:var(--good); }
.hero[data-tone=fair] { --signal:var(--warn); }
.hero[data-tone=poor] { --signal:var(--bad); }

.identity { display:flex; align-items:flex-start; justify-content:space-between; gap:10px; margin-bottom:12px; }
.identity-left { min-width:0; flex:1 1 auto; }
.identity-actions { flex:none; display:flex; flex-direction:column; align-items:flex-end; }
.cache-link {
    display:inline-flex; align-items:center; min-height:44px; gap:4px; color:var(--sub);
    font-size:12px; font-weight:640; text-decoration:none;
    transition:color var(--duration-fast),transform var(--duration-quick) var(--ease-smooth-out);
}
.cache-link:hover,.cache-link:focus-visible { color:var(--ink); }
.cache-link:active { transform:scale(.96); }
.identity h1 { font-size:clamp(18px,5.2vw,22px); line-height:1.22; letter-spacing:-.025em; font-weight:780; overflow-wrap:anywhere; }
.identity-row { display:flex; flex-wrap:wrap; align-items:center; gap:6px; margin-top:6px; }
.ip-pill {
    display:inline-flex; align-items:center; gap:5px; max-width:100%; height:26px; padding:0 4px 0 9px;
    border-radius:8px; border:1px solid var(--line); background:var(--panel);
}
.address { font:650 12px/1 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace; color:var(--ink); letter-spacing:-.01em; transition:filter var(--duration-fast); }
.ip-pill[data-masked=true] .address { letter-spacing:.02em; color:var(--sub); }
.icon-btn {
    display:inline-grid; place-items:center; width:20px; height:20px; padding:0; border:0; border-radius:6px;
    background:transparent; color:var(--sub); transition:transform var(--duration-quick) var(--ease-smooth-out),background-color var(--duration-fast),color var(--duration-fast);
}
.icon-btn:hover { background:rgba(17,24,39,.06); color:var(--ink); }
.icon-btn:active:not(:disabled) { transform:scale(.88); }
.icon-btn svg { width:12px; height:12px; }
.icon-btn.spinning svg { animation:spin .8s linear infinite; }
@keyframes spin { to { transform:rotate(360deg); } }

.location {
    max-width:100%; display:inline-flex; align-items:center; gap:5px; height:26px;
    padding:0 9px; border:1px solid var(--line); border-radius:8px; background:#ffffff;
    color:var(--sub); font-size:11px; font-weight:640; overflow:hidden;
    transition:transform var(--duration-fast) var(--ease-smooth-out),background-color var(--duration-fast),border-color var(--duration-fast);
}
.location:active:not(:disabled) { transform:scale(.96); background:var(--accent-soft); }
.location::before { content:""; flex:none; width:6px; height:6px; border-radius:50%; background:#9aa3b2; transition:background-color var(--duration-fast),box-shadow var(--duration-fast); }
.location[data-located=true]::before { background:#111827; box-shadow:0 0 0 3px rgba(17,24,39,.12); }
.location:disabled { opacity:1; }
.location span { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.network-name { display:block; margin-top:4px; color:var(--sub); font-size:11px; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }

.status {
    flex:none; display:inline-flex; align-items:center; gap:5px; height:25px; padding:0 9px; border-radius:99px;
    font-size:11px; font-weight:680; background:var(--panel); color:var(--sub); border:1px solid var(--line);
    transition:background-color var(--duration-fast),color var(--duration-fast),border-color var(--duration-fast);
}
.status::before { content:""; width:6px; height:6px; border-radius:50%; background:currentColor; }
.status[data-state=running] { background:#eef0f4; color:#111827; border-color:#d4d8e0; }
.status[data-state=running]::before { animation:pulseDot 1.1s ease-in-out infinite; }
.status[data-state=ready] { background:#eef0f4; color:#111827; border-color:#d4d8e0; }
.status[data-state=complete] { background:var(--good-bg); color:var(--good); border-color:transparent; }
.status[data-state=failed] { background:var(--bad-bg); color:var(--bad); border-color:transparent; }
@keyframes pulseDot { 0%,100% { opacity:.3; transform:scale(.85); } 50% { opacity:1; transform:scale(1.15); } }

.hero-main {
    display:grid; grid-template-columns:clamp(108px,30vw,128px) minmax(0,1fr); align-items:center; gap:14px;
    padding:12px; border-radius:18px; border:1px solid var(--line); background:linear-gradient(160deg,#fbfcfd,#f5f6f8);
}
.ring {
    position:relative; display:grid; place-items:center; width:100%; aspect-ratio:1; border-radius:50%;
    --score-color:var(--quiet);
    background:radial-gradient(circle at 30% 20%,#ffffff,var(--ring-well));
    box-shadow:inset 0 2px 6px var(--ring-shadow),0 6px 16px -6px rgba(17,24,39,.18);
}
.ring::after {
    content:""; position:absolute; inset:19px; border-radius:50%;
    background:radial-gradient(ellipse at 35% 18%,var(--ring-top),var(--ring-bottom));
    box-shadow:0 2px 5px var(--ring-shadow),inset 0 1px 1px var(--ring-lip);
    z-index:2;
}
.ring-arc { position:absolute; inset:4px; z-index:1; width:calc(100% - 8px); height:calc(100% - 8px); overflow:visible; }
.ring-arc circle { fill:none; stroke-width:15; }
.ring-arc .ring-track { stroke:rgba(17,24,39,.05); }
.ring-arc .ring-progress {
    stroke:var(--score-color); stroke-dasharray:100; stroke-dashoffset:100;
    opacity:0; stroke-linecap:butt; transform:rotate(-90deg); transform-origin:50% 50%;
    filter:drop-shadow(0 2px 3px var(--ring-shadow));
}
.ring-readout { position:relative; z-index:3; text-align:center; line-height:1; }
.ring-value {
    display:block; font-size:clamp(30px,9vw,40px); font-weight:820; letter-spacing:-.055em; color:var(--score-color); font-variant-numeric:tabular-nums;
    text-shadow:0 -1px var(--digit-light),0 1px var(--digit-shadow),0 3px 6px var(--digit-shadow);
}

.hero-stats { display:grid; gap:7px; min-width:0; }
.stat-row { display:grid; gap:3px; }
.stat-top { display:flex; align-items:center; justify-content:space-between; gap:6px; }
.stat-label { display:inline-flex; align-items:center; gap:5px; color:var(--sub); font-size:11px; font-weight:600; }
.stat-label svg { width:12px; height:12px; opacity:.75; flex:none; }
.stat-val { font-size:12px; font-weight:760; color:var(--ink); font-variant-numeric:tabular-nums; }
.stat-val.grade { color:var(--signal); }
.mini-track { height:4px; border-radius:99px; background:#e2e6ed; overflow:hidden; }
.mini-fill {
    height:100%; width:100%; border-radius:99px; background:#111827; transform-origin:left;
    transform:scaleX(0); transition:transform 620ms var(--ease-smooth-out),background-color var(--duration-fast);
}
.hero[data-scored] .mini-fill { transform:scaleX(1); width:var(--meter,0%); }
.mini-fill.risk { background:#6b7280; }
.hero[data-tone=poor] .mini-fill.risk { background:var(--bad); }
.hero[data-tone=fair] .mini-fill.risk { background:var(--warn); }
.hero[data-tone=good] .mini-fill.risk { background:var(--good); }
.conf-bars { display:inline-flex; align-items:flex-end; gap:2.5px; height:11px; margin-right:4px; vertical-align:-1px; }
.conf-bars i { width:3px; border-radius:2px; background:#d5dae2; transition:background-color var(--duration-fast),transform var(--duration-fast) var(--ease-smooth-out); }
.conf-bars i:nth-child(1) { height:4px; }
.conf-bars i:nth-child(2) { height:7.5px; }
.conf-bars i:nth-child(3) { height:11px; }
.conf-bars[data-level="1"] i:nth-child(1),
.conf-bars[data-level="2"] i:nth-child(1),
.conf-bars[data-level="2"] i:nth-child(2),
.conf-bars[data-level="3"] i { background:#111827; }

.disclosure-panel { display:grid; grid-template-rows:0fr; transition:grid-template-rows var(--duration-slow) var(--ease-smooth-out); }
.disclosure-content {
    min-height:0; overflow:hidden; opacity:0; transform:translateY(-6px);
    transition:opacity var(--duration-fast),transform var(--duration-slow) var(--ease-smooth-out);
}
[data-open=true]>.disclosure-panel { grid-template-rows:1fr; }
[data-open=true]>.disclosure-panel>.disclosure-content { opacity:1; transform:none; }

.launcher-card { padding:2px 0 12px; }
.presets { display:grid; grid-template-columns:repeat(3,minmax(0,1fr)); gap:8px; margin-bottom:10px; }
.preset {
    position:relative; display:flex; flex-direction:column; align-items:flex-start; gap:6px; width:100%;
    padding:10px; border:1px solid var(--line); border-radius:14px; background:#ffffff; color:var(--ink); text-align:left;
    transition:transform var(--duration-quick) var(--ease-smooth-out),border-color var(--duration-fast),background-color var(--duration-fast),box-shadow var(--duration-fast);
}
.preset:active:not(:disabled) { transform:scale(.965); }
.preset-top { display:flex; align-items:center; justify-content:space-between; width:100%; }
.preset-icon {
    display:grid; place-items:center; width:26px; height:26px; border-radius:8px; background:var(--panel); color:var(--ink);
    transition:background-color var(--duration-fast),color var(--duration-fast);
}
.preset-icon svg { width:14px; height:14px; }
.preset-count { font-size:10px; font-weight:700; color:var(--sub); padding:2px 6px; border-radius:99px; background:var(--panel); }
.preset strong { font-size:13px; font-weight:720; letter-spacing:-.01em; }
.preset[aria-pressed=true] { border-color:#111827; background:#111827; color:#ffffff; box-shadow:0 8px 18px -10px rgba(17,24,39,.55); }
.preset[aria-pressed=true] .preset-icon { background:rgba(255,255,255,.15); color:#ffffff; }
.preset[aria-pressed=true] .preset-count { background:rgba(255,255,255,.16); color:#ffffff; }

.modules { border:1px solid var(--line); border-radius:14px; background:var(--panel); margin-bottom:10px; padding:0 11px; }
.disclosure-toggle {
    display:flex; align-items:center; gap:7px; width:100%; min-height:38px; padding:0;
    border:0; background:none; color:var(--ink); font-weight:660; text-align:left; font-size:12px;
}
.disclosure-toggle svg.chev { width:13px; height:13px; color:var(--sub); transition:transform var(--duration-fast) var(--ease-smooth-out); }
[data-open=true]>.disclosure-toggle svg.chev { transform:rotate(180deg); }
.modules-count { margin-left:auto; color:var(--sub); font-weight:650; font-size:11px; font-variant-numeric:tabular-nums; }
.choices { display:grid; gap:8px; padding:2px 0 11px; }
.chip-group { display:grid; gap:5px; }
.chip-group-label { font-size:10.5px; font-weight:700; color:var(--sub); letter-spacing:.02em; }
.chip-tray { display:flex; flex-wrap:wrap; gap:6px; }
.mod-chip {
    display:inline-flex; align-items:center; gap:5px; height:29px; padding:0 10px; border-radius:99px;
    border:1px solid var(--line); background:#ffffff; color:var(--sub); font-size:11.5px; font-weight:640;
    transition:transform var(--duration-quick) var(--ease-smooth-out),background-color var(--duration-fast),color var(--duration-fast),border-color var(--duration-fast);
}
.mod-chip:active:not(:disabled) { transform:scale(.94); }
.chip-dot { width:5.5px; height:5.5px; border-radius:50%; background:#cbd1db; transition:background-color var(--duration-fast),transform var(--duration-fast); }
.mod-chip[aria-pressed=true] { background:#111827; border-color:#111827; color:#ffffff; }
.mod-chip[aria-pressed=true] .chip-dot { background:#34d399; transform:scale(1.1); }

.run-cta {
    display:flex; align-items:center; justify-content:center; gap:8px; width:100%; height:46px; border:0; border-radius:14px;
    background:#111827; color:#ffffff; font-size:14px; font-weight:720; letter-spacing:-.01em;
    box-shadow:0 10px 22px -10px rgba(17,24,39,.65);
    transition:transform var(--duration-quick) var(--ease-smooth-out),opacity var(--duration-quick),box-shadow var(--duration-fast);
}
.run-cta:active:not(:disabled) { transform:scale(.975); box-shadow:0 4px 12px -6px rgba(17,24,39,.5); }
.run-cta svg { width:15px; height:15px; }
.run-pill {
    font-size:11px; font-weight:700; padding:2px 8px; border-radius:99px; background:rgba(255,255,255,.16); color:#ffffff;
    font-variant-numeric:tabular-nums;
}

.progress-track { height:2.5px; margin-bottom:8px; background:var(--line); border-radius:99px; overflow:hidden; opacity:0; transition:opacity var(--duration-slow); }
.progress-track[data-running] { opacity:1; }
.progress-track::after { content:""; display:block; background:#111827; width:100%; height:100%; transform-origin:left; transform:scaleX(var(--fraction,0)); transition:transform var(--duration-fast) var(--ease-smooth-out); }

.tabs-bar {
    position:sticky; top:0; z-index:4;
    margin:0 calc(var(--gutter) * -1) 8px;
    padding:2px var(--gutter) 9px;
    background:linear-gradient(180deg,#ffffff 84%,rgba(255,255,255,0));
}
.tabs {
    position:relative; display:grid; grid-template-columns:repeat(4,minmax(0,1fr)); gap:3px; padding:3px;
    border:1px solid var(--line); border-radius:14px; background:var(--tab-track);
    box-shadow:inset 0 1px 2px rgba(17,24,39,.05),0 2px 8px rgba(17,24,39,.04);
}
.tabs::before {
    content:""; position:absolute; inset:3px auto 3px 3px; width:calc(25% - 3.75px); pointer-events:none;
    transform:translateX(calc(var(--tab-index,0) * (100% + 3px))); border-radius:10.5px;
    background:#ffffff; box-shadow:0 2px 6px rgba(17,24,39,.11),0 0 0 1px rgba(17,24,39,.04);
    transition:transform var(--duration-slow) var(--ease-smooth-out);
}
.tab {
    position:relative; display:flex; align-items:center; justify-content:center; gap:4px; min-height:38px; padding:0 4px;
    border:0; border-radius:9px; color:var(--sub); background:transparent; font-size:12px; font-weight:700;
    transition:color var(--duration-fast),transform var(--duration-quick) var(--ease-smooth-out);
}
.tab:active { transform:scale(.95); }
.tab[aria-pressed=true] { color:#111827; }
.tab-icon { display:inline-grid; place-items:center; width:14px; height:14px; flex:none; }
.tab-icon svg { width:14px; height:14px; }
.tab-badge {
    font-size:9.5px; font-weight:750; padding:1px 4.5px; border-radius:99px; background:rgba(17,24,39,.07); color:var(--sub);
    font-variant-numeric:tabular-nums;
}
.tab-badge[data-done=true] { background:var(--good-bg); color:var(--good); }

.workspace { min-width:0; }
.category-head { display:flex; justify-content:space-between; align-items:center; gap:8px; margin:2px 0 10px; }
.category-head h2 { font-size:15px; font-weight:760; letter-spacing:-.02em; }
.mini-action {
    display:inline-flex; align-items:center; gap:5px; height:30px; padding:0 10px; border-radius:9px;
    border:1px solid var(--line); background:var(--panel); color:var(--ink); font-size:11.5px; font-weight:680;
    transition:transform var(--duration-quick) var(--ease-smooth-out),background-color var(--duration-fast);
}
.mini-action:active:not(:disabled) { transform:scale(.95); background:var(--accent-soft); }
.mini-action svg { width:12px; height:12px; }

.empty,.result-card { min-width:0; background:#ffffff; border:1px solid var(--line); border-radius:15px; }
.empty { display:flex; align-items:center; justify-content:space-between; gap:10px; padding:14px; color:var(--sub); font-size:13px; }
.cards { display:grid; gap:10px; }
.result-card { padding:13px; box-shadow:0 3px 10px rgba(17,24,39,.04); }
.result-head { display:flex; justify-content:space-between; align-items:center; gap:8px; margin-bottom:10px; }
.result-head h3 { font-size:13.5px; font-weight:740; line-height:1.3; }
.result-time {
    color:var(--sub); font-size:10px; font-weight:660; padding:2px 6px; border-radius:99px; background:var(--panel);
    font-variant-numeric:tabular-nums; flex:none;
}
.result-time[data-ok=false] { background:var(--bad-bg); color:var(--bad); }
.result-body { position:relative; min-width:0; overflow-wrap:anywhere; }
.result-detail { min-width:0; overflow-x:auto; }
.skeleton { height:56px; border-radius:10px; background:var(--panel); animation:breathe .95s ease-in-out infinite alternate; }
.skeleton-exit { position:absolute; inset:0 0 auto; pointer-events:none; animation:none; }
.result-body.has-result { opacity:0; transform:translateY(8px); transition:opacity 360ms var(--ease-smooth-out),transform 400ms var(--ease-smooth-out); }
.result-body.has-result.result-in { opacity:1; transform:none; }
@keyframes breathe { from { opacity:.46; } to { opacity:1; } }

.chart { background:linear-gradient(160deg,var(--panel),#ffffff); border-radius:13px; border:1px solid var(--line); padding:12px; margin-bottom:10px; }
.chart-title { font-size:13px; font-weight:760; margin-bottom:4px; }
.throughput-plot { display:grid; grid-template-columns:34px 1fr; gap:7px; }
.throughput-axis { display:flex; flex-direction:column; justify-content:space-between; height:104px; margin-top:29px; color:var(--sub); font-size:10.5px; text-align:right; }
.throughput { display:grid; grid-template-columns:1fr 1fr; gap:13px; text-align:center; padding-top:6px; }
.throughput-column { display:grid; justify-items:center; gap:4px; min-width:0; }
.throughput-column strong { font-size:13px; font-variant-numeric:tabular-nums; }
.throughput-column span { color:var(--sub); font-size:11.5px; }
.throughput-track { width:100%; height:104px; display:flex; justify-content:center; align-items:end; border-bottom:1px solid var(--line); background:linear-gradient(transparent calc(50% - .5px),var(--line) 50%,transparent calc(50% + .5px)); }
.throughput-fill {
    width:min(44%,54px); height:100%; border-radius:6px 6px 0 0; background:linear-gradient(180deg,#111827,#4b5563);
    transform:scaleY(0); transform-origin:bottom;
    transition:transform 320ms var(--ease-smooth-out);
}
.graph-in .throughput-fill { transform:scaleY(var(--ratio)); transition-duration:720ms; }
.throughput-column:nth-child(2) .throughput-fill { background:linear-gradient(180deg,#4b5563,#9ca3af); }
.latency-chart { display:block; width:100%; height:158px; margin:4px 0; }
.chart-legend { list-style:none; display:grid; gap:4px; padding:0; }
.chart-legend li { display:flex; justify-content:space-between; flex-wrap:wrap; gap:4px 12px; color:var(--sub); font-size:11.5px; }
.series-name { color:var(--ink); font-weight:700; }
.series-name::before { content:""; display:inline-block; margin-right:6px; width:7px; height:7px; border-radius:50%; background:var(--series-0); }
.series-1 .series-name::before { background:var(--series-1); }
.series-2 .series-name::before { background:var(--series-2); }

.ipq-kpi-grid,.ipq-grid3,.ipq-fgrid,.ipq-sc-grid { display:grid; grid-template-columns:repeat(auto-fit,minmax(min(100%,148px),1fr)); gap:8px; margin-bottom:10px; }
.ipq-grid3>:last-child:nth-child(odd) { grid-column:1 / -1; }
.ipq-kpi,.ipq-fcard,.ipq-sc,.ipq-score-row,.ipq-banner { padding:10px 11px; border:1px solid var(--line); border-radius:12px; background:var(--panel); }
.ipq-kpi-l,.ipq-kpi-s,.ipq-fcard-c,.ipq-sc-r,.ipq-banner-sub,.ipq-note { font-size:11.5px; color:var(--sub); }
.ipq-kpi-v,.ipq-fcard-n,.ipq-sc-n,.ipq-banner-title,.ipq-score-n { font-weight:740; color:var(--ink); }
.ipq-kpi-v { font-size:15px; margin:2px 0; }
.ipq-unit { font-size:11px; font-weight:600; color:var(--sub); margin-left:2px; }
.ipq-subhead { font-size:12px; font-weight:740; color:var(--sub); margin:10px 0 6px; letter-spacing:.01em; }
.ipq-kv-list { display:grid; gap:0; border:1px solid var(--line); border-radius:12px; overflow:hidden; background:#ffffff; margin-bottom:8px; }
.ipq-kv { display:flex; align-items:baseline; justify-content:space-between; gap:10px; padding:8px 11px; border-bottom:1px solid var(--line); font-size:12.5px; }
.ipq-kv:last-child { border-bottom:0; }
.ipq-k { color:var(--sub); font-weight:600; flex:none; font-size:12px; }
.ipq-v { color:var(--ink); font-weight:660; text-align:right; overflow-wrap:anywhere; }
.ipq-v-sm { font-size:11.5px; color:var(--sub); font-weight:550; }
.ipq-fcard-h { display:flex; align-items:center; justify-content:space-between; gap:6px; margin-bottom:4px; }
.ipq-fcard-b { font-size:11.5px; color:var(--sub); }
.ipq-chip-wrap { display:flex; flex-wrap:wrap; gap:6px; margin:6px 0 8px; }
.ipq-chip { display:inline-flex; align-items:center; gap:5px; padding:4px 9px; border-radius:99px; border:1px solid var(--line); background:#ffffff; font-size:11.5px; font-weight:640; color:var(--ink); }
.ipq-dot { width:6.5px; height:6.5px; border-radius:50%; background:#9ca3af; flex:none; }
.ipq-dot-ok { background:var(--good); }
.ipq-dot-warn { background:var(--warn); }
.ipq-dot-bad { background:var(--bad); }
.ipq-dot-muted { background:#9ca3af; }
.ipq-badge,.ipq-pill { display:inline-flex; align-items:center; padding:2px 7.5px; border-radius:99px; font-size:11px; font-weight:680; white-space:nowrap; }
.ipq-badge.ok,.ipq-pill.ok,.ipq-b-ok,.ipq-txt-ok,.ipq-ok,.ipq-green { color:var(--good); }
.ipq-badge.ok,.ipq-pill.ok,.ipq-b-ok { background:var(--good-bg); }
.ipq-badge.warn,.ipq-pill.warn,.ipq-b-warn,.ipq-txt-warn,.ipq-warn,.ipq-amber,.ipq-yellow { color:var(--warn); }
.ipq-badge.warn,.ipq-pill.warn,.ipq-b-warn { background:var(--warn-bg); }
.ipq-badge.bad,.ipq-pill.bad,.ipq-b-bad,.ipq-txt-bad,.ipq-bad,.ipq-red { color:var(--bad); }
.ipq-badge.bad,.ipq-pill.bad,.ipq-b-bad { background:var(--bad-bg); }
.ipq-badge.muted,.ipq-pill.muted,.ipq-b-muted,.ipq-txt-muted,.ipq-muted { color:var(--sub); }
.ipq-badge.muted,.ipq-pill.muted,.ipq-b-muted { background:#e7eaf0; }
.ipq-b-info { color:#111827; background:#e7eaf0; }
.ipq-score-list { display:grid; gap:7px; }
.ipq-score-top { display:flex; justify-content:space-between; align-items:center; gap:8px; margin-bottom:7px; font-size:12.5px; }
.ipq-bar,.ipq-score-bar { height:6px; border-radius:99px; background:#e2e6ed; overflow:hidden; }
.ipq-bar-f,.ipq-score-fill { height:100%; border-radius:99px; transform-origin:left; transform:scaleX(0); transition:transform 320ms var(--ease-smooth-out); }
.ipq-bar.graph-in .ipq-bar-f,.ipq-score-bar.graph-in .ipq-score-fill { transform:scaleX(1); transition-duration:680ms; }
.ipq-f-ok,.ipq-score-fill.ok,.ipq-score-fill.green { background:var(--good); }
.ipq-f-warn,.ipq-score-fill.warn,.ipq-score-fill.amber,.ipq-score-fill.yellow { background:var(--warn); }
.ipq-f-bad,.ipq-score-fill.bad,.ipq-score-fill.red { background:var(--bad); }
.ipq-f-muted,.ipq-score-fill.muted { background:#9ca3af; }
.ipq-banner { margin-bottom:10px; }
.ipq-banner.ok { background:var(--good-bg); border-color:transparent; }
.ipq-banner.warn { background:var(--warn-bg); border-color:transparent; }
.ipq-banner.bad { background:var(--bad-bg); border-color:transparent; }
.ipq-tbl,.ipq-table { width:100%; border-collapse:collapse; font-size:12px; margin-bottom:8px; }
.ipq-tbl th,.ipq-tbl td,.ipq-table th,.ipq-table td { padding:7px 6px; border-bottom:1px solid var(--line); text-align:left; vertical-align:middle; }
.ipq-tbl th,.ipq-table th { color:var(--sub); font-weight:660; font-size:11.5px; }
.ipq-tbl tr:last-child td,.ipq-table tr:last-child td { border-bottom:0; }
.ipq-td-r { text-align:right !important; font-variant-numeric:tabular-nums; }
.ipq-link { color:#111827; font-weight:660; text-decoration:underline; text-underline-offset:2px; }
.ipq-note { margin-top:6px; line-height:1.45; }
.ipq-mono { font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace; font-size:11.5px; }
.error { color:var(--bad); font-size:12.5px; font-weight:620; }

.sheet-options {
    flex:none; display:flex; align-items:center; gap:8px;
    background:linear-gradient(180deg,#fcfcfd,var(--footer)); border-top:1px solid var(--line);
    padding:9px var(--gutter) max(10px,env(safe-area-inset-bottom));
    box-shadow:0 -8px 20px rgba(17,24,39,.04);
    transition:opacity var(--duration-fast) var(--ease-smooth-out),transform var(--duration-fast) var(--ease-smooth-out);
}
.button,.privacy {
    display:inline-flex; align-items:center; justify-content:center; min-height:42px; border:1px solid var(--line);
    background:#ffffff; border-radius:12px; padding:6px 11px; font-size:12.5px; font-weight:680; color:var(--ink); white-space:nowrap;
    transition:transform var(--duration-quick) var(--ease-smooth-out),background-color var(--duration-fast),color var(--duration-fast),border-color var(--duration-fast);
}
.button:active:not(:disabled) { transform:scale(.96); }
.sheet-options .privacy { flex:1 1 0; justify-content:space-between; gap:6px; cursor:pointer; }
.sheet-options .btn-tune { flex:0 0 auto; gap:5px; padding:0 12px; background:var(--panel); }
.sheet-options .btn-tune[aria-pressed=true] { background:#111827; border-color:#111827; color:#ffffff; }
.sheet-options .btn-tune svg { width:15px; height:15px; }
.sheet-options .btn-copy { flex:1 1 0; gap:7px; color:#111827; background:var(--accent-soft); border-color:transparent; }
.sheet-options .btn-copy[data-copied=true] { background:var(--good-bg); color:var(--good); }
.privacy input {
    appearance:none; -webkit-appearance:none; position:relative; width:34px; height:20px; border:0;
    border-radius:15px; background:var(--switch-off); box-shadow:inset 0 1px 2px rgba(17,24,39,.2); cursor:pointer;
    transition:background-color var(--duration-fast) var(--ease-smooth-out);
}
.privacy input:checked { background:var(--switch-on); }
.privacy input::after {
    content:""; position:absolute; top:2px; left:2px; width:16px; height:16px; border-radius:50%;
    background:#ffffff; box-shadow:0 1px 3px rgba(17,24,39,.24); transition:transform var(--duration-fast) var(--ease-smooth-out);
}
.privacy input:checked::after { transform:translateX(14px); }
.copy-icon { width:15px; height:15px; position:relative; }
.copy-icon::before,.copy-icon::after { content:""; position:absolute; width:9px; height:10px; border:1.35px solid currentColor; border-radius:2.5px; }
.copy-icon::before { top:0; right:0; opacity:.45; }
.copy-icon::after { bottom:0; left:0; background:var(--accent-soft); }
.copy-icon::before,.copy-icon::after,.copy-check { transition:opacity var(--duration-fast),transform var(--duration-fast) var(--ease-smooth-out); }
.copy-check {
    position:absolute; inset:0; opacity:0; transform:scale(.6);
}
.copy-check::after {
    content:""; position:absolute; left:4px; top:1px; width:5px; height:10px;
    border:solid currentColor; border-width:0 1.8px 1.8px 0; transform:rotate(42deg);
}
[data-copied=true] .copy-icon::before,[data-copied=true] .copy-icon::after { opacity:0; transform:scale(.6); }
[data-copied=true] .copy-check { opacity:1; transform:scale(1); }
.copy-buffer { position:fixed; opacity:0; pointer-events:none; }
</style>
</head>
<body>
<div class="page">
    <figure class="scene" aria-label="出口地理位置">
        <div class="earth">
            <canvas class="terrain" id="terrain" aria-hidden="true"></canvas>
            <canvas class="globe" id="globe" aria-hidden="true"></canvas>
        </div>
    </figure>
    <main class="sheet" id="sheet" data-position="regular">
        <div class="sheet-bar">
            <button class="sheet-grab" id="sheet-grab" type="button" aria-controls="sheet-scroll" aria-expanded="true" aria-label="拖动或点击切换面板高度">
                <span class="grip" aria-hidden="true"></span>
            </button>
            <button class="sheet-action-btn" id="sheet-action-btn" type="button" aria-label="展开至最高">
                <span id="sheet-action-label">全屏展开</span>
                <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4.5 9.8L8 6.3l3.5 3.5"/></svg>
            </button>
        </div>
        <div class="sheet-scroll" id="sheet-scroll">
            <section class="hero" id="hero" aria-label="节点测量总览">
                <header class="identity">
                    <div class="identity-left">
                        <h1 id="node">${initialNode}</h1>
                        <div class="identity-row">
                            <span class="ip-pill" id="ip-pill">
                                <bdi class="address" id="address">定位中…</bdi>
                                <button class="icon-btn" id="reprobe-ip" type="button" title="重新探测出口 IP" aria-label="重新探测出口 IP">
                                    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M13.3 8a5.3 5.3 0 1 1-1.4-3.6"/><path d="M13.3 3.2v2.7h-2.7"/></svg>
                                </button>
                            </span>
                            <button class="location" id="location-focus" type="button" title="在地球上定位" disabled>
                                <span id="location">定位中</span>
                            </button>
                        </div>
                        <span class="network-name" id="network-name"></span>
                    </div>
                    <div class="identity-actions">
                        <span class="status" id="status" data-state="idle" role="status">待确认</span>
                        <a class="cache-link" href="/ipquality/cache">缓存管理<span aria-hidden="true">›</span></a>
                    </div>
                </header>

                <div class="hero-main">
                    <div class="ring" id="ring" role="group" aria-label="待检测">
                        <svg class="ring-arc" viewBox="0 0 116 116" aria-hidden="true">
                            <circle class="ring-track" cx="58" cy="58" r="50" pathLength="100"></circle>
                            <circle class="ring-progress" id="ring-progress" cx="58" cy="58" r="50" pathLength="100"></circle>
                        </svg>
                        <div class="ring-readout" aria-hidden="true"><strong class="ring-value" id="quality">—</strong></div>
                    </div>
                    <div class="hero-stats">
                        <div class="stat-row">
                            <div class="stat-top">
                                <span class="stat-label"><svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M8 1.8l4.9 2v3.9c0 3.2-2.1 5.4-4.9 6.5-2.8-1.1-4.9-3.3-4.9-6.5V3.8l4.9-2z"/></svg>评级</span>
                                <span class="stat-val grade" id="grade">待检测</span>
                            </div>
                        </div>
                        <div class="stat-row">
                            <div class="stat-top">
                                <span class="stat-label"><svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M8 2.5l5.5 10H2.5L8 2.5z"/><path d="M8 6.4v2.6M8 10.8h.01"/></svg>风险</span>
                                <span class="stat-val" id="risk">—</span>
                            </div>
                            <div class="mini-track"><div class="mini-fill risk" id="risk-meter"></div></div>
                        </div>
                        <div class="stat-row">
                            <div class="stat-top">
                                <span class="stat-label"><svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M2.5 11.5h11M4.5 11.5V8.8M8 11.5V6.2M11.5 11.5V3.6"/></svg>可信</span>
                                <span class="stat-val"><span class="conf-bars" id="conf-bars" data-level="0" aria-hidden="true"><i></i><i></i><i></i></span><span id="confidence">—</span></span>
                            </div>
                        </div>
                        <div class="stat-row">
                            <div class="stat-top">
                                <span class="stat-label"><svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.7"><circle cx="8" cy="8" r="5.5"/><path d="M8 2.5v11M2.5 8h11"/></svg>情报源</span>
                                <span class="stat-val" id="coverage">—</span>
                            </div>
                            <div class="mini-track"><div class="mini-fill" id="source-meter"></div></div>
                        </div>
                    </div>
                </div>
            </section>

            <section id="launcher" data-open="true" aria-label="选择检测方案">
                <div class="disclosure-panel" id="launcher-panel">
                    <div class="disclosure-content">
                        <div class="launcher-card">
                            <div class="presets">
                                <button class="preset" data-preset="fast" type="button" aria-pressed="true">
                                    <span class="preset-top">
                                        <span class="preset-icon" aria-hidden="true"><svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M9.2 1.8L3.8 9h4l-.9 5.2 5.4-7.2h-4l.9-5.2z"/></svg></span>
                                        <span class="preset-count">6 项</span>
                                    </span>
                                    <strong>快速体检</strong>
                                </button>
                                <button class="preset" data-preset="ai" type="button" aria-pressed="false">
                                    <span class="preset-top">
                                        <span class="preset-icon" aria-hidden="true"><svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M8 2.2l1.4 3.7 3.7 1.4-3.7 1.4L8 12.4l-1.4-3.7-3.7-1.4 3.7-1.4L8 2.2z"/></svg></span>
                                        <span class="preset-count">3 项</span>
                                    </span>
                                    <strong>服务解锁</strong>
                                </button>
                                <button class="preset" data-preset="full" type="button" aria-pressed="false">
                                    <span class="preset-top">
                                        <span class="preset-icon" aria-hidden="true"><svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><circle cx="8" cy="8" r="5.6"/><path d="M8 8l3.5-2.5"/><circle cx="8" cy="8" r="1.2" fill="currentColor"/></svg></span>
                                        <span class="preset-count">13 项</span>
                                    </span>
                                    <strong>全面深测</strong>
                                </button>
                            </div>
                            <div class="modules" id="modules" data-open="false">
                                <button class="disclosure-toggle" id="modules-toggle" type="button" aria-expanded="false" aria-controls="modules-panel">
                                    <span>自选模块</span>
                                    <span class="modules-count" id="modules-count">6 项</span>
                                    <svg class="chev" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4.5 6.2L8 9.7l3.5-3.5"/></svg>
                                </button>
                                <div class="disclosure-panel" id="modules-panel" inert>
                                    <div class="disclosure-content">
                                        <div class="choices" id="choices"></div>
                                    </div>
                                </div>
                            </div>
                            <button class="run-cta" id="run" type="button">
                                <svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path d="M4.8 3.1l8.2 4.9-8.2 4.9V3.1z"/></svg>
                                <span id="run-label">开始检测</span>
                                <span class="run-pill" id="run-count">6 项</span>
                            </button>
                        </div>
                    </div>
                </div>
            </section>

            <div id="results-stage" hidden>
                <div class="progress-track" id="progress" role="progressbar" aria-label="检测进度" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0" hidden></div>
                <div class="tabs-bar"><nav class="tabs" id="tabs" aria-label="检测分类"></nav></div>
                <section class="workspace" id="results">
                    <div class="category-head">
                        <h2 id="category-title">出口与归属</h2>
                        <button class="mini-action" id="run-category" type="button">
                            <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M13.3 8a5.3 5.3 0 1 1-1.4-3.6"/><path d="M13.3 3.2v2.7h-2.7"/></svg>
                            <span id="run-category-label">测概览</span>
                        </button>
                    </div>
                    <div class="cards" id="cards"></div>
                    <div class="empty" id="empty">
                        <p id="empty-message"></p>
                        <button class="mini-action" id="empty-run" type="button">
                            <svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path d="M5 3.2l8 4.8-8 4.8V3.2z"/></svg>
                            <span id="empty-run-label">开始检测</span>
                        </button>
                    </div>
                </section>
            </div>
        </div>
        <footer class="sheet-options" id="sheet-options" aria-label="报告选项">
            <label class="privacy">隐藏 IP<input type="checkbox" role="switch" id="mask"></label>
            <button class="button btn-tune" id="launcher-toggle" type="button" aria-pressed="false" hidden>
                <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 6h12M4 10h12M4 14h12"/><circle cx="7" cy="6" r="1.5" fill="currentColor"/><circle cx="13" cy="10" r="1.5" fill="currentColor"/><circle cx="9" cy="14" r="1.5" fill="currentColor"/></svg>
                <span>方案</span>
            </button>
            <button class="button btn-copy" id="copy" type="button" disabled>
                <span class="copy-icon" aria-hidden="true"><i class="copy-check"></i></span><span id="copy-label" aria-live="polite">复制报告</span>
            </button>
        </footer>
    </main>
</div>
<script>
${createRelief.toString()}
${createGlobe.toString()}
${bindSheet.toString()}
(${workbench.toString()})();
</script>
</body>
</html>`;

    $done({
        response: {
            status: 200,
            headers: {
                "Content-Type": "text/html; charset=utf-8",
                "Cache-Control": "no-store",
                "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; img-src 'self' data: https://cdn.jsdelivr.net https://raw.githubusercontent.com; base-uri 'none'; form-action 'none'",
                "Referrer-Policy": "no-referrer",
                "X-Content-Type-Options": "nosniff",
            },
            body: html,
        },
    });
}
