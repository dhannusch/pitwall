# Third-party notices

The root MIT license covers Pitwall's original code. It does not replace the licenses or trademark rights of the material below. Installed dependencies retain the licenses distributed in their packages.

## Codex protocol declarations

`daemon/src/drivers/codex-protocol.ts` includes declarations derived from the generated app-server protocol of [OpenAI Codex, version 0.172.0](https://github.com/openai/codex/tree/rust-v0.172.0). OpenAI's upstream project is licensed under Apache License 2.0. Copies of the upstream [license](third_party/licenses/codex-APACHE-2.0.txt) and [notice](third_party/licenses/codex-NOTICE.txt) are included. Pitwall narrows the declarations to the methods and fields its driver uses. This material retains its upstream terms.

## Fonts

- **Sora**, Copyright 2019 The Sora Project Authors. SIL Open Font License 1.1. The bundled font and [license](dashboard/src/ui/floor/assets/sora-LICENSE.txt) are in the dashboard assets. The README wordmark uses outlines from Sora 600.
- **Geist and Geist Mono**, Copyright 2023 Vercel, in collaboration with basement.studio, as identified in the bundled [license](dashboard/src/ui/floor/assets/geist-LICENSE.txt). SIL Open Font License 1.1. Asset versions and provenance are in the [asset notes](dashboard/src/ui/floor/assets/README.md).
- Historical design previews may bundle fonts with adjacent license files. Preserve those notices when redistributing the previews.

## Product artwork and trademarks

The Claude Code and Codex PNGs identify the tools and come unchanged from their vendors' official Visual Studio Code extensions. Their sources are recorded in the [asset notes](dashboard/src/ui/floor/assets/README.md). Anthropic and OpenAI retain their respective artwork and trademark rights. These assets are not relicensed under MIT. The GitHub mark identifies the GitHub CLI sign-in. Its path comes from GitHub's MIT-licensed Primer Octicons, and GitHub retains its trademark rights.

Follow the applicable vendor guidelines when reusing product artwork: [Claude Code legal and compliance](https://code.claude.com/docs/en/legal-and-compliance) and [OpenAI brand guidelines](https://openai.com/brand/) and [GitHub logos](https://github.com/logos). Pitwall does not imply affiliation or endorsement.

The Pitwall symbol is original project artwork. The README logo files and screenshots are described in [docs/images/README.md](docs/images/README.md).

## QR codes

The dashboard bundles qrcode-generator 2.0.4 by Kazuhiko Arase, licensed under MIT. Its [upstream MIT license](third_party/licenses/qrcode-generator-MIT.txt) is included in the dashboard release LICENSES.txt and bundle banner. Source: [qrcode-generator](https://github.com/kazuhikoarase/qrcode-generator).

## Settings icon

The settings gear is Heroicons cog-6-tooth by Tailwind Labs, Inc., under the [MIT license](third_party/licenses/heroicons-MIT.txt). Its upstream source is recorded in dashboard/src/ui/material/icons.ts. The dashboard release includes the license in LICENSES.txt and its bundle banner.
