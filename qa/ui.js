// QA browser suite. Part 1: every page for every role at 1440 and 390 px, light
// and dark: no sideways scroll, nothing outside its card, no script errors, no
// failed API calls. Part 2: feature checks from the QA checklist.
// Usage: node ui.js <shots dir> <node_modules with puppeteer-core>  (normally via run_ui.py)
const path = require('path');
const fs = require('fs');
const puppeteer = require(path.join(process.argv[3], 'puppeteer-core'));
const out = process.argv[2];
const base = 'http://localhost:5173';
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const PW = 'LoadTest-Passw0rd';
fs.mkdirSync(out, { recursive: true });

const results = [];
const check = (name, ok, extra = '') => {
  results.push(!!ok);
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${ok || !extra ? '' : `  [${String(extra).slice(0, 300)}]`}`);
};

const ADMIN_TABS = ['Operations', 'Transactions', 'Reports', 'Deposits', 'Overview', 'Earnings bonus', 'Users', 'Rates', 'Plans', 'Stakes', 'Chat reports', 'Audit log'];
const PAGES = {
  public: ['/welcome', '/login', '/forgot-password'],
  member: ['/', '/deposit', '/staking', '/withdraw', '/team', '/team/add', '/chat', '/chat?with=lt2', '/chat?with=~trades', '/profile', '/summary', '/summary?view=matching'],
  admin: ['/', ...ADMIN_TABS.map((t) => `/admin?tab=${encodeURIComponent(t)}`), '/team/add'],
  superadmin: ['/admin?tab=Operations', '/admin?tab=Deposits', '/admin?tab=Users', '/chat'],
};
const WHO = { member: 'loadtest-3@example.com', admin: 'loadtest-2@example.com', superadmin: 'loadtest-1@example.com', waiting: 'loadtest-4@example.com' };
// The team tree is wide by design and scrolls inside its own box.
const SCROLL_OK = ['.table-wrap', '.chat-messages', '.chat-list', 'svg', '.sidebar', '.scrim', '.btree-wrap', '.tabs'];

async function layoutIssues(p) {
  return p.evaluate((skip) => {
    const issues = [];
    const vw = document.documentElement.clientWidth;
    if (document.documentElement.scrollWidth > vw + 1) issues.push(`page scrolls sideways (${document.documentElement.scrollWidth} > ${vw})`);
    for (const el of document.querySelectorAll('.content *, .lp *, .auth-page *')) {
      const r = el.getBoundingClientRect();
      if (!r.width || !r.height || el.closest(skip.join(','))) continue;
      const card = el.closest('.card');
      let bad = '';
      if (r.right > vw + 1) bad = `beyond the screen by ${Math.round(r.right - vw)}px`;
      else if (card && card !== el) {
        const c = card.getBoundingClientRect();
        if (r.right > c.right + 1 || r.left < c.left - 1) bad = `outside its card by ${Math.round(Math.max(r.right - c.right, c.left - r.left))}px`;
      }
      if (bad) issues.push(`${el.tagName.toLowerCase()}.${String(el.className).trim().split(/\s+/).join('.')} "${(el.textContent || '').trim().slice(0, 30)}" ${bad}`);
      if (issues.length > 5) break;
    }
    return issues;
  }, SCROLL_OK);
}

async function newSession(b, who, w, h, theme) {
  const ctx = await b.createBrowserContext();
  const p = await ctx.newPage();
  await p.setViewport({ width: w, height: h, isMobile: w < 600, hasTouch: w < 600 });
  p.qaErrors = [];
  p.on('pageerror', (e) => p.qaErrors.push('script error: ' + e.message));
  p.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) p.qaErrors.push('console: ' + m.text()); });
  p.on('response', (r) => {
    const u = r.url();
    if (!u.includes('/api/')) return;
    // 401 on the silent refresh at first load is expected when signed out.
    if (r.status() >= 500 || (r.status() >= 400 && !(r.status() === 401 && u.includes('/auth/refresh')) && !u.includes('/password/forgot'))) {
      p.qaErrors.push(`API ${r.status()} ${r.request().method()} ${u.replace(/^.*\/api/, '/api')}`);
    }
  });
  // Starting theme for a new browser profile only; a saved choice is kept on reload.
  await p.evaluateOnNewDocument((t) => { if (!localStorage.getItem('mad-theme')) localStorage.setItem('mad-theme', t); }, theme);
  if (who) {
    await p.goto(base + '/login', { waitUntil: 'networkidle0' });
    const inputs = await p.$$('form input');
    await inputs[0].type(WHO[who]);
    await inputs[1].type(PW);
    await p.click('form button.btn.primary');
    await wait(2500);
  }
  return { ctx, p };
}

const slug = (u) => (u === '/' ? 'home' : u.replace(/^\//, '').replace(/[^a-z0-9]+/gi, '-').replace(/-+$/, ''));

async function sweep(b) {
  let pages = 0;
  const problems = [];
  for (const theme of ['light', 'dark']) {
    for (const [w, h] of [[1440, 900], [390, 844]]) {
      for (const [who, list] of Object.entries(PAGES)) {
        const { ctx, p } = await newSession(b, who === 'public' ? null : who, w, h, theme);
        for (const u of list) {
          p.qaErrors.length = 0;
          await p.goto(base + u, { waitUntil: 'networkidle0' });
          await wait(900);
          const issues = [...(await layoutIssues(p)), ...p.qaErrors];
          pages += 1;
          if (theme === 'light' || w === 390) await p.screenshot({ path: path.join(out, `${who}-${slug(u)}-${w}-${theme}.png`), fullPage: true });
          if (issues.length) problems.push(`${who} ${u} ${w}px ${theme}: ${issues.join(' | ')}`);
        }
        await ctx.close();
      }
    }
  }
  check(`page sweep: ${pages} page views with no layout, script or API problems`, problems.length === 0, problems.join('\n      '));
  if (problems.length) problems.forEach((x) => console.log('      - ' + x));
}

async function features(b) {
  // Dark / light theme toggle and persistence
  let { ctx, p } = await newSession(b, 'member', 1440, 900, 'light');
  await p.click('.theme-toggle');
  await wait(300);
  const t1 = await p.evaluate(() => [document.documentElement.dataset.theme, localStorage.getItem('mad-theme')]);
  await p.reload({ waitUntil: 'networkidle0' });
  const t2 = await p.evaluate(() => document.documentElement.dataset.theme);
  check('theme: toggle switches to dark and saves it', t1[0] === 'dark' && t1[1] === 'dark', t1);
  check('theme: dark kept after reload', t2 === 'dark', t2);
  await wait(800);
  const toggles = await p.$$eval('.theme-toggle', (els) => els.map((e) => [e.className, e.offsetParent !== null]));
  await p.evaluate(() => [...document.querySelectorAll('.theme-toggle')].find((e) => e.offsetParent !== null).click());
  await wait(300);
  const t3 = await p.evaluate(() => [document.documentElement.dataset.theme, localStorage.getItem('mad-theme')]);
  await p.reload({ waitUntil: 'networkidle0' });
  const t4 = await p.evaluate(() => document.documentElement.dataset.theme || 'light');
  check('theme: back to light kept after reload', t3[1] === 'light' && t4 === 'light', JSON.stringify({ toggles, t3, t4 }));

  // SOL amounts: up to 4 decimals, trailing zeros dropped (exchange 1234.56 -> 1,234.56; earning 0.4 -> 0.4)
  await p.goto(base + '/', { waitUntil: 'networkidle0' });
  await wait(800);
  const cards = await p.$$eval('.bal-card', (els) => els.map((e) => e.querySelector('.big').textContent.replace(/\s+/g, ' ').trim()));
  check('amounts: Exchange 1234.56 shown as 1,234.56 SOL', /1,234\.56\s*SOL/.test(cards[0]), cards);
  check('amounts: Earning 0.4 shown as 0.4 SOL', /(^|[^\d.])0\.4\s*SOL/.test(cards[1]), cards);
  check('amounts: the SOL coin mark is shown, not the old X', await p.$$eval('.bal-card .xlogo circle', (c) => c.length >= 3));
  // The notice about the switch from BDX (this test database was converted by 036).
  const notice = await p.$eval('.coin-switch', (e) => e.innerText).catch(() => '');
  check('coin switch: Dashboard explains the switch to SOL with the rate', /now uses Solana \(SOL\)/.test(notice) && /1 BDX = [\d.]+ SOL/.test(notice), notice.slice(0, 200));
  await p.screenshot({ path: path.join(out, 'coin-switch-notice-1440.png') });
  const exactTitle = await p.$eval('.bal-card .coin-amt', (e) => e.getAttribute('title'));
  check('amounts: exact value on hover', /1,234\.56/.test(exactTitle || ''), exactTitle);

  // Business summary graph on the dashboard
  const lines = await p.$$eval('.business-card svg path', (ps) => ps.length);
  check('dashboard: business chart drawn', lines >= 2, lines);

  // Profile accuracy
  await p.goto(base + '/profile', { waitUntil: 'networkidle0' });
  await wait(800);
  const info = await p.$$eval('.info-item', (els) => Object.fromEntries(els.map((e) => [e.querySelector('dt')?.textContent.trim(), e.querySelector('dd')?.textContent.trim()])));
  check('profile: names, username, email shown', info['First name'] === 'Asha' && info['Last name'] === 'Rao' && info.Username === '@lt3' && (info.Email || '').startsWith('loadtest-3@example.com'), JSON.stringify(info));
  check('profile: Sponsor ID with name', (info['Sponsor ID'] || '').startsWith('@lt2'), info['Sponsor ID']);
  check('profile: placement shown', (info['Placed under'] || '').includes('@lt1') && (info['Placed under'] || '').includes('Left'), info['Placed under']);
  check('profile: phone shown with country code', (info['Mobile number'] || '').startsWith('+91'), info['Mobile number']);

  // View Summary
  await p.goto(base + '/', { waitUntil: 'networkidle0' });
  await p.click('.bal-card a[href="/summary?view=exchange"]');
  await wait(1200);
  const sumRows = await p.$$eval('.summary-table tbody tr', (r) => r.map((x) => x.textContent));
  check('summary: opened from the Exchange card on the Exchange tab', p.url().endsWith('/summary?view=exchange') && sumRows.length >= 1, [p.url(), sumRows.length]);
  check('summary: shows From / To', sumRows.some((t) => /From|To/.test(t)), sumRows.slice(0, 2));

  // Staking confirmation flow
  await p.goto(base + '/staking', { waitUntil: 'networkidle0' });
  await wait(1500);
  const stakeBtn = await p.$('.plan button.btn.primary.block:not([disabled])');
  check('staking: a package can be chosen', !!stakeBtn);
  if (stakeBtn) {
    await stakeBtn.click();
    await wait(1000);
    const before = await p.$eval('.confirm-card .row .btn.primary', (e) => e.disabled).catch(() => null);
    const confirmText = await p.$eval('.confirm-card', (e) => e.textContent).catch(() => '');
    check('staking: confirmation page shows the SOL quantity', /SOL/.test(confirmText) && /USDT|\$/.test(confirmText), confirmText.slice(0, 120));
    check('staking: confirm disabled until the box is ticked', before === true, before);
    await p.click('.confirm-agree input');
    await p.click('.confirm-card .row .btn.primary');
    await wait(2500);
    const done = await p.$eval('.confirm-card h1', (e) => e.textContent).catch(() => '');
    check('staking: request sent after confirming', /sent|submitted|request/i.test(done), done);
  }

  // Deposit: Tx ID validation
  await p.goto(base + '/deposit', { waitUntil: 'networkidle0' });
  await wait(1000);
  const depText = await p.$eval('body', (e) => e.textContent);
  check('deposit: central address and Transaction ID steps shown', /deposit address/i.test(depText) && /S7mu3hEPd8BryT8r8qGyrnoKAX9GwhcPGnxx2Nd1Qgp/.test(depText) && /Transaction ID/i.test(depText), depText.slice(0, 160));
  const depLabels = await p.$$eval('.deposit-form label', (ls) => ls.map((l) => l.innerText.split('\n')[0].trim()));
  check('deposit: no package choice, an Amount (SOL) field instead', !depLabels.some((l) => /package/i.test(l)) && depLabels.includes('Amount (SOL)') && !(await p.$('.deposit-form select')), depLabels.join('|'));
  await p.type('.deposit-form input[inputmode=decimal]', '250');
  await wait(300);
  check('deposit: USDT estimate shown for the SOL amount', /≈ \$[\d,.]+ at the live KuCoin rate/.test(await p.$eval('.deposit-form', (e) => e.innerText)));
  await p.screenshot({ path: path.join(out, 'deposit-amount-1440.png') });
  const supTab = await p.$$('.method-tabs .tab');
  if (supTab.length > 1) { await supTab[1].click(); await wait(400); }
  check('deposit: "Request from my supervisor" names the supervisor', /supervisor\s*@lt1/i.test(await p.$eval('body', (e) => e.textContent)));

  // Chat: send a message
  await p.goto(base + '/chat?with=lt2', { waitUntil: 'networkidle0' });
  await wait(1200);
  const box = await p.$('textarea, .chat-compose input');
  if (box) {
    await box.type('QA hello from the browser');
    await p.keyboard.press('Enter');
    await wait(1500);
  }
  const chatText = await p.$eval('body', (e) => e.textContent);
  check('chat: message sent and shown', chatText.includes('QA hello from the browser'), !!box);
  check('chat: announcements visible', /Announcements/i.test(chatText));

  // Access control in the browser
  await p.goto(base + '/admin', { waitUntil: 'networkidle0' });
  await wait(800);
  check('access: member sent away from /admin', !p.url().includes('/admin'), p.url());
  await p.goto(base + '/team/add', { waitUntil: 'networkidle0' });
  await wait(800);
  check('add user: a member can open it, from the menu', p.url().endsWith('/team/add') && await p.$$eval('.side-nav a.active', (a) => a.length === 1 && a[0].textContent === 'Add user'), p.url());
  const fill = async (label, v) => {
    const h = await p.evaluateHandle((l) => [...document.querySelectorAll('.add-user label')].find((x) => x.textContent.trim().startsWith(l))?.querySelector('input'), label);
    await h.click();
    await h.type(v);
  };
  await clickText(p, '.side-option', /Left/);
  await fill('First name', 'Uma');
  await fill('Last name', 'Added');
  await fill('Username', 'uma_added');
  await fill('Email ID', 'loadtest-88@example.com');
  check('add user: no password is asked for', !(await p.$('.add-user input[type=password]')));
  await p.$eval('.add-user input[type=date]', (e) => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(e, '1993-04-12');
    e.dispatchEvent(new Event('input', { bubbles: true }));
  });
  const tel = await p.$('.add-user input[type=tel]');
  await tel.click();
  await tel.type('9812345670');
  await p.click('.add-user .checkbox input');
  await wait(600);
  await p.screenshot({ path: path.join(out, 'member-add-user.png'), fullPage: true });
  await clickText(p, '.add-user button', /^Create user$/);
  await wait(2000);
  const added = await p.evaluate(() => document.body.innerText);
  check('add user: a member creates an account in their own team', /User created/i.test(added) && added.includes('@uma_added') && added.includes('arrive, ask an admin to send a new link.') && /choose their own password/.test(added) && !/Admin → Users/.test(added), added.slice(0, 500));
  await p.screenshot({ path: path.join(out, 'member-user-created.png'), fullPage: true });
  await p.goto(base + '/team', { waitUntil: 'networkidle0' });
  await wait(900);
  check('add user: Team shows the new member and the Add user button', await p.evaluate(() => document.body.innerText.includes('uma_added') && [...document.querySelectorAll('a.btn')].some((a) => /Add user/.test(a.textContent))));
  await ctx.close();

  // Admin: Add user has Sponsor ID prefilled; admin can't edit deposit settings
  ({ ctx, p } = await newSession(b, 'admin', 1440, 900, 'light'));
  await p.goto(base + '/team/add', { waitUntil: 'networkidle0' });
  await wait(1200);
  const sp = await p.$eval('input[title^="The username of the member"]', (e) => e.value).catch(() => null);
  check('sponsor: Add user Sponsor ID prefilled with the admin', sp === 'lt2', sp);
  await p.goto(base + '/admin?tab=Operations', { waitUntil: 'networkidle0' });
  await wait(1200);
  const adminBtns = await p.$$eval('button', (bs) => bs.map((x) => x.textContent.trim()));
  check('access: admin sees deposits but has no Deposit settings (central address)', !adminBtns.includes('Deposit settings'), adminBtns.join('|').slice(0, 200));
  await ctx.close();

  ({ ctx, p } = await newSession(b, 'superadmin', 1440, 900, 'light'));
  await p.goto(base + '/chat', { waitUntil: 'networkidle0' });
  await wait(1200);
  const saChat = await p.$eval('body', (e) => e.textContent);
  await p.goto(base + '/admin?tab=Operations', { waitUntil: 'networkidle0' });
  await wait(1200);
  const saBtns = await p.$$eval('button', (bs) => bs.map((x) => x.textContent.trim()));
  check('access: Super Admin has Deposit settings', saBtns.includes('Deposit settings'), saBtns.join('|').slice(0, 200));
  check('chat: Super Admin can post announcements', /Post|announcement/i.test(saChat));
  await ctx.close();

  // Public: landing (without the Nexus link, which is on the Dashboard), sign-in call to action, forgot password
  ({ ctx, p } = await newSession(b, null, 1440, 900, 'light'));
  await p.goto(base + '/welcome', { waitUntil: 'networkidle0' });
  await wait(800);
  check('nexus: not on the Welcome page', !/nexus/i.test(await p.$eval('#root', (e) => e.innerHTML)));
  const home = await newSession(b, 'member', 1440, 900, 'light');
  await home.p.goto(base + '/', { waitUntil: 'networkidle0' });
  await wait(500);
  const nexus = await home.p.$$eval('a[href^="https://www.nexus.vin"]', (as) => as.map((a) => [a.target, a.rel]));
  await home.ctx.close();
  check('nexus: the Dashboard links to it, safely in a new tab', nexus.length === 1 && nexus.every(([t, r]) => t === '_blank' && /noopener/.test(r) && /noreferrer/.test(r)), JSON.stringify(nexus));
  const lp = await p.$eval('body', (e) => e.textContent);
  check('landing: "Sign in & enjoy benefits" is explicit', /Sign in & enjoy benefits/.test(lp));
  check('landing: plans and bonuses listed', /Plan A/.test(lp) && /referral bonus/i.test(lp) && /matching bonus/i.test(lp));
  await p.goto(base + '/login', { waitUntil: 'networkidle0' });
  await p.click('.forgot-link a');
  await wait(800);
  check('forgot: link from Login opens the page', p.url().endsWith('/forgot-password'), p.url());
  await p.type('input[type=email]', 'loadtest-3@example.com');
  await p.click('form button.btn.primary');
  await wait(1200);
  const fp = await p.$eval('body', (e) => e.textContent);
  check('forgot: asking for a code shows a clear message', /we've sent it a 6-digit code|contact your admin/i.test(fp), fp.slice(0, 200));
  await p.goto(base + '/login', { waitUntil: 'networkidle0' });
  const ins = await p.$$('form input');
  await ins[0].type('loadtest-3@example.com');
  await ins[1].type('wrong-password-1');
  await p.click('form button.btn.primary');
  await wait(1200);
  const err = await p.$eval('.alert.error', (e) => e.textContent).catch(() => '');
  check('login: wrong password shows an error and stays on Login', err && p.url().includes('/login'), err);
  await ctx.close();

  // Email activation: lt1 adds a member; the member can't sign in until they open the emailed link.
  const apiCall = async (apiPath, token, body) => {
    const r = await fetch(base + '/api' + apiPath, {
      method: body ? 'POST' : 'GET',
      headers: { 'Content-Type': 'application/json', Origin: base, ...(token ? { Authorization: 'Bearer ' + token } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    return [r.status, await r.json().catch(() => ({}))];
  };
  const [, adm] = await apiCall('/auth/login', null, { login: 'loadtest-1@example.com', password: 'LoadTest-Passw0rd' });
  const [, plc] = await apiCall('/me/placement?side=L', adm.access_token);
  const actEmail = 'loadtest-81@example.com';
  const actBefore = mailCount(actEmail);
  const [actS] = await apiCall('/me/downline', adm.access_token, {
    username: 'uiactive1', first_name: 'Meera', last_name: 'Iyer', email: actEmail, password: 'Welcome-pass-2026',
    confirm_password: 'Welcome-pass-2026', date_of_birth: '1994-06-01', phone: '+919000081001', side: 'L',
    confirm_placement: true, expected_parent_id: plc.parent_id,
  });
  check('activation: admin adds a member (201)', actS === 201, actS);
  ({ ctx, p } = await newSession(b, null, 1440, 900, 'light'));
  await p.goto(base + '/login', { waitUntil: 'networkidle0' });
  check('activation: the sign-in page has no activation link request', /Forgot password\?/.test(await bodyText(p)) && !/New member|activation link/i.test(await bodyText(p)));
  await p.goto(base + '/activate', { waitUntil: 'networkidle0' });
  await wait(600);
  let ai = await p.$$('form input');
  await ai[0].type('uiactive1');
  check('activation: a new link can be requested by username', await clickText(p, '.activate-card button', /Send a new activation link/));
  await wait(1000);
  let at = await bodyText(p);
  check('activation: resend shows the generic confirmation', /If that account is waiting for activation/.test(at), at.slice(0, 300));
  await p.screenshot({ path: path.join(out, 'activation-1-login-1440.png') });
  let actMail = null;
  for (let i = 0; i < 40 && !actMail; i++) {
    const txt = fs.existsSync(process.env.QA_MAILBOX) ? fs.readFileSync(process.env.QA_MAILBOX, 'utf8') : '';
    const msgs = txt.split('=== MESSAGE to ').slice(1).filter((m) => m.startsWith('<' + actEmail + '>'));
    if (msgs.length > actBefore) actMail = msgs[msgs.length - 1];
    else await wait(250);
  }
  const actLink = actMail && (actMail.match(/http:\/\/localhost:5173\/activate\?token=[A-Za-z0-9_-]+/) || [])[0];
  check('activation: email with the activation link arrived', Boolean(actLink), (actMail || '').slice(0, 200));
  await p.goto(base + '/activate?token=not-a-real-token-1234567890', { waitUntil: 'networkidle0' });
  await wait(800);
  at = await bodyText(p);
  check('activation: a bad link shows "not valid" with a way back to sign in', /Activation link not valid/.test(at) && /Go to sign in/.test(at), at.slice(0, 200));
  if (actLink) {
    await p.goto(actLink, { waitUntil: 'networkidle0' });
    await wait(1000);
    at = await bodyText(p);
    check('activation: the link asks for a password first', /Choose your password/.test(at) && /uiactive1/.test(at), at.slice(0, 200));
    for (const w of [390, 1440]) {
      await p.setViewport({ width: w, height: 900 });
      await wait(300);
      const issues = await layoutIssues(p);
      check(`activation: password page fits at ${w}px`, !issues.length, issues.join('; '));
      await p.screenshot({ path: path.join(out, `activation-password-${w}.png`), fullPage: true });
    }
    ai = await p.$$('.activate-card input:not([hidden])');
    await ai[0].type('My-own-secret-77');
    await ai[1].type('My-own-secret-78');
    await clickText(p, '.activate-card button', /^Activate my account$/);
    await wait(400);
    check('activation: mismatched passwords are caught', /Passwords do not match/.test(await bodyText(p)));
    await ai[1].click({ clickCount: 3 });
    await ai[1].type('My-own-secret-77');
    await clickText(p, '.activate-card button', /^Activate my account$/);
    await wait(1200);
    at = await bodyText(p);
    check('activation: choosing a password activates the account', /Account activated/.test(at) && /uiactive1/.test(at), at.slice(0, 200));
    await p.screenshot({ path: path.join(out, 'activation-2-done-1440.png') });
    await clickText(p, '.activate-card a', /Sign in/);
    await wait(800);
    ai = await p.$$('form input');
    await ai[0].type('uiactive1');
    await ai[1].type('My-own-secret-77');
    await p.click('form button.btn.primary');
    await wait(2000);
    check('activation: member signs in after activating', !p.url().includes('/login'), p.url());
  }
  await ctx.close();
}

// The newest 6-digit code emailed to addr (fake mailbox from run_ui.py).
async function mailedCode(addr, before) {
  const box = process.env.QA_MAILBOX;
  for (let i = 0; i < 40; i++) {
    const txt = box && fs.existsSync(box) ? fs.readFileSync(box, 'utf8') : '';
    const msgs = txt.split('=== MESSAGE to ').slice(1).filter((m) => m.startsWith(`<${addr}>`));
    if (msgs.length > before) return msgs[msgs.length - 1].match(/^\s+(\d{6})\s*$/m)?.[1];
    await wait(250);
  }
  return null;
}
const mailCount = (addr) => {
  const box = process.env.QA_MAILBOX;
  const txt = box && fs.existsSync(box) ? fs.readFileSync(box, 'utf8') : '';
  return txt.split('=== MESSAGE to ').slice(1).filter((m) => m.startsWith(`<${addr}>`)).length;
};
const bodyText = (p) => p.$eval('body', (e) => e.textContent.replace(/\s+/g, ' '));
const clickText = (p, sel, re) => p.evaluate((s, src) => {
  const el = [...document.querySelectorAll(s)].find((e) => new RegExp(src).test(e.textContent) && e.offsetParent !== null);
  if (el) el.click();
  return Boolean(el);
}, sel, re.source);

// Coin Transfer (Requirement 15): Asha (lt3) sends 10 SOL to lt4 from the
// Exchange Balance card: set a transaction password, pick the member, emailed
// code, review, confirm. Then Profile shows the transaction password as set.
async function transfer(b) {
  const email = WHO.member;
  const { ctx, p } = await newSession(b, 'member', 1440, 900, 'light');
  await p.goto(base + '/', { waitUntil: 'networkidle0' });
  await wait(600);
  const hasBtn = await p.$$eval('.bal-card', (els) => [...els[0].querySelectorAll('button')].some((x) => /Transfer/.test(x.textContent)));
  check('transfer: Transfer button on the Exchange Balance card', hasBtn);
  const allHave = await p.$$eval('.bal-card', (els) => els.map((e) => [...e.querySelectorAll('button')].some((x) => /^Transfer$/.test(x.textContent))));
  check('transfer: Transfer button on all three balance cards', allHave.length === 3 && allHave.every(Boolean), allHave);
  await p.click('.bal-card button[aria-label="Transfer from Earning Balance"]');
  await wait(600);
  const fromLine = await p.$eval('.transfer-modal .transfer-from', (e) => e.textContent).catch(() => '');
  check('transfer: opened from Earning, the pop-up says Earning to Earning', /From your Earning Balance to the member.s Earning Balance/.test(fromLine), fromLine);
  await p.keyboard.press('Escape');
  await wait(400);
  await clickText(p, '.bal-card button', /^Transfer$/);
  await wait(800);
  let t = await bodyText(p);
  check('transfer: pop-up asks to set a transaction password first', /set a transaction password/i.test(t) && await p.$('.transfer-modal'), t.slice(0, 200));
  await p.screenshot({ path: path.join(out, 'transfer-1-set-password-1440.png') });
  check('transfer: setting it does not ask for the login password', !(await p.$$eval('.transfer-modal label', (ls) => ls.map((l) => l.innerText).join('|'))).match(/login password/i));
  const pw = await p.$$('.transfer-modal input[type=password]');
  check('transfer: set form has just the new + confirm fields', pw.length === 2, pw.length);
  await pw[0].type('Asha-txn-77');
  await pw[1].type('Asha-txn-77');
  await clickText(p, '.transfer-modal button', /Set transaction password/);
  await wait(1200);
  t = await bodyText(p);
  check('transfer: after setting it, the transfer form shows', /No\. of coins/.test(t) && /User to transfer/.test(t) && /OTP/.test(t), t.slice(0, 200));

  await p.type('.transfer-modal input[inputmode=decimal]', '10');
  await p.type('.recipient-picker input', 'lt');
  await wait(900);
  const sugg = await p.$$eval('.suggest-list li[role=option]', (els) => els.map((e) => e.textContent));
  check('transfer: typing shows matching members', sugg.some((s) => /@lt4/.test(s)) && !sugg.some((s) => /@lt3\b/.test(s)), sugg);
  await p.screenshot({ path: path.join(out, 'transfer-2-suggest-1440.png') });
  await p.evaluate(() => [...document.querySelectorAll('.suggest-list li[role=option]')].find((e) => /@lt4/.test(e.textContent))
    .dispatchEvent(new MouseEvent('mousedown', { bubbles: true })));
  await wait(300);
  const picked = await p.$eval('.recipient-picked', (e) => e.textContent).catch(() => '');
  check('transfer: picked member shown with name and username', /@lt4/.test(picked), picked);
  await p.type('.transfer-modal input[type=password]', 'Asha-txn-77');
  const before = mailCount(email);
  await clickText(p, '.transfer-modal button', /Email me a code/);
  const code = await mailedCode(email, before);
  await wait(400);
  t = await bodyText(p);
  check('transfer: code emailed and the pop-up says where', code && /Code sent to lo\*\*\*@example\.com/.test(t), code + ' ' + t.slice(0, 200));
  await p.type('.transfer-modal input[autocomplete=one-time-code]', code || '');
  await p.screenshot({ path: path.join(out, 'transfer-3-form-1440.png') });
  await clickText(p, '.transfer-modal button', /Review transfer/);
  await wait(500);
  t = await p.$eval('.transfer-modal', (e) => e.textContent.replace(/\s+/g, ' '));
  // Balance after = balance now - 10 (earlier checks staked some coins, so read "now" from the page).
  const num = (re) => Number((t.match(re) || [, 'NaN'])[1].replace(/,/g, ''));
  const now = num(/Balance now([\d,.]+) SOL/);
  const after = num(/Balance after([\d,.]+) SOL/);
  check('transfer: review shows member, amount and balance after', /Review transfer/.test(t) && /@lt4/.test(t) && /Amount10SOL/.test(t)
    && Math.abs(now - 10 - after) < 1e-8 && /can't be undone/.test(t), t.slice(0, 300));
  await p.screenshot({ path: path.join(out, 'transfer-4-review-1440.png') });
  await clickText(p, '.transfer-modal button', /Confirm & send/);
  await wait(1500);
  t = await p.$eval('.transfer-modal', (e) => e.textContent.replace(/\s+/g, ' ')).catch(() => '');
  check('transfer: success message after confirming', /Sent/.test(t) && /@lt4/.test(t), t.slice(0, 200));
  await p.screenshot({ path: path.join(out, 'transfer-5-done-1440.png') });
  await clickText(p, '.transfer-modal button', /^Done$/);
  await wait(800);
  const card = await p.$eval('.bal-card .big', (e) => e.textContent.replace(/\s+/g, ' '));
  check('transfer: Exchange Balance card updated to the balance after', Math.abs(Number(card.replace(/[^\d.]/g, '')) - Number(after)) < 0.0001, `${card} vs ${after}`);
  // Earning coins: only the member's own team is offered. Asha has nobody below her.
  await p.click('.bal-card button[aria-label="Transfer from Earning Balance"]');
  await wait(800);
  await p.type('.recipient-picker input', 'lt');
  await wait(900);
  const team = await p.$eval('.recipient-picker', (e) => e.textContent);
  check('transfer: from Earning, members outside the team are not offered', /only be sent to your own team/.test(team) && /No member of your team matches/.test(team) && !/@lt/.test(team), team);
  await p.screenshot({ path: path.join(out, 'transfer-7-earning-team-1440.png') });
  await p.keyboard.press('Escape');
  await p.keyboard.press('Escape');
  await wait(300);
  check('transfer: no script or API errors', p.qaErrors.length === 0, p.qaErrors.join(' | '));

  await p.goto(base + '/summary?view=exchange', { waitUntil: 'networkidle0' });
  await wait(600);
  t = await bodyText(p);
  check('transfer: View Summary shows the transfer to @lt4', /Coins sent to a member/.test(t) && /@lt4/.test(t), t.slice(0, 300));
  await p.goto(base + '/profile', { waitUntil: 'networkidle0' });
  await wait(600);
  const tp = await p.$eval('#transaction-password', (e) => e.textContent.replace(/\s+/g, ' ')).catch(() => '');
  check('transfer: Profile has the Transaction password section, marked Set', /Transaction password/.test(tp) && (await p.$eval('#transaction-password .badge', (e) => e.textContent).catch(() => '')) === 'Set' && /Forgot it\?/.test(tp), tp.slice(0, 200));
  await p.screenshot({ path: path.join(out, 'transfer-6-profile-1440.png'), fullPage: true });
  await ctx.close();

  // Phone, dark: the pop-up fits.
  const m = await newSession(b, 'member', 390, 844, 'dark');
  await m.p.goto(base + '/', { waitUntil: 'networkidle0' });
  await wait(600);
  await clickText(m.p, '.bal-card button', /^Transfer$/);
  await wait(900);
  const fits = await m.p.$eval('.transfer-modal', (e) => e.getBoundingClientRect().right <= window.innerWidth + 1 && document.documentElement.scrollWidth <= window.innerWidth + 1);
  check('transfer: pop-up fits a 390 px phone', fits);
  await m.p.screenshot({ path: path.join(out, 'transfer-phone-390-dark.png') });
  await m.ctx.close();
}

// Help assistant: the round button opens a chat; replies render safe app links only.
async function logoutButton(b) {
  for (const [w, h, theme] of [[1440, 900, 'light'], [390, 844, 'dark']]) {
    const { ctx, p } = await newSession(b, 'member', w, h, theme);
    await p.goto(base + '/', { waitUntil: 'networkidle0' });
    await wait(500);
    const pos = await p.evaluate(() => {
      const btn = [...document.querySelectorAll('.logout-btn')].find((e) => e.offsetParent);
      if (!btn) return null;
      const r = btn.getBoundingClientRect();
      return { right: window.innerWidth - r.right, top: r.top, text: btn.textContent.trim(), count: document.querySelectorAll('.sidebar .logout-btn, .sidebar [aria-label="Log out"]').length };
    });
    check(`logout: "Log out" button visible top-right at ${w}px`, pos && pos.text === 'Log out' && pos.right < 40 && pos.top < 70, pos);
    check(`logout: no second Log out in the sidebar at ${w}px`, pos && pos.count === 0, pos);
    await p.screenshot({ path: path.join(out, `logout-${w}-${theme}.png`) });
    await p.evaluate(() => [...document.querySelectorAll('.logout-btn')].find((e) => e.offsetParent).click());
    await wait(1500);
    check(`logout: clicking it signs out to the login page at ${w}px`, p.url().endsWith('/login'), p.url());
    await ctx.close();
  }
}

async function assistant(b) {
  const { ctx, p } = await newSession(b, 'member', 1440, 900, 'light');
  await p.goto(base + '/', { waitUntil: 'networkidle0' });
  await wait(600);
  const fab = await p.$('.help-fab');
  check('assistant: round help button in the bottom-right corner', fab && await p.$eval('.help-fab', (e) => {
    const r = e.getBoundingClientRect();
    return window.innerWidth - r.right < 40 && window.innerHeight - r.bottom < 40;
  }));
  await p.click('.help-fab');
  await wait(400);

  // The help guide (no AI) opens first.
  const guide = await p.evaluate(() => ({
    cats: [...document.querySelectorAll('.help-guide .help-cat')].map((e) => e.textContent),
    topics: document.querySelectorAll('.help-guide .help-topic').length,
    focused: document.activeElement?.getAttribute('aria-label'),
  }));
  check('guide: opens with "On this page" first, then categories', guide.cats[0] === 'On this page' && guide.cats.includes('Deposit') && guide.cats.includes('Transfer'), guide.cats);
  check('guide: lists 25+ questions; members see no admin topics', guide.topics >= 25 && !guide.cats.includes('Admin'), guide);
  check('guide: search box has focus', guide.focused === 'Search help', guide.focused);
  await p.screenshot({ path: path.join(out, 'guide-1-open-1440.png') });
  await p.type('.help-search input', 'otp not received');
  await wait(200);
  const hits = await p.$$eval('.help-guide .help-topic', (es) => es.map((e) => e.textContent));
  check('guide: search "otp not received" finds the code-email answer first', hits[0] === "I didn't get the code email", hits);
  await p.click('.help-guide .help-topic');
  await wait(200);
  const art = await p.$eval('.help-article', (e) => ({ text: e.innerText, html: e.innerHTML })).catch(() => ({ text: '', html: '' }));
  check('guide: answer opens with its steps and a Profile link', /Spam/.test(art.text) && /<ul>/.test(art.html) && /href="\/profile"/.test(art.html), art.text.slice(0, 120));
  check('guide: answer offers "Message an admin in Chat"', /href="\/chat"/.test(art.html));
  await p.screenshot({ path: path.join(out, 'guide-2-answer-1440.png') });
  await p.click('.help-back');
  await wait(150);
  check('guide: Back returns to the results', (await p.$$('.help-guide .help-topic')).length >= 1 && !(await p.$('.help-article')));
  await p.$eval('.help-search input', (e) => { e.select(); });
  await p.type('.help-search input', 'xyzzy');
  await wait(150);
  check('guide: no-match search says so and points to Chat', await p.$eval('.help-empty', (e) => /No answers found/.test(e.innerText) && !!e.querySelector('a[href="/chat"]')).catch(() => false));
  await p.$eval('.help-search input', (e) => { e.select(); });
  await p.type('.help-search input', 'deposit');
  await wait(150);
  await p.click('.help-guide .help-topic');
  await wait(150);
  await p.click('.help-answer a[href="/deposit"]');
  await wait(800);
  check('guide: a link in an answer opens the page and the panel stays open', p.url().endsWith('/deposit') && await p.$('.help-panel'), p.url());
  await p.$eval('.help-search input', (e) => { e.select(); });
  await p.keyboard.press('Backspace');
  await wait(150);
  check('guide: "On this page" follows the page (Deposit)', await p.$eval('.help-guide .help-topic', (e) => e.textContent) === 'How do I deposit SOL from an exchange?');

  // The AI chat is offered only because the test server has a (fake) Claude key.
  check('guide: "Ask the AI assistant" offered when AI is switched on', !!(await p.$('.help-ai-offer button')));
  await p.click('.help-ai-offer button');
  await wait(300);
  check('assistant: opens a panel with suggestions', await p.$('.help-panel') && (await p.$$('.help-suggest .chip-btn')).length === 4);
  await p.screenshot({ path: path.join(out, 'assistant-1-open-1440.png') });
  await p.click('.help-suggest .chip-btn');
  await p.waitForSelector('.help-msg.assistant:not(.typing)', { timeout: 15000 }).catch(() => {});
  await wait(300);
  const reply = await p.$eval('.help-msg.assistant:not(.typing)', (e) => ({ html: e.innerHTML, text: e.innerText })).catch(() => ({ html: '', text: '' }));
  check('assistant: question and reply shown', (await p.$('.help-msg.user')) && /To deposit/.test(reply.text), reply.text.slice(0, 120));
  check('assistant: app link rendered as a link', /<a [^>]*href="\/deposit"/.test(reply.html), reply.html.slice(0, 200));
  check('assistant: outside links are not clickable', !/evil\.example/.test(reply.html), reply.html.slice(0, 300));
  check('assistant: lists and bold rendered', /<ul>/.test(reply.html) && /<strong>SOL<\/strong>/.test(reply.html));
  await p.screenshot({ path: path.join(out, 'assistant-2-reply-1440.png') });
  await p.click('.help-msg.assistant a[href="/deposit"]');
  await wait(800);
  check('assistant: a link opens the page and the chat stays open', p.url().endsWith('/deposit') && await p.$('.help-panel') && await p.$('.help-msg.user'), p.url());
  await p.click('.help-list > .help-back');
  await wait(200);
  check('assistant: "Help guide" goes back to the questions', !!(await p.$('.help-search input')));
  await p.keyboard.press('Escape');
  await wait(300);
  check('assistant: Escape closes it', !(await p.$('.help-panel')));
  check('assistant: no script or API errors', p.qaErrors.length === 0, p.qaErrors.join(' | '));
  await p.goto(base + '/chat?with=lt2', { waitUntil: 'networkidle0' });
  await wait(900);
  check('assistant: on Chat (desktop) the button does not cover the message box', await p.evaluate(() => {
    const f = document.querySelector('.help-fab')?.getBoundingClientRect();
    const boxes = [...document.querySelectorAll('form.composer, form.composer *')].map((e) => e.getBoundingClientRect()).filter((r) => r.width && r.height);
    return f && boxes.length > 0 && boxes.every((r) => f.bottom <= r.top || f.top >= r.bottom || f.right <= r.left || f.left >= r.right);
  }));
  await p.screenshot({ path: path.join(out, 'assistant-chat-1440.png') });
  await ctx.close();

  // Admins also get the admin topics.
  // This browser also plays a server with no Claude key (as live is now): the guide still works, no AI offer.
  const a = await newSession(b, 'admin', 1440, 900, 'light');
  await a.p.setRequestInterception(true);
  a.p.on('request', (r) => (r.url().endsWith('/api/assistant') && r.method() === 'GET'
    ? r.respond({ status: 200, contentType: 'application/json', body: '{"enabled":false}' })
    : r.continue()));
  await a.p.goto(base + '/admin?tab=Deposits', { waitUntil: 'networkidle0' });
  await wait(500);
  await a.p.click('.help-fab');
  await wait(300);
  const acats = await a.p.$$eval('.help-guide .help-cat', (es) => es.map((e) => e.textContent));
  const afirst = await a.p.$eval('.help-guide .help-topic', (e) => e.textContent).catch(() => '');
  check('guide: admins see the Admin topics, first on admin pages', acats.includes('Admin') && afirst === 'How do I approve a deposit?', { acats, afirst });
  check('guide: with AI switched off the guide works and no AI offer is shown', acats.length > 3 && !(await a.p.$('.help-ai-offer')));
  await a.ctx.close();

  // Phone, dark: the panel fits; on Chat the button stays clear of the send box.
  const m = await newSession(b, 'member', 390, 844, 'dark');
  await m.p.goto(base + '/chat?with=lt2', { waitUntil: 'networkidle0' });
  await wait(900);
  const clear = await m.p.evaluate(() => {
    const f = document.querySelector('.help-fab')?.getBoundingClientRect();
    const boxes = [...document.querySelectorAll('form.composer, form.composer *')].map((e) => e.getBoundingClientRect()).filter((r) => r.width && r.height);
    return f && boxes.length > 0 && boxes.every((r) => f.bottom <= r.top || f.top >= r.bottom || f.right <= r.left || f.left >= r.right);
  });
  check('assistant: on Chat the button does not cover the message box', clear);
  await m.p.screenshot({ path: path.join(out, 'assistant-chat-390-dark.png') });
  await m.p.click('.help-fab');
  await wait(500);
  const fits = await m.p.$eval('.help-panel', (e) => { const r = e.getBoundingClientRect(); return r.left >= -1 && r.right <= window.innerWidth + 1 && r.top >= 0; }).catch(() => false);
  check('assistant: panel fits a 390 px phone', fits);
  await m.p.type('.help-search input', 'transfer');
  await wait(150);
  await m.p.click('.help-guide .help-topic');
  await wait(200);
  await m.p.screenshot({ path: path.join(out, 'guide-phone-390-dark.png') });
  await m.ctx.close();
}

// Every password field has an eye button that shows and hides the text, keeping
// what was typed. Runs after transfer(), which sets Asha's transaction password.
async function passwordEye(b) {
  const checkEyes = async (p, name, scope, want) => {
    const sel = `${scope} .password-input`;
    const plain = await p.$$eval('input[type=password]', (els) => els.filter((e) => !e.closest('.password-input')).length);
    const fields = await p.$$(sel);
    const bad = [];
    for (const [i, f] of fields.entries()) {
      const input = await f.$('input');
      const eye = await f.$('button');
      const state = async () => [await input.evaluate((e) => `${e.type}:${e.value}`), await eye.evaluate((e) => e.getAttribute('aria-label'))].join(' ');
      await input.type('Eye-test-1');
      const seen = [await state()];
      await eye.click();
      seen.push(await state());
      await input.type('x'); // the cursor is still in the field
      await eye.click();
      seen.push(await state());
      if (seen.join('|') !== 'password:Eye-test-1 Show password|text:Eye-test-1 Hide password|password:Eye-test-1x Show password') bad.push(`${i}: ${seen.join('|')}`);
    }
    check(`password eye: ${name}`, fields.length === want && !plain && !bad.length, `${fields.length} fields, ${plain} without an eye; ${bad.join('; ')}`);
  };
  let { ctx, p } = await newSession(b, null, 390, 844, 'light');
  await p.goto(base + '/login', { waitUntil: 'networkidle0' });
  await checkEyes(p, 'Login', 'form', 1);
  await p.click('.password-input button');
  await p.screenshot({ path: path.join(out, 'password-eye-login-390.png') });
  await p.goto(base + '/forgot-password', { waitUntil: 'networkidle0' });
  await p.type('input[type=email]', 'loadtest-4@example.com');
  await p.click('form button.btn.primary');
  await p.waitForSelector('.password-input', { timeout: 8000 }).catch(() => {});
  await checkEyes(p, 'Forgot password', 'form', 2);
  await ctx.close();
  ({ ctx, p } = await newSession(b, 'member', 1440, 900, 'dark'));
  await p.goto(base + '/profile', { waitUntil: 'networkidle0' });
  await wait(600);
  await checkEyes(p, 'Profile (login + transaction password)', '.page', 6);
  await p.goto(base + '/', { waitUntil: 'networkidle0' });
  await wait(600);
  await clickText(p, '.bal-card button', /^Transfer$/);
  await p.waitForSelector('.transfer-modal .password-input', { timeout: 8000 }).catch(() => {});
  await checkEyes(p, 'Coin Transfer', '.transfer-modal', 1);
  await ctx.close();
  ({ ctx, p } = await newSession(b, 'admin', 1440, 900, 'light'));
  await p.goto(base + '/team/add', { waitUntil: 'networkidle0' });
  await wait(600);
  await ctx.close();
}

// Awaiting approval: lt4 places stakes, lt2 (admin) approves and rejects them;
// the count and the list follow the number actually waiting.
// Live approvals badge: requests arrive and are decided while the admin's page
// stays open; the numbers change without reloading.
async function approvals(b) {
  const call = async (apiPath, token, body) => {
    const r = await fetch(base + '/api' + apiPath, {
      method: body ? 'POST' : 'GET',
      headers: { 'Content-Type': 'application/json', Origin: base, ...(token ? { Authorization: 'Bearer ' + token } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    return r.json().catch(() => ({}));
  };
  const token = async (n) => (await call('/auth/login', null, { login: `loadtest-${n}@example.com`, password: PW })).access_token;
  const [admin, member] = [await token(2), await token(4)];
  const me = await call('/me', member);
  await call(`/admin/users/${me.id}/balance`, admin, { amount: '1000', direction: 'credit', note: 'QA approvals badge' });
  const plan = (await call('/plans', member)).find((x) => x.name === 'Plan A');
  const stake = () => call('/stakes', member, { plan_id: plan.id, amount: '10' });
  const start = (await call('/admin/approvals', admin)).total;

  const { ctx, p } = await newSession(b, 'admin', 1440, 900, 'light');
  p.on('dialog', (d) => d.accept());
  await p.goto(base + '/admin?tab=Operations', { waitUntil: 'networkidle0' });
  await wait(700);
  const read = () => p.evaluate(() => {
    const num = (e) => Number(e?.textContent || 0);
    const card = [...document.querySelectorAll('.card.ops')].find((c) => /^Stake requests/.test(c.querySelector('h2').textContent));
    return {
      menu: num([...document.querySelectorAll('.side-nav a')].find((a) => /^Operations/.test(a.textContent))?.querySelector('.nav-badge')),
      stakes: num(card.querySelector('h2 .pending-badge')),
      rows: [...card.querySelectorAll('tbody button')].filter((x) => x.textContent === 'Approve').length,
    };
  });
  const until = async (total) => {
    const t0 = Date.now();
    let s = await read();
    while (Date.now() - t0 < 9000 && (s.menu !== total || s.rows !== s.stakes)) { await wait(200); s = await read(); }
    return { ...s, ms: Date.now() - t0 };
  };
  let s = await read();
  check('approvals: badge starts at the number waiting (none at 0)', s.menu === start && s.stakes === s.rows, JSON.stringify([start, s]));
  await stake();
  s = await until(start + 1);
  check('approvals: a new request adds 1 without reloading, and appears in the table', s.menu === start + 1 && s.rows === s.stakes, JSON.stringify([start, s]));
  await stake();
  await stake();
  s = await until(start + 3);
  check('approvals: three requests add 3', s.menu === start + 3 && s.rows === s.stakes, JSON.stringify([start, s]));
  await p.screenshot({ path: path.join(out, 'approvals-1440.png'), fullPage: true });
  await clickText(p, '.card.ops tbody button', /^Approve$/);
  s = await until(start + 2);
  check('approvals: approving takes 1 off right away', s.menu === start + 2 && s.ms < 3000, JSON.stringify([start, s]));
  await clickText(p, '.card.ops tbody button', /^Reject$/);
  await p.type('.reject-box input', 'QA reject');
  await clickText(p, '.reject-box button', /^Confirm reject$/);
  s = await until(start + 1);
  check('approvals: rejecting takes 1 off right away', s.menu === start + 1 && s.ms < 3000, JSON.stringify([start, s]));
  await p.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true });
  await wait(500);
  const issues = [...(await layoutIssues(p)), ...p.qaErrors];
  check('approvals: no layout, script or API problems', !issues.length, issues.join(' | '));
  await p.screenshot({ path: path.join(out, 'approvals-390.png') });
  await ctx.close();

  const m = await newSession(b, 'member', 1440, 900, 'light');
  let asked = false;
  m.p.on('request', (r) => { if (/admin\/approvals/.test(r.url())) asked = true; });
  await m.p.goto(base + '/', { waitUntil: 'networkidle0' });
  await wait(500);
  check('approvals: members have no approvals badge or request', !asked && !m.p.qaErrors.length, m.p.qaErrors.join(' | '));
  await m.ctx.close();
}

// Reports (admin) and history downloads (member): the files are really saved
// and read back.
async function reports(b) {
  const dir = path.join(out, 'downloads');
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  const saved = async (ctx, p, sel, re, name) => {
    const cdp = await b.target().createCDPSession();
    await cdp.send('Browser.setDownloadBehavior', { behavior: 'allow', browserContextId: ctx.id, downloadPath: dir });
    await clickText(p, sel, re);
    for (let i = 0; i < 40; i += 1) {
      const f = fs.readdirSync(dir).find((x) => name.test(x));
      if (f) return fs.readFileSync(path.join(dir, f));
      await wait(150);
    }
    return Buffer.alloc(0);
  };
  const isXlsx = (buf) => buf.readUInt32LE?.(0) === 0x04034b50 && buf.includes('xl/worksheets/sheet1.xml');

  const m = await newSession(b, 'member', 1440, 900, 'light');
  await m.p.goto(base + '/summary', { waitUntil: 'networkidle0' });
  await wait(600);
  let csv = (await saved(m.ctx, m.p, '.download-btns button', /^Download CSV$/, /all-balances-history.*\.csv$/)).toString('utf8');
  check('reports: member downloads their history as CSV', /"Date \(India time\)","Type"/.test(csv) && /1234\.56/.test(csv), csv.slice(0, 300));
  let x = await saved(m.ctx, m.p, '.download-btns button', /^Download Excel$/, /all-balances-history.*\.xlsx$/);
  check('reports: member downloads their history as Excel', isXlsx(x) && x.includes('<v>1234.56</v>'), x.length);
  check('reports: member page has no errors', !m.p.qaErrors.length, m.p.qaErrors.join(' | '));
  await m.ctx.close();

  for (const [w, h, theme] of [[1440, 900, 'light'], [390, 844, 'dark']]) {
    const { ctx, p } = await newSession(b, 'admin', w, h, theme);
    await p.goto(base + '/admin?tab=Reports', { waitUntil: 'networkidle0' });
    await wait(600);
    for (const [name, re] of [['Day-wise', /\d\d \w{3,4} \d{4}/], ['Month-wise', /^[A-Z][a-z]+ \d{4}$/], ['Year-wise', /^\d{4}$/]]) {
      await clickText(p, '.tabs.pills button', new RegExp(`^${name}$`));
      const t0 = Date.now();
      let cell = '';
      while (Date.now() - t0 < 8000 && !re.test(cell)) {
        await wait(100);
        cell = await p.$eval('.report-table tbody td', (e) => e.textContent).catch(() => '');
      }
      check(`reports ${w}px: ${name} report (${Date.now() - t0} ms)`, re.test(cell), cell);
    }
    const head = await p.$eval('.report-table thead', (e) => e.textContent);
    check(`reports ${w}px: all three balances`, /Exchange Balance/.test(head) && /Earning Balance/.test(head) && /Monthly Returns/.test(head), head);
    await p.screenshot({ path: path.join(out, `reports-${w}.png`), fullPage: true });
    await clickText(p, '.report-table button', /^View \d+$/);
    await wait(1200);
    const rows = await p.$$eval('.report-entries tbody tr', (els) => els.length);
    check(`reports ${w}px: View lists the transactions`, rows > 0, rows);
    const issues = [...(await layoutIssues(p)), ...p.qaErrors];
    check(`reports ${w}px: no layout, script or API problems`, !issues.length, issues.join(' | '));
    await p.screenshot({ path: path.join(out, `reports-entries-${w}.png`) });
    if (w > 600) {
      csv = (await saved(ctx, p, '.card:not(.report-entries) .download-btns button', /^Download CSV$/, /report-year-wise\.csv$/)).toString('utf8');
      check('reports: admin downloads the report as CSV', /"Year","Coin","Exchange Balance in"/.test(csv), csv.slice(0, 300));
      x = await saved(ctx, p, '.report-entries .download-btns button', /^Download Excel$/, /transactions-.*\.xlsx$/);
      check('reports: admin downloads the transactions as Excel', isXlsx(x) && x.includes('Asha Rao'), x.length);
    }
    await ctx.close();
  }
}

// Left / Right business is shown in USD, never in coins. lt1 has lt3 on the
// Left ($50 staked) and lt4 on the Right ($20).
async function businessUsd(b) {
  for (const [w, h, theme] of [[1440, 900, 'light'], [390, 844, 'dark']]) {
    const { ctx, p } = await newSession(b, 'superadmin', w, h, theme);
    await p.goto(base + '/', { waitUntil: 'networkidle0' });
    await wait(700);
    const sides = await p.$$eval('.business-side.left, .business-side.right', (els) => els.map((e) => e.textContent));
    check(`business ${w}px: dashboard sides in $ without coins`, sides.length === 2 && sides.every((s) => /\$[\d,]+\.\d\d/.test(s) && !/SOL|BDX/.test(s)), sides);
    const box = await p.$('.business-chart svg');
    await box.scrollIntoView();
    const r = await box.boundingBox();
    await p.mouse.move(r.x + 80, r.y + 80);
    await wait(200);
    const tip = await p.$eval('.chart-tip', (e) => e.textContent).catch(() => '');
    check(`business ${w}px: chart tip in $ without coins`, /Left \$/.test(tip) && !/SOL|BDX/.test(tip), tip);
    await (await p.$('.business-card')).screenshot({ path: path.join(out, `business-usd-${w}.png`) });
    await clickText(p, '.business-card button', /^Show table$/);
    await wait(300);
    const table = await p.$eval('.business-card table', (e) => e.textContent).catch(() => '');
    check(`business ${w}px: table in $ without coins`, /\$/.test(table) && !/SOL|BDX/.test(table), table);
    await p.goto(base + '/team', { waitUntil: 'networkidle0' });
    await wait(900);
    const legs = await p.$$eval('.team .card.stat', (els) => els.map((e) => e.textContent));
    const tree = await p.$eval('.btree-wrap', (e) => e.textContent);
    check(`business ${w}px: team legs in $`, legs.length === 2 && legs.every((s) => /\$[1-9][\d,]*\.\d\d active stake/.test(s) && !/SOL|BDX/.test(s)), legs);
    check(`business ${w}px: tree members in $`, /\$[\d,]+\.\d\d staked/.test(tree) && !/SOL|BDX/.test(tree), tree.slice(0, 300));
    await (await p.$('.team')).screenshot({ path: path.join(out, `team-usd-${w}.png`) });
    const issues = [...(await layoutIssues(p)), ...p.qaErrors];
    check(`business ${w}px: no layout, script or API problems`, !issues.length, issues.join(' | '));
    await ctx.close();
  }
}

// Buy & Sell inside Chat: lt3 posts, lt4 and lt1 accept in their own private
// chats, lt2 ignores.
async function trades(b) {
  const buyer = await newSession(b, 'member', 1440, 900, 'light');
  const p = buyer.p;
  const go = async (page) => { await page.goto(base + '/chat', { waitUntil: 'networkidle0' }); await wait(500); };
  const text = (page) => page.$eval('.chat-thread', (e) => e.textContent);
  const badge = (page) => page.evaluate(() => [...document.querySelectorAll('.chat-item.channel')].find((e) => /Buy & Sell/.test(e.textContent))?.querySelector('.unread-badge')?.textContent || '');
  const openTrades = async (page) => { await clickText(page, '.chat-item.channel', /Buy & Sell/); await wait(800); };
  await go(p);
  await openTrades(p);
  await clickText(p, '.trades button', /^I want to buy$/);
  await wait(200);
  const inputs = await p.$$('.trade-form input');
  await inputs[0].type('5');
  await inputs[1].type('59.5');
  check('trades: the form shows the total', /\$297\.50/.test(await p.$eval('.trade-form', (e) => e.textContent)));
  await clickText(p, '.trade-form button', /^Post request$/);
  await wait(900);
  let t = await text(p);
  check('trades: the request is posted under My requests', /My requests/.test(t) && /5 SOL at \$59\.50 each/.test(t) && /Nobody has accepted yet/.test(t), t);

  const seller = await newSession(b, 'waiting', 390, 844, 'dark');
  await go(seller.p);
  check('trades: another member gets a notification badge', (await badge(seller.p)) === '1', await badge(seller.p));
  await openTrades(seller.p);
  t = await text(seller.p);
  check('trades: the member sees the request with Accept and Ignore', /Buying/.test(t) && /@lt3/.test(t) && /Accept/.test(t) && /Ignore/.test(t), t);
  const issues = await layoutIssues(seller.p);
  const wide = await seller.p.$$eval('.trades *', (els) => els.filter((e) => e.getBoundingClientRect().right > document.documentElement.clientWidth + 1).length);
  check('trades: fits a phone', !issues.length && !wide, JSON.stringify([issues, wide]));
  await seller.p.screenshot({ path: path.join(out, 'trades-phone.png') });
  await clickText(seller.p, '.trades button', /^Accept$/);
  await wait(1200);
  t = await text(seller.p);
  check('trades: accepting opens the private chat', /with=lt3/.test(seller.p.url()) && /I accept your buy request: 5 SOL at 59\.5 USDT/.test(t), seller.p.url() + t);

  const second = await newSession(b, 'superadmin', 1440, 900, 'light');
  await go(second.p);
  await openTrades(second.p);
  await clickText(second.p, '.trades button', /^Accept$/);
  await wait(1200);
  const third = await newSession(b, 'admin', 1440, 900, 'light');
  await go(third.p);
  await openTrades(third.p);
  await clickText(third.p, '.trades button', /^Ignore$/);
  await wait(900);
  check('trades: ignoring hides the request', /No open requests right now/.test(await text(third.p)));

  await go(p);
  const list = await p.$eval('.chat-list', (e) => e.textContent);
  check('trades: the buyer has a separate chat with each member', /@lt4/.test(list) && /@lt1/.test(list), list);
  await openTrades(p);
  t = await text(p);
  check('trades: the buyer sees who accepted', /Accepted by 2/.test(t) && /Chat @lt4/.test(t) && /Chat @lt1/.test(t), t);
  await p.screenshot({ path: path.join(out, 'trades-desktop.png') });
  await clickText(p, '.trades button', /^Close request$/);
  await wait(900);
  t = await text(p);
  check('trades: the buyer can close the request', /closed/.test(t) && !/Close request/.test(t), t);
  const errors = [buyer, seller, second, third].flatMap((x) => x.p.qaErrors);
  check('trades: no script or API errors', !errors.length, errors.join(' | '));
  for (const x of [buyer, seller, second, third]) await x.ctx.close();
}

async function awaiting(b) {
  const call = async (apiPath, token, body) => {
    const r = await fetch(base + '/api' + apiPath, {
      method: body ? 'POST' : 'GET',
      headers: { 'Content-Type': 'application/json', Origin: base, ...(token ? { Authorization: 'Bearer ' + token } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    return r.json().catch(() => ({}));
  };
  const token = async (n) => (await call('/auth/login', null, { login: `loadtest-${n}@example.com`, password: PW })).access_token;
  const [admin, member] = [await token(2), await token(4)];
  const me = await call('/me', member);
  await call(`/admin/users/${me.id}/balance`, admin, { amount: '1000', direction: 'credit', note: 'QA awaiting approval' });
  const plan = (await call('/plans', member)).find((x) => x.name === 'Plan A');
  const stake = () => call('/stakes', member, { plan_id: plan.id, amount: '10' });

  const { ctx, p } = await newSession(b, 'waiting', 1440, 900, 'light');
  const state = async () => {
    await p.goto(base + '/', { waitUntil: 'networkidle0' });
    await wait(500);
    const [staked, dash] = await p.$$eval('.hero-stats > div', (els) => els.map((e) => e.textContent));
    await p.goto(base + '/staking', { waitUntil: 'networkidle0' });
    await wait(500);
    return p.evaluate((d, home) => {
      const cards = [...document.querySelectorAll('.card.stat')];
      const card = cards.find((e) => /^Awaiting approval/.test(e.textContent));
      const stakedCard = cards.find((e) => /^Staked/.test(e.textContent)).textContent;
      const btn = card.querySelector('button');
      return { staked: home, stakedCard, dash: d, card: card.textContent, enabled: !btn.disabled, list: !!document.querySelector('#awaiting-approval') };
    }, dash, staked);
  };
  // The Staked and Awaiting approval figures, read as USDT.
  const usdt = (t) => { const m = t.match(/([\d,]+\.\d\d)USDT/); return m && !/SOL/.test(t) ? Number(m[1].replace(/,/g, '')) : null; };
  const figures = (s) => [s.dash, s.card, s.staked, s.stakedCard].map(usdt);
  let st = await state();
  const [, , before] = figures(st);
  check('awaiting: Staked and Awaiting approval show USDT, none waiting is 0.00', before > 0 && String(figures(st)) === String([0, 0, before, before]), JSON.stringify(st));
  check('awaiting: none waiting, the list button is off', /No plans waiting/.test(st.dash) && /No plans waiting/.test(st.card) && !st.enabled && !st.list, JSON.stringify(st));
  const first = await stake();
  st = await state();
  check('awaiting: one plan shows "1 Waiting Approval"', /1 Waiting Approval(?!s)/.test(st.dash) && /1 Waiting Approval(?!s)/.test(st.card) && st.enabled, JSON.stringify([first, st]));
  const second = await stake();
  st = await state();
  check('awaiting: two plans show "2 Waiting Approvals"', /2 Waiting Approvals/.test(st.dash) && /2 Waiting Approvals/.test(st.card) && st.enabled && !st.list, JSON.stringify(st));
  check('awaiting: two 10 USDT plans show 20.00 USDT waiting', String(figures(st)) === String([20, 20, before, before]), JSON.stringify(st));
  const locked = await p.$$eval('.card.stake .plan-locked', (els) => els.map((e) => e.textContent));
  check('plan lock: waiting stakes say they are locked to Plan A', locked.filter((x) => /Locked to Plan A:/.test(x)).length >= 2, JSON.stringify(locked));
  await clickText(p, '.card.plan button', /^Stake [\d.,]+ SOL$/);
  await wait(400);
  check('plan lock: the confirmation page explains it', /Your plan is locked: once you confirm, this stake stays on Plan [A-D]/.test(await bodyText(p)));
  for (const w of [390, 1440]) {
    await p.setViewport({ width: w, height: 900 });
    await wait(300);
    const issues = await layoutIssues(p);
    check(`plan lock: the confirmation page fits at ${w}px`, !issues.length, issues.join('; '));
  }
  const firstDue = (await bodyText(p)).match(/released to your Monthly Returns on the 25th of every month at 9:30 PM India time.*?first one comes after a full month \(est\. (\d+) /s);
  check('rewards: the confirmation page names the 25th and the first release date', firstDue?.[1] === '25', firstDue?.[0]);
  await clickText(p, '.confirm-page button', /Back to plans/);
  await wait(600);
  await clickText(p, '.card.stat button', /^View list$/);
  await wait(300);
  const list = await p.$eval('#awaiting-approval', (e) => ({ text: e.textContent, rows: e.querySelectorAll('tbody tr').length }));
  check('awaiting: the list shows both plans and the count', list.rows === 2 && /2 Waiting Approvals/.test(list.text) && (list.text.match(/Waiting for Admin Approval/g) || []).length === 2, JSON.stringify(list));
  for (const [w, h] of [[1440, 900], [390, 844]]) {
    await p.setViewport({ width: w, height: h });
    await p.goto(base + '/', { waitUntil: 'networkidle0' });
    await wait(500);
    const home = await layoutIssues(p);
    await p.click('.hero-stats a[href="/staking?view=awaiting"]');
    await p.waitForSelector('#awaiting-approval', { timeout: 5000 }).catch(() => {});
    await wait(500);
    const inView = await p.$eval('#awaiting-approval', (e) => { const r = e.getBoundingClientRect(); return r.top >= 0 && r.bottom <= window.innerHeight; }).catch(() => false);
    const issues = [...home, ...(await layoutIssues(p))];
    check(`awaiting: the Dashboard count opens the list, layout fits at ${w}px`, inView && !issues.length, `in view: ${inView}; ${issues.join('; ')}`);
    await p.screenshot({ path: path.join(out, `awaiting-list-${w}.png`) });
  }
  await call(`/admin/stake-requests/${first.id}/approve`, admin, {});
  st = await state();
  check('awaiting: approving one drops the count to 1', /1 Waiting Approval(?!s)/.test(st.card) && st.enabled, JSON.stringify(st));
  check('awaiting: the approved 10 USDT moves to Staked', String(figures(st)) === String([10, 10, before + 10, before + 10]), JSON.stringify(st));
  await call(`/admin/stake-requests/${second.id}/reject`, admin, { reason: 'QA check' });
  st = await state();
  check('awaiting: with the last one decided, the list button is off again', /No plans waiting/.test(st.dash) && !st.enabled, JSON.stringify(st));
  check('awaiting: no script or API errors', p.qaErrors.length === 0, p.qaErrors.join(' | '));
  await ctx.close();
}

// Withdrawal rules on the stake cards of lt2 (stakes seeded by run_ui.py).
// Withdraw to own wallet: a member requests 100 SOL, an admin processes and
// approves it, the member gets the notice. Then one request fails.
// Second sign-in step for admins (needs a server with ADMIN_LOGIN_CODE on; see run_ui.py).
async function adminLogin(b) {
  const { ctx, p } = await newSession(b, null, 1440, 900, 'light');
  const start = async (who) => {
    await p.goto(base + '/login', { waitUntil: 'networkidle0' });
    const inputs = await p.$$('form input');
    await inputs[0].type(WHO[who]);
    await inputs[1].type(PW);
    await p.click('form button.btn.primary');
  };
  const before = mailCount(WHO.admin);
  await start('admin');
  const code = await mailedCode(WHO.admin, before);
  await wait(800);
  let t = await bodyText(p);
  check('admin sign-in: asks for the emailed code, naming the masked address', /Check your email/.test(t) && /lo\*\*\*@example\.com/.test(t) && p.url().endsWith('/login'), t.slice(0, 300));
  for (const w of [1440, 390]) {
    await p.setViewport({ width: w, height: 900 });
    await wait(300);
    const issues = await layoutIssues(p);
    check(`admin sign-in: code step fits at ${w}px`, !issues.length, issues.join('; '));
    await p.screenshot({ path: path.join(out, `admin-code-${w}.png`) });
  }
  await p.setViewport({ width: 1440, height: 900 });
  await p.type('input[autocomplete=one-time-code]', code === '111111' ? '222222' : '111111');
  await p.click('form button.btn.primary');
  await wait(1000);
  t = await bodyText(p);
  check('admin sign-in: a wrong code is refused', /That code is wrong; 4 tries left/.test(t) && !(await p.$('.side-nav')), t.slice(0, 300));
  await p.type('input[autocomplete=one-time-code]', code || '');
  await p.click('form button.btn.primary');
  await wait(2000);
  check('admin sign-in: the right code signs in', await p.$$eval('.side-nav a', (a) => a.some((x) => /^Operations/.test(x.textContent))));
  await p.reload({ waitUntil: 'networkidle0' });
  await wait(600);
  check('admin sign-in: stays signed in after a reload, no new code', !!(await p.$('.side-nav')) && mailCount(WHO.admin) === before + 1);
  await clickText(p, '.logout-btn', /Log out/);
  await wait(800);
  const m = mailCount(WHO.member);
  await start('member');
  await wait(2000);
  check('admin sign-in: a member signs in without a code', !!(await p.$('.side-nav')) && mailCount(WHO.member) === m);
  // The refused sign-ins (403 / 401) are expected; anything else is not.
  const bad = p.qaErrors.filter((e) => !/API 40[13] POST \/api\/auth\/login/.test(e));
  check('admin sign-in: no script or API errors', !bad.length, bad.join(' | '));
  await ctx.close();
}
const qaSql = (q) => require('child_process').execFileSync('docker', ['compose', 'exec', '-T', 'postgres', 'psql', '-U', 'xcrypto', '-d', 'xcrypto', '-v', 'ON_ERROR_STOP=1', '-c', q],
  { cwd: path.join(__dirname, '..'), stdio: ['ignore', 'pipe', 'pipe'] });
async function walletWithdraw(b) {
  const email = WHO.member;
  const ADDR = '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU';
  const HASH = '5VERv8NMvzbJMEkV8xnrLkEaWRtSz9CosKDYjCJjBRnbJLgp8uirBgmQpjKhoR4tjF3ZpRzrFmBV6UjKdiSZkQUW';
  const { ctx, p } = await newSession(b, 'member', 1440, 900, 'light');
  p.on('dialog', (d) => d.accept());
  const box = '.wallet-withdraw';
  const txt = (s) => p.$eval(s, (e) => e.textContent.replace(/\s+/g, ' ')).catch(() => '');
  const amountBox = box + ' input[inputmode=decimal]';
  let codeAt = 0;
  const mine = "(SELECT id FROM users WHERE username = 'lt3')";
  qaSql(`UPDATE wallets SET returns_balance = returns_balance + 12.5 WHERE user_id = ${mine} AND asset = 'SOL'`);
  await p.goto(base + '/', { waitUntil: 'networkidle0' });
  await wait(600);
  const cards = () => p.$$eval('.bal-card .big', (els) => els.map((e) => Number(e.textContent.replace(/[^\d.]/g, ''))));
  const c0 = await cards();
  await p.screenshot({ path: path.join(out, 'returns-cards-1440.png'), fullPage: true });
  check('returns: Convert to Exchange on the Monthly Returns card', await clickText(p, '.bal-card button', /^Convert to Exchange$/));
  await wait(300);
  const convert = async (amount) => {
    await p.type('.transfer-modal input[inputmode=decimal]', amount);
    await clickText(p, '.transfer-modal button', /Review conversion/);
    await wait(300);
    const r = await txt('.transfer-modal');
    await p.screenshot({ path: path.join(out, 'returns-review-1440.png') });
    await clickText(p, '.transfer-modal button', /Confirm & convert/);
    await wait(1000);
    return r;
  };
  let r = await convert('10');
  check('returns: review shows both balances after, and that it is free', /Monthly Returns after2\.5 SOL/.test(r) && /Converting is free/.test(r), r);
  r = await txt('.transfer-modal');
  check('returns: converted', /Converted/.test(r) && /Monthly Returns: 2\.5 SOL/.test(r), r);
  await clickText(p, '.transfer-modal button', /^Done$/);
  await wait(500);
  const c1 = await cards();
  check('returns: the cards update', Math.abs(c1[0] - c0[0] - 10) < 0.001 && c1[2] === 2.5, JSON.stringify([c0, c1]));
  await p.setViewport({ width: 390, height: 900 });
  await wait(300);
  const small = await layoutIssues(p);
  check('returns: the cards fit at 390px', !small.length, small.join('; '));
  await p.setViewport({ width: 1440, height: 900 });
  await p.goto(base + '/withdraw', { waitUntil: 'networkidle0' });
  await wait(600);
  await p.screenshot({ path: path.join(out, 'returns-withdraw-1440.png') });
  check('returns: the Withdraw page says to convert first', /Monthly Returns: 2\.5 SOL.*convert them to your Exchange Balance first/.test(await txt('.returns-hint')), await txt('.returns-hint'));
  await clickText(p, '.returns-hint button', /Convert to Exchange/);
  await wait(300);
  await convert('2.5');
  await clickText(p, '.transfer-modal button', /^Done$/);
  await wait(500);
  check('returns: nothing left to convert, the hint goes', !(await p.$('.returns-hint')));
  const request = async (amount) => {
    codeAt = Date.now() + 1500;
    await p.type(box + ' input.mono', ADDR);
    await p.type(amountBox, amount);
    await p.type(box + ' input[type=password]', 'Asha-txn-77');
    const before = mailCount(email);
    await clickText(p, box + ' button', /Email me a code/);
    await p.type(box + ' input[autocomplete=one-time-code]', '').catch(() => {});
    const code = await mailedCode(email, before);
    await wait(600);
    await p.type(box + ' input[autocomplete=one-time-code]', code || '');
    await clickText(p, box + ' button', /Review withdrawal/);
    await wait(300);
  };
  await p.goto(base + '/withdraw', { waitUntil: 'networkidle0' });
  await wait(600);
  if (/set a transaction password/i.test(await txt(box))) {
    for (const i of await p.$$(box + ' input[type=password]')) await i.type('Asha-txn-77');
    await clickText(p, box + ' button', /Set transaction password/);
    await wait(1200);
  }
  check('wallet: network defaults to Solana (SOL)', await p.$eval(box + ' select', (e) => e.selectedOptions[0].textContent) === 'Solana (SOL)');
  await p.type(amountBox, '1000');
  let t = await txt('.wallet-quote');
  check('wallet: 1000 shows fee 2.5 and receives 997.5 while typing', /\(0\.25%\)2\.5 SOL/.test(t) && /You receive997\.5 SOL/.test(t), t);
  await p.type(amountBox, '000');
  check('wallet: more than the balance is refused on the form', /More than your Exchange Balance/.test(await txt(box)));
  await p.type(box + ' input.mono', 'not-an-address');
  check('wallet: a wrong address is refused on the form', /not a Solana address/.test(await txt(box)));
  await p.reload({ waitUntil: 'networkidle0' });
  await wait(600);
  await request('100');
  t = await txt(box);
  check('wallet: review shows address, network, fee and what arrives', t.includes(ADDR) && /Solana \(SOL\)/.test(t) && /0\.25 SOL/.test(t) && /99\.75 SOL/.test(t), t);
  for (const w of [1440, 390]) {
    await p.setViewport({ width: w, height: 900 });
    await wait(300);
    const issues = await layoutIssues(p);
    check(`wallet: review fits at ${w}px`, !issues.length, issues.join('; '));
    await p.screenshot({ path: path.join(out, `wallet-review-${w}.png`) });
  }
  await p.setViewport({ width: 1440, height: 900 });
  await clickText(p, box + ' button', /Confirm withdrawal/);
  await wait(1200);
  t = await txt('.wallet-request');
  check('wallet: listed as Pending, with a Cancel button', /100 SOL/.test(t) && /Pending/.test(t) && /Cancel request/.test(t), t);

  const a = await newSession(b, 'admin', 1440, 900, 'light');
  await a.p.goto(base + '/admin?tab=Operations', { waitUntil: 'networkidle0' });
  await wait(700);
  const queue = () => a.p.$eval('.wallet-queue', (e) => e.textContent.replace(/\s+/g, ' '));
  t = await queue();
  check('wallet: the admin queue shows the net amount and address', /99\.75/.test(t) && t.includes(ADDR) && /Pending/.test(t), t);
  await clickText(a.p, '.wallet-queue tbody button', /^Start processing$/);
  await wait(1000);
  check('wallet: processing shows who took it', /Processing@lt2/.test(await queue()), await queue());
  await p.reload({ waitUntil: 'networkidle0' });
  await wait(600);
  t = await txt('.wallet-request');
  check('wallet: the member sees Processing and can no longer cancel', /Processing/.test(t) && !/Cancel request/.test(t), t);
  await clickText(a.p, '.wallet-queue tbody button', /Enter Transaction ID/);
  await a.p.type('.wallet-queue .reject-box input', HASH);
  await a.p.screenshot({ path: path.join(out, 'wallet-admin-1440.png'), fullPage: true });
  const mails = mailCount(email);
  await clickText(a.p, '.wallet-queue .reject-box button', /^Approve$/);
  await wait(1500);
  check('wallet: approving takes it out of the queue', /Nothing here/.test(await queue()), await queue());
  check('wallet: approval is emailed', mailCount(email) === mails + 1, mailCount(email) - mails);
  await p.goto(base + '/', { waitUntil: 'networkidle0' });
  await wait(700);
  t = await txt('.withdrawal-notice');
  check('wallet: "Withdrawal processed" with the Transaction ID on the Dashboard', /Withdrawal processed/.test(t) && t.includes(HASH), t);
  for (const w of [1440, 390]) {
    await p.setViewport({ width: w, height: 900 });
    await wait(300);
    const issues = await layoutIssues(p);
    check(`wallet: the notice fits at ${w}px`, !issues.length, issues.join('; '));
    await p.screenshot({ path: path.join(out, `wallet-notice-${w}.png`) });
  }
  await p.setViewport({ width: 1440, height: 900 });
  await clickText(p, '.withdrawal-notice button', /^OK$/);
  await wait(600);
  await p.goto(base + '/withdraw', { waitUntil: 'networkidle0' });
  await wait(700);
  t = await txt('.wallet-request');
  check('wallet: OK closes the notice for good; the list shows Approved', !(await p.$('.withdrawal-notice')) && /Approved/.test(t) && t.includes(HASH), t);

  await wait(Math.max(0, codeAt + 31000 - Date.now())); // codes are at least 30 s apart
  await request('10');
  await clickText(p, box + ' button', /Confirm withdrawal/);
  await wait(1200);
  await a.p.reload({ waitUntil: 'networkidle0' });
  await wait(700);
  await clickText(a.p, '.wallet-queue tbody button', /^Fail…$/);
  await a.p.type('.wallet-queue .reject-box input', 'QA wrong network');
  await clickText(a.p, '.wallet-queue .reject-box button', /Mark as failed/);
  await wait(1200);
  await p.reload({ waitUntil: 'networkidle0' });
  await wait(700);
  t = await txt('.withdrawal-notice');
  check('wallet: "Withdrawal failed" with the reason and refund', /Withdrawal failed/.test(t) && /QA wrong network/.test(t) && /10 SOL is back/.test(t), t);
  for (const w of [1440, 390]) {
    await p.setViewport({ width: w, height: 900 });
    await wait(300);
    await p.screenshot({ path: path.join(out, `wallet-list-${w}.png`), fullPage: true });
  }
  await clickText(p, '.withdrawal-notice button', /^OK$/);
  await wait(400);
  check('wallet: no script or API errors', !p.qaErrors.length && !a.p.qaErrors.length, [...p.qaErrors, ...a.p.qaErrors].join(' | '));
  await a.ctx.close();
  await ctx.close();
}

// Rates: an admin only sees them, the Super Admin changes them.
async function rates(b) {
  const a = await newSession(b, 'admin', 1440, 900, 'light');
  await a.p.goto(base + '/admin?tab=Rates', { waitUntil: 'networkidle0' });
  await wait(500);
  let t = await bodyText(a.p);
  check('rates: an admin sees them but cannot change them', /Only the Super Admin can change rates/.test(t) && /Monthly Returns rates/.test(t)
    && await a.p.$$eval('.rates-admin input', (els) => els.length === 2 && els.every((e) => e.disabled)) && !/Save rates/.test(t), t.slice(0, 500));
  await a.p.goto(base + '/admin?tab=' + encodeURIComponent('Earnings bonus'), { waitUntil: 'networkidle0' });
  await wait(500);
  t = await bodyText(a.p);
  check('rates: an admin cannot change the Earnings bonus rate', /Only the Super Admin can change these settings/.test(t) && !/Save rate|Switch on|Switch off/.test(t), t.slice(0, 500));
  const { ctx, p } = await newSession(b, 'superadmin', 1440, 900, 'light');
  let asked = '';
  p.on('dialog', (d) => { asked = d.message(); d.accept(); });
  const set = async (key, v) => { await p.click(`input[name=${key}-rate]`, { clickCount: 3 }); await p.type(`input[name=${key}-rate]`, v); };
  await p.goto(base + '/admin?tab=Rates', { waitUntil: 'networkidle0' });
  await wait(500);
  const save = () => p.$eval('.rates-admin form .btn.primary', (e) => e.disabled);
  check('rates: nothing changed, Save is off', await save());
  await set('referral', '25');
  check('rates: over 20% cannot be saved', await save() && /Enter rates from 0 to 20/.test(await bodyText(p)));
  await set('referral', '2.5');
  await set('matching', '1.5');
  await clickText(p, '.rates-admin button', /^Save rates$/);
  await wait(900);
  t = await bodyText(p);
  check('rates: the Super Admin is asked, told when it applies, and it is saved', /2% → 2\.5%/.test(asked) && /1% → 1\.5%, from the payout on/.test(asked) && /Rates saved/.test(t) && /2\.5%\s*1\.5%\s*lt1/.test(t), asked + t.slice(0, 600));
  for (const w of [1440, 390]) {
    await p.setViewport({ width: w, height: 900 });
    await wait(300);
    const issues = await layoutIssues(p);
    check(`rates: page fits at ${w}px`, !issues.length, issues.join('; '));
    await p.screenshot({ path: path.join(out, `rates-${w}.png`), fullPage: true });
  }
  await p.setViewport({ width: 1440, height: 900 });
  await p.goto(base + '/team', { waitUntil: 'networkidle0' });
  await wait(800);
  t = await bodyText(p);
  check('rates: the Team page shows them', /Referral bonus \(2\.5%\)/i.test(t) && /Matching bonus \(1\.5%\)/i.test(t), t.slice(0, 500));
  await p.goto(base + '/', { waitUntil: 'networkidle0' });
  await wait(800);
  const side = await p.$eval('.business-side.match', (e) => e.textContent);
  // The sides depend on which parts ran before this one, so read them off the page.
  const sides = await p.$$eval('.business-side.left .business-usd, .business-side.right .business-usd', (els) => els.map((e) => Number(e.textContent.replace(/[$,]/g, ''))));
  const next = `$${(Math.min(...sides) * 0.015).toFixed(2)}`;
  check('rates: the Dashboard works out the next bonus as 1.5% of the smaller side', sides.length === 2 && Math.min(...sides) >= 20 && side.includes(`(1.5%)${next}Paid`), `${sides} -> ${next}: ${side}`);
  await p.goto(base + '/admin?tab=Rates', { waitUntil: 'networkidle0' });
  await wait(500);
  await set('referral', '2');
  await set('matching', '1');
  await clickText(p, '.rates-admin button', /^Save rates$/);
  await wait(800);
  check('rates: no script or API errors', !p.qaErrors.length && !a.p.qaErrors.length, [...p.qaErrors, ...a.p.qaErrors].join(' | '));
  await a.ctx.close();
  await ctx.close();
}

async function withdrawalRules(b) {
  const { ctx, p } = await newSession(b, 'admin', 1440, 900, 'light');
  p.on('dialog', (d) => d.accept());
  const card = (amt) => p.evaluateHandle((a) => [...document.querySelectorAll('.card.stake')].find((e) => new RegExp(`(^|[^\\d.])${a} SOL`).test(e.querySelector('.plan-hero').textContent.replace('USDT', 'USDT '))), amt);
  const text = async (amt) => (await card(amt)).evaluate((e) => e.textContent.replace(/\s+/g, ' '));
  const press = async (amt, re) => (await card(amt)).evaluate((e, s) => { const x = [...e.querySelectorAll('button')].find((y) => new RegExp(s).test(y.textContent)); if (x) x.click(); return !!x; }, re.source);
  // The Withdraw page: in the menu, on the Dashboard, and every stake has its button.
  await p.goto(base + '/', { waitUntil: 'networkidle0' });
  await wait(500);
  check('withdraw: button on the Dashboard', await clickText(p, '.hero-actions a', /Withdraw/));
  await wait(900);
  check('withdraw: opens the page, which is in the menu', p.url().endsWith('/withdraw') && await p.$$eval('.side-nav a.active', (a) => a.some((x) => x.textContent === 'Withdraw')), p.url());
  const items = await p.$$eval('.withdraw-item', (els) => els.map((e) => ({ t: e.textContent.replace(/\s+/g, ' '), b: [...e.querySelectorAll('button')].map((x) => `${x.textContent}${x.disabled ? ' (off)' : ''}`).join() })));
  const item = (a) => items.find((x) => x.t.includes(`USDT${a} SOL`)) || { t: '', b: '' };
  check('withdraw: the matured stake is first, with its button', /^5,150\.00USDT103 SOL/.test(items[0]?.t) && /Maturity withdrawal ready/.test(item('103').t) && /^Maturity withdrawal: 5,150\.00 USDT$/.test(item('103').b), JSON.stringify(items[0]));
  const totals = await p.$$eval('.page > .cards .card.stat', (els) => els.map((e) => e.textContent));
  check('withdraw: the three stake totals are in USDT', totals.length === 3 && totals.every((x) => /[\d,]+\.\d\dUSDT/.test(x) && !/SOL/.test(x)), totals.join(' | '));
  const fixed = totals[0]?.includes('5,150.00USDT') && /^5,100\.00USDT/.test(item('102').t) && /^5,050\.00USDT/.test(item('101').t);
  const today = Number((item('103').t.match(/get back the 103 SOL you staked \(≈ ([\d,.]+) USDT today\)/)?.[1] || '0').replace(/,/g, '')) / 103;
  const quoted = Number((await (await fetch(base + '/api/public/overview')).json().catch(() => ({}))).bdx_price);
  check('withdraw: the staked amount stays at the price when staked, not the live one', fixed && Math.abs(quoted - 50) > 1, `${quoted} ${items.map((x) => x.t.slice(0, 40))} ${totals[0]}`);
  check("withdraw: today's value of the coins is shown separately", quoted > 0 && Math.abs(today / quoted - 1) < 0.02, `${today} vs ${quoted}`);
  check('withdraw: early withdrawal offered for both kinds of stake', /Withdraw early: Principal/.test(item('102').b) && /Withdraw early: Emergency/.test(item('104').b), item('102').b + item('104').b);
  check('withdraw: a locked stake shows when it opens', /^Withdraw: opens \d+ \w+ \d{4} \(off\)$/.test(item('101').b) && /Locked/.test(item('101').t), item('101').b);
  for (const w of [1440, 390]) {
    await p.setViewport({ width: w, height: 900 });
    await wait(400);
    const cut = await p.$$eval('.withdraw-item button', (els) => els.filter((e) => e.scrollWidth > e.clientWidth + 1).map((e) => `text cut: ${e.textContent}`));
    const issues = [...cut, ...(await layoutIssues(p))];
    check(`withdraw: page fits at ${w}px`, !issues.length, issues.join('; '));
    await p.screenshot({ path: path.join(out, `withdraw-${w}.png`), fullPage: true });
  }
  await p.setViewport({ width: 1440, height: 900 });
  await p.goto(base + '/staking', { waitUntil: 'networkidle0' });
  await wait(600);
  let t = await text('101');
  check('rules: under 3 months, no withdrawal, both dates shown', /Principal withdrawal: available from .*first 3 months.*Maturity withdrawal \(full principal\) from/.test(t) && !/Maturity withdrawal: ≈/.test(t), t);
  t = await text('103');
  check('rules: past 12 months, maturity withdrawal offered and still earning', /Matured, still earning/.test(t) && /^5,150\.00/.test(t.trim()) && /Maturity withdrawal: 5,150\.00 USDT/.test(t) && /get back the 103 SOL you staked/.test(t) && !/Principal withdrawal/.test(t), t);
  check('rewards: the next release is a 25th at 9:30 PM', /Next \+2 SOL on 25 \w+ \d{4} at 9:30 PM India time, to your Monthly Returns/.test(t), t);
  await press('103', /Show monthly schedule/);
  await wait(300);
  const dates = await (await card('103')).evaluate((e) => [...e.querySelectorAll('.schedule tbody tr')].map((r) => r.children[1].textContent));
  check('rewards: every date in the schedule is a 25th', dates.length === 24 && dates.every((d) => /^25 /.test(d)), dates.join());
  await press('103', /Hide monthly schedule/);
  check('rules: an older stake keeps "Emergency withdrawal"', await press('104', /Emergency withdrawal…/));
  await wait(800);
  t = await text('104');
  check('rules: older stake shows the 1% deduction', /deduction \(1%\)− ≈ [\d,.]+ USDT− 1\.04 SOL/.test(t) && /102\.96 SOL/.test(t), t);
  check('rules: 3 to 12 months offers a principal withdrawal', await press('102', /Principal withdrawal…/));
  await wait(800);
  t = await text('102');
  check('rules: it deducts the 5 rewards earned (102 - 10)', /Initial investment5,100\.00 USDT102 SOL/.test(t) && /Monthly rewards earned so far \(deducted\)− 500\.00 USDT− 10 SOL/.test(t) && /4,600\.00 USDT92 SOL/.test(t) && !/%/.test(t.split('Principal withdrawal')[1]), t);
  for (const w of [1440, 390]) {
    await p.setViewport({ width: w, height: 900 });
    await wait(400);
    const issues = await layoutIssues(p);
    check(`rules: the review form fits at ${w}px`, !issues.length, issues.join('; '));
    await (await card('102')).screenshot({ path: path.join(out, `withdrawal-principal-${w}.png`) });
  }
  await p.setViewport({ width: 1440, height: 900 });
  await (await card('102')).evaluate((e) => e.querySelector('input[type=checkbox]').click());
  await (await (await card('102')).$('input.mono')).type('7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU');
  await press('102', /Request withdrawal/);
  await wait(1200);
  t = await text('102');
  check('rules: requested, waiting for an admin', /Principal withdrawal requested on/.test(t) && /92 SOL/.test(t), t);
  await p.goto(base + '/withdraw', { waitUntil: 'networkidle0' });
  await wait(600);
  await clickText(p, '.withdraw-item button', /^Maturity withdrawal: 5,150\.00 USDT$/);
  await wait(1200);
  check('rules: maturity withdrawal returns the principal', /Maturity withdrawal done: 5,150\.00 USDT \(103 SOL\) staked is back in your Exchange Balance/.test(await bodyText(p)));
  t = await bodyText(p);
  const pastCard = await p.$$eval('.withdraw-item', (els) => els.map((e) => e.textContent).find((x) => x.includes('USDT103 SOL')) || '');
  check('withdraw: a past one is named Maturity withdrawal', /Maturity withdrawal(?! ready)/.test(pastCard) && !/Withdrawn/.test(pastCard), pastCard);
  check('withdraw: it moves to Past withdrawals, and the early request shows as waiting', /Past withdrawals/i.test(t) && /Waiting for admin/i.test(t), t.slice(0, 600));
  await p.goto(base + '/admin?tab=Operations', { waitUntil: 'networkidle0' });
  await wait(600);
  t = await bodyText(p);
  check('rules: the admin queue shows the deduction', /Early withdrawals/.test(t) && /rewards earned = 10/.test(t), t.slice(0, 200));
  check('rules: no script or API errors', p.qaErrors.length === 0, p.qaErrors.join(' | '));
  await ctx.close();
}

(async () => {
  const b = await puppeteer.launch({ executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
  try {
    // QA_ONLY=awaiting runs just that part (passwordEye needs transfer before it: QA_ONLY=transfer,passwordEye).
    const only = (process.env.QA_ONLY || '').split(',').filter(Boolean);
    for (const part of [features, transfer, passwordEye, awaiting, walletWithdraw, withdrawalRules, reports, businessUsd, trades, approvals, assistant, logoutButton, rates, sweep, adminLogin]) {
      if (only.length ? only.includes(part.name) && (part !== adminLogin || only.length === 1) : part !== adminLogin) await part(b);
    }
  } finally {
    await b.close();
  }
  console.log(`\n${results.filter(Boolean).length}/${results.length} passed`);
})().catch((e) => { console.error(e); process.exit(1); });
