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
      await page.addInitScript(value => {
        try { localStorage.setItem('dashboard-theme', value); } catch {}
      }, mode);
      const response = await page.goto(surface.path);
      expect(response?.ok(), surface.name + ' ' + mode + ' HTTP response').toBeTruthy();
      await expect(page.locator('html')).toHaveAttribute('data-theme', mode);
      await expect.poll(() => page.evaluate(() =>
        [...document.styleSheets].some(sheet => sheet.href?.endsWith('/dashboard-theme.css'))
      )).toBe(true);
      await page.screenshot({
        path: output + '/' + surface.name + '-' + mode + '.png',
        fullPage: true,
        animations: 'disabled'
      });
    }
  }
});
