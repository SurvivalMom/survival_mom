# AGENTS.md（Muse など、Claude Code 以外の AI エージェント向け）

このファイルは `CLAUDE.md` と同じ決まりです。決まりを変えるときは、`CLAUDE.md` と両方を直してください。

## スキル（作業の手順書）
次のファイルを読んでから作業してください（Muse では `read_skill` か、SKILL.md を直接読む）。
- 両アカウントの投稿・note・LP・アプリ・画像を作る／直す／チェックするとき（声・色・言葉の決まり）：`.claude/skills/survival-mam-brand/SKILL.md`
- アプリ・LP・体験版・購入後ページを作る／直す：`.claude/skills/survival-mom-app/SKILL.md`
- survival_mom の週次コンテンツ（note・画像・リール台本・キャプション）：`.claude/skills/survival-mom-weekly/SKILL.md`
- note・LP・販売文・キャプションなど書いた文の採点：`content/_playbook/writing-scorecard.md`（関門と点数の内訳を残す）
- リールのテーマを選ぶとき：`content/_playbook/persona-research.md` の §5（すぐ前の2本とテーマ・1文目を重ねない。care_design_lab の「聞き返す・すぐ答える・考えさせる」は1つのテーマとして扱う）
- note の有料記事を下書き保存の手前まで仕上げるとき：`.claude/skills/note-paid-article-finish/SKILL.md`（値段は案まで、公開・送信はしない）
- 誰が何をするか、どの版を最終版にするか：`content/_playbook/roles-and-final-version.md`
- リール・投稿を公開する日：`content/_playbook/publish-checklist.md`
- テロップなしの下書き動画を作るとき：`content/caredesign/_playbook/reel-telop-handoff.md` の §11（1文目を先に決める・声なしで静かに始めない・すぐ前の2本と重ねない）

## 決まり（CLAUDE.md と同じ）

- 返事は日本語で書く（作業報告・説明・質問もすべて日本語）。
- CARE DESIGN LAB（content/caredesign/）のリール・AI動画の台本を書く・直すとき、
  動画にテロップを入れるときは、先に `content/caredesign/_playbook/reel-telop-handoff.md` を読む。
  テロップの入れ方（@light_kaigo型）、最後の二択の問いかけ、ループ構成、動画の仕上げ手順がまとまっている。
- 変更はブランチを切ってプルリクエストにし、main にマージする。
  GitHub で最新版を見るときは、ブランチを main にして確認する。
- リール動画を仕上げたら、渡す前に `content/_playbook/reel-hook-check.md` の手順で冒頭チェック
  （冒頭6秒チェッカーと同じ分析）をかけ、伸びた例と比べて足りない要素のうち撮り直さずに直せるものを直してから渡す。
- 両アカウントとも、同じリールを Instagram・TikTok・YouTube ショートの3か所に出している。
  週次の下書きを作るときは `content/_playbook/cross-platform-shorts.md` を読み、「下書き」シートの
  L列（TikTok キャプション：検索される言葉＋毎回二択）と M列（YouTube ショートのタイトル）も書く。動画は作り分けない。
- 誰が何をするか、どの版を最終版にするかは `content/_playbook/roles-and-final-version.md` に従う
  （本人が版を指定したときはそれを優先。Muse が作ると決まった回は Claude は別の版を作らない）。
- リール・投稿を公開する日は `content/_playbook/publish-checklist.md` の順に進める
  （全媒体の行を並べた確認文、ログイン中のアカウント、AIで作成、表紙、同時シェアオフ）。
- note の有料記事を仕上げるときは `.claude/skills/note-paid-article-finish/SKILL.md` を使う
  （下書き保存まで。値段は案を出すだけで、決めるのは本人。公開・送信はしない）。
- 動画づくりのプラグイン Lemo-Opuscar（lemo-opuscar@lemolab）は入れてあるが、**ユーザーに聞かずに使わない**。
  動画は基本 NoLang で作る（ただし**リールは NoLang で作らない**。NoLang は YouTube の説明動画など横長の動画用）。Lemo-Opuscar の方が向いていると思ったとき（ブランドの世界観を見せる短い作品など、
  1本30〜60分・AI の使用量が多くてもよい「ここぞ」の1本）は、理由と NoLang との違いを添えて「Lemo-Opuscar で作りませんか？」と
  先に提案し、ユーザーが「使って」と言ってから使う。
