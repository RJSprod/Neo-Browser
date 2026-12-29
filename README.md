# Neo Browser

A private desktop window for [Forge Neo](https://github.com/Haoming02/sd-webui-forge-classic) running on your own PC. It has its own built-in Chromium engine (through Electron), so it doesn't use or need Chrome, Edge or Firefox.

## Install

1. Open the repository's **Actions** tab, choose the newest successful **Windows build**, and download **Neo-Browser** at the bottom of the page.
2. Unzip it and run one of these:
   - `Neo-Browser-Setup.exe` installs it with a desktop shortcut. It starts fastest, so use this one if you're unsure.
   - `Neo-Browser-Portable.exe` runs without installing. It unpacks itself each time, so it starts more slowly.
3. The app isn't code-signed, so Windows may show "Windows protected your PC". Choose **More info**, then **Run anyway**.

The first time it opens, enter your Forge Neo address. `https://localhost:7868` is already filled in. After that, Neo Browser opens it every time. If Forge Neo is still starting, the window waits and connects by itself.

## Using it

| Key | Action |
|---|---|
| F11 | Full screen on or off |
| F5, Ctrl+R | Reload |
| Ctrl+Shift+R | Reload without the cache |
| Ctrl+L | Change the address |
| Ctrl + / Ctrl − / Ctrl 0, Ctrl+wheel | Zoom |
| F12 | Developer tools |

The bar, menus and scrollbars copy the colours of your Forge Neo theme and follow it when you switch. Scrollbars show only while you scroll and hide half a second later. Point at one to grab it.

Keep using the same form of the address. A browser stores page preferences per address, so `localhost` and `127.0.0.1` each have their own.

## Privacy

- **Only local pages open.** Addresses must be on this PC or your home network. Links to internet sites offer to copy the link or open it in your default browser.
- **Forge Neo's page can load web data**, such as CivitAI previews and LoRA details. Those sites don't receive cookies or your page address. Select **Web data on** to see every site contacted, block one, or switch to **Local only**.
- **Google Fonts and Cloudflare's script library are blocked** from the start. Forge Neo's page asks for them but doesn't need them. If an extension does, allow them in the same place.
- **The browser itself contacts nobody.** It has no telemetry, accounts, update checks or spell-check downloads. A test records all network activity to confirm this.
- **Saved data stays on your PC**, in `%APPDATA%\Neo Browser`.

This covers the browser only. Forge Neo is a separate program, and many extensions download through it rather than through the page.

Because there are no update checks, the built-in engine only gets newer when you build a new version.

### Certificates

A self-made https certificate is accepted automatically for this PC, because that traffic never leaves it. For another computer on your network, Neo Browser asks once, then accepts only that certificate.

## Hardware acceleration over RDP and Moonlight

Acceleration has no off switch. The app also overrides the things that normally turn it off in remote sessions: Chromium's driver blocklist, choosing the remote session's virtual adapter, giving up after several graphics resets, and blanking a window Windows reports as covered.

The bar shows **GPU on** only when a real graphics card is doing the drawing. Select it to see which one.

If it shows **GPU off** over RDP:

1. Select it, then select **Restart Neo Browser**.
2. If that doesn't help, open `gpedit.msc` on the PC running Forge Neo (Windows Pro or higher) and go to **Computer Configuration > Administrative Templates > Windows Components > Remote Desktop Services > Remote Desktop Session Host > Remote Session Environment**. Enable **Use hardware graphics adapters for all Remote Desktop Services sessions**, then restart the PC.

## Development

```bash
npm install
npm start            # run the app
npm test             # address, privacy and settings rules
npm run test:app     # drives the real app against a stand-in Forge server
npm run dist         # build the .exe files (on Windows)
```

| Path | Purpose |
|---|---|
| `src/main/address.js`, `policy.js` | What counts as local, and what the page may request |
| `src/main/forge-session.js` | Applies those rules, certificates and permissions |
| `src/main/gpu.js` | Keeps acceleration on and reports it |
| `src/main/window.js` | Window, connection and layout |
| `src/main/page-features.js` | Right-click menu, `prompt()`, links and new windows |
| `src/ui/` | The app's own bar, start screen and panel |
