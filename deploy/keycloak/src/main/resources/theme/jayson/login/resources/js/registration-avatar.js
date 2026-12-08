const chooser = document.querySelector("#registration-avatars");

if (chooser) {
    const form = chooser.form || chooser.closest("form");
    const fileInput = chooser.querySelector("#registration-avatar-file");
    const selection = chooser.querySelector("#registration-avatar-selection");
    const preview = chooser.querySelector("#registration-avatar-preview");
    const presets = chooser.querySelector("#registration-avatar-presets");
    const status = chooser.querySelector("#registration-avatar-status");
    const endpoint = chooser.dataset.endpoint;
    const allowedTypes = new Set(["image/png", "image/jpeg", "image/gif", "image/webp", "image/avif"]);
    let file;
    let objectUrl;
    let uploading = false;
    const uploadButton = chooser.querySelector("#registration-avatar-upload");

    function showAvatar(url = "", token = "") {
        if (objectUrl && objectUrl !== url) {
            URL.revokeObjectURL(objectUrl);
            objectUrl = undefined;
        }
        selection.value = token;
        if (url) preview.src = url;
        else preview.removeAttribute("src");
        preview.hidden = !url;
        for (const button of presets.querySelectorAll("button")) {
            button.setAttribute("aria-pressed", String(button.dataset.selection === token));
        }
    }

    chooser.querySelector("#registration-avatar-reset").addEventListener("click", () => {
        file = undefined;
        fileInput.value = "";
        status.textContent = "";
        showAvatar();
    });
    uploadButton.addEventListener("click", () => fileInput.click());

    fileInput.addEventListener("change", () => {
        const candidate = fileInput.files[0];
        if (!candidate) return;
        if (!allowedTypes.has(candidate.type) || candidate.size > 3 * 1024 * 1024) {
            fileInput.value = "";
            status.textContent = chooser.dataset.invalidFile;
            return;
        }
        file = candidate;
        status.textContent = "";
        const next = URL.createObjectURL(file);
        showAvatar(next);
        objectUrl = next;
    });

    form.addEventListener("submit", async (event) => {
        if (!file || event.submitter?.name === "registrationAction") return;
        event.preventDefault();
        if (uploading) return;
        uploading = true;
        const buttons = Array.from(form.querySelectorAll("button:not(:disabled)"));
        buttons.forEach((button) => { button.disabled = true; });
        fileInput.disabled = true;
        chooser.setAttribute("aria-busy", "true");
        status.textContent = chooser.dataset.uploading;
        const body = new FormData();
        body.append("file", file);
        let proceed = false;
        try {
            const response = await fetch(endpoint, { method: "POST", body, credentials: "omit", signal: AbortSignal.timeout(60000) });
            const uploaded = await response.json();
            if (!response.ok || typeof uploaded.url !== "string" || typeof uploaded.selection !== "string") throw new Error("Avatar upload failed");
            showAvatar(uploaded.url, uploaded.selection);
            file = undefined;
            fileInput.value = "";
            status.textContent = "";
            proceed = true;
        } catch {
            status.textContent = chooser.dataset.uploadFailed;
        } finally {
            uploading = false;
            fileInput.disabled = false;
            buttons.forEach((button) => { button.disabled = false; });
            chooser.removeAttribute("aria-busy");
        }
        if (proceed) form.requestSubmit(event.submitter ?? undefined);
    });

    try {
        const response = await fetch(endpoint, { credentials: "omit", signal: AbortSignal.timeout(12000) });
        if (!response.ok) throw new Error("Avatar picker is unavailable");
        const { presets: choices, uploadEnabled } = await response.json();
        for (const [index, preset] of choices.entries()) {
            const button = document.createElement("button");
            button.type = "button";
            button.dataset.selection = preset.selection;
            button.setAttribute("aria-pressed", String(preview.getAttribute("src") === preset.url));
            button.setAttribute("aria-label", `${chooser.dataset.presetLabel} ${index + 1}`);
            const image = document.createElement("img");
            image.src = preset.url;
            image.alt = "";
            image.loading = "lazy";
            button.append(image);
            button.addEventListener("click", () => {
                file = undefined;
                fileInput.value = "";
                status.textContent = "";
                showAvatar(preset.url, preset.selection);
            });
            presets.append(button);
        }
        uploadButton.hidden = !uploadEnabled;
        chooser.hidden = choices.length === 0 && !uploadEnabled && !selection.value;
    } catch {
        if (selection.value || chooser.querySelector("#error-avatarSelection")) chooser.hidden = false;
    }
}
