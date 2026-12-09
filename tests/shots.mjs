// Takes screenshots of the side panel at side-panel width, for eyeballing the design.
// Run after a build: node tests/shots.mjs
import path from 'node:path';
import { mkdir, rm } from 'node:fs/promises';
import { launch, startServer, tmp, clip } from './harness.mjs';

await rm(tmp, { recursive: true, force: true });
await mkdir(tmp, { recursive: true });
const server = await startServer();
const { context, ext } = await launch();
try {
  const article = await context.newPage();
  await article.goto(`${server.base}/fixtures/article.html`);
  await clip(article, '#intro');
  await clip(article, '#stages', '#list');
  await clip(article, 'figure');
  const chat = await context.newPage();
  await chat.goto(`${server.base}/chat`);
  await clip(chat, '#p1', '#codeblock');
  await clip(chat, '#table', '#math-block');

  const panel = await context.newPage();
  await panel.setViewportSize({ width: 400, height: 900 });
  await panel.goto(ext('sidepanel.html'));
  await panel.locator('.clip').first().waitFor();
  await panel.locator('#add-section').click();
  await panel.locator('input.section-title').fill('Algorithms');
  await panel.locator('input.section-title').press('Enter');
  await panel.locator('.clip', { hasText: 'Binary search halves' }).locator('.section-select').selectOption({ label: 'Algorithms' });
  await panel.locator('.clip', { hasText: 'Linear search' }).locator('.section-select').selectOption({ label: 'Algorithms' });
  const first = panel.locator('.clip', { hasText: 'green plants' });
  await first.locator('.comment-box').fill('Light energy becomes chemical energy.');
  await first.locator('.comment-box').blur();
  await first.locator('.tag-select').selectOption('definition');
  await panel.waitForTimeout(500);
  await panel.screenshot({ path: path.join(tmp, 'panel-light.png'), fullPage: true });
  await panel.emulateMedia({ colorScheme: 'dark' });
  await panel.waitForTimeout(200);
  await panel.screenshot({ path: path.join(tmp, 'panel-dark.png'), fullPage: true });
  console.log('screenshots written to', tmp);
} finally {
  await context.close();
  await server.close();
}
