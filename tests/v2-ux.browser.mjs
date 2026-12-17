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

    // 3. 6-color quick highlights, pure highlights hidden from default annotations tab, direct PDF popover cancel/recolor/annotate
    const selectSpan = async locator => {
      await expect(locator).toBeVisible();
      const box = await locator.boundingBox();
      await page.mouse.move(box.x + 1, box.y + box.height / 2);
      await page.mouse.down();
      await page.mouse.move(box.x + box.width - 1, box.y + box.height / 2, { steps: 5 });
      await page.mouse.up();
    };
    const clickHighlightOnPdf = async id => {
      const rect = page.locator(`.highlight-rect[data-annotation="${id}"]`).first();
      await expect(rect).toBeVisible();
      const box = await rect.boundingBox();
      await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    };

    await selectSpan(page.locator('.textLayer span').first());
    for (const label of ['黄色', '绿色', '蓝色', '紫色', '橙色', '粉色']) {
      await expect(page.getByRole('button', { name: `快速${label}高亮`, exact: true })).toBeVisible();
    }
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
    const greenRect = page.locator('.highlight-rect.green').last();
    await expect(greenRect).toBeVisible();
    const editedId = await greenRect.getAttribute('data-annotation');
    assert.ok(editedId);

    // Pure highlight should NOT clutter default 批注 tab and should NOT show an inline PDF note badge
    await expect(page.locator(`.pdf-note-badge[data-note-badge="${editedId}"]`)).toHaveCount(0);
    await page.getByRole('tab', { name: /^批注/ }).click();
    const filterBar = page.locator('.v2-ann-toolbar');
    await expect(filterBar).toBeVisible();
    const editedCard = page.locator(`.annotation-card[data-annotation-id="${editedId}"]`);
    await expect(editedCard).toHaveCount(0);
    await filterBar.getByRole('button', { name: /^仅高亮 / }).click();
    await expect(editedCard).toBeVisible();
    await filterBar.getByRole('button', { name: '全部', exact: true }).click();
    await expect(editedCard).toHaveCount(0);

    // Clicking a highlight directly on the PDF opens the floating highlight popover for 6-color recolor
    await clickHighlightOnPdf(editedId);
    const hlPopover = page.getByRole('toolbar', { name: '高亮快捷操作', exact: true });
    await expect(hlPopover).toBeVisible();
    await hlPopover.getByRole('button', { name: '高亮颜色：蓝色', exact: true }).click();
    await expect(page.locator(`.highlight-rect.blue[data-annotation="${editedId}"]`).first()).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(hlPopover).toHaveCount(0);

    // Create a second pure highlight in orange and cancel it in 1 click directly on the PDF
    await selectSpan(page.locator('.textLayer span').nth(2));
    await page.getByRole('button', { name: '快速橙色高亮', exact: true }).click();
    const orangeRect = page.locator('.highlight-rect.orange').last();
    await expect(orangeRect).toBeVisible();
    const orangeId = await orangeRect.getAttribute('data-annotation');
    assert.ok(orangeId && orangeId !== editedId);
    await clickHighlightOnPdf(orangeId);
    await expect(hlPopover).toBeVisible();
    await hlPopover.getByRole('button', { name: '取消高亮', exact: true }).click();
    await expect(hlPopover).toHaveCount(0);
    await expect(page.locator(`.highlight-rect[data-annotation="${orangeId}"]`)).toHaveCount(0);
    await expect(page.locator('.toast.success')).toContainText('已取消高亮');

    // Promote the blue pure highlight into a full annotation from the PDF popover
    await clickHighlightOnPdf(editedId);
    await expect(hlPopover).toBeVisible();
    await hlPopover.getByRole('button', { name: '写批注', exact: true }).click();
    await expect(hlPopover).toHaveCount(0);
    await expect(editedCard).toBeVisible();
    const inlineEditor = editedCard.getByRole('textbox', { name: '编辑批注内容', exact: true });
    await expect(inlineEditor).toBeFocused();
    await inlineEditor.fill('复位后：\n\\[\nV_X=V_Y=V_{DD}\n\\]\n差分电压为 $V_X - V_Y = 0$。');
    await editedCard.getByRole('button', { name: '预览', exact: true }).click();
    await expect(editedCard.locator('.annotation-edit-preview .katex-display')).toHaveCount(1);
    await editedCard.getByRole('button', { name: '编辑', exact: true }).click();
    await editedCard.getByRole('button', { name: '保存', exact: true }).click();
    await expect(editedCard).toHaveClass(/border-blue/);
    await expect(editedCard.locator('.codex-math-block .katex-display')).toHaveCount(1);
    await expect(editedCard.locator('.codex-math-inline .katex')).toHaveCount(1);
    await expect(editedCard.locator('.annotation-comment')).not.toContainText('\\[');
    await filterBar.getByRole('button', { name: '仅本页', exact: true }).click();
    await filterBar.getByRole('button', { name: '筛选蓝色批注', exact: true }).click();
    await expect(editedCard).toBeVisible();

    // Clear filters, then perform a second edit via bottom action bar + expanded modal + color change to purple + Ctrl+Enter
    await filterBar.getByRole('button', { name: '全部', exact: true }).click();
    await filterBar.getByRole('button', { name: '筛选蓝色批注', exact: true }).click();
    await editedCard.locator('.v2-ann-card-actions').getByRole('button', { name: '编辑', exact: true }).click();
    await editedCard.getByRole('button', { name: '放大编辑批注', exact: true }).click();
    const editModal = page.getByRole('dialog', { name: '编辑批注窗口', exact: true });
    await expect(editModal).toBeVisible();
    const modalTextbox = editModal.getByRole('textbox', { name: '编辑批注内容', exact: true });
    await expect(modalTextbox).toBeFocused();
    await modalTextbox.fill('二次修改：\\(T\\_{skew} = \\Delta T_1 + \\Delta T_2\\)');
    await editModal.getByRole('button', { name: '高亮颜色：紫色', exact: true }).click();
    await modalTextbox.press('Control+Enter');
    await expect(editModal).toHaveCount(0);
    await expect(editedCard).toHaveClass(/border-purple/);
    await expect(page.locator(`.highlight-rect.purple[data-annotation="${editedId}"]`).first()).toBeVisible();
    await expect(editedCard.locator('.annotation-comment')).toContainText('二次修改');
    await expect(editedCard.locator('.codex-math-inline .katex')).toHaveCount(1);
    await expect(editedCard.locator('.katex-error')).toHaveCount(0);

    // Scheme A + B: inline PDF note badge -> rich KaTeX popover preview + sidebar follow/viewport tag + bidirectional hover
    const noteBadge = page.locator(`.pdf-note-badge.purple[data-note-badge="${editedId}"]`);
    await expect(noteBadge).toBeVisible();
    await expect(editedCard).toHaveAttribute('data-in-viewport', 'true');
    await expect(editedCard).toContainText('当前可见');
    const followBtn = filterBar.getByRole('button', { name: '跟随正文', exact: true });
    await expect(followBtn).toHaveAttribute('aria-pressed', 'true');
    await editedCard.hover();
    await expect(page.locator(`.highlight-rect[data-annotation="${editedId}"]`).first()).toHaveClass(/is-linked-hover/);
    await noteBadge.click();
    await expect(hlPopover).toBeVisible();
    const popoverPreview = hlPopover.getByLabel('贴文批注预览');
    await expect(popoverPreview).toBeVisible();
    await expect(popoverPreview).toContainText('二次修改');
    await expect(popoverPreview.locator('.katex')).toHaveCount(1);
    await expect(popoverPreview.locator('.katex-error')).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(hlPopover).toHaveCount(0);

    // Escape exits expanded modal -> inline edit -> reading view without collapsing #notes-panel
    await editedCard.locator('.v2-ann-card-actions').getByRole('button', { name: '编辑', exact: true }).click();
    await editedCard.getByRole('button', { name: '放大编辑批注', exact: true }).click();
    await expect(editModal).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(editModal).toHaveCount(0);
    await expect(editedCard.getByRole('textbox', { name: '编辑批注内容', exact: true })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(editedCard.getByRole('textbox', { name: '编辑批注内容', exact: true })).toHaveCount(0);
    await expect(page.locator('#notes-panel')).not.toHaveClass(/collapsed/);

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
