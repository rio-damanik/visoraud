export default async function run(page, ui) {
  const result = { steps: [] };
  const videoB64 = await page.evaluate(async () => {
    const c = document.createElement('canvas'); c.width = 320; c.height = 240;
    const ctx = c.getContext('2d');
    const rec = new MediaRecorder(c.captureStream(25), { mimeType: 'video/webm' });
    const chunks = []; rec.ondataobserver = null; rec.ondataavailable = e => chunks.push(e.data);
    rec.start();
    for (let i=0;i<40;i++){ ctx.fillStyle=`hsl(${i*9},70%,45%)`; ctx.fillRect(0,0,320,240); await new Promise(r=>setTimeout(r,40)); }
    rec.stop(); await new Promise(r=>{rec.onstop=r;});
    const blob = new Blob(chunks,{type:'video/webm'});
    const buf = new Uint8Array(await blob.arrayBuffer());
    let s=''; for(const b of buf) s+=String.fromCharCode(b); return btoa(s);
  });
  await page.setInputFiles('input[type=file]', { name:'c.webm', mimeType:'video/webm', buffer: Buffer.from(videoB64,'base64') });

  const timeline = [];
  for (let i=0;i<14;i++) {
    timeline.push(await page.evaluate(() => {
      const c = document.querySelector('canvas'), v = document.querySelector('video');
      let px = null, err = null;
      try { px = Array.from(c.getContext('2d').getImageData(160,120,1,1).data); }
      catch(e){ err = e.name; }
      return { cw: c.width, ch: c.height, px, err, rs: v?.readyState, ct: v?.currentTime,
               paused: v?.paused, ended: v?.ended, net: v?.networkState, ready: v?.readyState };
    }));
    await page.waitForTimeout(250);
  }
  result.steps.push({ timeline });
  return result;
}
