(() => {
    "use strict";

    const shell = document.querySelector("[data-blog-shell]");
    if (!shell) return;

    const blog = new URL(shell.dataset.blogOrigin);
    const numbers = new Intl.NumberFormat(document.documentElement.lang || "zh-CN");

    function setText(element, value) {
        if (element && typeof value === "string" && value.trim()) {
            element.textContent = value.trim();
        }
    }

    function setImage(selector, value, alt) {
        const image = shell.querySelector(selector);
        if (!image || typeof value !== "string" || !value.trim()) return;
        try {
            const source = new URL(value, blog);
            if (source.protocol !== "https:" || source.username || source.password) return;
            const candidate = new Image();
            candidate.referrerPolicy = "no-referrer";
            candidate.onload = () => {
                image.src = source.href;
                if (alt) image.alt = alt;
            };
            candidate.src = source.href;
        } catch {
            // Keep the bundled image if the blog's configured URL is invalid.
        }
    }

    function renderTaxonomy(items, widgetSelector, queryKey) {
        if (!Array.isArray(items)) return;
        const widget = shell.querySelector(widgetSelector);
        if (!widget) return;
        const list = widget.lastElementChild;
        for (const item of items.slice(0, 20)) {
            if (!item || typeof item.name !== "string" || typeof item.slug !== "string") continue;
            const link = document.createElement("a");
            const target = new URL("/archive", blog);
            target.searchParams.set(queryKey, item.slug);
            link.href = target.href;
            link.textContent = item.name;
            if (queryKey === "category" && Number.isFinite(item.postCount)) {
                const count = document.createElement("small");
                count.textContent = numbers.format(item.postCount);
                link.append(count);
            }
            list.append(link);
        }
        widget.hidden = !list.childElementCount;
    }

    function renderSite(site) {
        for (const label of shell.querySelectorAll("[data-blog-title]")) setText(label, site.title);
        setImage("[data-blog-logo]", site.siteLogo);
        setImage("[data-blog-logo-dark]", site.siteLogoDark || site.siteLogo);
        setText(shell.querySelector("[data-blog-author-name]"), site.author?.name);
        setText(shell.querySelector("[data-blog-author-bio]"), site.author?.bio);
        setImage("[data-blog-author-avatar]", site.author?.avatar, site.author?.name);

        const announcement = shell.querySelector("[data-blog-announcement]");
        const announcements = site.announcement?.displayItems;
        const text = Array.isArray(announcements) && announcements.length
            ? announcements[0]?.content : site.announcement?.historyId ? "" : site.announcement?.content;
        if (announcement && typeof text === "string" && text.trim()) {
            const excerpt = text.trim();
            setText(announcement.querySelector("p"), excerpt.length > 220 ? excerpt.slice(0, 220) + "…" : excerpt);
            announcement.hidden = false;
        }

        renderTaxonomy(site.categories, "[data-blog-categories]", "category");
        renderTaxonomy(site.tags, "[data-blog-tags]", "tag");
        const stats = shell.querySelector("[data-blog-stats]");
        if (!stats || !Number.isFinite(site.stats?.posts)) return;
        const counts = {
            posts: site.stats.posts,
            totalWords: site.stats.totalWords,
            categories: site.categories?.length,
            tags: site.tags?.length,
        };
        for (const count of stats.querySelectorAll("[data-count]")) {
            const value = counts[count.dataset.count];
            if (Number.isFinite(value)) count.textContent = numbers.format(value);
            else count.parentElement.hidden = true;
        }
        stats.hidden = false;
    }

    fetch(new URL("/api/site", blog), { credentials: "omit", referrerPolicy: "no-referrer" })
        .then((response) => response.ok ? response.json() : null)
        .then((site) => { if (site) renderSite(site); })
        .catch(() => {
            // Authentication and account management remain usable during a blog outage.
        });
})();
