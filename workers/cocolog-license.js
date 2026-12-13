// ============================================================
// cocolog-license Worker（2026-12 点検後の修正版）
// 対応：ここログ / 気づきメモ / じこログ / クレームログ / スイート / 育成ログ / きろくのWA
// KV バインディング：COCOLOG_LICENSES（これまでと同じ。保存済みのコードと記録はそのまま使える）
//
// Cloudflare の「設定 → 変数とシークレット」に置くもの（ソースには書かない）
//   STRIPE_WEBHOOK_SECRET … これまでどおり
//   STRIPE_SECRET_KEY     … これまでどおり
//   RESEND_API_KEY        … これまでどおり
//   ADMIN_SECRET          … 【新規・シークレット】管理用の合言葉。32文字以上のランダムな値
//   OWNER_EMAIL           … 【新規・任意】コードの控えと「発行できなかった」知らせを受け取るアドレス
//
// 前の版から変えたこと（点検結果）
//   1. 育成ログ 法人ライセンス（¥168,000）の価格IDの写し間違いを直した（コードが発行されなかった）
//   2. 月額プランを「300日・365日で自動で切れる」から「Stripe で解約されたら止める」に変えた
//   3. 管理用の合言葉をソースから外し、シークレット ADMIN_SECRET に移した
//   4. Stripe が通知を送り直しても、同じ支払いには同じコードを使う（何通も別のコードが届かない）
//   5. メールが送れなかったら失敗として返し、Stripe に送り直してもらう。発行できない支払いはオーナーに知らせる
//   6. Stripe への確認が失敗したときに、金額だけで商品を当て推量しない（同じ ¥9,800 の取り違えを防ぐ）
//   7. コードの乱数を暗号用の乱数にした。Stripe の署名は5分以内のものだけ受け付ける
// ============================================================

// price_id → プラン定義
const PRICE_ID_MAP = {
  'price_1TiUJ9PruEyfVCc2V961xTvz': { app:'kizuki',  plan:'single', maxDevices:0 }, // 気づきメモ ¥2,980
  'price_1TiUOiPruEyfVCc2JIT0Puca': { app:'jikolog', plan:'single', maxDevices:0 }, // じこログ ¥2,980
  'price_1TiUWNPruEyfVCc2PcxGmtiF': { app:'claim',   plan:'single', maxDevices:0 }, // クレームログ ¥2,980
  'price_1TiUYxPruEyfVCc2K5MJK3QT': { app:'suite',   plan:'suite',  maxDevices:0 }, // 安全管理スイート ¥7,800
  'price_1Tm3V4PruEyfVCc26nOTBflN': { app:'ikuseilog',        plan:'personal', maxDevices:3 }, // 育成ログ 個人ライセンス ¥58,000
  'price_1Tm3VtPruEyfVCc29FMPDzeV': { app:'ikuseilog',        plan:'biz_pro',  maxDevices:0 }, // 育成ログ 法人ライセンス ¥168,000
  'price_1Tm3WTPruEyfVCcJ6YzqVTQ8': { app:'ikuseilog_bundle', plan:'biz_pro',  maxDevices:0 }, // 育成ログ＋ここログ 法人セット ¥198,000
  // きろくのWA
  'price_1TnVHnPruEyfVCc27U9adhPz': { app:'kirokuwake', plan:'personal', maxDevices:3 }, // きろくのWA 個人プラン ¥9,800
  'price_1TnVSYPruEyfVCc2EVFBSi3v': { app:'kirokuwake', plan:'biz_sub',  maxDevices:0 }, // きろくのWA 法人サブスク ¥4,980/月
  'price_1TnVTFPruEyfVCc21guHwIgD': { app:'kirokuwake', plan:'biz_pro',  maxDevices:0 }, // きろくのWA 法人買い切り ¥49,800
};

// ここログの古い支払いリンク（価格IDが表に無いもの）だけ、金額で判定する
const AMOUNT_MAP = {
  9800:  { app:'cocolog', plan:'personal', maxDevices:3 },
  4980:  { app:'cocolog', plan:'biz_sub',  maxDevices:0 },
  49800: { app:'cocolog', plan:'biz_pro',  maxDevices:0 },
  7800:  { app:'suite',   plan:'suite',    maxDevices:0 },
};

// 月額プランが解約されたあと、使える日数（引き継ぎや書き出しのための猶予）
const CANCEL_GRACE_DAYS = 14;

const CODE_PREFIX = { cocolog:'CCL', kizuki:'KZK', jikolog:'JKL', claim:'CLM', suite:'STE', ikuseilog:'IKL', ikuseilog_bundle:'IKB', kirokuwake:'KRW' };

const APP_LABEL = { cocolog:'ここログ', kizuki:'気づきメモ', jikolog:'じこログ', claim:'クレームログ', suite:'安全管理スイート', ikuseilog:'育成ログ', ikuseilog_bundle:'育成ログ＋ここログ', kirokuwake:'きろくのWA' };

const PLAN_NAMES = {
  cocolog: { personal:'ここログ 個人プラン(3台まで)', biz_sub:'ここログ 法人サブスク', biz_pro:'ここログ 法人買い切り' },
  kizuki:  { single:'気づきメモ 施設ライセンス' },
  jikolog: { single:'じこログ 施設ライセンス' },
  claim:   { single:'クレームログ 施設ライセンス' },
  suite:   { suite:'安全管理スイート（3本セット）' },
  ikuseilog: { personal:'育成ログ 個人ライセンス', biz_pro:'育成ログ 法人ライセンス' },
  ikuseilog_bundle: { biz_pro:'育成ログ＋ここログ 法人セット' },
  kirokuwake: { personal:'きろくのWA 個人プラン', biz_sub:'きろくのWA 法人サブスク', biz_pro:'きろくのWA 法人買い切り' },
};

// ============================================================
export default {
  async fetch(request, env) {
    if (request.method === 'OPTIONS') return cors();
    if (request.method !== 'POST') return new Response('Method not allowed', { status:405 });

    const bodyText = await request.text();

    const stripeSig = request.headers.get('stripe-signature');
    if (stripeSig) return handleStripeWebhook(bodyText, stripeSig, env);

    let body;
    try { body = JSON.parse(bodyText); } catch(e) { return json({ ok:false, error:'invalid_json' }); }
    if (!body || typeof body !== 'object') return json({ ok:false, error:'invalid_request' });

    if (body.action === 'register') {
      if (!env.ADMIN_SECRET || env.ADMIN_SECRET.length < 32 || !safeEqual(String(body.secret || ''), env.ADMIN_SECRET)) {
        return json({ ok:false, error:'unauthorized' });
      }
      return registerLicense(body, env);
    }

    if (body.action === 'data_write') return handleDataWrite(body, env);
    if (body.action === 'data_read')  return handleDataRead(body, env);

    const { code, deviceId, app = 'cocolog' } = body;
    if (typeof code !== 'string' || typeof deviceId !== 'string' || !code || !deviceId) return json({ ok:false, error:'invalid_request' });
    return activateLicense(code.trim(), deviceId, String(app), env);
  }
};

// ── Stripe Webhook ──
// 受け取るイベント：checkout.session.completed / customer.subscription.deleted
async function handleStripeWebhook(bodyText, signature, env) {
  const valid = await verifyStripeSignature(bodyText, signature, env.STRIPE_WEBHOOK_SECRET);
  if (!valid) return new Response('Invalid signature', { status:400 });

  const event = JSON.parse(bodyText);
  if (event.type === 'checkout.session.completed')    return handleCheckout(event.data.object, env);
  if (event.type === 'customer.subscription.deleted') return handleSubscriptionEnded(event.data.object, env);
  return new Response('OK', { status:200 });
}

async function handleCheckout(session, env) {
  const email = session.customer_details?.email;

  // 同じ支払いの通知が2回目以降なら、前に発行したコードを使う
  const orderKey = `order:${session.id}`;
  const prevRaw  = await env.COCOLOG_LICENSES.get(orderKey);
  let order = prevRaw ? JSON.parse(prevRaw) : null;

  if (!order) {
    // 価格IDで商品を判定する。Stripe に確認できないときは当て推量せず、送り直してもらう
    let priceId;
    try {
      const lineRes = await fetch(
        `https://api.stripe.com/v1/checkout/sessions/${encodeURIComponent(session.id)}/line_items?limit=1`,
        { headers: { 'Authorization': `Bearer ${env.STRIPE_SECRET_KEY}` } }
      );
      if (!lineRes.ok) return new Response('Stripe lookup failed', { status:500 });
      const lineData = await lineRes.json();
      priceId = lineData?.data?.[0]?.price?.id || '';
    } catch(e) {
      return new Response('Stripe lookup failed', { status:500 });
    }

    const planDef = PRICE_ID_MAP[priceId] || AMOUNT_MAP[session.amount_total] || null;
    if (!planDef || !email) {
      // 発行できない支払い。お客さんを待たせないよう、オーナーに知らせる
      await notifyOwner(env, '【要対応】コードを発行できなかった支払いがあります',
        `支払いID: ${session.id}\n価格ID: ${priceId || '(なし)'}\n金額: ${session.amount_total}\nメール: ${email || '(なし)'}\n` +
        `Stripe の管理画面でこの支払いを確かめ、お客さんにコードを届けてください。`);
      return new Response('Unknown plan', { status:200 });
    }

    const { app, plan, maxDevices } = planDef;
    const code = generateCode(app);
    const data = buildLicenseData(plan, maxDevices, null, planApps(app));
    if (session.subscription) data.subscription = String(session.subscription);
    await putLicense(env, app, code, data);

    order = { code, app, plan, email, emailed:false, createdAt:Date.now() };
    await env.COCOLOG_LICENSES.put(orderKey, JSON.stringify(order));
    if (session.subscription) {
      await env.COCOLOG_LICENSES.put(`sub:${session.subscription}`, JSON.stringify({ code, app }));
    }
  }

  if (!order.emailed) {
    const sent = await sendEmail(order.email, order.code, order.app, order.plan, env);
    if (!sent) return new Response('Email failed', { status:500 }); // Stripe が時間をおいて送り直す
    order.emailed = true;
    await env.COCOLOG_LICENSES.put(orderKey, JSON.stringify(order));
  }
  return new Response('OK', { status:200 });
}

// 月額プランが解約（または支払い失敗で終了）されたら、猶予のあとで止める
async function handleSubscriptionEnded(sub, env) {
  const raw = await env.COCOLOG_LICENSES.get(`sub:${sub.id}`);
  if (!raw) return new Response('OK', { status:200 });
  const { code, app } = JSON.parse(raw);
  const endAt = Date.now() + CANCEL_GRACE_DAYS * 24 * 60 * 60 * 1000;
  for (const key of licenseKeys(app, code)) {
    const licRaw = await env.COCOLOG_LICENSES.get(key);
    if (!licRaw) continue;
    const lic = JSON.parse(licRaw);
    lic.expiry = endAt;
    await env.COCOLOG_LICENSES.put(key, JSON.stringify(lic));
  }
  return new Response('OK', { status:200 });
}

// ── 管理用コード発行 ──
async function registerLicense(body, env) {
  const { app = 'cocolog', plan, maxDevices = 0, expiryDays } = body;
  if (!CODE_PREFIX[app]) return json({ ok:false, error:'unknown_app' });
  const code = typeof body.code === 'string' && body.code ? body.code : generateCode(app);
  // 手で決めたコードで、すでにあるお客さんのコードを上書きしない
  for (const key of licenseKeys(app, code)) {
    if (await env.COCOLOG_LICENSES.get(key)) return json({ ok:false, error:'code_exists' });
  }
  const data = buildLicenseData(plan, maxDevices, expiryDays, planApps(app));
  await putLicense(env, app, code, data);
  return json({ ok:true, code, data });
}

// ── アクティベーション ──
async function activateLicense(code, deviceId, app, env) {
  // ここログ既存互換
  const key = app === 'cocolog' ? code : `${app}:lic:${code}`;
  const raw = await env.COCOLOG_LICENSES.get(key);
  if (!raw) return json({ ok:false, error:'invalid_code' });

  const license = JSON.parse(raw);
  if (license.expiry && Date.now() > license.expiry) return json({ ok:false, error:'expired' });
  if (license.maxDevices === 0) return json({ ok:true, plan:license.plan, app });

  const devices = license.devices || [];
  if (devices.includes(deviceId)) return json({ ok:true, plan:license.plan, app });
  if (devices.length >= license.maxDevices) return json({ ok:false, error:'limit_reached', max:license.maxDevices });

  devices.push(deviceId);
  license.devices = devices;
  await env.COCOLOG_LICENSES.put(key, JSON.stringify(license));
  return json({ ok:true, plan:license.plan, app });
}

// ── データ書き込み ──
async function handleDataWrite(body, env) {
  const { app, code, id, payload } = body;
  if (typeof app !== 'string' || typeof code !== 'string' || !app || !code || !id || !payload) return json({ ok:false, error:'invalid_request' });

  const licRaw = await env.COCOLOG_LICENSES.get(`${app}:lic:${code}`);
  if (!licRaw) return json({ ok:false, error:'invalid_code' });
  let license; try { license = JSON.parse(licRaw); } catch(e) { return json({ ok:false, error:'parse_error' }); }
  if (license.expiry && Date.now() > license.expiry) return json({ ok:false, error:'expired' });

  await env.COCOLOG_LICENSES.put(`${app}:data:${code}:${id}`, JSON.stringify(payload));

  // インデックス更新
  const idxKey = `${app}:idx:${code}`;
  const idxRaw = await env.COCOLOG_LICENSES.get(idxKey);
  let idx; try { idx = idxRaw ? JSON.parse(idxRaw) : []; } catch(e) { idx = []; }
  if (!idx.includes(id)) {
    idx.unshift(id);
    if (idx.length > 1000) idx.pop();
    await env.COCOLOG_LICENSES.put(idxKey, JSON.stringify(idx));
  }
  return json({ ok:true, id });
}

// ── データ読み込み ──
// 期限が切れても、自分たちの記録は読める（引き継ぎ・書き出しのため）
async function handleDataRead(body, env) {
  const { app, code } = body;
  if (typeof app !== 'string' || typeof code !== 'string' || !app || !code) return json({ ok:false, error:'invalid_request' });
  const limit  = Math.min(Math.max(parseInt(body.limit, 10) || 50, 1), 200);
  const cursor = Math.max(parseInt(body.cursor, 10) || 0, 0);

  const licRaw = await env.COCOLOG_LICENSES.get(`${app}:lic:${code}`);
  if (!licRaw) return json({ ok:false, error:'invalid_code' });

  const idxRaw = await env.COCOLOG_LICENSES.get(`${app}:idx:${code}`);
  if (!idxRaw) return json({ ok:true, items:[], total:0 });

  const idx   = JSON.parse(idxRaw);
  const total = idx.length;
  const slice = idx.slice(cursor, cursor + limit);

  const items = await Promise.all(
    slice.map(async id => {
      const raw = await env.COCOLOG_LICENSES.get(`${app}:data:${code}:${id}`);
      return raw ? JSON.parse(raw) : null;
    })
  );
  return json({ ok:true, items:items.filter(Boolean), total, nextCursor: cursor+limit < total ? cursor+limit : null });
}

// ── Helpers ──
// スイート／育成ログ＋ここログセットは、KVへの登録先（同じコードを書き込むapp一覧）を複数持つ
function bundleTargets(app) {
  if (app === 'suite') return ['kizuki','jikolog','claim'];
  if (app === 'ikuseilog_bundle') return ['ikuseilog']; // cocolog分はbare keyで別途登録
  return [app];
}

function planApps(app) {
  if (app === 'suite') return ['kizuki','jikolog','claim'];
  if (app === 'ikuseilog_bundle') return ['ikuseilog','cocolog'];
  return [app];
}

// そのコードが保存されている KV のキー（ここログ分は「アプリ名:lic:」が付かない古い形）
function licenseKeys(app, code) {
  const keys = bundleTargets(app).map(a => `${a}:lic:${code}`);
  if (app === 'cocolog' || app === 'ikuseilog_bundle') keys.push(code);
  return keys;
}

async function putLicense(env, app, code, data) {
  for (const key of licenseKeys(app, code)) await env.COCOLOG_LICENSES.put(key, JSON.stringify(data));
}

// 紛らわしい文字（0/O、1/I/L）を除いた 31 文字から、暗号用の乱数で 9 文字
function generateCode(app) {
  const p = CODE_PREFIX[app] || 'APP';
  const chars = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  const bytes = new Uint8Array(9);
  crypto.getRandomValues(bytes);
  let s = '';
  for (let i = 0; i < 9; i++) {
    let b = bytes[i];
    while (b >= 248) { const x = new Uint8Array(1); crypto.getRandomValues(x); b = x[0]; } // 偏りを出さない
    s += chars[b % 31];
  }
  return `${p}-${s.slice(0,3)}-${s.slice(3,6)}-${s.slice(6,9)}`;
}

function buildLicenseData(plan, maxDevices, expiryDays, apps) {
  const data = { plan, maxDevices, devices:[], apps, createdAt:Date.now() };
  if (expiryDays) data.expiry = Date.now() + expiryDays * 24 * 60 * 60 * 1000;
  return data;
}

async function notifyOwner(env, subject, text) {
  if (!env.OWNER_EMAIL || !env.RESEND_API_KEY) return;
  try {
    await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { 'Authorization': `Bearer ${env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: 'CARE DESIGN LAB <noreply@survival-mam.com>', to: [env.OWNER_EMAIL], subject, text }),
    });
  } catch(e) {}
}

// 送れたら true。オーナーのアドレスがあれば控え（BCC）も送る
async function sendEmail(to, code, app, plan, env) {
  const appName  = APP_LABEL[app] || app;
  const planName = PLAN_NAMES[app]?.[plan] || plan;
  const isSuite  = app === 'suite';
  const isIkuseilogBundle = app === 'ikuseilog_bundle';

  const suiteNote = isSuite ? `
    <p style="background:#eef4fb;padding:14px 18px;border-radius:8px;font-size:0.85rem;line-height:1.7;">
      このコード1つで <strong>気づきメモ・じこログ・クレームログ</strong> の3アプリがご利用いただけます。<br>
      各アプリのログイン画面で同じコードを入力してください。
    </p>` : isIkuseilogBundle ? `
    <p style="background:#eef4fb;padding:14px 18px;border-radius:8px;font-size:0.85rem;line-height:1.7;">
      このコード1つで <strong>育成ログ・ここログ</strong> の両方がご利用いただけます。<br>
      各アプリのログイン画面で同じコードを入力してください。
    </p>` : '';

  const mail = {
    from:    `${appName} <noreply@survival-mam.com>`,
    to:      [to],
    subject: `【${appName}】施設アクセスコードのお知らせ`,
    html: `
      <div style="font-family:sans-serif;max-width:520px;margin:0 auto;padding:32px;">
        <h2 style="color:#1e3a5f;">【${appName}】をお買い上げいただきありがとうございます</h2>
        <p>ご購入プラン：<strong>${planName}</strong></p>
        <p>施設内の全職員で共有できる <strong>施設アクセスコード</strong> を発行しました。</p>
        <div style="background:#eef4fb;border:2px solid #2d5282;border-radius:10px;padding:24px;text-align:center;margin:24px 0;">
          <div style="font-size:0.8rem;color:#6b7d90;margin-bottom:8px;">施設アクセスコード</div>
          <div style="font-size:1.6rem;font-weight:bold;letter-spacing:0.12em;color:#1e3a5f;">${code}</div>
        </div>
        ${suiteNote}
        <p style="font-size:0.85rem;color:#555;">アプリを開き、このコードを入力してください。<br>施設内の全端末でこのコードを共有することで、全職員でデータを共有できます。</p>
        <p style="font-size:0.78rem;color:#999;margin-top:8px;line-height:1.6;">
          ※ 本サービスはCloudflare KVを使用しています。<br>
          読み取り上限：10万回/日、書き込み上限：1,000回/日（無料プランの場合）。<br>
          大規模施設でのご利用はお問い合わせください。
        </p>
        <hr style="margin:24px 0;border:none;border-top:1px solid #eee;">
        <p style="font-size:0.75rem;color:#aaa;">このメールに心当たりがない場合はご連絡ください。</p>
      </div>
    `,
  };
  if (env.OWNER_EMAIL) mail.bcc = [env.OWNER_EMAIL];

  try {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { 'Authorization': `Bearer ${env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(mail),
    });
    return res.ok;
  } catch(e) {
    return false;
  }
}

// Stripe の署名を確かめる（5分より古い通知は受け付けない）
async function verifyStripeSignature(payload, header, secret) {
  try {
    if (!secret) return false;
    let ts = '';
    const sigs = [];
    for (const p of header.split(',')) {
      if (p.startsWith('t='))  ts = p.slice(2);
      if (p.startsWith('v1=')) sigs.push(p.slice(3));
    }
    const t = parseInt(ts, 10);
    if (!t || Math.abs(Date.now() / 1000 - t) > 300) return false;
    const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name:'HMAC', hash:'SHA-256' }, false, ['sign']);
    const buf = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${ts}.${payload}`));
    const expected = Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2,'0')).join('');
    return sigs.some(s => safeEqual(s, expected));
  } catch(e) { return false; }
}

// 比べるのにかかる時間から中身を推測されないようにする
function safeEqual(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function json(data) {
  return new Response(JSON.stringify(data), {
    headers: { 'Content-Type':'application/json', 'Access-Control-Allow-Origin':'*' }
  });
}

function cors() {
  return new Response(null, {
    headers: { 'Access-Control-Allow-Origin':'*', 'Access-Control-Allow-Methods':'POST, OPTIONS', 'Access-Control-Allow-Headers':'Content-Type' }
  });
}
