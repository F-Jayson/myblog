(() => {
    "use strict";

    if (window.__jaysonAuthUiInit) return;
    window.__jaysonAuthUiInit = true;

    /* ---------------------------------------------------------------------
     * Storage helpers & shared keys (template.ftl 首屏脚本使用同一批键)
     * ------------------------------------------------------------------- */
    const COLOR_KEY = "jayson-auth-color-mode";
    const HUE_KEY = "jayson-auth-hue";
    const WAVES_KEY = "jayson-auth-waves";
    const SIDEBAR_LEFT_KEY = "jayson-auth-sidebar-left";
    const SIDEBAR_RIGHT_KEY = "jayson-auth-sidebar-right";
    const SESSION_WP_URL_KEY = "jayson-auth-wp-url";
    const SESSION_WP_INDEX_KEY = "jayson-auth-wp-index";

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
    const DEFAULT_HUE = 240;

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

    const isZh = () =>
        /^zh/i.test(document.documentElement.lang || navigator.language || "zh");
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
            /* storage may be blocked in private mode */
        }
    };

    const clampHue = (value) => {
        const parsed = Number(value);
        if (!Number.isFinite(parsed)) return DEFAULT_HUE;
        return Math.min(360, Math.max(0, Math.round(parsed)));
    };

    const darkMedia = window.matchMedia("(prefers-color-scheme: dark)");
    const reduceMotionMedia = window.matchMedia("(prefers-reduced-motion: reduce)");

    /* ---------------------------------------------------------------------
     * Theme (light / dark)
     * ------------------------------------------------------------------- */
    const getEffectiveTheme = () => {
        const saved = readStorage(localStorage, COLOR_KEY);
        if (saved === "dark" || saved === "light") return saved;
        return darkMedia.matches ? "dark" : "light";
    };

    let themeBtn = null;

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
        if (!readStorage(localStorage, COLOR_KEY)) {
            applyColorTheme(getEffectiveTheme());
        }
    });

    /* ---------------------------------------------------------------------
     * Display settings: hue slider, reset, waves toggle
     * ------------------------------------------------------------------- */
    let hueSlider = null;
    let hueValue = null;
    let wavesToggle = null;

    const applyHue = (value) => {
        const hue = clampHue(value);
        document.documentElement.style.setProperty("--hue", String(hue));
        if (hueSlider) hueSlider.value = String(hue);
        if (hueValue) hueValue.textContent = String(hue);
        return hue;
    };

    const setHue = (value) => {
        const hue = applyHue(value);
        writeStorage(localStorage, HUE_KEY, String(hue));
    };

    const syncWavesToggle = (enabled) => {
        document.documentElement.classList.toggle("jayson-waves-off", !enabled);
        if (wavesToggle) {
            wavesToggle.setAttribute("aria-pressed", String(enabled));
        }
    };

    const applySavedWaves = () => {
        const saved = readStorage(localStorage, WAVES_KEY);
        syncWavesToggle(saved !== "off");
    };

    applyHue(readStorage(localStorage, HUE_KEY) ?? DEFAULT_HUE);
    applySavedWaves();

    /* ---------------------------------------------------------------------
     * Wallpaper carousel (local wallpapers + live API with local fallback)
     * ------------------------------------------------------------------- */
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
            window
                .getComputedStyle(document.documentElement)
                .getPropertyValue("--hero-fade-ms")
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

    let wpNextBtn = null;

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

    /* ---------------------------------------------------------------------
     * Dropdowns: navbar "more" + Keycloak locale switch
     * ------------------------------------------------------------------- */
    const initDropdown = (dropdownId, triggerId) => {
        const dropdown = document.getElementById(dropdownId);
        const trigger = document.getElementById(triggerId);
        if (!dropdown || !trigger) return null;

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

        return { dropdown, trigger, setOpen };
    };

    /* ---------------------------------------------------------------------
     * Display settings panel
     * ------------------------------------------------------------------- */
    let settingsPanel = null;
    let settingsBtn = null;

    const setSettingsOpen = (open) => {
        if (!settingsPanel || !settingsBtn) return;
        settingsPanel.hidden = !open;
        settingsBtn.setAttribute("aria-expanded", String(open));
        settingsBtn.classList.toggle("is-active", open);
    };

    const initSettingsPanel = () => {
        settingsPanel = document.getElementById("jayson-settings-panel");
        settingsBtn = document.getElementById("jayson-settings-toggle");
        hueSlider = document.getElementById("jayson-hue-slider");
        hueValue = document.getElementById("jayson-hue-value");
        wavesToggle = document.getElementById("jayson-waves-toggle");
        const hueReset = document.getElementById("jayson-hue-reset");
        if (!settingsPanel || !settingsBtn) return;

        setSettingsOpen(false);

        settingsBtn.addEventListener("click", (event) => {
            event.stopPropagation();
            setSettingsOpen(settingsPanel.hidden);
        });

        document.addEventListener("click", (event) => {
            if (settingsPanel.hidden) return;
            if (settingsPanel.contains(event.target)) return;
            if (settingsBtn.contains(event.target)) return;
            setSettingsOpen(false);
        });

        document.addEventListener("keydown", (event) => {
            if (event.key === "Escape" && !settingsPanel.hidden) {
                setSettingsOpen(false);
                settingsBtn.focus();
            }
        });

        if (hueSlider) {
            applyHue(readStorage(localStorage, HUE_KEY) ?? DEFAULT_HUE);
            hueSlider.addEventListener("input", (event) => {
                setHue(event.target.value);
            });
            hueSlider.addEventListener("change", (event) => {
                setHue(event.target.value);
            });
        }

        if (hueReset) {
            hueReset.addEventListener("click", () => {
                setHue(DEFAULT_HUE);
            });
        }

        if (wavesToggle) {
            syncWavesToggle(readStorage(localStorage, WAVES_KEY) !== "off");
            wavesToggle.addEventListener("click", () => {
                const next = wavesToggle.getAttribute("aria-pressed") !== "true";
                syncWavesToggle(next);
                writeStorage(localStorage, WAVES_KEY, next ? "on" : "off");
            });
        }
    };

    /* ---------------------------------------------------------------------
     * Mobile drawer
     * ------------------------------------------------------------------- */
    const initMobileDrawer = () => {
        const overlay = document.getElementById("jayson-mobile-overlay");
        const openBtn = document.getElementById("jayson-mobile-open");
        const closeBtn = document.getElementById("jayson-mobile-close");
        if (!overlay || !openBtn) return;

        const setOpen = (open) => {
            overlay.hidden = !open;
            document.body.classList.toggle("jayson-drawer-open", open);
            openBtn.setAttribute("aria-expanded", String(open));
            if (open && closeBtn) closeBtn.focus();
        };

        setOpen(false);
        openBtn.addEventListener("click", () => setOpen(true));
        if (closeBtn) closeBtn.addEventListener("click", () => setOpen(false));
        overlay.addEventListener("click", (event) => {
            if (event.target === overlay) setOpen(false);
        });
        document.addEventListener("keydown", (event) => {
            if (event.key === "Escape" && !overlay.hidden) setOpen(false);
        });
    };

    /* ---------------------------------------------------------------------
     * Sidebars collapse + back-to-top (persisted in localStorage)
     * ------------------------------------------------------------------- */
    const initSidebarControls = () => {
        const grid = document.querySelector(".site-grid");
        const leftBtn = document.getElementById("jayson-toggle-left");
        const rightBtn = document.getElementById("jayson-toggle-right");
        if (!grid) return;

        const setCollapsed = (side, collapsed, persist) => {
            const className = side === "left" ? "collapse-left" : "collapse-right";
            grid.classList.toggle(className, collapsed);
            const btn = side === "left" ? leftBtn : rightBtn;
            if (btn) {
                const expanded = !collapsed;
                btn.setAttribute("aria-expanded", String(expanded));
                const collapseLabel = side === "left"
                    ? t("收起左侧栏", "Collapse left sidebar")
                    : t("收起右侧栏", "Collapse right sidebar");
                const expandLabel = side === "left"
                    ? t("展开左侧栏", "Expand left sidebar")
                    : t("展开右侧栏", "Expand right sidebar");
                const label = collapsed ? expandLabel : collapseLabel;
                btn.title = label;
                btn.setAttribute("aria-label", label);
                btn.dataset.collapsed = String(collapsed);
            }
            if (persist) {
                writeStorage(
                    localStorage,
                    side === "left" ? SIDEBAR_LEFT_KEY : SIDEBAR_RIGHT_KEY,
                    collapsed ? "closed" : "open"
                );
            }
        };

        setCollapsed("left", readStorage(localStorage, SIDEBAR_LEFT_KEY) === "closed", false);
        setCollapsed("right", readStorage(localStorage, SIDEBAR_RIGHT_KEY) === "closed", false);

        if (leftBtn) {
            leftBtn.addEventListener("click", () => {
                setCollapsed("left", !grid.classList.contains("collapse-left"), true);
            });
        }
        if (rightBtn) {
            rightBtn.addEventListener("click", () => {
                setCollapsed("right", !grid.classList.contains("collapse-right"), true);
            });
        }

        const topBtn = document.getElementById("jayson-scroll-top");
        if (topBtn) {
            const syncVisible = () => {
                topBtn.hidden = window.scrollY <= 400;
            };
            syncVisible();
            window.addEventListener("scroll", syncVisible, { passive: true });
            topBtn.addEventListener("click", () => {
                window.scrollTo({
                    top: 0,
                    behavior: reduceMotionMedia.matches ? "auto" : "smooth",
                });
            });
        }
    };

    /* ---------------------------------------------------------------------
     * Monthly calendar (highlights today)
     * ------------------------------------------------------------------- */
    const renderCalendar = () => {
        const host = document.getElementById("jayson-calendar");
        if (!host) return;
        const label = host.querySelector("b");
        const grid = host.querySelector(".calendar-grid");
        if (!grid) return;

        const now = new Date();
        const year = now.getFullYear();
        const month = now.getMonth();
        const today = now.getDate();
        const firstWeekday = new Date(year, month, 1).getDay();
        const daysInMonth = new Date(year, month + 1, 0).getDate();
        const weekdays = isZh() ? "日一二三四五六".split("") : ["S", "M", "T", "W", "T", "F", "S"];

        if (label) {
            label.textContent = isZh()
                ? `${year} 年 ${month + 1} 月`
                : new Intl.DateTimeFormat("en", { year: "numeric", month: "long" }).format(now);
        }

        grid.replaceChildren();
        for (const day of weekdays) {
            const head = document.createElement("span");
            head.textContent = day;
            grid.appendChild(head);
        }

        for (let i = 0; i < firstWeekday; i += 1) {
            const filler = document.createElement("i");
            filler.className = "is-outside";
            grid.appendChild(filler);
        }

        for (let day = 1; day <= daysInMonth; day += 1) {
            const cell = document.createElement("i");
            cell.textContent = String(day);
            if (day === today) cell.className = "today";
            grid.appendChild(cell);
        }
    };

    /* ---------------------------------------------------------------------
     * Boot
     * ------------------------------------------------------------------- */
    const init = () => {
        themeBtn = document.getElementById("jayson-theme-toggle");
        wpNextBtn = document.getElementById("jayson-wp-next");
        slidesEl = document.getElementById("jayson-hero-slides");

        if (themeBtn) {
            themeBtn.addEventListener("click", () => {
                const nextTheme = getEffectiveTheme() === "dark" ? "light" : "dark";
                writeStorage(localStorage, COLOR_KEY, nextTheme);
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

        initDropdown("jayson-more-dropdown", "jayson-more-toggle");
        initDropdown("kc-locale", "kc-current-locale-link");
        initSettingsPanel();
        initMobileDrawer();
        initSidebarControls();
        renderCalendar();

        if (slidesEl) {
            const storedIndex = Number(readStorage(sessionStorage, SESSION_WP_INDEX_KEY));
            if (
                Number.isInteger(storedIndex) &&
                storedIndex >= 0 &&
                storedIndex < localUrls.length
            ) {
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
