/**
 * 节点检测 · Safari 网页工作台
 *
 * 在节点菜单中建立短期会话并通知打开 Safari。
 * Safari 访问本地工作台地址时，由同一脚本响应页面。
 *
 * @Project: GoldenLoaf's Loon (https://github.com/GoldenLoaf24h/goldenloafs-loon)
 * @Version: 1.1.10
 */

"use strict";

const VERSION = "1.1.10";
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

function createRelief(canvas, redraw) {
    const gl = canvas.getContext("webgl", { antialias: false, depth: false, powerPreference: "low-power" });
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
        uniform sampler2D atlas;
        void main() {
            vec2 p = (gl_FragCoord.xy - resolution * 0.5) / radius;
            float rr = dot(p, p);
            if (rr >= 1.0) discard;
            vec3 n = vec3(p, sqrt(1.0 - rr));
            float forward = n.z * orientation.x - n.y * orientation.y;
            vec3 world = vec3(
                forward * orientation.z - p.x * orientation.w,
                forward * orientation.w + p.x * orientation.z,
                n.z * orientation.y + n.y * orientation.x
            );
            vec2 geo = vec2(atan(world.y, world.x) / 6.2831853 + 0.5, 0.5 - asin(clamp(world.z, -1.0, 1.0)) / 3.14159265);
            // The upper atlas tile is shaded relief. The lower tile is a coastline mask.
            float row = (geo.y * 299.0 + 0.5) / 600.0;
            float heightShade = texture2D(atlas, vec2(geo.x, row)).r;
            float land = smoothstep(0.20, 0.80, texture2D(atlas, vec2(geo.x, row + 0.5)).r);
            float light = clamp(dot(n, normalize(vec3(-0.48, 0.63, 0.75))), 0.0, 1.0);
            vec3 sea = mix(vec3(0.59, 0.73, 0.91), vec3(0.94, 0.98, 1.0), light);
            vec3 rock = mix(vec3(0.38, 0.49, 0.69), vec3(0.74, 0.83, 0.96), light);
            rock += clamp((heightShade - 0.79) * 2.25, -0.49, 0.29) * vec3(0.82, 0.92, 1.0);
            vec3 rgb = mix(sea, rock, land);
            float rim = pow(1.0 - n.z, 4.0);
            rgb = mix(rgb, vec3(0.76, 0.88, 1.0), rim * 0.34);
            gl_FragColor = vec4(rgb, 1.0 - smoothstep(1.0 - 2.5 / radius, 1.0, rr));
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
    const texture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    let ready = false;
    const image = new Image();
    image.onload = () => {
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.LUMINANCE, gl.LUMINANCE, gl.UNSIGNED_BYTE, image);
        ready = gl.getError() === gl.NO_ERROR;
        redraw();
    };
    canvas.addEventListener("webglcontextlost", () => {
        ready = false;
        redraw();
    });
    // Natural Earth SR_50M shaded relief and 110m land, reduced to one local atlas.
    image.src = "data:image/jpeg;base64," + [
        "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",
        "tR7xCJMbQewBzlXG89x/BCdvDQPy9Edju49lRLnIB+Gc+iuRDDB6qpEREREQcKnzOkO48+mUIA9Qnp6fL5oGhnmefMfUhWWv8V7m7QRgEn8ldYxrfxVYOPmrMrw6aOIf94j5K8iIiIiIiIiDlCD8cKOwHr6og+aibhnlxu7jlVA5GUREwijn",
        "KlERERERERERERERPiutvM5gbUA+ZznHDfUvP2W/7j+Cv0EYipIm5BIaOR27LlDsjR6lUPkBy1oLnAdgM/x+CtiJ8hzMW4J5aB6LkAYRERERERTjyl3Yj4K0HE4zwPQD0VbT69/xVqTaBl2C71+X4qpgx2A7q4mcA/H5qxAA6WWTB5IaOPTv",
        "/mr6AYGAiIiIiIiKRwOO6jJxyoU9hk9/wVBdnsCpGcfBTgHv/FRzuyPgqhyMhE791A4HxUoiIiIiIiIiIiIiIib2xgvecNaCSVjYfJcat725bC6QPaGtyS3OCc9vishDdox8Pj6Koeqoe5uMFw/gop+WucQRuOQT3I9FdREREREREOcED1Vq",
        "JrgGhwHA+PdXcnOGjt3JXHrJmsZ4Zdy4cglXIARC0Hvjse6uIiIiIiIiIiKSeOFSozg8d1BJ9MhME98qoAoTxx2UNblxKNPmePgcdsKpEREREREREREREREREXGuWfcZgOMtOfwwVYtTRHQwv5LtoO0HgeuPn3XMhyIxvPm7u+ZVfp+KgZPJ",
        "JwqkREREREREKtSSeE7IaSSOwGeVQZZXYDWn8NhCpjpi6XxZuXf3fRcpERERERERERFHocqM/AFAO/opwhCjOHDjJx6qRn8Sokdtjye+R+aiGMxtO45cTklVoiIiIiIiIiIiIiIiIi4txO+lfGMAv8vm+HcquBrgzz9yroI+BUj8OFKIiIiI",
        "iIiIiIiIiIiIiIiIiIgRETHqqS4jszP5q2BLI9pk2tYDnaDlXkREPKpDwXbQckd8eiqREREREREREREREXDmd/0yNo5w3ccq817nnO3Df7zjyfwV4DhERERERERERERERERERERERERERERCTg45KpjLnNy8bT6BVIigkNGXEADuSeArMcxm",
        "eDEMw/3nDGfwCvNaGjAx3z+alEREREREREREREUHse35rr43k1sm7AA4GTz/AAXMiA4IBx6ZV1EREREREREREREREREREREREREREREREVianbK8OeScdh6BXmtDWho7DspREREREREREREREUHkFcSGDZNJkklzi7gLltGB2UoiIiIiIiIi",
        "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",
        "IiIiIiIiIiIiIiIiIi//2Q==",
    ].join("");
    return (width, height, r, cosLat, sinLat, cosLon, sinLon) => {
        if (!ready) return false;
        if (width !== canvas.width || height !== canvas.height) {
            canvas.width = width;
            canvas.height = height;
        }
        gl.viewport(0, 0, width, height);
        gl.clear(gl.COLOR_BUFFER_BIT);
        gl.uniform2f(resolution, width, height);
        gl.uniform1f(radius, r);
        gl.uniform4f(orientation, cosLat, sinLat, cosLon, sinLon);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
        return true;
    };
}

function createGlobe(canvas, motion) {
    const ctx = canvas.getContext("2d");
    if (!ctx) return () => {};
    // 2.5° land mask sampled from Natural Earth v5.1.2, ne_110m_land (public domain).
    const mask = atob("////////////////////////////////////////////////APj///////////////////8PAPz///8fAP7///////////8AgPz///8BcPz///////////8HAMD///8PAMD///////////8BAACAgP/9AAD+//////////8HAAAAAAB8AACg////5/////8PAAAAAAAgAAAAACD+j////x8AAAAAAABAAAAAAABgAAAiAAAAAAAAAAAAAQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAYAAAAAAAAAAAAAAAAAAAAAAAMAQAAAAAAAAAAAAAAAAAAAAAcAAAAAAAAAAAAAAAAAAAAAAAcAAAAAAAAAAAAAAAIAAAAAAA4AAAAAAAAAAAAAAAQAAAAAAA8AAAAAAAAAAAAAAQgAAAAAAD4AAAAAAAAAAAAAARAAAAAAAD4AQAAAAAAAAAAAA8AAAAAAAD4BwAAgAMAAADAwx8AAAAAAAD4DwAAgA8AAADA/x8AAAAAAAD4DwAAgB8AAADA/x8AAAAAAADwHwAAwB8AAADg/x8AAAAAAADwPwAAwD8GAADg/w8AAAAAAADw/wAA4D8GAADA/w8AAAAAAADw/wAA4D8MAAAA/gcAAAAAAAD4/wAA4P8MAAAAfgIAAAAAAAD+/wAA4P8IAAAAMAAAAAAAAAD+/wEA4P8AAAAAAAAAAAAAAAD//wMA4P8AAACABQEAAAAAAAD//wMA4P8AAAAEgAcAAAAAAAD//wEA8P8AAAACwQMAAAAAAAD/PwAA8P8BAABzMQAAAAAAAAD/DwAA8P8DAABzAAAAAAAAAAD+DwAA8P8HAIBhAAAAAAAAAAD+AQDw/f8PAAEBAAAAAAAAAID+AAD4//8PAIAABAAAAAAAAAAUAAD8//8JwIAGAAAAAAAAAHAAAAD+//8HwIAPAwAAAAAAAB4AAAD+//8e4IEHAQAAAAAAwBsYAAD8/39/4MMLAAAAAAAAwBEAAAD+/3//8OcHAAAAAAAA4AEAAAD8/79/+P9/AQAAAAAA8IEAAAD8/7/P////AAAAAAAA/IMAAADw///3////AQAAAAAA+n8AAADwf9f/////AQAAAAAA/v8BAADgD8D/////IAAAAACA//8DAAAAD+D/////yAAAAACA//8DAADwQPnP//9/BAEAAADA//8HAADwYW/P////DwEAAADA//8PAACA1wf3////PwIAAADA//8/AACA/6/v////fwAAAADA//8vBwDA/////////wAAAADg////AwDA/////////wAAAADw/3//AQCw+P///////8AAAAH4/x9+AABAKP//////f8ABgAf+/wdeAAAAfP7//////wEBwP///wMGcAAAfP7//////38fAP///684+AAB8P7///////9/z////z98+AMC4L/8////////4P//K9wc+B8AgH+g1///////AQIAPvYH+H8AAABguP//7x8AAADAAywA/P8AAABgAP4fAAEAAACAlAnw//8AAAAAB4AfAAAAAAAAyPzz//8A4AAAAAADAAAAAAAAAPCf//8HAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA");
    const toRad = Math.PI / 180;
    const unitVector = (lat, lon) => {
        const y = lat * toRad;
        const x = lon * toRad;
        return [Math.cos(y) * Math.cos(x), Math.cos(y) * Math.sin(x), Math.sin(y)];
    };
    const land = [];
    for (let row = 0; row < 72; row += 1) {
        const lat = -90 + (row + 0.5) * 2.5;
        const stride = Math.max(1, Math.round(1 / Math.cos(lat * toRad)));
        for (let col = row % stride; col < 144; col += stride) {
            const index = row * 144 + col;
            if (mask.charCodeAt(index >> 3) & (1 << (index & 7))) land.push(unitVector(lat, -180 + (col + 0.5) * 2.5));
        }
    }
    const grid = [];
    for (const lat of [-60, -30, 0, 30, 60]) {
        grid.push(Array.from({ length: 91 }, (_, i) => unitVector(lat, i * 4)));
    }
    for (let lon = 0; lon < 360; lon += 30) {
        grid.push(Array.from({ length: 46 }, (_, i) => unitVector(i * 4 - 90, lon)));
    }

    let lat = 25;
    let lon = 120;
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
        const r = Math.min(width * .36, height * .46);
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
        if (!textured) {
            const halo = ctx.createRadialGradient(cx, cy, r * .74, cx, cy, r * 1.45);
            halo.addColorStop(0, "#bfdcff70");
            halo.addColorStop(1, "#dbeaff00");
            ctx.fillStyle = halo;
            ctx.fillRect(0, 0, width, height);
        }
        ctx.beginPath();
        ctx.ellipse(cx, cy, r * 1.22, r * .36, -.44, 0, 2 * Math.PI);
        ctx.strokeStyle = "#8bacdc70";
        ctx.lineWidth = 1;
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(cx, cy, r, 0, 2 * Math.PI);
        if (!textured) {
            const ocean = ctx.createRadialGradient(cx - r * .38, cy - r * .45, r * .05, cx + r * .2, cy + r * .18, r * 1.24);
            ocean.addColorStop(0, "#fcfdff");
            ocean.addColorStop(.52, "#e0efff");
            ocean.addColorStop(.83, "#b4d4fa");
            ocean.addColorStop(1, "#7da9e6");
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
        ctx.strokeStyle = "#6598df3d";
        ctx.lineWidth = .65;
        ctx.stroke();
        ctx.fillStyle = "#3a74c9";
        if (!textured) {
            for (const p of land) {
                const [x, y, depth] = project(p);
                if (depth <= 0) continue;
                ctx.globalAlpha = .19 + depth * .61;
                ctx.beginPath();
                ctx.arc(x, y, Math.max(.6, r * .014) * (.52 + depth * .48), 0, 2 * Math.PI);
                ctx.fill();
            }
        }
        ctx.globalAlpha = 1;
        ctx.restore();
        ctx.beginPath();
        ctx.arc(cx, cy, r, 0, 2 * Math.PI);
        ctx.strokeStyle = "#8eb8ee9c";
        ctx.stroke();
        if (marker) {
            const [x, y, depth] = project(marker);
            if (depth > .02) {
                const glow = ctx.createRadialGradient(x, y, 2, x, y, 17);
                glow.addColorStop(0, "#176dff94");
                glow.addColorStop(1, "#579aff00");
                ctx.fillStyle = glow;
                ctx.fillRect(x - 17, y - 17, 34, 34);
                ctx.beginPath();
                ctx.arc(x, y, 6, 0, 2 * Math.PI);
                ctx.fillStyle = "#0876f9";
                ctx.fill();
                ctx.strokeStyle = "#fff";
                ctx.lineWidth = 2;
                ctx.stroke();
            }
        }
    }
    function sizeCanvas() {
        const rect = canvas.getBoundingClientRect();
        if (!rect.width || !rect.height) return;
        const ratio = Math.min(2, devicePixelRatio || 1);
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
        const step = Math.min(110, now - lastSpin) * .0031;
        lastSpin = now;
        if (document.hidden || motion.matches || sheet.dataset.position === "expanded") return;
        if (!drag && !focusing && now >= resumeAt) {
            lon = wrap(lon + step);
            draw();
        }
        idleTimer = setTimeout(autoRotate, 66);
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
        const pitch = (event.clientY - drag.y) * .38;
        const yaw = (drag.x - event.clientX) * .45;
        drag.pitch = drag.pitch * .3 + pitch / dt * .7;
        drag.yaw = drag.yaw * .3 + yaw / dt * .7;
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
        resumeAt = performance.now() + 1200;
        if (motion.matches || performance.now() - time > 95) return;
        glideTo(lat + Math.max(-22, Math.min(22, pitch * 105)),
            lon + Math.max(-32, Math.min(32, yaw * 105)), 470, 1200);
    });
    function glideTo(targetLat, targetLon, duration, pause) {
        const fromLat = lat;
        const fromLon = lon;
        const deltaLat = Math.max(-75, Math.min(75, targetLat)) - fromLat;
        const deltaLon = wrap(targetLon - fromLon);
        const start = performance.now();
        focusing = true;
        function rotate(now) {
            const t = motion.matches ? 1 : Math.min(1, Math.max(0, (now - start) / duration));
            const eased = 1 - (1 - t) ** 3;
            lat = fromLat + deltaLat * eased;
            lon = wrap(fromLon + deltaLon * eased);
            draw();
            if (t < 1) frame = requestAnimationFrame(rotate);
            else {
                focusing = false;
                resumeAt = now + pause;
            }
        }
        frame = requestAnimationFrame(rotate);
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
        const toLat = Math.max(-75, Math.min(75, latitude - 10));
        if (motion.matches || drag) {
            if (!drag) { lat = toLat; lon = wrap(longitude - 18); }
            draw();
            return;
        }
        glideTo(toLat, longitude - 18, 1050, 3600);
    };
}

function bindSheet(sheet, grab, scroller, motion) {
    const viewport = document.querySelector(".page");
    const options = document.getElementById("sheet-options");
    const announcement = document.getElementById("sheet-action");
    let stops = [];
    let index = 1;
    let y = 0;
    let frame = 0;
    let drag = null;
    let suppressClick = false;
    const states = ["expanded", "regular", "peek"];
    const step = (position) => {
        y = position;
        sheet.style.setProperty("--sheet-y", y + "px");
    };
    function settle(next, speed = 0, animate = true) {
        cancelAnimationFrame(frame);
        index = next;
        const target = stops[next];
        sheet.dataset.position = states[next];
        grab.setAttribute("aria-expanded", next !== 2);
        announcement.textContent = next === 0 ? "恢复默认高度" : "展开面板";
        scroller.inert = next === 2;
        options.inert = next === 2;
        if (!animate || motion.matches || Math.abs(y - target) < .5) {
            step(target);
            return;
        }
        let velocity = speed * 1000;
        const started = performance.now();
        let last = started;
        function spring(now) {
            if (motion.matches) { step(target); return; }
            const dt = Math.min(.024, Math.max(.001, (now - last) / 1000));
            last = now;
            velocity += ((target - y) * 315 - velocity * 32) * dt;
            step(Math.max(stops[0] - 10, Math.min(stops[2] + 14, y + velocity * dt)));
            if (now - started < 650 && (Math.abs(y - target) > .35 || Math.abs(velocity) > 5)) frame = requestAnimationFrame(spring);
            else step(target);
        }
        frame = requestAnimationFrame(spring);
    }
    const resize = () => {
        const h = viewport.clientHeight;
        const topInset = Number.parseFloat(getComputedStyle(viewport).paddingTop) || 0;
        const expanded = Math.min(Math.max(20, Math.ceil(topInset + 10)), Math.round(h * .22));
        const peek = Math.max(expanded, h - 124);
        const next = [expanded, Math.max(expanded, Math.min(peek, Math.round(h * .30))), peek];
        if (next.every((stop, i) => stop === stops[i])) return;
        stops = next;
        if (!drag) settle(index, 0, false);
    };
    if (typeof ResizeObserver === "function") new ResizeObserver(resize).observe(viewport);
    else addEventListener("resize", resize);
    resize();
    // The grabber owns this gesture, so scrolling and simulated mouse clicks stay out of it.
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
        drag.speed = .38 * drag.speed + .62 * ((event.clientY - drag.lastY) / Math.max(8, now - drag.time));
        drag.lastY = event.clientY;
        drag.time = now;
        if (Math.abs(event.clientY - drag.initial) > 5) suppressClick = true;
        step(boundary + overshoot * .28 / (1 + Math.abs(overshoot) / 100));
    });
    grab.addEventListener("pointerup", (event) => {
        if (!drag || drag.id !== event.pointerId) return;
        const speed = performance.now() - drag.time > 95 ? 0 : Math.max(-2.5, Math.min(2.5, drag.speed));
        drag = null;
        if (!suppressClick) return;
        const projected = y + speed * 150;
        const next = stops.reduce((nearest, pos, i) => Math.abs(pos - projected) < Math.abs(stops[nearest] - projected) ? i : nearest, index);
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
    return () => { if (index === 2) settle(1); };
}

function workbench() {
    const categories = [
        { id: "overview", name: "概览", title: "出口与归属", modules: [["basic", "出口档案"], ["types", "IP 性质"], ["egress", "双栈与多出口"]] },
        { id: "risk", name: "风险", title: "风险与证据", modules: [["scores", "多库风险评分"], ["factors", "风险特征"], ["dnsbl", "实时黑名单"], ["status", "数据源响应"]] },
        { id: "services", name: "服务", title: "服务可用性", modules: [["media", "AI 与流媒体"], ["regions", "服务地区"]] },
        { id: "network", name: "网络", title: "速度与链路", modules: [["speed", "HTTPS 测速"], ["stability", "HTTPS 稳定性"], ["bgp", "BGP 与 RPKI"], ["ping", "三网 Ping"], ["inbound", "三网路由"], ["mtr", "三网 MTR"]] },
    ];
    const modules = categories.flatMap((group) => group.modules.map(([id, name]) => ({ id, name, group: group.id })));
    const core = modules.filter((item) => item.group === "overview" || item.group === "risk").map((item) => item.id);
    const fast = core.filter((id) => id !== "status");
    const presets = { fast, ai: ["basic", "media", "regions"], full: modules.map((item) => item.id).filter((id) => id !== "inbound" && id !== "mtr") };
    const byId = (id) => document.getElementById(id);
    const workspace = byId("results");
    const scroller = byId("sheet-scroll");
    const runId = new URLSearchParams(location.search).get("run") || "";
    const motion = matchMedia("(prefers-reduced-motion: reduce)");
    const setGlobeLocation = createGlobe(byId("globe"), motion);
    const ensureSheetVisible = bindSheet(byId("sheet"), byId("sheet-grab"), scroller, motion);
    const report = new Map();
    const cards = new Map();
    const tabs = new Map();
    const fields = new Map();
    let active = categories[0].id;
    let selected;
    let running = false;
    let currentSummary = null;
    let lastRun = [];
    let sessionError = "";
    let ringFrame = 0;
    let shownQuality = 0;
    let categoryAnimation;
    let copyTimer = 0;
    let paintChart = null;
    byId("location-focus").onclick = () => setGlobeLocation(currentSummary);
    const reveal = (target, visible = true) => {
        target.classList.toggle(target.classList.contains("result-body") ? "result-in" : "graph-in", visible);
        if (target.classList.contains("latency-chart") && paintChart) paintChart();
    };
    const resultsObserver = typeof IntersectionObserver === "function" ? new IntersectionObserver((entries) => {
        for (const entry of entries) {
            const body = entry.target.classList.contains("result-body");
            const visible = entry.isIntersecting && entry.intersectionRatio >= (body ? .01 : .2);
            if (body) {
                if (!visible) continue;
                resultsObserver.unobserve(entry.target);
            }
            reveal(entry.target, visible);
        }
    }, { root: scroller, threshold: [.01, .2] }) : null;

    function readPref(key, fallback) {
        try { return localStorage.getItem(key) ?? fallback; }
        catch (_) { return fallback; }
    }

    function savePref(key, value) {
        try { localStorage.setItem(key, value); }
        catch (_) { /* The workbench also runs with storage disabled. */ }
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
        const tab = element("button", "tab", group.name);
        tab.type = "button";
        tab.setAttribute("aria-controls", "results");
        tab.onclick = () => showCategory(group.id, true);
        byId("tabs").append(tab);
        tabs.set(group.id, tab);

        const fieldset = element("fieldset", "module-group");
        fieldset.append(element("legend", "", group.name));
        for (const [id, name] of group.modules) {
            const label = element("label", "choice", name);
            const input = element("input");
            input.type = "checkbox";
            input.onchange = () => {
                if (input.checked) selected.add(id);
                else selected.delete(id);
                updateSelection();
            };
            label.prepend(input);
            fieldset.append(label);
            fields.set(id, input);
        }
        byId("choices").append(fieldset);
    }

    function setDisclosure(id, open) {
        const toggle = byId(id + "-toggle");
        toggle.setAttribute("aria-expanded", open);
        byId(id).dataset.open = open;
        byId(toggle.getAttribute("aria-controls")).inert = !open;
    }

    for (const id of ["setup", "modules"]) {
        const toggle = byId(id + "-toggle");
        toggle.onclick = () => setDisclosure(id, toggle.getAttribute("aria-expanded") !== "true");
    }

    for (const button of document.querySelectorAll("[data-preset]")) {
        button.onclick = () => {
            selected = new Set(presets[button.dataset.preset]);
            setDisclosure("modules", false);
            showCategory(button.dataset.preset === "ai" ? "services" : "overview");
            updateSelection();
            run(false);
        };
    }

    function updateSelection() {
        savePref("ipq_sel", JSON.stringify([...selected]));
        for (const [id, input] of fields) {
            input.checked = selected.has(id);
            input.disabled = running;
        }
        for (const button of document.querySelectorAll("[data-preset]")) {
            const set = presets[button.dataset.preset];
            button.setAttribute("aria-pressed", set.length === selected.size && set.every((id) => selected.has(id)));
            button.disabled = running || !runId || Boolean(sessionError);
        }
        byId("modules-count").textContent = `${selected.size} 项`;
        byId("run").disabled = running || !runId || !selected.size || Boolean(sessionError);
        byId("mask").disabled = running;
        byId("copy").disabled = running || ![...report.values()].some((result) => result.ok && result.text);
        byId("run-category").disabled = running || !runId || Boolean(sessionError);
    }

    function renderCategory(id) {
        const group = categories.find((entry) => entry.id === id);
        workspace.dataset.category = id;
        byId("category-title").textContent = group.title;
        byId("run-category").textContent = `仅检测${group.name}`;
        for (const { root, item } of cards.values()) root.hidden = item.group !== id;
        byId("empty").hidden = group.modules.some(([moduleId]) => cards.has(moduleId));
        byId("empty-message").textContent = sessionError || (runId ? "本次没有选择此分类的模块。" : "请从 Loon 的节点菜单打开网页工作台。");
        if (id === "network" && paintChart) requestAnimationFrame(() => paintChart && paintChart());
    }

    function animateWorkspace(from, to, duration) {
        return workspace.animate([from, to], {
            duration, fill: "both", easing: "cubic-bezier(.22,1,.36,1)",
        });
    }

    async function showCategory(id, animate = false) {
        if (animate && id === active) return;
        active = id;
        const position = categories.findIndex((group) => group.id === id);
        for (const [key, tab] of tabs) tab.setAttribute("aria-pressed", key === id);
        byId("tabs").style.setProperty("--tab-index", position);
        const style = getComputedStyle(workspace);
        const start = { opacity: style.opacity, transform: style.transform };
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
            const exit = categoryAnimation = animateWorkspace(start,
                { opacity: 0, transform: `translateX(${-direction * 10}px)` }, 145);
            try { await exit.finished; } catch (_) { return; }
            if (categoryAnimation !== exit) return;
            scroller.scrollTop = Math.min(scroller.scrollTop, byId("hero").offsetHeight);
            renderCategory(id);
            exit.cancel();
        }
        workspace.inert = false;
        const enter = categoryAnimation = animateWorkspace(direction
            ? { opacity: 0, transform: `translateX(${direction * 14}px)` } : start, resting, 270);
        try { await enter.finished; } catch (_) { return; }
        enter.cancel();
    }

    byId("run").onclick = () => run(true);
    byId("run-category").onclick = () => {
        selected = new Set(categories.find((group) => group.id === active).modules.map(([id]) => id));
        updateSelection();
        run(true);
    };
    byId("mask").onchange = () => {
        savePref("ipq_mask", byId("mask").checked ? "1" : "0");
        if (lastRun.length && !sessionError) run(false, lastRun);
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
        } catch (_) { /* The on-page status reports the actual result. */ }
        const label = byId("copy-label");
        byId("copy").dataset.copied = copied;
        label.textContent = copied ? "已复制" : "复制失败";
        clearTimeout(copyTimer);
        copyTimer = setTimeout(() => {
            label.textContent = "复制报告";
            byId("copy").removeAttribute("data-copied");
        }, 2200);
    };

    function updateSummary(response) {
        if (response && response.node) byId("node").textContent = response.node;
        const summary = response && response.summary;
        if (response && !summary) return;
        currentSummary = summary || null;
        setGlobeLocation(summary);
        const hasScore = summary && Number.isFinite(summary.purityScore);
        const quality = hasScore ? Math.max(0, Math.min(100, summary.purityScore)) : 0;
        const tone = hasScore ? ({ S: "good", A: "good", B: "fair", C: "poor", D: "poor" }[summary.grade] || "neutral") : "neutral";
        byId("hero").dataset.tone = tone;
        byId("hero").toggleAttribute("data-scored", Boolean(hasScore));
        byId("grade").textContent = hasScore ? `${summary.grade} 级 · ${summary.level}` : "待测量";
        byId("risk").textContent = summary ? `${summary.riskScore} 分` : "—";
        byId("confidence").textContent = (summary && summary.confidenceLabel) || "—";
        byId("coverage").textContent = summary && Number.isFinite(summary.sourcesOk) ? `${summary.sourcesOk} 家响应` : "—";
        byId("location").textContent = (summary && summary.location) || (runId ? "等待出口检测" : "请从 Loon 节点菜单启动");
        const located = Boolean(summary && Number.isFinite(summary.latitude) && Number.isFinite(summary.longitude)
            && Math.abs(summary.latitude) <= 90 && Math.abs(summary.longitude) <= 180);
        byId("location-focus").disabled = !located;
        byId("location-focus").dataset.located = located;
        byId("address").textContent = (summary && summary.ip) || "";
        byId("network-name").textContent = summary ? [summary.asn, summary.org].filter(Boolean).join(" · ") : "";
        if (!response) byId("node").textContent = "节点检测";

        const ring = byId("ring");
        const progress = byId("ring-progress");
        const score = byId("quality");
        // Purity is the inverse of risk. The color bands follow the B and A thresholds.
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
        ring.setAttribute("aria-label", hasScore ? `质量分数 ${quality}` : "质量分数待测量");
        const renderScore = (value, showNumber) => {
            shownQuality = value;
            ring.style.setProperty("--score-color", showNumber ? spectrumColor(value) : "var(--quiet)");
            progress.style.strokeDashoffset = String(100 - value);
            const text = showNumber ? String(Math.round(value)) : "—";
            if (score.textContent !== text) score.textContent = text;
        };
        const from = shownQuality;
        if (from === quality || motion.matches) {
            renderScore(quality, hasScore);
            return;
        }
        const start = performance.now();
        const duration = quality < from ? 520 : 1040;
        const draw = (now) => {
            const t = motion.matches ? 1 : Math.min(1, Math.max(0, (now - start) / duration));
            const eased = t * t * (3 - 2 * t);
            renderScore(from + (quality - from) * eased, hasScore || t < 1);
            if (t < 1) ringFrame = requestAnimationFrame(draw);
        };
        renderScore(from, true);
        ringFrame = requestAnimationFrame(draw);
    }

    function createCard(item) {
        const root = element("article", "result-card");
        const head = element("header", "result-head");
        const timing = element("span", "result-time", "等待检测");
        const body = element("div", "result-body");
        body.append(element("div", "skeleton"));
        head.append(element("h3", "", item.name), timing);
        root.append(head, body);
        cards.set(item.id, { root, timing, body, item });
        byId("cards").append(root);
    }

    async function fetchModule(id, fresh, mask) {
        const params = new URLSearchParams({ run: runId });
        if (fresh) params.set("fresh", "1");
        if (mask) params.set("mask", "1");
        const abort = new AbortController();
        const timer = setTimeout(() => abort.abort(), 23000);
        try {
            const http = await fetch(`/ipquality/api/${id}?${params}`, { cache: "no-store", signal: abort.signal });
            const result = await http.json();
            if (!result || typeof result.ok !== "boolean") return { ok: false, error: "检测接口返回了无法读取的结果。" };
            if (http.status === 409 || http.status === 410) sessionError = result.error || "检测会话已失效，请从 Loon 重新启动。";
            return result;
        } catch (error) {
            return { ok: false, error: error.name === "AbortError" ? "等待响应超时，请重试。" : "检测接口未响应，请确认 Loon 正在运行。" };
        } finally { clearTimeout(timer); }
    }

    function fillCard(id, response) {
        const { body, timing } = cards.get(id);
        report.set(id, response);
        timing.textContent = response.ok
            ? [response.cacheHit ? "缓存" : "", Number.isFinite(response.durationMs) ? `${response.durationMs} ms` : ""].filter(Boolean).join(" · ")
            : "未完成";
        const placeholder = body.firstElementChild;
        body.replaceChildren();
        if (!response.ok) {
            body.append(element("div", "ipq-warn", response.error || "模块未返回结果。"));
            return;
        }
        if (id === "speed" && response.metrics) {
            body.append(renderSpeedChart(response.metrics));
        } else if (id === "stability" && Array.isArray(response.samples)) {
            body.append(renderStabilityChart(response.samples));
        }
        const detail = element("div", "result-detail");
        detail.innerHTML = response.html || "";
        body.append(detail);
        body.classList.add("has-result");
        if (placeholder && body.offsetWidth && !motion.matches && typeof body.animate === "function") {
            placeholder.classList.add("skeleton-exit");
            body.append(placeholder);
            const exit = placeholder.animate([{ opacity: .8 }, { opacity: 0 }], { duration: 220, fill: "forwards" });
            exit.onfinish = () => placeholder.remove();
        }
        for (const target of [body, ...body.querySelectorAll(".throughput-track, .latency-chart, .ipq-bar")]) {
            if (resultsObserver && !motion.matches) resultsObserver.observe(target);
            else reveal(target);
        }
        if (response.summary && !currentSummary) updateSummary(response);
        else if (!currentSummary && response.node) byId("node").textContent = response.node;
    }

    async function run(fresh, ids = [...selected]) {
        if (running || !runId || !ids.length || sessionError) return;
        ensureSheetVisible();
        lastRun = ids.slice();
        const list = modules.filter((item) => ids.includes(item.id));
        const masked = byId("mask").checked;
        running = true;
        updateSelection();
        if (report.size && !masked && !motion.matches && typeof workspace.animate === "function") {
            if (categoryAnimation) categoryAnimation.cancel();
            const exit = categoryAnimation = animateWorkspace(
                { opacity: 1, transform: "translateY(0)" },
                { opacity: 0, transform: "translateY(5px)" }, 140);
            try { await exit.finished; } catch (_) { /* A category selection can interrupt the fade. */ }
            exit.cancel();
        }
        report.clear();
        if (resultsObserver) resultsObserver.disconnect();
        cards.clear();
        paintChart = null;
        byId("cards").replaceChildren();
        updateSummary(null);
        list.forEach(createCard);
        showCategory(list.some((item) => item.group === active) ? active : list[0].group);
        byId("status").dataset.state = "running";
        byId("status").textContent = "检测中";
        byId("progress").setAttribute("data-running", "");
        byId("announcement").textContent = "";
        const started = performance.now();
        const reportProgress = () => {
            byId("progress").style.setProperty("--fraction", report.size / list.length);
            byId("progress").setAttribute("aria-valuenow", Math.round(100 * report.size / list.length));
            byId("progress-detail").textContent = `已返回 ${report.size} 项，共 ${list.length} 项`;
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
        if (!chosenCore.length) byId("location").textContent = "本次未选择出口检测";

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
            if (chosenCore.length && !currentSummary) byId("location").textContent = "未获取出口数据";
            byId("progress-detail").textContent = `完成 ${completed} 项${completed < list.length ? ` · 未完成 ${list.length - completed} 项` : ""} · ${((performance.now() - started) / 1000).toFixed(1)} 秒`;
            byId("announcement").textContent = sessionError || "";
            updateSelection();
            if (sessionError) byId("empty-message").textContent = sessionError;
        }
    }

    function renderSpeedChart(metrics) {
        const values = [["下载", metrics.downloadMbps], ["上传", metrics.uploadMbps]];
        const available = values.map(([, value]) => value).filter((value) => Number.isFinite(value) && value >= 0);
        const chart = element("figure", "chart");
        chart.append(element("figcaption", "chart-title", "上下行吞吐"));
        if (!available.length) {
            chart.append(element("p", "chart-note", "本次没有可用的吞吐样本。"));
            return chart;
        }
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
        chart.append(plot, element("p", "chart-note", `统一纵轴 0–${scale} Mbps`));
        return chart;
    }

    function renderStabilityChart(rows) {
        const chart = element("figure", "chart");
        chart.append(element("figcaption", "chart-title", "两轮 HTTPS 延迟"));
        const series = rows.filter((row) => Array.isArray(row.ms));
        const values = series.flatMap((row) => row.ms).filter((ms) => Number.isFinite(ms) && ms >= 0);
        if (!values.length) {
            chart.append(element("p", "chart-note", "没有成功样本，无法绘制延迟。"));
            return chart;
        }
        const canvas = element("canvas", "latency-chart");
        canvas.setAttribute("aria-hidden", "true");
        const legend = element("ul", "chart-legend");
        const format = (value) => Number.isFinite(value) ? value + " ms" : "无响应";
        series.forEach((row, index) => {
            const item = element("li", "series series-" + (index % 3));
            item.append(element("span", "series-name", row.name), element("span", "", row.ms.map(format).join(" → ")));
            legend.append(item);
        });
        chart.append(canvas, legend, element("p", "chart-note", "圆点为实测样本。连接线仅连接同一服务的两轮成功样本。"));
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
            const left = 54, right = width - 22, top = 15, bottom = height - 31;
            const xs = [left + (right - left) * 0.14, right - (right - left) * 0.14];
            const y = (value) => bottom - (value / max) * (bottom - top);
            const started = performance.now();
            const draw = (now) => {
                if (!canvas.isConnected) return;
                const elapsed = motion.matches || from === target ? 1 : Math.min(1, Math.max(0, (now - started) / (target ? 650 : 270)));
                const fraction = from + (target - from) * elapsed * elapsed * (3 - 2 * elapsed);
                fractionDrawn = fraction;
                ctx.clearRect(0, 0, width, height);
                ctx.font = "12px system-ui";
                ctx.fillStyle = theme.getPropertyValue("--sub");
                ctx.strokeStyle = theme.getPropertyValue("--line");
                ctx.lineWidth = 1;
                ctx.textAlign = "right";
                for (const tick of [0, max / 2, max]) {
                    const yy = y(tick);
                    ctx.beginPath();
                    ctx.moveTo(left, yy);
                    ctx.lineTo(right, yy);
                    ctx.stroke();
                    ctx.fillText(tick + " ms", left - 8, yy + 4);
                }
                ctx.textAlign = "center";
                xs.forEach((x, index) => ctx.fillText(`第 ${index + 1} 轮`, x, height - 9));
                series.forEach((row, index) => {
                    const shade = theme.getPropertyValue("--series-" + (index % 3));
                    if (Number.isFinite(row.ms[0]) && Number.isFinite(row.ms[1])) {
                        ctx.beginPath();
                        ctx.strokeStyle = shade;
                        ctx.lineWidth = 2.5;
                        ctx.moveTo(xs[0], y(row.ms[0]));
                        ctx.lineTo(xs[0] + (xs[1] - xs[0]) * fraction, y(row.ms[0] + (row.ms[1] - row.ms[0]) * fraction));
                        ctx.stroke();
                    }
                    row.ms.slice(0, 2).forEach((value, point) => {
                        if (!Number.isFinite(value) || fraction <= 0 || (point === 1 && fraction < 1)) return;
                        ctx.beginPath();
                        ctx.fillStyle = shade;
                        ctx.arc(xs[point], y(value), 4, 0, 2 * Math.PI);
                        ctx.fill();
                    });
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
    if (runId) run(false);
}

function serveWorkbench() {
    const html = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="color-scheme" content="light">
<meta name="theme-color" content="#101b2c">
<title>节点检测</title>
<style>
:root {
    color-scheme:light;
    --bg:#f5f7fa; --surface:#fff; --panel:#f5f7fa; --ink:#182132; --sub:#526077; --line:#e0e7f0;
    --accent:#1263d7; --accent-soft:#edf4ff; --on-accent:#fff;
    --good:#208454; --warn:#986100; --bad:#b7394b;
    --good-bg:#e5f6ec; --warn-bg:#fbf1d9; --bad-bg:#fcebee;
    --series-0:#226ce1; --series-1:#7660d3; --series-2:#b16720;
    --footer:#f7f9fd; --gutter:clamp(13px,4.4vw,22px);
    --tab-track:#eef2f8; --quiet:#52627b; --switch-off:#aab7c9; --switch-on:#1973eb;
    --ring-well:#e7eef8; --ring-top:#fbfdff; --ring-bottom:#f0f4fc; --ring-lip:#ffffff;
    --ring-shadow:#284a7629; --digit-light:#ffffff; --digit-shadow:#294b7345;
    --duration-quick:150ms; --duration-fast:250ms; --duration-slow:400ms;
    --ease-smooth-out:cubic-bezier(.22,1,.36,1);
}
* { box-sizing:border-box; }
[hidden] { display:none !important; }
html,body { margin:0; overflow:hidden; background:var(--bg); }
body { color:var(--ink); font:14px/1.45 -apple-system,BlinkMacSystemFont,"PingFang SC","Microsoft YaHei",sans-serif; }
button,input,summary { font:inherit; -webkit-tap-highlight-color:transparent; }
button { cursor:pointer; touch-action:manipulation; }
button:disabled { cursor:default; opacity:.56; }
button:focus-visible,summary:focus-visible,input:focus-visible,a:focus-visible { outline:2px solid var(--accent); outline-offset:3px; }
h1,h2,h3,p,figure,dl,dd,ul { margin:0; }
.page {
    position:relative; width:100%; height:100vh; height:100dvh; isolation:isolate; overflow:hidden;
    padding-top:env(safe-area-inset-top);
    background:
        radial-gradient(ellipse 68% 25% at 50% 16%,#acc8f044,transparent 100%),
        linear-gradient(180deg,#101b2c 0%,#243147 8%,#566277 17%,#9ba4b3 26%,#d6dae2 35%,#f0f2f6 46%,#fff 62%);
}
.page::before {
    content:""; position:absolute; inset:0 0 auto; height:23%; pointer-events:none;
    background:
        radial-gradient(circle at 10% 19%,#e4edffaf 0 .55px,transparent 1.4px),
        radial-gradient(circle at 24% 7%,#d3e4ff80 0 .45px,transparent 1.2px),
        radial-gradient(circle at 82% 16%,#f0f5ffbd 0 .7px,transparent 1.6px),
        radial-gradient(circle at 89% 30%,#e4edff8f 0 .45px,transparent 1.2px),
        radial-gradient(circle at 66% 10%,#dbe9ff7f 0 .45px,transparent 1.3px),
        radial-gradient(circle at 7% 58%,#e4edff69 0 .48px,transparent 1.2px),
        radial-gradient(circle at 95% 62%,#e4edff69 0 .4px,transparent 1.25px);
}
.button,.privacy {
    display:inline-flex; align-items:center; justify-content:center; min-height:44px; border:1px solid var(--line);
    background:var(--surface); border-radius:12px; padding:6px 11px; font-size:13px; font-weight:680; color:var(--ink); white-space:nowrap;
}
input[type=checkbox] { margin:0; width:15px; height:15px; accent-color:var(--accent); flex:none; }
.button.primary { color:var(--on-accent); background:var(--accent); border-color:var(--accent); }
.button,.preset,.tab { transition:transform var(--duration-quick) var(--ease-smooth-out),opacity var(--duration-quick); }
.button:active:not(:disabled),.preset:active:not(:disabled) { transform:scale(.97); }
.scene {
    position:absolute; top:max(5px,env(safe-area-inset-top)); left:50%; transform:translateX(-50%);
    margin:0; width:min(100%,560px); height:min(44vh,420px); height:min(44dvh,420px);
}
.earth { position:absolute; inset:0; }
.earth canvas { position:absolute; width:100%; height:100%; inset:0; }
.globe { touch-action:none; cursor:grab; }
.globe:active { cursor:grabbing; }
.location {
    max-width:100%; display:inline-flex; align-items:center; gap:6px; min-height:27px;
    padding:3px 8px; border:1px solid var(--line); border-radius:8px; background:var(--panel);
    color:var(--sub); font-size:11px; font-weight:650; overflow:hidden;
    transition:transform var(--duration-fast) var(--ease-smooth-out),background-color var(--duration-fast);
}
.location:active:not(:disabled) { transform:scale(.97); background:var(--accent-soft); }
.location::before { content:""; flex:none; width:6px; height:6px; border-radius:50%; background:#8092ad; }
.location[data-located=true]::before { background:var(--switch-on); box-shadow:0 0 0 2px var(--accent-soft); }
.location:disabled { opacity:1; }
.location span { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.sheet {
    position:absolute; z-index:2; top:0; left:50%; transform:translate3d(-50%,var(--sheet-y,30vh),0);
    width:min(calc(100% - 16px),580px); height:calc(100% - var(--sheet-y,30vh)); border-radius:29px 29px 0 0; overflow:hidden;
    display:flex; flex-direction:column;
    border:1px solid #ffffffdb;
    background:radial-gradient(ellipse 92% 128px at 50% 0,#edf4ffac,transparent),linear-gradient(172deg,#fafdfff0 0,#fffffffb 135px,#fff 275px);
    -webkit-backdrop-filter:blur(24px) saturate(1.22); backdrop-filter:blur(24px) saturate(1.22);
    box-shadow:
        inset 0 1px 0 #fff,
        0 0 0 1px #293e6622,
        0 -3px 15px #182a4824,
        0 -17px 42px -15px #1b284c62,
        0 20px 56px -12px #2939544b;
}
.sheet-grab {
    position:relative; display:grid; place-items:center; flex:none; width:100%; height:40px; padding:0; border:0;
    background:transparent; color:var(--sub); touch-action:none; cursor:grab;
}
.sheet-grab:active { cursor:grabbing; }
.sheet-grab:focus-visible { outline-offset:-4px; }
.grip { display:block; width:36px; height:4px; border-radius:5px; background:var(--switch-off); transition:transform var(--duration-fast) var(--ease-smooth-out); }
.sheet-grab:active .grip { transform:scaleX(1.16); }
.sheet-action { position:absolute; right:var(--gutter); top:0; line-height:40px; font-size:11px; font-weight:680; color:var(--quiet); }
.sheet-action::after {
    content:""; display:inline-block; width:5px; height:5px; margin-left:5px; border:solid currentColor;
    border-width:1px 1px 0 0; transform:translateY(1px) rotate(-45deg);
    transition:transform var(--duration-fast) var(--ease-smooth-out);
}
.sheet[data-position=expanded] .sheet-action::after { transform:translateY(-2px) rotate(135deg); }
.sheet-scroll {
    flex:1 1 0; min-height:0; overflow-y:auto; overscroll-behavior:contain; padding:0 var(--gutter) 14px; scrollbar-width:none;
    scroll-padding-top:55px;
    transition:opacity var(--duration-fast) var(--ease-smooth-out);
}
.sheet-scroll::-webkit-scrollbar { display:none; }
.sheet[data-position=peek] .sheet-scroll { overflow:hidden; }
.sheet-options {
    flex:none; display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:8px; align-items:center;
    background:linear-gradient(180deg,#fcfdff,var(--footer)); border-top:1px solid var(--line);
    padding:9px var(--gutter) max(9px,env(safe-area-inset-bottom));
    box-shadow:0 -8px 19px #3349670b;
    transition:opacity var(--duration-fast) var(--ease-smooth-out),transform var(--duration-fast) var(--ease-smooth-out);
}
.sheet[data-position=peek] .sheet-scroll,.sheet[data-position=peek] .sheet-options { opacity:0; pointer-events:none; }
.sheet[data-position=peek] .sheet-options { transform:translateY(8px); }
.sheet-options .privacy { justify-content:space-between; gap:5px; }
.sheet-options .button { gap:7px; color:var(--accent); background:var(--accent-soft); border-color:transparent; }
.privacy input {
    appearance:none; -webkit-appearance:none; position:relative; width:34px; height:20px; border:0;
    border-radius:15px; background:var(--switch-off); box-shadow:inset 0 1px 2px #10233c30; cursor:pointer;
    transition:background-color var(--duration-fast) var(--ease-smooth-out);
}
.privacy input:checked { background:var(--switch-on); }
.privacy input::after {
    content:""; position:absolute; top:2px; left:2px; width:16px; height:16px; border-radius:50%;
    background:#fff; box-shadow:0 1px 3px #10233c38; transition:transform var(--duration-fast) var(--ease-smooth-out);
}
.privacy input:checked::after { transform:translateX(14px); }
.copy-icon { width:15px; height:15px; position:relative; }
.copy-icon::before,.copy-icon::after { content:""; position:absolute; width:9px; height:10px; border:1.3px solid currentColor; border-radius:2.5px; }
.copy-icon::before { top:0; right:0; opacity:.5; }
.copy-icon::after { bottom:0; left:0; background:var(--accent-soft); }
.copy-icon::before,.copy-icon::after,.copy-check { transition:opacity var(--duration-fast),transform var(--duration-fast) var(--ease-smooth-out); }
.copy-check {
    position:absolute; left:4px; top:0; width:7px; height:12px; border:solid var(--good); border-width:0 2px 2px 0;
    opacity:0; transform:rotate(45deg) scale(.6);
}
#copy[data-copied=true] .copy-icon::before,#copy[data-copied=true] .copy-icon::after { opacity:0; transform:scale(.7); }
#copy[data-copied=true] .copy-check { opacity:1; transform:rotate(45deg) scale(1); }
#copy[data-copied=true] #copy-label { color:var(--good); }
#copy-label { transition:color var(--duration-fast); }
.hero { --signal:var(--quiet); --score-color:var(--quiet); display:grid; gap:14px; padding:2px 0 17px; }
.hero[data-tone=good] { --signal:var(--good); }
.hero[data-tone=fair] { --signal:var(--warn); }
.hero[data-tone=poor] { --signal:var(--bad); }
.identity { display:flex; gap:10px; justify-content:space-between; align-items:flex-start; }
.identity>div { min-width:0; }
.identity h1 { font-size:clamp(19px,5.5vw,24px); line-height:1.18; font-weight:780; letter-spacing:-.026em; overflow-wrap:anywhere; }
.identity-meta { display:flex; flex-wrap:wrap; row-gap:2px; column-gap:7px; margin-top:4px; color:var(--sub); font-size:11px; min-width:0; }
.identity-meta>* { overflow-wrap:anywhere; min-width:0; }
.identity-meta>*:empty,.identity-meta:not(:has(> :not(:empty))) { display:none; }
.identity .location { margin-top:5px; }
.address { font:600 11px/1.45 ui-monospace,Consolas,monospace; }
.status {
    display:inline-flex; gap:5px; align-items:center; flex:none; color:var(--quiet); background:var(--panel); border-radius:7px;
    padding:4px 6px; font-size:10px; font-weight:720; white-space:nowrap;
    transition:color var(--duration-fast),background-color var(--duration-fast);
}
.status::before { content:""; width:5px; height:5px; border-radius:50%; background:currentColor; }
.status[data-state=running] { color:var(--warn); background:var(--warn-bg); }
.status[data-state=complete] { color:var(--good); background:var(--good-bg); }
.status[data-state=failed] { color:var(--bad); background:var(--bad-bg); }
.hero-main { display:grid; grid-template-columns:clamp(96px,29.5vw,126px) minmax(0,1fr); gap:clamp(11px,4.2vw,21px); align-items:center; }
.ring {
    position:relative; display:grid; place-items:center; width:100%; aspect-ratio:1; border-radius:50%;
    background:var(--ring-well);
    box-shadow:0 6px 15px var(--ring-shadow),inset 0 1px 1px var(--ring-lip);
    isolation:isolate;
}
.ring::before {
    content:""; position:absolute; inset:4px; border-radius:50%;
    box-shadow:inset 0 2px 3px var(--ring-shadow),inset 0 -1px 1px var(--ring-lip);
}
.ring::after {
    content:""; position:absolute; inset:19px; border-radius:50%;
    background:radial-gradient(ellipse at 35% 17%,var(--ring-top),var(--ring-bottom));
    box-shadow:0 1px 4px var(--ring-shadow),inset 0 1px 1px var(--ring-lip);
    z-index:2;
}
.ring-arc { position:absolute; inset:4px; z-index:1; width:calc(100% - 8px); height:calc(100% - 8px); overflow:visible; }
.ring-arc circle { fill:none; stroke-width:15; }
.ring-arc .ring-track { stroke:transparent; filter:drop-shadow(0 2px 2px var(--ring-shadow)); }
.ring-arc .ring-progress {
    stroke:var(--score-color); stroke-dasharray:100; stroke-dashoffset:100;
    stroke-linecap:butt; transform:rotate(-90deg); transform-origin:50% 50%;
    filter:drop-shadow(0 2px 2px var(--ring-shadow));
}
.ring-readout { position:relative; z-index:3; text-align:center; line-height:1.08; }
.ring-value {
    display:block; font-size:clamp(31px,9.4vw,42px); font-weight:820; letter-spacing:-.055em; color:var(--score-color); font-variant-numeric:tabular-nums;
    text-shadow:0 -1px var(--digit-light),0 1px var(--digit-shadow),0 3px 5px var(--digit-shadow);
}
.hero-stats { display:grid; gap:4px; min-width:0; }
.hero-stats>div { display:grid; grid-template-columns:auto minmax(0,1fr); align-items:baseline; gap:6px; }
.hero-stats dt { display:flex; align-items:center; gap:6px; min-width:max-content; color:var(--sub); font-size:11px; }
.hero-stats dd { font-size:12px; text-align:right; font-weight:750; color:var(--ink); font-variant-numeric:tabular-nums; }
.hero-stats dd { opacity:.65; transform:translateY(3px); transition:opacity var(--duration-fast),transform var(--duration-fast) var(--ease-smooth-out); }
.hero[data-scored] .hero-stats dd { opacity:1; transform:none; }
.metric-dot,.legend i { width:7px; height:7px; border-radius:50%; flex:none; background:var(--signal); }
.metric-dot.risk { background:#8669ce; }
.metric-dot.confidence { background:#387bea; }
.metric-dot.sources { background:#7c8ca9; }
.hero-stats .grade { color:var(--signal); }
.legend { display:flex; flex-wrap:wrap; gap:3px 8px; color:var(--sub); font-size:10px; margin-top:8px; }
.legend span { display:inline-flex; align-items:center; gap:4px; white-space:nowrap; }
.legend i { width:6px; height:6px; }
.legend .good { background:#29a56b; }.legend .fair { background:#d39228; }.legend .poor { background:#dd6572; }
.workspace { min-width:0; }
.tabs {
    display:grid; grid-template-columns:repeat(4,minmax(0,1fr)); gap:3px; padding:3px; margin-bottom:12px;
    position:sticky; top:0; z-index:3; border:1px solid var(--line); border-radius:13px; background:var(--tab-track);
    box-shadow:inset 0 1px 2px #3b53700e,0 4px 8px #ffffffce;
}
.tabs::before {
    content:""; position:absolute; inset:3px auto 3px 3px; width:calc(25% - 3.75px); pointer-events:none;
    transform:translateX(calc(var(--tab-index,0) * (100% + 3px))); border-radius:10px;
    background:var(--surface); box-shadow:0 1px 4px #284a7620,0 0 0 1px #2949730a;
    transition:transform var(--duration-slow) var(--ease-smooth-out);
}
.tab {
    position:relative; min-height:39px; border:0; border-radius:8px; color:var(--sub);
    background:transparent; font-weight:700; transition:color var(--duration-fast);
}
.tab[aria-pressed=true] { color:var(--accent); }
.setup { border-bottom:1px solid var(--line); margin-bottom:10px; }
.disclosure-toggle {
    display:flex; align-items:center; gap:8px; width:100%; min-height:42px; padding:0;
    border:0; background:none; color:var(--ink); font-weight:680; text-align:left; font-size:13px;
}
.disclosure-toggle::after {
    content:""; border-right:1.5px solid currentColor; border-bottom:1.5px solid currentColor; width:6px; height:6px;
    transform:translateY(-2px) rotate(45deg); margin-right:3px; transition:transform var(--duration-fast) var(--ease-smooth-out);
}
[data-open=true]>.disclosure-toggle::after { transform:translateY(2px) rotate(225deg); }
.disclosure-panel { display:grid; grid-template-rows:0fr; transition:grid-template-rows var(--duration-slow) var(--ease-smooth-out); }
.disclosure-content {
    min-height:0; overflow:hidden; opacity:0; transform:translateY(-4px);
    transition:opacity var(--duration-fast),transform var(--duration-slow) var(--ease-smooth-out);
}
[data-open=true]>.disclosure-panel { grid-template-rows:1fr; }
[data-open=true]>.disclosure-panel>.disclosure-content { opacity:1; transform:none; }
.progress-detail,.modules-count { margin-left:auto; color:var(--sub); font-weight:520; font-size:11px; font-variant-numeric:tabular-nums; }
.progress-track { height:2px; background:var(--line); border-radius:8px; overflow:hidden; opacity:0; transition:opacity var(--duration-slow); }
.progress-track[data-running] { opacity:1; }
.progress-track::after { content:""; display:block; background:#7aa8ee; width:100%; height:100%; transform-origin:left; transform:scaleX(var(--fraction,0)); transition:transform var(--duration-fast) var(--ease-smooth-out); }
.controls { padding:9px 0 12px; }
.controls .primary { width:100%; }
.presets { display:grid; grid-template-columns:repeat(3,minmax(0,1fr)); gap:6px; }
.preset { display:grid; align-content:center; justify-items:center; gap:2px; width:100%; padding:6px 3px; min-height:48px; border:1px solid var(--line); border-radius:10px; background:var(--panel); color:var(--ink); }
.preset strong { font-size:13px; }
.preset span { display:none; }
.preset[aria-pressed=true] { border-color:var(--accent); color:var(--accent); background:var(--accent-soft); }
.modules { margin:6px 0; }
.choices { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:0 8px; }
.module-group { padding:0; border:0; margin:4px 0 9px; min-width:0; }
.module-group legend { color:var(--sub); font-weight:700; font-size:12px; }
.choice { display:flex; gap:7px; align-items:center; min-height:36px; font-size:12px; overflow-wrap:anywhere; cursor:pointer; }
.category-head { display:flex; justify-content:space-between; align-items:center; gap:8px; margin:4px 0 10px; }
.category-head h2 { font-size:16px; font-weight:760; letter-spacing:-.022em; }
.category-head .button { min-height:34px; padding:4px 7px; font-size:11px; color:var(--accent); border-color:transparent; background:var(--accent-soft); }
.empty,.result-card { min-width:0; background:var(--surface); border:1px solid var(--line); border-radius:14px; }
.empty { padding:14px; color:var(--sub); }
.cards { display:grid; gap:10px; }
.result-card { padding:13px; box-shadow:0 3px 10px #263d6210; }
.result-head { display:flex; justify-content:space-between; align-items:baseline; gap:8px; margin-bottom:10px; }
.result-head h3 { font-size:14px; line-height:1.35; }
.result-time { color:var(--sub); font-size:10px; font-variant-numeric:tabular-nums; text-align:right; flex:none; }
.result-body { position:relative; min-width:0; overflow-wrap:anywhere; }
.result-detail { min-width:0; overflow-x:auto; }
.skeleton { height:56px; border-radius:10px; background:var(--panel); animation:breathe 1s ease-in-out infinite alternate; }
.skeleton-exit { position:absolute; inset:0 0 auto; pointer-events:none; animation:none; }
.result-body.has-result:not(.result-in) { opacity:0; }
.result-in { animation:arrive var(--duration-slow) var(--ease-smooth-out) both; }
@keyframes breathe { from { opacity:.48; } to { opacity:1; } }
@keyframes arrive { from { opacity:0; transform:translateY(7px); } to { opacity:1; transform:none; } }
.chart { background:linear-gradient(160deg,var(--panel),#fcfdff); border-radius:13px; border:1px solid var(--line); padding:13px; margin-bottom:12px; }
.chart-title { font-size:14px; font-weight:780; }
.chart-note { font-size:12px; color:var(--sub); margin-top:8px; }
.throughput-plot { display:grid; grid-template-columns:36px 1fr; gap:7px; }
.throughput-axis { display:flex; flex-direction:column; justify-content:space-between; height:108px; margin-top:31px; color:var(--sub); font-size:11px; text-align:right; }
.throughput { display:grid; grid-template-columns:1fr 1fr; gap:13px; text-align:center; padding-top:8px; }
.throughput-column { display:grid; justify-items:center; gap:4px; min-width:0; }
.throughput-column strong { font-size:13px; font-variant-numeric:tabular-nums; }
.throughput-column span { color:var(--sub); font-size:12px; }
.throughput-track { width:100%; height:108px; display:flex; justify-content:center; align-items:end; border-bottom:1px solid var(--line); background:linear-gradient(transparent calc(50% - .5px),var(--line) 50%,transparent calc(50% + .5px)); }
.throughput-fill {
    width:min(44%,58px); height:100%; border-radius:5px 5px 0 0; background:linear-gradient(100deg,var(--series-0),var(--accent));
    transform:scaleY(0); transform-origin:bottom; box-shadow:inset 2px 0 #ffffff3d;
    transition:transform var(--duration-slow) var(--ease-smooth-out);
}
.graph-in .throughput-fill { transform:scaleY(var(--ratio)); transition-duration:760ms; }
.throughput-column:nth-child(2) .throughput-fill { background:linear-gradient(var(--series-1),var(--accent)); }
.latency-chart { display:block; width:100%; height:165px; margin:5px 0; }
.chart-legend { list-style:none; display:grid; gap:5px; padding:0; }
.chart-legend li { display:flex; justify-content:space-between; flex-wrap:wrap; gap:4px 12px; color:var(--sub); font-size:12px; }
.series-name { color:var(--ink); font-weight:700; }
.series-name::before { content:""; display:inline-block; margin-right:7px; width:8px; height:8px; border-radius:50%; background:var(--series-0); }
.series-1 .series-name::before { background:var(--series-1); }
.series-2 .series-name::before { background:var(--series-2); }
.ipq-kpi-grid,.ipq-grid3,.ipq-fgrid,.ipq-sc-grid { display:grid; grid-template-columns:repeat(auto-fit,minmax(min(100%,152px),1fr)); gap:8px; margin-bottom:10px; }
.ipq-kpi,.ipq-fcard,.ipq-sc,.ipq-score-row,.ipq-banner { padding:10px 12px; border:1px solid var(--line); border-radius:11px; background:var(--panel); }
.ipq-kpi-l,.ipq-kpi-s,.ipq-fcard-c,.ipq-sc-r,.ipq-banner-sub,.ipq-note { font-size:12px; color:var(--sub); }
.ipq-kpi-v { font-size:18px; font-weight:780; font-variant-numeric:tabular-nums; }
.ipq-v-sm { font-size:14px; }
.ipq-unit { font-size:12px; }
.ipq-kv-list { border:1px solid var(--line); border-radius:11px; margin-bottom:10px; overflow:hidden; }
.ipq-kv { display:grid; grid-template-columns:minmax(76px,1fr) minmax(0,2.6fr); align-items:baseline; gap:10px; padding:7px 10px; border-bottom:1px solid var(--line); }
.ipq-kv:last-child { border-bottom:none; }
.ipq-k { color:var(--sub); font-size:12px; }
.ipq-v { text-align:right; font-weight:620; font-size:13px; }
.ipq-subhead { color:var(--accent); margin:12px 0 5px; font-weight:780; }
.ipq-sc { display:grid; grid-template-columns:8px minmax(0,1fr); align-items:baseline; gap:2px 7px; }
.ipq-sc-n { font-weight:700; }
.ipq-sc-r { grid-column:2; }
.ipq-dot { width:7px; height:7px; border-radius:50%; display:inline-block; }
.ipq-dot-yes { background:var(--good); } .ipq-dot-warn { background:var(--warn); } .ipq-dot-no { background:var(--bad); }
.ipq-banner { margin-bottom:10px; }
.ipq-warn { background:var(--warn-bg); color:var(--warn); border-radius:10px; padding:8px 11px; font-weight:630; margin-top:7px; }
.ipq-note { margin-top:8px; }
.ipq-tbl { width:100%; border-collapse:collapse; font-size:13px; }
.ipq-tbl th,.ipq-tbl td { text-align:left; padding:7px 6px; border-bottom:1px solid var(--line); vertical-align:top; overflow-wrap:normal; }
.ipq-tbl th { color:var(--sub); font-size:12px; }
.ipq-tbl tr:last-child td { border:0; }
.ipq-td-r { text-align:right !important; white-space:nowrap; }
.ipq-badge,.ipq-chip { display:inline-block; font-size:11px; font-weight:740; padding:2px 7px; border-radius:6px; }
.ipq-b-ok { background:var(--good-bg); color:var(--good); }
.ipq-b-warn { background:var(--warn-bg); color:var(--warn); }
.ipq-b-bad { background:var(--bad-bg); color:var(--bad); }
.ipq-b-muted { background:var(--panel); color:var(--sub); }
.ipq-chip-wrap,.ipq-score-top,.ipq-fcard-h,.ipq-score-row { display:flex; align-items:baseline; flex-wrap:wrap; gap:6px 10px; }
.ipq-chip-wrap { margin-bottom:8px; }
.ipq-score-top,.ipq-fcard-h,.ipq-score-row { justify-content:space-between; font-weight:700; }
.ipq-score-list { display:grid; gap:8px; }
.ipq-score-top,.ipq-score-row .ipq-bar { flex:0 0 100%; }
.ipq-bar { height:6px; border-radius:999px; background:var(--line); overflow:hidden; }
.ipq-kpi .ipq-bar { margin:5px 0; }
.ipq-bar-f,.ipq-bar i {
    display:block; height:100%; border-radius:inherit; transform-origin:left; transform:scaleX(0);
    transition:transform var(--duration-fast) var(--ease-smooth-out);
}
.graph-in .ipq-bar-f,.graph-in i { transform:scaleX(1); transition-duration:620ms; }
.ipq-f-ok { background:var(--good); } .ipq-f-warn { background:var(--warn); } .ipq-f-bad { background:var(--bad); }
.ipq-accent,.ipq-link { color:var(--accent); }
.ipq-txt-ok,.ipq-good { color:var(--good); } .ipq-txt-warn { color:var(--warn); } .ipq-txt-bad { color:var(--bad); } .ipq-txt-muted { color:var(--sub); }
.announcement { color:var(--sub); font-size:12px; margin-top:7px; min-height:1.4em; }
.copy-buffer { position:fixed; opacity:0; inset:0 auto auto 0; }

@media(max-width:360px) {
    .button,.privacy { padding-left:8px; padding-right:8px; }
    .hero-stats dd { font-size:11px; }
}
@media(prefers-reduced-motion:reduce) {
    *,*::before,*::after { animation:none !important; transition:none !important; }
}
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
    <main class="sheet" id="sheet">
        <button class="sheet-grab" id="sheet-grab" type="button" aria-controls="sheet-scroll" aria-expanded="true" aria-label="检测面板，拖动或使用上下方向键调整高度">
            <span class="grip" aria-hidden="true"></span>
            <span class="sheet-action" id="sheet-action">展开面板</span>
        </button>
        <div class="sheet-scroll" id="sheet-scroll">
        <section class="hero" id="hero" aria-label="节点测量总览">
            <header class="identity">
                <div>
                    <h1 id="node">节点检测</h1>
                    <div class="identity-meta">
                        <bdi class="address" id="address"></bdi>
                        <span id="network-name"></span>
                    </div>
                    <button class="location" id="location-focus" type="button" title="定位出口估算位置" disabled>
                        <span id="location">等待出口检测</span>
                    </button>
                </div>
                <span class="status" id="status" data-state="idle" role="status">待检测</span>
            </header>
            <div class="hero-main">
                <div class="ring" id="ring" role="group" aria-label="出口质量待测量">
                    <svg class="ring-arc" viewBox="0 0 116 116" aria-hidden="true">
                        <circle class="ring-track" cx="58" cy="58" r="50" pathLength="100"></circle>
                        <circle class="ring-progress" id="ring-progress" cx="58" cy="58" r="50" pathLength="100"></circle>
                    </svg>
                    <div class="ring-readout" aria-hidden="true"><strong class="ring-value" id="quality">—</strong></div>
                </div>
                <div>
                <dl class="hero-stats">
                    <div><dt><i class="metric-dot" aria-hidden="true"></i>质量评级</dt><dd class="grade" id="grade">待测量</dd></div>
                    <div><dt><i class="metric-dot risk" aria-hidden="true"></i>综合风险</dt><dd id="risk">—</dd></div>
                    <div><dt><i class="metric-dot confidence" aria-hidden="true"></i>数据可信度</dt><dd id="confidence">—</dd></div>
                    <div><dt><i class="metric-dot sources" aria-hidden="true"></i>情报源</dt><dd id="coverage">—</dd></div>
                </dl>
                    <div class="legend" aria-label="圆环颜色说明">
                        <span><i class="good" aria-hidden="true"></i>优质</span><span><i class="fair" aria-hidden="true"></i>常规</span><span><i class="poor" aria-hidden="true"></i>风险偏高</span>
                    </div>
                </div>
            </div>
        </section>
        <nav class="tabs" id="tabs" aria-label="检测分类"></nav>
        <section class="setup" id="setup">
            <button class="disclosure-toggle" id="setup-toggle" type="button" aria-expanded="false" aria-controls="setup-panel">检测方案 <span class="progress-detail" id="progress-detail">选择预设或模块</span></button>
            <div class="progress-track" id="progress" role="progressbar" aria-label="模块检测进度" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0"></div>
            <div class="disclosure-panel" id="setup-panel" inert><div class="disclosure-content">
            <div class="controls">
                <div class="presets">
                    <button class="preset" data-preset="fast" type="button"><strong>快速概览</strong><span>出口、风险、黑名单</span></button>
                    <button class="preset" data-preset="ai" type="button"><strong>服务检测</strong><span>AI、流媒体与地区</span></button>
                    <button class="preset" data-preset="full" type="button"><strong>深度检测</strong><span>含测速与网络探针</span></button>
                </div>
                <div class="modules" id="modules">
                    <button class="disclosure-toggle" id="modules-toggle" type="button" aria-expanded="false" aria-controls="modules-panel">自选模块 <span class="modules-count" id="modules-count"></span></button>
                    <div class="disclosure-panel" id="modules-panel" inert><div class="disclosure-content">
                        <div class="choices" id="choices"></div>
                    </div></div>
                </div>
                <button class="button primary" id="run" type="button">重新检测</button>
            </div>
            </div></div>
        </section>
        <section class="workspace" id="results">
            <div class="category-head">
                <h2 id="category-title">出口与归属</h2>
                <button class="button" id="run-category" type="button">仅检测概览</button>
            </div>
            <div class="cards" id="cards"></div>
            <div class="empty" id="empty"><p id="empty-message"></p></div>
            <p class="announcement" id="announcement" role="status"></p>
        </section>
        </div>
        <footer class="sheet-options" id="sheet-options" aria-label="报告选项">
            <label class="privacy">隐藏 IP<input type="checkbox" role="switch" id="mask"></label>
            <button class="button" id="copy" type="button" disabled>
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
                "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; img-src data:; base-uri 'none'; form-action 'none'",
                "Referrer-Policy": "no-referrer",
                "X-Content-Type-Options": "nosniff",
            },
            body: html,
        },
    });
}
