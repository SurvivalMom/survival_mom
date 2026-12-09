#!/usr/bin/env python3
"""AI中継Worker（survivalmom-ai）経由で Gemini に画像をつくってもらう。

Canva の画像生成が上限に達したときの代わり。リールのサムネの「背景の絵」づくりに使い、
文字はこれまでどおり reel_thumbnail.py で入れ直す。

使い方:
  python3 content/_playbook/gen_image.py プロンプト.txt 出力.png [--ratio 9:16] [--size 1080x1920]
  （プロンプトはファイルで渡す。"-" なら標準入力から読む）

- Worker の画像づくりは、合言葉ヘッダー x-sm-key つきの呼び出しだけを受け付ける（公開ページからは使えない）。
  Claude Code のクラウド環境では、ネットワークのシークレットとして登録した合言葉が自動で付く。
  手元のパソコンで動かすときは、環境変数 SM_KEY に合言葉を入れる。
- まず無料の Cloudflare Workers AI（FLUX.2 klein、1日6枚ほど）で描き、使い切った日は有料の Gemini（1枚約0.04ドル）に切り替わる。
"""
import argparse, base64, json, os, subprocess, sys, time, urllib.error, urllib.request

AI_URL = 'https://survivalmom-ai.sr-g-solti.workers.dev/'


def generate(prompt, ratio):
    body = json.dumps({'mode': 'image', 'prompt': prompt, 'aspect_ratio': ratio}).encode()
    headers = {'Content-Type': 'application/json', 'User-Agent': 'survivalmom-gen-image/1.0'}
    if os.environ.get('SM_KEY'):
        headers['x-sm-key'] = os.environ['SM_KEY']
    for n, wait in enumerate([5, 15, None]):
        req = urllib.request.Request(AI_URL, data=body, headers=headers)
        try:
            with urllib.request.urlopen(req, timeout=180) as r:
                data = json.loads(r.read())
        except urllib.error.HTTPError as e:
            try:
                data = json.loads(e.read())
            except Exception:
                data = {'error': f'HTTP {e.code}'}
        if data.get('image'):
            print(f"つくったAI: {data.get('provider')}（{data.get('model')}）", file=sys.stderr)
            return base64.b64decode(data['image']['data'])
        if data.get('error') in ('upstream_error', 'no_image') and data.get('status', 500) in (429, 500, 503) and wait:
            print(f'うまくいかなかったので {wait} 秒後にやり直します（{n + 1}回目）: {data}', file=sys.stderr)
            time.sleep(wait)
            continue
        sys.exit(f'画像をつくれませんでした: {data}')


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('prompt_file')
    ap.add_argument('out')
    ap.add_argument('--ratio', default='9:16')
    ap.add_argument('--size', default='1080x1920', help='書き出す大きさ（空にするとAIの原寸のまま）')
    a = ap.parse_args()
    prompt = sys.stdin.read() if a.prompt_file == '-' else open(a.prompt_file, encoding='utf-8').read()
    raw = generate(prompt, a.ratio)
    tmp = a.out + '.raw'
    with open(tmp, 'wb') as f:
        f.write(raw)
    if a.size:
        w, h = a.size.split('x')
        # 縦横比を保って拡大し、はみ出た分を中央で切りそろえる
        subprocess.run(['ffmpeg', '-v', 'error', '-y', '-i', tmp, '-vf',
                        f'scale={w}:{h}:force_original_aspect_ratio=increase:flags=lanczos,crop={w}:{h}',
                        a.out], check=True)
        os.remove(tmp)
    else:
        os.replace(tmp, a.out)
    print(a.out)


if __name__ == '__main__':
    main()
