# Tool logos

Unmodified PNG artwork from the vendors' official Visual Studio Code extensions. Retrieved 2026-12-01. These identify the tools; they are not Pitwall branding.

- `claude-code.png`: [Claude Code, published by Anthropic](https://marketplace.visualstudio.com/items?itemName=anthropic.claude-code). [Original icon](https://anthropic.gallerycdn.vsassets.io/extensions/anthropic/claude-code/2.1.333/1796077753845/Microsoft.VisualStudio.Services.Icons.Default).
- `codex.png`: [Codex, published by OpenAI](https://marketplace.visualstudio.com/items?itemName=openai.chatgpt). [Original icon](https://openai.gallerycdn.vsassets.io/extensions/openai/chatgpt/26.51120.50957/1795554019796/Microsoft.VisualStudio.Services.Icons.Default).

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
lines.append('} as const;')
(root / 'logos.ts').write_text('\n'.join(lines) + '\n')
```

# Pitwall identity

The owner approved the charcoal header, Sora semibold wordmark and Twin Turn mark on 2026-12-01. `pitwall.svg` is the original editable symbol. `sora-600.ttf` is Sora 600 from Google Fonts, licensed under the adjacent `sora-LICENSE.txt`. `../identity.ts` embeds these local assets so the page needs no font service. The decision record and provenance are in `docs/brand/pitwall/brand-pack/`.
