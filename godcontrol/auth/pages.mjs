// Bilingual (Persian / English), RTL-aware page templates for the GodControl
// authorization server. No external fonts, scripts or images (strict CSP).

export function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, (ch) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[ch]);
}

const STRINGS = {
  fa: {
    dir: 'rtl',
    brand: 'گادکنترل',
    signInTitle: 'ورود به گادکنترل',
    signInLead: 'برای ادامه، با نام کاربری (ایمیل) و رمز عبور خود وارد شوید.',
    connecting: 'درخواست‌دهنده',
    email: 'نام کاربری (ایمیل)',
    password: 'رمز عبور',
    newPassword: 'رمز عبور جدید',
    confirmPassword: 'تکرار رمز عبور',
    signIn: 'ورود',
    cancel: 'انصراف',
    createAccount: 'ساخت حساب',
    badCredentials: 'نام کاربری یا رمز عبور نادرست است.',
    locked: 'به دلیل تلاش‌های ناموفق زیاد، ورود موقتاً قفل شده است. چند دقیقه دیگر دوباره امتحان کنید.',
    tooMany: 'تلاش بیش از حد. چند دقیقه دیگر دوباره امتحان کنید.',
    invalidForm: 'فرم منقضی یا نامعتبر است. صفحه را دوباره باز کنید.',
    authorizeTitle: 'اجازه دسترسی',
    authorizeLead: 'به این برنامه اجازه می‌دهید با این دسترسی‌ها کار کند؟',
    allow: 'اجازه می‌دهم',
    continueExisting: 'ادامه مجوز قبلی',
    setupTitle: 'تعیین رمز عبور',
    setupLead: 'یک رمز عبور یکتا و قوی (حداقل ۱۲ کاراکتر) برای این حساب انتخاب کنید. این لینک فقط یک بار و تا یک ساعت معتبر است.',
    setupSave: 'ذخیره رمز عبور',
    setupDone: 'رمز عبور ذخیره شد. اکنون می‌توانید وارد شوید.',
    setupInvalid: 'این لینک نامعتبر، استفاده‌شده یا منقضی است. یک لینک جدید درخواست کنید.',
    mismatch: 'دو رمز عبور یکسان نیستند.',
    weak: 'رمز عبور باید حداقل ۱۲ کاراکتر و غیرتکراری باشد.',
    account: 'حساب',
    signedIn: 'ورود موفق بود.',
    signedInLead: 'نام کاربری و رمز عبور شما درست است. برای اتصال یک دستگاه، دستور اتصال را روی همان دستگاه اجرا کنید.',
    deviceTitle: 'اتصال دستگاه',
    deviceLead: 'کدی را که روی دستگاه نمایش داده شده وارد کنید.',
    deviceCode: 'کد دستگاه',
    continue: 'ادامه',
    deviceConfirmLead: 'این کد باید روی دستگاهی که در حال اتصال است نمایش داده شده باشد:',
    deviceWarn: 'اگر این درخواست را شما شروع نکرده‌اید یا کد مطابقت ندارد، انصراف دهید.',
    abort: 'انصراف',
    deviceBadCode: 'کد وارد شده نادرست یا منقضی است.',
    deviceAborted: 'درخواست ورود لغو شد.',
    deviceError: 'خطایی در پردازش درخواست رخ داد.',
    deviceSuccess: 'دستگاه با موفقیت مجاز شد. می‌توانید این صفحه را ببندید و به ترمینال برگردید.',
    homeLead: 'این سرویس ورود به اتصال‌های گادکنترل (ChatGPT، Codex و دستگاه‌ها) را انجام می‌دهد.',
    homeWarn: 'فقط دسترسی‌هایی را تأیید کنید که خودتان شروع کرده‌اید.',
    registerTitle: 'ساخت حساب گادکنترل',
    name: 'نام',
    registerHint: 'از یک رمز عبور یکتا با حداقل ۱۲ کاراکتر استفاده کنید.',
    exists: 'حسابی با این ایمیل وجود دارد.',
    registerFail: 'ساخت حساب ممکن نشد. فرم را بررسی کنید.',
    tryAgain: 'دوباره امتحان کنید',
    registerClosed: 'ثبت‌نام عمومی بسته است. برای دریافت حساب با مدیر سرویس تماس بگیرید.',
    expiredTitle: 'درخواست منقضی شده',
    expiredBody: 'این درخواست قبلاً انجام شده یا دیگر معتبر نیست. به ChatGPT برگردید و دوباره متصل شوید.',
    errorTitle: 'خطای مجوز',
    errorBody: 'ادامه ممکن نشد. به ChatGPT برگردید و دوباره تلاش کنید.',
    other: 'English',
  },
  en: {
    dir: 'ltr',
    brand: 'GodControl',
    signInTitle: 'Sign in to GodControl',
    signInLead: 'Sign in with your username (email) and password to continue.',
    connecting: 'Requested by',
    email: 'Username (email)',
    password: 'Password',
    newPassword: 'New password',
    confirmPassword: 'Confirm password',
    signIn: 'Sign in',
    cancel: 'Cancel',
    createAccount: 'Create an account',
    badCredentials: 'Username or password is incorrect.',
    locked: 'Sign-in is temporarily locked after too many failed attempts. Try again in a few minutes.',
    tooMany: 'Too many attempts. Try again in a few minutes.',
    invalidForm: 'This form expired or is invalid. Reload the page.',
    authorizeTitle: 'Authorize access',
    authorizeLead: 'Allow this application to use these permissions?',
    allow: 'Allow',
    continueExisting: 'Continue existing authorization',
    setupTitle: 'Set your password',
    setupLead: 'Choose a unique, strong password (at least 12 characters) for this account. This link works once and expires within an hour.',
    setupSave: 'Save password',
    setupDone: 'Password saved. You can sign in now.',
    setupInvalid: 'This link is invalid, already used or expired. Ask for a new one.',
    mismatch: 'The two passwords do not match.',
    weak: 'The password must be at least 12 characters and not a single repeated character.',
    account: 'Account',
    signedIn: 'Signed in successfully.',
    signedInLead: 'Your username and password are correct. To connect a device, run the connect command on that device.',
    deviceTitle: 'Connect a device',
    deviceLead: 'Enter the code shown on your device.',
    deviceCode: 'Device code',
    continue: 'Continue',
    deviceConfirmLead: 'This code should be displayed on the device you are connecting:',
    deviceWarn: 'If you did not start this, or the code does not match, abort.',
    abort: 'Abort',
    deviceBadCode: 'The code is incorrect or expired.',
    deviceAborted: 'The sign-in request was cancelled.',
    deviceError: 'There was an error processing your request.',
    deviceSuccess: 'Device authorized. You can close this page and return to the terminal.',
    homeLead: 'This service signs you in to GodControl connections (ChatGPT, Codex and your devices).',
    homeWarn: 'Only approve access you initiated yourself.',
    registerTitle: 'Create a GodControl account',
    name: 'Name',
    registerHint: 'Use a unique password of at least 12 characters.',
    exists: 'An account with that email already exists.',
    registerFail: 'Could not create the account. Check the form and try again.',
    tryAgain: 'Try again',
    registerClosed: 'Public sign-up is closed. Contact the service administrator to get an account.',
    expiredTitle: 'Authorization request expired',
    expiredBody: 'This request was already completed or is no longer valid. Return to ChatGPT and start a new connection.',
    errorTitle: 'Authorization error',
    errorBody: 'Authorization could not continue. Return to ChatGPT and try again.',
    other: 'فارسی',
  },
};

export function pickLang(req) {
  const q = String(req?.query?.lang || req?.body?.lang || '').toLowerCase();
  if (q === 'fa' || q === 'en') return q;
  const cookie = String(req?.headers?.cookie || '').match(/(?:^|;\s*)gc_lang=(fa|en)/);
  if (cookie) return cookie[1];
  const accept = String(req?.headers?.['accept-language'] || '').toLowerCase();
  if (accept && !accept.startsWith('fa') && /^[a-z]/.test(accept)) return 'en';
  return 'fa';
}

export function strings(lang) { return STRINGS[lang] || STRINGS.fa; }

const CSS = `
:root{color-scheme:light dark;--bg:#f4f6fb;--card:#fff;--ink:#172033;--muted:#667085;--line:#dfe4ee;--accent:#1f3a8a;--err:#b42318;--errbg:#fef3f2;--ok:#05603a;--okbg:#ecfdf3}
@media (prefers-color-scheme:dark){:root{--bg:#0e1320;--card:#161d2e;--ink:#e7ebf3;--muted:#9aa4b8;--line:#2a3449;--accent:#7aa2ff;--errbg:#3a1714;--okbg:#0f2e20}}
*{box-sizing:border-box}
body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;padding:24px 16px;background:var(--bg);color:var(--ink);font:16px/1.6 Vazirmatn,"Vazir",Tahoma,"Segoe UI",system-ui,-apple-system,sans-serif}
main{width:100%;max-width:440px;background:var(--card);border:1px solid var(--line);border-radius:18px;padding:28px 24px;box-shadow:0 12px 34px #1720331a}
.top{display:flex;justify-content:space-between;align-items:center;margin-block-end:12px;font-size:14px;color:var(--muted)}
.brand{font-weight:700;color:var(--ink);letter-spacing:.2px}
h1{font-size:22px;margin:4px 0 8px}
p{margin:8px 0}
label{display:block;margin-block:16px 6px;font-weight:600;font-size:15px}
input{width:100%;padding:12px 14px;font:inherit;color:var(--ink);background:transparent;border:1px solid var(--line);border-radius:10px}
input:focus{outline:2px solid var(--accent);outline-offset:1px;border-color:transparent}
input[type=email],input[type=password],input.ltr,.code{direction:ltr;text-align:left}
.code{font:600 28px/1.2 ui-monospace,Menlo,Consolas,monospace;letter-spacing:4px;text-align:center;display:block;margin:12px 0}
input.codein{text-transform:uppercase;text-align:center;letter-spacing:3px;font-family:ui-monospace,Menlo,Consolas,monospace}
button,.button{display:block;width:100%;margin-block-start:20px;padding:12px 16px;border:0;border-radius:10px;background:var(--accent);color:#fff;font:600 16px/1.4 inherit;font-family:inherit;text-align:center;text-decoration:none;cursor:pointer}
button.link{background:none;color:var(--muted);margin-block-start:8px;font-weight:400}
a{color:var(--accent)}
.muted{color:var(--muted);font-size:14px}
.error{color:var(--err);background:var(--errbg);padding:10px 12px;border-radius:10px}
.ok{color:var(--ok);background:var(--okbg);padding:10px 12px;border-radius:10px}
.links{display:flex;gap:16px;flex-wrap:wrap;margin-block-start:16px;font-size:14px}
ul{padding-inline-start:22px}
`;

export function layout(title, body, lang = 'fa', { switchHref } = {}) {
  const s = strings(lang);
  const other = lang === 'fa' ? 'en' : 'fa';
  const href = switchHref ? switchHref(other) : '?lang=' + other;
  return `<!doctype html><html lang="${lang}" dir="${s.dir}"><head><meta charset="utf-8">`
    + `<meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex">`
    + `<title>${esc(title)}</title><style>${CSS}</style></head><body><main>`
    + `<div class="top"><span class="brand">${esc(s.brand)}</span><a href="${esc(href)}" lang="${other}">${esc(s.other)}</a></div>`
    + body + '</main></body></html>';
}

export function loginForm({ action, csrf, lang, error, email = '', clientName, extra = '' }) {
  const s = strings(lang);
  return `<h1>${esc(s.signInTitle)}</h1>`
    + (clientName ? `<p class="muted">${esc(s.connecting)}: <bdi>${esc(clientName)}</bdi></p>` : `<p class="muted">${esc(s.signInLead)}</p>`)
    + (error ? `<p class="error" role="alert">${esc(error)}</p>` : '')
    + `<form method="post" action="${esc(action)}" autocomplete="on">`
    + `<input type="hidden" name="csrf" value="${esc(csrf)}"><input type="hidden" name="lang" value="${esc(lang)}">`
    + `<label for="email">${esc(s.email)}</label><input id="email" name="email" type="email" inputmode="email" autocomplete="username" autocapitalize="none" spellcheck="false" required maxlength="254" value="${esc(email)}">`
    + `<label for="password">${esc(s.password)}</label><input id="password" name="password" type="password" autocomplete="current-password" required maxlength="256">`
    + `<button type="submit">${esc(s.signIn)}</button></form>` + extra;
}
