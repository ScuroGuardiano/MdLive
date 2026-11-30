// E2E w prawdziwym VS Code: Playwright steruje Electronem VS Code z rozszerzeniem w trybie deweloperskim
// i zagląda do iframe z podglądem wewnątrz webview. Wymaga mdlive w PATH (z --embedded) i ekranu
// (xvfb-run, zobacz npm run test:e2e).
import { downloadAndUnzipVSCode } from '@vscode/test-electron';
import { _electron as electron } from 'playwright-core';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const extensionPath = join(dirname(fileURLToPath(import.meta.url)), '..');
const screenshot = process.argv[2];

const results = [];
const check = (name, ok, detail = '') => {
  results.push(ok);
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const root = mkdtempSync(join(tmpdir(), 'mdlive-vscode-'));
const workspace = join(root, 'workspace');

// MDLIVE_E2E_RESTRICTED=1: workspace otwarty w Restricted Mode (Workspace Trust bez pytania przy starcie)
const restricted = process.env.MDLIVE_E2E_RESTRICTED === '1';

// Ustawienia użytkownika: mdlive.trustedDirs obejmuje workspace, więc config.csx działa bez mdlive trust
// (o ile workspace jest zaufany). MDLIVE_PATH: inna binarka, np. wrapper z innymi --frame-ancestors.
const settings = {
  'mdlive.trustedDirs': [workspace],
  ...(process.env.MDLIVE_E2E_NO_STICKY === '1' ? { 'editor.stickyScroll.enabled': false } : {}),
  // MDLIVE_E2E_ANCHOR=top: wyrównywanie góry zamiast domyślnego środka
  ...(process.env.MDLIVE_E2E_ANCHOR ? { 'mdlive.scrollAnchor': process.env.MDLIVE_E2E_ANCHOR } : {}),
  // MDLIVE_E2E_NO_FOLLOW=1: podgląd nie podąża za kursorem
  ...(process.env.MDLIVE_E2E_NO_FOLLOW === '1' ? { 'mdlive.followCursor': false } : {}),
  ...(process.env.MDLIVE_PATH ? { 'mdlive.path': process.env.MDLIVE_PATH } : {}),
  ...(restricted ? { 'security.workspace.trust.startupPrompt': 'never', 'security.workspace.trust.untrustedFiles': 'open' } : {}),
};
mkdirSync(join(root, 'user-data', 'User'), { recursive: true });
writeFileSync(join(root, 'user-data', 'User', 'settings.json'), JSON.stringify(settings));
// Ruch o linię źródła jak j/k w VSCodeVim (strzałki przy zawijaniu idą o wiersz ekranu)
writeFileSync(join(root, 'user-data', 'User', 'keybindings.json'), JSON.stringify([
  { key: 'ctrl+alt+j', command: 'cursorMove', args: { to: 'down', by: 'line' }, when: 'editorTextFocus' },
  { key: 'ctrl+alt+k', command: 'cursorMove', args: { to: 'up', by: 'line' }, when: 'editorTextFocus' },
]));

mkdirSync(join(workspace, '.mdlive'), { recursive: true });
// Długi dokument dla scroll sync: 120 sekcji po nagłówku i akapicie, co dziesiąta z obrazkiem 900 px
// (jedna linia źródła, setki pikseli w podglądzie: przypadek, w którym wyrównana góra rozjeżdża resztę)
const anchorMode = process.env.MDLIVE_E2E_ANCHOR === 'top' ? 'top' : 'center';
const followCursor = process.env.MDLIVE_E2E_NO_FOLLOW !== '1';
mkdirSync(join(workspace, 'assets'), { recursive: true });
writeFileSync(join(workspace, 'assets', 'tall.svg'), '<svg xmlns="http://www.w3.org/2000/svg" width="600" height="900"><rect width="600" height="900" fill="#468"/></svg>');
for (const name of ['big1', 'big2']) {
  writeFileSync(join(workspace, 'assets', `${name}.svg`), '<svg xmlns="http://www.w3.org/2000/svg" width="600" height="1000"><rect width="600" height="1000" fill="#864"/></svg>');
}
const sections = Array.from({ length: 120 }, (_, i) =>
  `## Section ${i}\n\nParagraph ${i} with some text.\n` + (i % 10 === 5 ? '\n![tall](assets/tall.svg)\n' : '')).join('\n');
writeFileSync(join(workspace, 'doc.md'), '# Hello VS Code\n\nFirst paragraph.\n\n' + sections);
// Proza: akapit to jedna długa linia źródła, w edytorze zawinięta na kilka wierszy (markdown ma domyślnie wordWrap: on)
const words = (n, seed) => Array.from({ length: n }, (_, i) => ['lorem', 'ipsum', 'dolor', 'sit', 'amet', 'consectetur', 'adipiscing', 'elit'][(i * 7 + seed) % 8]).join(' ');
writeFileSync(join(workspace, 'prose.md'), '# Prose\n\n' + Array.from({ length: 40 }, (_, i) =>
  `## Part ${i}\n\n${words(40 + (i % 4) * 25, i)}.\n\n- short item ${i}\n- another item\n\n${words(15 + (i % 3) * 30, i + 3)}.\n`).join('\n'));
writeFileSync(join(workspace, '.mdlive', 'style.css'), 'h1 { color: rgb(200, 0, 0); }');
writeFileSync(join(workspace, '.mdlive', 'config.csx'), `
public class TitleConfig(ILogger<MdLiveConfigurator> logger) : MdLiveConfigurator(logger)
{
    public override Task<string?> ProvideTitle(MarkdownDocument document) => Task.FromResult<string?>("Title from config.csx");
}
`);

const vscodePath = await downloadAndUnzipVSCode({ version: 'stable', cachePath: join(extensionPath, 'test', '.vscode-test') });
const app = await electron.launch({
  executablePath: vscodePath,
  args: [
    workspace,
    join(workspace, 'doc.md'),
    `--extensionDevelopmentPath=${extensionPath}`,
    `--user-data-dir=${join(root, 'user-data')}`,
    `--extensions-dir=${join(root, 'extensions')}`,
    ...(restricted ? [] : ['--disable-workspace-trust']),
    '--skip-welcome',
    '--skip-release-notes',
    '--disable-gpu',
    '--no-sandbox',
  ],
  env: { ...process.env, XDG_DATA_HOME: join(root, 'data') },
});

const errors = [];
try {
  const window = await app.firstWindow();
  window.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  await window.waitForSelector('.monaco-workbench', { timeout: 60000 });
  await window.waitForSelector('.tab[aria-label*="doc.md"]', { timeout: 30000 });
  await window.locator('.monaco-editor .view-lines').first().click();

  const runCommand = async (title) => {
    await window.keyboard.press('F1');
    await window.waitForSelector('.quick-input-widget input');
    await window.keyboard.type(title);
    await sleep(500);
    await window.keyboard.press('Enter');
  };

  await runCommand('MdLive: Open Preview to the Side');

  const previewFrame = async () => {
    for (let i = 0; i < 60; i++) {
      const frame = window.frames().find((f) => f.url().startsWith('http://127.0.0.1'));
      if (frame) {
        return frame;
      }
      await sleep(500);
    }
    return undefined;
  };

  let frame = await previewFrame();
  check('preview iframe appears in a webview', !!frame, frame?.url().replace(/#.*/, '#<token>'));
  if (!frame) {
    const csp = errors.filter((e) => /frame-ancestors/.test(e)).slice(0, 1);
    throw new Error(`no preview frame; frames: ${window.frames().map((f) => f.url().slice(0, 40)).join(', ')}; ${csp.join(' ')}`);
  }

  await frame.waitForFunction(() => document.querySelector('h1')?.textContent === 'Hello VS Code', null, { timeout: 15000 }).catch(() => {});
  check('document rendered by mdlive in the preview', await frame.evaluate(() => document.querySelector('h1')?.textContent === 'Hello VS Code'),
    (await frame.evaluate(() => document.body.innerText)).slice(0, 80).replace(/\n/g, ' | '));
  check('.mdlive/style.css applied', await frame.evaluate(() => getComputedStyle(document.querySelector('h1')).color === 'rgb(200, 0, 0)'));
  check('token removed from the iframe URL', !frame.url().includes('#'), frame.url());

  // config.csx: w zaufanym workspace mdlive.trustedDirs go obejmuje, w Restricted Mode --trust nie jest przekazywane
  if (restricted) {
    await frame.waitForFunction(() => !!document.getElementById('__mdlive-notice'), null, { timeout: 15000 }).catch(() => {});
    const notice = await frame.evaluate(() => document.getElementById('__mdlive-notice')?.textContent ?? '');
    check('Restricted Mode: trustedDirs not applied, config.csx not run', notice.includes('is not trusted') && (await frame.title()) === 'Hello VS Code',
      `${await frame.title()} / ${notice.slice(0, 60)}`);
  } else {
    await frame.waitForFunction(() => document.title === 'Title from config.csx', null, { timeout: 15000 }).catch(() => {});
    check('mdlive.trustedDirs: config.csx runs without mdlive trust', (await frame.title()) === 'Title from config.csx', await frame.title());
  }

  // Pisanie w edytorze trafia do podglądu bez zapisu
  await window.locator('.monaco-editor .view-lines').first().click();
  await window.keyboard.press('Control+End');
  await window.keyboard.type('\n\n## Typed live');
  await frame.waitForFunction(() => [...document.querySelectorAll('h2')].some((h) => h.textContent === 'Typed live'), null, { timeout: 10000 }).catch(() => {});
  check('typing updates the preview', await frame.evaluate(() => [...document.querySelectorAll('h2')].some((h) => h.textContent === 'Typed live')));

  // Scroll sync. Kotwica edytora z numerów w marginesie, które są jeszcze widoczne: pierwszy (top) albo środek
  // między pierwszym a ostatnim (center), tak jak liczy rozszerzenie z visibleRanges.
  const editorTopLine = () => window.evaluate((mode) => {
    const editor = document.querySelector('.editor-instance .monaco-editor');
    const box = editor.getBoundingClientRect();
    const numbers = [...editor.querySelectorAll('.margin-view-overlays .line-numbers')]
      .filter((e) => e.getBoundingClientRect().bottom > box.top + 2 && e.getBoundingClientRect().top < box.bottom - 2)
      .map((e) => Number(e.textContent))
      .filter(Number.isFinite);
    return mode === 'center' ? (Math.min(...numbers) + Math.max(...numbers)) / 2 : Math.min(...numbers);
  }, anchorMode);
  const previewTopLine = () => frame.evaluate(() => window.mdlive.anchorLine());
  // Prostokąt okna edytora, nie .view-lines: ten ma wysokość całego dokumentu i przesuwa się z przewijaniem
  const editorBox = await window.locator('.editor-instance .monaco-editor').first().boundingBox();
  const webviewBox = await window.locator('iframe.webview').first().boundingBox();

  // Kod -> podgląd: kółko nad edytorem
  // Od początku dokumentu, żeby oba widoki miały zapas w obie strony
  await window.mouse.click(editorBox.x + editorBox.width / 2, editorBox.y + 10);
  await window.keyboard.press('Control+Home');
  await sleep(800);
  await window.mouse.move(editorBox.x + editorBox.width / 2, editorBox.y + editorBox.height / 2);
  for (let i = 0; i < 10; i++) {
    await window.mouse.wheel(0, 300);
    await sleep(50);
  }
  await sleep(1500);
  let e = await editorTopLine();
  let p = await previewTopLine();
  check(`[${anchorMode}] scrolling the editor scrolls the preview to the same line`, e > 20 && Math.abs(p - e) <= 1.5, `editor ${e}, preview ${p.toFixed(1)}`);

  // Podgląd -> kod: kółko nad podglądem
  const beforeEditor = e;
  await window.mouse.move(webviewBox.x + webviewBox.width / 2, webviewBox.y + webviewBox.height / 2);
  await window.mouse.wheel(0, 3000);
  await sleep(1500);
  e = await editorTopLine();
  p = await previewTopLine();
  check(`[${anchorMode}] scrolling the preview scrolls the editor to the same line`, e > beforeEditor + 20 && Math.abs(e - p) <= 1.5,
    `editor ${beforeEditor} -> ${e}, preview ${p.toFixed(1)}`);

  // Bez ping-ponga: po zatrzymaniu nic się samo nie przesuwa
  await sleep(1500);
  const stillE = await editorTopLine();
  const stillP = await previewTopLine();
  check('no feedback loop: both stay where they are', stillE === e && Math.abs(stillP - p) < 0.01, `editor ${e} -> ${stillE}, preview ${p.toFixed(2)} -> ${stillP.toFixed(2)}`);

  // Przypadek ze zgłoszenia: linia ze środka edytora ma być na środku widocznej części podglądu, mimo obrazków
  // po 900 px między górą a środkiem. Przy wyrównanej tylko górze lądowała na dole albo poza ekranem.
  if (anchorMode === 'center') {
    const middle = await editorTopLine();
    const where = await frame.evaluate((line) => ({
      from: window.mdlive.offsetOfLine(line - 1) - window.scrollY,
      to: window.mdlive.offsetOfLine(line + 1) - window.scrollY,
      h: window.innerHeight,
    }), middle);
    // Linie wokół środka edytora zachodzą na środkową połowę widoku. Numer linii z marginesu jest całkowity,
    // a obrazek to jedna linia źródła i setki pikseli: środek edytora w linii obrazka to jakieś miejsce w obrazku,
    // a linia pod nim zaczyna się dopiero pod jego dołem.
    check('line in the middle of the editor is in the middle of the preview (tall images)', where.from <= where.h * 0.75 && where.to >= where.h * 0.25,
      `lines ${middle - 1}..${middle + 1} at y=${Math.round(where.from)}..${Math.round(where.to)} of ${where.h}`);
  }

  // Podążanie za kursorem: linia z kursorem ma być w podglądzie na tej samej wysokości (0-1) co w edytorze.
  // Wysokość w edytorze z pikseli kursora, w podglądzie z offsetOfLine wiersza z kursorem (środek linii, gdy się nie zawija).
  const cursorHeights = async () => {
    const editor = await window.evaluate(() => {
      const root = document.querySelector('.editor-instance .monaco-editor');
      const box = root.getBoundingClientRect();
      const cursor = root.querySelector('.cursors-layer .cursor').getBoundingClientRect();
      const line = Number(root.querySelector('.line-numbers.active-line-number')?.textContent);
      // Zawinięta linia zajmuje kilka wierszy: w którym z nich jest kursor (od numeru tej linii do numeru następnej)
      const tops = new Map([...root.querySelectorAll('.margin-view-overlays .line-numbers')].map((e) => [Number(e.textContent), e.getBoundingClientRect().top]));
      let fraction = 0.5;
      if (tops.has(line) && tops.has(line + 1)) {
        const rows = Math.max(1, Math.round((tops.get(line + 1) - tops.get(line)) / cursor.height));
        const row = Math.min(rows - 1, Math.max(0, Math.floor((cursor.top - tops.get(line)) / cursor.height + 0.01)));
        fraction = (row + 0.5) / rows;
      }
      return { line, fraction, at: (cursor.top + cursor.height / 2 - box.top) / box.height };
    });
    // W podglądzie ten sam kawałek linii: linie i wiersze rozkładają się na wysokość bloku
    const preview = await frame.evaluate((line) => (window.mdlive.offsetOfLine(line) - window.scrollY) / window.innerHeight, editor.line + editor.fraction);
    return { line: editor.line, editor: editor.at, preview };
  };
  const show = (h) => `line ${h.line}: editor ${h.editor.toFixed(2)}, preview ${h.preview.toFixed(2)}`;
  const aligned = (h) => Number.isFinite(h.line) && Math.abs(h.editor - h.preview) <= 0.06;

  // Pisanie w widocznym fragmencie nie przesuwa edytora (podgląd zmienia układ, ale to nie wraca do edytora)
  await window.mouse.click(editorBox.x + editorBox.width / 2, editorBox.y + editorBox.height / 3);
  await window.keyboard.type(' edited');
  await sleep(1500);
  const typedE = await editorTopLine();
  check('typing does not make the editor jump', typedE === stillE, `editor ${stillE} -> ${typedE}`);
  let h = await cursorHeights();
  if (followCursor) {
    check('typing: the cursor line is at the same height in the preview', aligned(h), show(h));
  }

  // Ruch kursora klawiaturą w obrębie widoku (bez przewinięcia edytora), w górę i w dół
  const scrollBefore = await frame.evaluate(() => window.scrollY);
  for (const [key, times] of [['ArrowDown', 12], ['ArrowUp', 5]]) {
    for (let i = 0; i < times; i++) {
      await window.keyboard.press(key);
      await sleep(30);
    }
    await sleep(800);
    h = await cursorHeights();
    if (followCursor) {
      const sent = await frame.evaluate(() => `sent ${window.mdlive._line?.toFixed(2)} @ ${window.mdlive._position.toFixed(2)}`);
      check(`${key} inside the view: the preview follows the cursor`, aligned(h) && (await editorTopLine()) === typedE, `${show(h)}; ${sent}`);
    } else {
      const scrollNow = await frame.evaluate(() => window.scrollY);
      check(`mdlive.followCursor off: ${key} inside the view leaves the preview alone`, scrollNow === scrollBefore, `scrollY ${scrollBefore} -> ${scrollNow}`);
    }
  }

  // Ruch kursora za krawędź: edytor przewija się za kursorem, podgląd dalej trzyma linię z kursorem
  await window.keyboard.press('PageDown');
  await window.keyboard.press('PageDown');
  await sleep(1000);
  h = await cursorHeights();
  if (followCursor) {
    check('PageDown: the preview follows the cursor', aligned(h) && (await editorTopLine()) > typedE + 20, show(h));
  } else {
    // Bez podążania przewinięcie za kursorem synchronizuje się tak jak kółkiem
    const e2 = await editorTopLine();
    const p2 = await previewTopLine();
    check('mdlive.followCursor off: PageDown scrolls the preview like the wheel', e2 > typedE + 20 && Math.abs(p2 - e2) <= 1.5, `editor ${e2}, preview ${p2.toFixed(1)}`);
  }

  // Przewinięcie kółkiem po ruchu kursora wraca do wyrównywania wysokości z mdlive.scrollAnchor
  await window.mouse.move(editorBox.x + editorBox.width / 2, editorBox.y + editorBox.height / 2);
  for (let i = 0; i < 4; i++) {
    await window.mouse.wheel(0, 300);
    await sleep(50);
  }
  await sleep(1500);
  e = await editorTopLine();
  p = await previewTopLine();
  check(`[${anchorMode}] scrolling after cursor moves aligns the ${anchorMode} line again`, Math.abs(p - e) <= 1.5, `editor ${e}, preview ${p.toFixed(1)}`);

  // Zgłoszenie: dopisany obrazek, a pod nim pisany akapit. Pisany tekst ma być widoczny w podglądzie,
  // także gdy obrazek doładowuje się już po przewinięciu i gdy tekst jest w tym samym akapicie co obrazek.
  const visibleInPreview = (text) => frame.evaluate((text) => {
    // Sam pisany tekst (węzeł tekstowy), nie cały akapit z obrazkiem
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    let node;
    while ((node = walker.nextNode()) && !node.data.includes(text)) {}
    if (!node) {
      return { found: false };
    }
    // Tylko szukany fragment: miękkie złamania linii skleja w jeden węzeł cały akapit
    const range = document.createRange();
    const at = node.data.indexOf(text);
    range.setStart(node, at);
    range.setEnd(node, at + text.length);
    const r = range.getBoundingClientRect();
    return { found: true, top: Math.round(r.top), bottom: Math.round(r.bottom), h: window.innerHeight };
  }, text);
  if (followCursor) {
    for (const [name, image, gap] of [['blank line', 'big1', '\n\n'], ['same paragraph', 'big2', '\n']]) {
      await window.mouse.click(editorBox.x + editorBox.width / 2, editorBox.y + editorBox.height * 0.6);
      await window.keyboard.press('End');
      const text = `Below ${image} typed`;
      await window.keyboard.type(`\n\n![${image}](assets/${image}.svg)${gap}${text}`, { delay: 20 });
      await sleep(2000);
      const v = await visibleInPreview(text);
      h = await cursorHeights();
      check(`image then text (${name}): the typed text is visible in the preview`,
        v.found && v.top >= 0 && v.bottom <= v.h, `${JSON.stringify(v)}; ${show(h)}`);
    }

    // Obrazek urósł już po przewinięciu (wolno się ładował), bez nowej treści i ruchu kursora
    await frame.evaluate(() => { document.querySelector('img[src="assets/big2.svg"]').style.height = '1600px'; });
    await sleep(1000);
    const v = await visibleInPreview('Below big2 typed');
    check('image grows after the scroll: the typed text stays visible', v.found && v.top >= 0 && v.bottom <= v.h, JSON.stringify(v));

    // Długi akapit na końcu dokumentu: pod nim nie ma już bloku, do którego można interpolować,
    // a pisana (ostatnia) linia ma być widoczna, nie początek akapitu
    await window.keyboard.press('Control+End');
    const long = Array.from({ length: 40 }, (_, i) => `Line ${i} of the long last paragraph, with enough words to wrap.`).join('\n');
    await window.keyboard.type(`\n\n${long}\nLast typed words`);
    await sleep(2000);
    const last = await visibleInPreview('Last typed words');
    h = await cursorHeights();
    const state = await frame.evaluate(() => ({ line: window.mdlive._line, position: window.mdlive._position, scrollY: Math.round(window.scrollY), max: document.documentElement.scrollHeight - window.innerHeight }));
    check('long last paragraph: the typed line is visible in the preview', last.found && last.top >= 0 && last.bottom <= last.h,
      `${JSON.stringify(last)}; ${show(h)}; ${JSON.stringify(state)}`);
  }


  // Proza z zawiniętymi liniami (akapit to jedna linia źródła na kilka wierszy): po kliknięciu wiersz z kursorem jest
  // w podglądzie na tej samej wysokości co w edytorze. Przy ruchu o wiersz ekranu (strzałki) i o linię źródła (j/k
  // w VSCodeVim) podgląd nigdy nie jedzie pod prąd, nawet kosztem wysokości: gdzie podgląd jest gęstszy od edytora,
  // trzymanie tej samej wysokości wymagałoby przewijania w przeciwną stronę niż kursor. Wiersz zostaje blisko.
  if (followCursor) {
    await window.keyboard.press('Control+P');
    await window.waitForSelector('.quick-input-widget input');
    await window.keyboard.type('prose.md');
    await sleep(800);
    await window.keyboard.press('Enter');
    await frame.waitForFunction(() => document.querySelector('h1')?.textContent === 'Prose', null, { timeout: 15000 }).catch(() => {});
    await sleep(1500);
    await window.mouse.move(editorBox.x + editorBox.width / 2, editorBox.y + editorBox.height / 2);
    for (let i = 0; i < 5; i++) {
      await window.mouse.wheel(0, 300);
      await sleep(50);
    }
    await sleep(1000);
    await window.mouse.click(editorBox.x + editorBox.width / 2, editorBox.y + editorBox.height * 0.3);
    await sleep(800);
    h = await cursorHeights();
    check('prose: a clicked row of a wrapped paragraph is at the same height in the preview', aligned(h), show(h));
    for (const [name, key, times] of [['ArrowDown', 'ArrowDown', 14], ['ArrowUp', 'ArrowUp', 8], ['j', 'Control+Alt+j', 6], ['k', 'Control+Alt+k', 4]]) {
      const samples = [];
      let prev = await cursorHeights();
      let prevScroll = await frame.evaluate(() => window.scrollY);
      for (let i = 0; i < times; i++) {
        await window.keyboard.press(key);
        await sleep(400);
        const now = await cursorHeights();
        const scroll = await frame.evaluate(() => window.scrollY);
        samples.push({ e: now.editor, p: now.preview, line: now.line, cursorDy: now.editor - prev.editor, scrollDy: scroll - prevScroll });
        prev = now;
        prevScroll = scroll;
      }
      const worst = Math.max(...samples.map((s) => Math.abs(s.e - s.p)));
      check(`prose (${name}): the cursor row stays near its height in the editor`, worst <= 0.2, `worst ${worst.toFixed(2)}`);
      // Kursor w dół: podgląd stoi albo jedzie w dół (scrollY rośnie), nigdy odwrotnie; w górę na odwrót
      const down = name === 'ArrowDown' || name === 'j';
      const backwards = samples.filter((s) => (down ? s.scrollDy < -2 : s.scrollDy > 2));
      check(`prose (${name}): the preview never scrolls against the cursor`, backwards.length === 0,
        backwards.map((s) => `line ${s.line} scrollY ${Math.round(s.scrollDy)}`).join(', '));
    }

    // Z powrotem na doc.md, dalsze sprawdzenia go oczekują
    await window.keyboard.press('Control+P');
    await window.waitForSelector('.quick-input-widget input');
    await window.keyboard.type('doc.md');
    await sleep(800);
    await window.keyboard.press('Enter');
    await frame.waitForFunction(() => document.querySelector('h1')?.textContent === 'Hello VS Code', null, { timeout: 15000 }).catch(() => {});
  }

  // Przeładowanie webview: iframe ładuje się od nowa bez tokenu, sesję trzyma tylko ciasteczko Partitioned
  await runCommand('Developer: Reload Webviews');
  await sleep(3000);
  frame = await previewFrame();
  await frame?.waitForFunction(() => !!document.querySelector('h1'), null, { timeout: 15000 }).catch(() => {});
  const afterReload = frame ? await frame.evaluate(() => document.body.innerText) : '(no frame)';
  check('session survives a webview reload (partitioned cookie works in VS Code)', afterReload.includes('Hello VS Code') && !afterReload.includes('access token'),
    afterReload.slice(0, 80).replace(/\n/g, ' | '));

  check('no frame-ancestors / CSP violations', !errors.some((e) => /frame-ancestors|Content Security Policy/i.test(e)),
    errors.filter((e) => /Security Policy|frame/i.test(e)).slice(0, 2).join(' | ').slice(0, 200));

  if (screenshot) {
    await window.screenshot({ path: screenshot });
  }

  await runCommand('MdLive: Stop Preview');
  await sleep(1500);
  check('Stop closes the preview', !window.frames().some((f) => f.url().startsWith('http://127.0.0.1')));
} catch (error) {
  check('no exceptions', false, String(error).slice(0, 300));
  // Przy błędzie: powiadomienia VS Code (np. błąd startu mdlive) i zrzut ekranu
  const window = await app.firstWindow();
  const toasts = await window.locator('.notifications-toasts').innerText().catch(() => '');
  if (toasts.trim()) {
    console.log('VS Code notifications: ' + toasts.replace(/\s+/g, ' ').slice(0, 400));
  }
  if (screenshot) {
    await window.screenshot({ path: screenshot }).catch(() => {});
  }
} finally {
  await app.close();
}

process.exit(results.every(Boolean) ? 0 : 1);
