package com.fjayson.auth;

import jakarta.ws.rs.core.MultivaluedMap;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.security.SecureRandom;
import java.util.HexFormat;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.UUID;
import java.util.regex.Pattern;
import org.jboss.logging.Logger;
import org.keycloak.Config;
import org.keycloak.authentication.FormAction;
import org.keycloak.authentication.FormActionFactory;
import org.keycloak.authentication.FormContext;
import org.keycloak.authentication.ValidationContext;
import org.keycloak.email.EmailException;
import org.keycloak.email.EmailSenderProvider;
import org.keycloak.events.Errors;
import org.keycloak.forms.login.LoginFormsProvider;
import org.keycloak.models.AuthenticationExecutionModel;
import org.keycloak.models.KeycloakSession;
import org.keycloak.models.KeycloakSessionFactory;
import org.keycloak.models.RealmModel;
import org.keycloak.models.SingleUseObjectProvider;
import org.keycloak.models.UserModel;
import org.keycloak.models.utils.FormMessage;
import org.keycloak.provider.ProviderConfigProperty;

public final class VerifyRegistrationEmail implements FormAction, FormActionFactory {
    public static final String ID = "jayson-registration-email-code";
    private static final String CAPTCHA_NOTE = ID + ":captcha";
    private static final String EMAIL_NOTE = ID + ":email";
    private static final long CAPTCHA_SECONDS = 180;
    private static final long EMAIL_SECONDS = 600;
    private static final long RESEND_SECONDS = 60;
    private static final int EMAIL_ATTEMPTS = 5;
    private static final Pattern EMAIL = Pattern.compile("[^\\s@]+@[^\\s@]+\\.[^\\s@]+");
    private static final Pattern EMAIL_CODE = Pattern.compile("[0-9]{6}");
    private static final SecureRandom RANDOM = new SecureRandom();
    private static final Logger LOG = Logger.getLogger(VerifyRegistrationEmail.class);

    @Override
    public void buildPage(FormContext context, LoginFormsProvider form) {
        String code = RegistrationCaptcha.code();
        String challenge = UUID.randomUUID().toString();
        SingleUseObjectProvider store = context.getSession().singleUseObjects();
        String previous = context.getAuthenticationSession().getAuthNote(CAPTCHA_NOTE);
        if (previous != null) store.remove(CAPTCHA_NOTE + previous);
        store.put(CAPTCHA_NOTE + challenge, CAPTCHA_SECONDS, Map.of("digest", digest(challenge, code)));
        context.getAuthenticationSession().setAuthNote(CAPTCHA_NOTE, challenge);
        form.setAttribute("registrationCaptchaId", challenge);
        form.setAttribute("registrationCaptchaImage", RegistrationCaptcha.image(code));
        String avatarOrigin = context.getRealm().getAttribute(RegistrationAvatar.ORIGIN);
        if (avatarOrigin != null && !avatarOrigin.isEmpty()) {
            form.setAttribute("registrationAvatarEndpoint", avatarOrigin + "/api/auth/oidc/avatars");
            if ("POST".equals(context.getHttpRequest().getHttpMethod())) {
                String selection = value(context.getHttpRequest().getDecodedFormParameters(), "avatarSelection");
                RegistrationAvatar avatar = RegistrationAvatar.verify(context.getRealm(), selection);
                if (avatar != null) {
                    form.setAttribute("registrationAvatarSelection", selection);
                    form.setAttribute("registrationAvatarPreview", avatar.url());
                }
            }
        }
    }

    @Override
    public void validate(ValidationContext context) {
        MultivaluedMap<String, String> fields = context.getHttpRequest().getDecodedFormParameters();
        String action = value(fields, "registrationAction");
        String email = value(fields, "email").toLowerCase(Locale.ROOT);
        if ("refresh".equals(action)) {
            redisplay(context, fields, "jaysonCaptchaRefreshed");
            return;
        }
        if ("send".equals(action)) {
            redisplay(context, fields, sendCode(context, fields, email));
            return;
        }

        String nickname = value(fields, "nickname");
        if (nickname.isEmpty() || nickname.length() > 40 || nickname.codePoints().anyMatch(Character::isISOControl)) {
            context.error(Errors.INVALID_REGISTRATION);
            context.validationError(fields, List.of(new FormMessage("nickname", "jaysonNicknameInvalid")));
            return;
        }

        String selection = value(fields, "avatarSelection");
        if (!selection.isEmpty()) {
            RegistrationAvatar avatar = RegistrationAvatar.verify(context.getRealm(), selection);
            if (avatar == null) {
                context.error(Errors.INVALID_REGISTRATION);
                context.validationError(fields, List.of(new FormMessage("avatarSelection", "jaysonAvatarInvalid")));
                return;
            }
            context.getSession().setAttribute(RegistrationAvatar.VALIDATED, avatar);
        }

        String id = context.getAuthenticationSession().getAuthNote(EMAIL_NOTE);
        SingleUseObjectProvider store = context.getSession().singleUseObjects();
        Map<String, String> sent = id == null ? null : store.get(EMAIL_NOTE + id);
        String code = value(fields, "emailCode");
        if (sent == null || !email.equals(sent.get("email"))) {
            context.error(Errors.INVALID_REGISTRATION);
            context.validationError(fields, List.of(new FormMessage("emailCode", "jaysonEmailCodeMissing")));
            return;
        }
        if (!EMAIL_CODE.matcher(code).matches() || !claimEmailAttempt(store, id) ||
                !matches(sent.get("digest"), digest(id, email, code))) {
            context.error(Errors.INVALID_REGISTRATION);
            context.validationError(fields, List.of(new FormMessage("emailCode", "jaysonEmailCodeInvalid")));
            return;
        }
        context.success();
    }

    private String sendCode(ValidationContext context, MultivaluedMap<String, String> fields, String email) {
        if (email.length() > 190 || !EMAIL.matcher(email).matches()) return "jaysonEmailInvalid";
        var auth = context.getAuthenticationSession();
        var session = context.getSession();
        var store = session.singleUseObjects();
        String challenge = auth.getAuthNote(CAPTCHA_NOTE);
        if (challenge == null || !challenge.equals(value(fields, "registrationCaptchaId"))) return "jaysonCaptchaInvalid";
        Map<String, String> captcha = store.remove(CAPTCHA_NOTE + challenge);
        String answer = value(fields, "registrationCaptcha").toUpperCase(Locale.ROOT);
        if (captcha == null || answer.length() != 6 || !matches(captcha.get("digest"), digest(challenge, answer))) {
            return "jaysonCaptchaInvalid";
        }
        String realm = context.getRealm().getId();
        String ip = session.getContext().getConnection().getRemoteAddr();
        if (!store.putIfAbsent(EMAIL_NOTE + ":ip:" + digest(realm, ip), 2) ||
                !store.putIfAbsent(EMAIL_NOTE + ":address:" + digest(realm, email), RESEND_SECONDS) ||
                !store.putIfAbsent(EMAIL_NOTE + ":session:" + digest(auth.getParentSession().getId(), auth.getTabId()), RESEND_SECONDS)) {
            return "jaysonEmailCodeCooldown";
        }
        if (session.users().getUserByEmail(context.getRealm(), email) != null) return "jaysonEmailCodeSent";

        String code = String.format(Locale.ROOT, "%06d", RANDOM.nextInt(1_000_000));
        String id = UUID.randomUUID().toString();
        try {
            session.getProvider(EmailSenderProvider.class).send(context.getRealm().getSmtpConfig(), email,
                    "Jayson 统一账号注册验证码", "你的注册验证码为 " + code + "，10 分钟内有效。",
                    "<p>你的注册验证码为 <strong>" + code + "</strong>，10 分钟内有效。</p>");
        } catch (EmailException error) {
            LOG.warn("Unable to send registration email code");
            return "jaysonEmailCodeDeliveryFailed";
        }
        String previous = auth.getAuthNote(EMAIL_NOTE);
        if (previous != null) store.remove(EMAIL_NOTE + previous);
        store.put(EMAIL_NOTE + id, EMAIL_SECONDS, Map.of("email", email, "digest", digest(id, email, code)));
        auth.setAuthNote(EMAIL_NOTE, id);
        return "jaysonEmailCodeSent";
    }

    private static boolean claimEmailAttempt(SingleUseObjectProvider store, String id) {
        for (int attempt = 0; attempt < EMAIL_ATTEMPTS; attempt++) {
            if (store.putIfAbsent(EMAIL_NOTE + ":attempt:" + id + ":" + attempt, EMAIL_SECONDS)) return true;
        }
        return false;
    }

    private static void redisplay(ValidationContext context, MultivaluedMap<String, String> fields, String message) {
        fields.remove("password");
        fields.remove("password-confirm");
        context.error(Errors.INVALID_REGISTRATION);
        context.excludeOtherErrors();
        context.validationError(fields, List.of(new FormMessage("registrationNotice", message)));
    }

    private static String value(MultivaluedMap<String, String> fields, String name) {
        String value = fields.getFirst(name);
        return value == null ? "" : value.trim();
    }

    private static String digest(String... values) {
        try {
            byte[] bytes = String.join("\n", values).getBytes(StandardCharsets.UTF_8);
            return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(bytes));
        } catch (NoSuchAlgorithmException error) {
            throw new IllegalStateException(error);
        }
    }

    private static boolean matches(String expected, String supplied) {
        return expected != null && MessageDigest.isEqual(expected.getBytes(StandardCharsets.US_ASCII), supplied.getBytes(StandardCharsets.US_ASCII));
    }

    @Override
    public void success(FormContext context) {
        var auth = context.getAuthenticationSession();
        context.getSession().singleUseObjects().remove(EMAIL_NOTE + auth.getAuthNote(EMAIL_NOTE));
        auth.removeAuthNote(EMAIL_NOTE);
        context.getUser().setEmailVerified(true);
        if (context.getSession().getAttribute(RegistrationAvatar.VALIDATED) instanceof RegistrationAvatar avatar) {
            context.getUser().setSingleAttribute(RegistrationAvatar.PICTURE_ATTRIBUTE, avatar.url());
            context.getUser().setSingleAttribute(RegistrationAvatar.SOURCE_ATTRIBUTE, avatar.source());
        }
    }

    @Override public String getId() { return ID; }
    @Override public String getDisplayType() { return "Jayson registration email code"; }
    @Override public String getHelpText() { return "Requires a six-character alphanumeric CAPTCHA before sending a registration email code."; }
    @Override public String getReferenceCategory() { return null; }
    @Override public boolean isConfigurable() { return false; }
    @Override public boolean isUserSetupAllowed() { return false; }
    @Override public boolean requiresUser() { return false; }
    @Override public boolean configuredFor(KeycloakSession session, RealmModel realm, UserModel user) { return true; }
    @Override public void setRequiredActions(KeycloakSession session, RealmModel realm, UserModel user) {}
    @Override public List<ProviderConfigProperty> getConfigProperties() { return List.of(); }
    @Override public AuthenticationExecutionModel.Requirement[] getRequirementChoices() {
        return new AuthenticationExecutionModel.Requirement[] { AuthenticationExecutionModel.Requirement.REQUIRED, AuthenticationExecutionModel.Requirement.DISABLED };
    }
    @Override public FormAction create(KeycloakSession session) { return this; }
    @Override public void init(Config.Scope config) {}
    @Override public void postInit(KeycloakSessionFactory factory) {}
    @Override public void close() {}
}
