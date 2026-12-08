(() => {
    "use strict";

    if (window.__jaysonAuthUiInit) return;
    window.__jaysonAuthUiInit = true;

    /* ---------------------------------------------------------------------
     * Storage helpers & shared keys (template.ftl / blog-shell.ftl 首屏脚本使用同一批键)
     * ------------------------------------------------------------------- */
    const COLOR_KEY = "jayson-auth-color-mode";
    const HUE_KEY = "jayson-auth-hue";
    const WAVES_KEY = "jayson-auth-waves";
    const WALLPAPER_KEY = "jayson-auth-wallpaper";
    const CARD_BORDER_KEY = "jayson-auth-card-border";
    const CARD_FOLLOW_KEY = "jayson-auth-card-follow";
    const CAROUSEL_KEY = "jayson-auth-carousel";
    const CAROUSEL_INTERVAL_KEY = "jayson-auth-carousel-interval";
    const GRADIENT_KEY = "jayson-auth-gradient";
    const SAKURA_KEY = "jayson-auth-sakura";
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
    const DEFAULT_HUE = 240;
    const DEFAULT_CAROUSEL_INTERVAL_SEC = 22;
    const MIN_CAROUSEL_INTERVAL_SEC = 15;
    const MAX_CAROUSEL_INTERVAL_SEC = 120;
    const PRELOAD_TIMEOUT_MS = 9000;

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

    const clampInterval = (value) => {
        const parsed = Number(value);
        if (!Number.isFinite(parsed)) return DEFAULT_CAROUSEL_INTERVAL_SEC;
        return Math.min(
            MAX_CAROUSEL_INTERVAL_SEC,
            Math.max(MIN_CAROUSEL_INTERVAL_SEC, Math.round(parsed))
        );
    };

    const root = document.documentElement;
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
        const isDark = mode === "dark";
        root.classList.toggle("dark", isDark);
        root.classList.toggle("pf-v5-theme-dark", isDark);
        root.setAttribute("data-jayson-theme", isDark ? "dark" : "light");
        const meta = document.querySelector('meta[name="theme-color"]');
        if (meta) meta.setAttribute("content", isDark ? "#080f0c" : "#e9f1ed");
        syncThemeButton();
    };

    applyColorTheme(getEffectiveTheme());

    darkMedia.addEventListener("change", () => {
        if (!readStorage(localStorage, COLOR_KEY)) {
            applyColorTheme(getEffectiveTheme());
        }
    });

    /* ---------------------------------------------------------------------
     * Appearance: hue slider + card style toggles
     * ------------------------------------------------------------------- */
    let hueSlider = null;
    let hueValue = null;

    const applyHue = (value) => {
        const hue = clampHue(value);
        root.style.setProperty("--hue", String(hue));
        if (hueSlider) hueSlider.value = String(hue);
        if (hueValue) hueValue.textContent = String(hue);
        return hue;
    };

    const setHue = (value) => {
        const hue = applyHue(value);
        writeStorage(localStorage, HUE_KEY, String(hue));
    };

    applyHue(readStorage(localStorage, HUE_KEY) ?? DEFAULT_HUE);

    let cardBorderToggle = null;
    let cardFollowToggle = null;

    const applyCardBorder = (enabled) => {
        root.classList.toggle("card-enhanced", enabled);
        if (cardBorderToggle) cardBorderToggle.setAttribute("aria-pressed", String(enabled));
    };

    const applyCardFollow = (enabled) => {
        root.classList.toggle("card-follow-theme", enabled);
        if (cardFollowToggle) cardFollowToggle.setAttribute("aria-pressed", String(enabled));
    };

    applyCardBorder(readStorage(localStorage, CARD_BORDER_KEY) === "on");
    applyCardFollow(readStorage(localStorage, CARD_FOLLOW_KEY) === "on");

    /* ---------------------------------------------------------------------
     * Wallpaper mode / waves / gradient
     * ------------------------------------------------------------------- */
    const WALLPAPER_MODES = ["banner", "full", "none"];
    let wavesToggle = null;
    let gradientToggle = null;

    const applyWallpaperMode = (mode) => {
        const next = WALLPAPER_MODES.includes(mode) ? mode : "banner";
        root.classList.remove("wallpaper-banner", "wallpaper-full", "wallpaper-none");
        root.classList.add("wallpaper-" + next);
        for (const button of document.querySelectorAll("[data-wallpaper-mode]")) {
            button.classList.toggle("selected", button.dataset.wallpaperMode === next);
        }
        return next;
    };

    const setWallpaperMode = (mode) => {
        const applied = applyWallpaperMode(mode);
        writeStorage(localStorage, WALLPAPER_KEY, applied);
        if (applied === "none") stopRotation();
        else if (carouselEnabled()) startRotation();
    };

    const syncWavesToggle = (enabled) => {
        root.classList.toggle("jayson-waves-off", !enabled);
        if (wavesToggle) wavesToggle.setAttribute("aria-pressed", String(enabled));
    };

    const setWaves = (enabled) => {
        syncWavesToggle(enabled);
        writeStorage(localStorage, WAVES_KEY, enabled ? "on" : "off");
    };

    const syncGradientToggle = (enabled) => {
        root.classList.toggle("gradient-disabled", !enabled);
        if (gradientToggle) gradientToggle.setAttribute("aria-pressed", String(enabled));
    };

    const setGradient = (enabled) => {
        syncGradientToggle(enabled);
        writeStorage(localStorage, GRADIENT_KEY, enabled ? "on" : "off");
    };

    applyWallpaperMode(readStorage(localStorage, WALLPAPER_KEY) || "banner");
    syncWavesToggle(readStorage(localStorage, WAVES_KEY) !== "off");
    syncGradientToggle(readStorage(localStorage, GRADIENT_KEY) !== "off");

    /* ---------------------------------------------------------------------
     * Sakura effect (soft falling petals, respects prefers-reduced-motion)
     * ------------------------------------------------------------------- */
    let sakuraLayer = null;
    let sakuraToggle = null;

    const buildSakura = () => {
        if (sakuraLayer) return sakuraLayer;
        sakuraLayer = document.createElement("div");
        sakuraLayer.className = "sakura-layer";
        sakuraLayer.setAttribute("aria-hidden", "true");
        document.body.appendChild(sakuraLayer);
        return sakuraLayer;
    };

    const renderSakura = () => {
        const layer = buildSakura();
        layer.replaceChildren();
        if (reduceMotionMedia.matches) return;
        const count = window.innerWidth < 767 ? 12 : 20;
        for (let index = 0; index < count; index += 1) {
            const petal = document.createElement("i");
            petal.style.left = `${(index * 17 + 3) % 100}%`;
            petal.style.width = `${0.7 + (index % 4) * 0.18}rem`;
            petal.style.opacity = String(0.4 + (index % 5) * 0.1);
            petal.style.animationDuration = `${9 + (index % 6) * 1.3}s`;
            petal.style.animationDelay = `${(index % 8) * -1.4}s`;
            layer.appendChild(petal);
        }
    };

    const applySakura = (enabled) => {
        const layer = enabled ? buildSakura() : sakuraLayer;
        if (enabled) renderSakura();
        else if (layer) layer.replaceChildren();
        if (sakuraToggle) sakuraToggle.setAttribute("aria-pressed", String(enabled));
    };

    const setSakura = (enabled) => {
        applySakura(enabled);
        writeStorage(localStorage, SAKURA_KEY, enabled ? "on" : "off");
    };

    applySakura(readStorage(localStorage, SAKURA_KEY) === "on");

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
                .getComputedStyle(root)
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

    /* ---------------------------------------------------------------------
     * Carousel controls (toggle + interval slider)
     * ------------------------------------------------------------------- */
    let carouselToggle = null;
    let carouselIntervalInput = null;
    let carouselIntervalValue = null;
    let carouselIntervalRow = null;

    const carouselEnabled = () => readStorage(localStorage, CAROUSEL_KEY) === "on";
    const carouselIntervalSeconds = () =>
        clampInterval(readStorage(localStorage, CAROUSEL_INTERVAL_KEY) ?? DEFAULT_CAROUSEL_INTERVAL_SEC);

    const syncCarouselControls = () => {
        const enabled = carouselEnabled();
        if (carouselToggle) carouselToggle.setAttribute("aria-pressed", String(enabled));
        if (carouselIntervalRow) carouselIntervalRow.hidden = !enabled;
        const seconds = carouselIntervalSeconds();
        if (carouselIntervalInput) carouselIntervalInput.value = String(seconds);
        if (carouselIntervalValue) carouselIntervalValue.textContent = `${seconds}s`;
    };

    const stopRotation = () => {
        if (rotateTimer != null) {
            window.clearInterval(rotateTimer);
            rotateTimer = null;
        }
    };

    const startRotation = () => {
        stopRotation();
        if (!carouselEnabled()) return;
        if (root.classList.contains("wallpaper-none")) return;
        if (document.hidden || reduceMotionMedia.matches) return;
        rotateTimer = window.setInterval(() => {
            if (!document.hidden) {
                void advanceWallpaper(true);
            }
        }, carouselIntervalSeconds() * 1000);
    };

    /* ---------------------------------------------------------------------
     * Dropdowns: navbar "more" + Keycloak locale switch
     * 悬停 160ms 防抖关闭 + 透明桥接，保证鼠标从按钮移入菜单时不会瞬间消失
     * ------------------------------------------------------------------- */
    const HOVER_CLOSE_DELAY_MS = 160;

    const initDropdown = (dropdownId, triggerId) => {
        const dropdown = document.getElementById(dropdownId);
        const trigger = document.getElementById(triggerId);
        if (!dropdown || !trigger) return null;

        const menu =
            dropdown.querySelector(":scope > .dropdown-menu") ||
            document.getElementById(trigger.getAttribute("aria-controls") || "");
        let closeTimer = null;
        let openedByHover = false;

        const setOpen = (open) => {
            if (closeTimer != null) {
                window.clearTimeout(closeTimer);
                closeTimer = null;
            }
            dropdown.classList.toggle("is-open", open);
            trigger.setAttribute("aria-expanded", String(open));
            if (!open) openedByHover = false;
        };

        const scheduleClose = () => {
            if (closeTimer != null) window.clearTimeout(closeTimer);
            closeTimer = window.setTimeout(() => {
                closeTimer = null;
                setOpen(false);
            }, HOVER_CLOSE_DELAY_MS);
        };

        trigger.addEventListener("click", (event) => {
            event.preventDefault();
            event.stopPropagation();
            const isOpen = dropdown.classList.contains("is-open");
            // 悬停已经展开时，第一次点击只把菜单“钉住”，避免点一下就被关掉。
            if (isOpen && openedByHover) {
                openedByHover = false;
                return;
            }
            setOpen(!isOpen);
        });

        // 鼠标悬停即展开（与博客一致），离开后延迟 160ms 关闭。
        dropdown.addEventListener("pointerenter", (event) => {
            if (event.pointerType !== "mouse") return;
            if (menu) {
                menu.style.pointerEvents = "auto";
            }
            if (!dropdown.classList.contains("is-open")) {
                openedByHover = true;
                setOpen(true);
            }
        });

        dropdown.addEventListener("pointerleave", (event) => {
            if (event.pointerType !== "mouse") return;
            if (!openedByHover) return;
            scheduleClose();
        });

        if (menu) {
            menu.addEventListener("pointerenter", (event) => {
                if (event.pointerType !== "mouse") return;
                if (closeTimer != null) {
                    window.clearTimeout(closeTimer);
                    closeTimer = null;
                }
            });
            menu.addEventListener("pointerleave", (event) => {
                if (event.pointerType !== "mouse") return;
                if (!openedByHover) return;
                scheduleClose();
            });
            menu.addEventListener("click", () => {
                if (openedByHover) setOpen(false);
            });
        }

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
     * Display settings panel (外观 / 壁纸 / 特效 三个 Tab)
     * ------------------------------------------------------------------- */
    let settingsPanel = null;
    let settingsBtn = null;
    let settingsCloseTimer = null;
    let settingsOpenedByHover = false;

    const setSettingsOpen = (open) => {
        if (!settingsPanel || !settingsBtn) return;
        if (settingsCloseTimer != null) {
            window.clearTimeout(settingsCloseTimer);
            settingsCloseTimer = null;
        }
        settingsPanel.hidden = !open;
        settingsBtn.setAttribute("aria-expanded", String(open));
        settingsBtn.classList.toggle("is-active", open);
        if (!open) settingsOpenedByHover = false;
    };

    const selectSettingsTab = (name) => {
        if (!settingsPanel) return;
        for (const button of settingsPanel.querySelectorAll("[data-settings-tab]")) {
            const selected = button.dataset.settingsTab === name;
            button.classList.toggle("selected", selected);
            button.setAttribute("aria-selected", String(selected));
        }
        for (const panel of settingsPanel.querySelectorAll("[data-settings-panel]")) {
            panel.hidden = panel.dataset.settingsPanel !== name;
        }
    };

    const initSettingsPanel = () => {
        settingsPanel = document.getElementById("jayson-settings-panel");
        settingsBtn = document.getElementById("jayson-settings-toggle");
        if (!settingsPanel || !settingsBtn) return;

        hueSlider = document.getElementById("jayson-hue-slider");
        hueValue = document.getElementById("jayson-hue-value");
        wavesToggle = document.getElementById("jayson-waves-toggle");
        gradientToggle = document.getElementById("jayson-gradient-toggle");
        cardBorderToggle = document.getElementById("jayson-card-border-toggle");
        cardFollowToggle = document.getElementById("jayson-card-follow-toggle");
        carouselToggle = document.getElementById("jayson-carousel-toggle");
        carouselIntervalInput = document.getElementById("jayson-carousel-interval");
        carouselIntervalValue = document.getElementById("jayson-carousel-interval-value");
        carouselIntervalRow = document.getElementById("jayson-carousel-interval-row");
        sakuraToggle = document.getElementById("jayson-sakura-toggle");

        setSettingsOpen(false);

        settingsBtn.addEventListener("click", (event) => {
            event.stopPropagation();
            const isOpen = !settingsPanel.hidden;
            // 悬停已经展开时，第一次点击只把面板“钉住”。
            if (isOpen && settingsOpenedByHover) {
                settingsOpenedByHover = false;
                return;
            }
            setSettingsOpen(!isOpen);
        });

        settingsBtn.addEventListener("pointerenter", (event) => {
            if (event.pointerType !== "mouse") return;
            if (settingsCloseTimer != null) {
                window.clearTimeout(settingsCloseTimer);
                settingsCloseTimer = null;
            }
            if (settingsPanel.hidden) {
                settingsOpenedByHover = true;
                setSettingsOpen(true);
            }
        });

        const scheduleSettingsClose = () => {
            if (!settingsOpenedByHover) return;
            if (settingsCloseTimer != null) window.clearTimeout(settingsCloseTimer);
            settingsCloseTimer = window.setTimeout(() => {
                settingsCloseTimer = null;
                setSettingsOpen(false);
            }, 220);
        };

        settingsBtn.addEventListener("pointerleave", (event) => {
            if (event.pointerType !== "mouse") return;
            scheduleSettingsClose();
        });
        settingsPanel.addEventListener("pointerenter", (event) => {
            if (event.pointerType !== "mouse") return;
            if (settingsCloseTimer != null) {
                window.clearTimeout(settingsCloseTimer);
                settingsCloseTimer = null;
            }
        });
        settingsPanel.addEventListener("pointerleave", (event) => {
            if (event.pointerType !== "mouse") return;
            scheduleSettingsClose();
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

        for (const button of settingsPanel.querySelectorAll("[data-settings-tab]")) {
            button.addEventListener("click", () => selectSettingsTab(button.dataset.settingsTab));
        }
        selectSettingsTab("appearance");

        if (hueSlider) {
            applyHue(readStorage(localStorage, HUE_KEY) ?? DEFAULT_HUE);
            hueSlider.addEventListener("input", (event) => setHue(event.target.value));
            hueSlider.addEventListener("change", (event) => setHue(event.target.value));
        }

        const hueReset = document.getElementById("jayson-hue-reset");
        if (hueReset) hueReset.addEventListener("click", () => setHue(DEFAULT_HUE));

        const cardReset = document.getElementById("jayson-card-reset");
        if (cardReset) {
            cardReset.addEventListener("click", () => {
                applyCardBorder(false);
                applyCardFollow(false);
                writeStorage(localStorage, CARD_BORDER_KEY, "off");
                writeStorage(localStorage, CARD_FOLLOW_KEY, "off");
            });
        }

        if (cardBorderToggle) {
            applyCardBorder(readStorage(localStorage, CARD_BORDER_KEY) === "on");
            cardBorderToggle.addEventListener("click", () => {
                const next = cardBorderToggle.getAttribute("aria-pressed") !== "true";
                applyCardBorder(next);
                writeStorage(localStorage, CARD_BORDER_KEY, next ? "on" : "off");
            });
        }

        if (cardFollowToggle) {
            applyCardFollow(readStorage(localStorage, CARD_FOLLOW_KEY) === "on");
            cardFollowToggle.addEventListener("click", () => {
                const next = cardFollowToggle.getAttribute("aria-pressed") !== "true";
                applyCardFollow(next);
                writeStorage(localStorage, CARD_FOLLOW_KEY, next ? "on" : "off");
            });
        }

        for (const button of settingsPanel.querySelectorAll("[data-wallpaper-mode]")) {
            button.addEventListener("click", () => setWallpaperMode(button.dataset.wallpaperMode));
        }
        applyWallpaperMode(readStorage(localStorage, WALLPAPER_KEY) || "banner");

        const wallpaperReset = document.getElementById("jayson-wallpaper-reset");
        if (wallpaperReset) {
            wallpaperReset.addEventListener("click", () => {
                const mode = applyWallpaperMode("banner");
                writeStorage(localStorage, WALLPAPER_KEY, mode);
                startRotation();
            });
        }

        const wallpaperMiscReset = document.getElementById("jayson-wallpaper-misc-reset");
        if (wallpaperMiscReset) {
            wallpaperMiscReset.addEventListener("click", () => {
                writeStorage(localStorage, CAROUSEL_KEY, "off");
                writeStorage(localStorage, CAROUSEL_INTERVAL_KEY, String(DEFAULT_CAROUSEL_INTERVAL_SEC));
                syncCarouselControls();
                stopRotation();
                setWaves(true);
                setGradient(true);
            });
        }

        if (carouselToggle) {
            carouselToggle.addEventListener("click", () => {
                const next = carouselToggle.getAttribute("aria-pressed") !== "true";
                writeStorage(localStorage, CAROUSEL_KEY, next ? "on" : "off");
                syncCarouselControls();
                if (next) startRotation();
                else stopRotation();
            });
        }

        if (carouselIntervalInput) {
            carouselIntervalInput.addEventListener("input", (event) => {
                const seconds = clampInterval(event.target.value);
                writeStorage(localStorage, CAROUSEL_INTERVAL_KEY, String(seconds));
                if (carouselIntervalValue) carouselIntervalValue.textContent = `${seconds}s`;
                startRotation();
            });
        }

        if (wavesToggle) {
            syncWavesToggle(readStorage(localStorage, WAVES_KEY) !== "off");
            wavesToggle.addEventListener("click", () => {
                setWaves(wavesToggle.getAttribute("aria-pressed") !== "true");
            });
        }

        if (gradientToggle) {
            syncGradientToggle(readStorage(localStorage, GRADIENT_KEY) !== "off");
            gradientToggle.addEventListener("click", () => {
                setGradient(gradientToggle.getAttribute("aria-pressed") !== "true");
            });
        }

        const sakuraReset = document.getElementById("jayson-sakura-reset");
        if (sakuraReset) sakuraReset.addEventListener("click", () => setSakura(false));

        if (sakuraToggle) {
            applySakura(readStorage(localStorage, SAKURA_KEY) === "on");
            sakuraToggle.addEventListener("click", () => {
                setSakura(sakuraToggle.getAttribute("aria-pressed") !== "true");
            });
        }

        syncCarouselControls();
    };

    /* ---------------------------------------------------------------------
     * Account console masthead: 头像 + 昵称 合并为博客同款 .account-entry
     * ------------------------------------------------------------------- */
    const alignAccountMasthead = () => {
        if (document.body?.dataset?.pageId !== "account") return;

        const masthead = document.querySelector(".pf-v5-c-masthead");
        if (!masthead) return;

        // 用户名下拉按钮：非 kebab（pf-m-plain）且带文本的 menu-toggle
        const toggles = Array.from(masthead.querySelectorAll("button.pf-v5-c-menu-toggle"));
        const nameToggle = toggles.find(
            (button) => !button.classList.contains("pf-m-plain") && (button.textContent || "").trim()
        );
        if (!nameToggle) return;

        // Keycloak Account v3 顶栏里的独立头像元素
        const avatarCandidate =
            masthead.querySelector("img.pf-v5-c-avatar") ||
            masthead.querySelector(".pf-v5-c-avatar") ||
            masthead.querySelector("[class*='avatar'] img") ||
            masthead.querySelector("img[class*='avatar']");

        if (avatarCandidate) {
            const wrap = document.createElement("span");
            wrap.className = "jayson-masthead-avatar";
            const avatarItem = avatarCandidate.closest(
                ".pf-v5-c-toolbar__item, .pf-v5-c-toolbar__group"
            );
            wrap.appendChild(avatarCandidate);
            nameToggle.insertBefore(wrap, nameToggle.firstChild);
            // 头像已并入按钮，隐藏右侧独立的头像工具栏项。
            if (avatarItem && !avatarItem.querySelector(".pf-v5-c-menu-toggle")) {
                avatarItem.hidden = true;
                avatarItem.setAttribute("aria-hidden", "true");
            }
        }

        // 昵称文本包一层 span，便于截断与两端对齐。
        if (!nameToggle.querySelector(".pf-v5-c-menu-toggle__text")) {
            const textNodes = Array.from(nameToggle.childNodes).filter(
                (node) => node.nodeType === 3 && (node.textContent || "").trim()
            );
            for (const node of textNodes) {
                const span = document.createElement("span");
                span.className = "pf-v5-c-menu-toggle__text";
                span.textContent = (node.textContent || "").trim();
                node.replaceWith(span);
            }
        }

        nameToggle.classList.add("jayson-account-entry");
    };

    /* ---------------------------------------------------------------------
     * Mobile drawer
     * ------------------------------------------------------------------- */
    const initMobileDrawer = () => {
        const overlay = document.getElementById("jayson-mobile-overlay");
        const openBtn = document.getElementById("jayson-mobile-open");
        const closeBtn = document.getElementById("jayson-mobile-close");
        if (!overlay || !openBtn) return;

        openBtn.addEventListener("click", () => {
            overlay.showModal();
            document.body.classList.add("jayson-drawer-open");
            openBtn.setAttribute("aria-expanded", "true");
        });
        closeBtn?.addEventListener("click", () => overlay.close());
        overlay.addEventListener("click", (event) => {
            if (event.target === overlay) overlay.close();
        });
        overlay.addEventListener("close", () => {
            document.body.classList.remove("jayson-drawer-open");
            openBtn.setAttribute("aria-expanded", "false");
            openBtn.focus();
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
        if (rightBtn) setCollapsed("right", readStorage(localStorage, SIDEBAR_RIGHT_KEY) === "closed", false);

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
                if (carouselEnabled()) startRotation();
            });
        }

        initDropdown("jayson-more-dropdown", "jayson-more-toggle");
        initDropdown("kc-locale", "kc-current-locale-link");
        initSettingsPanel();
        initMobileDrawer();
        initSidebarControls();
        renderCalendar();
        alignAccountMasthead();

        // Keycloak 账号中心为 React 渲染，顶栏可能稍后挂载，做一次轻量重试。
        if (document.body?.dataset?.pageId === "account") {
            let attempts = 0;
            const retry = window.setInterval(() => {
                attempts += 1;
                alignAccountMasthead();
                if (attempts >= 12 || document.querySelector(".jayson-account-entry")) {
                    window.clearInterval(retry);
                }
            }, 250);
        }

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
