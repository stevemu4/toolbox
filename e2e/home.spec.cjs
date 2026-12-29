const {test, expect} = require('@playwright/test');

test.beforeEach(async ({page, baseURL}) => {
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    return url.origin === baseURL && !url.pathname.startsWith('/api/')
      ? route.continue()
      : route.abort();
  });
});

test('320 px displays the platform names, placeholder, action and all tools', async ({page}) => {
  await page.setViewportSize({width:320, height:568});
  await page.goto('/');
  const field = page.getByLabel('公众号或 Instagram 链接');
  await expect(field).toBeVisible();
  await expect(field).toHaveAttribute('placeholder','粘贴链接，可多条');
  expect(await field.evaluate(input => {
    const ctx = document.createElement('canvas').getContext('2d');
    ctx.font = getComputedStyle(input).font;
    return ctx.measureText(input.placeholder).width <= input.clientWidth;
  })).toBe(true);
  await expect(page.getByRole('button', {name:'继续'})).toBeInViewport();
  await expect(page.locator('.tool-card')).toHaveCount(3);
  for (const card of await page.locator('.tool-card').all()) {
    await expect(card).toBeInViewport();
  }
  await page.emulateMedia({forcedColors:'active'});
  await field.focus();
  await expect(page.locator('.input-group')).toHaveCSS('outline-style','solid');
});

test('WeChat: explain the desktop requirement and select the link when clipboard access fails', async ({page}) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', {
      value: {async writeText() { throw new Error('Denied'); }}
    });
  });
  await page.setViewportSize({width:320, height:568});
  await page.goto('/');
  const field = page.locator('#quick-link');
  await field.fill('https://mp.weixin.qq.com/s/test');
  await expect(page.locator('#link-message')).toContainText('电脑上的 Chrome 扩展');
  await page.getByRole('button', {name:'复制链接'}).click();
  await expect(page.locator('#link-message')).toContainText('手动复制');
  expect(await field.evaluate(el => el.selectionStart === 0 && el.selectionEnd === el.value.length)).toBe(true);
  await expect(page).toHaveURL('/');
});

test('Instagram: reject insecure input, fill the normalized URL and wait for confirmation', async ({page}) => {
  const reads = [];
  page.on('request', request => {
    if (new URL(request.url()).pathname === '/api/instagram') reads.push(request.method());
  });
  await page.goto('/');
  const field = page.locator('#quick-link');
  await field.fill('http://www.instagram.com/p/ABC/');
  await field.press('Enter');
  await expect(page.locator('#link-message')).toContainText('HTTPS');
  await field.fill('https://www.instagram.com/p/ABC/，');
  await field.press('Enter');
  await expect(page.locator('#links')).toHaveValue('https://www.instagram.com/p/ABC/');
  await expect(page).toHaveURL('/instagram/');
  expect(reads).toEqual([]);
});
