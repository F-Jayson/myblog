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
        <#if type == "password">
            <div class="pf-c-input-group">
                <input id="${field}" name="${field}" class="pf-c-form-control" type="password" autocomplete="${autocomplete}"
                       maxlength="${maxlength}" required
                       <#if messagesPerField.existsError(field)>aria-invalid="true" aria-describedby="error-${field}"</#if>>
                <button class="pf-c-button pf-m-control" type="button" aria-label="${msg('showPassword')}"
                        aria-controls="${field}" data-password-toggle
                        data-icon-show="fa fa-eye" data-icon-hide="fa fa-eye-slash"
                        data-label-show="${msg('showPassword')}" data-label-hide="${msg('hidePassword')}">
                    <i class="fa fa-eye" aria-hidden="true"></i>
                </button>
            </div>
        <#else>
            <input id="${field}" name="${field}" class="form-control" type="${type}" autocomplete="${autocomplete}"
                   maxlength="${maxlength}" required value="${(register.formData[field])!''}"
                   <#if messagesPerField.existsError(field)>aria-invalid="true" aria-describedby="error-${field}"</#if>>
        </#if>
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

            <#if registrationAvatarEndpoint??>
                <fieldset id="registration-avatars" class="registration-avatars" hidden data-endpoint="${registrationAvatarEndpoint}"
                          data-preset-label="${msg('jaysonAvatarPreset')}" data-invalid-file="${msg('jaysonAvatarFileInvalid')}"
                          data-upload-failed="${msg('jaysonAvatarUploadFailed')}" data-uploading="${msg('jaysonAvatarUploading')}">
                    <legend class="sr-only">${msg("jaysonAvatar")}</legend>
                    <div class="registration-avatars-title" aria-hidden="true">
                        <span>${msg("jaysonAvatar")}</span>
                    </div>
                    <div class="registration-avatar-controls">
                        <div class="registration-avatar-preview">
                            <span class="registration-avatar-placeholder" aria-hidden="true">
                                <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="8" r="4"/><path d="M20 21a8 8 0 0 0-16 0"/></svg>
                            </span>
                            <img id="registration-avatar-preview" alt="${msg('jaysonAvatarPreview')}" <#if registrationAvatarPreview??>src="${registrationAvatarPreview}"<#else>hidden</#if>>
                        </div>
                        <div class="registration-avatar-actions">
                            <button id="registration-avatar-reset" class="registration-secondary" type="button">${msg("jaysonAvatarRandom")}</button>
                            <button type="button" class="registration-secondary" id="registration-avatar-upload" hidden>${msg("jaysonAvatarUpload")}</button>
                            <input id="registration-avatar-file" class="registration-avatar-file" type="file" hidden
                                   accept="image/png,image/jpeg,image/gif,image/webp,image/avif">
                        </div>
                    </div>
                    <div id="registration-avatar-presets" class="registration-avatar-presets" aria-label="${msg('jaysonAvatarPresets')}"></div>
                    <input id="registration-avatar-selection" type="hidden" name="avatarSelection" value="${registrationAvatarSelection!''}">
                    <p id="registration-avatar-status" role="status" class="registration-notice"></p>
                    <@fieldError field="avatarSelection"/>
                </fieldset>
            </#if>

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
            <#if message?has_content && !messagesPerField.existsError('username','email','nickname','emailCode','password','password-confirm','registrationNotice','avatarSelection')>
                <p class="field-error" role="alert">${kcSanitize(message.summary)?no_esc}</p>
            </#if>
            <button class="btn btn-primary btn-block" type="submit" <#if !registrationCaptchaId??>disabled</#if>>${msg("doRegister")}</button>
            <a class="registration-back" href="${url.loginUrl}">${msg("backToLogin")}</a>
        </form>
        <script type="module" src="${url.resourcesPath}/js/passwordVisibility.js"></script>
        <script type="module" src="${url.resourcesPath}/js/registration.js"></script>
        <#if registrationAvatarEndpoint??><script type="module" src="${url.resourcesPath}/js/registration-avatar.js"></script></#if>
    </#if>
</@layout.registrationLayout>
