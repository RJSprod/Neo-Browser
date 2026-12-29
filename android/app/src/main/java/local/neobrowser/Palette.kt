package local.neobrowser

import android.graphics.Color
import org.json.JSONObject

/** The app's colours: copied from the Forge page once known, plain light or dark until then. */
data class Palette(val background: Int, val field: Int, val line: Int, val text: Int, val accent: Int) {
    val isDark = luminance(background) <= 0.18
    val quiet = mix(text, background, 0.32f)
    val onAccent = readableOn(accent)
    val pressed = mix(background, text, 0.12f)

    companion object {
        val DARK = Palette(0xff1b1b1f.toInt(), 0xff2c2c32.toInt(), 0xff37373e.toInt(), 0xffe9e7e4.toInt(), 0xffff8a4c.toInt())
        val LIGHT = Palette(0xfff4f2ef.toInt(), 0xffffffff.toInt(), 0xffdcd8d2.toInt(), 0xff26242a.toInt(), 0xffb8450f.toInt())
        private val HEX = Regex("#[0-9a-f]{6}")

        /** Reads what the page reported, or null if anything in it is off. */
        fun parse(json: String?): Palette? {
            val theme = runCatching { JSONObject(json.orEmpty()) }.getOrNull() ?: return null
            fun color(name: String) = theme.optString(name).takeIf(HEX::matches)?.let(Color::parseColor)
            val background = color("background") ?: return null
            val text = (color("text") ?: return null).takeIf { contrast(it, background) >= 4.5 } ?: readableOn(background)
            val accent = (color("accent") ?: return null).takeIf { contrast(it, background) >= 3 } ?: text
            return Palette(background, color("field") ?: return null, color("line") ?: return null, text, accent)
        }

        private fun luminance(color: Int) = Color.luminance(color).toDouble()
        private fun readableOn(color: Int) = if (luminance(color) > 0.18) Color.BLACK else Color.WHITE
        private fun contrast(a: Int, b: Int): Double {
            val (low, high) = listOf(luminance(a), luminance(b)).sorted()
            return (high + 0.05) / (low + 0.05)
        }

        private fun mix(from: Int, to: Int, amount: Float): Int {
            fun part(a: Int, b: Int) = (a + (b - a) * amount).toInt()
            return Color.rgb(
                part(Color.red(from), Color.red(to)),
                part(Color.green(from), Color.green(to)),
                part(Color.blue(from), Color.blue(to)),
            )
        }
    }
}
