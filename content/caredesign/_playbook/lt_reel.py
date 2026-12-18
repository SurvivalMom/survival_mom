"""
@light_kaigo型テロップで、15秒前後の4場面リールを仕上げる（AI動画を4場面で生成したとき用）。
手順と配置の考え方は reel-telop-handoff.md の「5. テロップ配置のヒント」を参照。
（SurvivalMom/survival_mom の content/caredesign/_playbook/reel-telop-handoff.md と
 telop_overlays_example.py の決めごとに合わせたもの）

構成（各場面の切れ目 t2, t3, t4 は spec で指定）:
  0 〜 t2        タイトルカード（中央・ラベルなし）
  t2 〜 t3       Scene 2 字幕＋左上ラベル
  t3 〜 t4       Scene 3 字幕＋左上ラベル
  t4 〜 end      Scene 4 字幕＋保存の依頼＋左上ラベル
  end 〜 end+2   Scene 4 字幕＋二択＋左上ラベル（映像は Scene 1 の頭に戻してループ）

usage: python3 lt_reel.py spec.json src.mp4 out.mp4

spec の主なキー：label, card{pre, main, mutter, y, scale（文字の倍率。既定1.0）}, s2, s3, s4, cta, choice{q, a, b}（なければ最後のループもシェアの一言のまま）,
  t2, t3, t4, end, loop, gain_db, blur, card_dim（タイトルカードの暗さ 0〜1、既定0.35）,
  sub_y（字幕の基本位置。既定576＝上から45%）, s2_y/s3_y/s4_y（場面ごとの字幕位置）,
  card.y を書かなければ、タイトルカードは画面のまん中（上から約50%）にそろえる。
  invite{card, end}（コメントの合言葉でDMが届く案内。行の書き方は s2 と同じ [[文字, "w"|"y"], ...]）：
    card はタイトルカードの下に小さく（冒頭1〜2秒に見える）、end は最後の2場面（s4・choice）の
    字幕・保存の依頼・二択の下に小さく出す。1行11文字まで。合言葉の回は二択（choice）と混ぜない。

テロップの置き場所（reel-telop-handoff.md §9。TikTok・リール・ショートの画面で隠れない範囲）：
  文字は横 14〜88%（右端のいいね・コメントのボタンを避ける）、縦 14〜85% の中に収める。
  この幅を超える行は、止めずに文字を小さくして収める（小さくしたことを画面に出す）。
  fx（テロップ演出。reel-telop-handoff.md §8。1本に2種類まで、うち1つは0〜3秒。
  カラオケのように同じ演出を声に合わせて何行にも使うのは1種類と数える）

fx の書き方：[{"type": 種類, "span": 場面, "row": 行, "at": 開始秒, "dur": 秒}, ...]
  span … "card"（タイトルカード）／"s2"／"s3"／"s4"／"choice"（場面の始まりからの秒で at を数える）
  row  … 何行目に効かせるか（0から。カードは main の行。省略時 0）
  種類：
    marker   1 蛍光マーカー：黄色の強調語の下に、左から右へマーカーを引く（dur 0.3〜0.4）
    circle   18 丸で囲む：黄色の強調語を手描き風の丸で囲む（dur 0.4）
    karaoke  19 カラオケ：行を左から黄色に塗る。声に合わせて dur を長めに
    handwrite 7 手書き：行を左から書いていくように出す（dur 0.5〜1.0）
    weight   15 太さを変えて迫る：細字→極太（dur 0.3。カードの行向け）
    decode   4 暗号を解く：●●● から言葉が現れる（dur 0.5。結末の言葉に1回まで）
    sticker  17 ステッカー：左上のラベルが貼られるように出る（dur 0.3。span は s2 など）
  10 言葉を積み上げる は一覧型の list_reel.py の役目なので、ここにはない
"""
import json, os, subprocess, sys
from PIL import Image, ImageDraw, ImageFont

BLACK = '/usr/share/fonts/opentype/noto/NotoSansCJK-Black.ttc'
WEIGHTS = [f'/usr/share/fonts/opentype/noto/NotoSansCJK-{w}.ttc'
           for w in ('Thin', 'Light', 'Regular', 'Medium', 'Bold')] + [BLACK]
MARKER, PEN = (255, 140, 60, 170), (255, 90, 80, 255)
FPS = 30
EMOJI = '/usr/share/fonts/truetype/noto/NotoColorEmoji.ttf'
WHITE, YELLOW, INK = (255, 255, 255, 255), (255, 228, 0, 255), (0, 0, 0, 255)
C = {'w': WHITE, 'y': YELLOW}

spec_path, src, out = sys.argv[1:4]
spec = json.load(open(spec_path))
if spec.get('invite') and spec.get('choice'):
    raise SystemExit('合言葉の案内（invite）がある回は、二択（choice）を入れない')
W, H = [int(v) for v in subprocess.run(
    ['ffprobe', '-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height',
     '-of', 'csv=p=0', src], capture_output=True, text=True).stdout.strip().split(',')]
K = W / 720  # 720x1280 基準のサイズを実寸に合わせる倍率
# セーフゾーン（§9）。右端13%はいいね・コメントのボタン、上12%はタブ、下15%はキャプションで隠れる
SAFE_L, SAFE_R, SAFE_T, SAFE_B = 0.14, 0.88, 0.14, 0.85
CX = (SAFE_L + SAFE_R) / 2 * W   # 文字の中心線（横）
MAXW = (SAFE_R - SAFE_L) * W     # 1行の最大幅


def jp(size, path=BLACK):
    return ImageFont.truetype(path, max(8, int(size * K)), index=0)


FX = spec.get('fx', [])
if len({f['type'] for f in FX}) > 2:
    raise SystemExit('テロップ演出は1本に2種類まで（reel-telop-handoff.md §8）')
for f in FX:
    if f['type'] not in ('marker', 'circle', 'karaoke', 'handwrite', 'weight', 'decode', 'sticker'):
        raise SystemExit(f"使えない演出です: {f['type']}（§8 の「使う演出」だけ）")


def ease(p):
    p = min(1.0, max(0.0, p))
    return 1 - (1 - p) ** 3


def fx_state(span, tl):
    """場面 span のローカル時刻 tl における演出の進み具合 {(type,row): 0〜1}。tl=None は完成形"""
    st = {}
    for f in FX:
        if f['span'] != span:
            continue
        p = 1.0 if tl is None else (tl - f.get('at', 0)) / f.get('dur', 0.4)
        st[(f['type'], f.get('row', 0))] = p if f['type'] in ('karaoke', 'weight') else ease(p)
    return st


def anim_len(span):
    return max([f.get('at', 0) + f.get('dur', 0.4) for f in FX if f['span'] == span], default=0)


def emoji_img(ch, size):
    f = ImageFont.truetype(EMOJI, 109)
    im = Image.new('RGBA', (136, 128), (0, 0, 0, 0))
    ImageDraw.Draw(im).text((0, 0), ch, font=f, embedded_color=True)
    im = im.crop(im.getbbox())
    s = int(size * K)
    return im.resize((s, int(im.height * s / im.width)), Image.LANCZOS)


SHRUNK = set()


def line(im, runs, y, size, stroke, fx=None):
    fx = fx or {}
    p = lambda k: fx.get(k)
    font_path = BLACK
    if p('weight') is not None:
        font_path = WEIGHTS[min(5, int(max(0.0, p('weight')) * 6))]
    d = ImageDraw.Draw(im)
    widths = [d.textlength(t, font=jp(size)) for t, _ in runs]
    total = sum(widths)
    if total > MAXW:
        # セーフゾーンからはみ出す行は、文字を小さくして収める
        r = MAXW / total * 0.98
        txt = "".join(t for t, _ in runs)
        if txt not in SHRUNK:
            SHRUNK.add(txt)
            print(f'  ※セーフゾーンに収めるため文字を小さくしました（{size}→{int(size * r)}px）: {txt}', file=sys.stderr)
        size, stroke = int(size * r), max(3, stroke * r)
        widths = [d.textlength(t, font=jp(size)) for t, _ in runs]
        total = sum(widths)
    f = jp(size, font_path)
    x0 = CX - total / 2
    h = int(size * K * 1.25)
    # 強調語（黄色）の範囲。なければ行全体
    hx, x = [], x0
    for (t, c), w in zip(runs, widths):
        if c == 'y':
            bb = d.textbbox((x, y), t.strip('「」『』、。'), font=jp(size))
            off = d.textlength(t[:len(t) - len(t.lstrip('「『'))], font=jp(size))
            hx.append((bb[0] + off, bb[2] + off))
        x += w
    ex0, ex1 = (hx[0][0], hx[-1][1]) if hx else (x0, x0 + total)
    if p('marker') is not None and p('marker') > 0:
        mk = Image.new('RGBA', im.size, (0, 0, 0, 0))
        ImageDraw.Draw(mk).rectangle(
            [ex0 - 6 * K, y + size * K * 0.78, ex0 - 6 * K + (ex1 - ex0 + 12 * K) * p('marker'), y + size * K * 1.32],
            fill=MARKER)
        im.alpha_composite(mk)
    layer = Image.new('RGBA', im.size, (0, 0, 0, 0))
    ld = ImageDraw.Draw(layer)
    x = x0
    for (t, c), w in zip(runs, widths):
        if p('decode') is not None:
            n = int(len(t) * p('decode'))
            t = t[:n] + '●' * (len(t) - n)
        ld.text((x, y), t, font=f, fill=C[c], stroke_width=int(stroke * K), stroke_fill=INK)
        x += w
    if p('karaoke') is not None:
        ky = Image.new('RGBA', im.size, (0, 0, 0, 0))
        kd, x = ImageDraw.Draw(ky), x0
        for (t, c), w in zip(runs, widths):
            kd.text((x, y), t, font=f, fill=YELLOW, stroke_width=int(stroke * K), stroke_fill=INK)
            x += w
        cut = int(x0 + total * min(1.0, max(0.0, p('karaoke'))))
        if cut > 0:
            layer.alpha_composite(ky.crop((0, 0, cut, H)), (0, 0))
    if p('handwrite') is not None:
        cut = int(x0 - 10 * K + (total + 20 * K) * p('handwrite'))
        mask = Image.new('L', im.size, 0)
        ImageDraw.Draw(mask).rectangle([0, 0, max(0, cut), H], fill=255)
        empty = Image.new('RGBA', im.size, (0, 0, 0, 0))
        layer = Image.composite(layer, empty, mask)
    im.alpha_composite(layer)
    if p('circle') is not None and p('circle') > 0:
        pad = 18 * K
        box = [ex0 - pad, y - pad * 0.4, ex1 + pad, y + size * K * 1.25 + pad * 0.2]
        ImageDraw.Draw(im).arc(box, start=-110, end=-110 + 375 * p('circle'), fill=PEN, width=int(6 * K))
    return y + h


def label(im, fx=None):
    t = spec['label']
    size = 26
    tw = ImageDraw.Draw(im).textlength(t, font=jp(size))
    if tw + 24 * K > MAXW:
        size = int(size * (MAXW - 24 * K) / tw)
        tw = ImageDraw.Draw(im).textlength(t, font=jp(size))
    f = jp(size)
    # 上12%は TikTok のタブ（フォロー中／おすすめ）に隠れるので、セーフゾーンの左上に置く
    x0, y0 = SAFE_L * W, SAFE_T * H
    lw, lh = int(tw + 24 * K), int(44 * K)
    tag = Image.new('RGBA', (lw, lh), YELLOW)
    ImageDraw.Draw(tag).text((12 * K, (44 * K - size * K * 1.25) / 2 + 1 * K), t, font=f, fill=INK)
    sp = (fx or {}).get(('sticker', 0))
    if sp is not None:
        if sp <= 0:
            return
        sc = 1.25 - 0.25 * sp
        tag = tag.resize((int(lw * sc), int(lh * sc)), Image.LANCZOS).rotate(
            -4 * (1 - sp) - 1.5, expand=True, resample=Image.BICUBIC)
        x0 -= (tag.width - lw) / 2
        y0 -= (tag.height - lh) / 2
    im.alpha_composite(tag, (int(x0), int(y0)))


def rowfx(st, row):
    return {k[0]: v for k, v in st.items() if k[1] == row and k[0] != 'sticker'}


def card(path, tl=None):
    # 悩みを代弁するタイトルカードは、画面を少し暗くして中央の言葉を立たせる
    st = fx_state('card', tl)
    dim = int(255 * spec.get('card_dim', 0.35))
    im = Image.new('RGBA', (W, H), (0, 0, 0, dim))
    c = spec['card']
    if 'y' in c:
        y = c['y'] * H / 1280
    else:
        # 冒頭のテロップは画面のまん中（上から約50%）に中心をそろえる（§9）
        y = 0.505 * H - (card_body(Image.new('RGBA', (W, H)), 0, {}) - 0) / 2
    card_body(im, y, st)
    im.save(path)


def card_body(im, y, st):
    c = spec['card']
    sc = c.get('scale', 1.0)  # 冒頭チェックで「最初の字幕を大きく」と出たときに使う
    if c.get('pre'):
        y = line(im, [(c['pre'], 'w')], y, int(40 * sc), 6) + 10 * K
    for i, row in enumerate(c['main']):
        big = any(col == 'Y' for _, col in row)
        runs = [(t, col.lower()) for t, col in row]
        y = line(im, runs, y, int((112 if big else 80) * sc), 11 if big else 9, rowfx(st, i))
    if c.get('mutter'):
        y = line(im, [(c['mutter'], 'w')], y + 14 * K, 32, 5, rowfx(st, len(c['main'])))
    y = invite(im, 'card', y)
    return y


def invite(im, where, y):
    # コメントの合言葉でDMが届く案内（spec の invite）。小さめの文字で下に足す
    rows = spec.get('invite', {}).get(where)
    if not rows:
        return y
    y += 18 * K
    for row in rows:
        y = line(im, [tuple(r) for r in row], y, 34, 5)
    return y


def sub(path, rows, cta=None, choice=None, y_base=None, span=None, tl=None):
    st = fx_state(span, tl)
    im = Image.new('RGBA', (W, H), (0, 0, 0, 0))
    d = ImageDraw.Draw(im)
    label(im, st)
    y = (y_base if y_base is not None else spec.get('sub_y', 576)) * H / 1280
    for i, row in enumerate(rows):
        y = line(im, [tuple(r) for r in row], y, 46, 7, rowfx(st, i))
    if cta:
        y += 10 * K
        for t in cta:
            y = line(im, [(t, 'w')], y, 28, 5)
    if choice:
        y += 18 * K
        y = line(im, [tuple(r) for r in choice['q']], y, 38, 6) + 4 * K
        cs = 40
        items = [('👍', choice['a']), ('🙌', choice['b'])]
        while True:
            f, em, gap = jp(cs), 46 * K * cs / 40, 40 * K * cs / 40
            widths = [em + 10 * K + d.textlength(t, font=f) for _, t in items]
            if sum(widths) + gap <= MAXW or cs <= 24:
                break
            cs -= 2
        x = CX - (sum(widths) + gap) / 2
        # 2つを比べやすいように、👍は黄色、🙌は白で色を分ける
        for (e, t), w, col in zip(items, widths, (YELLOW, WHITE)):
            im.alpha_composite(emoji_img(e, int(46 * cs / 40)), (int(x), int(y + 2 * K)))
            d.text((x + em + 10 * K, y - 4 * K), t, font=f, fill=col,
                   stroke_width=int(6 * K), stroke_fill=INK)
            x += w + gap
        y += 56 * K * cs / 40
    if span in ('s4', 'choice'):
        y = invite(im, 'end', y)
    if y > SAFE_B * H:
        print(f'※{span} の文字がセーフゾーンの下（{SAFE_B:.0%}）にはみ出しています。行を減らしてください')
    im.save(path)


tmp = os.path.join(os.path.dirname(os.path.abspath(out)), '_lt')
os.makedirs(tmp, exist_ok=True)
t2, t3, t4, end = spec['t2'], spec['t3'], spec['t4'], spec['end']
loop = spec.get('loop', 2.0)
# 字幕の位置は場面ごとに変えられる（s2_y／s3_y／s4_y、720x1280基準。主役の物と重ならない側へ）
NAMES = ['card', 's2', 's3', 's4', 'choice']
draw = [
    lambda p, tl=None: card(p, tl),
    lambda p, tl=None: sub(p, spec['s2'], y_base=spec.get('s2_y'), span='s2', tl=tl),
    lambda p, tl=None: sub(p, spec['s3'], y_base=spec.get('s3_y'), span='s3', tl=tl),
    lambda p, tl=None: sub(p, spec['s4'], cta=spec['cta'], y_base=spec.get('s4_y'), span='s4', tl=tl),
    lambda p, tl=None: sub(p, spec['s4'], cta=None if spec.get('choice') else spec['cta'], choice=spec.get('choice'), y_base=spec.get('s4_y'), span='choice', tl=tl),
]
spans = [(0, t2), (t2, t3), (t3, t4), (t4, end), (end, end + loop)]
anims = {}  # 場面番号 -> 演出が終わるまでの秒数（その間はコマ送りの画像を重ねる）
for i, fn in enumerate(draw):
    fn(f'{tmp}/{i}.png')
    a = min(anim_len(NAMES[i]), spans[i][1] - spans[i][0])
    if a > 0:
        n = int(round(a * FPS)) + 1
        for k in range(n):
            fn(f'{tmp}/a{i}_{k:04d}.png', k / FPS)
        anims[i] = n / FPS

# 映像：本編 0〜end ＋ Scene 1 の頭 loop 秒（ループ）。音は切れ目にフェード、全体を持ち上げる
gain = spec.get('gain_db', 0)
pre = []
for blur in spec.get('blur', []):  # [start, end, x, y, w, h(, 強さ)]（割合。強さは既定20。物の形を残したいときは8前後）
    s, e, bx, by, bw, bh = blur[:6]
    pre.append((s, e, bx, by, bw, bh, blur[6] if len(blur) > 6 else 20))
fc = (f"[0:v]trim=0:{end},setpts=PTS-STARTPTS[va];"
      f"[0:v]trim=0:{loop},setpts=PTS-STARTPTS[vb];"
      f"[0:a]atrim=0:{end},asetpts=PTS-STARTPTS,afade=t=in:d=0.05,afade=t=out:st={end-0.12}:d=0.12[aa];"
      f"[0:a]atrim=0:{loop},asetpts=PTS-STARTPTS,afade=t=in:d=0.12,afade=t=out:st={loop-0.3}:d=0.3[ab];"
      f"[va][aa][vb][ab]concat=n=2:v=1:a=1[v0][a0];")
last = '[v0]'
for i, (s, e, bx, by, bw, bh, bs) in enumerate(pre):
    fc += (f"{last}split[bs{i}][bb{i}];[bb{i}]crop=iw*{bw}:ih*{bh}:iw*{bx}:ih*{by},boxblur={bs}:2[bl{i}];"
           f"[bs{i}][bl{i}]overlay=W*{bx}:H*{by}:enable='between(t,{s},{e})'[vbl{i}];")
    last = f'[vbl{i}]'
inputs, k = [], 1
for i, (s, e) in enumerate(spans):
    inputs.append(['-i', f'{tmp}/{i}.png'])
    st_from = s
    if i in anims:
        inputs.append(['-framerate', str(FPS), '-i', f'{tmp}/a{i}_%04d.png'])
        fc += (f"[{k+1}:v]setpts=PTS-STARTPTS+{s}/TB[an{i}];"
               f"{last}[an{i}]overlay=0:0:eof_action=pass:enable='between(t,{s},{s + anims[i] - 0.001})'[oa{i}];")
        last = f'[oa{i}]'
        st_from = s + anims[i] - 0.001
    fc += f"{last}[{k}:v]overlay=0:0:enable='between(t,{st_from},{e})'[o{i}];"
    last = f'[o{i}]'
    k += 2 if i in anims else 1
fc += f"[a0]volume={gain}dB,alimiter=limit=0.35:level=disabled[aout]"
cmd = ['ffmpeg', '-y', '-v', 'error', '-i', src]
for a in inputs:
    cmd += a
cmd += ['-filter_complex', fc, '-map', last, '-map', '[aout]', '-c:v', 'libx264', '-crf', '18',
        '-preset', 'medium', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '160k',
        '-movflags', '+faststart', out]
subprocess.run(cmd, check=True)
print('wrote', out)
