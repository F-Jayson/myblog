(() => {
    "use strict";

    if (window.__jaysonWallpaperThemeInit) return;
    window.__jaysonWallpaperThemeInit = true;

    const LOCAL_WALLPAPERS = [
        "wallpapers/d1.avif",
        "wallpapers/d2.avif",
        "wallpapers/d3.avif",
        "wallpapers/d4.avif",
        "wallpapers/d5.avif",
        "wallpapers/d6.avif",
    ];
    const LIVE_WALLPAPER_API = "https://blog.fjayson.com/api/wallpaper";
    const BLOG_HOME_URL = "https://blog.fjayson.com/";
    const ROTATE_INTERVAL_MS = 25000;
    const PRELOAD_TIMEOUT_MS = 10000;
    const STORAGE_COLOR_KEY = "jayson-auth-color-mode";
    const STORAGE_PAUSED_KEY = "jayson-auth-wp-paused";
    const SESSION_WP_URL_KEY = "jayson-auth-wp-url";
    const SESSION_WP_INDEX_KEY = "jayson-auth-wp-index";

    const scriptEl =
        document.currentScript ||
        document.querySelector('script[src*="wallpaper-theme.js"]');
    const baseHref = (scriptEl && scriptEl.src) || window.location.href;
    const resolveAsset = (rel) => {
        try {
            return new URL("../images/" + rel, baseHref).href;
        } catch {
            return "";
        }
    };
    const localUrls = LOCAL_WALLPAPERS.map(resolveAsset).filter(Boolean);

    const isZh = () => /^zh/i.test(document.documentElement.lang || navigator.language || "zh");
    const t = (zh, en) => (isZh() ? zh : en);

    const readStorage = (store, key) => {
        try {
            return store.getItem(key);
        } catch {
            return null;
        }
    };
    const writeStorage = (store, key, value) => {
        try {
            if (value == null) store.removeItem(key);
            else store.setItem(key, value);
        } catch {
            /* ignore storage restrictions */
        }
    };

    const darkMedia = window.matchMedia("(prefers-color-scheme: dark)");
    const reduceMotionMedia = window.matchMedia("(prefers-reduced-motion: reduce)");

    const getEffectiveTheme = () => {
        const saved = readStorage(localStorage, STORAGE_COLOR_KEY);
        if (saved === "dark" || saved === "light") return saved;
        return darkMedia.matches ? "dark" : "light";
    };

    const applyColorTheme = (mode) => {
        const root = document.documentElement;
        const isDark = mode === "dark";
        root.classList.toggle("jayson-theme-dark", isDark);
        root.classList.toggle("jayson-theme-light", !isDark);
        root.setAttribute("data-jayson-theme", isDark ? "dark" : "light");

        // Synchronize PatternFly v5 dark class used by Keycloak Account Console
        if (document.body && document.body.getAttribute("data-page-id") === "account") {
            root.classList.toggle("pf-v5-theme-dark", isDark);
        } else if (!document.body && window.location.pathname.includes("/account")) {
            root.classList.toggle("pf-v5-theme-dark", isDark);
        }
    };

    // Apply immediately to prevent theme flash
    applyColorTheme(getEffectiveTheme());

    darkMedia.addEventListener("change", () => {
        if (!readStorage(localStorage, STORAGE_COLOR_KEY)) {
            applyColorTheme(getEffectiveTheme());
            syncDockState();
        }
    });

    const cssUrl = (url) => `url("${String(url).replace(/["\\]/g, "\\$&")}")`;

    const preloadImage = (url) =>
        new Promise((resolve, reject) => {
            const img = new Image();
            img.decoding = "async";
            img.referrerPolicy = "no-referrer";
            let settled = false;
            const timer = window.setTimeout(() => {
                if (settled) return;
                settled = true;
                reject(new Error("timeout"));
            }, PRELOAD_TIMEOUT_MS);

            const done = () => {
                if (settled) return;
                settled = true;
                window.clearTimeout(timer);
                resolve(url);
            };
            const fail = () => {
                if (settled) return;
                settled = true;
                window.clearTimeout(timer);
                reject(new Error("load-failed"));
            };

            img.onload = () => {
                if (typeof img.decode === "function") {
                    img.decode().then(done, done);
                } else {
                    done();
                }
            };
            img.onerror = fail;
            img.src = url;
        });

    let stageEl = null;
    let layers = [];
    let activeLayerIndex = 0;
    let currentUrl = "";
    let localIndex = 0;
    let isLoading = false;
    let consecutiveLiveFailures = 0;
    let rotateTimer = null;
    let paused = readStorage(localStorage, STORAGE_PAUSED_KEY) === "true";

    let nextBtn = null;
    let pauseBtn = null;
    let themeBtn = null;

    const svgIcon = (paths) => {
        const ns = "http://www.w3.org/2000/svg";
        const svg = document.createElementNS(ns, "svg");
        svg.setAttribute("viewBox", "0 0 24 24");
        svg.setAttribute("width", "16");
        svg.setAttribute("height", "16");
        svg.setAttribute("fill", "none");
        svg.setAttribute("stroke", "currentColor");
        svg.setAttribute("stroke-width", "2");
        svg.setAttribute("stroke-linecap", "round");
        svg.setAttribute("stroke-linejoin", "round");
        svg.setAttribute("aria-hidden", "true");
        for (const spec of paths) {
            const el = document.createElementNS(ns, spec[0]);
            for (const [k, v] of Object.entries(spec[1])) {
                el.setAttribute(k, v);
            }
            svg.appendChild(el);
        }
        return svg;
    };

    const ICONS = {
        next: () =>
            svgIcon([
                ["path", { d: "M21 12a9 9 0 1 1-2.64-6.36" }],
                ["polyline", { points: "21 3 21 9 15 9" }],
            ]),
        pause: () =>
            svgIcon([
                ["rect", { x: "6", y: "4", width: "4", height: "16", rx: "1" }],
                ["rect", { x: "14", y: "4", width: "4", height: "16", rx: "1" }],
            ]),
        play: () =>
            svgIcon([
                ["polygon", { points: "6 4 20 12 6 20 6 4" }],
            ]),
        sun: () =>
            svgIcon([
                ["circle", { cx: "12", cy: "12", r: "4" }],
                ["path", { d: "M12 2v2" }],
                ["path", { d: "M12 20v2" }],
                ["path", { d: "m4.93 4.93 1.41 1.41" }],
                ["path", { d: "m17.66 17.66 1.41 1.41" }],
                ["path", { d: "M2 12h2" }],
                ["path", { d: "M20 12h2" }],
                ["path", { d: "m6.34 17.66-1.41 1.41" }],
                ["path", { d: "m19.07 4.93-1.41 1.41" }],
            ]),
        moon: () =>
            svgIcon([
                ["path", { d: "M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z" }],
            ]),
        blog: () =>
            svgIcon([
                ["path", { d: "M3 10.5 12 3l9 7.5" }],
                ["path", { d: "M5 9.5V20h5v-6h4v6h5V9.5" }],
            ]),
    };

    const setButtonIcon = (btn, iconFn, label) => {
        if (!btn) return;
        btn.replaceChildren(iconFn());
        btn.title = label;
        btn.setAttribute("aria-label", label);
    };

    const syncDockState = () => {
        if (pauseBtn) {
            const label = paused
                ? t("继续壁纸轮换", "Resume wallpaper rotation")
                : t("暂停壁纸轮换", "Pause wallpaper rotation");
            setButtonIcon(pauseBtn, paused ? ICONS.play : ICONS.pause, label);
            pauseBtn.setAttribute("aria-pressed", String(paused));
        }
        if (themeBtn) {
            const isDark = getEffectiveTheme() === "dark";
            const label = isDark
                ? t("切换为浅色模式", "Switch to light mode")
                : t("切换为深色模式", "Switch to dark mode");
            setButtonIcon(themeBtn, isDark ? ICONS.sun : ICONS.moon, label);
        }
        if (nextBtn) {
            nextBtn.classList.toggle("is-spinning", isLoading);
            nextBtn.disabled = isLoading;
        }
    };

    const showUrl = (url, immediate) => {
        if (!url || !layers.length) return;
        if (url === currentUrl) return;
        currentUrl = url;
        writeStorage(sessionStorage, SESSION_WP_URL_KEY, url);

        if (immediate) {
            layers[activeLayerIndex].style.backgroundImage = cssUrl(url);
            layers[activeLayerIndex].classList.add("is-active");
            layers[1 - activeLayerIndex].classList.remove("is-active");
            return;
        }

        const nextLayerIdx = 1 - activeLayerIndex;
        const incoming = layers[nextLayerIdx];
        const outgoing = layers[activeLayerIndex];
        incoming.style.backgroundImage = cssUrl(url);
        // Force style flush so opacity transition always runs cleanly
        void incoming.offsetWidth;
        incoming.classList.add("is-active");
        outgoing.classList.remove("is-active");
        activeLayerIndex = nextLayerIdx;
    };

    const pickNextLocalUrl = () => {
        if (!localUrls.length) return "";
        localIndex = (localIndex + 1) % localUrls.length;
        writeStorage(sessionStorage, SESSION_WP_INDEX_KEY, String(localIndex));
        return localUrls[localIndex];
    };

    const buildLiveWallpaperUrl = () =>
        `${LIVE_WALLPAPER_API}?t=${Date.now()}&r=${Math.random().toString(36).slice(2, 8)}`;

    const advanceWallpaper = async (preferLive = true) => {
        if (isLoading || !layers.length) return;
        isLoading = true;
        syncDockState();

        try {
            const shouldTryLive =
                preferLive && (consecutiveLiveFailures < 2 || localIndex % 3 === 0);

            if (shouldTryLive) {
                try {
                    const liveUrl = buildLiveWallpaperUrl();
                    await preloadImage(liveUrl);
                    consecutiveLiveFailures = 0;
                    showUrl(liveUrl, false);
                    return;
                } catch {
                    consecutiveLiveFailures += 1;
                }
            }

            const fallbackUrl = pickNextLocalUrl();
            if (fallbackUrl) {
                try {
                    await preloadImage(fallbackUrl);
                } catch {
                    /* apply even if decode failed */
                }
                showUrl(fallbackUrl, false);
            }
        } finally {
            isLoading = false;
            syncDockState();
        }
    };

    const stopRotation = () => {
        if (rotateTimer != null) {
            window.clearInterval(rotateTimer);
            rotateTimer = null;
        }
    };

    const startRotation = () => {
        stopRotation();
        if (paused || document.hidden || reduceMotionMedia.matches) return;
        rotateTimer = window.setInterval(() => {
            if (!document.hidden && !paused) {
                void advanceWallpaper(true);
            }
        }, ROTATE_INTERVAL_MS);
    };

    const mountWallpaperAndDock = () => {
        if (!document.body || stageEl) return;

        // Re-apply color theme now that body exists (ensures account data-page-id sync)
        applyColorTheme(getEffectiveTheme());

        // Create background stage
        stageEl = document.createElement("div");
        stageEl.className = "jayson-wallpaper-stage";
        stageEl.setAttribute("aria-hidden", "true");

        const layerA = document.createElement("div");
        layerA.className = "jayson-wallpaper-layer is-active";
        const layerB = document.createElement("div");
        layerB.className = "jayson-wallpaper-layer";
        const scrim = document.createElement("div");
        scrim.className = "jayson-wallpaper-scrim";

        stageEl.append(layerA, layerB, scrim);
        document.body.prepend(stageEl);
        layers = [layerA, layerB];

        // Pick immediate initial wallpaper (seamless across Login -> Register -> Account)
        const storedIndex = Number(readStorage(sessionStorage, SESSION_WP_INDEX_KEY));
        if (Number.isInteger(storedIndex) && storedIndex >= 0 && storedIndex < localUrls.length) {
            localIndex = storedIndex;
        } else if (localUrls.length > 0) {
            localIndex = Math.floor(Math.random() * localUrls.length);
            writeStorage(sessionStorage, SESSION_WP_INDEX_KEY, String(localIndex));
        }

        const fallbackInitial = localUrls[localIndex] || "";
        const savedUrl = readStorage(sessionStorage, SESSION_WP_URL_KEY);
        const validSavedUrl =
            savedUrl &&
            (savedUrl.startsWith("https://") || savedUrl.startsWith(window.location.origin) || savedUrl.startsWith("/"))
                ? savedUrl
                : "";

        if (validSavedUrl) {
            // Paint local fallback behind saved URL so there is zero blank flash
            if (fallbackInitial) {
                stageEl.style.backgroundImage = cssUrl(fallbackInitial);
            }
            showUrl(validSavedUrl, true);
        } else if (fallbackInitial) {
            showUrl(fallbackInitial, true);
            // Upgrade smoothly to a live blog wallpaper right after initial paint
            if (!reduceMotionMedia.matches) {
                window.setTimeout(() => {
                    if (!paused && !document.hidden) {
                        void advanceWallpaper(true);
                    }
                }, 450);
            }
        }

        // Create floating glass corner controls matching blog.fjayson.com
        const dock = document.createElement("div");
        dock.className = "jayson-corner-dock";
        dock.setAttribute("role", "toolbar");
        dock.setAttribute("aria-label", t("页面外观控制", "Appearance controls"));

        nextBtn = document.createElement("button");
        nextBtn.type = "button";
        nextBtn.className = "jayson-dock-btn";
        setButtonIcon(nextBtn, ICONS.next, t("切换下一张壁纸", "Next wallpaper"));
        nextBtn.addEventListener("click", () => {
            void advanceWallpaper(true);
            startRotation();
        });

        pauseBtn = document.createElement("button");
        pauseBtn.type = "button";
        pauseBtn.className = "jayson-dock-btn";
        pauseBtn.addEventListener("click", () => {
            paused = !paused;
            writeStorage(localStorage, STORAGE_PAUSED_KEY, String(paused));
            if (paused) stopRotation();
            else startRotation();
            syncDockState();
        });

        themeBtn = document.createElement("button");
        themeBtn.type = "button";
        themeBtn.className = "jayson-dock-btn";
        themeBtn.addEventListener("click", () => {
            const nextTheme = getEffectiveTheme() === "dark" ? "light" : "dark";
            writeStorage(localStorage, STORAGE_COLOR_KEY, nextTheme);
            applyColorTheme(nextTheme);
            syncDockState();
        });

        const blogLink = document.createElement("a");
        blogLink.href = BLOG_HOME_URL;
        blogLink.className = "jayson-dock-btn";
        blogLink.rel = "noopener";
        setButtonIcon(blogLink, ICONS.blog, t("返回 Jayson's Blog", "Back to Jayson's Blog"));

        dock.append(nextBtn, pauseBtn, themeBtn, blogLink);
        document.body.appendChild(dock);
        syncDockState();

        // Guard PatternFly's dark-mode class if user explicitly chose a theme
        if (document.body.getAttribute("data-page-id") === "account") {
            const observer = new MutationObserver(() => {
                const saved = readStorage(localStorage, STORAGE_COLOR_KEY);
                if (saved === "dark" || saved === "light") {
                    const wantDark = saved === "dark";
                    if (document.documentElement.classList.contains("pf-v5-theme-dark") !== wantDark) {
                        document.documentElement.classList.toggle("pf-v5-theme-dark", wantDark);
                    }
                }
            });
            observer.observe(document.documentElement, {
                attributes: true,
                attributeFilter: ["class"],
            });
        }

        document.addEventListener("visibilitychange", () => {
            if (document.hidden) stopRotation();
            else startRotation();
        });

        startRotation();
    };

    if (document.readyState === "loading") {
        document.addEventListener("DOMContentLoaded", mountWallpaperAndDock, { once: true });
    } else {
        mountWallpaperAndDock();
    }
})();
