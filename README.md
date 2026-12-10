# iPod nano AI Theme Maker

An AI powered theme maker for the **iPod nano 6th and 7th generation**. Describe
the look you want, let an image model draw the wallpapers and app icons, tweak
the result, then download a ready-to-restore IPSW — or publish the theme to the
public gallery.

Everything runs in your browser. No account, no server, no build step: the
firmware is unpacked, themed and repacked in JavaScript on your own machine.

- **Maker:** <https://zeone.2bd.net/ipod-nano-ai-theme-maker/>
  (GitHub Pages redirects here from
  <https://zevrochon-hash.github.io/ipod-nano-ai-theme-maker/>)
- **Gallery:** <https://zeone.2bd.net/ipod-nano-ai-theme-maker/themes/>

It is modelled on the excellent [asset replacer](https://asset-replacer.zeehondie.net/)
by zeehondie, and builds on the research in
[nfzerox/ipod_theme](https://github.com/nfzerox/ipod_theme), CUB3D's
[ipod_sun](https://github.com/CUB3D/ipod_sun), the
[ipodhax](https://github.com/760ceb3b9c0ba4872cadf3ce35a7a494/ipodhax) tool and
spotlightishere's [silverutil](https://github.com/spotlightishere/silverutil).

## What it can do

- **Generate a whole theme from a prompt.** Gemini reads the theme guidelines
  and turns your idea into a plan: a palette, a list of wallpapers and app
  icons, and generation prompts for each one. One click then draws every piece
  of artwork in the plan.
- **Generate or recolour individual assets.** Pick any asset from the firmware,
  describe it, or use the hue / saturation / lightness controls to recolour it.
  The classic request — *"make it a lighter shade of green"* — is one slider.
- **Use reference images.** Drop in a few pictures and the image model uses them
  as style references.
- **Bring your own firmware.** Download a stock firmware from the built-in list
  or upload an IPSW you already have. The device (nano 6 or nano 7) and the
  build variant (2015 or 2012) are detected and configured automatically.
- **Live iPod preview.** A canvas preview shows the home screen with your
  wallpaper and icons as you change them.
- **Publish to the gallery.** Answer *"Would you like to make your theme
  public?"* and the theme appears on the gallery page with a preview and a
  download link.
- **Stays polite when it is busy.** If the AI provider reports a usage limit
  (HTTP 429) the app says so, tells you when to come back, and points you at the
  option of using your own key instead of failing mysteriously.

## AI providers

The app calls providers straight from your browser — all three send the CORS
headers this needs — so no key is ever forwarded to a server of ours.

| Provider | Text | Images | Notes |
| --- | --- | --- | --- |
| Google Gemini | yes | yes | used by default; the cheapest text model is selected |
| OpenAI | yes | yes (`gpt-image-1`) | your own key |
| Anthropic | yes | no | text only |

The default Gemini key is **shipped encrypted** in `js/secret.js`
(AES-256-GCM, key derived with PBKDF2-SHA-256). This keeps it out of casual
sight, but be honest with yourself: *a key that a browser can use is a key a
determined visitor can recover*. It is obfuscation, not secrecy. The free tier
of the default key covers the text model but **has no image quota**, so the
maker says so up front and asks for your own key before drawing artwork.
Recolouring, uploading artwork and building the firmware all work without any
key.

Bring your own key in the **Theme plan** card. "Remember this key" keeps it in
`localStorage`; otherwise it lives only in the page.

## Firmware

The maker never hosts Apple's firmware. Depending on the choice you make it
either downloads a firmware at request time or asks you to supply one:

- **iPod nano 7 (2015, recommended)** — downloaded from
  `ipsw.zeehondie.net`. This is the only mirror we found that sends CORS headers,
  so it is the one a browser can read. It is byte-identical to Apple's stock
  `1.1.2 (39A10023)` firmware except for the OS/disk section swap, which is what
  makes a theme survive a reboot.
- **iPod nano 7 (2012, untethered)** — rebuilt from the same base by undoing the
  OS/disk swap, setting the resource section's format byte to `0x03`, and using
  the `1.0.4 (37A40005)` manifest, exactly like the upstream tool.
- **iPod nano 6 (1.2)** — Apple's CDN does **not** send CORS headers, so the
  browser cannot read the file directly. Choose the option and the stock
  `36B10147` IPSW opens in your downloads folder; upload it back to theme it.

Apple's stock firmwares are listed in the upstream README:

- nano 7, 2015: <https://secure-appldnld.apple.com/ipod/sbml/osx/bundles/031-59796-20160525-8E6A5D46-21FF-11E6-89D1-C5D3662719FC/iPod_1.1.2_39A10023.ipsw>
- nano 7, 2012: <https://secure-appldnld.apple.com/iPod/SBML/osx/bundles/031-26260-201500810-D2BC269E-3FBC-11E5-885A-067B3A53DB92/iPod_1.0.4_37A40005.ipsw>
- nano 6: <https://secure-appldnld.apple.com/iPod/SBML/osx/bundles/041-1920.20111004.CpeEw/iPod_1.2_36B10147.ipsw>

### How the rebuild works

An IPSW is a ZIP holding `Firmware.MSE`. The MSE is a container of signed
sections (`disk`, `diag`, `appl`, `rsrc`, `osos`, …). The artwork lives in
`SilverImagesDB.LE.bin` inside a FAT16 volume inside the `rsrc` section.

The maker **patches in place**: the new image database has exactly the same size
as the old one, so the FAT volume, the `rsrc` img1 container, the MSE section
lengths and every device offset stay exactly where Apple put them. Only bytes
inside the image database change. That is the safest possible edit — a themed
firmware differs from the stock one only where the artwork does.

The format knowledge is implemented from scratch in `js/ipsw/` (ZIP, MSE, img1,
FAT16, SilverDB) and verified byte-for-byte against the reference firmwares:

```
npm test           # MSE / img1 / FAT16 / SilverDB round trips
npm run test:build # build a themed firmware and check the layout
npm run test:publish # build a patch, rebuild from it, compare with a direct edit
```

### Restoring

Restoring a custom firmware **erases the iPod** — back up your media first. Use
iTunes/Finder (hold Option/Shift and click *Check for Update*, then pick the
IPSW) or a tool such as `ipodscsi_linux`. The OS/disk swap means a themed nano 6
boots into disk mode when it restarts; that is expected (see the upstream README
for the details and the workaround).

## Publishing to the gallery

At the end of the flow the maker asks whether the theme should be public. If you
say yes:

1. The browser commits a small **patch archive** (the changed assets as PNGs plus
   a few bytes of metadata) and the gallery preview, using the GitHub API.
2. It asks a **GitHub Actions workflow** (`publish-theme.yml`) to rebuild the
   firmware from the stock base with the same JavaScript you ran locally.
3. The workflow uploads the finished IPSW to the public `themes` release and
   marks the gallery entry as ready. The gallery shows *"building…"* until then.

This indirection exists because `uploads.github.com` rejects cross-origin
preflight requests, so a browser cannot upload a ~190 MB release asset directly.
The firmware itself is never committed to the repository — only the small patch
and preview are.

You need a GitHub personal access token with `contents: write` (and `workflow`
to trigger the rebuild) on this repository. It is used for those requests only
and is never stored.

## Privacy and security

- Your API key stays in the page (or in `localStorage` if you ask for it).
- Your theme's images are only sent to the AI provider you choose, and to this
  repository if you publish.
- The GitHub token is used for the publish request only.
- The shipped default Gemini key is obfuscated, not secret.

## Development

Plain ES modules, no bundler. Serve the repository root with any static server
and open `index.html`:

```sh
python3 -m http.server 8000
```

`vendor/fflate.module.js` is the MIT licensed [fflate](https://github.com/101arrowz/fflate)
browser build, vendored so the site has no runtime CDN dependency.

## License

GPL-3.0-or-later, matching the upstream `ipod_theme` project this builds on.
Portions of the format research derive from MIT licensed `ipodhax` and
`silverutil`. See `LICENSE`.
