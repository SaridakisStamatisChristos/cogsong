import { readFile } from 'node:fs/promises';
import { expect, test, type Page } from '@playwright/test';

const problems: string[] = [];
test.beforeEach(({ page }) => {
  problems.length = 0;
  page.on('pageerror', (error) => problems.push(String(error)));
  page.on('console', (message) => {
    if (message.type() === 'error' || message.type() === 'warning') problems.push(message.text());
  });
});
test.afterEach(() => expect(problems).toEqual([]));

const open = async (page: Page, hash: string): Promise<void> => {
  await page.goto(`/#${hash}`);
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(1300);
};
const picture = (page: Page): Promise<string> =>
  page.locator('#machine').evaluate((c) => (c as HTMLCanvasElement).toDataURL());
const cell = async (page: Page, row: number, step: number): Promise<{ x: number; y: number }> => {
  await page.locator('#pegs').scrollIntoViewIfNeeded();
  const box = (await page.locator('#pegs').boundingBox())!;
  return { x: box.x + step * 24 + 12, y: box.y + 22 + row * 28 + 14 };
};

test('a link opens its machine, and it only moves once played', async ({ page }) => {
  await open(page, '1.copper-heron-412');
  await expect(page.locator('#seed')).toHaveValue('Copper Heron 412');
  await expect(page).toHaveTitle('Copper Heron 412 | Cogsong');
  const still = await picture(page);
  await page.waitForTimeout(300);
  expect(await picture(page)).toBe(still);
  await page.getByRole('button', { name: 'Play', exact: true }).click();
  await page.waitForTimeout(900);
  expect(await picture(page)).not.toBe(still);
  await page.getByRole('button', { name: 'Pause' }).click();
  const paused = await picture(page);
  await page.waitForTimeout(300);
  expect(await picture(page)).toBe(paused);
});

test('naming, shuffling and going back', async ({ page }) => {
  await open(page, '1.first');
  await page.locator('#seed').fill('Σταμάτης');
  await page.getByRole('button', { name: 'Build' }).click();
  expect(decodeURIComponent(new URL(page.url()).hash)).toBe('#1.σταμάτης');
  await page.locator('#seed').fill('   ');
  await page.getByRole('button', { name: 'Build' }).click();
  await expect(page.locator('#notice')).toContainText('Type a name first');
  await page.getByRole('button', { name: 'New machine' }).click();
  expect(page.url()).not.toContain('first');
  await page.evaluate(() => (location.hash = '#1.first'));
  await expect(page.locator('#seed')).toHaveValue('First');
});

test('an edited machine survives being shared', async ({ page, context }) => {
  await open(page, '1.shared-tune');
  const plain = page.url();
  await page.locator('#tempo label').nth(1).click();
  await page.locator('#material').getByText('Glass').click();
  const at = await cell(page, 0, 7);
  await page.mouse.click(at.x, at.y);
  const edited = page.url();
  expect(edited).not.toBe(plain);
  await expect(page.locator('#spoken')).toContainText(/Peg (added|removed)/);
  const other = await context.newPage();
  await other.goto(edited);
  await expect(other.locator('#tempo input').nth(1)).toBeChecked();
  await expect(other.locator('#material input[value=glass]')).toBeChecked();
  await expect(other.locator('#original')).toBeEnabled();
  expect(other.url()).toBe(edited);
  await other.close();
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(page.locator('#original')).toBeDisabled();
});

test('pegs can be dragged with a mouse and placed from the keyboard', async ({ page, isMobile }) => {
  await open(page, '1.keyboard');
  const pegs = page.locator('#pegs');
  await pegs.focus();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  await expect(page.locator('#spoken')).toContainText('bar 1, beat 1, sixteenth 3');
  const before = page.url();
  await page.keyboard.press('Space');
  const placed = page.url();
  expect(placed).not.toBe(before);
  await page.keyboard.press('Space');
  expect(page.url()).toBe(before);
  if (isMobile) return;
  // Leave a peg under the cursor, whichever way round this tune started.
  await page.keyboard.press('Space');
  if ((await page.locator('#spoken').textContent())!.startsWith('Peg removed')) await page.keyboard.press('Space');
  const [from, to] = [await cell(page, 1, 2), await cell(page, 0, 5)];
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 6 });
  await page.mouse.up();
  await expect(page.locator('#spoken')).toContainText('Moved to');
});

test('parts come out on the machine and from the buttons', async ({ page }) => {
  await open(page, '1.take-apart');
  await page.getByRole('button', { name: 'Play', exact: true }).click();
  const lift = page.getByRole('button', { name: 'Lift' });
  await lift.click();
  await expect(lift).toHaveAttribute('aria-pressed', 'true');
  await page.locator('#machine').scrollIntoViewIfNeeded();
  await page.evaluate(() => scrollTo(0, 0));
  const box = (await page.locator('#machine').boundingBox())!;
  const k = box.width / 1044;
  await page.mouse.click(box.x + (932 + 14) * k, box.y + (560 + 78) * k);
  await expect(lift).toHaveAttribute('aria-pressed', 'false');
  const gear = page.getByRole('button', { name: 'Middle gear' });
  await gear.click();
  await page.waitForTimeout(1500);
  await gear.click();
  await expect(gear).toHaveAttribute('aria-pressed', 'false');
});

test('the name box also takes a shared code', async ({ page }) => {
  await open(page, '1.first');
  for (const text of ['1.copper-heron-412', 'https://example.org/cogsong/#1.copper-heron-412']) {
    await page.locator('#seed').fill(text);
    await page.locator('#seed').press('Enter');
    await expect(page.locator('#seed')).toHaveValue('Copper Heron 412');
    expect(new URL(page.url()).hash).toBe('#1.copper-heron-412');
  }
});

test('damaged and foreign links explain themselves', async ({ page }) => {
  await open(page, '1.otter.AAAAAA');
  await expect(page.locator('#notice')).toContainText('damaged');
  await expect(page.locator('#seed')).toHaveValue('Otter');
  await page.goto('about:blank');
  await page.goto('/#7.later');
  await expect(page.locator('#notice')).toContainText('different version');
  await page.goto('about:blank');
  await page.goto('/#1.<img src=x onerror=alert(1)>');
  await expect(page.locator('#seed')).toHaveValue('<img Src=x Onerror=alert(1)>');
});

test('saves a sound file with music in it', async ({ page, isMobile }) => {
  test.skip(isMobile, 'phones use the share sheet');
  await open(page, '1.wave');
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Save sound' }).click();
  const file = await download;
  expect(file.suggestedFilename()).toBe('cogsong-wave.wav');
  const wav = await readFile((await file.path())!);
  expect(wav.toString('ascii', 0, 4)).toBe('RIFF');
  expect(wav.readUInt32LE(24)).toBe(44100);
  let peak = 0;
  let energy = 0;
  const samples = (wav.length - 44) / 2;
  for (let i = 44; i < wav.length; i += 2) {
    const v = wav.readInt16LE(i) / 32768;
    peak = Math.max(peak, Math.abs(v));
    energy += v * v;
  }
  expect(peak).toBeGreaterThan(0.15);
  expect(peak).toBeLessThan(0.999);
  expect(Math.sqrt(energy / samples)).toBeGreaterThan(0.01);
});

test('films the machine', async ({ page, isMobile }) => {
  test.skip(isMobile, 'phones use the share sheet');
  await open(page, '1.film');
  await page.locator('#tempo label').nth(4).click();
  const download = page.waitForEvent('download', { timeout: 50_000 });
  await page.getByRole('button', { name: 'Save video' }).click();
  await expect(page.locator('#video')).toContainText('Stop');
  const file = await download;
  expect(file.suggestedFilename()).toMatch(/^cogsong-film\.(mp4|webm)$/);
  expect((await readFile((await file.path())!)).length).toBeGreaterThan(200_000);
});

test('a film can be stopped', async ({ page, isMobile }) => {
  test.skip(isMobile, 'same code as desktop');
  await open(page, '1.film');
  await page.locator('#video').click();
  await expect(page.locator('#video')).toContainText('%');
  await page.locator('#video').click();
  await expect(page.locator('#video')).toHaveText('Save video');
  await expect(page.locator('#notice')).toContainText('Nothing was saved');
});

test('fits the screen', async ({ page }) => {
  await open(page, '1.fits');
  const over = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  expect(over).toBeLessThanOrEqual(0);
  for (const button of await page.locator('button:visible').all())
    expect((await button.boundingBox())!.height).toBeGreaterThanOrEqual(44);
});

test('keeps up with the screen', async ({ page }) => {
  await open(page, '1.smooth');
  await page.getByRole('button', { name: 'Play', exact: true }).click();
  await page.waitForTimeout(500);
  const frames = await page.evaluate(
    () =>
      new Promise<number[]>((resolve) => {
        const gaps: number[] = [];
        let last = performance.now();
        const tick = (now: number): void => {
          gaps.push(now - last);
          last = now;
          if (gaps.length < 120) requestAnimationFrame(tick);
          else resolve(gaps.sort((a, b) => a - b));
        };
        requestAnimationFrame(tick);
      }),
  );
  console.log(`median frame ${frames[60]!.toFixed(1)} ms, 95th percentile ${frames[114]!.toFixed(1)} ms`);
  // Strikes are known 250 ms ahead; longer stalls than that would drop notes.
  expect(frames[114]!).toBeLessThan(250);
});
