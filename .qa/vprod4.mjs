export default async function run(page, ui) {
  const result = { steps: [] };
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
  result.steps.push({ afterRefresh: await page.evaluate(() => { const c=document.querySelector('canvas'); return [c.width,c.height]; }) });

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

  const tl = [];
  for (let i=0;i<16;i++) {
    tl.push(await page.evaluate(() => {
      const c = document.querySelector('canvas'), v = document.querySelector('video');
      let px=null; try { px = Array.from(c.getContext('2d').getImageData(160,120,1,1).data); } catch(e){ px='ERR'; }
      return { cw:c.width, ch:c.height, px, rs:v?.readyState, paused:v?.paused, t: performance.now()|0 };
    }));
    await page.waitForTimeout(200);
  }
  result.steps.push({ tl });
  return result;
}
