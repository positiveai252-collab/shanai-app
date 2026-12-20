# index.src.html の __LOGO__ をロゴ画像(data URI)に置き換えて public/index.html を作る
import sys
src = open('index.src.html', encoding='utf-8').read()
b64 = open(sys.argv[1] if len(sys.argv) > 1 else '/home/user/shanai-appscript-old/logo.b64').read().strip()
uri = b64 if b64.startswith('data:') else 'data:image/png;base64,' + b64
open('public/index.html', 'w', encoding='utf-8').write(src.replace('__LOGO__', uri))
