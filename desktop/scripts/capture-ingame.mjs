// Used by capture.mjs --arena2: sign up a throwaway account on the fixture server, walk the
// character creation wizard with its first choices, and wait until the world is on screen.
const PASSWORD = 'velvet lantern dusk'; // fixture server only; its databases are deleted afterwards

const dataReady = (page) =>
  page.waitForFunction(() => document.querySelector('#data-drop')?.dataset.source === 'desktop', null, { timeout: 60000 });

async function walkWizard(page) {
  for (let i = 0; i < 400; i++) {
    const state = await page.evaluate(() => {
      const next = document.querySelector('.cc-next');
      if (!next) return 'gone';
      if (!next.disabled) {
        const begin = next.classList.contains('cc-begin');
        next.click();
        return begin ? 'begin' : 'next';
      }
      const body = document.querySelector('.cc-step-body');
      const input = body?.querySelector('input[type="text"], input:not([type])');
      if (input && input.value !== 'Desk Tester') return 'name';
      const open = (sel) => [...(body?.querySelectorAll(sel) ?? [])].find((b) => !b.disabled && b.getAttribute('aria-checked') !== 'true');
      const choice = open('button[aria-label^="Raise"]') ?? open('[role="radio"]') ?? open('[data-focus-key="bio-random"]') ?? open('button.cc-choice') ?? open('button:not([role="tab"])');
      if (!choice) return 'stuck';
      choice.click();
      return 'choice';
    });
    if (state === 'gone' || state === 'begin') return;
    if (state === 'name') await page.fill('.cc-step-body input', 'Desk Tester');
    if (state === 'stuck') throw new Error(`character wizard: no way forward on "${await page.textContent('.cc-wizard-head h2')}"`);
    await page.waitForTimeout(80);
  }
  throw new Error('character wizard did not finish');
}

/** From the game's start screen to a rendered first-person view. */
export async function enterWorld(page) {
  await dataReady(page);
  const status = await page.evaluate(async (password) => {
    const res = await fetch('/api/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: `Desk${Math.random().toString(36).slice(2, 8)}`, password }),
    });
    return res.status;
  }, PASSWORD);
  if (status !== 201) throw new Error(`fixture sign-up failed (HTTP ${status})`);
  await page.reload();
  await dataReady(page);
  await page.waitForFunction(() => !document.querySelector('#enter-btn')?.disabled, null, { timeout: 30000 });
  await page.click('#enter-btn');
  await page.waitForSelector('.cc-wizard', { timeout: 120000 });
  await walkWizard(page);
  await page.waitForFunction(() => document.body.dataset.screen === 'world' || document.body.dataset.screen === 'game', null, { timeout: 180000 });
  // The opening cinematic plays from the player's own files; skip it once it is on screen.
  await page.waitForTimeout(6000);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(12000); // let the first area and its textures stream in
  // The journal opens on arrival with the tutorial question: answer it and close the panel.
  await page.evaluate(() => [...document.querySelectorAll('button')].find((b) => b.offsetParent && b.textContent.trim() === 'No')?.click());
  await page.waitForTimeout(800);
  for (let i = 0; i < 3; i++) {
    const open = await page.evaluate(() => [...document.querySelectorAll('button')].some((b) => b.offsetParent && b.textContent.trim() === 'Close'));
    if (!open) break;
    await page.keyboard.press('Escape');
    await page.waitForTimeout(800);
  }
  // Turn away from the wall the character wakes up facing.
  await page.keyboard.down('KeyE');
  await page.waitForTimeout(700);
  await page.keyboard.up('KeyE');
  await page.waitForTimeout(3000);
}
