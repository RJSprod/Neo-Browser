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

The bar and menus copy the colours of your Forge Neo theme and follow it when you switch. There are no scrollbars: scroll with the wheel, touchpad, touch or keyboard.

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

Acceleration has no off switch. The app also overrides the things that normally turn it off in remote sessions: Chromium's driver blocklist, giving up after several graphics resets, and blanking a window Windows reports as covered.

The bar shows **GPU on** only when a real graphics card is doing the drawing. Select it to see which one, and to choose between the card Windows picks and always using the fastest one. If the fastest card's memory is full of a model, letting Windows choose can make full screen and resizing much quicker. If Windows picks one that can't accelerate, the app switches to the fastest card the next time it starts.

If it shows **GPU off** over RDP:

1. Select it, then select **Restart Neo Browser**.
2. If that doesn't help, open `gpedit.msc` on the PC running Forge Neo (Windows Pro or higher) and go to **Computer Configuration > Administrative Templates > Windows Components > Remote Desktop Services > Remote Desktop Session Host > Remote Session Environment**. Enable **Use hardware graphics adapters for all Remote Desktop Services sessions**, then restart the PC.

## Android

The Android app shows Forge Neo from your PC on a phone or tablet with Android 11 or newer. It follows the same rules as the desktop app and copies your theme the same way.

### Set up the PC once

1. Add these to `COMMANDLINE_ARGS` in Forge Neo's `webui-user.bat`, keeping what's already there, then restart Forge Neo:

   ```
   --listen --gradio-auth yourname:yourpassword
   ```

   `--listen` lets other devices connect. Without `--gradio-auth`, anyone on your network could use Forge Neo. `--listen` also turns off installing extensions from the Extensions tab; `--enable-insecure-extension-access` turns that back on.
2. Allow Forge Neo's port through Windows Firewall on private networks. In PowerShell, run as administrator:

   ```powershell
   New-NetFirewallRule -DisplayName "Forge Neo" -Direction Inbound -Protocol TCP -LocalPort 7868 -Profile Private -Action Allow
   ```
3. Find the PC's address with `ipconfig`. It's the **IPv4 Address**, such as `192.168.1.20`.

### Install the app

1. On the phone, open the repository's **Actions** tab, choose the newest successful **Android build**, and download **Neo-Browser-Android**. You need to be signed in to GitHub.
2. Open the downloaded zip in your file manager, then open `Neo-Browser.apk`. Android asks you to allow installing from that app the first time.
3. Enter your PC's address with the port, such as `https://192.168.1.20:7868`. On a phone, `localhost` means the phone itself.

To use it away from home, install [Tailscale](https://tailscale.com) on the PC and the phone and enter the PC's Tailscale address. Don't open the port on your router.

### Using it

- **Back** closes a picture or window Forge Neo opened, and otherwise leaves the app without losing the page.
- **Menu** has full screen and page size. A smaller page size fits more on the screen.
- Hold a picture to save or share it. Pictures go to `Pictures/Neo Browser` and other files to `Downloads/Neo Browser`.

### The engine

Unlike the desktop app, this one uses Android System WebView, the Chromium engine that's part of Android. It keeps the app tiny and up to date, but it's Google's component. The app turns off its usage reports and its address checks, and hides your phone's model. Many versions still tell the sites Forge Neo's page contacts that the request came from an app called `local.neobrowser`, and an app can't stop that.

### Updates

Android only installs an update signed with the same key as the old version. Without a key set up, every build is signed with a new one, so you have to uninstall the old version first. To set one up, make a key and add it to the repository's Actions secrets as `ANDROID_KEYSTORE` (the file as base64) and `ANDROID_KEYSTORE_PASSWORD`. Keep a copy somewhere safe, and never commit it.

```bash
keytool -genkeypair -keystore neo.jks -alias neo -keyalg RSA -keysize 3072 -validity 10000 -dname "CN=Neo Browser"
```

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
| `android/` | The Android app. `./gradlew assembleRelease` builds it, and `test-on-device.sh` tests it on a connected device or emulator |
