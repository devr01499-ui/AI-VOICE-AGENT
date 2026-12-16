import { test, expect, type Page, type Route } from '@playwright/test';

/**
 * Sign-up form checks (owner request 2026-12-15):
 *  - no sample text inside any login / sign-up box
 *  - every country code, in a smooth searchable dropdown; the number is checked for that country
 *  - email format and typo hints; the server's "cannot receive mail" answer is shown
 *  - "resend verification link" for an account that was never confirmed
 * Every request that leaves the local dev server is stubbed.
 */

const json = (route: Route, status: number, body: unknown) =>
  route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });

interface Captured { url: string; method: string; body: any }

async function stubNetwork(page: Page, handlers: Record<string, (route: Route, body: any) => unknown> = {}): Promise<Captured[]> {
  const seen: Captured[] = [];
  await page.route(/^https?:\/\/(?!localhost|127\.0\.0\.1)/, async (route) => {
    const req = route.request();
    const url = req.url();
    let body: any = null;
    try { body = req.postDataJSON(); } catch { body = req.postData(); }
    seen.push({ url, method: req.method(), body });
    for (const [fragment, handler] of Object.entries(handlers)) {
      if (url.includes(fragment)) return handler(route, body);
    }
    if (url.split('?')[0].endsWith('.js')) return route.fulfill({ status: 200, contentType: 'text/javascript', body: '' });
    return json(route, 200, { success: true, data: {} });
  });
  return seen;
}

async function openAuth(page: Page, path: string) {
  await page.goto(path);
  await expect(page.getByRole('heading', { name: /Welcome Back|Create Workspace/ })).toBeVisible({ timeout: 30_000 });
}

const signupOk = {
  '/api/v2/user/validate-signup': (route: Route, body: any) =>
    json(route, 200, { success: true, data: { normalizedEmail: String(body.email).trim().toLowerCase(), normalizedContactNumber: body.contactNumber, valid: true } }),
  '/api/v2/user/consent': (route: Route) => json(route, 200, { success: true, data: { recorded: true } }),
  '/auth/v1/signup': (route: Route, body: any) =>
    json(route, 200, { id: '11111111-1111-4111-8111-111111111111', aud: 'authenticated', email: body.email, user_metadata: body.data, app_metadata: {}, identities: [], created_at: new Date().toISOString() }),
};

async function chooseCountry(page: Page, search: string, name: string) {
  await page.getByTestId('country-code-button').click();
  const box = page.getByRole('combobox', { name: 'Search country or code' });
  await expect(box).toBeFocused();
  await box.fill(search);
  await page.getByRole('option', { name: new RegExp(name) }).first().click();
}

test.describe('Login and sign-up boxes', () => {
  test('no sample text inside any box (sign in, sign up, forgot password)', async ({ page }) => {
    await stubNetwork(page);
    await openAuth(page, '/login');
    const placeholders = () => page.locator('form input:not([aria-hidden="true"] input)').evaluateAll((els) =>
      els.filter((e) => (e as HTMLElement).offsetParent !== null).map((e) => (e as HTMLInputElement).placeholder));
    expect((await placeholders()).filter(Boolean)).toEqual([]);
    await page.getByRole('button', { name: 'Sign Up' }).click();
    await expect(page.getByLabel('Full Name', { exact: true })).toBeVisible();
    expect((await placeholders()).filter(Boolean)).toEqual([]);
    await page.getByRole('button', { name: 'Sign In' }).first().click();
    await page.getByRole('button', { name: 'Forgot password?' }).click();
    expect((await placeholders()).filter(Boolean)).toEqual([]);
    await expect(page.getByText(/John Doe|you@company\.com|98765 43210/)).toHaveCount(0);
  });
});

test.describe('Country code dropdown', () => {
  test('lists every country, searches by name or code, and the number is checked for that country', async ({ page }) => {
    const seen = await stubNetwork(page, signupOk);
    await openAuth(page, '/signup');
    await expect(page.getByTestId('country-code-button')).toContainText('+91');

    await page.getByTestId('country-code-button').click();
    const options = page.getByRole('option');
    expect(await options.count()).toBeGreaterThanOrEqual(240);
    await expect(options.first()).toContainText('India');
    // Search by dial code, pick with the keyboard.
    await page.getByRole('combobox', { name: 'Search country or code' }).fill('+971');
    await expect(options.first()).toContainText('United Arab Emirates');
    await page.keyboard.press('Enter');
    await expect(page.getByRole('listbox')).toHaveCount(0);
    await expect(page.getByTestId('country-code-button')).toContainText('+971');
    await expect(page.getByLabel('Contact Number', { exact: true })).toBeFocused();

    // Wrong length for the UAE: refused under the field, nothing sent.
    await page.getByLabel('Full Name', { exact: true }).fill('Asha Verma');
    await page.getByLabel('Contact Number', { exact: true }).fill('50 123');
    await page.getByLabel('Email Address', { exact: true }).fill('asha@company.in');
    await page.locator('#auth-password').fill('Str0ngPass99');
    await page.getByRole('button', { name: /Create Account/ }).click();
    await expect(page.getByText(/valid United Arab Emirates number/)).toBeVisible();
    expect(seen.filter((r) => r.url.includes('validate-signup'))).toHaveLength(0);

    // The United Kingdom by name; a correct number goes through as E.164 with the country.
    await chooseCountry(page, 'united king', 'United Kingdom');
    await expect(page.getByTestId('country-code-button')).toContainText('+44');
    await page.getByLabel('Contact Number', { exact: true }).fill('7911 123456');
    await expect(page.getByText('Valid number: +447911123456')).toBeVisible();
    await page.getByRole('button', { name: /Create Account/ }).click();
    await page.locator('label', { hasText: 'Terms and Conditions' }).getByRole('checkbox').check();
    await page.locator('label', { hasText: 'explicit consent' }).getByRole('checkbox').check();
    await page.getByRole('button', { name: /I Agree & Create Account/ }).click();
    await expect(page.getByText(/verification link has been sent/i)).toBeVisible();
    const validate = seen.find((r) => r.url.includes('validate-signup'))!;
    expect(validate.body.contactNumber).toBe('+447911123456');
    expect(validate.body.contactCountry).toBe('GB');
    const signup = seen.find((r) => r.url.includes('/auth/v1/signup'))!;
    expect(signup.body.data.contact_number).toBe('+447911123456');
  });

  test('pasting a number with + picks its country; India keeps the 6-9 mobile rule', async ({ page }) => {
    await stubNetwork(page);
    await openAuth(page, '/signup');
    await page.getByLabel('Contact Number', { exact: true }).fill('+1 415 555 2671');
    await expect(page.getByTestId('country-code-button')).toContainText('+1');
    await expect(page.getByText('Valid number: +14155552671')).toBeVisible();

    await chooseCountry(page, 'india', 'India');
    await page.getByLabel('Contact Number', { exact: true }).fill('22 1234 5678');
    await page.getByLabel('Email Address', { exact: true }).click();
    await expect(page.getByText(/valid Indian mobile number/)).toBeVisible();
    await page.getByLabel('Contact Number', { exact: true }).fill('9876543210');
    await page.getByLabel('Email Address', { exact: true }).click();
    await expect(page.getByLabel('Contact Number', { exact: true })).toHaveValue('98765 43210');
    await expect(page.getByText('Valid number: +919876543210')).toBeVisible();
  });

  test('account type dropdown opens smoothly and its choice is saved with the account', async ({ page }) => {
    const seen = await stubNetwork(page, signupOk);
    await openAuth(page, '/signup');
    await page.getByLabel('Account Type', { exact: true }).click();
    await expect(page.getByRole('option')).toHaveCount(3);
    await page.getByRole('option', { name: 'Agency / Partner' }).click();
    await expect(page.getByLabel('Account Type', { exact: true })).toContainText('Agency / Partner');
    await page.getByLabel('Full Name', { exact: true }).fill('Asha Verma');
    await page.getByLabel('Contact Number', { exact: true }).fill('98765 43210');
    await page.getByLabel('Email Address', { exact: true }).fill('asha@company.in');
    await page.locator('#auth-password').fill('Str0ngPass99');
    await page.getByRole('button', { name: /Create Account/ }).click();
    await page.locator('label', { hasText: 'Terms and Conditions' }).getByRole('checkbox').check();
    await page.locator('label', { hasText: 'explicit consent' }).getByRole('checkbox').check();
    await page.getByRole('button', { name: /I Agree & Create Account/ }).click();
    await expect(page.getByText(/verification link has been sent/i)).toBeVisible();
    expect(seen.find((r) => r.url.includes('/auth/v1/signup'))!.body.data.account_type_selected).toBe('Agency');
  });

  test('the country button is built once (it used to be rebuilt just after it appeared, losing a fast tap)', async ({ page }) => {
    await page.addInitScript(() => {
      const w = window as any;
      w.__countryButtonInserts = 0;
      w.__countryButtonRemovals = 0;
      const matches = (n: Node) => n instanceof HTMLElement && (n.matches('[data-testid=country-code-button]') || !!n.querySelector('[data-testid=country-code-button]'));
      new MutationObserver((ms) => {
        for (const m of ms) {
          m.addedNodes.forEach((n) => { if (matches(n)) w.__countryButtonInserts++; });
          m.removedNodes.forEach((n) => { if (matches(n)) w.__countryButtonRemovals++; });
        }
      }).observe(document, { childList: true, subtree: true });
    });
    await stubNetwork(page);
    await openAuth(page, '/signup');
    await expect(page.getByTestId('country-code-button')).toBeVisible();
    await page.waitForTimeout(1500);
    expect(await page.evaluate(() => [(window as any).__countryButtonInserts, (window as any).__countryButtonRemovals])).toEqual([1, 0]);
    // Toggle: the button opens and closes the list.
    await page.getByTestId('country-code-button').click();
    await expect(page.getByRole('listbox')).toBeVisible();
    await page.getByTestId('country-code-button').click();
    await expect(page.getByRole('listbox')).toHaveCount(0);
  });

  for (const [name, width, height] of [['1440', 1440, 900], ['390', 390, 844]] as const) {
    test(`country list fits the screen at ${width}px`, async ({ page }) => {
      await page.setViewportSize({ width, height });
      await stubNetwork(page);
      await openAuth(page, '/signup');
      await page.getByTestId('country-code-button').click();
      await page.getByRole('combobox', { name: 'Search country or code' }).fill('uni');
      const panel = page.getByRole('listbox');
      await expect(panel).toBeVisible();
      // Names that start with the search come first ("United ...", not "Réunion").
      await expect(page.getByRole('option').first()).toContainText('United Arab Emirates');
      const box = (await panel.boundingBox())!;
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(width + 1);
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(overflow).toBeLessThanOrEqual(1);
      await page.screenshot({ path: `../docs/proof/auth-signup/country-picker-${name}.png` });
    });
  }
});

test.describe('Email checks', () => {
  test('format is checked when leaving the box, and common typos get a one-click fix', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await stubNetwork(page);
    await openAuth(page, '/signup');
    const email = page.getByLabel('Email Address', { exact: true });
    await email.fill('asha@company');
    await page.getByLabel('Full Name', { exact: true }).click();
    await expect(page.getByText('Please enter a valid email address, like name@example.com.')).toBeVisible();
    await email.fill('asha@gmial.com');
    await expect(page.getByText('Please enter a valid email address')).toHaveCount(0);
    await page.getByRole('button', { name: 'asha@gmail.com' }).click();
    await expect(email).toHaveValue('asha@gmail.com');
    await expect(page.getByText(/Did you mean/)).toHaveCount(0);
    await page.getByLabel('Full Name', { exact: true }).fill('Asha Verma');
    await page.getByLabel('Contact Number', { exact: true }).fill('98765 43210');
    await page.locator('#auth-password').fill('Str0ngPass99');
    await page.screenshot({ path: '../docs/proof/auth-signup/signup-form-1440.png' });
  });

  test('an address whose domain cannot receive mail is refused with a clear message', async ({ page }) => {
    const seen = await stubNetwork(page, {
      '/api/v2/user/validate-signup': (route) => json(route, 400, {
        success: false,
        code: 'EMAIL_DOMAIN_NO_MAIL',
        error: 'This email address cannot receive mail: its domain does not exist or does not accept email. Please check it for typos.',
      }),
    });
    await openAuth(page, '/signup');
    await page.getByLabel('Full Name', { exact: true }).fill('Asha Verma');
    await page.getByLabel('Contact Number', { exact: true }).fill('98765 43210');
    await page.getByLabel('Email Address', { exact: true }).fill('asha@no-such-domain-xyz.in');
    await page.locator('#auth-password').fill('Str0ngPass99');
    await page.getByRole('button', { name: /Create Account/ }).click();
    await page.locator('label', { hasText: 'Terms and Conditions' }).getByRole('checkbox').check();
    await page.locator('label', { hasText: 'explicit consent' }).getByRole('checkbox').check();
    await page.getByRole('button', { name: /I Agree & Create Account/ }).click();
    await expect(page.getByText(/cannot receive mail/)).toBeVisible();
    expect(seen.filter((r) => r.url.includes('/auth/v1/signup'))).toHaveLength(0);
  });

  test('an unconfirmed account can ask for the verification link again (once a minute)', async ({ page }) => {
    const seen = await stubNetwork(page, {
      '/auth/v1/token': (route) => json(route, 400, { code: 400, error_code: 'email_not_confirmed', msg: 'Email not confirmed' }),
      '/auth/v1/resend': (route) => json(route, 200, {}),
    });
    await openAuth(page, '/login');
    await page.getByLabel('Email Address', { exact: true }).fill('Asha@Company.in');
    await page.locator('#auth-password').fill('Str0ngPass99');
    await page.getByRole('button', { name: /Sign In to Dashboard/ }).click();
    await expect(page.getByText(/confirm your email first/i)).toBeVisible();
    await page.getByRole('button', { name: 'Resend verification link' }).click();
    await expect(page.getByText(/new verification link is on its way/)).toBeVisible();
    await expect(page.getByRole('button', { name: /Resend link in \d+s/ })).toBeDisabled();
    const resend = seen.filter((r) => r.url.includes('/auth/v1/resend'));
    expect(resend).toHaveLength(1);
    expect(resend[0].body.email).toBe('asha@company.in');
    expect(resend[0].body.type).toBe('signup');
  });
});

test.describe('One mobile number, one account', () => {
  const TAKEN = 'This mobile number is already linked to another Claritiy account. Each mobile number can be used for one account only. Sign in to that account, or use a different mobile number.';
  const refuseNumber = {
    '/api/v2/user/validate-signup': (route: Route) => json(route, 409, { success: false, code: 'DUPLICATE_CONTACT_NUMBER', error: TAKEN, message: TAKEN }),
  };
  async function tryToSignUp(page: Page) {
    await page.getByLabel('Full Name', { exact: true }).fill('Asha Verma');
    await page.getByLabel('Contact Number', { exact: true }).fill('98765 43210');
    await page.getByLabel('Email Address', { exact: true }).fill('asha.second@gmail.com');
    await page.locator('#auth-password').fill('Str0ngPass99');
    await page.getByRole('button', { name: /Create Account/ }).click();
    await page.locator('label', { hasText: 'Terms and Conditions' }).getByRole('checkbox').check();
    await page.locator('label', { hasText: 'explicit consent' }).getByRole('checkbox').check();
    await page.getByRole('button', { name: /I Agree & Create Account/ }).click();
  }

  test('a number already on another account opens a dialog; "Use a different number" clears the field', async ({ page }) => {
    const seen = await stubNetwork(page, refuseNumber);
    await openAuth(page, '/signup');
    await tryToSignUp(page);
    const dialog = page.getByRole('alertdialog', { name: 'This mobile number is already registered' });
    await expect(dialog).toBeVisible();
    await expect(dialog).toHaveCSS('opacity', '1'); // the open animation has finished
    await expect(dialog).toContainText('one account only');
    await expect(dialog).not.toContainText('@');
    expect(seen.filter((r) => r.url.includes('/auth/v1/signup'))).toHaveLength(0);
    await page.screenshot({ path: '../docs/proof/auth-signup/duplicate-number-dialog-1440.png' });
    await dialog.getByRole('button', { name: 'Use a different number' }).click();
    await expect(dialog).toHaveCount(0);
    await expect(page.getByLabel('Contact Number', { exact: true })).toHaveValue('');
    await expect(page.getByLabel('Contact Number', { exact: true })).toBeFocused();
    await expect(page.getByLabel('Full Name', { exact: true })).toHaveValue('Asha Verma');
  });

  test('"Sign in instead" goes to the sign-in form; the dialog works on a phone too', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await stubNetwork(page, refuseNumber);
    await openAuth(page, '/signup');
    await tryToSignUp(page);
    const dialog = page.getByRole('alertdialog', { name: 'This mobile number is already registered' });
    await expect(dialog).toBeVisible();
    await expect(dialog).toHaveCSS('opacity', '1'); // the open animation has finished
    await page.screenshot({ path: '../docs/proof/auth-signup/duplicate-number-dialog-390.png' });
    await dialog.getByRole('button', { name: 'Sign in instead' }).click();
    await expect(dialog).toHaveCount(0);
    await expect(page.getByRole('heading', { name: 'Welcome Back' })).toBeVisible();
    await expect(page.getByRole('button', { name: /Sign In to Dashboard/ })).toBeVisible();
  });
});
