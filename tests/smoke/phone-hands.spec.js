// What a thumb meets: advice that names buttons instead of keys, controls that cannot stop the
// game, and a way on to the next theater after a win.
const { test, expect } = require('@playwright/test');

async function sail(page, query = '?touch=1') {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('http://localhost:3000/' + query);
  await page.waitForFunction(() => typeof startGame === 'function' && typeof scene !== 'undefined' && !!scene);
  await page.evaluate(() => { dismissSplash(); startGame('destroyer'); skipBanner(); });
}

test('advice on a phone names the button, on a computer the key', async ({ page }) => {
  await sail(page);
  const said = await page.evaluate(() => { I18N.lang = 'zh'; refreshTouchControls();
    return [thumbWords('按 G 让坦克下水'), thumbWords('按住 W 前进'), thumbWords('按 Tab 就能花')]; });
  expect(said).toEqual(['点「' + (await page.evaluate(() => touchButtonLabel('board'))) + '」让坦克下水', '往上推左摇杆前进', '点「商店」就能花']);
  await sail(page, '?touch=0');
  expect(await page.evaluate(() => thumbWords('按 G 让坦克下水'))).toBe('按 G 让坦克下水');
});

test('a refused pointer capture does not stop the battle', async ({ page }) => {
  await sail(page);
  const r = await page.evaluate(() => {
    const pad = document.getElementById('touchMove');
    pad.setPointerCapture = () => { throw new DOMException('locked', 'InvalidStateError'); };
    pad.dispatchEvent(new PointerEvent('pointerdown', { pointerId: 7, clientX: 70, clientY: 700, bubbles: true }));
    return { fatal: getComputedStyle(document.getElementById('fatalError')).display, locked: !!document.pointerLockElement };
  });
  expect(r).toEqual({ fatal: 'none', locked: false });
});

test('panels have a close button a thumb can hit', async ({ page }) => {
  await sail(page);
  for (const [open, flag, id] of [['toggleShop', 'shopOpen', 'shop'], ['toggleHarbor', 'harborOpen', 'harbor'], ['toggleSettings', 'settingsOpen', 'settings'], ['toggleTacticalMap', 'tacticalOpen', 'tactical']]) {
    await page.evaluate(f => { eval(f)(); }, open);
    const x = page.locator('#' + id + ' .pclose'), box = await x.boundingBox();
    expect(Math.min(box.width, box.height), id).toBeGreaterThanOrEqual(44);
    await x.click();
    expect(await page.evaluate(f => eval(f), flag), id + ' stayed open').toBe(false);
  }
});

test('a campaign win offers the next battle, and pressing it starts that battle', async ({ page }) => {
  await sail(page);
  await page.evaluate(() => endGame(true, 'Enemy harbor destroyed'));
  await expect(page.locator('#overNext')).toBeVisible();
  await page.locator('#overNext').click();
  await page.waitForFunction(() => typeof phase !== 'undefined' && phase === 'play' && currentMapIdx === 1);
  await page.evaluate(() => endGame(false, 'Ship lost'));
  await expect(page.locator('#overNext')).toBeHidden();
  await expect(page.locator('#overRetry')).toBeVisible();
});
