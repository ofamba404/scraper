"""List component scope ids (Vue data-v-*, Svelte svelte-*) in a reference SSR page + CSS.
Usage: python port-scopes.py ref/ssr.html ref/entry.css ref/index.css ...
Ids with markup=0, or whose first element is a component you replace (header, cart, preloader, popup,
logo svg), go into port.config.json "dropScopes"."""
import re
import sys
from collections import defaultdict
from pathlib import Path

sys.stdout.reconfigure(encoding="utf-8")
ssr = Path(sys.argv[1]).read_text(encoding="utf-8")
css = "\n".join(re.findall(r"<style[^>]*>([\s\S]*?)</style>", ssr[: ssr.find("</head>")]))
css += "\n".join(Path(p).read_text(encoding="utf-8") for p in sys.argv[2:])
body = ssr[ssr.find("<body") :]
attr = r"data-(?:v|svelte|s)-([0-9a-z]{6,10})"
in_markup = defaultdict(int)
for i in re.findall(attr, body):
    in_markup[i] += 1
by_id = defaultdict(list)
for m in re.finditer(r"([^{}]+)\{", css):
    for i in set(re.findall(rf"\[{attr}\]", m.group(1))):
        s = re.sub(rf"\[{attr}\]", "", m.group(1)).strip()
        if s not in by_id[i]:
            by_id[i].append(s)
for i, sels in sorted(by_id.items(), key=lambda kv: -len(kv[1])):
    first = re.search(rf"<(\w+)([^>]*data-(?:v|svelte|s)-{i}[^>]*)>", body)
    tag = ""
    if first:
        c = re.search(r'(?:class|id)="([^"]*)"', first.group(2))
        tag = f"<{first.group(1)} {c.group(1)[:36] if c else ''}>"
    print(f"{i} rules={len(sels):3} markup={in_markup.get(i, 0):4} {tag:42} | {' ; '.join(x[:34] for x in sels[:4])}")
