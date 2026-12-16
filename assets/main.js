/* Opendive landing page interactions. Vanilla JS, no dependencies. */
(() => {
  const doc = document.documentElement;
  doc.classList.add("js");

  const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  /* ---------- Header, scroll progress, mobile nav ---------- */
  const header = $("#site-header");
  const progress = $("#scroll-progress");
  const updateScroll = () => {
    const y = window.scrollY || 0;
    if (header) header.classList.toggle("scrolled", y > 12);
    if (progress) {
      const max = doc.scrollHeight - window.innerHeight;
      const pct = max > 0 ? Math.min(100, Math.max(0, (y / max) * 100)) : 0;
      progress.style.width = pct.toFixed(2) + "%";
    }
  };
  updateScroll();
  window.addEventListener("scroll", updateScroll, { passive: true });
  window.addEventListener("resize", updateScroll);

  const navToggle = $("#nav-toggle");
  const navLinks = $("#nav-links");
  if (navToggle && navLinks) {
    const setNav = (open) => {
      navLinks.classList.toggle("open", open);
      navToggle.setAttribute("aria-expanded", open ? "true" : "false");
    };
    navToggle.addEventListener("click", () => setNav(!navLinks.classList.contains("open")));
    navLinks.addEventListener("click", (e) => {
      if (e.target instanceof Element && e.target.closest("a")) setNav(false);
    });
    document.addEventListener("click", (e) => {
      if (!navLinks.classList.contains("open")) return;
      if (e.target instanceof Node && (navLinks.contains(e.target) || navToggle.contains(e.target))) return;
      setNav(false);
    });
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape") setNav(false);
    });
  }

  /* ---------- Copy buttons ---------- */
  $$("[data-copy-target]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const id = btn.getAttribute("data-copy-target");
      const target = id ? document.getElementById(id) : null;
      const text = target ? target.textContent || "" : "";
      if (!text) return;
      let ok = false;
      try {
        if (navigator.clipboard && window.isSecureContext) {
          await navigator.clipboard.writeText(text);
          ok = true;
        }
      } catch {
        ok = false;
      }
      if (!ok) {
        try {
          const area = document.createElement("textarea");
          area.value = text;
          area.setAttribute("readonly", "");
          area.style.position = "fixed";
          area.style.opacity = "0";
          document.body.appendChild(area);
          area.select();
          ok = document.execCommand("copy");
          area.remove();
        } catch {
          ok = false;
        }
      }
      const original = btn.textContent;
      btn.textContent = ok ? "Copied" : "Select + copy";
      btn.classList.toggle("copied", ok);
      window.setTimeout(() => {
        btn.textContent = original || "Copy";
        btn.classList.remove("copied");
      }, 1600);
    });
  });

  /* ---------- Reveal on scroll ---------- */
  const revealEls = $$(".reveal");
  if (!("IntersectionObserver" in window) || reduceMotion) {
    revealEls.forEach((el) => el.classList.add("in"));
  } else {
    const io = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          if (entry.isIntersecting) {
            entry.target.classList.add("in");
            io.unobserve(entry.target);
          }
        });
      },
      { threshold: 0.1, rootMargin: "0px 0px -36px 0px" }
    );
    revealEls.forEach((el) => io.observe(el));
    // Anything already above the fold should be visible immediately.
    window.setTimeout(() => {
      revealEls.forEach((el) => {
        const r = el.getBoundingClientRect();
        if (r.top < window.innerHeight * 0.92) el.classList.add("in");
      });
    }, 80);
  }

  /* ---------- Voice waveform bars ---------- */
  const wave = $("#wave");
  if (wave) {
    const heights = [22, 36, 54, 42, 70, 88, 60, 44, 78, 96, 68, 50, 82, 100, 72, 46, 64, 90, 58, 38, 74, 52, 84, 62, 40, 68, 48, 30];
    heights.forEach((h, i) => {
      const bar = document.createElement("i");
      bar.style.setProperty("--i", String(i));
      bar.style.setProperty("--h", String(h));
      wave.appendChild(bar);
    });
  }

  /* ---------- Animated product demo ---------- */
  const stage = $("#demo-stage");
  const desktop = stage ? $(".desktop", stage) : null;
  const input = $("#demo-input");
  const pill = $("#demo-pill");
  const pillText = $("#demo-pill-text");
  const bar = $("#demo-bar");
  const mic = $("#demo-mic");
  const cursor = $("#demo-cursor");
  const halo = $("#demo-halo");
  const annotation = $("#demo-annotation");
  const annotText = $("#demo-annot-text");
  const target = $("#demo-target");

  let visible = true;
  if (stage && "IntersectionObserver" in window) {
    const stageObserver = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          visible = entry.isIntersecting;
        });
      },
      { threshold: 0.08 }
    );
    stageObserver.observe(stage);
  }

  const clamp = (v, min, max) => Math.min(max, Math.max(min, v));

  function targetGeometry() {
    if (!desktop || !target) return null;
    const d = desktop.getBoundingClientRect();
    const t = target.getBoundingClientRect();
    if (d.width === 0 || t.width === 0) return null;
    const cx = t.left - d.left + t.width * 0.54;
    const cy = t.top - d.top + t.height * 0.55;
    return { d, t, cx, cy };
  }

  function placeCursor(x, y) {
    if (!cursor) return;
    cursor.style.transform = `translate3d(${Math.round(x)}px, ${Math.round(y)}px, 0)`;
  }

  function placeHalo(x, y) {
    if (!halo) return;
    halo.style.left = Math.round(x) + "px";
    halo.style.top = Math.round(y) + "px";
  }

  function showAnnotation(text, x, y) {
    if (!annotation || !annotText || !desktop) return;
    annotText.textContent = text;
    const d = desktop.getBoundingClientRect();
    const maxLeft = Math.max(12, d.width - 210);
    annotation.style.left = Math.round(clamp(x, 12, maxLeft)) + "px";
    annotation.style.top = Math.round(clamp(y, 12, d.height - 70)) + "px";
    annotation.classList.add("show");
  }

  function hideAnnotation() {
    if (annotation) annotation.classList.remove("show");
  }

  function pulseHalo(x, y) {
    if (!halo) return;
    placeHalo(x, y);
    halo.classList.remove("pulse");
    void halo.offsetWidth;
    halo.classList.add("pulse");
  }

  function setCursorTransition(on) {
    if (!cursor) return;
    cursor.style.transition = on ? "" : "none";
    if (!on) {
      // Force style flush so the next move animates from the reset point.
      void cursor.offsetWidth;
      cursor.style.transition = "";
    }
  }

  function resetDemo() {
    if (bar) bar.className = "agent-bar";
    if (pill) pill.className = "agent-pill";
    if (pillText) pillText.textContent = "Ready";
    if (mic) {
      mic.classList.remove("listening");
      mic.textContent = "Mic";
    }
    if (input) {
      input.classList.remove("typing");
      input.textContent = "Tell Opendive what to do...";
    }
    if (target) target.classList.remove("clicked");
    hideAnnotation();
  }

  function staticDemo() {
    const geo = targetGeometry();
    if (!geo) return;
    resetDemo();
    if (bar) bar.className = "agent-bar active";
    if (pill) pill.className = "agent-pill done";
    if (pillText) pillText.textContent = "Done: clicked Download for Linux";
    if (input) {
      input.classList.add("typing");
      input.textContent = "Open the release notes and download Opendive";
    }
    placeCursor(geo.cx - 10, geo.cy - 6);
    pulseHalo(geo.cx, geo.cy);
    showAnnotation("Done. Download started.", geo.t.left - geo.d.left - 28, geo.t.top - geo.d.top - 46);
  }

  async function typeText(el, text, speed = 22) {
    el.textContent = "";
    for (const ch of text) {
      if (!visible || document.hidden) {
        // Pause gracefully while the tab is hidden or the demo scrolled away.
        let guard = 0;
        while ((!visible || document.hidden) && guard < 600) {
          await wait(100);
          guard += 1;
        }
      }
      el.textContent += ch;
      await wait(speed);
    }
  }

  async function runDemoLoop() {
    if (!stage || !desktop || !input || !pill || !pillText || !bar || !mic || !cursor || !target) return;
    if (reduceMotion) {
      staticDemo();
      window.addEventListener("resize", staticDemo);
      return;
    }

    resetDemo();
    const initial = targetGeometry();
    if (initial) placeCursor(initial.d.width - 46, initial.d.height - 30);
    await wait(900);

    for (;;) {
      resetDemo();
      const geo0 = targetGeometry();
      if (geo0) placeCursor(geo0.d.width - 46, geo0.d.height - 30);
      await wait(900);

      // 1. Voice capture
      bar.className = "agent-bar voice";
      mic.classList.add("listening");
      mic.textContent = "Stop";
      pill.className = "agent-pill voice";
      pillText.textContent = "Listening... speak your command";
      await wait(1050);

      pillText.textContent = "Hearing you...";
      await wait(750);

      pill.className = "agent-pill warm";
      pillText.textContent = "Transcribing with Nemotron Omni...";
      mic.textContent = "Wait";
      await wait(950);

      // 2. Transcript arrives, prompt fills, actor starts
      mic.classList.remove("listening");
      mic.textContent = "Mic";
      bar.className = "agent-bar active";
      input.classList.add("typing");
      await typeText(input, "Open the release notes and download Opendive", 18);
      await wait(900);

      pill.className = "agent-pill warm";
      pillText.textContent = "Working...";
      input.textContent = "Open the release notes and download Opendive";
      await wait(550);

      // 3. Cursor moves to the target, halo pulses, annotation appears
      const geo = targetGeometry();
      if (!geo) {
        await wait(500);
        continue;
      }
      placeHalo(geo.cx, geo.cy);
      placeCursor(geo.cx - 10, geo.cy - 6);
      showAnnotation("Download the build", geo.t.left - geo.d.left - 28, geo.t.top - geo.d.top - 46);
      await wait(1150);

      pulseHalo(geo.cx, geo.cy);
      target.classList.add("clicked");
      showAnnotation("Approval gate: pressing Enter", geo.t.left - geo.d.left - 28, geo.t.top - geo.d.top - 46);
      pillText.textContent = "Awaiting approval...";
      await wait(900);

      pulseHalo(geo.cx, geo.cy);
      target.classList.remove("clicked");
      void target.offsetWidth;
      target.classList.add("clicked");
      pill.className = "agent-pill done";
      pillText.textContent = "Done: clicked Download for Linux";
      showAnnotation("Done. Download started.", geo.t.left - geo.d.left - 28, geo.t.top - geo.d.top - 46);
      await wait(1550);

      hideAnnotation();
      target.classList.remove("clicked");
      await wait(650);
    }
  }

  runDemoLoop();

  // Keep the cursor and annotation aligned when the viewport changes mid-demo.
  let resizeTimer = 0;
  window.addEventListener("resize", () => {
    window.clearTimeout(resizeTimer);
    resizeTimer = window.setTimeout(() => {
      if (reduceMotion) {
        staticDemo();
        return;
      }
      const geo = targetGeometry();
      if (geo && annotation && annotation.classList.contains("show")) {
        annotation.style.left = Math.round(clamp(geo.t.left - geo.d.left - 28, 12, Math.max(12, geo.d.width - 210))) + "px";
        annotation.style.top = Math.round(clamp(geo.t.top - geo.d.top - 46, 12, geo.d.height - 70)) + "px";
      }
    }, 160);
  });

  /* ---------- Downloads: resolve newest GitHub release assets ---------- */
  function prettySize(bytes) {
    const n = Number(bytes);
    if (!Number.isFinite(n) || n <= 0) return "";
    if (n >= 1024 * 1024 * 1024) return (n / (1024 * 1024 * 1024)).toFixed(2) + " GB";
    return (n / (1024 * 1024)).toFixed(1) + " MB";
  }

  async function detectRecommendedAsset() {
    const ua = String(navigator.userAgent || "");
    const platform = String(
      (navigator.userAgentData && navigator.userAgentData.platform) || navigator.platform || ""
    ).toLowerCase();
    if (/win/.test(platform)) return "win-x64";
    if (/mac/.test(platform)) {
      let arch = "";
      try {
        if (navigator.userAgentData && navigator.userAgentData.getHighEntropyValues) {
          const values = await navigator.userAgentData.getHighEntropyValues(["architecture"]);
          arch = String(values.architecture || "").toLowerCase();
        }
      } catch {
        arch = "";
      }
      if (arch === "arm" || /arm64|aarch64/.test(ua)) return "mac-arm64";
      if (arch === "x86" || /x86_64|intel/.test(arch)) return "mac-x64";
      return null;
    }
    if (/linux|x11/.test(platform) || /linux|x11/.test(ua)) return "linux-appimage";
    return null;
  }

  function matchReleaseAssets(assets) {
    const map = {};
    for (const asset of assets || []) {
      const name = String(asset.name || "").toLowerCase();
      if (name.endsWith(".appimage")) map["linux-appimage"] = asset;
      else if (name.endsWith(".dmg")) {
        if (name.includes("arm64")) map["mac-arm64"] = asset;
        else if (name.includes("x64")) map["mac-x64"] = asset;
      } else if (name.endsWith(".exe") && name.includes("setup")) {
        map["win-x64"] = asset;
      }
    }
    return map;
  }

  async function resolveDownloads() {
    const cards = $$(".download-card[data-asset]");
    if (!cards.length) return;
    try {
      const recommended = await detectRecommendedAsset();
      if (recommended) {
        cards.forEach((card) => {
          if (card.getAttribute("data-asset") === recommended) card.classList.add("recommended");
        });
      }
    } catch {
      /* recommendation is optional */
    }
    try {
      const res = await fetch("https://api.github.com/repos/BOT-HARI-01/opendive/releases/latest", {
        headers: { Accept: "application/vnd.github+json" },
      });
      if (!res.ok) throw new Error("release API returned " + res.status);
      const release = await res.json();
      const map = matchReleaseAssets(release.assets);
      cards.forEach((card) => {
        const key = card.getAttribute("data-asset");
        const asset = map[key];
        const sizeEl = $('[data-size-for="' + key + '"]');
        if (asset) {
          card.href = asset.browser_download_url;
          if (sizeEl) sizeEl.textContent = (prettySize(asset.size) + " / " + release.tag_name).trim();
        } else {
          card.href = release.html_url || card.href;
          if (sizeEl) sizeEl.textContent = "Open the latest release to choose this build";
        }
      });
      const label = $("[data-release-label]");
      if (label) {
        const date = release.published_at ? new Date(release.published_at).toLocaleDateString() : "";
        label.textContent = "Latest release: " + release.tag_name + (date ? " / updated " + date : "");
      }
    } catch {
      cards.forEach((card) => {
        const key = card.getAttribute("data-asset");
        const sizeEl = $('[data-size-for="' + key + '"]');
        if (sizeEl) sizeEl.textContent = "Open GitHub Releases for the latest asset";
      });
    }
  }

  resolveDownloads();
})();
