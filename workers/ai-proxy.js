/**
 * survivalmom-ai — アプリのAI機能を中継する Cloudflare Worker
 *
 * アプリ（GitHub Pages）→ この Worker → 無料の Groq API（文字だけの依頼）
 *                                      └→ 有料の Google Gemini API（画像つき・Groqが混雑/失敗したとき）
 * 合言葉つきの呼び出し（Claude の作業場）からは、Gemini で画像もつくれる（mode: 'image'）。
 * 同じく合言葉つきなら、リールの声を文字起こしして、1語ごとの秒数を返す（mode: 'transcribe'。無料の Groq Whisper）。
 * APIキーは Worker の「シークレット」(GROQ_API_KEY / GEMINI_API_KEY) に置き、ページのソースには書かない。
 * GROQ_API_KEY が無ければ、これまでどおり Gemini だけを使う。
 *
 * 設定手順は workers/README.md を参照。
 */

const ALLOWED_ORIGINS = ['https://survivalmom.github.io'];
const MODEL           = 'gemini-2.5-flash';
const GROQ_MODEL      = 'openai/gpt-oss-120b'; // Groq の無料枠で使える、日本語も書けるモデル
const GROQ_TIMEOUT_MS = 20000;                 // これ以上かかったら Gemini に切り替える
// 画像づくり（リールのサムネなど）。お金がかかるので、合言葉つきの呼び出し（Claude の作業場）からだけ受け付ける
const IMAGE_MODEL     = 'gemini-2.5-flash-image';
// 先に試す無料の画像AI（Cloudflare Workers AI。1日 10,000 Neurons まで無料＝この大きさで1日6枚ほど）
const FREE_IMAGE_MODEL = '@cf/black-forest-labs/flux-2-klein-9b';
// 文字起こし（テロップを声に合わせる content/_playbook/telop_sync.py 用）。Groq の無料枠の Whisper
const STT_MODEL       = 'whisper-large-v3';
const FREE_STT_MODEL  = '@cf/openai/whisper-large-v3-turbo'; // Groq が使えないときの予備（Workers AI）
const MAX_AUDIO_CHARS = 8_000_000; // base64（約6MB。16kHz モノラルの flac なら数分ぶん）
const AUDIO_MIMES     = ['audio/flac', 'audio/wav', 'audio/mpeg', 'audio/mp4', 'audio/ogg', 'audio/webm'];
const IMAGE_RATIOS    = ['9:16', '16:9', '1:1', '4:5', '3:4', '4:3', '2:3', '3:2'];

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
    if (!env.GEMINI_API_KEY && !env.GROQ_API_KEY && !env.AI) return json({ error: 'missing_api_key' }, 500);

    let body;
    try { body = await request.json(); } catch { return json({ error: 'bad_json' }, 400); }

    // 画像をつくる依頼：{ mode: 'image', prompt, aspect_ratio }
    if (body && body.mode === 'image') {
      if (!viaServer) return json({ error: 'image_server_only' }, 403);
      if (!env.GEMINI_API_KEY && !env.AI) return json({ error: 'missing_api_key' }, 500);
      const p = body.prompt;
      if (typeof p !== 'string' || !p.trim() || p.length > 8000) return json({ error: 'bad_prompt' }, 400);
      const ratio = IMAGE_RATIOS.includes(body.aspect_ratio) ? body.aspect_ratio : '9:16';
      // ① 無料の Workers AI（バインディング名 AI が設定されているとき）。だめなら ② 有料の Gemini
      if (env.AI) {
        const free = await freeImage(env.AI, p, ratio);
        if (free) return json({ image: free, model: FREE_IMAGE_MODEL, provider: 'workers-ai' });
      }
      if (!env.GEMINI_API_KEY) return json({ error: 'upstream_error', detail: 'free_image_failed_and_no_gemini_key' }, 502);
      const model = typeof env.IMAGE_MODEL === 'string' && env.IMAGE_MODEL ? env.IMAGE_MODEL : IMAGE_MODEL;
      let r, d;
      try {
        r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-goog-api-key': env.GEMINI_API_KEY },
          body: JSON.stringify({
            contents: [{ role: 'user', parts: [{ text: p }] }],
            generationConfig: { responseModalities: ['IMAGE'], imageConfig: { aspectRatio: ratio } },
          }),
        });
        d = await r.json();
      } catch {
        return json({ error: 'upstream_unreachable' }, 502);
      }
      if (!r.ok) {
        const detail = d && d.error && typeof d.error.message === 'string' ? d.error.message.slice(0, 200) : undefined;
        return json({ error: 'upstream_error', status: r.status, detail }, 502);
      }
      const ps  = (d.candidates && d.candidates[0] && d.candidates[0].content && d.candidates[0].content.parts) || [];
      const img = ps.find(x => x.inlineData || x.inline_data);
      if (!img) return json({ error: 'no_image', detail: ps.map(x => x.text || '').join('').slice(0, 200) }, 502);
      const inl = img.inlineData || img.inline_data;
      return json({ image: { mime: inl.mimeType || inl.mime_type || 'image/png', data: inl.data }, model, provider: 'gemini' });
    }
    // 文字起こしの依頼：{ mode: 'transcribe', audio: { mime, data(base64) }, prompt(台本。表記をそろえるヒント) }
    if (body && body.mode === 'transcribe') {
      if (!viaServer) return json({ error: 'transcribe_server_only' }, 403);
      const a = body.audio;
      if (!a || !AUDIO_MIMES.includes(a.mime) || typeof a.data !== 'string') return json({ error: 'bad_audio' }, 400);
      if (a.data.length > MAX_AUDIO_CHARS) return json({ error: 'audio_too_large' }, 400);
      const hint = typeof body.prompt === 'string' ? body.prompt.slice(0, 400) : '';
      let bytes;
      try { bytes = Uint8Array.from(atob(a.data), c => c.charCodeAt(0)); } catch { return json({ error: 'bad_audio' }, 400); }
      if (env.GROQ_API_KEY) {
        const r = await groqTranscribe(env.GROQ_API_KEY, bytes, a.mime, hint);
        if (r) return json({ ...r, model: STT_MODEL, provider: 'groq' });
      }
      if (env.AI) {
        const r = await freeTranscribe(env.AI, a.data, hint);
        if (r) return json({ ...r, model: FREE_STT_MODEL, provider: 'workers-ai' });
      }
      return json({ error: 'upstream_error', detail: 'transcribe_failed' }, 502);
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

// Workers AI の FLUX.2 [klein] で絵をつくる。うまくいけば { mime, data }、だめなら null（Gemini に切り替える）
async function freeImage(ai, prompt, ratio) {
  try {
    // 長い辺を 1904 にして、縦横比に合わせる（16 の倍数・256〜1920 の範囲）
    const [a, b] = ratio.split(':').map(Number);
    const long = 1904;
    const short = Math.max(256, Math.round((long * Math.min(a, b) / Math.max(a, b)) / 16) * 16);
    const width  = a >= b ? long : short;
    const height = a >= b ? short : long;
    const form = new FormData();
    form.append('prompt', prompt.slice(0, 2048));
    form.append('width', String(width));
    form.append('height', String(height));
    // FormData は Response に通すと、境界つきの Content-Type と本文ができる（Cloudflare の説明書どおり）
    const fr = new Response(form);
    const out = await ai.run(FREE_IMAGE_MODEL, { multipart: { body: fr.body, contentType: fr.headers.get('content-type') } });
    const data = out && typeof out.image === 'string' ? out.image : '';
    if (!data) return null;
    const mime = data.startsWith('iVBOR') ? 'image/png' : data.startsWith('UklGR') ? 'image/webp' : 'image/jpeg';
    return { mime, data };
  } catch {
    return null; // 1日の無料分を使い切った・混んでいる など
  }
}

// Groq の Whisper で文字起こし。1語ごとの秒数（words）と文ごとの秒数（segments）を返す。だめなら null
async function groqTranscribe(key, bytes, mime, hint) {
  try {
    const form = new FormData();
    form.append('file', new Blob([bytes], { type: mime }), 'audio.' + (mime.split('/')[1] || 'flac'));
    form.append('model', STT_MODEL);
    form.append('language', 'ja');
    form.append('response_format', 'verbose_json');
    form.append('timestamp_granularities[]', 'word');
    form.append('timestamp_granularities[]', 'segment');
    form.append('temperature', '0');
    if (hint) form.append('prompt', hint);
    const res = await fetch('https://api.groq.com/openai/v1/audio/transcriptions', {
      method: 'POST', headers: { 'Authorization': `Bearer ${key}` }, body: form,
    });
    if (!res.ok) return null;
    const d = await res.json();
    const words = (d.words || []).map(w => ({ word: w.word, start: w.start, end: w.end }));
    const segments = (d.segments || []).map(s => ({ text: s.text, start: s.start, end: s.end }));
    return { text: d.text || '', words, segments };
  } catch {
    return null;
  }
}

// 予備：Workers AI の Whisper（バインディング名 AI があるとき）。だめなら null
async function freeTranscribe(ai, b64, hint) {
  try {
    const req = { audio: b64, language: 'ja' };
    if (hint) req.initial_prompt = hint;
    const out = (await ai.run(FREE_STT_MODEL, req)) || {};
    const segs = out.segments || [];
    // 1語ごとの秒数は、上の階層（words）か、文ごと（segments[].words）のどちらかに入って返ってくる
    let words = (out.words || []).map(w => ({ word: w.word, start: w.start, end: w.end }));
    if (!words.length) for (const s of segs) for (const w of (s.words || [])) words.push({ word: w.word, start: w.start, end: w.end });
    return {
      text: out.text || (out.transcription_info && out.transcription_info.text) || '',
      words,
      segments: segs.filter(s => typeof s.start === 'number').map(s => ({ text: s.text, start: s.start, end: s.end })),
    };
  } catch {
    return null;
  }
}
