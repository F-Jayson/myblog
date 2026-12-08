(() => {
    "use strict";

    if (window.__jaysonAccountThemeInit) return;
    window.__jaysonAccountThemeInit = true;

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
    const ROTATE_INTERVAL_MS = 22000;
    const PRELOAD_TIMEOUT_MS = 9000;
    const STORAGE_COLOR_KEY = "jayson-auth-color-mode";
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
        root.classList.toggle("dark", isDark);
        root.classList.toggle("jayson-theme-dark", isDark);
        root.classList.toggle("jayson-theme-light", !isDark);
        root.classList.toggle("pf-v5-theme-dark", isDark);
        root.setAttribute("data-jayson-theme", isDark ? "dark" : "light");
    };

    // Synchronously apply theme to prevent FOUC
    applyColorTheme(getEffectiveTheme());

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
                if (img.naturalWidth === 0) {
                    fail();
                    return;
                }
                if (typeof img.decode === "function") {
                    img.decode().then(done, done);
                } else {
                    done();
                }
            };
            img.onerror = fail;
            img.src = url;
        });

    const svgIcon = (paths) => {
        const ns = "http://www.w3.org/2000/svg";
        const svg = document.createElementNS(ns, "svg");
        svg.setAttribute("viewBox", "0 0 24 24");
        svg.setAttribute("width", "17");
        svg.setAttribute("height", "17");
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
            svgIcon([["path", { d: "M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z" }]]),
        blog: () =>
            svgIcon([
                ["path", { d: "M3 10.5 12 3l9 7.5" }],
                ["path", { d: "M5 9.5V20h5v-6h4v6h5V9.5" }],
            ]),
    };

    const setBtnIcon = (btn, iconFn, label) => {
        if (!btn) return;
        btn.replaceChildren(iconFn());
        btn.title = label;
        btn.setAttribute("aria-label", label);
    };

    let slidesEl = null;
    let currentUrl = "";
    let localIndex = 0;
    let isLoading = false;
    let consecutiveLiveFailures = 0;
    let rotateTimer = null;
    let nextBtn = null;
    let themeBtn = null;

    const syncControls = () => {
        if (themeBtn) {
            const isDark = getEffectiveTheme() === "dark";
            const label = isDark
                ? t("切换为浅色主题", "Switch to light theme")
                : t("切换为深色主题", "Switch to dark theme");
            setBtnIcon(themeBtn, isDark ? ICONS.sun : ICONS.moon, label);
            themeBtn.setAttribute("aria-pressed", String(isDark));
        }
        if (nextBtn) {
            nextBtn.classList.toggle("is-spinning", isLoading);
            nextBtn.disabled = isLoading;
        }
    };

    darkMedia.addEventListener("change", () => {
        if (!readStorage(localStorage, STORAGE_COLOR_KEY)) {
            applyColorTheme(getEffectiveTheme());
            syncControls();
        }
    });

    const showWallpaper = (url, immediate) => {
        if (!url || !slidesEl) return;
        if (url === currentUrl) return;
        currentUrl = url;
        writeStorage(sessionStorage, SESSION_WP_URL_KEY, url);

        const existing = slidesEl.querySelector(".hero-image-current");
        if (immediate || !existing || reduceMotionMedia.matches) {
            if (existing) {
                existing.style.backgroundImage = cssUrl(url);
            } else {
                const slide = document.createElement("div");
                slide.className = "hero-image hero-image-current";
                slide.style.backgroundImage = cssUrl(url);
                slidesEl.replaceChildren(slide);
            }
            return;
        }

        const nextSlide = document.createElement("div");
        nextSlide.className = "hero-image hero-image-current is-crossfading";
        nextSlide.style.backgroundImage = cssUrl(url);
        existing.classList.remove("hero-image-current", "is-crossfading");
        existing.classList.add("hero-image-outgoing");
        slidesEl.appendChild(nextSlide);

        window.setTimeout(() => {
            if (existing.parentNode) existing.remove();
            nextSlide.classList.remove("is-crossfading");
        }, 1160);
    };

    const pickNextLocalUrl = () => {
        if (!localUrls.length) return "";
        localIndex = (localIndex + 1) % localUrls.length;
        writeStorage(sessionStorage, SESSION_WP_INDEX_KEY, String(localIndex));
        return localUrls[localIndex];
    };

    const advanceWallpaper = async (preferLive = true) => {
        if (isLoading || !slidesEl) return;
        isLoading = true;
        syncControls();

        try {
            const shouldTryLive =
                preferLive && (consecutiveLiveFailures < 2 || localIndex % 3 === 0);
            if (shouldTryLive) {
                try {
                    const liveUrl = `${LIVE_WALLPAPER_API}?t=${Date.now()}&r=${Math.random().toString(36).slice(2, 8)}`;
                    await preloadImage(liveUrl);
                    consecutiveLiveFailures = 0;
                    showWallpaper(liveUrl, false);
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
                    /* ignore decode error */
                }
                showWallpaper(fallbackUrl, false);
            }
        } finally {
            isLoading = false;
            syncControls();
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
        if (document.hidden || reduceMotionMedia.matches) return;
        rotateTimer = window.setInterval(() => {
            if (!document.hidden) void advanceWallpaper(true);
        }, ROTATE_INTERVAL_MS);
    };

    const createHero = () => {
        const hero = document.createElement("div");
        hero.className = "jayson-account-hero";
        hero.setAttribute("aria-hidden", "true");

        slidesEl = document.createElement("div");
        slidesEl.className = "hero-slides";
        const initialSlide = document.createElement("div");
        initialSlide.className = "hero-image hero-image-current";
        slidesEl.appendChild(initialSlide);

        const scrim = document.createElement("div");
        scrim.className = "hero-scrim";

        const waves = document.createElement("div");
        waves.className = "hero-waves";
        waves.innerHTML =
            '<svg viewBox="0 24 150 28" preserveAspectRatio="none" shape-rendering="geometricPrecision">' +
            '<defs><path id="jayson-acct-wave" d="M-160 44c30 0 58-18 88-18s58 18 88 18 58-18 88-18 58 18 88 18v48h-352z"/></defs>' +
            '<g><use class="wave-layer wave-layer-one" href="#jayson-acct-wave" x="48" y="0"/>' +
            '<use class="wave-layer wave-layer-two" href="#jayson-acct-wave" x="48" y="3"/>' +
            '<use class="wave-layer wave-layer-three" href="#jayson-acct-wave" x="48" y="5"/>' +
            '<use class="wave-layer wave-layer-four" href="#jayson-acct-wave" x="48" y="7"/></g></svg>';

        hero.append(slidesEl, scrim, waves);
        document.body.prepend(hero);
    };

    const createMastheadControls = () => {
        const wrap = document.createElement("div");
        wrap.className = "jayson-acct-controls";
        wrap.setAttribute("role", "group");
        wrap.setAttribute("aria-label", t("页面外观控制", "Appearance controls"));

        nextBtn = document.createElement("button");
        nextBtn.type = "button";
        nextBtn.className = "jayson-acct-btn";
        setBtnIcon(nextBtn, ICONS.next, t("切换壁纸", "Next wallpaper"));
        nextBtn.addEventListener("click", () => {
            void advanceWallpaper(true);
            startRotation();
        });

        themeBtn = document.createElement("button");
        themeBtn.type = "button";
        themeBtn.className = "jayson-acct-btn";
        themeBtn.addEventListener("click", () => {
            const nextTheme = getEffectiveTheme() === "dark" ? "light" : "dark";
            writeStorage(localStorage, STORAGE_COLOR_KEY, nextTheme);
            applyColorTheme(nextTheme);
            syncControls();
        });

        const blogLink = document.createElement("a");
        blogLink.href = BLOG_HOME_URL;
        blogLink.className = "jayson-acct-btn";
        blogLink.rel = "noopener";
        setBtnIcon(blogLink, ICONS.blog, t("返回 Jayson's Blog", "Back to Jayson's Blog"));

        wrap.append(nextBtn, themeBtn, blogLink);
        syncControls();
        return wrap;
    };

    const attachControlsToMasthead = () => {
        const masthead = document.querySelector(".pf-v5-c-masthead");
        if (!masthead || masthead.querySelector(".jayson-acct-controls")) return Boolean(masthead);
        masthead.appendChild(createMastheadControls());
        return true;
    };

    const mount = () => {
        if (!document.body || slidesEl) return;
        applyColorTheme(getEffectiveTheme());
        createHero();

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
            (savedUrl.startsWith("https://") ||
                savedUrl.startsWith(window.location.origin) ||
                savedUrl.startsWith("/"))
                ? savedUrl
                : "";

        if (validSavedUrl) {
            if (fallbackInitial) {
                slidesEl.style.backgroundImage = cssUrl(fallbackInitial);
                slidesEl.style.backgroundPosition = "center 35%";
                slidesEl.style.backgroundSize = "cover";
            }
            showWallpaper(validSavedUrl, true);
        } else if (fallbackInitial) {
            showWallpaper(fallbackInitial, true);
            if (!reduceMotionMedia.matches) {
                window.setTimeout(() => {
                    if (!document.hidden) void advanceWallpaper(true);
                }, 500);
            }
        }

        // Attach controls into React-rendered Masthead when it appears
        if (!attachControlsToMasthead()) {
            const bodyObserver = new MutationObserver(() => {
                if (attachControlsToMasthead()) {
                    bodyObserver.disconnect();
                }
            });
            bodyObserver.observe(document.body, { childList: true, subtree: true });
        }

        // Guard PatternFly dark class when user explicitly selected light/dark
        const htmlObserver = new MutationObserver(() => {
            const saved = readStorage(localStorage, STORAGE_COLOR_KEY);
            if (saved === "dark" || saved === "light") {
                const wantDark = saved === "dark";
                if (document.documentElement.classList.contains("pf-v5-theme-dark") !== wantDark) {
                    document.documentElement.classList.toggle("pf-v5-theme-dark", wantDark);
                }
            }
        });
        htmlObserver.observe(document.documentElement, {
            attributes: true,
            attributeFilter: ["class"],
        });

        document.addEventListener("visibilitychange", () => {
            if (document.hidden) stopRotation();
            else startRotation();
        });

        startRotation();
    };

    if (document.readyState === "loading") {
        document.addEventListener("DOMContentLoaded", mount, { once: true });
    } else {
        mount();
    }
})();
