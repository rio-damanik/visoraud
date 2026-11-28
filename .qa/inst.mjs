export default async function run(page, ui) {
  const result = { log: [], steps: [] };
  await page.evaluate(() => {
    window.__log = [];
    const P = CanvasRenderingContext2D.prototype;
    const t0 = performance.now();
    const stamp = (m) => window.__log.push({ t: Math.round(performance.now() - t0), m });
    for (const fn of ['drawImage', 'putImageData', 'clearRect']) {
      const orig = P[fn];
      P[fn] = function (...a) {
        stamp(fn + ' cw=' + this.canvas.width + 'x' + this.canvas.height +
          (fn === 'drawImage' ? ` src=${a[0]?.tagName || a[0]?.constructor?.name} vw=${a[0]?.videoWidth} rs=${a[0]?.readyState}` : ''));
        return orig.apply(this, a);
      };
    }
    const wd = Object.getOwnPropertyDescriptor(HTMLCanvasElement.prototype, 'width');
    Object.defineProperty(HTMLCanvasElement.prototype, 'width', {
      get: wd.get,
      set(v) { stamp('canvas.width=' + v); return wd.set.call(this, v); },
    });
    const hd = Object.getOwnPropertyDescriptor(HTMLCanvasElement.prototype, 'height');
    Object.defineProperty(HTMLCanvasElement.prototype, 'height', {
      get: hd.get,
      set(v) { stamp('canvas.height=' + v); return hd.set.call(this, v); },
    });
    window.__getLog = () => window.__log;
  });

  const setRange = (aria, val) => page.evaluate(({ aria, val }) => {
    const el = document.querySelector(`input[type=range][aria-label="${aria}"]`);
    if (!el) return false;
    const s = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
    s.call(el, String(val)); el.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  }, { aria, val });

  const pngB64 = await page.evaluate(() => {
    const c = document.createElement('canvas'); c.width = 200; c.height = 120;
    const x = c.getContext('2d');
    const g = x.createLinearGradient(0,0,200,120); g.addColorStop(0,'#000'); g.addColorStop(1,'#fff');
    x.fillStyle = g; x.fillRect(0,0,200,120);
    return c.toDataURL('image/png').split(',')[1];
  });
  await page.setInputFiles('input[type=file]', { name:'g.png', mimeType:'image/png', buffer: Buffer.from(pngB64,'base64') });
  await page.waitForFunction(() => document.querySelector('canvas')?.width === 200, { timeout: 15000 }).catch(()=>{});
  await setRange('Gamma / Exposure', 3); await page.waitForTimeout(400);
  await page.getByRole('button', { name: /Invert/ }).click(); await page.waitForTimeout(400);
  await page.getByRole('button', { name: 'Reset' }).click(); await page.waitForTimeout(400);
  await page.getByRole('button', { name: 'Muat ulang media' }).click(); await page.waitForTimeout(1200);
  result.steps.push({ marker: 'before video' });

  const videoB64 = await page.evaluate(async () => {
    const c = document.createElement('canvas'); c.width = 320; c.height = 240;
    const ctx = c.getContext('2d');
    const rec = new MediaRecorder(c.captureStream(25), { mimeType: 'video/webm' });
    const chunks = []; rec.ondataavailable = e => chunks.push(e.data);
    rec.start();
    for (let i=0;i<40;i++){ ctx.fillStyle=`hsl(${i*9},70%,45%)`; ctx.fillRect(0,0,320,240); await new Promise(r=>setTimeout(r,40)); }
    rec.stop(); await new Promise(r=>{rec.onstop=r;});
    const blob = new Blob(chunks,{type:'video/webm'});
    const buf = new Uint8Array(await blob.arrayBuffer());
    let s=''; for(const b of buf) s+=String.fromCharCode(b); return btoa(s);
  });
  await page.setInputFiles('input[type=file]', { name:'c.webm', mimeType:'video/webm', buffer: Buffer.from(videoB64,'base64') });
  await page.waitForTimeout(3000);

  result.log = await page.evaluate(() => window.__getLog());
  return result;
}
