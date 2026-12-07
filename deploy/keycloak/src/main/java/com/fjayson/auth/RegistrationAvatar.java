package com.fjayson.auth;

import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.MessageDigest;
import java.time.Instant;
import java.util.Base64;
import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;
import org.keycloak.models.RealmModel;

record RegistrationAvatar(String url, String source) {
    static final String ORIGIN = "jaysonAvatarBlogOrigin";
    static final String CLIENT = "jaysonAvatarClientId";
    static final String PICTURE_ATTRIBUTE = "picture";
    static final String SOURCE_ATTRIBUTE = "jayson_registration_picture_source";
    static final String VALIDATED = RegistrationAvatar.class.getName();

    static RegistrationAvatar verify(RealmModel realm, String value) {
        if (value.length() > 800) return null;
        String[] parts = value.split("\\.", -1);
        if (parts.length != 5 || !"v1".equals(parts[0]) || (!"preset".equals(parts[2]) && !"upload".equals(parts[2]))) return null;
        String clientId = realm.getAttribute(CLIENT);
        var client = clientId == null ? null : realm.getClientByClientId(clientId);
        if (client == null || client.getSecret() == null || client.getSecret().isEmpty()) return null;
        try {
            if (Long.parseLong(parts[1]) <= Instant.now().getEpochSecond()) return null;
            var mac = Mac.getInstance("HmacSHA256");
            mac.init(new SecretKeySpec(client.getSecret().getBytes(StandardCharsets.UTF_8), "HmacSHA256"));
            String payload = String.join(".", parts[0], parts[1], parts[2], parts[3]);
            byte[] expected = mac.doFinal(("jayson-registration-avatar\0" + payload).getBytes(StandardCharsets.UTF_8));
            if (!MessageDigest.isEqual(expected, Base64.getUrlDecoder().decode(parts[4]))) return null;
            String url = new String(Base64.getUrlDecoder().decode(parts[3]), StandardCharsets.UTF_8);
            URI uri = URI.create(url);
            if (url.length() > 512 || uri.getHost() == null || uri.getUserInfo() != null
                    || (!"https".equals(uri.getScheme()) && !"http".equals(uri.getScheme()))) return null;
            return new RegistrationAvatar(url, parts[2]);
        } catch (IllegalArgumentException error) {
            return null;
        } catch (GeneralSecurityException error) {
            throw new IllegalStateException(error);
        }
    }
}
