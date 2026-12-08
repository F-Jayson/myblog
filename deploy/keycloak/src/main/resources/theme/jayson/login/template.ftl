<#import "blog-shell.ftl" as blog>
<#macro registrationLayout bodyClass="" displayInfo=false displayMessage=true displayRequiredFields=false>
<!DOCTYPE html>
<html lang="${(locale.currentLanguageTag)!'zh-CN'}"<#if locale?? && locale.rtl?? && locale.rtl> dir="rtl"</#if> class="jayson-auth-html">
<head>
    <meta charset="utf-8" />
    <meta http-equiv="Content-Type" content="text/html; charset=UTF-8" />
    <meta name="referrer" content="no-referrer" />
    <meta name="robots" content="noindex, nofollow" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <meta name="theme-color" content="#e9f1ed" />
    <#if properties.meta?has_content>
        <#list properties.meta?split(' ') as meta>
            <meta name="${meta?split('==')[0]}" content="${meta?split('==')[1]}" />
        </#list>
    </#if>
    <title>${msg("loginTitle",(realm.displayName!''))}</title>
    <link rel="icon" type="image/png" href="${url.resourcesPath}/images/site-light.png?v=logo-2" />

    <@blog.appearance />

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
    <@blog.page assets=url.resourcesPath language=(locale.currentLanguageTag)!'zh-CN'; area>
        <#if area == "navigation">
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

        <#elseif area == "content">
                <section class="card content-card auth-card" aria-labelledby="kc-page-title">
                    <header class="auth-card-header">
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
        </#if>
    </@blog.page>
</body>
</html>
</#macro>
