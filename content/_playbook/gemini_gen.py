"""
Gemini で画像・動画を作る（Cloudflare の窓口 survivalmom-ai 経由。鍵は窓口の中にあり、ここには置かない）。
窓口は合言葉ヘッダー x-sm-key つきの呼び出しだけを受け付ける。Claude Code の環境では
ネットワークのシークレットとして自動で付く。手元で使うときは環境変数 SM_KEY に入れる。

usage:
  python3 gemini_gen.py image prompt.txt out.png [--aspect 9:16] [--model gemini-2.5-flash-image|imagen-4.0-generate-001]
  python3 gemini_gen.py video prompt.txt out.mp4 [--aspect 9:16] [--model veo-3.0-generate-001] [--seconds 8]

動画は数分かかる。10秒ごとに様子を見て、できたら mp4 を保存する（最大15分）。
使った分は窓口の GEMINI_API_KEY の Google のプロジェクトに課金される。
"""
import argparse, base64, json, os, sys, time, urllib.request, urllib.error

URL = 'https://survivalmom-ai.sr-g-solti.workers.dev'


def post(body, raw=False, timeout=120):
    headers = {'Content-Type': 'application/json'}
    if os.environ.get('SM_KEY'):
        headers['x-sm-key'] = os.environ['SM_KEY']
    req = urllib.request.Request(URL, data=json.dumps(body).encode(), headers=headers, method='POST')
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            data = r.read()
    except urllib.error.HTTPError as e:
        data = e.read()
        try:
            err = json.loads(data)
        except Exception:
            err = {'error': data[:300].decode('utf-8', 'replace')}
        raise SystemExit(f'窓口のエラー（{e.code}）: {err}')
    return data if raw else json.loads(data)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('kind', choices=['image', 'video'])
    ap.add_argument('prompt_file')
    ap.add_argument('out')
    ap.add_argument('--aspect', default='9:16')
    ap.add_argument('--model')
    ap.add_argument('--seconds', type=int)
    ap.add_argument('--negative')
    a = ap.parse_args()
    prompt = open(a.prompt_file, encoding='utf-8').read().strip()
    body = {'gen': a.kind, 'prompt': prompt, 'aspectRatio': a.aspect}
    if a.model:
        body['model'] = a.model

    if a.kind == 'image':
        r = post(body)
        open(a.out, 'wb').write(base64.b64decode(r['image']))
        print('wrote', a.out, r.get('model'), r.get('mime'))
        return

    if a.seconds:
        body['durationSeconds'] = a.seconds
    if a.negative:
        body['negativePrompt'] = a.negative
    op = post(body)['operation']
    print('started', op, flush=True)
    for _ in range(90):
        time.sleep(10)
        st = post({'gen': 'video_status', 'operation': op})
        if st.get('done'):
            if st.get('error') or not st.get('has_video'):
                raise SystemExit(f"動画を作れませんでした: {st.get('error') or st.get('filtered') or '映像なし'}")
            open(a.out, 'wb').write(post({'gen': 'video_file', 'operation': op}, raw=True, timeout=300))
            print('wrote', a.out)
            return
    raise SystemExit(f'15分たってもできませんでした。operation: {op}')


if __name__ == '__main__':
    main()
