/**
 * survivalmom-ai — アプリのAI機能を中継する Cloudflare Worker
 *
 * アプリ（GitHub Pages）→ この Worker → 無料の Groq API（文字だけの依頼）
 *                                      └→ 有料の Google Gemini API（画像つき・Groqが混雑/失敗したとき）
 * APIキーは Worker の「シークレット」(GROQ_API_KEY / GEMINI_API_KEY) に置き、ページのソースには書かない。
 * GROQ_API_KEY が無ければ、これまでどおり Gemini だけを使う。
 *
 * 設定手順は workers/README.md を参照。
 *
 * 合言葉（x-sm-key）つきの呼び出しだけ、Gemini で画像・動画も作れる（body.gen）。
 *   gen: 'image'        { prompt, aspectRatio?, model? }  → { image, mime }（base64）
 *   gen: 'video'        { prompt, aspectRatio?, model?, durationSeconds?, negativePrompt? } → { operation }
 *   gen: 'video_status' { operation } → { done, error?, has_video }
 *   gen: 'video_file'   { operation } → mp4 のバイト列（鍵は Worker の外に出さない）
 * 公開ページ（ブラウザ）からは使えない。使った分は GEMINI_API_KEY の Google のプロジェクトに課金される。
 */

const ALLOWED_ORIGINS = ['https://survivalmom.github.io'];
const MODEL           = 'gemini-2.5-flash';
const GROQ_MODEL      = 'openai/gpt-oss-120b'; // Groq の無料枠で使える、日本語も書けるモデル
const GROQ_TIMEOUT_MS = 20000;                 // これ以上かかったら Gemini に切り替える

// アプリごとの上限。images は「画像を一緒に送ってよい枚数」（0 = 文字だけ）
const APPS = {
  claimlog:       { maxPrompt: 8000,  maxOutput: 2000, images: 0 },
  jikolog:        { maxPrompt: 8000,  maxOutput: 2000, images: 0 },
  watashi_yoyaku: { maxPrompt: 8000,  maxOutput: 2000, images: 0 },
  reel_kenkyu:    { maxPrompt: 16000, maxOutput: 8000, images: 24 },
  hook_yosoku:    { maxPrompt: 16000, maxOutput: 4000, images: 13, video: true },
};
const MAX_IMAGE_CHARS_TOTAL = 2_000_000; // base64 の合計（約1.5MB）
const IMAGE_MIMES = ['image/jpeg', 'image/png', 'image/webp'];
// 動画（リールの冒頭数秒・音つき）。video: true のアプリだけ。Gemini は動画を音ごと見られる。Groq には送らない
const MAX_VIDEO_CHARS = 8_000_000; // base64（約6MB）
const VIDEO_MIMES = ['video/mp4'];

// 画像・動画の生成（合言葉つきの呼び出しだけ）。使ってよいモデルを決めておく（先頭が既定）
const IMAGE_MODELS = ['gemini-2.5-flash-image', 'imagen-4.0-generate-001'];
const VIDEO_MODELS = ['veo-3.0-generate-001', 'veo-3.0-fast-generate-001', 'veo-3.1-generate-preview', 'veo-3.1-fast-generate-preview'];
const ASPECTS      = ['9:16', '16:9', '1:1', '3:4', '4:3'];
const MAX_GEN_PROMPT = 8000;
const GEMINI_BASE  = 'https://generativelanguage.googleapis.com/v1beta';

export default {
  async fetch(request, env) {
    const origin  = request.headers.get('Origin') || '';
    const allowed = ALLOWED_ORIGINS.includes(origin);
    // ページ以外（例：リールの冒頭チェックを自動でかける content/_playbook/hook_check.py）からの呼び出しは、
    // 合言葉ヘッダー x-sm-key が Worker のシークレット SERVER_KEY と一致したときだけ受け付ける。
    // SERVER_KEY を設定していなければ、これまでどおり公開ページからの呼び出しだけを受け付ける。
    const serverKey = request.headers.get('x-sm-key') || '';
    const viaServer = !!env.SERVER_KEY && serverKey.length >= 16 && serverKey === env.SERVER_KEY;
    const cors = {
      'Access-Control-Allow-Origin': allowed ? origin : ALLOWED_ORIGINS[0],
      'Access-Control-Allow-Methods': 'POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
      'Vary': 'Origin',
    };
    const json = (obj, status = 200) =>
      new Response(JSON.stringify(obj), { status, headers: { ...cors, 'Content-Type': 'application/json' } });

    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    if (request.method !== 'POST')    return json({ error: 'method_not_allowed' }, 405);
    if (!allowed && !viaServer)       return json({ error: 'forbidden_origin' }, 403);
    if (!env.GEMINI_API_KEY && !env.GROQ_API_KEY) return json({ error: 'missing_api_key' }, 500);

    let body;
    try { body = await request.json(); } catch { return json({ error: 'bad_json' }, 400); }
    if (body && body.gen) {
      if (!viaServer) return json({ error: 'forbidden_gen' }, 403);
      if (!env.GEMINI_API_KEY) return json({ error: 'missing_api_key' }, 500);
      return generate(body, env.GEMINI_API_KEY, json, cors);
    }
    const app    = body && body.app;
    const prompt = body && body.prompt;
    const conf   = Object.prototype.hasOwnProperty.call(APPS, app) ? APPS[app] : null;
    if (!conf) return json({ error: 'unknown_app' }, 400);
    if (typeof prompt !== 'string' || !prompt.trim() || prompt.length > conf.maxPrompt) {
      return json({ error: 'bad_prompt' }, 400);
    }
    const maxTokens = Math.min(Number(body.max_tokens) || 1000, conf.maxOutput);

    // 画像（リールの静止画など）。許可されたアプリだけ・枚数とサイズに上限
    const parts = [];
    const images = Array.isArray(body.images) ? body.images : [];
    if (images.length) {
      if (images.length > conf.images) return json({ error: 'too_many_images' }, 400);
      let total = 0;
      for (const img of images) {
        if (!img || !IMAGE_MIMES.includes(img.mime) || typeof img.data !== 'string') {
          return json({ error: 'bad_image' }, 400);
        }
        total += img.data.length;
        if (total > MAX_IMAGE_CHARS_TOTAL) return json({ error: 'images_too_large' }, 400);
        parts.push({ inline_data: { mime_type: img.mime, data: img.data } });
      }
    }
    const video = body.video;
    if (video) {
      if (!conf.video) return json({ error: 'video_not_allowed' }, 400);
      if (!VIDEO_MIMES.includes(video.mime) || typeof video.data !== 'string') return json({ error: 'bad_video' }, 400);
      if (video.data.length > MAX_VIDEO_CHARS) return json({ error: 'video_too_large' }, 400);
      parts.push({ inline_data: { mime_type: video.mime, data: video.data } });
    }
    parts.push({ text: prompt });

    // ① 文字だけの依頼は、まず無料の Groq に頼む。混雑（429）・失敗・時間切れなら ② Gemini へ
    if (env.GROQ_API_KEY && images.length === 0 && !video) {
      const text = await askGroq(env.GROQ_API_KEY, prompt, maxTokens, body.json === true);
      if (text !== null) return json({ content: [{ type: 'text', text }], provider: 'groq' });
    }
    if (!env.GEMINI_API_KEY) return json({ error: 'upstream_error', detail: 'groq_failed_and_no_gemini_key' }, 502);

    const generationConfig = { maxOutputTokens: maxTokens, thinkingConfig: { thinkingBudget: 0 } };
    if (body.json === true) generationConfig.responseMimeType = 'application/json';

    let res, data;
    try {
      res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${MODEL}:generateContent`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': env.GEMINI_API_KEY },
        body: JSON.stringify({ contents: [{ role: 'user', parts }], generationConfig }),
      });
      data = await res.json();
    } catch {
      return json({ error: 'upstream_unreachable' }, 502);
    }
    if (!res.ok) {
      // 原因がわかるよう、Gemini のエラー文の先頭だけ返す（キーなどは含まれない）
      const detail = data && data.error && typeof data.error.message === 'string' ? data.error.message.slice(0, 200) : undefined;
      return json({ error: 'upstream_error', status: res.status, detail }, 502);
    }

    const out  = (data.candidates && data.candidates[0] && data.candidates[0].content && data.candidates[0].content.parts) || [];
    const text = out.map(p => p.text || '').join('');
    // アプリ側の読み取り処理を変えずに済むよう、Claude API と同じ形で返す
    return json({ content: [{ type: 'text', text }], provider: 'gemini', video: !!video });
  },
};

// Groq（OpenAI と同じ形の API）。うまくいけば本文、だめなら null を返す（呼び出し側が Gemini に切り替える）
async function askGroq(key, prompt, maxTokens, wantJson) {
  const ctrl  = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), GROQ_TIMEOUT_MS);
  try {
    const req = {
      model: GROQ_MODEL,
      messages: [{ role: 'user', content: prompt }],
      // このモデルは答える前に少し考える。その分も上限に含まれるので余裕を足す
      max_completion_tokens: maxTokens + 1024,
      reasoning_effort: 'low',
      include_reasoning: false,
    };
    if (wantJson) req.response_format = { type: 'json_object' };
    const res = await fetch('https://api.groq.com/openai/v1/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${key}` },
      body: JSON.stringify(req),
      signal: ctrl.signal,
    });
    if (!res.ok) return null;
    const data = await res.json();
    const choice = data && data.choices && data.choices[0];
    const text = choice && choice.message && typeof choice.message.content === 'string' ? choice.message.content.trim() : '';
    // 途中で切れた答え・空の答えは使わない
    if (!text || choice.finish_reason === 'length') return null;
    return text;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

// 画像・動画の生成。エラーは Gemini のエラー文の先頭だけ返す（キーなどは含まれない）
async function generate(body, key, json, cors) {
  const headers = { 'Content-Type': 'application/json', 'x-goog-api-key': key };
  const aspect = ASPECTS.includes(body.aspectRatio) ? body.aspectRatio : '9:16';
  const call = async (url, init) => {
    let res, data;
    try { res = await fetch(url, init); data = await res.json(); } catch { return { err: json({ error: 'upstream_unreachable' }, 502) }; }
    if (!res.ok) {
      const detail = data && data.error && typeof data.error.message === 'string' ? data.error.message.slice(0, 300) : undefined;
      return { err: json({ error: 'upstream_error', status: res.status, detail }, 502) };
    }
    return { data };
  };
  const okPrompt = p => typeof p === 'string' && p.trim() && p.length <= MAX_GEN_PROMPT;
  const okOp = op => typeof op === 'string' && /^models\/[a-z0-9.\-]+\/operations\/[A-Za-z0-9_\-]+$/.test(op);

  if (body.gen === 'image') {
    if (!okPrompt(body.prompt)) return json({ error: 'bad_prompt' }, 400);
    const model = IMAGE_MODELS.includes(body.model) ? body.model : IMAGE_MODELS[0];
    if (model.startsWith('imagen')) {
      const r = await call(`${GEMINI_BASE}/models/${model}:predict`, { method: 'POST', headers,
        body: JSON.stringify({ instances: [{ prompt: body.prompt }], parameters: { sampleCount: 1, aspectRatio: aspect } }) });
      if (r.err) return r.err;
      const p = r.data.predictions && r.data.predictions[0];
      if (!p || !p.bytesBase64Encoded) return json({ error: 'no_image' }, 502);
      return json({ image: p.bytesBase64Encoded, mime: p.mimeType || 'image/png', model });
    }
    const r = await call(`${GEMINI_BASE}/models/${model}:generateContent`, { method: 'POST', headers,
      body: JSON.stringify({ contents: [{ role: 'user', parts: [{ text: body.prompt }] }],
        generationConfig: { responseModalities: ['IMAGE'], imageConfig: { aspectRatio: aspect } } }) });
    if (r.err) return r.err;
    const parts = (r.data.candidates && r.data.candidates[0] && r.data.candidates[0].content && r.data.candidates[0].content.parts) || [];
    const img = parts.map(p => p.inlineData || p.inline_data).find(Boolean);
    if (!img) return json({ error: 'no_image' }, 502);
    return json({ image: img.data, mime: img.mimeType || img.mime_type || 'image/png', model });
  }

  if (body.gen === 'video') {
    if (!okPrompt(body.prompt)) return json({ error: 'bad_prompt' }, 400);
    const model = VIDEO_MODELS.includes(body.model) ? body.model : VIDEO_MODELS[0];
    const parameters = { aspectRatio: aspect };
    const d = Number(body.durationSeconds);
    if ([4, 5, 6, 8].includes(d)) parameters.durationSeconds = d;
    if (typeof body.negativePrompt === 'string' && body.negativePrompt.length <= 1000) parameters.negativePrompt = body.negativePrompt;
    const r = await call(`${GEMINI_BASE}/models/${model}:predictLongRunning`, { method: 'POST', headers,
      body: JSON.stringify({ instances: [{ prompt: body.prompt }], parameters }) });
    if (r.err) return r.err;
    if (!r.data.name) return json({ error: 'no_operation' }, 502);
    return json({ operation: r.data.name, model });
  }

  if (body.gen === 'video_status' || body.gen === 'video_file') {
    if (!okOp(body.operation)) return json({ error: 'bad_operation' }, 400);
    const r = await call(`${GEMINI_BASE}/${body.operation}`, { headers });
    if (r.err) return r.err;
    const op = r.data;
    const sample = op.response && op.response.generateVideoResponse && op.response.generateVideoResponse.generatedSamples
      && op.response.generateVideoResponse.generatedSamples[0];
    const uri = sample && sample.video && sample.video.uri;
    if (body.gen === 'video_status') {
      const error = op.error && op.error.message ? String(op.error.message).slice(0, 300) : undefined;
      const filtered = op.response && op.response.generateVideoResponse && op.response.generateVideoResponse.raiMediaFilteredReasons;
      return json({ done: !!op.done, error, filtered, has_video: !!uri });
    }
    if (!uri || !uri.startsWith('https://generativelanguage.googleapis.com/')) return json({ error: 'no_video' }, 404);
    let res;
    try { res = await fetch(uri, { headers: { 'x-goog-api-key': key }, redirect: 'follow' }); } catch { return json({ error: 'upstream_unreachable' }, 502); }
    if (!res.ok) return json({ error: 'upstream_error', status: res.status }, 502);
    return new Response(res.body, { status: 200, headers: { ...cors, 'Content-Type': 'video/mp4' } });
  }
  return json({ error: 'unknown_gen' }, 400);
}
