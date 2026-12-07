import { writeFileSync } from "node:fs";

const {
    KEYCLOAK_ADMIN_URL = "http://127.0.0.1:5980",
    KEYCLOAK_REALM = "fjayson",
    KEYCLOAK_ADMIN_USER,
    KEYCLOAK_ADMIN_PASSWORD,
    KEYCLOAK_REALM_BACKUP,
} = process.env;
const provider = "jayson-registration-email-code";
const registrationFlow = "Jayson registration";

if (!KEYCLOAK_ADMIN_USER || !KEYCLOAK_ADMIN_PASSWORD) throw new Error("Set KEYCLOAK_ADMIN_USER and KEYCLOAK_ADMIN_PASSWORD");

const tokenResponse = await fetch(new URL("/realms/master/protocol/openid-connect/token", KEYCLOAK_ADMIN_URL), {
    method: "POST",
    body: new URLSearchParams({
        grant_type: "password", client_id: "admin-cli",
        username: KEYCLOAK_ADMIN_USER, password: KEYCLOAK_ADMIN_PASSWORD,
    }),
});
if (!tokenResponse.ok) throw new Error(`Keycloak admin login failed (${tokenResponse.status})`);
const { access_token: token } = await tokenResponse.json();
const root = `/admin/realms/${encodeURIComponent(KEYCLOAK_REALM)}`;

async function api(path, method = "GET", body) {
    const response = await fetch(new URL(root + path, KEYCLOAK_ADMIN_URL), {
        method,
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (!response.ok) throw new Error(`${method} ${path || "/"} failed (${response.status})`);
    const text = await response.text();
    return text ? JSON.parse(text) : undefined;
}

const [realm, profile, providers, scopes, initialFlows] = await Promise.all([
    api(""), api("/users/profile"), api("/authentication/form-action-providers"), api("/client-scopes"), api("/authentication/flows"),
]);
if (!providers.some((item) => item.id === provider)) throw new Error("Install the Jayson Keycloak provider JAR before configuring the realm");
const profileScope = scopes.find((scope) => scope.name === "profile");
if (!profileScope) throw new Error("The realm has no profile client scope");
const mapperPath = `/client-scopes/${profileScope.id}/protocol-mappers/models`;
const existingNicknames = (await api(mapperPath)).filter((mapper) => mapper.config?.["claim.name"] === "nickname");
if (existingNicknames.some((mapper) => mapper.config["user.attribute"] !== "nickname")) throw new Error("A different nickname mapper is already configured");

if (KEYCLOAK_REALM_BACKUP) {
    writeFileSync(KEYCLOAK_REALM_BACKUP, JSON.stringify({
        registrationFlow: realm.registrationFlow, loginTheme: realm.loginTheme ?? "",
        profile, nicknameMapperIds: existingNicknames.map((mapper) => mapper.id),
    }, null, 2), { mode: 0o600, flag: "wx" });
}

if (!initialFlows.some((flow) => flow.alias === registrationFlow)) {
    const source = initialFlows.find((flow) => flow.alias === "registration" && flow.builtIn);
    if (!source) throw new Error("Built-in registration flow not found");
    await api(`/authentication/flows/${encodeURIComponent(source.alias)}/copy`, "POST", { newName: registrationFlow });
}
const executionsPath = `/authentication/flows/${encodeURIComponent(registrationFlow)}/executions`;
const executions = await api(executionsPath);
const registrationForm = executions.find((execution) => execution.level === 0 && execution.authenticationFlow && execution.providerId === "registration-page-form");
const formFlow = registrationForm?.flowId && await api(`/authentication/flows/${registrationForm.flowId}`);
if (!formFlow) throw new Error("Registration form subflow not found");
const formPath = `/authentication/flows/${encodeURIComponent(formFlow.alias)}/executions`;
if (!(await api(formPath)).some((execution) => execution.providerId === provider)) {
    await api(formPath + "/execution", "POST", { provider });
}
const actions = await api(formPath);
const verification = actions.find((execution) => execution.providerId === provider);
if (!verification || !actions.some((execution) => execution.providerId === "registration-user-creation" && execution.index < verification.index)) {
    throw new Error("Registration email verification must run after user creation in the form subflow");
}
if (verification.requirement !== "REQUIRED") await api(formPath, "PUT", { ...verification, requirement: "REQUIRED" });

const passwordAction = actions.find((execution) => execution.providerId === "registration-password-action" && execution.requirement === "REQUIRED");
if (!passwordAction) throw new Error("Registration password validation is unavailable");
const passwordConfig = { always_set_password_on_register_form: "true" };
if (passwordAction.authenticationConfig) {
    const path = `/authentication/config/${passwordAction.authenticationConfig}`;
    const existing = await api(path);
    if (existing.config?.always_set_password_on_register_form !== "true") {
        await api(path, "PUT", { ...existing, config: { ...existing.config, ...passwordConfig } });
    }
} else {
    await api(`/authentication/executions/${passwordAction.id}/config`, "POST", { alias: "Jayson registration password", config: passwordConfig });
}

for (const attribute of profile.attributes) {
    if (attribute.name === "firstName" || attribute.name === "lastName") delete attribute.required;
}
if (!profile.attributes.some((attribute) => attribute.name === "nickname")) {
    profile.attributes.push({
        name: "nickname", displayName: "${jaysonNickname}",
        permissions: { view: ["admin", "user"], edit: ["admin", "user"] },
        validations: { length: { min: 1, max: 40 } },
        multivalued: false,
    });
}
await api("/users/profile", "PUT", profile);

if (existingNicknames.length === 0) {
    await api(mapperPath, "POST", {
        name: "jayson nickname", protocol: "openid-connect", protocolMapper: "oidc-usermodel-attribute-mapper",
        config: {
            "user.attribute": "nickname", "claim.name": "nickname", "jsonType.label": "String",
            "id.token.claim": "true", "access.token.claim": "false", "userinfo.token.claim": "true",
        },
    });
} else if (existingNicknames[0].config["id.token.claim"] !== "true") {
    const mapper = existingNicknames[0];
    mapper.config["id.token.claim"] = "true";
    await api(`${mapperPath}/${mapper.id}`, "PUT", mapper);
}

await api("", "PUT", { registrationFlow, loginTheme: "jayson" });
const result = await api("");
if (result.loginTheme !== "jayson" || result.registrationFlow !== registrationFlow) throw new Error("Realm login theme or registration flow was not applied");
console.log(`Applied the Jayson login theme and registration flow to ${KEYCLOAK_REALM}`);
