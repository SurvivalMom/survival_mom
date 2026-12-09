#!/usr/bin/env python3
"""リールの声を文字起こし（Whisper）して、テロップを出す秒数を声に自動で合わせる。

文字起こしは AI中継Worker（survivalmom-ai）経由の Groq Whisper（無料枠）。
Groq が使えないときは Cloudflare Workers AI の Whisper に切り替わる。
台本の文字（テロップ）と、聞き取った文字を1文字ずつ突き合わせて、各行の「話し始め・話し終わり」の秒を出す。
聞き取りが台本と少し違っても（漢字・ひらがなの違い、言い間違い）、前後から秒を推定する。

使い方は2つ:

1) lt_reel.py の spec に、声に合わせたカラオケ（§8 の 19）を書き込む
   python3 content/_playbook/telop_sync.py spec.json 元動画.mp4 -o spec_synced.json [--cuts] [--no-karaoke]
   - card.main（タイトルカード）と s2〜s4 の各行が、いつ話されているかを調べる
   - s2〜s4 の白一色の行に karaoke の at（場面の頭からの秒）と dur（話している長さ）を入れる
     （card はカラオケにしない。§8 の決まりどおり 1文目はマーカーなどで動かす）
   - --cuts を付けると、場面の切れ目 t2・t3・t4 も「その場面の1行目を話し始める0.15秒前」に合わせる
     （声つき型のように、文が変わるところで場面も変わる動画向け）
   - 行の声が場面の外にはみ出していたら、注意を出す

2) 台本の行ファイル（1行＝1テロップ）から、字幕ファイル（.srt）をつくる
   python3 content/_playbook/telop_sync.py 台本.txt 元動画.mp4 --srt 字幕.srt
   - 台本.txt を "-" にすると、聞き取ったままの文を「。」で区切って .srt をつくる
   - CapCut などに読み込むときや、秒の確認に使う

共通:
  --words 保存.json  文字起こしの結果をこのファイルに保存し、次からはそれを使う（Worker を何度も呼ばない）
- Worker の文字起こしは、合言葉ヘッダー x-sm-key つきの呼び出しだけを受け付ける。
  Claude Code のクラウド環境では自動で付く。手元のパソコンでは環境変数 SM_KEY に合言葉を入れる。
"""
import argparse, base64, difflib, json, os, re, subprocess, sys, tempfile, time, unicodedata
import urllib.error, urllib.request

AI_URL = 'https://survivalmom-ai.sr-g-solti.workers.dev/'
LEAD = 0.15  # 場面の切れ目は、話し始めの少し前にする


# ---------- 文字起こし ----------

def extract_audio(src):
    """動画の音を 16kHz・モノラルの flac にする（Whisper はこの形で聞く。ファイルも小さい）"""
    fd, path = tempfile.mkstemp(suffix='.flac')
    os.close(fd)
    subprocess.run(['ffmpeg', '-v', 'error', '-y', '-i', src, '-vn', '-ac', '1', '-ar', '16000',
                    '-c:a', 'flac', path], check=True)
    return path


def transcribe(src, hint):
    audio = extract_audio(src)
    data = base64.b64encode(open(audio, 'rb').read()).decode()
    os.remove(audio)
    body = json.dumps({'mode': 'transcribe', 'audio': {'mime': 'audio/flac', 'data': data},
                       'prompt': hint}).encode()
    headers = {'Content-Type': 'application/json', 'User-Agent': 'survivalmom-telop-sync/1.0'}
    if os.environ.get('SM_KEY'):
        headers['x-sm-key'] = os.environ['SM_KEY']
    for n, wait in enumerate([5, 15, None]):
        req = urllib.request.Request(AI_URL, data=body, headers=headers)
        try:
            with urllib.request.urlopen(req, timeout=180) as r:
                d = json.loads(r.read())
        except urllib.error.HTTPError as e:
            try:
                d = json.loads(e.read())
            except Exception:
                d = {'error': f'HTTP {e.code}'}
        if 'words' in d:
            print(f"聞き取ったAI: {d.get('provider')}（{d.get('model')}）", file=sys.stderr)
            print(f"聞き取った文: {d.get('text', '').strip()}", file=sys.stderr)
            return d
        if d.get('error') == 'unknown_app':
            sys.exit('Worker のコードが古いようです（文字起こしの機能がまだ入っていません）。'
                     'workers/ai-proxy.js の最新版を Cloudflare に貼ってください。')
        if d.get('error') == 'upstream_error' and wait:
            print(f'うまくいかなかったので {wait} 秒後にやり直します（{n + 1}回目）: {d}', file=sys.stderr)
            time.sleep(wait)
            continue
        sys.exit(f'文字起こしができませんでした: {d}')


def load_words(src, hint, cache):
    if cache and os.path.exists(cache):
        return json.load(open(cache, encoding='utf-8'))
    d = transcribe(src, hint)
    if cache:
        json.dump(d, open(cache, 'w', encoding='utf-8'), ensure_ascii=False, indent=1)
    return d


# ---------- 台本と聞き取りの突き合わせ ----------

def norm_char(c):
    c = unicodedata.normalize('NFKC', c)
    if not c or not (c.isalnum()):
        return ''
    o = ord(c)
    if 0x30A1 <= o <= 0x30F6:  # カタカナ → ひらがな
        c = chr(o - 0x60)
    return c.lower()


def char_times(words):
    """聞き取った語を1文字ずつに分け、それぞれの (文字, 始まり, 終わり) を返す"""
    out = []
    for w in words:
        cs = [norm_char(c) for c in (w.get('word') or '')]
        cs = [c for c in ''.join(cs)]
        if not cs:
            continue
        s, e = float(w['start']), float(w['end'])
        step = (e - s) / len(cs)
        for i, c in enumerate(cs):
            out.append((c, s + step * i, s + step * (i + 1)))
    return out


def align(lines, words):
    """lines（台本の各行）が話されている [始まり, 終わり] の秒を返す。分からない行は前後から推定"""
    ct = char_times(words)
    trans = ''.join(c for c, _, _ in ct)
    script, owner = [], []
    for i, ln in enumerate(lines):
        for c in ln:
            n = norm_char(c)
            for ch in n:
                script.append(ch)
                owner.append(i)
    sm = difflib.SequenceMatcher(None, ''.join(script), trans, autojunk=False)
    t = [None] * len(script)  # 台本の各文字 → 聞き取りの文字番号
    for a, b, size in sm.get_matching_blocks():
        for k in range(size):
            t[a + k] = b + k
    res, hit = [], []
    for i in range(len(lines)):
        idx = [t[j] for j in range(len(script)) if owner[j] == i and t[j] is not None]
        total = sum(1 for o in owner if o == i)
        if idx:
            res.append([ct[min(idx)][1], ct[max(idx)][2]])
            hit.append(len(idx) / max(1, total))
        else:
            res.append(None)
            hit.append(0.0)
    # 聞き取れなかった行は、前後の行のあいだを文字数で分けて埋める
    end_all = ct[-1][2] if ct else 0.0
    i = 0
    while i < len(res):
        if res[i] is not None:
            i += 1
            continue
        j = i
        while j < len(res) and res[j] is None:
            j += 1
        lo = res[i - 1][1] if i > 0 else (ct[0][1] if ct else 0.0)
        hi = res[j][0] if j < len(res) else end_all
        lens = [max(1, len(lines[k])) for k in range(i, j)]
        acc = lo
        for k, L in zip(range(i, j), lens):
            d = (hi - lo) * L / sum(lens)
            res[k] = [acc, acc + d]
            acc += d
        i = j
    return res, hit


# ---------- 1) lt_reel.py の spec ----------

def row_text(row):
    return ''.join(r[0] for r in row)


def sync_spec(a):
    spec = json.load(open(a.input, encoding='utf-8'))
    items = []  # (span, 行番号, 文字)
    for i, row in enumerate(spec['card']['main']):
        items.append(('card', i, row_text(row)))
    for sp in ('s2', 's3', 's4'):
        for i, row in enumerate(spec.get(sp, [])):
            items.append((sp, i, row_text(row)))
    texts = [x[2] for x in items]
    d = load_words(a.video, '。'.join(texts), a.words)
    times, hit = align(texts, d.get('words', []))

    print('\n行ごとの声の秒（左から：場面・行・始まり〜終わり・台本と一致した割合・文字）')
    for (sp, i, tx), (s, e), h in zip(items, times, hit):
        mark = '' if h >= 0.5 else '  ← 聞き取りと合わない。秒は前後から推定'
        print(f'  {sp:4} {i}  {s:5.2f}〜{e:5.2f}秒  {h:4.0%}  {tx}{mark}')

    first = {}
    for (sp, i, _), (s, e) in zip(items, times):
        first.setdefault(sp, s)
    if a.cuts:
        for sp, key in (('s2', 't2'), ('s3', 't3'), ('s4', 't4')):
            if sp in first:
                spec[key] = round(max(0.3, first[sp] - LEAD), 2)
        last_end = max(e for (sp, _, _), (_, e) in zip(items, times) if sp == 's4') if 's4' in first else None
        if last_end and last_end + 0.3 > spec['end']:
            spec['end'] = round(last_end + 0.3, 2)
        print(f"\n場面の切れ目を声に合わせました: t2={spec['t2']} t3={spec['t3']} t4={spec['t4']} end={spec['end']}")

    bounds = {'card': (0, spec['t2']), 's2': (spec['t2'], spec['t3']),
              's3': (spec['t3'], spec['t4']), 's4': (spec['t4'], spec['end'])}
    warn = []
    for (sp, i, tx), (s, e) in zip(items, times):
        lo, hi = bounds[sp]
        if s < lo - 0.2 or e > hi + 0.2:
            warn.append(f'  {sp} {i}行目「{tx}」の声（{s:.2f}〜{e:.2f}秒）が、その場面（{lo}〜{hi}秒）からはみ出しています')
    if warn:
        print('\n注意（テロップより先に声が出る・テロップが消えても声が続く）:')
        print('\n'.join(warn))
        if not a.cuts:
            print('  → 声つき型なら --cuts を付けると、場面の切れ目を声に合わせます')

    if not a.no_karaoke:
        fx = [f for f in spec.get('fx', []) if f['type'] != 'karaoke']
        for (sp, i, tx), (s, e) in zip(items, times):
            if sp == 'card':
                continue
            if any(r[1].lower() == 'y' for r in spec[sp][i]):
                # §8：黄色の強調語がある行はカラオケにしない（どこが塗られたか分からないため）
                print(f'  {sp} {i}行目「{tx}」は黄色の語があるので、カラオケにしません')
                continue
            lo, hi = bounds[sp]
            at = round(max(0.0, s - lo), 2)
            dur = round(max(0.3, min(e, hi) - max(s, lo)), 2)
            fx.append({'type': 'karaoke', 'span': sp, 'row': i, 'at': at, 'dur': dur})
        if len({f['type'] for f in fx}) > 2:
            print('\n注意: 演出が3種類以上になります（§8 は1本に2種類まで）。'
                  'カラオケ以外を1つにしてから lt_reel.py にかけてください', file=sys.stderr)
        spec['fx'] = fx
    json.dump(spec, open(a.output, 'w', encoding='utf-8'), ensure_ascii=False, indent=1)
    print(f'\n書き出しました: {a.output}')
    print(f'次は: python3 content/caredesign/_playbook/lt_reel.py {a.output} {a.video} 完成.mp4')


# ---------- 2) 字幕ファイル ----------

def srt_time(t):
    ms = int(round(t * 1000))
    return f'{ms // 3600000:02}:{ms // 60000 % 60:02}:{ms // 1000 % 60:02},{ms % 1000:03}'


def make_srt(a):
    if a.input == '-':
        lines = None
        hint = ''
    else:
        lines = [ln.strip() for ln in open(a.input, encoding='utf-8') if ln.strip()]
        hint = '。'.join(lines)
    d = load_words(a.video, hint, a.words)
    if lines is None:
        # 聞き取ったままの文を「。」などで区切り、1文＝1字幕にする（Whisper は全体を1つにまとめて返すことがある）
        lines = [x for x in re.split(r'(?<=[。！？!?])', d.get('text', '')) if x.strip()]
        lines = [x.strip() for x in lines]
    if not lines:
        sys.exit('声が聞き取れませんでした')
    times, hit = align(lines, d.get('words', []))
    segs = []
    for k, (ln, (s, e), h) in enumerate(zip(lines, times, hit)):
        nxt = times[k + 1][0] if k + 1 < len(times) else e + 0.5
        # 次の行が始まるまで表示を残す（読み切れるように）。ただし1.5秒以上の間は空ける
        segs.append((s, min(nxt, e + 1.5), ln))
        if h < 0.5:
            print(f'  {k + 1}行目「{ln}」は聞き取りと合いません。秒は前後から推定しました', file=sys.stderr)
    with open(a.srt, 'w', encoding='utf-8') as f:
        for n, (s, e, tx) in enumerate(segs, 1):
            f.write(f'{n}\n{srt_time(s)} --> {srt_time(e)}\n{tx}\n\n')
            print(f'  {s:5.2f}〜{e:5.2f}秒  {tx}')
    print(f'書き出しました: {a.srt}')


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('input', help='lt_reel.py の spec.json、または台本の行ファイル（"-" で聞き取ったまま）')
    ap.add_argument('video')
    ap.add_argument('-o', '--output', help='声に合わせた spec の書き出し先')
    ap.add_argument('--srt', help='字幕ファイル（.srt）の書き出し先')
    ap.add_argument('--cuts', action='store_true', help='場面の切れ目 t2・t3・t4 も声に合わせる')
    ap.add_argument('--no-karaoke', action='store_true', help='カラオケを書き込まず、秒の確認だけする')
    ap.add_argument('--words', help='文字起こし結果の保存先（あれば読み込む）')
    a = ap.parse_args()
    if a.srt:
        make_srt(a)
    elif a.output:
        sync_spec(a)
    else:
        ap.error('-o（spec の書き出し先）か --srt（字幕ファイル）のどちらかを付けてください')


if __name__ == '__main__':
    main()
