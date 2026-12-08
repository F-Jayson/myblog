<#macro registrationLayout bodyClass="" displayInfo=false displayMessage=true displayRequiredFields=false>
<!DOCTYPE html>
<html lang="${(locale.currentLanguageTag)!'zh-CN'}"<#if locale?? && locale.rtl?? && locale.rtl> dir="rtl"</#if> class="jayson-auth-html">
<head>
    <meta charset="utf-8" />
    <meta http-equiv="Content-Type" content="text/html; charset=UTF-8" />
    <meta name="robots" content="noindex, nofollow" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <meta name="theme-color" content="#eef1f8" />
    <#if properties.meta?has_content>
        <#list properties.meta?split(' ') as meta>
            <meta name="${meta?split('==')[0]}" content="${meta?split('==')[1]}" />
        </#list>
    </#if>
    <title>${msg("loginTitle",(realm.displayName!''))}</title>
    <link rel="icon" type="image/png" href="${url.resourcesPath}/images/site-light.png?v=logo-2" />

    <#-- 首屏就恢复主题 & 主题色相，避免闪烁；与 wallpaper-theme.js 共用存储键 -->
    <script>
        (function () {
            var root = document.documentElement;
            var savedTheme = null;
            var savedHue = null;
            var savedWaves = null;
            try {
                savedTheme = localStorage.getItem("jayson-auth-color-mode");
                savedHue = localStorage.getItem("jayson-auth-hue");
                savedWaves = localStorage.getItem("jayson-auth-waves");
            } catch (e) { /* storage may be blocked */ }
            var dark = savedTheme === "dark" || savedTheme === "light"
                ? savedTheme === "dark"
                : window.matchMedia("(prefers-color-scheme: dark)").matches;
            root.classList.toggle("dark", dark);
            root.classList.toggle("jayson-theme-dark", dark);
            root.classList.toggle("jayson-theme-light", !dark);
            root.setAttribute("data-jayson-theme", dark ? "dark" : "light");
            var hue = parseInt(savedHue, 10);
            if (!isFinite(hue) || hue < 0 || hue > 360) hue = 240;
            root.style.setProperty("--hue", String(hue));
            if (savedWaves === "off") root.classList.add("jayson-waves-off");
            var metaEl = document.querySelector('meta[name="theme-color"]');
            if (metaEl) metaEl.setAttribute("content", dark ? "#141821" : "#eef1f8");
        })();
    </script>

    <#if properties.stylesCommon?has_content>
        <#list properties.stylesCommon?split(' ') as style>
            <link href="${url.resourcesCommonPath}/${style}" rel="stylesheet" />
        </#list>
    </#if>
    <#if properties.styles?has_content>
        <#list properties.styles?split(' ') as style>
            <link href="${url.resourcesPath}/${style}" rel="stylesheet" />
        </#list>
    </#if>
    <#if properties.scripts?has_content>
        <#list properties.scripts?split(' ') as script>
            <script src="${url.resourcesPath}/${script}" defer></script>
        </#list>
    </#if>
    <#if scripts??>
        <#list scripts as script>
            <script src="${script}" type="text/javascript"></script>
        </#list>
    </#if>

    <#--
        会话同步安全检测（替代 Keycloak 原生 authChecker.js 的无保护 location.reload）。

        NOTE: 保留 FreeMarker 注释语法，构建时会被剥离。

        原生行为：authChecker.js 在 1000ms 后比对 KC_AUTH_SESSION_HASH 与页面传入的
        pageAuthSessionHash，只要不一致就无条件 location.reload()。当多标签/残留 Cookie/
        首跳未刷新 Cookie 时，每次 reload 都会拿到新 hash，于是 1 秒一次无限刷新。

        这里改为自带熔断的内联逻辑：
          1) 同一认证页（按 pathname 归一化）10 秒内最多自动重载 1 次；
          2) 仅在 Cookie 明确存在且非空 + 页面 hash 非空 + 两者不一致时考虑重载；
          3) 正在提交表单 / 用户正在表单内操作时绝不重载；
          4) KEYCLOAK_SESSION 仅在「无 -> 有」这一刻跳转，且同样受 10 秒冷却保护；
          5) 目标地址与当前地址相同时不跳转。
        因此绝不可能出现连续刷新。
    -->
    <script>
        window.__jaysonAuthConfig = {
            ssoLoginInOtherTabsUrl: "<#outputformat "JavaScript">${(url.ssoLoginInOtherTabsUrl!"")}</#outputformat>",
            pageAuthSessionHash: "<#outputformat "JavaScript"><#if authenticationSession?? && authenticationSession.authSessionIdHash??>${authenticationSession.authSessionIdHash}</#if></#outputformat>"
        };
    </script>
    <script>
        (function () {
            "use strict";

            var cfg = window.__jaysonAuthConfig || {};
            var SYNC_WINDOW_MS = 10000;
            var MAX_AUTO_REDIRECTS = 1;
            var GUARD_PREFIX = "jayson-auth-sync-guard:";
            var CHECK_DELAY_MS = 1200;
            var POLL_INTERVAL_MS = 2000;

            var scope = (window.location.pathname || "/").replace(/\/+$/, "") || "/";
            var guardKey = GUARD_PREFIX + scope;
            var submitting = false;
            var stopped = false;

            function readRecentRedirects() {
                var now = Date.now();
                try {
                    var raw = window.sessionStorage.getItem(guardKey);
                    if (!raw) return [];
                    var parsed = JSON.parse(raw);
                    if (!Array.isArray(parsed)) return [];
                    return parsed.filter(function (item) {
                        return typeof item === "number" && now - item < SYNC_WINDOW_MS;
                    });
                } catch (e) {
                    return [];
                }
            }

            function claimAutoRedirect() {
                var recent = readRecentRedirects();
                if (recent.length >= MAX_AUTO_REDIRECTS) return false;
                recent.push(Date.now());
                try {
                    window.sessionStorage.setItem(guardKey, JSON.stringify(recent));
                } catch (e) { /* storage blocked: still allow this single attempt */ }
                return true;
            }

            function readCookie(name) {
                var prefix = name + "=";
                var parts = String(document.cookie || "").split(";");
                for (var i = 0; i < parts.length; i += 1) {
                    var part = parts[i].replace(/^\s+/, "");
                    if (part.indexOf(prefix) === 0) {
                        var value = part.slice(prefix.length);
                        try { return decodeURIComponent(value).trim(); } catch (e) { return value.trim(); }
                    }
                }
                return "";
            }

            function inFormInteraction() {
                if (submitting) return true;
                var active = document.activeElement;
                if (!active || !active.closest) return false;
                var form = active.closest("form");
                if (!form) return false;
                var tag = (active.tagName || "").toLowerCase();
                return tag === "input" || tag === "textarea" || tag === "select";
            }

            function isPostErrorPage() {
                // 错误回显页由 POST 渲染，重载会触发重复提交提示，直接跳过同步
                try {
                    var nav = window.performance.getEntriesByType("navigation")[0];
                    if (nav && nav.type === "reload") return true;
                } catch (e) { /* ignore */ }
                return false;
            }

            function normalizeUrl(value) {
                try {
                    var url = new URL(value, window.location.href);
                    return url.origin + url.pathname + url.search;
                } catch (e) {
                    return "";
                }
            }

            function stopSync() {
                stopped = true;
            }

            document.addEventListener("submit", function () { submitting = true; }, true);
            document.addEventListener("pageshow", function () { submitting = false; }, true);

            // --- 1) 认证会话 hash 漂移检测（最多 1 次、10 秒冷却） ---
            function checkAuthSessionDrift() {
                if (stopped) return;
                if (document.visibilityState !== "visible") return;
                if (inFormInteraction() || isPostErrorPage()) return;

                var pageHash = String(cfg.pageAuthSessionHash || "").trim();
                if (!pageHash) return;
                var cookieHash = readCookie("KC_AUTH_SESSION_HASH");
                if (!cookieHash) return;
                if (cookieHash === pageHash) return;

                if (!claimAutoRedirect()) {
                    stopSync();
                    return;
                }
                window.location.reload();
            }

            // --- 2) 多标签登录同步：仅在 KEYCLOAK_SESSION「无 -> 有」时跳转一次 ---
            var hadSession = Boolean(readCookie("KEYCLOAK_SESSION"));
            function pollOtherTabsSession() {
                if (stopped) return;
                if (document.visibilityState !== "visible") return;
                var target = String(cfg.ssoLoginInOtherTabsUrl || "").trim();
                if (!target) return;

                var sessionCookie = readCookie("KEYCLOAK_SESSION");
                if (!sessionCookie) {
                    hadSession = false;
                    return;
                }
                if (hadSession) return;
                hadSession = true;

                if (inFormInteraction()) return;
                if (normalizeUrl(target) === normalizeUrl(window.location.href)) return;
                if (!claimAutoRedirect()) {
                    stopSync();
                    return;
                }
                window.location.href = target;
            }

            window.setTimeout(checkAuthSessionDrift, CHECK_DELAY_MS);
            if (cfg.ssoLoginInOtherTabsUrl) {
                window.setInterval(pollOtherTabsSession, POLL_INTERVAL_MS);
            }
        })();
    </script>
</head>
<body class="jayson-auth-body ${bodyClass}" id="keycloak-body">
    <div class="site-shell">
        <div class="top-row">
            <nav class="navbar" aria-label="${msg('jaysonNavLabel')}">
                <a class="brand" href="https://blog.fjayson.com/" rel="noopener" aria-label="${msg('jaysonNavBlog')}">
                    <img class="brand-logo brand-logo-light" src="${url.resourcesPath}/images/site-light.png?v=logo-2" width="32" height="32" alt="" decoding="async" />
                    <img class="brand-logo brand-logo-dark" src="${url.resourcesPath}/images/site-dark.png?v=logo-2" width="32" height="32" alt="" decoding="async" />
                    <span>Jayson's Blog</span>
                </a>

                <div class="desktop-navigation">
                    <a href="https://blog.fjayson.com/" rel="noopener">
                        <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 10.5 12 3l9 7.5"/><path d="M5 9.5V20h5v-6h4v6h5V9.5"/></svg>
                        <span>${msg("jaysonNavHome")}</span>
                    </a>
                    <a href="https://blog.fjayson.com/tags" rel="noopener">
                        <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12.59 2.59A2 2 0 0 0 11.17 2H4a2 2 0 0 0-2 2v7.17a2 2 0 0 0 .59 1.42l8.7 8.7a2.43 2.43 0 0 0 3.42 0l6.58-6.58a2.43 2.43 0 0 0 0-3.42z"/><circle cx="7.5" cy="7.5" r="1.5"/></svg>
                        <span>${msg("jaysonNavTags")}</span>
                    </a>
                    <a href="https://blog.fjayson.com/archive" rel="noopener">
                        <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2" y="3" width="20" height="5" rx="1"/><path d="M4 8v11a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8"/><path d="M10 12h4"/></svg>
                        <span>${msg("jaysonNavArchive")}</span>
                    </a>
                    <a href="https://blog.fjayson.com/categories" rel="noopener">
                        <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/></svg>
                        <span>${msg("jaysonNavCategories")}</span>
                    </a>
                    <div class="nav-dropdown" id="jayson-more-dropdown">
                        <button type="button" id="jayson-more-toggle" aria-haspopup="true" aria-expanded="false" aria-controls="jayson-more-menu">
                            <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/><circle cx="5" cy="12" r="1"/></svg>
                            <span>${msg("jaysonNavMore")}</span>
                            <svg class="dropdown-caret" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>
                        </button>
                        <div class="dropdown-menu" id="jayson-more-menu" role="menu">
                            <a role="menuitem" href="https://blog.fjayson.com/dynamic" rel="noopener">
                                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 7v14"/><path d="M3 18a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h5a4 4 0 0 1 4 4 4 4 0 0 1 4-4h5a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1h-6a3 3 0 0 0-3 3 3 3 0 0 0-3-3z"/></svg>
                                <span>${msg("jaysonNavDynamic")}</span>
                            </a>
                            <a role="menuitem" href="https://blog.fjayson.com/gallery" rel="noopener">
                                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-3.09-3.09a2 2 0 0 0-2.82 0L6 21"/></svg>
                                <span>${msg("jaysonNavGallery")}</span>
                            </a>
                            <a role="menuitem" href="https://blog.fjayson.com/tools" rel="noopener">
                                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14.7 6.3a4 4 0 1 0 5 5L21 21H3l9.7-9.7a4 4 0 0 0 2-5z"/></svg>
                                <span>${msg("jaysonNavTools")}</span>
                            </a>
                            <a role="menuitem" href="https://blog.fjayson.com/knowledge" rel="noopener">
                                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 7v14"/><path d="M3 18a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h5a4 4 0 0 1 4 4 4 4 0 0 1 4-4h5a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1h-6a3 3 0 0 0-3 3 3 3 0 0 0-3-3z"/></svg>
                                <span>${msg("jaysonNavKnowledge")}</span>
                            </a>
                            <a role="menuitem" href="https://fjayson.com/" rel="noopener">
                                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><polygon points="16.24 7.76 14.12 14.12 7.76 16.24 9.88 9.88 16.24 7.76"/></svg>
                                <span>${msg("jaysonNavSiteNav")}</span>
                            </a>
                            <a role="menuitem" href="https://blog.fjayson.com/about" rel="noopener">
                                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z"/></svg>
                                <span>${msg("jaysonNavAbout")}</span>
                            </a>
                            <a role="menuitem" href="https://blog.fjayson.com/friends" rel="noopener">
                                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 21a8 8 0 0 0-12 0"/><circle cx="12" cy="8" r="4"/><path d="M22 20c0-3.37-2-6.5-4-8a5 5 0 0 0-.45-8.3"/><path d="M2 20c0-3.37 2-6.5 4-8a5 5 0 0 1 .45-8.3"/></svg>
                                <span>${msg("jaysonNavFriends")}</span>
                            </a>
                            <a role="menuitem" href="https://blog.fjayson.com/guestbook" rel="noopener">
                                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7.9 20A9 9 0 1 0 4 16.1L2 22Z"/></svg>
                                <span>${msg("jaysonNavGuestbook")}</span>
                            </a>
                        </div>
                    </div>
                </div>

                <div class="nav-actions">
                    <#if realm.internationalizationEnabled && locale.supported?size gt 1>
                        <div class="nav-dropdown jayson-locale" id="kc-locale">
                            <button type="button" class="locale-trigger" id="kc-current-locale-link"
                                    aria-haspopup="listbox" aria-expanded="false" aria-controls="language-switch1"
                                    title="${msg('jaysonLanguage')}">
                                <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><path d="M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20"/><path d="M2 12h20"/></svg>
                                <span class="locale-label">${locale.current}</span>
                                <svg class="locale-caret" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>
                            </button>
                            <ul class="dropdown-menu jayson-locale-menu" id="language-switch1" role="listbox">
                                <#list locale.supported as l>
                                    <li role="none">
                                        <a role="option" href="${l.url}"<#if l.label == locale.current> class="is-current" aria-selected="true"<#else> aria-selected="false"</#if>>
                                            <span>${l.label}</span>
                                        </a>
                                    </li>
                                </#list>
                            </ul>
                        </div>
                    </#if>

                    <button type="button" class="icon-button" id="jayson-wp-next" title="${msg('jaysonNextWallpaper')}" aria-label="${msg('jaysonNextWallpaper')}">
                        <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12a9 9 0 1 1-2.64-6.36"/><polyline points="21 3 21 9 15 9"/></svg>
                    </button>

                    <button type="button" class="icon-button" id="jayson-theme-toggle" title="${msg('jaysonToggleTheme')}" aria-label="${msg('jaysonToggleTheme')}" aria-pressed="false">
                        <svg class="icon-sun" width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2"/><path d="M12 20v2"/><path d="m4.93 4.93 1.41 1.41"/><path d="m17.66 17.66 1.41 1.41"/><path d="M2 12h2"/><path d="M20 12h2"/><path d="m6.34 17.66-1.41 1.41"/><path d="m19.07 4.93-1.41 1.41"/></svg>
                        <svg class="icon-moon" width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z"/></svg>
                    </button>

                    <button type="button" class="icon-button" id="jayson-settings-toggle"
                            title="${msg('jaysonDisplaySettings')}" aria-label="${msg('jaysonDisplaySettings')}"
                            aria-expanded="false" aria-controls="jayson-settings-panel">
                        <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="13.5" cy="6.5" r=".5"/><circle cx="17.5" cy="10.5" r=".5"/><circle cx="8.5" cy="7.5" r=".5"/><circle cx="6.5" cy="12.5" r=".5"/><path d="M12 2C6.5 2 2 6.5 2 12s4.5 10 10 10c.926 0 1.648-.746 1.648-1.688 0-.437-.18-.835-.437-1.125-.29-.289-.438-.652-.438-1.125a1.64 1.64 0 0 1 1.668-1.668h1.996c3.051 0 5.555-2.503 5.555-5.554C21.965 6.012 17.461 2 12 2z"/></svg>
                    </button>

                    <button type="button" class="icon-button mobile-menu-button" id="jayson-mobile-open"
                            title="${msg('jaysonOpenMenu')}" aria-label="${msg('jaysonOpenMenu')}">
                        <svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 6h16"/><path d="M4 12h16"/><path d="M4 18h16"/></svg>
                    </button>
                </div>

                <div class="floating-panel settings-panel" id="jayson-settings-panel" hidden>
                    <div class="settings-panel-head">
                        <span class="widget-title">
                            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="13.5" cy="6.5" r=".5"/><circle cx="17.5" cy="10.5" r=".5"/><circle cx="8.5" cy="7.5" r=".5"/><circle cx="6.5" cy="12.5" r=".5"/><path d="M12 2C6.5 2 2 6.5 2 12s4.5 10 10 10c.926 0 1.648-.746 1.648-1.688 0-.437-.18-.835-.437-1.125-.29-.289-.438-.652-.438-1.125a1.64 1.64 0 0 1 1.668-1.668h1.996c3.051 0 5.555-2.503 5.555-5.554C21.965 6.012 17.461 2 12 2z"/></svg>
                            <span>${msg("jaysonSettingsAppearance")}</span>
                        </span>
                    </div>

                    <div class="settings-section">
                        <div class="settings-section-title">
                            <span>${msg("jaysonSettingsHue")}</span>
                            <button type="button" id="jayson-hue-reset" title="${msg('jaysonSettingsReset')}" aria-label="${msg('jaysonSettingsReset')}">
                                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/></svg>
                            </button>
                        </div>
                        <div class="hue-heading"><span id="jayson-hue-value">240</span></div>
                        <input class="hue-slider" id="jayson-hue-slider" type="range" min="0" max="360" step="5" value="240"
                               aria-label="${msg('jaysonSettingsHue')}" />
                    </div>

                    <div class="settings-section">
                        <button type="button" class="settings-toggle" id="jayson-waves-toggle" aria-pressed="true">
                            <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 6c.6.5 1.2 1 2.5 1C7 7 7 5 9.5 5c2.6 0 2.4 2 5 2 2.5 0 2.5-2 5-2 1.3 0 1.9.5 2.5 1"/><path d="M2 12c.6.5 1.2 1 2.5 1 2.5 0 2.5-2 5-2 2.6 0 2.4 2 5 2 2.5 0 2.5-2 5-2 1.3 0 1.9.5 2.5 1"/><path d="M2 18c.6.5 1.2 1 2.5 1 2.5 0 2.5-2 5-2 2.6 0 2.4 2 5 2 2.5 0 2.5-2 5-2 1.3 0 1.9.5 2.5 1"/></svg>
                            <span>${msg("jaysonSettingsWaves")}</span>
                            <i class="toggle-switch" aria-hidden="true"><b></b></i>
                        </button>
                        <p class="settings-hint">${msg("jaysonSettingsWavesHint")}</p>
                    </div>
                </div>
            </nav>
        </div>

        <section class="hero hero-inner" aria-label="${msg('jaysonBrandName')}">
            <div class="hero-media" id="jayson-hero-slides" aria-hidden="true" data-fallback="${url.resourcesPath}/images/wallpapers/d1.avif">
                <div class="hero-image hero-image-current" style="background-image:url('${url.resourcesPath}/images/wallpapers/d1.avif')"></div>
            </div>
            <div class="hero-scrim" aria-hidden="true"></div>
            <div class="hero-content">
                <h1>${(realm.displayName?has_content)?then(realm.displayName, "Jayson's Blog")}</h1>
                <p class="hero-subtitle">${msg("jaysonHeroSubtitle")}</p>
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

        <main id="content" class="site-grid">
            <aside id="left-sidebar" class="sidebar left-sidebar">
                <section class="card profile-card profile-card-large">
                    <a class="profile-avatar-link" href="https://blog.fjayson.com/author" title="${msg('jaysonAuthorPage')}" rel="noopener">
                        <img class="avatar" src="${url.resourcesPath}/images/avatar.avif" alt="Jayson" width="256" height="256" loading="eager" decoding="async" />
                    </a>
                    <div class="profile-name-row">
                        <h2>Jayson</h2>
                        <span class="profile-status" title="正在记录生活" aria-label="正在记录生活"></span>
                    </div>
                    <p>${msg("jaysonAuthorBio")}</p>
                    <div class="profile-rule" aria-hidden="true"></div>
                    <div class="profile-links">
                        <a href="https://github.com/F-Jayson" title="${msg('jaysonLinkGithub')}" aria-label="${msg('jaysonLinkGithub')}" rel="noreferrer" target="_blank">
                            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 22v-4a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v4"/><circle cx="8.5" cy="7" r="4"/><path d="M17 11a4 4 0 0 1 0 8"/></svg>
                        </a>
                        <a href="https://blog.fjayson.com/" title="${msg('jaysonNavBlog')}" aria-label="${msg('jaysonNavBlog')}" rel="noopener">
                            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 10.5 12 3l9 7.5"/><path d="M5 9.5V20h5v-6h4v6h5V9.5"/></svg>
                        </a>
                        <a href="https://fjayson.com/" title="${msg('jaysonNavSiteNav')}" aria-label="${msg('jaysonNavSiteNav')}" rel="noopener">
                            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><polygon points="16.24 7.76 14.12 14.12 7.76 16.24 9.88 9.88 16.24 7.76"/></svg>
                        </a>
                        <a href="https://blog.fjayson.com/rss.xml" title="${msg('jaysonLinkRss')}" aria-label="${msg('jaysonLinkRss')}" rel="noopener">
                            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 11a9 9 0 0 1 9 9"/><path d="M4 4a16 16 0 0 1 16 16"/><circle cx="5" cy="19" r="1"/></svg>
                        </a>
                    </div>
                </section>

                <div class="sidebar-sticky-section">
                    <section class="card widget tools-widget">
                        <div class="widget-title">
                            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14.7 6.3a4 4 0 1 0 5 5L21 21H3l9.7-9.7a4 4 0 0 0 2-5z"/></svg>
                            <span>${msg("jaysonToolsTitle")}</span>
                        </div>
                        <div class="tools-widget-links">
                            <a href="https://blog.fjayson.com/tools" rel="noopener">
                                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14.7 6.3a4 4 0 1 0 5 5L21 21H3l9.7-9.7a4 4 0 0 0 2-5z"/></svg>
                                <span>${msg("jaysonToolDev")}</span>
                            </a>
                            <a href="https://blog.fjayson.com/tools/highlight" rel="noopener">
                                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 11-6 6v3h9l3-3"/><path d="m22 12-4.6 4.6a2 2 0 0 1-2.8 0l-5.2-5.2a2 2 0 0 1 0-2.8L14 4"/></svg>
                                <span>${msg("jaysonToolHighlight")}</span>
                            </a>
                            <a href="https://blog.fjayson.com/tools/github" rel="noopener">
                                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 22v-4a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v4"/><circle cx="8.5" cy="7" r="4"/><path d="M17 11a4 4 0 0 1 0 8"/></svg>
                                <span>${msg("jaysonToolGithub")}</span>
                            </a>
                            <a href="https://blog.fjayson.com/tools/games" rel="noopener">
                                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 11h4"/><path d="M8 9v4"/><path d="M15 12h.01"/><path d="M18 10h.01"/><path d="M17.32 5H6.68a4 4 0 0 0-3.98 3.59l-.55 5A3.5 3.5 0 0 0 5.7 17c.9 0 1.7-.5 2.1-1.3L9 13h6l1.2 2.7c.4.8 1.2 1.3 2.1 1.3a3.5 3.5 0 0 0 3.55-3.41l-.55-5A4 4 0 0 0 17.32 5Z"/></svg>
                                <span>${msg("jaysonToolGames")}</span>
                            </a>
                            <a href="https://blog.fjayson.com/tools/compiler" rel="noopener">
                                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m18 16 4-4-4-4"/><path d="m6 8-4 4 4 4"/><path d="m14.5 4-5 16"/></svg>
                                <span>${msg("jaysonToolCompiler")}</span>
                            </a>
                            <a href="https://blog.fjayson.com/tools/image-host" rel="noopener">
                                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-3.09-3.09a2 2 0 0 0-2.82 0L6 21"/></svg>
                                <span>${msg("jaysonToolImageHost")}</span>
                            </a>
                            <a href="https://blog.fjayson.com/tools/clipboard" rel="noopener">
                                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="8" y="8" width="14" height="14" rx="2"/><path d="M4 16a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2"/></svg>
                                <span>${msg("jaysonToolClipboard")}</span>
                            </a>
                            <a href="https://blog.fjayson.com/knowledge" rel="noopener">
                                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 7v14"/><path d="M3 18a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h5a4 4 0 0 1 4 4 4 4 0 0 1 4-4h5a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1h-6a3 3 0 0 0-3 3 3 3 0 0 0-3-3z"/></svg>
                                <span>${msg("jaysonToolKnowledge")}</span>
                            </a>
                            <a href="https://blog.fjayson.com/user/drive" rel="noopener">
                                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M17.5 19H9a7 7 0 1 1 6.71-9h1.79a4.5 4.5 0 1 1 0 9Z"/></svg>
                                <span>${msg("jaysonToolDrive")}</span>
                            </a>
                        </div>
                    </section>
                </div>
            </aside>

            <div class="main-column">
                <section class="card content-card auth-card" aria-labelledby="kc-page-title">
                    <header class="auth-card-header">
                        <span class="auth-eyebrow">
                            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10"/><path d="m9 12 2 2 4-4"/></svg>
                            <span>${msg("jaysonAuthEyebrow")}</span>
                        </span>
                        <h1 id="kc-page-title"><#nested "header"></h1>
                        <#if auth?has_content && auth.showUsername() && !auth.showResetCredentials()>
                            <#nested "show-username">
                            <div id="kc-username" class="auth-attempted-user">
                                <span id="kc-attempted-username">${auth.attemptedUsername}</span>
                                <a id="reset-login" href="${url.loginRestartFlowUrl}" aria-label="${msg('restartLoginTooltip')}" title="${msg('restartLoginTooltip')}">
                                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/></svg>
                                    <span>${msg("restartLoginTooltip")}</span>
                                </a>
                            </div>
                        </#if>
                        <#if displayRequiredFields>
                            <p class="auth-required-note"><span class="required">*</span> ${msg("requiredFields")}</p>
                        </#if>
                    </header>

                    <div id="kc-content">
                        <div id="kc-content-wrapper">
                            <#if displayMessage && message?has_content && (message.type != 'warning' || !isAppInitiatedAction??)>
                                <div class="jayson-alert is-${message.type}" role="alert">
                                    <span class="jayson-alert-icon" aria-hidden="true">
                                        <#if message.type == 'success'>
                                            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><path d="m9 12 2 2 4-4"/></svg>
                                        <#elseif message.type == 'warning'>
                                            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z"/><path d="M12 9v4"/><path d="M12 17h.01"/></svg>
                                        <#elseif message.type == 'error'>
                                            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><path d="m15 9-6 6"/><path d="m9 9 6 6"/></svg>
                                        <#else>
                                            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><path d="M12 16v-4"/><path d="M12 8h.01"/></svg>
                                        </#if>
                                    </span>
                                    <span class="jayson-alert-text">${kcSanitize(message.summary)?no_esc}</span>
                                </div>
                            </#if>

                            <div class="auth-form">
                                <#nested "form">

                                <#if auth?has_content && auth.showTryAnotherWayLink()>
                                    <form id="kc-select-try-another-way-form" action="${url.loginAction}" method="post" class="auth-alt-way">
                                        <input type="hidden" name="tryAnotherWay" value="on" />
                                        <a href="#" id="try-another-way" onclick="document.forms['kc-select-try-another-way-form'].requestSubmit();return false;">${msg("doTryAnotherWay")}</a>
                                    </form>
                                </#if>

                                <#nested "socialProviders">

                                <#if displayInfo>
                                    <div id="kc-info" class="login-pf-signup">
                                        <div id="kc-info-wrapper">
                                            <#nested "info">
                                        </div>
                                    </div>
                                </#if>
                            </div>
                        </div>
                    </div>
                </section>
            </div>

            <aside id="right-sidebar" class="sidebar right-sidebar">
                <div class="sidebar-sticky-section">
                    <section class="card widget announcement">
                        <div class="widget-title">
                            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m3 11 18-5v12L3 14v-3z"/><path d="M11.6 16.8a3 3 0 1 1-5.8-1.6"/></svg>
                            <span>${msg("jaysonAccountNoticeTitle")}</span>
                        </div>
                        <p>${msg("jaysonAccountNoticeBody")}</p>
                    </section>

                    <section class="card widget site-info">
                        <div class="widget-title">
                            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><path d="M12 16v-4"/><path d="M12 8h.01"/></svg>
                            <span>${msg("jaysonSiteInfoTitle")}</span>
                        </div>
                        <div class="site-info-rows">
                            <div class="site-info-row">
                                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><path d="M2 12h20"/><path d="M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20"/></svg>
                                <span>${msg("jaysonSiteAuthDomain")}</span>
                                <strong>auth.fjayson.com</strong>
                            </div>
                            <div class="site-info-row">
                                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 10.5 12 3l9 7.5"/><path d="M5 9.5V20h5v-6h4v6h5V9.5"/></svg>
                                <span>${msg("jaysonSiteBlogDomain")}</span>
                                <strong>blog.fjayson.com</strong>
                            </div>
                            <div class="site-info-row">
                                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><polygon points="16.24 7.76 14.12 14.12 7.76 16.24 9.88 9.88 16.24 7.76"/></svg>
                                <span>${msg("jaysonSiteNavDomain")}</span>
                                <strong>fjayson.com</strong>
                            </div>
                        </div>
                        <div class="site-info-domain">
                            <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10"/><path d="m9 12 2 2 4-4"/></svg>
                            <span>${msg("jaysonSiteProtocol")}</span>
                            <strong>OIDC + PKCE (S256)</strong>
                        </div>
                    </section>

                    <section class="card widget calendar-card">
                        <div class="widget-title">
                            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="18" rx="2"/><path d="M16 2v4"/><path d="M8 2v4"/><path d="M3 10h18"/></svg>
                            <span>${msg("jaysonCalendarTitle")}</span>
                        </div>
                        <div class="calendar-month" id="jayson-calendar">
                            <b>&nbsp;</b>
                            <div class="calendar-grid"></div>
                        </div>
                    </section>
                </div>
            </aside>
        </main>

        <footer class="site-footer">
            <span>© 2026 Jayson's Blog</span>
            <a href="https://blog.fjayson.com/rss.xml" rel="noopener">${msg("jaysonFooterRss")}</a>
            <a href="https://blog.fjayson.com/sitemap.xml" rel="noopener">${msg("jaysonFooterSitemap")}</a>
            <a href="https://fjayson.com/" rel="noopener">${msg("jaysonNavSiteNav")}</a>
            <a href="https://auth.fjayson.com/">${msg("jaysonFooterDesc")}</a>
        </footer>

        <div class="corner-actions">
            <button class="scroll-top" id="jayson-scroll-top" type="button" title="${msg('jaysonBackToTop')}" aria-label="${msg('jaysonBackToTop')}" hidden>
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m5 12 7-7 7 7"/><path d="M12 19V5"/></svg>
            </button>
            <button class="sidebar-toggle" id="jayson-toggle-left" type="button" title="${msg('jaysonCollapseLeft')}" aria-label="${msg('jaysonCollapseLeft')}" aria-expanded="true" aria-controls="left-sidebar">
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="2"/><path d="M9 3v18"/><path d="m16 15-3-3 3-3"/></svg>
            </button>
            <button class="sidebar-toggle" id="jayson-toggle-right" type="button" title="${msg('jaysonCollapseRight')}" aria-label="${msg('jaysonCollapseRight')}" aria-expanded="true" aria-controls="right-sidebar">
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="2"/><path d="M15 3v18"/><path d="m8 15 3-3-3-3"/></svg>
            </button>
        </div>

        <div class="mobile-overlay" id="jayson-mobile-overlay" hidden>
            <div class="mobile-drawer" role="dialog" aria-modal="true" aria-label="${msg('jaysonNavLabel')}">
                <div class="drawer-heading">
                    <span>Jayson's Blog</span>
                    <button type="button" class="icon-button" id="jayson-mobile-close" title="${msg('jaysonCloseMenu')}" aria-label="${msg('jaysonCloseMenu')}">
                        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg>
                    </button>
                </div>
                <div class="drawer-links">
                    <a href="https://blog.fjayson.com/" rel="noopener">
                        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 10.5 12 3l9 7.5"/><path d="M5 9.5V20h5v-6h4v6h5V9.5"/></svg>
                        <span>${msg("jaysonNavHome")}</span>
                    </a>
                    <a href="https://blog.fjayson.com/tags" rel="noopener">
                        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12.59 2.59A2 2 0 0 0 11.17 2H4a2 2 0 0 0-2 2v7.17a2 2 0 0 0 .59 1.42l8.7 8.7a2.43 2.43 0 0 0 3.42 0l6.58-6.58a2.43 2.43 0 0 0 0-3.42z"/><circle cx="7.5" cy="7.5" r="1.5"/></svg>
                        <span>${msg("jaysonNavTags")}</span>
                    </a>
                    <a href="https://blog.fjayson.com/archive" rel="noopener">
                        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2" y="3" width="20" height="5" rx="1"/><path d="M4 8v11a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8"/><path d="M10 12h4"/></svg>
                        <span>${msg("jaysonNavArchive")}</span>
                    </a>
                    <a href="https://blog.fjayson.com/categories" rel="noopener">
                        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/></svg>
                        <span>${msg("jaysonNavCategories")}</span>
                    </a>
                    <span class="drawer-section-label">
                        <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14.7 6.3a4 4 0 1 0 5 5L21 21H3l9.7-9.7a4 4 0 0 0 2-5z"/></svg>
                        <span>${msg("jaysonToolsTitle")}</span>
                    </span>
                    <a href="https://blog.fjayson.com/tools" rel="noopener">
                        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14.7 6.3a4 4 0 1 0 5 5L21 21H3l9.7-9.7a4 4 0 0 0 2-5z"/></svg>
                        <span>${msg("jaysonToolDev")}</span>
                    </a>
                    <a href="https://blog.fjayson.com/knowledge" rel="noopener">
                        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 7v14"/><path d="M3 18a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h5a4 4 0 0 1 4 4 4 4 0 0 1 4-4h5a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1h-6a3 3 0 0 0-3 3 3 3 0 0 0-3-3z"/></svg>
                        <span>${msg("jaysonNavKnowledge")}</span>
                    </a>
                    <a href="https://blog.fjayson.com/user/drive" rel="noopener">
                        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M17.5 19H9a7 7 0 1 1 6.71-9h1.79a4.5 4.5 0 1 1 0 9Z"/></svg>
                        <span>${msg("jaysonToolDrive")}</span>
                    </a>
                    <span class="drawer-section-label">
                        <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/><circle cx="5" cy="12" r="1"/></svg>
                        <span>${msg("jaysonNavMore")}</span>
                    </span>
                    <a href="https://blog.fjayson.com/dynamic" rel="noopener">
                        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 7v14"/><path d="M3 18a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h5a4 4 0 0 1 4 4 4 4 0 0 1 4-4h5a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1h-6a3 3 0 0 0-3 3 3 3 0 0 0-3-3z"/></svg>
                        <span>${msg("jaysonNavDynamic")}</span>
                    </a>
                    <a href="https://blog.fjayson.com/gallery" rel="noopener">
                        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-3.09-3.09a2 2 0 0 0-2.82 0L6 21"/></svg>
                        <span>${msg("jaysonNavGallery")}</span>
                    </a>
                    <a href="https://blog.fjayson.com/about" rel="noopener">
                        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z"/></svg>
                        <span>${msg("jaysonNavAbout")}</span>
                    </a>
                    <a href="https://blog.fjayson.com/friends" rel="noopener">
                        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 21a8 8 0 0 0-12 0"/><circle cx="12" cy="8" r="4"/><path d="M22 20c0-3.37-2-6.5-4-8a5 5 0 0 0-.45-8.3"/><path d="M2 20c0-3.37 2-6.5 4-8a5 5 0 0 1 .45-8.3"/></svg>
                        <span>${msg("jaysonNavFriends")}</span>
                    </a>
                    <a href="https://blog.fjayson.com/guestbook" rel="noopener">
                        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7.9 20A9 9 0 1 0 4 16.1L2 22Z"/></svg>
                        <span>${msg("jaysonNavGuestbook")}</span>
                    </a>
                </div>
            </div>
        </div>
    </div>
</body>
</html>
</#macro>
