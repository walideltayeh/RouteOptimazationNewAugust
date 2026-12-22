// The app in a real browser, with a real market: sign in, upload, read the blueprint, build, then every
// screen on a desktop and on a phone. Records script errors, failed requests, pages wider than the
// screen, and a screenshot of each.   node ui.cjs <base> <email> <password> <csv> <outDir>
const { chromium, devices } = require('playwright');
const fs = require('fs'), path = require('path');
const [base, email, password, csv, outDir] = process.argv.slice(2);
fs.mkdirSync(outDir, { recursive: true });
const report = { steps: [], errors: [], failed: [], overflow: [] };
const say = (step, extra = {}) => { report.steps.push({ step, ...extra }); console.log(JSON.stringify({ step, ...extra })); };

async function watch(page, tag) {
  page.on('pageerror', e => report.errors.push({ tag, page: page.url().replace(base, ''), error: String(e).slice(0, 300) }));
  page.on('console', m => { if (m.type() === 'error' && !/mapbox|ERR_|Failed to load resource|WebGL|tiles/i.test(m.text())) report.errors.push({ tag, page: page.url().replace(base, ''), console: m.text().slice(0, 300) }); });
  page.on('response', r => { const u = r.url(); if (u.startsWith(base) && r.status() >= 400 && !/\/api\/(auth\/status|jobs\/active)/.test(u)) report.failed.push({ tag, url: u.replace(base, ''), status: r.status() }); });
}
async function shot(page, name, tag) {
  await page.waitForTimeout(900);
  const wide = await page.evaluate(() => ({ doc: document.documentElement.scrollWidth, win: window.innerWidth }));
  if (wide.doc > wide.win + 2) report.overflow.push({ tag, page: name, widerBy: wide.doc - wide.win });
  await page.screenshot({ path: path.join(outDir, `${tag}-${name}.png`), fullPage: false });
}
async function login(page) {
  await page.goto(base + '/', { waitUntil: 'domcontentloaded' });
  await page.getByTestId('button-header-sign-in').click({ timeout: 30000 });
  await page.getByTestId('input-login-email').fill(email, { timeout: 30000 });
  await page.getByTestId('input-login-password').fill(password);
  await page.getByTestId('button-login-submit').click();
  await page.getByTestId('app-header').waitFor({ timeout: 30000 });
}

(async () => {
  const browser = await chromium.launch();
  // ---- desktop: the whole first-run path
  const desk = await browser.newContext({ viewport: { width: 1440, height: 900 }, acceptDownloads: true });
  const page = await desk.newPage(); await watch(page, 'desktop');
  let t = Date.now();
  await page.goto(base + '/', { waitUntil: 'domcontentloaded' }); await page.getByTestId('button-header-sign-in').waitFor({ timeout: 30000 }); await shot(page, '00-landing', 'desktop');
  await login(page); say('signed in', { ms: Date.now() - t });
  await shot(page, '01-empty', 'desktop');
  t = Date.now();
  await page.getByTestId('rtm-file-input').setInputFiles(csv);
  await page.getByTestId('rtm-blueprint').waitFor({ timeout: 180000 });
  say('uploaded, blueprint shown', { ms: Date.now() - t, headline: (await page.getByTestId('rtm-headline').textContent().catch(() => '') || '').slice(0, 200) });
  await shot(page, '02-blueprint', 'desktop');
  const team = await page.getByTestId('rtm-team').textContent().catch(() => null);
  say('blueprint team', { text: (team || '').replace(/\s+/g, ' ').slice(0, 220) });
  t = Date.now();
  await page.getByTestId('rtm-build').click();
  await page.getByTestId('rtm-building').waitFor({ timeout: 30000 }).catch(() => {});
  await shot(page, '03-building', 'desktop');
  await page.getByTestId('rtm-result').waitFor({ timeout: 900000 });
  say('plan built', { ms: Date.now() - t, grade: (await page.getByTestId('rtm-grade').textContent().catch(() => '') || '').replace(/\s+/g, ' ').slice(0, 120) });
  await shot(page, '04-result', 'desktop');
  await page.getByTestId('rtm-result').scrollIntoViewIfNeeded(); await shot(page, '05-result-scrolled', 'desktop');
  // the PJP download
  try {
    const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 60000 }), page.getByTestId('rtm-download-pjp').click()]);
    const p = path.join(outDir, 'pjp.xlsx'); await dl.saveAs(p); say('PJP downloaded', { bytes: fs.statSync(p).size, name: dl.suggestedFilename() });
  } catch (e) { say('PJP download failed', { error: String(e).slice(0, 200) }); }
  for (const [name, url] of [['territories', '/territories'], ['rep-map', '/rep-map'], ['schedules', '/schedules'], ['route-sheets', '/route-sheets'], ['scenarios', '/scenarios'], ['users', '/users']]) {
    t = Date.now();
    await page.goto(base + url, { waitUntil: 'domcontentloaded' }); await page.getByTestId('app-header').waitFor({ timeout: 30000 });
    await page.waitForLoadState('networkidle', { timeout: 20000 }).catch(() => {});
    const text = (await page.locator('main, #root').first().innerText().catch(() => '')).replace(/\s+/g, ' ');
    say('page ' + name, { ms: Date.now() - t, chars: text.length, notFound: /404|not found/i.test(text.slice(0, 400)), sample: text.slice(0, 160) });
    await shot(page, '10-' + name, 'desktop');
  }
  await desk.close();
  // ---- phone: every screen of the plan that now exists
  const phone = await browser.newContext({ ...devices['iPhone 13'] });
  const m = await phone.newPage(); await watch(m, 'phone');
  await login(m); await m.getByTestId('rtm-result').waitFor({ timeout: 60000 }).catch(() => {});
  await shot(m, '01-home', 'phone');
  await m.evaluate(() => window.scrollTo(0, document.body.scrollHeight / 3)); await shot(m, '02-home-down', 'phone');
  for (const [name, url] of [['territories', '/territories'], ['rep-map', '/rep-map'], ['schedules', '/schedules'], ['route-sheets', '/route-sheets'], ['scenarios', '/scenarios'], ['users', '/users']]) {
    await m.goto(base + url, { waitUntil: 'domcontentloaded' }); await m.getByTestId('app-header').waitFor({ timeout: 30000 });
    await m.waitForLoadState('networkidle', { timeout: 20000 }).catch(() => {});
    await shot(m, '10-' + name, 'phone');
  }
  await phone.close(); await browser.close();
  fs.writeFileSync(path.join(outDir, 'report.json'), JSON.stringify(report, null, 1));
  console.log(JSON.stringify({ errors: report.errors.length, failedRequests: report.failed.length, overflow: report.overflow }));
  console.log(JSON.stringify({ errorsSample: report.errors.slice(0, 8), failedSample: report.failed.slice(0, 8) }));
})().catch(e => { console.log(JSON.stringify({ crashed: String(e).slice(0, 600), steps: report.steps.length })); fs.writeFileSync(path.join(outDir, 'report.json'), JSON.stringify(report, null, 1)); process.exit(1); });
