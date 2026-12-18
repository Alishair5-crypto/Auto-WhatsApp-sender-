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
