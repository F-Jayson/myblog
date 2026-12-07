<#ftl output_format="HTML" auto_esc=true>
<#import "template.ftl" as layout>
<#macro fieldError field>
    <#if messagesPerField.existsError(field)>
        <span class="field-error" id="error-${field}">${kcSanitize(messagesPerField.get(field))?no_esc}</span>
    </#if>
</#macro>
<#macro input field label type autocomplete maxlength>
    <div class="registration-field">
        <label for="${field}">${msg(label)}</label>
        <input id="${field}" name="${field}" class="form-control" type="${type}" autocomplete="${autocomplete}"
               maxlength="${maxlength}" required <#if type != 'password'>value="${(register.formData[field])!''}"</#if>
               <#if messagesPerField.existsError(field)>aria-invalid="true" aria-describedby="error-${field}"</#if>>
        <@fieldError field=field/>
    </div>
</#macro>
<@layout.registrationLayout displayMessage=false; section>
    <#if section == "header">
        ${msg("jaysonRegistrationTitle")}
    <#elseif section == "form">
        <form id="kc-register-form" method="post" action="${url.registrationAction}" class="jayson-register">
            <@input field="username" label="username" type="text" autocomplete="username" maxlength=64/>
            <@input field="email" label="email" type="email" autocomplete="email" maxlength=190/>
            <@input field="nickname" label="jaysonNickname" type="text" autocomplete="nickname" maxlength=40/>

            <#if registrationCaptchaId??>
                <div class="registration-field" id="registration-challenge">
                    <label for="registrationCaptcha">${msg("jaysonCaptcha")}</label>
                    <div class="registration-inline">
                        <input id="registrationCaptcha" name="registrationCaptcha" class="form-control" type="text"
                               autocomplete="off" maxlength="6" aria-describedby="registration-captcha-hint">
                        <button name="registrationAction" value="refresh" type="submit" formnovalidate
                                class="captcha-refresh" aria-label="${msg('jaysonRefreshCaptcha')}" title="${msg('jaysonRefreshCaptcha')}">
                            <img src="${registrationCaptchaImage}" width="128" height="30" alt="${msg('jaysonCaptcha')}">
                        </button>
                    </div>
                    <input id="registrationCaptchaId" name="registrationCaptchaId" type="hidden" value="${registrationCaptchaId}">
                    <small id="registration-captcha-hint">${msg("jaysonCaptchaHint")}</small>
                </div>
                <div class="registration-field">
                    <label for="emailCode">${msg("jaysonEmailCode")}</label>
                    <div class="registration-inline">
                        <input id="emailCode" name="emailCode" class="form-control" type="text" inputmode="numeric"
                               autocomplete="one-time-code" maxlength="6" pattern="[0-9]{6}" required
                               <#if messagesPerField.existsError('emailCode')>aria-invalid="true" aria-describedby="error-emailCode"</#if>>
                        <button id="registration-send" type="submit" name="registrationAction" value="send" formnovalidate
                                class="registration-secondary">${msg("jaysonSendEmailCode")}</button>
                    </div>
                    <@fieldError field="emailCode"/>
                </div>
                <p id="registration-notice" role="status" class="registration-notice"
                   data-sent="${(messagesPerField.get('registrationNotice') == msg('jaysonEmailCodeSent'))?c}"
                   data-unavailable="${msg('jaysonRegistrationRequestFailed')}">${kcSanitize(messagesPerField.get('registrationNotice'))?no_esc}</p>
            <#else>
                <p role="alert" class="field-error">${msg("jaysonRegistrationRequestFailed")}</p>
            </#if>

            <@input field="password" label="password" type="password" autocomplete="new-password" maxlength=200/>
            <@input field="password-confirm" label="passwordConfirm" type="password" autocomplete="new-password" maxlength=200/>
            <#if message?has_content && !messagesPerField.existsError('username','email','nickname','emailCode','password','password-confirm','registrationNotice')>
                <p class="field-error" role="alert">${kcSanitize(message.summary)?no_esc}</p>
            </#if>
            <button class="btn btn-primary btn-block" type="submit" <#if !registrationCaptchaId??>disabled</#if>>${msg("doRegister")}</button>
            <a class="registration-back" href="${url.loginUrl}">${msg("backToLogin")}</a>
        </form>
        <script type="module" src="${url.resourcesPath}/js/registration.js"></script>
    </#if>
</@layout.registrationLayout>
