(() => {
    "use strict";

    if (window.__jaysonAuthUiInit) return;
    window.__jaysonAuthUiInit = true;

    const LOCAL_WALLPAPERS = [
        "wallpapers/d1.avif",
        "wallpapers/d2.avif",
        "wallpapers/d3.avif",
        "wallpapers/d4.avif",
        "wallpapers/d5.avif",
        "wallpapers/d6.avif",
    ];
    const LIVE_WALLPAPER_API = "https://blog.fjayson.com/api/wallpaper";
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

    let themeBtn = null;
    let wpNextBtn = null;

    const syncThemeButton = () => {
        if (!themeBtn) return;
        const isDark = getEffectiveTheme() === "dark";
        const label = isDark
            ? t("切换为浅色主题", "Switch to light theme")
            : t("切换为深色主题", "Switch to dark theme");
        themeBtn.setAttribute("aria-pressed", String(isDark));
        themeBtn.setAttribute("aria-label", label);
        themeBtn.title = label;
    };

    const applyColorTheme = (mode) => {
        const root = document.documentElement;
        const isDark = mode === "dark";
        root.classList.toggle("dark", isDark);
        root.classList.toggle("jayson-theme-dark", isDark);
        root.classList.toggle("jayson-theme-light", !isDark);
        root.setAttribute("data-jayson-theme", isDark ? "dark" : "light");
        const meta = document.querySelector('meta[name="theme-color"]');
        if (meta) meta.setAttribute("content", isDark ? "#141821" : "#eef1f8");
        syncThemeButton();
    };

    applyColorTheme(getEffectiveTheme());

    darkMedia.addEventListener("change", () => {
        if (!readStorage(localStorage, STORAGE_COLOR_KEY)) {
            applyColorTheme(getEffectiveTheme());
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

    let slidesEl = null;
    let currentUrl = "";
    let localIndex = 0;
    let isLoading = false;
    let consecutiveLiveFailures = 0;
    let rotateTimer = null;

    const getFadeMs = () => {
        const raw = parseFloat(
            window.getComputedStyle(document.documentElement).getPropertyValue("--hero-fade-ms")
        );
        return Number.isFinite(raw) && raw > 0 ? raw : 1100;
    };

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
        }, getFadeMs() + 60);
    };

    const pickNextLocalUrl = () => {
        if (!localUrls.length) return "";
        localIndex = (localIndex + 1) % localUrls.length;
        writeStorage(sessionStorage, SESSION_WP_INDEX_KEY, String(localIndex));
        return localUrls[localIndex];
    };

    const buildLiveWallpaperUrl = () =>
        `${LIVE_WALLPAPER_API}?t=${Date.now()}&r=${Math.random().toString(36).slice(2, 8)}`;

    const syncWpButton = () => {
        if (!wpNextBtn) return;
        wpNextBtn.classList.toggle("is-spinning", isLoading);
        wpNextBtn.disabled = isLoading;
    };

    const advanceWallpaper = async (preferLive = true) => {
        if (isLoading || !slidesEl) return;
        isLoading = true;
        syncWpButton();

        try {
            const shouldTryLive =
                preferLive && (consecutiveLiveFailures < 2 || localIndex % 3 === 0);

            if (shouldTryLive) {
                try {
                    const liveUrl = buildLiveWallpaperUrl();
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
                    /* apply local wallpaper even if decode rejected */
                }
                showWallpaper(fallbackUrl, false);
            }
        } finally {
            isLoading = false;
            syncWpButton();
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
            if (!document.hidden) {
                void advanceWallpaper(true);
            }
        }, ROTATE_INTERVAL_MS);
    };

    const initLocaleDropdown = () => {
        const dropdown = document.getElementById("kc-locale");
        const trigger = document.getElementById("kc-current-locale-link");
        if (!dropdown || !trigger) return;

        const setOpen = (open) => {
            dropdown.classList.toggle("is-open", open);
            trigger.setAttribute("aria-expanded", String(open));
        };

        trigger.addEventListener("click", (event) => {
            event.preventDefault();
            event.stopPropagation();
            setOpen(!dropdown.classList.contains("is-open"));
        });

        document.addEventListener("click", (event) => {
            if (!dropdown.contains(event.target)) setOpen(false);
        });

        document.addEventListener("keydown", (event) => {
            if (event.key === "Escape" && dropdown.classList.contains("is-open")) {
                setOpen(false);
                trigger.focus();
            }
        });
    };

    const init = () => {
        themeBtn = document.getElementById("jayson-theme-toggle");
        wpNextBtn = document.getElementById("jayson-wp-next");
        slidesEl = document.getElementById("jayson-hero-slides");

        if (themeBtn) {
            themeBtn.addEventListener("click", () => {
                const nextTheme = getEffectiveTheme() === "dark" ? "light" : "dark";
                writeStorage(localStorage, STORAGE_COLOR_KEY, nextTheme);
                applyColorTheme(nextTheme);
            });
            syncThemeButton();
        }

        if (wpNextBtn) {
            wpNextBtn.addEventListener("click", () => {
                void advanceWallpaper(true);
                startRotation();
            });
        }

        initLocaleDropdown();

        if (slidesEl) {
            const storedIndex = Number(readStorage(sessionStorage, SESSION_WP_INDEX_KEY));
            if (Number.isInteger(storedIndex) && storedIndex >= 0 && storedIndex < localUrls.length) {
                localIndex = storedIndex;
            } else if (localUrls.length > 0) {
                localIndex = Math.floor(Math.random() * localUrls.length);
                writeStorage(sessionStorage, SESSION_WP_INDEX_KEY, String(localIndex));
            }

            const fallbackInitial = localUrls[localIndex] || slidesEl.dataset.fallback || "";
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
                        if (!document.hidden) {
                            void advanceWallpaper(true);
                        }
                    }, 500);
                }
            }

            document.addEventListener("visibilitychange", () => {
                if (document.hidden) stopRotation();
                else startRotation();
            });

            startRotation();
        }
    };

    if (document.readyState === "loading") {
        document.addEventListener("DOMContentLoaded", init, { once: true });
    } else {
        init();
    }
})();
