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
    <script>
        (function () {
            var saved = null;
            try { saved = localStorage.getItem("jayson-auth-color-mode"); } catch (e) { saved = null; }
            var dark = saved === "dark" || saved === "light"
                ? saved === "dark"
                : window.matchMedia("(prefers-color-scheme: dark)").matches;
            var root = document.documentElement;
            root.classList.toggle("dark", dark);
            root.classList.toggle("jayson-theme-dark", dark);
            root.classList.toggle("jayson-theme-light", !dark);
            root.setAttribute("data-jayson-theme", dark ? "dark" : "light");
            var meta = document.querySelector('meta[name="theme-color"]');
            if (meta) meta.setAttribute("content", dark ? "#141821" : "#eef1f8");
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
    <#if authenticationSession??>
        <script type="module">
            import { startSessionPolling, checkAuthSession } from "${url.resourcesPath}/js/authChecker.js";
            startSessionPolling("${url.ssoLoginInOtherTabsUrl}");
            <#if authenticationSession.authSessionIdHash??>checkAuthSession("${authenticationSession.authSessionIdHash}");</#if>
        </script>
    </#if>
</head>
<body class="jayson-auth-body ${bodyClass}">
    <div class="site-shell">
        <div class="top-row">
            <header class="navbar">
                <a class="brand" href="https://blog.fjayson.com/" rel="noopener" aria-label="${msg('jaysonNavBlog')}">
                    <img class="brand-logo brand-logo-light" src="${url.resourcesPath}/images/site-light.png?v=logo-2" width="30" height="30" alt="" />
                    <img class="brand-logo brand-logo-dark" src="${url.resourcesPath}/images/site-dark.png?v=logo-2" width="30" height="30" alt="" />
                    <span>${(realm.displayName?has_content)?then(realm.displayName, msg("jaysonBrandName"))}</span>
                </a>

                <nav class="desktop-navigation" aria-label="Site navigation">
                    <a href="https://blog.fjayson.com/" rel="noopener">
                        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 10.5 12 3l9 7.5"/><path d="M5 9.5V20h5v-6h4v6h5V9.5"/></svg>
                        <span>${msg("jaysonNavBlog")}</span>
                    </a>
                    <a href="https://fjayson.com/" rel="noopener">
                        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><polygon points="16.24 7.76 14.12 14.12 7.76 16.24 9.88 9.88 16.24 7.76"/></svg>
                        <span>${msg("jaysonNavPortal")}</span>
                    </a>
                </nav>

                <div class="nav-actions">
                    <#if realm.internationalizationEnabled && locale.supported?size gt 1>
                        <div class="nav-dropdown jayson-locale" id="kc-locale">
                            <button type="button" class="locale-trigger" id="kc-current-locale-link"
                                    aria-haspopup="listbox" aria-expanded="false" aria-controls="language-switch1"
                                    title="${msg('jaysonLanguage')}">
                                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><path d="M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20"/><path d="M2 12h20"/></svg>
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
                        <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12a9 9 0 1 1-2.64-6.36"/><polyline points="21 3 21 9 15 9"/></svg>
                    </button>

                    <button type="button" class="icon-button" id="jayson-theme-toggle" title="${msg('jaysonToggleTheme')}" aria-label="${msg('jaysonToggleTheme')}" aria-pressed="false">
                        <svg class="icon-sun" width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2"/><path d="M12 20v2"/><path d="m4.93 4.93 1.41 1.41"/><path d="m17.66 17.66 1.41 1.41"/><path d="M2 12h2"/><path d="M20 12h2"/><path d="m6.34 17.66-1.41 1.41"/><path d="m19.07 4.93-1.41 1.41"/></svg>
                        <svg class="icon-moon" width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z"/></svg>
                    </button>
                </div>
            </header>
        </div>

        <section class="hero" aria-label="Header banner">
            <div class="hero-slides" id="jayson-hero-slides" aria-hidden="true" data-fallback="${url.resourcesPath}/images/wallpapers/d1.avif">
                <div class="hero-image hero-image-current" style="background-image: url('${url.resourcesPath}/images/wallpapers/d1.avif');"></div>
            </div>
            <div class="hero-scrim" aria-hidden="true"></div>
            <div class="hero-content">
                <div class="hero-title">${(realm.displayName?has_content)?then(realm.displayName, msg("jaysonBrandName"))}</div>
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

        <main class="auth-main">
            <section class="card auth-card card-pf" aria-labelledby="kc-page-title">
                <header class="auth-card-header login-pf-header">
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
            </section>
        </main>

        <footer class="site-footer">
            <span>© 2026 Jayson</span>
            <a href="https://blog.fjayson.com/" rel="noopener">Jayson's Blog</a>
            <a href="https://fjayson.com/" rel="noopener">fjayson.com</a>
            <span>${msg("jaysonFooterDesc")}</span>
        </footer>
    </div>
</body>
</html>
</#macro>
