const { app, BrowserWindow } = require('electron');
const assert = require('node:assert/strict');
const path = require('node:path');
const os = require('node:os');
app.disableHardwareAcceleration();
process.argv.push('--demo');
app.setPath('userData', path.join(os.tmpdir(), `huddle-smoke-${process.pid}`));
require('../app/main.cjs');
app.whenReady().then(async () => {
  try {
    let window;
    for (let i = 0; i < 100; i++) {
      window = BrowserWindow.getAllWindows()[0];
      if (window && !window.webContents.isLoading() && await window.webContents.executeJavaScript('document.querySelectorAll(".session").length').catch(() => 0) === 4) break;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    const result = await window.webContents.executeJavaScript(`({
      cards: document.querySelectorAll('.session').length,
      attention: document.querySelector('.session').className,
      summary: document.querySelector('#summary').textContent,
      overflow: document.documentElement.scrollWidth > window.innerWidth,
    })`);
    assert.equal(app.getName(), 'Perch');
    assert.equal(result.cards, 4);
    assert.equal(await window.webContents.executeJavaScript('document.title'), 'Perch');
    assert.equal(await window.webContents.executeJavaScript('document.querySelector("h1").textContent'), 'perch.');
    assert.ok(result.attention.includes('permission'));
    assert.equal(result.overflow, false);
    await window.webContents.executeJavaScript(`document.querySelector('.session.permission .bot').click()`);
    assert.equal(await window.webContents.executeJavaScript(`document.querySelector('.session.permission .activity-panel').open`), true);
    assert.equal(await window.webContents.executeJavaScript(`document.querySelectorAll('.diff .addition').length > 0`), true);
    await window.webContents.executeJavaScript(`document.querySelector('.session.permission .allow').click()`);
    await new Promise((resolve) => setTimeout(resolve, 200));
    assert.equal(await window.webContents.executeJavaScript(`document.querySelector('[data-key="ses_demo1"]').classList.contains('working')`), true);
    await window.webContents.executeJavaScript(`const form = document.querySelector('.question-form'); form.querySelector('select').value = 'canary'; form.querySelector('input[type=checkbox]').checked = true; form.requestSubmit()`);
    await new Promise((resolve) => setTimeout(resolve, 200));
    assert.equal(await window.webContents.executeJavaScript(`document.querySelector('[data-key="ses_demo4"]').classList.contains('working')`), true);
    const screenshot = await window.capturePage();
    const fs = require('node:fs/promises');
    const output = path.join(os.tmpdir(), 'opencode', 'huddle-preview.png');
    await fs.writeFile(output, screenshot.toPNG());
    await window.webContents.executeJavaScript(`document.querySelector('#settings').click()`);
    assert.equal(await window.webContents.executeJavaScript(`document.querySelector('#settings-panel').hidden`), false);
    await window.webContents.executeJavaScript(`document.querySelector('#collapse').click()`);
    await new Promise((resolve) => setTimeout(resolve, 200));
    assert.equal(await window.webContents.executeJavaScript(`document.querySelector('#expanded').hidden`), true);
    console.log('Electron UI smoke checks passed.', result, `Screenshot: ${output}`);
    app.exit(0);
  } catch (error) { console.error(error); app.exit(1); }
});
