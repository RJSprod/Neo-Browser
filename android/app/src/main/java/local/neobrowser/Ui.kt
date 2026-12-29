package local.neobrowser

import android.app.Dialog
import android.content.Context
import android.content.res.ColorStateList
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.ColorDrawable
import android.graphics.drawable.Drawable
import android.graphics.drawable.GradientDrawable
import android.graphics.drawable.RippleDrawable
import android.text.InputType
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.view.Window
import android.view.WindowManager
import android.view.accessibility.AccessibilityNodeInfo
import android.view.inputmethod.EditorInfo
import android.widget.EditText
import android.widget.ImageButton
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView

/** Small builders for the app's own screens, all drawn in one [palette]. */
class Ui(val context: Context, val palette: Palette) {
    fun dp(value: Int) = (value * context.resources.displayMetrics.density + 0.5f).toInt()

    fun box(fill: Int, outline: Int? = null, radius: Int = 8) = GradientDrawable().apply {
        setColor(fill)
        cornerRadius = dp(radius).toFloat()
        outline?.let { setStroke(dp(1), it) }
    }

    private fun touchable(content: Drawable?) =
        RippleDrawable(ColorStateList.valueOf(palette.pressed), content, box(Color.WHITE))

    fun column(vararg children: View, gap: Int = 0) = LinearLayout(context).apply {
        orientation = LinearLayout.VERTICAL
        children.forEachIndexed { i, child ->
            val size = child.layoutParams ?: ViewGroup.LayoutParams(MATCH_PARENT, WRAP_CONTENT)
            addView(child, LinearLayout.LayoutParams(size.width, size.height).apply { if (i > 0) topMargin = dp(gap) })
        }
    }

    fun row(vararg children: View, gap: Int = 8) = LinearLayout(context).apply {
        gravity = Gravity.CENTER_VERTICAL
        children.forEachIndexed { i, child ->
            val given = child.layoutParams as? LinearLayout.LayoutParams ?: LinearLayout.LayoutParams(WRAP_CONTENT, WRAP_CONTENT)
            addView(child, given.apply { if (i > 0) marginStart = dp(gap) })
        }
    }

    fun <T : View> T.wide(): T = apply { layoutParams = LinearLayout.LayoutParams(0, WRAP_CONTENT, 1f) }

    fun text(value: CharSequence, size: Float = 15f, color: Int = palette.quiet, bold: Boolean = false) = TextView(context).apply {
        text = value
        textSize = size
        setTextColor(color)
        if (bold) typeface = Typeface.create("sans-serif-medium", Typeface.NORMAL)
        setLineSpacing(0f, 1.15f)
    }

    fun title(value: CharSequence, size: Float = 24f) =
        text(value, size, palette.text, bold = true).apply { isAccessibilityHeading = true }

    fun button(label: String, primary: Boolean = false, small: Boolean = false, onClick: () -> Unit) = TextView(context).apply {
        text = label
        textSize = if (small) 14f else 16f
        gravity = Gravity.CENTER
        setTextColor(if (primary) palette.onAccent else palette.text)
        typeface = Typeface.create("sans-serif-medium", Typeface.NORMAL)
        background = touchable(if (primary) box(palette.accent) else box(palette.field, palette.line))
        minHeight = dp(48)
        minWidth = dp(if (small) 72 else 96)
        setPadding(dp(if (small) 12 else 20), 0, dp(if (small) 12 else 20), 0)
        actsAs("android.widget.Button")
        setOnClickListener { onClick() }
    }

    fun iconButton(icon: Int, label: String, onClick: () -> Unit) = ImageButton(context).apply {
        setImageResource(icon)
        imageTintList = ColorStateList.valueOf(palette.text)
        background = touchable(null)
        contentDescription = label
        tooltipText = label
        layoutParams = LinearLayout.LayoutParams(dp(48), dp(48))
        setOnClickListener { onClick() }
    }

    /** One line in a menu. */
    fun item(label: String, onClick: () -> Unit) = text(label, 16f, palette.text).apply {
        gravity = Gravity.CENTER_VERTICAL
        minHeight = dp(48)
        background = touchable(null)
        setPadding(dp(8), 0, dp(8), 0)
        actsAs("android.widget.Button")
        setOnClickListener { onClick() }
    }

    fun choice(label: String, detail: String, chosen: Boolean, onClick: () -> Unit): View {
        val ring = GradientDrawable().apply {
            shape = GradientDrawable.OVAL
            setSize(dp(20), dp(20))
            setStroke(dp(if (chosen) 6 else 2), if (chosen) palette.accent else palette.quiet)
        }
        val mark = View(context).apply {
            background = ring
            layoutParams = LinearLayout.LayoutParams(dp(20), dp(20))
        }
        return row(mark, column(text(label, 16f, palette.text), text(detail, 14f)).wide(), gap = 14).apply {
            setPadding(dp(8), dp(8), dp(8), dp(8))
            background = touchable(null)
            contentDescription = "$label. $detail"
            accessibilityDelegate = object : View.AccessibilityDelegate() {
                override fun onInitializeAccessibilityNodeInfo(host: View, info: AccessibilityNodeInfo) {
                    super.onInitializeAccessibilityNodeInfo(host, info)
                    info.className = "android.widget.RadioButton"
                    info.isCheckable = true
                    info.isChecked = chosen
                }
            }
            setOnClickListener { onClick() }
        }
    }

    fun addressField(value: String, onGo: (String) -> Unit) = EditText(context).apply {
        setText(value)
        textSize = 15f
        setTextColor(palette.text)
        setHintTextColor(palette.quiet)
        background = box(palette.field, palette.line)
        setPadding(dp(12), 0, dp(12), 0)
        minHeight = dp(40)
        isSingleLine = true
        inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_URI
        // Tells the keyboard not to learn or upload what's typed.
        imeOptions = EditorInfo.IME_ACTION_GO or EditorInfo.IME_FLAG_NO_PERSONALIZED_LEARNING
        setSelectAllOnFocus(true)
        contentDescription = "Forge Neo address"
        setOnEditorActionListener { _, _, _ ->
            onGo(text.toString())
            true
        }
    }

    fun line() = View(context).apply {
        setBackgroundColor(palette.line)
        layoutParams = LinearLayout.LayoutParams(MATCH_PARENT, dp(1))
    }

    /** A panel that slides up from the bottom of the screen. */
    fun sheet(content: View) = Dialog(context, android.R.style.Theme_DeviceDefault_Dialog_NoActionBar).apply {
        requestWindowFeature(Window.FEATURE_NO_TITLE)
        val scroller = ScrollView(context).apply {
            isVerticalScrollBarEnabled = false
            background = box(palette.background, palette.line, 16)
            clipToOutline = true
            setPadding(dp(16), dp(16), dp(16), dp(16))
            addView(content)
        }
        setContentView(scroller)
        window?.apply {
            setBackgroundDrawable(ColorDrawable(Color.TRANSPARENT))
            setGravity(Gravity.BOTTOM or Gravity.CENTER_HORIZONTAL)
            val screen = context.resources.displayMetrics.widthPixels
            setLayout(minOf(screen - dp(16), dp(480)), WRAP_CONTENT)
            setWindowAnimations(android.R.style.Animation_InputMethod)
            attributes = attributes.apply { y = dp(8) }
            addFlags(WindowManager.LayoutParams.FLAG_DIM_BEHIND)
            setDimAmount(0.45f)
        }
    }

    private fun View.actsAs(className: String) {
        accessibilityDelegate = object : View.AccessibilityDelegate() {
            override fun onInitializeAccessibilityNodeInfo(host: View, info: AccessibilityNodeInfo) {
                super.onInitializeAccessibilityNodeInfo(host, info)
                info.className = className
            }
        }
    }
}
