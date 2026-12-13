// ============================================================
// 【バックアップ】2026-12-13 時点で Cloudflare に置かれている cocolog-license Worker のコード
// このリポジトリは公開されているため、管理用の合言葉（ADMIN_SECRET）は伏せてある。
// 点検結果と直し方は workers/LICENSE_DELIVERY_PLAN.md を参照。これは「今の状態の記録」で、
// このファイルを Cloudflare に貼り直さないこと（合言葉が伏せ字のままになる）。
// ============================================================
// cocolog-license Worker 拡張版
// 対応：ここログ(既存) / 気づきメモ / じこログ / クレームログ / スイート / 育成ログ / きろくのWA
// KV バインディング：COCOLOG_LICENSES（既存のまま流用）
// ============================================================

const ADMIN_SECRET = '（公開リポジトリのため伏せ字）';

const APP_PREFIX = { cocolog:'cocolog', kizuki:'kizuki', jikolog:'jikolog', claim:'claim', ikuseilog:'ikuseilog', kirokuwake:'kirokuwake' };

// price_id → プラン定義
const PRICE_ID_MAP = {
  'price_1TiUJ9PruEyfVCc2V961xTvz': { app:'kizuki',  plan:'single', maxDevices:0, expiryDays:null }, // 気づきメモ ¥2,980
  'price_1TiUOiPruEyfVCc2JIT0Puca': { app:'jikolog', plan:'single', maxDevices:0, expiryDays:null }, // じこログ ¥2,980
  'price_1TiUWNPruEyfVCc2PcxGmtiF': { app:'claim',   plan:'single', maxDevices:0, expiryDays:null }, // クレームログ ¥2,980
  'price_1TiUYxPruEyfVCc2K5MJK3QT': { app:'suite',   plan:'suite',  maxDevices:0, expiryDays:null }, // 安全管理スイート ¥7,800
  'price_1Tm3V4PruEyfVCc26nOTBflN': { app:'ikuseilog',        plan:'personal', maxDevices:3, expiryDays:null }, // 育成ログ 個人ライセンス ¥58,000
  'price_1Tm3V9PruEyfVCc29MPDzeV': { app:'ikuseilog',        plan:'biz_pro',  maxDevices:0, expiryDays:null }, // 育成ログ 法人ライセンス ¥168,000
  'price_1Tm3WTPruEyfVCcJ6YzqVTQ8': { app:'ikuseilog_bundle', plan:'biz_pro',  maxDevices:0, expiryDays:null }, // 育成ログ＋ここログ 法人セット ¥198,000
  // きろくのWA
  'price_1TnVHnPruEyfVCc27U9adhPz': { app:'kirokuwake', plan:'personal', maxDevices:3, expiryDays:null }, // きろくのWA 個人プラン ¥9,800
  'price_1TnVSYPruEyfVCc2EVFBSi3v': { app:'kirokuwake', plan:'biz_sub',  maxDevices:0, expiryDays:300  }, // きろくのWA 法人サブスク ¥4,980/月
  'price_1TnVTFPruEyfVCc21guHwIgD': { app:'kirokuwake', plan:'biz_pro',  maxDevices:0, expiryDays:null }, // きろくのWA 法人買い切り ¥49,800
};

// ここログ既存：amount で判定（旧プロダクト互換のフォールバック）
const AMOUNT_MAP = {
  9800:  { app:'cocolog', plan:'personal', maxDevices:3, expiryDays:null },
  4980:  { app:'cocolog', plan:'biz_sub',  maxDevices:0, expiryDays:365  },
  49800: { app:'cocolog', plan:'biz_pro',  maxDevices:0, expiryDays:null },
  7800:  { app:'suite',   plan:'suite',    maxDevices:0, expiryDays:null },
};

const CODE_PREFIX = { cocolog:'CCL', kizuki:'KZK', jikolog:'JKL', claim:'CLM', suite:'STE', ikuseilog:'IKL', ikuseilog_bundle:'IKB', kirokuwake:'KRW' };

const APP_LABEL = { cocolog:'ここログ', kizuki:'気づきメモ', jikolog:'じこログ', claim:'クレームログ', suite:'安全管理スイート', ikuseilog:'育成ログ', ikuseilog_bundle:'育成ログ＋ここログ', kirokuwake:'きろくのWA' };

const PLAN_NAMES = {
  cocolog: { personal:'ここログ 個人プラン(3台まで)', biz_sub:'ここログ 法人サブスク(1年)', biz_pro:'ここログ 法人買い切り' },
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
    let body;
    try { body = JSON.parse(bodyText); } catch(e) { return json({ ok:false, error:'invalid_json' }); }

    const stripeSig = request.headers.get('stripe-signature');
    if (stripeSig) return handleStripeWebhook(bodyText, stripeSig, env);

    if (body.action === 'register') {
      if (body.secret !== ADMIN_SECRET) return json({ ok:false, error:'unauthorized' });
      return registerLicense(body, env);
    }

    if (body.action === 'data_write') return handleDataWrite(body, env);
    if (body.action === 'data_read')  return handleDataRead(body, env);

    const { code, deviceId, app = 'cocolog' } = body;
    if (!code || !deviceId) return json({ ok:false, error:'invalid_request' });
    return activateLicense(code, deviceId, app, env);
  }
};

// ── Stripe Webhook ──
// Payment Links はメタデータ設定不可のため、
// Stripe API で line_items を取得して price.id からプランを判定する
async function handleStripeWebhook(bodyText, signature, env) {
  const valid = await verifyStripeSignature(bodyText, signature, env.STRIPE_WEBHOOK_SECRET);
  if (!valid) return new Response('Invalid signature', { status:400 });

  const event = JSON.parse(bodyText);
  if (event.type !== 'checkout.session.completed') return new Response('OK', { status:200 });

  const session  = event.data.object;
  const email    = session.customer_details?.email;
  if (!email) return new Response('No email', { status:200 });

  const amount   = session.amount_total;

  // まずline_itemsからprice_idを取得して判定（新プロダクトを優先・金額重複を回避）
  let planDef = null;
  try {
    const lineRes = await fetch(
      `https://api.stripe.com/v1/checkout/sessions/${session.id}/line_items?limit=1`,
      { headers: { 'Authorization': `Bearer ${env.STRIPE_SECRET_KEY}` } }
    );
    const lineData = await lineRes.json();
    const priceId  = lineData?.data?.[0]?.price?.id || '';
    planDef = PRICE_ID_MAP[priceId] || null;
  } catch(e) {
    planDef = null;
  }

  // price_idで判定できない場合のみ、金額でここログプランを判定（旧プロダクト互換）
  if (!planDef) planDef = AMOUNT_MAP[amount] || null;

  if (!planDef) return new Response('Unknown plan', { status:200 });

  const { app, plan, maxDevices, expiryDays } = planDef;
  const code = generateCode(app);
  const data = buildLicenseData(plan, maxDevices, expiryDays, planApps(app));

  // スイート／育成ログ＋ここログセットは複数アプリに同じコードを登録
  const targets = bundleTargets(app);
  for (const a of targets) {
    await env.COCOLOG_LICENSES.put(`${a}:lic:${code}`, JSON.stringify(data));
  }
  // ここログ既存互換（プレフィックスなし）：単体購入時も育成ログ＋ここログセット購入時も登録
  if (app === 'cocolog' || app === 'ikuseilog_bundle') await env.COCOLOG_LICENSES.put(code, JSON.stringify(data));

  await sendEmail(email, code, app, plan, env);
  return new Response('OK', { status:200 });
}

// ── 管理用コード発行 ──
async function registerLicense(body, env) {
  const { app = 'cocolog', plan, maxDevices = 0, expiryDays } = body;
  const code = body.code || generateCode(app);
  const data = buildLicenseData(plan, maxDevices, expiryDays, planApps(app));

  const targets = bundleTargets(app);
  for (const a of targets) await env.COCOLOG_LICENSES.put(`${a}:lic:${code}`, JSON.stringify(data));
  if (app === 'cocolog' || app === 'ikuseilog_bundle') await env.COCOLOG_LICENSES.put(code, JSON.stringify(data));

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
  if (!app || !code || !id || !payload) return json({ ok:false, error:'invalid_request' });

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
async function handleDataRead(body, env) {
  const { app, code, limit = 50, cursor = 0 } = body;
  if (!app || !code) return json({ ok:false, error:'invalid_request' });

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

function generateCode(app) {
  const p = CODE_PREFIX[app] || 'APP';
  const r = () => Math.random().toString(36).slice(2,5).toUpperCase();
  return `${p}-${r()}-${r()}-${r()}`;
}

function buildLicenseData(plan, maxDevices, expiryDays, apps) {
  const data = { plan, maxDevices, devices:[], apps, createdAt:Date.now() };
  if (expiryDays) data.expiry = Date.now() + expiryDays * 24 * 60 * 60 * 1000;
  return data;
}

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

  await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { 'Authorization': `Bearer ${env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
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
    }),
  });
}

async function verifyStripeSignature(payload, header, secret) {
  try {
    const parts = header.split(',');
    let ts = '', sig = '';
    for (const p of parts) {
      if (p.startsWith('t='))  ts  = p.slice(2);
      if (p.startsWith('v1=')) sig = p.slice(3);
    }
    const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name:'HMAC', hash:'SHA-256' }, false, ['sign']);
    const buf = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${ts}.${payload}`));
    const expected = Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2,'0')).join('');
    return expected === sig;
  } catch(e) { return false; }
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
