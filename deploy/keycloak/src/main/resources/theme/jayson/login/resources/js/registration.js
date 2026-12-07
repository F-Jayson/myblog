const form = document.querySelector("#kc-register-form");
const notice = document.querySelector("#registration-notice");

if (form && notice) {
    form.addEventListener("submit", async (event) => {
        const action = event.submitter;
        if (action?.name !== "registrationAction") return;
        event.preventDefault();
        const payload = new URLSearchParams({ registrationAction: action.value });
        for (const name of ["username", "email", "nickname", "registrationCaptcha", "registrationCaptchaId"]) {
            payload.set(name, form.elements.namedItem(name).value);
        }
        const buttons = [...form.querySelectorAll("button")];
        buttons.forEach((button) => { button.disabled = true; });
        form.setAttribute("aria-busy", "true");
        try {
            const response = await fetch(form.action, { method: "POST", body: payload, credentials: "same-origin" });
            const next = new DOMParser().parseFromString(await response.text(), "text/html");
            const challenge = next.querySelector("#registration-challenge");
            const nextForm = next.querySelector("#kc-register-form");
            const nextNotice = next.querySelector("#registration-notice");
            if (!nextForm || !challenge || !nextNotice) {
                const target = new URL(response.url);
                if (target.origin === window.location.origin) window.location.assign(target.href);
                return;
            }
            form.action = nextForm.getAttribute("action");
            const current = form.querySelector("#registration-challenge");
            current.querySelector("img").src = challenge.querySelector("img").src;
            form.elements.namedItem("registrationCaptchaId").value = challenge.querySelector("#registrationCaptchaId").value;
            const captcha = form.elements.namedItem("registrationCaptcha");
            captcha.value = "";
            notice.textContent = nextNotice.textContent;
            notice.dataset.sent = nextNotice.dataset.sent;
            if (nextNotice.dataset.sent === "true") {
                const emailCode = form.elements.namedItem("emailCode");
                emailCode.value = "";
                emailCode.removeAttribute("aria-invalid");
                emailCode.removeAttribute("aria-describedby");
                form.querySelector("#error-emailCode")?.remove();
                emailCode.focus();
            } else {
                captcha.focus();
            }
        } catch {
            notice.textContent = notice.dataset.unavailable;
            notice.dataset.sent = "false";
        } finally {
            buttons.forEach((button) => { button.disabled = false; });
            form.removeAttribute("aria-busy");
        }
    });
}
