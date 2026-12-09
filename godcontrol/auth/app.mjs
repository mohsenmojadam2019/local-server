import crypto from 'node:crypto';
import express from 'express';
import { saveConsentGrant } from './consent.mjs';
import { hashToken } from './account-store.mjs';
import { esc, layout, loginForm, pickLang, strings } from './pages.mjs';

export const IP_FAIL_LIMIT = 30;          // failed sign-ins per IP per window
export const IP_EMAIL_FAIL_LIMIT = 8;     // failed sign-ins per IP+username per window
export const FAIL_WINDOW_SECONDS = 15 * 60;

export const CSP = "default-src 'self'; script-src 'self'; style-src 'unsafe-inline'; img-src 'self' data:; form-action 'self'; frame-ancestors 'none'; base-uri 'none'";

function parseCookies(header) {
  const out = {};
  for (const part of String(header || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

export function createLimiter(redis, prefix = 'godcontrol:auth:limit:') {
  return {
    async count(key) { return Number(await redis.get(prefix + key) || 0); },
    async blocked(key, limit) { return Number(await redis.get(prefix + key) || 0) >= limit; },
    async fail(key, seconds = FAIL_WINDOW_SECONDS) {
      const n = await redis.incr(prefix + key);
      if (n === 1) await redis.expire(prefix + key, seconds);
      return n;
    },
    async clear(key) { await redis.del(prefix + key); },
  };
}

/** Device-flow page sources for oidc-provider (rendered in the same bilingual style). */
export function deviceFlowSources() {
  const langOf = (ctx) => pickLang({ query: ctx.query, headers: ctx.headers });
  const field = (form, name) => (String(form).match(new RegExp('name="' + name + '" value="([^"]*)"')) || [])[1];
  const actionOf = (form) => (String(form).match(/action="([^"]+)"/) || [])[1];
  return {
    async userCodeInputSource(ctx, form, _out, err) {
      const lang = langOf(ctx); const s = strings(lang);
      let msg = `<p class="muted">${esc(s.deviceLead)}</p>`;
      if (err && (err.userCode || err.name === 'NoCodeError')) msg = `<p class="error">${esc(s.deviceBadCode)}</p>`;
      else if (err && err.name === 'AbortedError') msg = `<p class="error">${esc(s.deviceAborted)}</p>`;
      else if (err) msg = `<p class="error">${esc(s.deviceError)}</p>`;
      const action = actionOf(form); const xsrf = field(form, 'xsrf');
      const body = action && xsrf
        ? `<form method="post" action="${esc(action)}"><input type="hidden" name="xsrf" value="${esc(xsrf)}">`
          + `<label for="user_code">${esc(s.deviceCode)}</label><input id="user_code" class="codein" name="user_code" autocomplete="off" autocapitalize="characters" spellcheck="false" required maxlength="16" placeholder="XXXX-XXXX" autofocus>`
          + `<button type="submit">${esc(s.continue)}</button></form>`
        : form + `<button type="submit" form="op.deviceInputForm">${esc(s.continue)}</button>`;
      ctx.type = 'html';
      ctx.body = layout(s.deviceTitle, `<h1>${esc(s.deviceTitle)}</h1>${msg}${body}`, lang);
    },
    async userCodeConfirmSource(ctx, form, client, _deviceInfo, userCode) {
      const lang = langOf(ctx); const s = strings(lang);
      const action = actionOf(form); const xsrf = field(form, 'xsrf'); const code = field(form, 'user_code');
      const hidden = `<input type="hidden" name="xsrf" value="${esc(xsrf)}"><input type="hidden" name="user_code" value="${esc(code)}">`;
      const body = `<h1>${esc(s.deviceTitle)}</h1>`
        + `<p><strong><bdi>${esc(client?.clientName || client?.clientId || '')}</bdi></strong></p>`
        + `<p>${esc(s.deviceConfirmLead)}</p><span class="code">${esc(userCode)}</span>`
        + `<p class="muted">${esc(s.deviceWarn)}</p>`
        + `<form method="post" action="${esc(action)}">${hidden}<input type="hidden" name="confirm" value="yes"><button type="submit" autofocus>${esc(s.continue)}</button></form>`
        + `<form method="post" action="${esc(action)}">${hidden}<input type="hidden" name="abort" value="yes"><button class="link" type="submit">${esc(s.abort)}</button></form>`;
      ctx.type = 'html';
      ctx.body = layout(s.deviceTitle, body, lang);
    },
    async successSource(ctx) {
      const lang = langOf(ctx); const s = strings(lang);
      ctx.type = 'html';
      ctx.body = layout(s.deviceTitle, `<h1>${esc(s.deviceTitle)}</h1><p class="ok">${esc(s.deviceSuccess)}</p>`, lang);
    },
    async renderError(ctx, _out, _error) {
      const lang = langOf(ctx); const s = strings(lang);
      ctx.type = 'html';
      ctx.body = layout(s.errorTitle, `<h1>${esc(s.errorTitle)}</h1><p>${esc(s.errorBody)}</p>`, lang);
    },
  };
}

/** Open self-registration is off unless GODCONTROL_ALLOW_REGISTER is explicitly true. */
export function registrationAllowed(env = process.env) {
  return /^(1|true|yes|on)$/i.test(String(env.GODCONTROL_ALLOW_REGISTER || '').trim());
}

export function createAuthApp({ provider, accounts, redis, formSecret, now = () => Date.now(), allowRegister = registrationAllowed() }) {
  if (!formSecret || formSecret.length < 32) throw new Error('OIDC_FORM_SECRET must be at least 32 characters');
  const limiter = createLimiter(redis);
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);
  const formBody = express.urlencoded({ extended: false, limit: '32kb' });

  app.use((req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Content-Security-Policy', CSP);
    const q = String(req.query?.lang || '');
    if (q === 'fa' || q === 'en') res.append('Set-Cookie', `gc_lang=${q}; Path=/; Max-Age=31536000; SameSite=Lax; Secure`);
    next();
  });

  const tokenFor = (value) => crypto.createHmac('sha256', formSecret).update(String(value)).digest('base64url');
  const verifyToken = (value, token) => {
    const expected = Buffer.from(tokenFor(value));
    const actual = Buffer.from(String(token || ''));
    return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
  };
  const safeReturnTo = (value) => {
    const v = String(value || '');
    return /^\/interaction\/[A-Za-z0-9_-]+$/.test(v) ? v : '/';
  };
  const ipOf = (req) => String(req.ip || 'unknown');
  const emailOf = (req) => String(req.body?.email || '').trim().toLowerCase().slice(0, 254);

  /** Shared username/password check with IP, IP+username and per-account lockout. */
  async function checkCredentials(req) {
    const ip = ipOf(req); const email = emailOf(req);
    const ipKey = 'ip:' + ip; const pairKey = 'pair:' + ip + ':' + hashToken(email);
    if (await limiter.blocked(ipKey, IP_FAIL_LIMIT) || await limiter.blocked(pairKey, IP_EMAIL_FAIL_LIMIT)) {
      return { status: 429, error: 'tooMany' };
    }
    const result = await accounts.verifyCredentials(email, String(req.body?.password || ''));
    if (result?.account) { await limiter.clear(pairKey); return { account: result.account }; }
    await limiter.fail(ipKey); await limiter.fail(pairKey);
    if (result?.locked) return { status: 429, error: 'locked' };
    return { status: 401, error: 'badCredentials' };
  }

  app.get('/', (req, res) => {
    const lang = pickLang(req); const s = strings(lang);
    res.type('html').send(layout(s.brand, `<h1>${esc(s.brand)}</h1><p>${esc(s.homeLead)}</p><p class="muted">${esc(s.homeWarn)}</p>`
      + `<div class="links"><a href="/login">${esc(s.signIn)}</a><a href="/device">${esc(s.deviceTitle)}</a></div>`, lang));
  });

  app.get('/health', async (_req, res) => {
    try { await redis.ping(); res.json({ ok: true, service: 'godcontrol-auth' }); }
    catch { res.status(503).json({ ok: false }); }
  });

  // ---- OAuth interaction (ChatGPT connector, device enrollment) ----
  app.get('/interaction/:uid', async (req, res, next) => {
    try {
      const details = await provider.interactionDetails(req, res);
      const { uid, prompt, params } = details;
      const client = await provider.Client.find(params.client_id);
      const lang = pickLang(req); const s = strings(lang);
      const csrf = tokenFor(uid);

      if (prompt.name === 'login') {
        const register = '/register?return_to=' + encodeURIComponent('/interaction/' + uid);
        const registerLink = allowRegister ? `<a href="${esc(register)}">${esc(s.createAccount)}</a>` : '';
        const extra = `<div class="links">${registerLink}<a href="/interaction/${esc(uid)}/abort">${esc(s.cancel)}</a></div>`;
        return res.type('html').send(layout(s.signInTitle, loginForm({
          action: `/interaction/${uid}/login`, csrf, lang, clientName: client?.clientName || 'OpenAI client', extra,
        }), lang));
      }

      if (prompt.name === 'consent') {
        const scopes = [
          ...(prompt.details.missingOIDCScope || []),
          ...Object.values(prompt.details.missingResourceScopes || {}).flat(),
        ];
        const items = scopes.map((x) => '<li dir="ltr"><code>' + esc(x) + '</code></li>').join('');
        return res.type('html').send(layout(s.authorizeTitle, `
          <h1>${esc(s.authorizeTitle)}</h1>
          <p><strong><bdi>${esc(client?.clientName || 'OpenAI client')}</bdi></strong></p>
          <p>${esc(s.authorizeLead)}</p>
          <ul>${items || '<li>' + esc(s.continueExisting) + '</li>'}</ul>
          <form method="post" action="/interaction/${esc(uid)}/confirm">
            <input type="hidden" name="csrf" value="${esc(csrf)}"><input type="hidden" name="lang" value="${esc(lang)}">
            <button type="submit">${esc(s.allow)}</button>
          </form>
          <div class="links"><a href="/interaction/${esc(uid)}/abort">${esc(s.cancel)}</a></div>`, lang));
      }

      return res.status(400).type('html').send(layout('Unsupported prompt', '<h1>Unsupported authorization prompt</h1>', lang));
    } catch (error) {
      return next(error);
    }
  });

  app.post('/interaction/:uid/login', formBody, async (req, res, next) => {
    try {
      const details = await provider.interactionDetails(req, res);
      const lang = pickLang(req); const s = strings(lang);
      if (details.prompt.name !== 'login') return res.status(400).send('Invalid interaction');
      if (!verifyToken(details.uid, req.body.csrf)) {
        return res.status(403).type('html').send(layout(s.signInTitle, `<p class="error">${esc(s.invalidForm)}</p>`, lang));
      }
      const outcome = await checkCredentials(req);
      if (!outcome.account) {
        const client = await provider.Client.find(details.params.client_id);
        return res.status(outcome.status).type('html').send(layout(s.signInTitle, loginForm({
          action: `/interaction/${details.uid}/login`, csrf: tokenFor(details.uid), lang,
          error: s[outcome.error], email: emailOf(req), clientName: client?.clientName,
        }), lang));
      }
      return provider.interactionFinished(req, res, {
        login: { accountId: outcome.account.id },
      }, { mergeWithLastSubmission: false });
    } catch (error) {
      return next(error);
    }
  });

  app.post('/interaction/:uid/confirm', formBody, async (req, res, next) => {
    try {
      const details = await provider.interactionDetails(req, res);
      if (details.prompt.name !== 'consent') return res.status(400).send('Invalid interaction');
      if (!verifyToken(details.uid, req.body.csrf)) return res.status(403).send('Invalid form token');
      const grantId = await saveConsentGrant(provider, details);
      return provider.interactionFinished(req, res, {
        consent: details.grantId ? {} : { grantId },
      }, { mergeWithLastSubmission: true });
    } catch (error) {
      return next(error);
    }
  });

  app.get('/interaction/:uid/abort', async (req, res, next) => {
    try {
      await provider.interactionFinished(req, res, {
        error: 'access_denied',
        error_description: 'Authorization cancelled by user',
      }, { mergeWithLastSubmission: false });
    } catch (error) {
      next(error);
    }
  });

  // ---- Standalone sign-in page (credential check; double-submit CSRF cookie) ----
  const LOGIN_COOKIE = 'gc_login_csrf';
  function loginPage(req, res, { status = 200, error, email } = {}) {
    const lang = pickLang(req); const s = strings(lang);
    const nonce = crypto.randomBytes(24).toString('base64url');
    res.append('Set-Cookie', `${LOGIN_COOKIE}=${nonce}; Path=/login; HttpOnly; Secure; SameSite=Strict; Max-Age=1800`);
    return res.status(status).type('html').send(layout(s.signInTitle, loginForm({
      action: '/login', csrf: tokenFor('login:' + nonce), lang, error, email,
      extra: `<div class="links"><a href="/device">${esc(s.deviceTitle)}</a></div>`,
    }), lang));
  }
  app.get('/login', (req, res) => loginPage(req, res));
  app.post('/login', formBody, async (req, res, next) => {
    try {
      const lang = pickLang(req); const s = strings(lang);
      const nonce = parseCookies(req.headers.cookie)[LOGIN_COOKIE];
      if (!nonce || !verifyToken('login:' + nonce, req.body.csrf)) {
        return loginPage(req, res, { status: 403, error: s.invalidForm });
      }
      const outcome = await checkCredentials(req);
      if (!outcome.account) return loginPage(req, res, { status: outcome.status, error: s[outcome.error], email: emailOf(req) });
      res.append('Set-Cookie', `${LOGIN_COOKIE}=; Path=/login; HttpOnly; Secure; SameSite=Strict; Max-Age=0`);
      return res.type('html').send(layout(s.signedIn, `<h1>${esc(s.signedIn)}</h1>`
        + `<p class="ok">${esc(s.account)}: <bdi dir="ltr">${esc(outcome.account.email)}</bdi></p><p>${esc(s.signedInLead)}</p>`, lang));
    } catch (error) {
      return next(error);
    }
  });

  // ---- One-time password setup / reset link ----
  function setupForm(lang, token, { error, email } = {}) {
    const s = strings(lang);
    return `<h1>${esc(s.setupTitle)}</h1>`
      + (email ? `<p>${esc(s.account)}: <bdi dir="ltr">${esc(email)}</bdi></p>` : '')
      + `<p class="muted">${esc(s.setupLead)}</p>`
      + (error ? `<p class="error" role="alert">${esc(error)}</p>` : '')
      + `<form method="post" action="/setup-password">`
      + `<input type="hidden" name="token" value="${esc(token)}"><input type="hidden" name="lang" value="${esc(lang)}">`
      + `<input type="hidden" name="csrf" value="${esc(tokenFor('setup:' + hashToken(token)))}">`
      + (email ? `<input type="email" name="username" value="${esc(email)}" autocomplete="username" hidden readonly>` : '')
      + `<label for="password">${esc(s.newPassword)}</label><input id="password" name="password" type="password" autocomplete="new-password" minlength="12" maxlength="256" required>`
      + `<label for="confirm">${esc(s.confirmPassword)}</label><input id="confirm" name="confirm" type="password" autocomplete="new-password" minlength="12" maxlength="256" required>`
      + `<button type="submit">${esc(s.setupSave)}</button></form>`;
  }
  app.get('/setup-password', async (req, res, next) => {
    try {
      const lang = pickLang(req); const s = strings(lang);
      const token = String(req.query.token || '');
      const info = await accounts.inspectPasswordSetupToken(token);
      if (!info) return res.status(410).type('html').send(layout(s.setupTitle, `<h1>${esc(s.setupTitle)}</h1><p class="error">${esc(s.setupInvalid)}</p>`, lang));
      return res.type('html').send(layout(s.setupTitle, setupForm(lang, token, { email: info.account.email }), lang,
        { switchHref: (other) => '?lang=' + other + '&token=' + encodeURIComponent(token) }));
    } catch (error) {
      return next(error);
    }
  });
  app.post('/setup-password', formBody, async (req, res, next) => {
    try {
      const lang = pickLang(req); const s = strings(lang);
      const token = String(req.body.token || '');
      const ipKey = 'setup:' + ipOf(req);
      if (await limiter.blocked(ipKey, 20)) return res.status(429).type('html').send(layout(s.setupTitle, `<p class="error">${esc(s.tooMany)}</p>`, lang));
      if (!verifyToken('setup:' + hashToken(token), req.body.csrf)) {
        await limiter.fail(ipKey, 3600);
        return res.status(403).type('html').send(layout(s.setupTitle, `<p class="error">${esc(s.invalidForm)}</p>`, lang));
      }
      const info = await accounts.inspectPasswordSetupToken(token);
      if (!info) {
        await limiter.fail(ipKey, 3600);
        return res.status(410).type('html').send(layout(s.setupTitle, `<h1>${esc(s.setupTitle)}</h1><p class="error">${esc(s.setupInvalid)}</p>`, lang));
      }
      const password = String(req.body.password || '');
      if (password !== String(req.body.confirm || '')) {
        return res.status(400).type('html').send(layout(s.setupTitle, setupForm(lang, token, { error: s.mismatch, email: info.account.email }), lang));
      }
      try {
        const account = await accounts.consumePasswordSetupToken(token, password);
        return res.type('html').send(layout(s.setupTitle, `<h1>${esc(s.setupTitle)}</h1><p class="ok">${esc(s.setupDone)}</p>`
          + `<p>${esc(s.account)}: <bdi dir="ltr">${esc(account.email)}</bdi></p><a class="button" href="/login">${esc(s.signIn)}</a>`, lang));
      } catch (error) {
        const weak = /Password/.test(error.message);
        if (!weak) await limiter.fail(ipKey, 3600);
        return res.status(weak ? 400 : 410).type('html').send(layout(s.setupTitle, weak
          ? setupForm(lang, token, { error: s.weak, email: info.account.email })
          : `<h1>${esc(s.setupTitle)}</h1><p class="error">${esc(s.setupInvalid)}</p>`, lang));
      }
    } catch (error) {
      return next(error);
    }
  });

  // ---- Registration: closed by default (GODCONTROL_ALLOW_REGISTER=true reopens it) ----
  // Note: this is end-user sign-up only. OAuth dynamic client registration
  // (RFC 7591, used by ChatGPT) is oidc-provider's /reg endpoint and is unaffected.
  app.all(['/register', '/register/*', '/signup', '/sign-up'], (req, res, next) => {
    if (allowRegister && req.path === '/register') return next();
    const lang = pickLang(req); const s = strings(lang);
    if (/application\/json/i.test(String(req.headers.accept || '')) && !/text\/html/i.test(String(req.headers.accept || ''))) {
      return res.status(403).json({ error: 'registration_closed', error_description: strings('en').registerClosed });
    }
    return res.status(403).type('html').send(layout(s.registerTitle, `<h1>${esc(s.registerTitle)}</h1><p class="error">${esc(s.registerClosed)}</p>`
      + `<div class="links"><a href="/login">${esc(s.signIn)}</a></div>`, lang));
  });

  app.get('/register', (req, res) => {
    const lang = pickLang(req); const s = strings(lang);
    const returnTo = safeReturnTo(req.query.return_to);
    const csrf = tokenFor('register:' + returnTo);
    res.type('html').send(layout(s.registerTitle, `
      <h1>${esc(s.registerTitle)}</h1>
      <form method="post" action="/register">
        <input type="hidden" name="return_to" value="${esc(returnTo)}">
        <input type="hidden" name="csrf" value="${esc(csrf)}"><input type="hidden" name="lang" value="${esc(lang)}">
        <label for="name">${esc(s.name)}</label><input id="name" name="name" maxlength="120" required>
        <label for="email">${esc(s.email)}</label><input id="email" name="email" type="email" autocomplete="username" required>
        <label for="password">${esc(s.password)}</label><input id="password" name="password" type="password" autocomplete="new-password" minlength="12" maxlength="256" required>
        <button type="submit">${esc(s.createAccount)}</button>
      </form>
      <p class="muted">${esc(s.registerHint)}</p>`, lang));
  });

  app.post('/register', formBody, async (req, res) => {
    const lang = pickLang(req); const s = strings(lang);
    const returnTo = safeReturnTo(req.body.return_to);
    if (!verifyToken('register:' + returnTo, req.body.csrf)) return res.status(403).send('Invalid form token');
    const ipKey = 'register:' + ipOf(req);
    if (await limiter.blocked(ipKey, 5)) return res.status(429).send('Too many registrations');
    await limiter.fail(ipKey, 3600);
    try {
      await accounts.create({ email: req.body.email, password: req.body.password, name: req.body.name });
      return res.redirect(303, returnTo);
    } catch (error) {
      const message = /already exists/i.test(error.message) ? s.exists : s.registerFail;
      return res.status(400).type('html').send(layout(s.registerTitle, `<h1>${esc(s.registerTitle)}</h1><p class="error">${esc(message)}</p>`
        + `<p><a href="/register?return_to=${encodeURIComponent(returnTo)}">${esc(s.tryAgain)}</a></p>`, lang));
    }
  });

  app.use(provider.callback());
  app.use((error, req, res, _next) => {
    console.error('Authorization error:', {
      name: error?.name, message: error?.message, error: error?.error,
      description: error?.error_description, statusCode: error?.statusCode,
    });
    if (res.headersSent) return;
    const lang = pickLang(req); const s = strings(lang);
    const stale = error?.name === 'SessionNotFound';
    return res.status(stale ? 400 : 500).type('html').send(layout(stale ? s.expiredTitle : s.errorTitle,
      `<h1>${esc(stale ? s.expiredTitle : s.errorTitle)}</h1><p>${esc(stale ? s.expiredBody : s.errorBody)}</p>`, lang));
  });

  return app;
}
