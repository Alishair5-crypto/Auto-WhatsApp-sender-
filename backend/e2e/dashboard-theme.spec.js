import { test, expect } from '@playwright/test';
import { mkdir } from 'node:fs/promises';

const surfaces = [
  { name: 'admin', path: '/' },
  { name: 'client-administration', path: '/admin/clients' },
  { name: 'client', path: '/client' }
];

test('Client Administration shares persistent theme state with Admin and Client dashboards', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('#themeToggle')).toBeVisible();
  await page.locator('#themeToggle').click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');

  await page.goto('/admin/clients');
  await expect(page.locator('#themeToggle')).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await page.locator('#themeToggle').click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');

  await page.goto('/client');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
});

test('capture all three dashboards in light and dark mode', async ({ page }) => {
  const output = 'test-results/dashboard-ui';
  await mkdir(output, { recursive: true });

  for (const surface of surfaces) {
    for (const mode of ['light', 'dark']) {
      const response = await page.goto(surface.path);
      expect(response?.ok(), surface.name + ' ' + mode + ' HTTP response').toBeTruthy();
      await page.evaluate(value => localStorage.setItem('dashboard-theme', value), mode);
      await page.reload();
      await expect(page.locator('html')).toHaveAttribute('data-theme', mode);
      await expect.poll(() => page.evaluate(() =>
        [...document.styleSheets].some(sheet => sheet.href?.endsWith('/dashboard-theme.css'))
      )).toBe(true);
      const headerSelector = surface.name === 'admin' ? '.top'
        : surface.name === 'client-administration' ? '.admin-page-head' : '.client-header';
      const headerBackground = await page.locator(headerSelector).evaluate(el => getComputedStyle(el).backgroundColor);
      expect(headerBackground).toBe(mode === 'dark' ? 'rgb(23, 35, 43)' : 'rgb(255, 255, 255)');
      await page.screenshot({
        path: output + '/' + surface.name + '-' + mode + '.png',
        fullPage: true,
        animations: 'disabled'
      });
    }
  }
});

test('all three dashboards remain within mobile, tablet and desktop viewports', async ({ page }) => {
  for (const surface of surfaces) {
    for (const width of [390, 768, 1024, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      await page.goto(surface.path);
      const overflows = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
      expect(overflows, surface.name + ' horizontal overflow at ' + width + 'px').toBe(false);
    }
  }
});


test('Client mobile campaign cards, floating Help pill and complete footer at 390px', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.route('**/api/client/**', async route => {
    const request = route.request(), url = new URL(request.url()), path = url.pathname;
    if (path === '/api/client/login' && request.method() === 'POST') {
      return route.fulfill({ json: { success: true, token: 'qa-client-token', client: { username: 'tenant-alpha', clientCode: 'QA-01' } } });
    }
    if (path === '/api/client/instances') return route.fulfill({ json: { success: true, instances: [], instanceLimit: 2 } });
    if (path === '/api/client/dashboard-stats') return route.fulfill({ json: { success: true, totalContacts: 12, totalCampaigns: 3, recentCampaigns: [{ id: 1, name: 'Spring Campaign', status: 'completed' }, { id: 2, name: 'Ramadan Follow-up', status: 'completed' }, { id: 3, name: 'Customer Updates', status: 'sending' }] } });
    if (path === '/api/client/contacts') return route.fulfill({ json: { success: true, contacts: [], pages: 1, total: 0, consent: { opted_in: 0, not_opted_in: 0 } } });
    if (path === '/api/client/templates') return route.fulfill({ json: { success: true, templates: [] } });
    if (path === '/api/client/campaigns') return route.fulfill({ json: { success: true, page: 1, pages: 1, total: 3, campaigns: [
      { id: 31, name: 'Spring Campaign - Long Name for Ellipsis Verification', status: 'completed', status_reason: 'Completed', total: 120, sent: 120, delivered: 118, failed: 2, campaign_limit: 150 },
      { id: 32, name: 'Ramadan Follow-up', status: 'sending', status_reason: 'Sending', total: 80, sent: 42, delivered: 40, failed: 2, campaign_limit: 100 },
      { id: 33, name: 'Customer Updates', status: 'paused', status_reason: 'Paused', total: 55, sent: 30, delivered: 28, failed: 2, campaign_limit: 75 }
    ] } });
    return route.fulfill({ json: { success: true } });
  });

  await page.goto('http://127.0.0.1:4174/client');
  await page.locator('#username').fill('tenant-alpha');
  await page.locator('#password').fill('qa-password');
  await page.locator('#clientCode').fill('QA-01');
  await page.locator('#loginBtn').click();
  await expect(page.locator('.client-dashboard')).toBeVisible();
  await expect(page.locator('.dashboard-campaign')).toHaveCount(3);
  await expect(page.locator('.dashboard-campaign .campaign-name small')).toHaveCount(0);

  await page.locator('[data-tab="campaigns"]').click();
  await expect(page.locator('.campaign-mobile-card')).toHaveCount(3);
  await expect(page.locator('.campaign-history-desktop')).toBeHidden();
  await expect(page.locator('.campaign-mobile-card').first().locator('.campaign-mobile-head h4')).toContainText('Spring Campaign');
  expect(await page.locator('.campaign-mobile-card').first().locator('.campaign-mobile-stats').evaluate(el => getComputedStyle(el).gridTemplateColumns.split(' ').length)).toBe(4);
  await expect(page.locator('.campaign-mobile-card [data-report]').first()).toBeVisible();
  await page.locator('.campaign-history-layout').scrollIntoViewIfNeeded();
  await page.screenshot({ path: 'test-results/dashboard-ui/client-campaigns-mobile-390.png', animations: 'disabled' });

  const help = page.locator('.client-help-floating');
  const nav = page.locator('.tabs');
  const footer = page.locator('footer.dev-credit');
  await expect(help).toBeVisible();
  await expect(help).toContainText('Help');
  await expect(help).toHaveAttribute('href', 'https://wa.me/923046093592');
  await expect(nav).toBeVisible();
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  await expect(footer).toBeVisible();
  await expect(footer).toContainText('Developed by Muhammad Shahzad | Need Help? WhatsApp:');
  await expect(footer.locator('a')).toHaveText('03046093592');
  await expect(footer.locator('a')).toHaveAttribute('href', 'https://wa.me/923046093592');
  const boxes = await Promise.all([help, nav, footer].map(locator => locator.boundingBox()));
  expect(boxes.every(Boolean)).toBe(true);
  expect(boxes[0].y + boxes[0].height).toBeLessThanOrEqual(boxes[1].y - 8);
  expect(boxes[2].y + boxes[2].height).toBeLessThanOrEqual(boxes[1].y - 8);
  const intersects = (a, b) => a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;
  expect(intersects(boxes[0], boxes[2])).toBe(false);
  await page.screenshot({ path: 'test-results/dashboard-ui/client-footer-help-mobile-390.png', animations: 'disabled' });
});

test('inline-styled dialogs remain readable in light and dark themes', async ({ page }) => {
  await page.goto('/client');
  for (const mode of ['light', 'dark']) {
    await page.evaluate(value => localStorage.setItem('dashboard-theme', value), mode);
    await page.reload();
    await page.evaluate(() => {
      const dialog = document.createElement('dialog');
      dialog.id = 'theme-dialog-probe';
      dialog.style.cssText = 'color:#0f172a;background:#fff;border:1px solid #cbd5e1';
      dialog.textContent = 'Dialog theme probe';
      document.body.appendChild(dialog);
      dialog.showModal();
    });
    const colors = await page.locator('#theme-dialog-probe').evaluate(el => ({
      background: getComputedStyle(el).backgroundColor,
      color: getComputedStyle(el).color
    }));
    expect(colors.background).toBe(mode === 'dark' ? 'rgb(23, 35, 43)' : 'rgb(255, 255, 255)');
    expect(colors.color).toBe(mode === 'dark' ? 'rgb(248, 250, 252)' : 'rgb(15, 23, 42)');
    await page.locator('#theme-dialog-probe').evaluate(el => el.close());
    await page.locator('#theme-dialog-probe').evaluate(el => el.remove());
  }
});

test('password eye controls reveal and re-hide values without clearing them', async ({ page }) => {
  async function verify(inputSelector, url, value) {
    await page.goto(url);
    const input = page.locator(inputSelector);
    await expect(input).toBeVisible();
    await input.fill(value);
    const toggle = input.locator('xpath=..').locator('.password-eye-toggle');
    await expect(toggle).toBeVisible();
    await expect(input).toHaveAttribute('type', 'password');
    await toggle.click();
    await expect(input).toHaveAttribute('type', 'text');
    await expect(input).toHaveValue(value);
    await expect(toggle).toHaveAttribute('aria-label', 'Hide password');
    await toggle.click();
    await expect(input).toHaveAttribute('type', 'password');
    await expect(input).toHaveValue(value);
    await expect(toggle).toHaveAttribute('aria-label', 'Show password');
  }
  await verify('#adminKey', 'http://127.0.0.1:4174/', 'qa-admin-eye-test');
  await verify('#password', 'http://127.0.0.1:4174/admin/clients', 'qa-client-eye-test');
  await verify('#password', 'http://127.0.0.1:4174/client', 'qa-login-eye-test');
});
