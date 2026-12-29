package local.neobrowser

/** The few things the app does inside the Forge page. None of them run while it scrolls. */
object PageScripts {
    /**
     * Runs before the page's own code. Hides scrollbars without touching the page's
     * elements, because Forge extensions rescan everything when those change, and
     * keeps the page's address from being sent to other sites.
     */
    val START = """
        (() => {
          const sheet = new CSSStyleSheet();
          sheet.replaceSync('* { scrollbar-width: none !important; }');
          document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
          const tag = () => {
            if (!document.head) return false;
            const meta = document.createElement('meta');
            meta.name = 'referrer';
            meta.content = 'same-origin';
            document.head.prepend(meta);
            return true;
          };
          if (tag()) return;
          const wait = new MutationObserver(() => { if (tag()) wait.disconnect(); });
          wait.observe(document, { childList: true, subtree: true });
        })();
    """.trimIndent()

    /** The colours Forge is showing right now. Matches readTheme() in the desktop app. */
    val READ_THEME = """
        (() => {
          if (!document.querySelector('#txt2img_prompt')) return null;
          const pixel = new OffscreenCanvas(1, 1).getContext('2d', { willReadFrequently: true });
          const read = (value) => {
            const color = String(value || '').trim();
            if (!color || !CSS.supports('color', color)) return null;
            pixel.clearRect(0, 0, 1, 1);
            pixel.fillStyle = '#000';
            pixel.fillStyle = color;
            pixel.fillRect(0, 0, 1, 1);
            const [r, g, b, a] = pixel.getImageData(0, 0, 1, 1).data;
            return a > 230 ? [r, g, b] : null;
          };
          const hex = (rgb) => '#' + rgb.map((c) => Math.round(c).toString(16).padStart(2, '0')).join('');
          const mix = (a, b, amount) => a.map((c, i) => c + (b[i] - c) * amount);
          const root = document.querySelector('.gradio-container') || document.body;
          const style = getComputedStyle(root);
          // The nearest painted layer. Gradio can leave the body white behind a dark page.
          let background = null;
          for (let el = root; el && !background; el = el.parentElement) background = read(getComputedStyle(el).backgroundColor);
          if (!background) return null;
          const input = document.querySelector('#txt2img_prompt textarea');
          const text = read(style.color) || (background[0] + background[1] + background[2] > 382 ? [0, 0, 0] : [255, 255, 255]);
          return {
            background: hex(background),
            field: hex(read(input && getComputedStyle(input).backgroundColor)
              || read(style.getPropertyValue('--input-background-fill')) || mix(background, text, 0.08)),
            line: hex(read(style.getPropertyValue('--border-color-primary')) || mix(background, text, 0.18)),
            text: hex(text),
            accent: hex(read(style.getPropertyValue('--color-accent')) || text),
          };
        })()
    """.trimIndent()

    /** Lays the page out for a screen [width] wide, then fits that to the real one. Null restores Forge's own. */
    fun fitWidth(width: Int?) = """
        (() => {
          const meta = document.querySelector('meta[name=viewport]');
          if (!meta) return;
          window.__neoViewport ??= meta.content;
          const content = ${width?.let { "'width=$it'" } ?: "window.__neoViewport"};
          if (meta.content !== content) meta.content = content;
        })()
    """.trimIndent()

    /** Hands a file the page made itself to the app, which can't read blob: addresses. */
    fun sendBlob(quotedUrl: String) = """
        fetch($quotedUrl).then((r) => r.blob()).then((blob) => {
          const reader = new FileReader();
          reader.onload = () => $SAVE_CHANNEL.postMessage(reader.result);
          reader.readAsDataURL(blob);
        })
    """.trimIndent()

    const val SAVE_CHANNEL = "neoSave"
}
