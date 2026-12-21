package io.github.stuayu.epgstation

import android.app.Activity
import android.content.res.Configuration
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.graphics.drawable.StateListDrawable
import android.text.InputType
import android.text.TextWatcher
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.view.inputmethod.EditorInfo
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat

/** 接続先の設定画面で使う部品。外部ライブラリを足さずに、カード・ラベル付き入力欄・ボタン・システム余白の扱いをまとめる。 画面は端末の明暗に合わせた配色で描く。 */
class SettingsUi(private val activity: Activity) {
    private val dark: Boolean =
        (activity.resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK) ==
            Configuration.UI_MODE_NIGHT_YES
    private val density = activity.resources.displayMetrics.density

    val background = if (dark) Color.parseColor("#121418") else Color.parseColor("#F4F6FA")
    val surface = if (dark) Color.parseColor("#1D2026") else Color.WHITE
    val outline = if (dark) Color.parseColor("#3A3F4A") else Color.parseColor("#D5DAE3")
    val textPrimary = if (dark) Color.parseColor("#ECEFF4") else Color.parseColor("#1B1F27")
    val textSecondary = if (dark) Color.parseColor("#A7AEBB") else Color.parseColor("#5A6270")
    val primary = Color.parseColor("#3F51B5")
    val onPrimary = Color.WHITE
    val error = if (dark) Color.parseColor("#FF8A80") else Color.parseColor("#C62828")
    val success = if (dark) Color.parseColor("#7DDC9A") else Color.parseColor("#1E7B3A")

    fun dp(value: Int): Int = (value * density).toInt()

    /** 角丸の背景。 */
    fun rounded(
        fill: Int,
        strokeColor: Int? = null,
        radiusDp: Int = 12,
        strokeDp: Int = 1,
    ): GradientDrawable =
        GradientDrawable().apply {
            setColor(fill)
            cornerRadius = dp(radiusDp).toFloat()
            if (strokeColor != null) setStroke(dp(strokeDp), strokeColor)
        }

    fun text(
        value: String,
        sizeSp: Float = 15f,
        color: Int = textPrimary,
        bold: Boolean = false,
    ): TextView =
        TextView(activity).apply {
            text = value
            textSize = sizeSp
            setTextColor(color)
            if (bold) setTypeface(typeface, Typeface.BOLD)
        }

    /**
     * 画面の枠。上にタイトル、中に縦スクロールの本文、下に固定の操作欄を置く。 システムバーとキーボードの分だけ余白を取り、入力欄が隠れないようにする。
     *
     * @param title 画面のタイトル
     * @param content 本文に並べる要素の入れ物 (呼び出し側が子を足す)
     * @param bottomBar 下に固定する操作欄 (null なら置かない)
     * @param onBack 戻る操作 (null なら戻るボタンを出さない)
     */
    fun screen(
        title: String,
        content: LinearLayout,
        bottomBar: View?,
        onBack: (() -> Unit)?,
    ): View {
        val root = LinearLayout(activity).apply { orientation = LinearLayout.VERTICAL }
        root.setBackgroundColor(background)

        val header =
            LinearLayout(activity).apply {
                orientation = LinearLayout.HORIZONTAL
                gravity = Gravity.CENTER_VERTICAL
                setPadding(dp(8), dp(8), dp(16), dp(8))
                setBackgroundColor(surface)
            }
        if (onBack != null) {
            header.addView(
                text("←", 22f, textPrimary).apply {
                    gravity = Gravity.CENTER
                    contentDescription = "戻る"
                    setOnClickListener { onBack() }
                    minimumWidth = dp(48)
                    minimumHeight = dp(48)
                }
            )
        } else {
            header.setPadding(dp(16), dp(8), dp(16), dp(8))
        }
        header.addView(text(title, 20f, textPrimary, bold = true))
        root.addView(
            header,
            LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT,
            ),
        )
        root.addView(
            View(activity).apply { setBackgroundColor(outline) },
            LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 1),
        )

        val scroll =
            ScrollView(activity).apply {
                isFillViewport = false
                clipToPadding = false
                addView(
                    content.apply { setPadding(dp(16), dp(16), dp(16), dp(24)) },
                    ViewGroup.LayoutParams(
                        ViewGroup.LayoutParams.MATCH_PARENT,
                        ViewGroup.LayoutParams.WRAP_CONTENT,
                    ),
                )
            }
        root.addView(scroll, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f))

        if (bottomBar != null) {
            root.addView(
                View(activity).apply { setBackgroundColor(outline) },
                LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 1),
            )
            root.addView(
                bottomBar,
                LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT,
                    ViewGroup.LayoutParams.WRAP_CONTENT,
                ),
            )
        }

        // 端末の上下の余白 (ステータスバー・ナビゲーションバー・キーボード) を、枠の中身が避ける
        ViewCompat.setOnApplyWindowInsetsListener(root) { view, insets ->
            val bars =
                insets.getInsets(
                    WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout()
                )
            val ime = insets.getInsets(WindowInsetsCompat.Type.ime())
            view.setPadding(bars.left, bars.top, bars.right, maxOf(bars.bottom, ime.bottom))
            insets
        }
        return root
    }

    /** 見出し付きのカード。子は [card] の戻り値へ足す。 */
    fun card(title: String?, description: String? = null): LinearLayout {
        val card =
            LinearLayout(activity).apply {
                orientation = LinearLayout.VERTICAL
                background = rounded(surface, outline)
                setPadding(dp(16), dp(14), dp(16), dp(16))
                layoutParams =
                    LinearLayout.LayoutParams(
                            ViewGroup.LayoutParams.MATCH_PARENT,
                            ViewGroup.LayoutParams.WRAP_CONTENT,
                        )
                        .apply { bottomMargin = dp(12) }
            }
        if (title != null) card.addView(text(title, 16f, textPrimary, bold = true))
        if (description != null) {
            card.addView(text(description, 13f, textSecondary).apply { setPadding(0, dp(4), 0, 0) })
        }
        return card
    }

    /** ラベル・入力欄・説明・エラー表示をまとめた入力部品。 */
    inner class Field(
        label: String,
        hint: String,
        helper: String?,
        secret: Boolean = false,
        inputType: Int = InputType.TYPE_CLASS_TEXT,
        required: Boolean = false,
        imeNext: Boolean = true,
    ) {
        val edit: EditText
        private val helperView: TextView
        val view: LinearLayout =
            LinearLayout(activity).apply { orientation = LinearLayout.VERTICAL }
        private val helperText = helper

        init {
            view.layoutParams =
                LinearLayout.LayoutParams(
                        ViewGroup.LayoutParams.MATCH_PARENT,
                        ViewGroup.LayoutParams.WRAP_CONTENT,
                    )
                    .apply { topMargin = dp(14) }
            view.addView(
                text(if (required) "$label *" else label, 13f, textSecondary, bold = true).apply {
                    setPadding(dp(2), 0, 0, dp(6))
                }
            )
            edit =
                EditText(activity).apply {
                    this.hint = hint
                    setHintTextColor(
                        if (dark) Color.parseColor("#6E7686") else Color.parseColor("#9AA2B1")
                    )
                    setTextColor(textPrimary)
                    textSize = 16f
                    this.inputType =
                        if (secret)
                            InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_PASSWORD
                        else inputType or InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS
                    // パスワード型にすると等幅フォントへ変わるため、他の欄と同じ書体へ戻す
                    typeface = Typeface.DEFAULT
                    imeOptions =
                        if (imeNext) EditorInfo.IME_ACTION_NEXT else EditorInfo.IME_ACTION_DONE
                    setSingleLine(true)
                    minimumHeight = dp(48)
                    setPadding(dp(14), dp(10), if (secret) dp(64) else dp(14), dp(10))
                    background = fieldBackground(false)
                    setOnFocusChangeListener { _, focused ->
                        if (this@Field.errorShown) return@setOnFocusChangeListener
                        background = fieldBackground(focused)
                    }
                }
            val row = android.widget.FrameLayout(activity)
            row.addView(
                edit,
                ViewGroup.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT,
                    ViewGroup.LayoutParams.WRAP_CONTENT,
                ),
            )
            if (secret) {
                // 入力した文字を確認できるよう、表示の切り替えを付ける
                val toggle =
                    text("表示", 13f, primary, bold = true).apply {
                        gravity = Gravity.CENTER
                        contentDescription = "入力内容の表示を切り替える"
                        minimumHeight = dp(48)
                        setPadding(dp(14), 0, dp(14), 0)
                    }
                var shown = false
                toggle.setOnClickListener {
                    shown = !shown
                    val selection = edit.selectionEnd
                    edit.inputType =
                        InputType.TYPE_CLASS_TEXT or
                            (if (shown) InputType.TYPE_TEXT_VARIATION_VISIBLE_PASSWORD
                            else InputType.TYPE_TEXT_VARIATION_PASSWORD)
                    edit.typeface = Typeface.DEFAULT
                    edit.setSelection(selection.coerceAtLeast(0))
                    toggle.text = if (shown) "隠す" else "表示"
                }
                row.addView(
                    toggle,
                    android.widget.FrameLayout.LayoutParams(
                        ViewGroup.LayoutParams.WRAP_CONTENT,
                        ViewGroup.LayoutParams.WRAP_CONTENT,
                        Gravity.END or Gravity.CENTER_VERTICAL,
                    ),
                )
            }
            view.addView(row)
            helperView =
                text(helper ?: "", 12f, textSecondary).apply {
                    setPadding(dp(2), dp(4), 0, 0)
                    visibility = if (helper == null) View.GONE else View.VISIBLE
                }
            view.addView(helperView)
            // 入力し直したらエラーを消す
            edit.addTextChangedListener(
                object : TextWatcher {
                    override fun beforeTextChanged(
                        s: CharSequence?,
                        start: Int,
                        count: Int,
                        after: Int,
                    ) {}

                    override fun onTextChanged(
                        s: CharSequence?,
                        start: Int,
                        before: Int,
                        count: Int,
                    ) {}

                    override fun afterTextChanged(s: android.text.Editable?) {
                        if (errorShown) setError(null)
                    }
                }
            )
        }

        var errorShown = false
            private set

        val value: String
            get() = edit.text.toString()

        /** エラーを欄の下に出す。null で消して説明文へ戻す。 */
        fun setError(message: String?) {
            errorShown = message != null
            if (message != null) {
                helperView.text = message
                helperView.setTextColor(error)
                helperView.visibility = View.VISIBLE
                edit.background = fieldBackground(false, true)
            } else {
                helperView.text = helperText ?: ""
                helperView.setTextColor(textSecondary)
                helperView.visibility = if (helperText == null) View.GONE else View.VISIBLE
                edit.background = fieldBackground(edit.hasFocus())
            }
        }

        private fun fieldBackground(focused: Boolean, isError: Boolean = false): StateListDrawable =
            StateListDrawable().apply {
                val fill = if (dark) Color.parseColor("#252A33") else Color.parseColor("#FBFCFE")
                val stroke = if (isError) error else if (focused) primary else outline
                val width = if (isError || focused) 2 else 1
                addState(intArrayOf(), rounded(fill, stroke, 10, width))
            }
    }

    fun field(
        label: String,
        hint: String,
        helper: String? = null,
        secret: Boolean = false,
        inputType: Int = InputType.TYPE_CLASS_TEXT,
        required: Boolean = false,
        imeNext: Boolean = true,
    ): Field = Field(label, hint, helper, secret, inputType, required, imeNext)

    /** 塗りつぶしの主ボタン。 */
    fun primaryButton(label: String, onClick: () -> Unit): TextView =
        TextView(activity).apply {
            text = label
            textSize = 16f
            setTextColor(onPrimary)
            setTypeface(typeface, Typeface.BOLD)
            gravity = Gravity.CENTER
            minimumHeight = dp(52)
            background = rounded(primary, null, 12)
            setPadding(dp(16), dp(12), dp(16), dp(12))
            isClickable = true
            isFocusable = true
            setOnClickListener { onClick() }
        }

    /** 枠線だけの副ボタン。 */
    fun secondaryButton(label: String, onClick: () -> Unit): TextView =
        TextView(activity).apply {
            text = label
            textSize = 15f
            setTextColor(primary)
            setTypeface(typeface, Typeface.BOLD)
            gravity = Gravity.CENTER
            minimumHeight = dp(48)
            background = rounded(Color.TRANSPARENT, primary, 12, 1)
            setPadding(dp(16), dp(10), dp(16), dp(10))
            isClickable = true
            isFocusable = true
            setOnClickListener { onClick() }
        }

    /** 文字だけの操作 (削除など)。 */
    fun textButton(label: String, color: Int = primary, onClick: () -> Unit): TextView =
        TextView(activity).apply {
            text = label
            textSize = 15f
            setTextColor(color)
            setTypeface(typeface, Typeface.BOLD)
            gravity = Gravity.CENTER
            minimumHeight = dp(48)
            setPadding(dp(16), dp(10), dp(16), dp(10))
            isClickable = true
            isFocusable = true
            setOnClickListener { onClick() }
        }

    /** 小さな状態表示 (ラベル)。 */
    fun badge(label: String, color: Int): TextView =
        TextView(activity).apply {
            text = label
            textSize = 12f
            setTextColor(color)
            setTypeface(typeface, Typeface.BOLD)
            background = rounded(Color.TRANSPARENT, color, 8, 1)
            setPadding(dp(8), dp(2), dp(8), dp(2))
        }

    /** 下に固定する操作欄の入れ物。 */
    fun bottomBar(vararg buttons: View): LinearLayout =
        LinearLayout(activity).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundColor(surface)
            setPadding(dp(16), dp(12), dp(16), dp(12))
            buttons.forEachIndexed { index, button ->
                addView(
                    button,
                    LinearLayout.LayoutParams(
                            ViewGroup.LayoutParams.MATCH_PARENT,
                            ViewGroup.LayoutParams.WRAP_CONTENT,
                        )
                        .apply { if (index > 0) topMargin = dp(8) },
                )
            }
        }
}
