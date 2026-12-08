<#import "blog-messages.ftl" as messages>
<#assign blogOrigin = "https://blog.fjayson.com">
<#function text key>
    <#return labels[key]>
</#function>

<#macro appearance>
    <#-- 首屏就恢复主题 & 主题色相，避免闪烁；与 wallpaper-theme.js 共用存储键 -->
    <script>
        (function () {
            var root = document.documentElement;
            var read = function (key) {
                try { return localStorage.getItem(key); } catch (e) { return null; }
            };
            var savedTheme = read("jayson-auth-color-mode");
            var dark = savedTheme === "dark" || savedTheme === "light"
                ? savedTheme === "dark"
                : window.matchMedia("(prefers-color-scheme: dark)").matches;
            root.classList.toggle("dark", dark);
            root.classList.toggle("pf-v5-theme-dark", dark);
            root.setAttribute("data-jayson-theme", dark ? "dark" : "light");
            var hue = parseInt(read("jayson-auth-hue"), 10);
            if (!isFinite(hue) || hue < 0 || hue > 360) hue = 240;
            root.style.setProperty("--hue", String(hue));
            if (read("jayson-auth-waves") === "off") root.classList.add("jayson-waves-off");
            var mode = read("jayson-auth-wallpaper") || "banner";
            if (mode !== "full" && mode !== "none") mode = "banner";
            root.classList.remove("wallpaper-banner", "wallpaper-full", "wallpaper-none");
            root.classList.add("wallpaper-" + mode);
            if (read("jayson-auth-card-border") === "on") root.classList.add("card-enhanced");
            if (read("jayson-auth-card-follow") === "on") root.classList.add("card-follow-theme");
            if (read("jayson-auth-gradient") === "off") root.classList.add("gradient-disabled");
            var metaEl = document.querySelector('meta[name="theme-color"]');
            if (metaEl) metaEl.setAttribute("content", dark ? "#080f0c" : "#e9f1ed");
        })();
    </script>

</#macro>

<#macro search className>
    <form class="${className}" action="${blogOrigin}/search" method="get" role="search">
        <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-4-4"/></svg>
        <input name="q" type="search" placeholder="${text('jaysonSearch')}" aria-label="${text('jaysonSearch')}" required>
        <button type="submit" class="icon-button" aria-label="${text('jaysonSearch')}">
            <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 18 6-6-6-6"/></svg>
        </button>
    </form>
</#macro>

<#macro mainLinks>
    <a href="${blogOrigin}/" rel="noopener">
        <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 10.5 12 3l9 7.5"/><path d="M5 9.5V20h5v-6h4v6h5V9.5"/></svg>
        <span>${text("jaysonNavHome")}</span>
    </a>
    <a href="${blogOrigin}/tags" rel="noopener">
        <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12.59 2.59A2 2 0 0 0 11.17 2H4a2 2 0 0 0-2 2v7.17a2 2 0 0 0 .59 1.42l8.7 8.7a2.43 2.43 0 0 0 3.42 0l6.58-6.58a2.43 2.43 0 0 0 0-3.42z"/><circle cx="7.5" cy="7.5" r="1.5"/></svg>
        <span>${text("jaysonNavTags")}</span>
    </a>
    <a href="${blogOrigin}/archive" rel="noopener">
        <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2" y="3" width="20" height="5" rx="1"/><path d="M4 8v11a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8"/><path d="M10 12h4"/></svg>
        <span>${text("jaysonNavArchive")}</span>
    </a>
    <a href="${blogOrigin}/categories" rel="noopener">
        <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/></svg>
        <span>${text("jaysonNavCategories")}</span>
    </a>
</#macro>

<#macro moreLinks>
    <a href="${blogOrigin}/about" rel="noopener">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z"/></svg>
        <span>${text("jaysonNavAbout")}</span>
    </a>
    <a href="${blogOrigin}/transfer" rel="noopener">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 21a8 8 0 0 0-12 0"/><circle cx="12" cy="8" r="4"/><path d="M22 20c0-3.37-2-6.5-4-8a5 5 0 0 0-.45-8.3"/><path d="M2 20c0-3.37 2-6.5 4-8a5 5 0 0 1 .45-8.3"/></svg>
        <span>${text("jaysonNavTransfer")}</span>
    </a>
    <a href="${blogOrigin}/issues" rel="noopener">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14.7 6.3a4 4 0 1 0 5 5L21 21H3l9.7-9.7a4 4 0 0 0 2-5z"/></svg>
        <span>${text("jaysonNavIssues")}</span>
    </a>
    <a href="${blogOrigin}/feedback" rel="noopener">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7.9 20A9 9 0 1 0 4 16.1L2 22Z"/></svg>
        <span>${text("jaysonNavFeedback")}</span>
    </a>
    <a href="${blogOrigin}/tools" rel="noopener">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14.7 6.3a4 4 0 1 0 5 5L21 21H3l9.7-9.7a4 4 0 0 0 2-5z"/></svg>
        <span>${text("jaysonNavTools")}</span>
    </a>
    <a href="${blogOrigin}/knowledge" rel="noopener">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 7v14"/><path d="M3 18a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h5a4 4 0 0 1 4 4 4 4 0 0 1 4-4h5a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1h-6a3 3 0 0 0-3 3 3 3 0 0 0-3-3z"/></svg>
        <span>${text("jaysonNavKnowledge")}</span>
    </a>
    <a href="${blogOrigin}/changelog" rel="noopener">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7.9 20A9 9 0 1 0 4 16.1L2 22Z"/></svg>
        <span>${text("jaysonNavChangelog")}</span>
    </a>
</#macro>

<#macro page assets language account=false>
    <#assign labels = language?starts_with("zh")?then(messages.zh_CN, messages.en)>
    <div class="site-shell<#if account> account-shell</#if>" data-blog-shell data-blog-origin="${blogOrigin}">
        <header class="top-row">
            <nav class="navbar" aria-label="${text('jaysonNavLabel')}">
                <a class="brand" href="${blogOrigin}/" rel="noopener" aria-label="${text('jaysonNavBlog')}">
                    <img class="brand-logo brand-logo-light" data-blog-logo src="${assets}/images/site-light.png?v=logo-2" width="32" height="32" alt="" decoding="async" />
                    <img class="brand-logo brand-logo-dark" data-blog-logo-dark src="${assets}/images/site-dark.png?v=logo-2" width="32" height="32" alt="" decoding="async" />
                    <span data-blog-title>Jayson's Blog</span>
                </a>

                <div class="desktop-navigation">
                    <@mainLinks />
                    <div class="nav-dropdown" id="jayson-more-dropdown">
                        <button type="button" id="jayson-more-toggle" aria-haspopup="true" aria-expanded="false" aria-controls="jayson-more-menu">
                            <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/><circle cx="5" cy="12" r="1"/></svg>
                            <span>${text("jaysonNavMore")}</span>
                            <svg class="dropdown-caret" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>
                        </button>
                        <div class="dropdown-menu" id="jayson-more-menu">
                            <@moreLinks />
                        </div>
                    </div>
                </div>

                <@search className="nav-search" />
                <div class="nav-actions">
                    <#nested "navigation">

                    <button type="button" class="icon-button" id="jayson-wp-next" title="${text('jaysonNextWallpaper')}" aria-label="${text('jaysonNextWallpaper')}">
                        <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12a9 9 0 1 1-2.64-6.36"/><polyline points="21 3 21 9 15 9"/></svg>
                    </button>

                    <button type="button" class="icon-button" id="jayson-theme-toggle" title="${text('jaysonToggleTheme')}" aria-label="${text('jaysonToggleTheme')}" aria-pressed="false">
                        <svg class="icon-sun" width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2"/><path d="M12 20v2"/><path d="m4.93 4.93 1.41 1.41"/><path d="m17.66 17.66 1.41 1.41"/><path d="M2 12h2"/><path d="M20 12h2"/><path d="m6.34 17.66-1.41 1.41"/><path d="m19.07 4.93-1.41 1.41"/></svg>
                        <svg class="icon-moon" width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z"/></svg>
                    </button>

                    <button type="button" class="icon-button" id="jayson-settings-toggle"
                            title="${text('jaysonDisplaySettings')}" aria-label="${text('jaysonDisplaySettings')}"
                            aria-expanded="false" aria-controls="jayson-settings-panel">
                        <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="13.5" cy="6.5" r=".5"/><circle cx="17.5" cy="10.5" r=".5"/><circle cx="8.5" cy="7.5" r=".5"/><circle cx="6.5" cy="12.5" r=".5"/><path d="M12 2C6.5 2 2 6.5 2 12s4.5 10 10 10c.926 0 1.648-.746 1.648-1.688 0-.437-.18-.835-.437-1.125-.29-.289-.438-.652-.438-1.125a1.64 1.64 0 0 1 1.668-1.668h1.996c3.051 0 5.555-2.503 5.555-5.554C21.965 6.012 17.461 2 12 2z"/></svg>
                    </button>

                    <button type="button" class="icon-button mobile-menu-button" id="jayson-mobile-open"
                            title="${text('jaysonOpenMenu')}" aria-label="${text('jaysonOpenMenu')}" aria-controls="jayson-mobile-overlay" aria-expanded="false">
                        <svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 6h16"/><path d="M4 12h16"/><path d="M4 18h16"/></svg>
                    </button>
                </div>

                <div class="floating-panel settings-panel settings-panel-rich" id="jayson-settings-panel" hidden>
                    <div class="settings-tabs" role="tablist" aria-label="${text('jaysonDisplaySettings')}">
                        <button type="button" class="selected" data-settings-tab="appearance" role="tab" aria-selected="true">
                            <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="13.5" cy="6.5" r=".5"/><circle cx="17.5" cy="10.5" r=".5"/><circle cx="8.5" cy="7.5" r=".5"/><circle cx="6.5" cy="12.5" r=".5"/><path d="M12 2C6.5 2 2 6.5 2 12s4.5 10 10 10c.926 0 1.648-.746 1.648-1.688 0-.437-.18-.835-.437-1.125-.29-.289-.438-.652-.438-1.125a1.64 1.64 0 0 1 1.668-1.668h1.996c3.051 0 5.555-2.503 5.555-5.554C21.965 6.012 17.461 2 12 2z"/></svg>
                            <span>${text("jaysonSettingsAppearance")}</span>
                        </button>
                        <button type="button" data-settings-tab="wallpaper" role="tab" aria-selected="false">
                            <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-3.1-3.1a2 2 0 0 0-2.8 0L6 21"/></svg>
                            <span>${text("jaysonSettingsWallpaper")}</span>
                        </button>
                        <button type="button" data-settings-tab="effects" role="tab" aria-selected="false">
                            <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 7.5a4.5 4.5 0 1 1 4.5 4.5M12 7.5A4.5 4.5 0 1 0 7.5 12M12 7.5V9m4.5 2.5a4.5 4.5 0 1 1-4.5 4.5M16.5 12H15m-3 4.5A4.5 4.5 0 1 1 7.5 12M7.5 12H9m-1.5 1.5c-1.7 1.7-3.3 4-2.6 6.1M16.5 12c1.7 1.7 3.3 4 2.6 6.1"/><circle cx="12" cy="12" r="2.5"/></svg>
                            <span>${text("jaysonSettingsEffects")}</span>
                        </button>
                    </div>

                    <div class="settings-tab-panel" data-settings-panel="appearance">
                        <div class="settings-section">
                            <div class="settings-section-title">
                                <span>${text("jaysonSettingsHue")}</span>
                                <button type="button" id="jayson-hue-reset" title="${text('jaysonSettingsReset')}" aria-label="${text('jaysonSettingsReset')}">
                                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/></svg>
                                </button>
                            </div>
                            <div class="hue-heading"><span id="jayson-hue-value">240</span></div>
                            <input class="hue-slider" id="jayson-hue-slider" type="range" min="0" max="360" step="5" value="240"
                                   aria-label="${text('jaysonSettingsHue')}" />
                        </div>

                        <div class="settings-section">
                            <div class="settings-section-title">
                                <span>${text("jaysonSettingsCard")}</span>
                                <button type="button" id="jayson-card-reset" title="${text('jaysonSettingsReset')}" aria-label="${text('jaysonSettingsReset')}">
                                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/></svg>
                                </button>
                            </div>
                            <button type="button" class="settings-toggle" id="jayson-card-border-toggle" aria-pressed="false">
                                <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="2"/><path d="M3 9h18"/><path d="M9 21V9"/></svg>
                                <span>${text("jaysonCardBorder")}</span>
                                <i class="toggle-switch" aria-hidden="true"><b></b></i>
                            </button>
                            <button type="button" class="settings-toggle" id="jayson-card-follow-toggle" aria-pressed="false">
                                <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="13.5" cy="6.5" r=".5"/><circle cx="17.5" cy="10.5" r=".5"/><circle cx="8.5" cy="7.5" r=".5"/><circle cx="6.5" cy="12.5" r=".5"/><path d="M12 2C6.5 2 2 6.5 2 12s4.5 10 10 10c.926 0 1.648-.746 1.648-1.688 0-.437-.18-.835-.437-1.125-.29-.289-.438-.652-.438-1.125a1.64 1.64 0 0 1 1.668-1.668h1.996c3.051 0 5.555-2.503 5.555-5.554C21.965 6.012 17.461 2 12 2z"/></svg>
                                <span>${text("jaysonCardFollow")}</span>
                                <i class="toggle-switch" aria-hidden="true"><b></b></i>
                            </button>
                        </div>
                    </div>

                    <div class="settings-tab-panel" data-settings-panel="wallpaper" hidden>
                        <div class="settings-section">
                            <div class="settings-section-title">
                                <span>${text("jaysonWallpaperMode")}</span>
                                <button type="button" id="jayson-wallpaper-reset" title="${text('jaysonSettingsReset')}" aria-label="${text('jaysonSettingsReset')}">
                                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/></svg>
                                </button>
                            </div>
                            <div class="settings-choice-grid wallpaper-choice-grid" id="jayson-wallpaper-modes">
                                <button type="button" class="selected" data-wallpaper-mode="banner">
                                    <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-3.1-3.1a2 2 0 0 0-2.8 0L6 21"/></svg>
                                    <span>${text("jaysonWallpaperBanner")}</span>
                                </button>
                                <button type="button" data-wallpaper-mode="full">
                                    <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2" y="4" width="20" height="16" rx="2"/><path d="m2 14 5-5 4 4 3-3 6 6"/></svg>
                                    <span>${text("jaysonWallpaperFull")}</span>
                                </button>
                                <button type="button" data-wallpaper-mode="none">
                                    <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="m5.6 5.6 12.8 12.8"/></svg>
                                    <span>${text("jaysonWallpaperNone")}</span>
                                </button>
                            </div>
                        </div>

                        <div class="settings-section">
                            <div class="settings-section-title">
                                <span>${text("jaysonSettingsWallpaper")}</span>
                                <button type="button" id="jayson-wallpaper-misc-reset" title="${text('jaysonSettingsReset')}" aria-label="${text('jaysonSettingsReset')}">
                                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/></svg>
                                </button>
                            </div>
                            <button type="button" class="settings-toggle" id="jayson-carousel-toggle" aria-pressed="false">
                                <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12a9 9 0 1 1-2.64-6.36"/><polyline points="21 3 21 9 15 9"/></svg>
                                <span>${text("jaysonCarousel")}</span>
                                <i class="toggle-switch" aria-hidden="true"><b></b></i>
                            </button>
                            <div class="settings-range" id="jayson-carousel-interval-row" hidden>
                                <label><span>${text("jaysonCarouselInterval")}</span><output id="jayson-carousel-interval-value">22s</output></label>
                                <input type="range" id="jayson-carousel-interval" min="15" max="120" step="5" value="22"
                                       aria-label="${text('jaysonCarouselInterval')}" />
                            </div>
                            <button type="button" class="settings-toggle" id="jayson-waves-toggle" aria-pressed="true">
                                <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 6c.6.5 1.2 1 2.5 1C7 7 7 5 9.5 5c2.6 0 2.4 2 5 2 2.5 0 2.5-2 5-2 1.3 0 1.9.5 2.5 1"/><path d="M2 12c.6.5 1.2 1 2.5 1 2.5 0 2.5-2 5-2 2.6 0 2.4 2 5 2 2.5 0 2.5-2 5-2 1.3 0 1.9.5 2.5 1"/><path d="M2 18c.6.5 1.2 1 2.5 1 2.5 0 2.5-2 5-2 2.6 0 2.4 2 5 2 2.5 0 2.5-2 5-2 1.3 0 1.9.5 2.5 1"/></svg>
                                <span>${text("jaysonSettingsWaves")}</span>
                                <i class="toggle-switch" aria-hidden="true"><b></b></i>
                            </button>
                            <button type="button" class="settings-toggle" id="jayson-gradient-toggle" aria-pressed="true">
                                <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2" y="4" width="20" height="16" rx="2"/><path d="M2 15h20"/><path d="M7 4v11"/></svg>
                                <span>${text("jaysonGradient")}</span>
                                <i class="toggle-switch" aria-hidden="true"><b></b></i>
                            </button>
                        </div>
                    </div>

                    <div class="settings-tab-panel" data-settings-panel="effects" hidden>
                        <div class="settings-section">
                            <div class="settings-section-title">
                                <span>${text("jaysonSettingsEffects")}</span>
                                <button type="button" id="jayson-sakura-reset" title="${text('jaysonSettingsReset')}" aria-label="${text('jaysonSettingsReset')}">
                                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/></svg>
                                </button>
                            </div>
                            <button type="button" class="settings-toggle" id="jayson-sakura-toggle" aria-pressed="false">
                                <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 7.5a4.5 4.5 0 1 1 4.5 4.5M12 7.5A4.5 4.5 0 1 0 7.5 12M12 7.5V9m4.5 2.5a4.5 4.5 0 1 1-4.5 4.5M16.5 12H15m-3 4.5A4.5 4.5 0 1 1 7.5 12M7.5 12H9m-1.5 1.5c-1.7 1.7-3.3 4-2.6 6.1M16.5 12c1.7 1.7 3.3 4 2.6 6.1"/><circle cx="12" cy="12" r="2.5"/></svg>
                                <span>${text("jaysonSakura")}</span>
                                <i class="toggle-switch" aria-hidden="true"><b></b></i>
                            </button>
                            <p class="settings-hint">${text("jaysonSakuraHint")}</p>
                        </div>
                    </div>
                </div>
            </nav>
        </header>

        <section class="hero hero-inner" aria-label="${text('jaysonBrandName')}">
            <div class="hero-media" id="jayson-hero-slides" aria-hidden="true" data-fallback="${assets}/images/wallpapers/d1.avif">
                <div class="hero-image hero-image-current" style="background-image:url('${assets}/images/wallpapers/d1.avif')"></div>
            </div>
            <div class="hero-scrim" aria-hidden="true"></div>
            <div class="hero-content">
                <p class="hero-title">${text(account?then("jaysonAccountTitle", "jaysonBrandName"))}</p>
            </div>
            <div class="hero-waves" aria-hidden="true">
                <svg viewBox="0 24 150 28" preserveAspectRatio="none" shape-rendering="geometricPrecision">
                    <defs>
                        <path id="jayson-auth-wave" d="M-160 44c30 0 58-18 88-18s58 18 88 18 58-18 88-18 58 18 88 18v48h-352z" />
                    </defs>
                    <g class="wave-parallax">
                        <use class="wave-layer wave-layer-one" href="#jayson-auth-wave" x="48" y="0" />
                        <use class="wave-layer wave-layer-two" href="#jayson-auth-wave" x="48" y="3" />
                        <use class="wave-layer wave-layer-three" href="#jayson-auth-wave" x="48" y="5" />
                        <use class="wave-layer wave-layer-four" href="#jayson-auth-wave" x="48" y="7" />
                    </g>
                </svg>
            </div>
        </section>

        <div id="content" class="site-grid<#if account> collapse-right</#if>">
            <aside id="left-sidebar" class="sidebar left-sidebar">
                <section class="card profile-card profile-card-large">
                    <a class="profile-avatar-link" href="${blogOrigin}/author" title="${text('jaysonAuthorPage')}" rel="noopener">
                        <img class="avatar" data-blog-author-avatar src="${assets}/images/avatar.avif" alt="Jayson" width="256" height="256" loading="eager" decoding="async" />
                    </a>
                    <div class="profile-name-row">
                        <h2 data-blog-author-name>Jayson</h2>
                        <span class="profile-status" aria-hidden="true"></span>
                    </div>
                    <p data-blog-author-bio>${text("jaysonAuthorBio")}</p>
                    <div class="profile-rule" aria-hidden="true"></div>
                    <div class="profile-links">
                        <a href="https://github.com/F-Jayson" title="${text('jaysonLinkGithub')}" aria-label="${text('jaysonLinkGithub')}" rel="noreferrer" target="_blank">
                            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 22v-4a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v4"/><circle cx="8.5" cy="7" r="4"/><path d="M17 11a4 4 0 0 1 0 8"/></svg>
                        </a>
                        <a href="${blogOrigin}/" title="${text('jaysonNavBlog')}" aria-label="${text('jaysonNavBlog')}" rel="noopener">
                            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 10.5 12 3l9 7.5"/><path d="M5 9.5V20h5v-6h4v6h5V9.5"/></svg>
                        </a>
                        <a href="https://fjayson.com/" title="${text('jaysonNavSiteNav')}" aria-label="${text('jaysonNavSiteNav')}" rel="noopener">
                            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><polygon points="16.24 7.76 14.12 14.12 7.76 16.24 9.88 9.88 16.24 7.76"/></svg>
                        </a>
                        <a href="${blogOrigin}/rss.xml" title="${text('jaysonLinkRss')}" aria-label="${text('jaysonLinkRss')}" rel="noopener">
                            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 11a9 9 0 0 1 9 9"/><path d="M4 4a16 16 0 0 1 16 16"/><circle cx="5" cy="19" r="1"/></svg>
                        </a>
                    </div>
                </section>

                <section class="card widget announcement" data-blog-announcement hidden>
                    <h2 class="widget-title">${text("jaysonAnnouncementTitle")}</h2>
                    <p></p>
                </section>
                <div class="sidebar-sticky-section">
                    <section class="card widget" data-blog-categories hidden>
                        <h2 class="widget-title">${text("jaysonNavCategories")}</h2>
                        <div class="category-list"></div>
                    </section>
                    <section class="card widget" data-blog-tags hidden>
                        <h2 class="widget-title">${text("jaysonNavTags")}</h2>
                        <div class="tag-cloud"></div>
                    </section>
                    <section class="card widget tools-widget">
                        <div class="widget-title">
                            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14.7 6.3a4 4 0 1 0 5 5L21 21H3l9.7-9.7a4 4 0 0 0 2-5z"/></svg>
                            <span>${text("jaysonToolsTitle")}</span>
                        </div>
                        <div class="tools-widget-links">
                            <a href="${blogOrigin}/tools" rel="noopener">
                                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14.7 6.3a4 4 0 1 0 5 5L21 21H3l9.7-9.7a4 4 0 0 0 2-5z"/></svg>
                                <span>${text("jaysonToolDev")}</span>
                            </a>
                            <a href="${blogOrigin}/tools/highlight" rel="noopener">
                                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 11-6 6v3h9l3-3"/><path d="m22 12-4.6 4.6a2 2 0 0 1-2.8 0l-5.2-5.2a2 2 0 0 1 0-2.8L14 4"/></svg>
                                <span>${text("jaysonToolHighlight")}</span>
                            </a>
                            <a href="${blogOrigin}/knowledge" rel="noopener">
                                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 7v14"/><path d="M3 18a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h5a4 4 0 0 1 4 4 4 4 0 0 1 4-4h5a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1h-6a3 3 0 0 0-3 3 3 3 0 0 0-3-3z"/></svg>
                                <span>${text("jaysonToolKnowledge")}</span>
                            </a>
                        </div>
                    </section>
                </div>
            </aside>

            <${account?then("div", "main")} class="main-column">
                <#nested "content">
            </${account?then("div", "main")}>

            <#if !account>
            <aside id="right-sidebar" class="sidebar right-sidebar">
                <div class="sidebar-sticky-section">
                    <section class="card widget announcement">
                        <div class="widget-title">
                            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m3 11 18-5v12L3 14v-3z"/><path d="M11.6 16.8a3 3 0 1 1-5.8-1.6"/></svg>
                            <span>${text("jaysonAccountNoticeTitle")}</span>
                        </div>
                        <p>${text("jaysonAccountNoticeBody")}</p>
                    </section>

                    <section class="card widget" data-blog-stats hidden>
                        <h2 class="widget-title">${text("jaysonStatsTitle")}</h2>
                        <div class="site-stats-list">
                            <div><span>${text("jaysonStatsPosts")}</span><strong data-count="posts"></strong></div>
                            <div><span>${text("jaysonNavCategories")}</span><strong data-count="categories"></strong></div>
                            <div><span>${text("jaysonNavTags")}</span><strong data-count="tags"></strong></div>
                            <div><span>${text("jaysonStatsWords")}</span><strong data-count="totalWords"></strong></div>
                        </div>
                    </section>

                    <section class="card widget calendar-card">
                        <div class="widget-title">
                            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="18" rx="2"/><path d="M16 2v4"/><path d="M8 2v4"/><path d="M3 10h18"/></svg>
                            <span>${text("jaysonCalendarTitle")}</span>
                        </div>
                        <div class="calendar-month" id="jayson-calendar">
                            <b>&nbsp;</b>
                            <div class="calendar-grid"></div>
                        </div>
                    </section>
                </div>
            </aside>
            </#if>
        </div>

        <footer class="site-footer">
            <span data-blog-title>Jayson's Blog</span>
            <a href="${blogOrigin}/rss.xml" rel="noopener">${text("jaysonFooterRss")}</a>
            <a href="${blogOrigin}/sitemap.xml" rel="noopener">${text("jaysonFooterSitemap")}</a>
            <a href="https://fjayson.com/" rel="noopener">${text("jaysonNavSiteNav")}</a>
        </footer>

        <div class="corner-actions">
            <button class="scroll-top" id="jayson-scroll-top" type="button" title="${text('jaysonBackToTop')}" aria-label="${text('jaysonBackToTop')}" hidden>
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m5 12 7-7 7 7"/><path d="M12 19V5"/></svg>
            </button>
            <button class="sidebar-toggle" id="jayson-toggle-left" type="button" title="${text('jaysonCollapseLeft')}" aria-label="${text('jaysonCollapseLeft')}" aria-expanded="true" aria-controls="left-sidebar">
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="2"/><path d="M9 3v18"/><path d="m16 15-3-3 3-3"/></svg>
            </button>
            <#if !account>
            <button class="sidebar-toggle" id="jayson-toggle-right" type="button" title="${text('jaysonCollapseRight')}" aria-label="${text('jaysonCollapseRight')}" aria-expanded="true" aria-controls="right-sidebar">
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="2"/><path d="M15 3v18"/><path d="m8 15 3-3-3-3"/></svg>
            </button>
            </#if>
        </div>

        <dialog class="mobile-overlay" id="jayson-mobile-overlay" aria-labelledby="jayson-drawer-title">
            <div class="mobile-drawer" aria-label="${text('jaysonNavLabel')}">
                <div class="drawer-heading">
                    <span id="jayson-drawer-title" data-blog-title>Jayson's Blog</span>
                    <button type="button" class="icon-button" id="jayson-mobile-close" autofocus title="${text('jaysonCloseMenu')}" aria-label="${text('jaysonCloseMenu')}">
                        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg>
                    </button>
                </div>
                <@search className="drawer-search" />
                <div class="drawer-links">
                    <@mainLinks />
                    <span class="drawer-section-label">
                        <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14.7 6.3a4 4 0 1 0 5 5L21 21H3l9.7-9.7a4 4 0 0 0 2-5z"/></svg>
                        <span>${text("jaysonToolsTitle")}</span>
                    </span>
                    <a href="${blogOrigin}/tools" rel="noopener">
                        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14.7 6.3a4 4 0 1 0 5 5L21 21H3l9.7-9.7a4 4 0 0 0 2-5z"/></svg>
                        <span>${text("jaysonToolDev")}</span>
                    </a>
                    <a href="${blogOrigin}/knowledge" rel="noopener">
                        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 7v14"/><path d="M3 18a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h5a4 4 0 0 1 4 4 4 4 0 0 1 4-4h5a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1h-6a3 3 0 0 0-3 3 3 3 0 0 0-3-3z"/></svg>
                        <span>${text("jaysonNavKnowledge")}</span>
                    </a>
                    <a href="${blogOrigin}/user/drive" rel="noopener">
                        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M17.5 19H9a7 7 0 1 1 6.71-9h1.79a4.5 4.5 0 1 1 0 9Z"/></svg>
                        <span>${text("jaysonToolDrive")}</span>
                    </a>
                    <span class="drawer-section-label">
                        <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/><circle cx="5" cy="12" r="1"/></svg>
                        <span>${text("jaysonNavMore")}</span>
                    </span>
                    <@moreLinks />
                </div>
            </div>
        </dialog>
    </div>
</#macro>
