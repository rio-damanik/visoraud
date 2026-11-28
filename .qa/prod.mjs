export default async function run(page, ui) {
  const result = { steps: [] };
  const step = async (k, fn) => {
    try { result.steps.push({ [k]: await fn() }); }
    catch (e) { result.steps.push({ [k]: { ERROR: String(e).split('\n')[0] } }); }
  };
  const px = () => page.evaluate(() => {
    const c = document.querySelector('canvas');
    const d = c.getContext('2d').getImageData(Math.floor(c.width/2), Math.floor(c.height/2), 1, 1).data;
    return Array.from(d);
  });
  const setRange = (aria, val) => page.evaluate(({ aria, val }) => {
    const el = document.querySelector(`input[type=range][aria-label="${aria}"]`);
    if (!el) return false;
    const s = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
    s.call(el, String(val)); el.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  }, { aria, val });

  await step('header', async () => await page.evaluate(() => ({
    modeButtons: [...document.querySelectorAll('button')]
      .filter(b => ['Auto','Gambar','Video'].includes(b.textContent.trim()))
      .map(b => ({ t: b.textContent.trim(), pressed: b.getAttribute('aria-pressed') })),
    hasRefresh: !!document.querySelector('button[aria-label="Muat ulang media"]'),
  })));

  const pngB64 = await page.evaluate(() => {
    const c = document.createElement('canvas'); c.width = 200; c.height = 120;
    const x = c.getContext('2d');
    const g = x.createLinearGradient(0,0,200,120); g.addColorStop(0,'#000'); g.addColorStop(1,'#fff');
    x.fillStyle = g; x.fillRect(0,0,200,120);
    return c.toDataURL('image/png').split(',')[1];
  });
  await page.setInputFiles('input[type=file]', { name:'g.png', mimeType:'image/png', buffer: Buffer.from(pngB64,'base64') });
  await page.waitForFunction(() => document.querySelector('canvas')?.width === 200, { timeout: 15000 }).catch(()=>{});
  await step('image', async () => ({ size: await page.evaluate(() => { const c=document.querySelector('canvas'); return [c.width,c.height]; }), px: await px() }));

  await step('gamma', async () => {
    const before = await px();
    await setRange('Gamma / Exposure', 3); await page.waitForTimeout(500);
    const after = await px();
    return { before, after, changed: String(before) !== String(after) };
  });
  await step('invert', async () => {
    const before = await px();
    await page.getByRole('button', { name: /Invert/ }).click(); await page.waitForTimeout(500);
    const after = await px();
    return { before, after, changed: String(before) !== String(after) };
  });
  await step('reset', async () => {
    await page.getByRole('button', { name: 'Reset' }).click(); await page.waitForTimeout(500);
    return { px: await px() };
  });
  await step('refresh', async () => {
    const b = page.getByRole('button', { name: 'Muat ulang media' });
    const dis = await b.isDisabled();
    await b.click(); await page.waitForTimeout(1500);
    return { wasDisabled: dis, size: await page.evaluate(() => { const c=document.querySelector('canvas'); return [c.width,c.height]; }) };
  });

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
  await page.waitForFunction(() => {
    const c = document.querySelector('canvas'), v = document.querySelector('video');
    return c && c.width === 320 && v && v.readyState >= 2;
  }, { timeout: 20000 }).catch(()=>{});
  await page.waitForTimeout(900);
  await step('videoFirstFrame', async () => ({
    size: await page.evaluate(() => { const c=document.querySelector('canvas'); return [c.width,c.height]; }),
    px: await px(),
    seek: await page.evaluate(() => !!document.querySelector('input[aria-label="Seek video"]')),
  }));
  await step('videoPlay', async () => {
    await page.getByRole('button', { name: 'Putar video' }).click();
    await page.waitForTimeout(600);
    const a = await px(); await page.waitForTimeout(700);
    const b = await px();
    return { framesChanged: String(a) !== String(b), currentTime: await page.evaluate(() => document.querySelector('video').currentTime) };
  });
  await step('videoSeek', async () => {
    await page.evaluate(() => { document.querySelector('video').currentTime = 0.6; });
    await page.waitForTimeout(800);
    return { currentTime: await page.evaluate(() => document.querySelector('video').currentTime) };
  });

  // ---------- remote image through the production proxy chain ----------
  const reqs = [];
  page.on('request', r => reqs.push(r.url()));
  await step('remoteImage', async () => {
    const url = 'https://raw.githubusercontent.com/github/explore/main/topics/react/react.png';
    await page.evaluate((t) => {
      const inp = document.querySelector('input[type=text]');
      const s = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
      s.call(inp, t); inp.dispatchEvent(new Event('input', { bubbles: true }));
    }, url);
    await page.waitForTimeout(9000);
    return {
      size: await page.evaluate(() => { const c=document.querySelector('canvas'); return [c.width,c.height]; }),
      px: await px(),
      routeCache: await page.evaluate(() => localStorage.getItem('visor-ai.route-cache')),
    };
  });
  await step('remoteRequests', async () => reqs.filter(u => /api\/img|__img|corsproxy|allorigins|codetabs|weserv|raw\.github/.test(u)));

  return result;
}
