import { test, expect, type Page } from '@playwright/test';

const ONE_PAGE_PDF = `%PDF-1.1
1 0 obj<< /Type /Catalog /Pages 2 0 R >>endobj
2 0 obj<< /Type /Pages /Kids [3 0 R] /Count 1 >>endobj
3 0 obj<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 144] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>endobj
4 0 obj<< /Length 68 >>stream
BT /F1 18 Tf 20 100 Td (Hello from the lab) Tj ET
endstream
endobj
5 0 obj<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>endobj
trailer<< /Root 1 0 R >>
%%EOF`;

async function signIn(page: Page, email: string, password: string) {
  await page.goto('/login');
  await page.getByTestId('email').fill(email);
  await page.getByTestId('password').fill(password);
  await page.getByTestId('login-submit').click();
  await expect(page.getByRole('heading', { name: /workspace/ })).toBeVisible();
}

/** Draws the pointer and special keys into the recorded video; plain typing is not labelled. */
async function showInputs(page: Page) {
  await page.addInitScript(() => {
    const special = new Set(['Enter', 'Tab', 'Escape', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', ' ', 'Backspace']);
    window.addEventListener('DOMContentLoaded', () => {
      const cursor = document.createElement('div');
      cursor.style.cssText = 'position:fixed;z-index:99999;width:14px;height:14px;margin:-7px 0 0 -7px;border-radius:50%;background:rgba(220,40,40,.7);border:2px solid white;pointer-events:none;left:-20px;top:-20px';
      document.body.appendChild(cursor);
      window.addEventListener('mousemove', (event) => { cursor.style.left = `${event.clientX}px`; cursor.style.top = `${event.clientY}px`; }, true);
      const label = document.createElement('div');
      label.style.cssText = 'position:fixed;z-index:99999;right:16px;bottom:16px;padding:6px 12px;border-radius:8px;background:rgba(20,20,20,.85);color:white;font:600 16px system-ui;pointer-events:none;display:none';
      document.body.appendChild(label);
      let timer = 0;
      window.addEventListener('keydown', (event) => {
        const target = event.target as HTMLInputElement | null;
        const modified = event.ctrlKey || event.metaKey || event.altKey;
        if (target?.type === 'password' || (!special.has(event.key) && !modified)) return;
        const name = ({ ' ': 'Space', ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→', Enter: '↵ Enter', Escape: 'Esc' } as Record<string, string>)[event.key] ?? event.key;
        label.textContent = `${event.ctrlKey ? 'Ctrl ' : ''}${event.metaKey ? '⌘ ' : ''}${event.altKey ? 'Alt ' : ''}${name}`;
        label.style.display = 'block';
        window.clearTimeout(timer);
        timer = window.setTimeout(() => { label.style.display = 'none'; }, 1000);
      }, true);
    });
  });
}

async function signOut(page: Page) {
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page.getByTestId('login-submit')).toBeVisible();
}

/** Selects 20 characters inside the longest unmarked span of the document text. */
async function selectPlainText(page: Page) {
  await page.getByTestId('document-text').evaluate((root) => {
    const spans = [...root.querySelectorAll(':scope > span')] as HTMLElement[];
    const span = spans.sort((a, b) => (b.textContent?.length ?? 0) - (a.textContent?.length ?? 0))[0];
    const node = span?.firstChild;
    if (!node?.textContent || node.textContent.length < 40) throw new Error('no unmarked text to select');
    const offset = node.textContent.search(/\w{3}/);
    const range = document.createRange();
    range.setStart(node, offset);
    range.setEnd(node, offset + 20);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
    root.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
  });
}

test('teacher and student discuss feedback in a reply thread, with notifications', async ({ page }) => {
  page.on('dialog', (dialog) => dialog.accept());
  const marker = `Strike ${Date.now()}`;
  await signIn(page, 'ada@demo.lab', 'DemoTeacher!2026');
  await page.getByTestId('course-HIST210').click();
  await page.getByRole('link', { name: /Open version/ }).first().click();
  await expect(page.getByTestId('similarity-score')).toContainText('%');
  const submissionUrl = page.url();

  await selectPlainText(page);
  await page.getByTestId('annotation-comment').fill(marker);
  await page.getByTestId('strikeout').click();
  await expect(page.locator('[data-testid="document-text"] mark.strikeout').filter({ hasNotText: /^$/ }).first()).toBeVisible();
  const thread = page.getByTestId('thread').filter({ hasText: marker });
  await expect(thread).toContainText('Strikethrough');
  await expect(thread).toContainText('Draft');

  await thread.getByTestId('open-reply').first().click();
  await thread.getByTestId('reply-text').fill('Cut this phrase; the sentence is stronger without it.');
  await thread.getByTestId('send-reply').click();
  await expect(thread.getByTestId('reply')).toContainText('Cut this phrase');
  await page.getByTestId('publish').click();
  await expect(page.getByText('Published.')).toBeVisible();
  await signOut(page);

  try {
    await signIn(page, 'grace@demo.lab', 'DemoStudent!2026');
    await page.goto(submissionUrl);
    const studentThread = page.getByTestId('thread').filter({ hasText: marker });
    await expect(studentThread.getByTestId('reply')).toContainText('Cut this phrase');
    await expect(studentThread).not.toContainText('Draft');
    await expect(studentThread.getByTestId('delete-annotation')).toHaveCount(0);
    await studentThread.getByTestId('reply').getByTestId('open-reply').click();
    await studentThread.getByTestId('reply-text').fill('I kept it to show the narrator mocking the families.');
    await studentThread.getByTestId('send-reply').click();
    const nested = studentThread.locator('.replies .replies [data-testid="reply"]');
    await expect(nested).toContainText('Grace Hopper (student)');
    await expect(nested).toContainText('mocking the families');
    await signOut(page);

    await signIn(page, 'ada@demo.lab', 'DemoTeacher!2026');
    await expect(page.getByTestId('notifications')).not.toHaveText('0 unread');
    await page.getByTestId('notifications').click();
    await expect(page.getByTestId('notification').filter({ hasText: 'Grace Hopper replied to feedback' }).first()).toBeVisible();
    await page.getByTestId('mark-all-read').click();
    await expect(page.getByTestId('notifications')).toHaveText('0 unread');
    await page.reload();
    await expect(page.getByTestId('notifications')).toHaveText('0 unread');

    await page.goto(submissionUrl);
    const teacherThread = page.getByTestId('thread').filter({ hasText: marker });
    await expect(teacherThread.locator('.replies .replies [data-testid="reply"]')).toContainText('mocking the families');
  } finally {
    await page.goto(submissionUrl);
    if (await page.getByTestId('login-submit').isVisible().catch(() => false)) await signIn(page, 'ada@demo.lab', 'DemoTeacher!2026');
    await page.goto(submissionUrl);
    const cleanup = page.getByTestId('thread').filter({ hasText: marker });
    if (await cleanup.count()) {
      await cleanup.getByTestId('delete-annotation').click();
      await expect(cleanup).toHaveCount(0);
    }
  }
});

test('teacher draws an area box and a freehand mark on a PDF page', async ({ page }) => {
  await signIn(page, 'alan@demo.lab', 'DemoStudent!2026');
  await page.getByTestId('course-HIST210').click();
  const card = page.getByTestId('assignment-Optional source notes');
  await card.locator('input[type="file"]').setInputFiles({ name: 'scan.pdf', mimeType: 'application/pdf', buffer: Buffer.from(ONE_PAGE_PDF) });
  await card.getByRole('button', { name: 'Upload' }).click();
  await expect(page.getByTestId('processing-status')).toContainText('COMPLETED', { timeout: 15000 });
  await expect(page.getByRole('img', { name: 'Page 1 of the submission' })).toBeVisible();
  await expect(page.getByTestId('tool-area')).toHaveCount(0);
  const submissionUrl = page.url();
  await signOut(page);

  await signIn(page, 'ada@demo.lab', 'DemoTeacher!2026');
  await page.goto(submissionUrl);
  await expect(page.getByRole('img', { name: 'Page 1 of the submission' })).toBeVisible();
  const overlay = page.getByTestId('page-overlay');
  const overlayBox = async () => {
    await overlay.scrollIntoViewIfNeeded();
    return (await overlay.boundingBox())!;
  };

  await page.getByTestId('annotation-comment').fill('This heading needs a source.');
  let box = await overlayBox();
  expect(box.width).toBeGreaterThan(200);
  await page.mouse.move(box.x + box.width * 0.05, box.y + box.height * 0.1);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.4, box.y + box.height * 0.3, { steps: 5 });
  await page.mouse.move(box.x + box.width * 0.6, box.y + box.height * 0.45, { steps: 5 });
  await page.mouse.up();
  await page.getByTestId('save-markup').click();
  await expect(page.getByTestId('saved-area')).toHaveCount(1);

  await page.getByTestId('tool-freehand').check();
  await page.getByTestId('annotation-comment').fill('Circle the claim.');
  box = await overlayBox();
  await page.mouse.move(box.x + box.width * 0.2, box.y + box.height * 0.7);
  await page.mouse.down();
  for (const [x, y] of [[0.3, 0.8], [0.45, 0.75], [0.5, 0.6], [0.35, 0.55], [0.2, 0.7]]) {
    await page.mouse.move(box.x + box.width * x, box.y + box.height * y, { steps: 4 });
  }
  await page.mouse.up();
  await expect(page.getByTestId('save-markup')).toHaveText('Save drawing');
  await page.getByTestId('save-markup').click();
  await expect(page.getByTestId('saved-drawing')).toHaveCount(1);

  await page.reload();
  await expect(page.getByTestId('saved-area')).toHaveCount(1);
  await expect(page.getByTestId('saved-drawing')).toHaveCount(1);
  await expect(page.getByTestId('saved-drawing').locator('polyline')).toHaveCount(1);
  const area = page.getByTestId('saved-area');
  expect(Number(await area.getAttribute('x'))).toBeCloseTo(5, 0);
  expect(Number(await area.getAttribute('width'))).toBeCloseTo(55, 0);
  await expect(page.getByTestId('thread').filter({ hasText: 'This heading needs a source.' })).toContainText('Area on page 1');
  await expect(page.getByTestId('thread').filter({ hasText: 'Circle the claim.' })).toContainText('Drawing on page 1');
  await page.getByTestId('original-pdf').locator('summary').click();
  await expect(page.getByTitle('PDF preview')).toBeVisible();
});

test('teacher places a text box by keyboard, zooms, finds it in the page list, and sees retry messages', async ({ page }) => {
  await showInputs(page);
  await signIn(page, 'alan@demo.lab', 'DemoStudent!2026');
  await page.getByTestId('course-HIST210').click();
  const card = page.getByTestId('assignment-Optional source notes');
  await card.locator('input[type="file"]').setInputFiles({ name: 'archive.pdf', mimeType: 'application/pdf', buffer: Buffer.from(ONE_PAGE_PDF) });
  await card.getByRole('button', { name: 'Upload' }).click();
  await expect(page.getByTestId('processing-status')).toContainText('COMPLETED', { timeout: 15000 });
  const submissionUrl = page.url();
  await signOut(page);

  await signIn(page, 'ada@demo.lab', 'DemoTeacher!2026');
  // Two refusals: in dev, StrictMode cancels the first request, so the second one is the 429 the page shows.
  let refusedRenders = 0;
  await page.route('**/api/documents/*/pages/1', async (route) => {
    if (refusedRenders >= 2) return route.continue();
    refusedRenders += 1;
    return route.fulfill({
      status: 429,
      headers: { 'Retry-After': '1', 'Content-Type': 'application/json' },
      body: JSON.stringify({ error: 'Too many pages are rendering for you right now; try again in a few seconds' }),
    });
  });
  const originalDownloads: string[] = [];
  page.on('request', (request) => {
    if (/\/api\/documents\/[^/]+\/file$/.test(new URL(request.url()).pathname)) originalDownloads.push(request.url());
  });
  await page.goto(submissionUrl);
  await expect(page.getByTestId('page-load-error')).toContainText('Too many pages are rendering for you right now; try again in a few seconds. Retrying in 1 s');
  await expect(page.getByRole('img', { name: 'Page 1 of the submission' })).toBeVisible();
  await expect(page.getByTestId('page-load-error')).toHaveCount(0);
  expect(refusedRenders).toBe(2);

  await page.getByTestId('annotation-comment').fill('Cite the archive here.');
  await page.getByTestId('tool-area').focus();
  await page.keyboard.press('ArrowRight');
  await expect(page.getByTestId('tool-text')).toBeChecked();
  await page.getByTestId('box-x').focus();
  for (const value of ['50', '60', '40', '12']) {
    await page.keyboard.press('ControlOrMeta+A');
    await page.keyboard.press('Backspace');
    await page.keyboard.type(value);
    await page.keyboard.press('Tab');
  }
  await page.getByTestId('box-x').focus();
  for (const value of ['95', '50']) {
    await page.keyboard.press('ControlOrMeta+A');
    await page.keyboard.press('Backspace');
    await page.keyboard.type(value);
    if (value === '95') await expect(page.getByTestId('box-fields')).toContainText('Width limited to 5% by Left.');
  }
  await expect(page.getByTestId('box-width')).toHaveValue('40');
  await expect(page.getByTestId('box-fields')).not.toContainText('limited');
  for (let i = 0; i < 4; i += 1) await page.keyboard.press('Tab');
  await expect(page.getByTestId('save-markup')).toBeFocused();
  await expect(page.getByTestId('save-markup')).toHaveText('Save text box');

  let refused = false;
  await page.route('**/api/submissions/*/annotations', async (route) => {
    if (route.request().method() !== 'POST' || refused) return route.continue();
    refused = true;
    return route.fulfill({
      status: 409,
      headers: { 'Retry-After': '2', 'Content-Type': 'application/json' },
      body: JSON.stringify({ error: 'The request conflicted with another change; try again in a moment' }),
    });
  });
  await page.keyboard.press('Enter');
  await expect(page.getByRole('alert')).toContainText('try again in a moment. Your markup is still here, so you can save it again.');
  await page.getByTestId('save-markup').focus();
  await page.keyboard.press('Enter');
  const textBox = page.getByTestId('saved-text');
  await expect(textBox).toHaveText('Cite the archive here.');
  const mark = page.getByTestId('page-mark').filter({ hasText: 'Cite the archive here.' });
  await expect(mark).toContainText('Text box at 50% from left, 60% from top, 40 by 12%');
  await expect(page.getByTestId('thread').filter({ hasText: 'Cite the archive here.' })).toContainText('Text box on page 1');

  await mark.getByRole('button', { name: 'Show on page' }).click();
  await expect(textBox).toHaveClass(/selected/);
  await expect(mark.getByRole('button', { name: 'Show on page' })).toHaveAttribute('aria-pressed', 'true');

  const stage = page.getByTestId('page-stage');
  const before = (await stage.boundingBox())!.width;
  await page.getByTestId('markup-zoom').selectOption('200');
  await expect.poll(async () => (await stage.boundingBox())!.width / before).toBeGreaterThan(1.9);
  const zoomedStage = (await stage.boundingBox())!;
  const zoomedText = (await textBox.boundingBox())!;
  expect(zoomedText.width / zoomedStage.width).toBeCloseTo(0.4, 1);
  await page.getByTestId('markup-zoom').selectOption('100');

  expect(originalDownloads).toHaveLength(0);
  await page.getByTestId('original-pdf').locator('summary').click();
  await expect(page.getByTitle('PDF preview')).toBeVisible();
  expect(originalDownloads).toHaveLength(1);

  await page.reload();
  await expect(page.getByTestId('saved-text')).toHaveText('Cite the archive here.');
});
