# Tool logos

Claude Code and Codex are unmodified PNG artwork from the vendors' official Visual Studio Code extensions. Retrieved 2026-12-01. These identify the tools; they are not Pitwall branding.

- `claude-code.png`: [Claude Code, published by Anthropic](https://marketplace.visualstudio.com/items?itemName=anthropic.claude-code). [Original icon](https://anthropic.gallerycdn.vsassets.io/extensions/anthropic/claude-code/2.1.333/1796077753845/Microsoft.VisualStudio.Services.Icons.Default).
- `codex.png`: [Codex, published by OpenAI](https://marketplace.visualstudio.com/items?itemName=openai.chatgpt). [Original icon](https://openai.gallerycdn.vsassets.io/extensions/openai/chatgpt/26.51120.50957/1795554019796/Microsoft.VisualStudio.Services.Icons.Default).

- `github.svg`: the GitHub mark, drawn from the `mark-github` 16-pixel path in [GitHub's Primer Octicons](https://github.com/primer/octicons) (MIT), set in white on a dark rounded tile so it reads in both themes. It marks the GitHub CLI sign-in on Tool sign-in.

The vendor retains ownership of its artwork and trademarks. The repo's license does not relicense these assets.

`../logos.ts` embeds these exact files as base64 PNG data URLs so the dashboard makes no requests to vendor servers. To regenerate it from the repository root:

```python
from pathlib import Path
import base64
root = Path('dashboard/src/ui/floor')
lines = ['// Vendor artwork. Sources and reproduction are recorded in assets/README.md.', 'export const logos = {']
for tool, name in [('claude', 'claude-code'), ('codex', 'codex')]:
    encoded = base64.b64encode((root / 'assets' / (name + '.png')).read_bytes()).decode()
    lines.append(f'  {tool}: "data:image/png;base64,{encoded}",')
encoded = base64.b64encode((root / 'assets' / 'github.svg').read_bytes()).decode()
lines.append(f'  github: "data:image/svg+xml;base64,{encoded}",')
lines.append('} as const;')
(root / 'logos.ts').write_text('\n'.join(lines) + '\n')
```

# Pitwall identity

The owner approved the charcoal header, Sora semibold wordmark and Twin Turn mark on 2026-12-01. `pitwall.svg` is the original editable symbol. `sora-600.ttf` is Sora 600 from Google Fonts, licensed under the adjacent `sora-LICENSE.txt`. `../identity.ts` embeds the mark. The decision record and provenance are in `docs/brand/pitwall/brand-pack/`.

# Text fonts

The owner approved the Frost and Night material on 2026-12-03, set in Geist and Geist Mono. `geist-variable.woff2` and `geist-mono-variable.woff2` are the unmodified variable fonts `Geist-Variable.woff2` and `GeistMono-Variable.woff2` from the official `geist` npm package, version 1.9.2, published by Vercel (tarball SHA-256 `febc71ab4c9c06b9085f5e8be83847d91510dbef89b57fe8d45fce911a6ac271`). Retrieved 2026-12-03. They are licensed under the SIL Open Font License 1.1, copied unchanged as `geist-LICENSE.txt`. The license names no Reserved Font Name. The OFL allows bundling and redistribution with software as long as the fonts are not sold by themselves and the license travels with them.

All three fonts are served by the Worker from `/fonts/`, so no page calls a font service. `../../material/fonts.ts` holds them as base64. To regenerate it from the repository root:

```js
// node --input-type=module -e "<this snippet>"
import { readFileSync, writeFileSync } from "node:fs";
const dir = "dashboard/src/ui/floor/assets/";
const files = [["geist-1.9.2.woff2", "geist-variable.woff2", "font/woff2"], ["geist-mono-1.9.2.woff2", "geist-mono-variable.woff2", "font/woff2"], ["sora-600.ttf", "sora-600.ttf", "font/ttf"]];
const lines = ["// Bundled fonts, served from /fonts/. Sources and licenses: ../floor/assets/README.md.", "export const fonts: Record<string, { type: string; data: string }> = {"];
for (const [path, file, type] of files) lines.push(`  "${path}": { type: "${type}", data: "${readFileSync(dir + file).toString("base64")}" },`);
lines.push("};");
writeFileSync("dashboard/src/ui/material/fonts.ts", lines.join("\n") + "\n");
```

A font's served path carries its version and is cached for a year. Change the path when a file changes.
