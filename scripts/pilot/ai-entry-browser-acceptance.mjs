import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const required = ['DENTACARE_PILOT_HOME', 'DENTACARE_APP_SHA', 'PILOT_WEB_URL', 'PILOT_CREDENTIALS', 'PLAYWRIGHT_MODULE', 'CHROMIUM_EXECUTABLE'];
for (const key of required) if (!process.env[key]) throw new Error(`Missing ${key}`);
const { chromium } = await import(pathToFileURL(process.env.PLAYWRIGHT_MODULE).href);
const credentials = JSON.parse(await fs.readFile(process.env.PILOT_CREDENTIALS, 'utf8'));
const evidence = path.join(process.env.DENTACARE_PILOT_HOME, 'browser-evidence', 't27');
await fs.mkdir(evidence, { recursive: true, mode: 0o700 });
const results = { appSha: process.env.DENTACARE_APP_SHA, checks: [], artifacts: [], errors: [] };
const check = (name, passed) => { results.checks.push({ name, passed: Boolean(passed) }); if (!passed) throw new Error(`Failed: ${name}`); };
const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_EXECUTABLE });
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  page.on('pageerror', error => results.errors.push(String(error.message).slice(0, 300)));
  const responses = [];
  page.on('response', response => {
    const url = new URL(response.url());
    if (url.pathname.includes('/api/ai-entry/')) responses.push({ path: url.pathname, status: response.status() });
  });
  await page.goto(process.env.PILOT_WEB_URL, { waitUntil: 'domcontentloaded' });
  await page.getByLabel('Email').fill(credentials.doctor.email);
  await page.getByLabel('Parolă').fill(credentials.doctor.password);
  await page.getByRole('button', { name: 'Autentificare' }).click();
  await page.getByRole('link', { name: 'Pacienți', exact: true }).click();
  const patientLink = page.locator('.list article a[href^="/patients/"]').first();
  await patientLink.waitFor();
  const patientHref = await patientLink.getAttribute('href');
  check('fictional patient available', Boolean(patientHref));
  await patientLink.click();
  await page.getByRole('heading', { name: 'Fișă medicală', exact: true }).waitFor();
  await page.getByRole('heading', { name: 'Propunere de consemnare clinică', exact: true }).scrollIntoViewIfNeeded();
  const content = `T27 text fictiv ${Date.now()}`;
  await page.getByLabel('Text, transcript demonstrativ sau extras scris manual').fill(content);
  const prepareResponse = page.waitForResponse(response => response.url().includes('/api/ai-entry/patients/') && response.request().method() === 'POST');
  await page.getByRole('button', { name: 'Pregătește propunerea simulată' }).click();
  const createdResponse = await prepareResponse;
  check('proposal API returns 201', createdResponse.status() === 201);
  const createdProposal = await createdResponse.json();
  await page.getByTestId('ai-entry-proposal').waitFor();
  await page.getByLabel('Verificați și editați propunerea').fill(`${content} — revizuit de clinician`);
  const confirmResponse = page.waitForResponse(response => response.url().includes('/api/ai-entry/proposals/') && response.url().endsWith('/confirm'));
  await page.getByRole('button', { name: 'Confirmă și creează ciorna' }).click();
  check('confirmation API returns 200', (await confirmResponse).status() === 200);
  const finalText = `${content} — revizuit de clinician`;
  await page.getByText('Ciornă clinică creată', { exact: false }).waitFor();
  await page.getByText(finalText, { exact: true }).first().waitFor();
  check('edited text is visible in the T05 notes flow', true);
  await page.screenshot({ path: path.join(evidence, 't27-confirmed-desktop.png'), fullPage: true });
  results.artifacts.push(path.join(evidence, 't27-confirmed-desktop.png'));
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.getByRole('heading', { name: 'Propunere de consemnare clinică', exact: true }).waitFor();
  await page.getByLabel('Propuneri salvate').selectOption(createdProposal.id);
  await page.getByText('Ciornă clinică creată', { exact: false }).waitFor();
  await page.getByText(finalText, { exact: true }).first().waitFor();
  check('proposal provenance and T05 note survive reload', responses.some(row => row.path.endsWith('/proposals') && row.status === 200));
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('heading', { name: 'Propunere de consemnare clinică', exact: true }).scrollIntoViewIfNeeded();
  const box = await page.getByRole('region', { name: 'Introducere clinică asistată (simulată)' }).boundingBox();
  const scrollWidth = await page.evaluate(() => document.documentElement.scrollWidth);
  check('panel fits narrow viewport without horizontal overflow', Boolean(box && box.x >= 0 && box.x < 390 && box.width <= 390 && scrollWidth <= 390));
  const mobileText = `T27 mobile fictiv ${Date.now()}`;
  await page.getByLabel('Text, transcript demonstrativ sau extras scris manual').fill(mobileText);
  const mobileCreate = page.waitForResponse(response => response.url().includes('/api/ai-entry/patients/') && response.request().method() === 'POST');
  await page.getByRole('button', { name: 'Pregătește propunerea simulată' }).click();
  check('mobile proposal API returns 201', (await mobileCreate).status() === 201);
  await page.getByTestId('ai-entry-proposal').waitFor();
  const [mobileDiscard] = await Promise.all([
    page.waitForResponse(response => new URL(response.url()).pathname.endsWith('/discard')),
    page.getByRole('button', { name: 'Respinge propunerea' }).click(),
  ]);
  check('mobile discard API returns 200', mobileDiscard.status() === 200);
  await page.getByText('Propunere respinsă; nu s-a creat nicio notă clinică.', { exact: true }).waitFor();
  await page.screenshot({ path: path.join(evidence, 't27-confirmed-mobile.png'), fullPage: true });
  results.artifacts.push(path.join(evidence, 't27-confirmed-mobile.png'));
  check('no browser page errors', results.errors.length === 0);
} catch (error) {
  results.errors.push(String(error?.stack ?? error).slice(0, 1200));
  throw error;
} finally {
  await fs.writeFile(path.join(evidence, 't27-browser-results.json'), `${JSON.stringify(results, null, 2)}\n`, { mode: 0o600 });
  await browser.close();
}
