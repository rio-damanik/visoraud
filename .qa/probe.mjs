export default async function run(page, ui) {
  await page.addInitScript(() => {
    window.__log = [];
    const t0 = performance.now();
    window.__stamp = (m) => window.__log.push({ t: Math.round(performance.now() - t0), m });

    // --- Canvas 2D context ---
    const P = CanvasRenderingContext2D.prototype;
    for (const fn of ["drawImage", "putImageData", "clearRect"]) {
      const orig = P[fn];
      P[fn] = function (...a) {
        const desc = a
          .map((x) => {
            if (x && typeof x === "object") {
              if (x instanceof HTMLImageElement) return `img(${x.naturalWidth}x${x.naturalHeight})`;
              if (x instanceof HTMLVideoElement) return `vid(${x.videoWidth}x${x.videoHeight},rs=${x.readyState})`;
              if (x instanceof ImageData) return `imagedata(${x.width}x${x.height})`;
              return "obj";
            }
            return String(x);
          })
          .join(",");
        window.__stamp(`ctx.${fn}(${desc})`);
        return orig.apply(this, a);
      };
    }

    // --- Canvas resize (clears bitmap) ---
    for (const dim of ["width", "height"]) {
      const d = Object.getOwnPropertyDescriptor(HTMLCanvasElement.prototype, dim);
      if (!d) continue;
      Object.defineProperty(HTMLCanvasElement.prototype, dim, {
        configurable: true,
        get() { return d.get.call(this); },
        set(v) {
          const tag = this.__tag || (this.__tag = "canvas#" + window.__cid++);
          window.__stamp(`${tag}.${dim}=${v}`);
          d.set.call(this, v);
        },
      });
    }
    window.__cid = 1;

    // --- Media events ---
    const MP = HTMLMediaElement.prototype;
    for (const name of [
      "onloadedmetadata", "onloadeddata", "oncanplay", "oncanplaythrough",
      "onseeked", "onseeking", "onplay", "onpause", "onended", "onerror",
      "onemptied", "onloadstart", "onprogress", "onsuspend", "onstalled",
      "ondurationchange", "onresize", "onwaiting", "onratechange",
    ]) {
      const d = Object.getOwnPropertyDescriptor(MP, name);
      if (!d) continue;
      Object.defineProperty(MP, name, {
        configurable: true,
        get() { return d.get.call(this); },
        set(fn) {
          const ev = name.slice(2);
          window.__stamp(`set ${name}`);
          d.set.call(this, fn);
          if (typeof fn === "function" && !this.__evLogged) {
            this.__evLogged = true;
            this.addEventListener(ev, () => {
              window.__stamp(`EV ${ev} rs=${this.readyState} dur=${this.duration} ct=${this.currentTime}`);
            });
          }
        },
      });
    }
  });

  await page.reload({ waitUntil: "domcontentloaded" });
  await page.waitForTimeout(1500);

  const setRange = (aria, val) =>
    page.evaluate(
      ({ aria, val }) => {
        const el = document.querySelector(`input[type=range][aria-label="${aria}"]`);
        if (!el) return false;
        const s = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set;
        s.call(el, String(val));
        el.dispatchEvent(new Event("input", { bubbles: true }));
        return true;
      },
      { aria, val },
    );

  const pngB64 = await page.evaluate(() => {
    const c = document.createElement("canvas");
    c.width = 200; c.height = 120;
    const x = c.getContext("2d");
    const g = x.createLinearGradient(0, 0, 200, 120);
    g.addColorStop(0, "#000"); g.addColorStop(1, "#fff");
    x.fillStyle = g; x.fillRect(0, 0, 200, 120);
    return c.toDataURL("image/png").split(",")[1];
  });
  await page.setInputFiles("input[type=file]", {
    name: "g.png", mimeType: "image/png", buffer: Buffer.from(pngB64, "base64"),
  });
  await page.waitForFunction(() => document.querySelector("canvas")?.width === 200, { timeout: 15000 }).catch(() => {});

  await setRange("Gamma / Exposure", 3); await page.waitForTimeout(300);
  await page.getByRole("button", { name: /Invert/ }).click(); await page.waitForTimeout(300);
  await page.getByRole("button", { name: "Reset" }).click(); await page.waitForTimeout(300);
  await page.getByRole("button", { name: "Muat ulang media" }).click(); await page.waitForTimeout(1200);

  const videoB64 = await page.evaluate(async () => {
    const c = document.createElement("canvas"); c.width = 320; c.height = 240;
    const ctx = c.getContext("2d");
    const rec = new MediaRecorder(c.captureStream(25), { mimeType: "video/webm" });
    const chunks = []; rec.ondataavailable = (e) => chunks.push(e.data);
    rec.start();
    for (let i = 0; i < 40; i++) {
      ctx.fillStyle = `hsl(${i * 9},70%,45%)`;
      ctx.fillRect(0, 0, 320, 240);
      await new Promise((r) => setTimeout(r, 40));
    }
    rec.stop();
    await new Promise((r) => { rec.onstop = r; });
    const blob = new Blob(chunks, { type: "video/webm" });
    const buf = new Uint8Array(await blob.arrayBuffer());
    let s = ""; for (const b of buf) s += String.fromCharCode(b);
    return btoa(s);
  });
  await page.setInputFiles("input[type=file]", {
    name: "c.webm", mimeType: "video/webm", buffer: Buffer.from(videoB64, "base64"),
  });

  await page.waitForTimeout(3000);

  const out = await page.evaluate(() => {
    const c = document.querySelector("canvas"), v = document.querySelector("video");
    let px = null;
    try { px = Array.from(c.getContext("2d").getImageData(160, 120, 1, 1).data); } catch (e) { px = "ERR"; }
    return {
      cw: c.width, ch: c.height, px,
      vw: v?.videoWidth, vh: v?.videoHeight, rs: v?.readyState,
      dur: v?.duration, ct: v?.currentTime, paused: v?.paused,
      error: v?.error?.code, netState: v?.networkState,
      log: window.__log,
    };
  });
  return out;
}
