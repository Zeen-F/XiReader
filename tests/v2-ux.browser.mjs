import assert from 'node:assert/strict';
import { expect } from '@playwright/test';

export async function v2UxWorkflow({ browser, base, documentId }) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 960 }, reducedMotion: 'reduce' });
  const page = await context.newPage();
  page.setDefaultTimeout(15000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  try {
    await page.goto(documentId ? `${base}/?document=${documentId}&page=1` : base);
    await expect(page.locator('.pdf-paper canvas').first()).toBeVisible();

    // 1. Global Cmd/Ctrl+K Command Palette
    const paletteTrigger = page.getByRole('button', { name: '快速定位与命令', exact: true });
    await paletteTrigger.click();
    const dialog = page.getByRole('dialog', { name: '快速定位与命令面板', exact: true });
    const input = dialog.getByRole('combobox', { name: '搜索文献、目录、书签、批注或命令', exact: true });
    await expect(input).toBeFocused();
    await input.fill('墨夜');
    await expect(dialog.getByRole('option').first()).toContainText('墨夜');
    await input.press('Enter');
    await expect(dialog).toHaveCount(0);
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'ink');

    // Re-open with keyboard shortcut and switch back to paper
    await page.keyboard.press('Control+k');
    await expect(dialog).toBeVisible();
    await input.fill('素纸');
    await input.press('Enter');
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'paper');

    // Escape closes palette and restores focus
    await paletteTrigger.click();
    await expect(dialog).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(paletteTrigger).toBeFocused();

    if (documentId) {
      const resource = base+'/api/documents/'+documentId;
      let bookmarkTitle = '第一次书签';
      await page.route(resource+'/toc', route => route.fulfill({ json: {
        entries: [{ title: '目录上级', page: 1, children: [{ title: '嵌套章节', page: 1 }] }],
      } }));
      await page.route(resource+'/bookmarks', route => route.fulfill({ json: {
        bookmarks: [{ id: 'palette-bookmark', title: bookmarkTitle, page: 1 }],
      } }));
      await paletteTrigger.click();
      await input.fill('嵌套章节');
      await expect(dialog.getByRole('option').first()).toContainText('嵌套章节');
      await input.fill('第一次书签');
      await expect(dialog.getByRole('option').first()).toContainText('第一次书签');
      await input.press('Escape');
      bookmarkTitle = '重新命名的书签';
      await paletteTrigger.click();
      await input.fill('重新命名的书签');
      await expect(dialog.getByRole('option').first()).toContainText('重新命名的书签');
      await input.press('Escape');
      await page.unroute(resource+'/toc');
      await page.unroute(resource+'/bookmarks');
    }

    // 2. High-frequency shortcuts: R toggles region mode, B opens bookmarks
    await page.locator('.pdf-scroll').click({ position: { x: 12, y: 12 } });
    await page.keyboard.press('r');
    await expect(page.getByRole('button', { name: '区域批注', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await page.keyboard.press('r');
    await expect(page.getByRole('button', { name: '区域批注', exact: true })).toHaveAttribute('aria-pressed', 'false');
    await page.keyboard.press('b');
    await expect(page.getByRole('button', { name: '收起书签', exact: true })).toBeVisible();
    await page.keyboard.press('b');
    await expect(page.getByRole('button', { name: '展开书签', exact: true })).toBeVisible();

    // 3. Quick 1-click highlight dot + Annotation filter pills
    const text = page.locator('.textLayer span').first();
    await expect(text).toBeVisible();
    const box = await text.boundingBox();
    await page.mouse.move(box.x + 1, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width - 1, box.y + box.height / 2, { steps: 5 });
    await page.mouse.up();
    await expect(page.getByRole('button', { name: '快速绿色高亮', exact: true })).toBeVisible();
    const highlight = page.getByRole('button', { name: '快速绿色高亮', exact: true });
    if (documentId) {
      const endpoint = base+'/api/documents/'+documentId+'/annotations';
      const attempts = [];
      await page.route(endpoint, async route => {
        if (route.request().method() !== 'POST') return route.continue();
        attempts.push(route.request().postDataJSON());
        if (attempts.length !== 1) return route.continue();
        const response = await route.fetch();
        assert.equal(response.status(), 201);
        await route.abort('failed');
      });
      await highlight.click();
      const retry = page.getByRole('dialog', { name: /高亮与批注/ });
      await expect(retry).toContainText('该次保存结果尚未确认');
      await retry.getByRole('button', { name: '保存批注', exact: true }).click();
      await expect(retry).not.toBeVisible();
      assert.equal(attempts.length, 2);
      assert.deepEqual(attempts[0], attempts[1]);
      await page.unroute(endpoint);
    } else {
      await highlight.click();
    }
    await expect(page.locator('.toast.success')).toContainText('高亮');

    await page.getByRole('tab', { name: /^批注/ }).click();
    const filterBar = page.locator('.v2-ann-toolbar');
    await expect(filterBar).toBeVisible();
    await filterBar.getByRole('button', { name: '仅本页', exact: true }).click();
    await expect(page.locator('.annotation-card').first()).toBeVisible();
    await filterBar.getByRole('button', { name: '筛选绿色批注', exact: true }).click();
    const greenCard = page.locator('.annotation-card.border-green').first();
    await expect(greenCard).toBeVisible();
    await greenCard.getByRole('button', { name: '编辑批注', exact: true }).click();
    await greenCard.getByRole('textbox', { name: '编辑批注内容', exact: true }).fill('复位后：\n\\[\nV_X=V_Y=V_{DD}\n\\]\n差分电压为 $V_X - V_Y = 0$。');
    await greenCard.getByRole('button', { name: '保存', exact: true }).click();
    await expect(greenCard.locator('.codex-math-block .katex-display')).toHaveCount(1);
    await expect(greenCard.locator('.codex-math-inline .katex')).toHaveCount(1);
    await expect(greenCard.locator('.annotation-comment')).not.toContainText('\\[');
    await filterBar.getByRole('button', { name: '全部', exact: true }).click();
    await filterBar.getByRole('button', { name: '筛选绿色批注', exact: true }).click();

    // 4. Sidebar resize & compact shelf toggle
    const separator = page.getByRole('separator', { name: '调整文献栏宽度', exact: true });
    const originalWidth = Number(await separator.getAttribute('aria-valuenow'));
    await separator.focus();
    await separator.press('ArrowRight');
    await expect(separator).toHaveAttribute('aria-valuenow', String(originalWidth + 16));
    await separator.dblclick();
    await expect(separator).toHaveAttribute('aria-valuenow', String(originalWidth));

    assert.deepEqual(errors, []);
    console.log('PASS: XiReader V2 command palette, dual themes, shortcuts, quick highlight and annotation filters');
  } finally {
    await context.close();
  }
}
