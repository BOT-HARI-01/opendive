package inc.`fun`.opendive

import android.Manifest
import android.app.AlertDialog
import android.app.StatusBarManager
import android.content.ActivityNotFoundException
import android.content.ComponentName
import android.content.ContentResolver
import android.content.Intent
import android.content.pm.ApplicationInfo
import android.content.pm.PackageManager
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.Icon
import android.media.projection.MediaProjectionConfig
import android.media.projection.MediaProjectionManager
import android.net.Uri
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.provider.Settings
import android.text.Editable
import android.text.InputType
import android.text.TextWatcher
import android.view.Gravity
import android.view.View
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.view.WindowInsets
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.PopupMenu
import android.widget.ScrollView
import android.widget.TextView
import android.widget.Toast
import android.window.OnBackInvokedCallback
import android.window.OnBackInvokedDispatcher
import androidx.activity.ComponentActivity
import inc.`fun`.opendive.live.LiveModels
import inc.`fun`.opendive.live.LiveProvider
import inc.`fun`.opendive.live.ProviderPreference

/**
 * Opendive's mobile shell: welcome, provider setup, accessibility access and
 * home. Provider keys are stored encrypted by [ProviderStore] and sent
 * directly to the selected live provider by the foreground service.
 */
class MainActivity : ComponentActivity() {
    private enum class Page { WELCOME, PROVIDERS, ACCESS, HOME }
    private enum class AccessStep { INTRO, GUIDE, RETRY }

    private val store by lazy { ProviderStore(applicationContext) }
    private val setup by lazy { getSharedPreferences("setup", MODE_PRIVATE) }
    private val live get() = SkydiveForeground.active != null
    private val connected get() = SkydiveWindows.instance != null
    private val controls by lazy { ComponentName(this, SkydiveWindows::class.java) }
    // A service can still be enabled while Android is rebinding it after an update.
    private val controlsEnabled get() = connected || isServiceEnabled(contentResolver, controls)
    private val controlsWait = ControlsWait()
    private val main = Handler(Looper.getMainLooper())
    private val reconnectTimeout = Runnable { refresh() }
    private val back = OnBackInvokedCallback { goBack() }

    private lateinit var container: ScrollView
    private lateinit var content: LinearLayout
    private lateinit var page: Page
    private var prefPreference = ProviderPreference.AUTO
    private var draftGeminiModel = LiveModels.defaultFor(LiveProvider.GEMINI)
    private var draftOpenAiModel = LiveModels.defaultFor(LiveProvider.OPENAI)
    // Draft key text lives only while the Providers page is open and is never saved in instance state.
    private var geminiDraft = ""
    private var openAiDraft = ""
    private var accessStep = AccessStep.INTRO
    private var widgetStart = false
    private var offerWidget = false
    private var pendingStart = false
    private var popup: PopupMenu? = null
    private var dialog: AlertDialog? = null

    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        window.statusBarColor = Color.BLACK
        window.navigationBarColor = Color.BLACK
        prefPreference = store.preference
        draftGeminiModel = store.geminiModel
        draftOpenAiModel = store.openAiModel
        content = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(24), dp(48), dp(24), dp(48))
            layoutParams = LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT)
        }
        container = ScrollView(this).apply {
            isFillViewport = true
            isVerticalScrollBarEnabled = false
            setBackgroundColor(Color.BLACK)
            addView(content)
            setOnApplyWindowInsetsListener { v, insets ->
                val safe = insets.getInsets(
                    WindowInsets.Type.systemBars() or WindowInsets.Type.displayCutout() or WindowInsets.Type.ime(),
                )
                v.setPadding(safe.left, safe.top, safe.right, safe.bottom)
                insets
            }
        }
        setContentView(container)
        accessStep = state?.getString("accessStep")?.let(AccessStep::valueOf) ?: AccessStep.INTRO
        pendingStart = state?.getBoolean("pendingStart") == true
        controlsWait.deadline = state?.getLong("controlsDeadline") ?: 0L
        widgetStart = state?.getBoolean("widgetStart") ?: isWidgetStart(intent)
        val saved = state?.getString("page")?.let { runCatching { Page.valueOf(it) }.getOrNull() }
        show(
            when {
                live -> Page.HOME
                saved != null -> saved
                !setup.getBoolean("welcomed", false) -> Page.WELCOME
                store.selected == null -> Page.PROVIDERS
                !setup.getBoolean("finished", false) -> Page.ACCESS
                else -> Page.HOME
            },
        )
    }

    override fun onSaveInstanceState(out: Bundle) {
        super.onSaveInstanceState(out)
        out.putString("page", page.name)
        out.putString("accessStep", accessStep.name)
        out.putBoolean("widgetStart", widgetStart)
        out.putBoolean("pendingStart", pendingStart)
        out.putLong("controlsDeadline", controlsWait.deadline)
    }

    private fun show(next: Page) {
        if (::page.isInitialized && page == next) {
            refresh()
            return
        }
        val previous = if (::page.isInitialized) page else null
        if (previous == Page.PROVIDERS && next != Page.PROVIDERS) {
            geminiDraft = ""
            openAiDraft = ""
        }
        if (next == Page.PROVIDERS && previous != Page.PROVIDERS) {
            prefPreference = store.preference
            draftGeminiModel = store.geminiModel
            draftOpenAiModel = store.openAiModel
            geminiDraft = ""
            openAiDraft = ""
            message = ""
        }
        offerWidget = false
        page = next
        container.scrollTo(0, 0)
        onBackInvokedDispatcher.unregisterOnBackInvokedCallback(back)
        if (next == Page.PROVIDERS || next == Page.ACCESS) {
            onBackInvokedDispatcher.registerOnBackInvokedCallback(OnBackInvokedDispatcher.PRIORITY_DEFAULT, back)
        }
        refresh()
    }

    private fun goBack() {
        when (page) {
            Page.PROVIDERS -> show(Page.WELCOME)
            Page.ACCESS -> {
                if (controlsEnabled) return finishSetup()
                when (accessStep) {
                    AccessStep.RETRY -> showAccessGuide()
                    AccessStep.GUIDE -> {
                        accessStep = AccessStep.INTRO
                        refresh()
                    }
                    AccessStep.INTRO -> if (pendingStart) skip() else show(Page.PROVIDERS)
                }
            }
            else -> Unit
        }
    }

    private fun refresh() {
        if (!::page.isInitialized) return
        if ((page == Page.ACCESS || page == Page.HOME) && store.selected == null && !live) {
            pendingStart = false
            controlsWait.deadline = 0L
            show(Page.PROVIDERS)
            return
        }
        if (page == Page.ACCESS && (accessStep != AccessStep.INTRO || pendingStart) && controlsEnabled) {
            finishSetup()
            return
        }
        if (page == Page.HOME) {
            if (controlsWait.deadline != 0L && shown === this) {
                main.removeCallbacks(reconnectTimeout)
                when (controlsWait.advance(SystemClock.uptimeMillis(), connected, controlsEnabled)) {
                    ControlsWait.Result.ENABLE -> return show(Page.ACCESS)
                    ControlsWait.Result.WAIT -> main.postAtTime(reconnectTimeout, controlsWait.deadline)
                    ControlsWait.Result.READY -> requestVoicePermissions()
                    ControlsWait.Result.TIMEOUT -> {
                        pendingStart = false
                        message = getString(R.string.controls_timeout)
                    }
                    ControlsWait.Result.IDLE -> Unit
                }
            }
            if (!widgetStart && !live && !pendingStart && message.isEmpty() && shown === this) {
                offerWidget = offerWidget || StartWidget.takeOffer(this, setup)
            }
        }
        render()
    }

    private fun render() {
        content.removeAllViews()
        when (page) {
            Page.WELCOME -> renderWelcome()
            Page.PROVIDERS -> renderProviders()
            Page.ACCESS -> renderAccess()
            Page.HOME -> renderHome()
        }
    }

    private fun renderWelcome() {
        heading("Opendive")
        paragraph("A cursor that works the apps you can see.")
        paragraph("Opendive uses Android accessibility to tap and type for you when you ask.")
        action("Get started") {
            setup.edit().putBoolean("welcomed", true).apply()
            show(Page.PROVIDERS)
        }
    }

    private fun renderProviders() {
        heading("Providers")
        paragraph(getString(R.string.providers_help))
        val selection = store.selected
        if (selection != null) {
            paragraph("Selected: ${selection.provider.title}, ${selection.model}")
        } else {
            paragraph(getString(R.string.provider_required))
        }
        paragraph(getString(R.string.sharing_notice))
        action("Provider: ${prefPreference.label}") {
            prefPreference = prefPreference.next()
            refresh()
        }
        action("Gemini model: $draftGeminiModel") {
            draftGeminiModel = LiveModels.next(LiveProvider.GEMINI, draftGeminiModel)
            refresh()
        }
        action("OpenAI model: $draftOpenAiModel") {
            draftOpenAiModel = LiveModels.next(LiveProvider.OPENAI, draftOpenAiModel)
            refresh()
        }
        paragraph(getString(R.string.provider_preference_help))
        providerField("Gemini API key", store.hasGeminiKey, geminiDraft) { geminiDraft = it }
        providerField("OpenAI API key", store.hasOpenAiKey, openAiDraft) { openAiDraft = it }
        if (message.isNotEmpty()) paragraph(message)
        action("Save and continue") { saveProviders() }
        action("Clear keys") { confirmClearKeys() }
        action("Back") { goBack() }
    }

    private fun providerField(label: String, saved: Boolean, initial: String, onChange: (String) -> Unit) {
        content.addView(TextView(this).apply {
            text = if (saved) "$label (saved)" else label
            textSize = 14f
            setTextColor(0xffd0d0d0.toInt())
            setPadding(0, 0, 0, dp(4))
        })
        content.addView(EditText(this).apply {
            hint = if (saved) "Saved on this device; type to replace" else label
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_PASSWORD or
                InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS
            importantForAutofill = View.IMPORTANT_FOR_AUTOFILL_NO_EXCLUDE_DESCENDANTS
            isSaveEnabled = false
            setSingleLine(true)
            textSize = 16f
            setTextColor(Color.WHITE)
            setHintTextColor(0xff8a8a8a.toInt())
            setPadding(dp(12), dp(12), dp(12), dp(12))
            addTextChangedListener(object : TextWatcher {
                override fun beforeTextChanged(s: CharSequence?, start: Int, count: Int, after: Int) = Unit
                override fun onTextChanged(s: CharSequence?, start: Int, before: Int, count: Int) = Unit
                override fun afterTextChanged(s: Editable?) = onChange(s?.toString().orEmpty())
            })
            setText(initial)
            layoutParams = LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT).apply { bottomMargin = dp(12) }
        })
    }

    private fun saveProviders() {
        val gemini = geminiDraft.trim()
        val openAi = openAiDraft.trim()
        if (gemini.isNotEmpty() && !store.setGeminiKey(gemini)) {
            message = getString(R.string.key_save_failed, "Gemini")
            refresh()
            return
        }
        if (openAi.isNotEmpty() && !store.setOpenAiKey(openAi)) {
            message = getString(R.string.key_save_failed, "OpenAI")
            refresh()
            return
        }
        if (!store.saveSettings(prefPreference, draftGeminiModel, draftOpenAiModel)) {
            message = getString(R.string.settings_save_failed)
            refresh()
            return
        }
        geminiDraft = ""
        openAiDraft = ""
        prefPreference = store.preference
        draftGeminiModel = store.geminiModel
        draftOpenAiModel = store.openAiModel
        if (store.selected == null) {
            message = getString(R.string.provider_required)
            refresh()
            return
        }
        message = ""
        if (!setup.getBoolean("finished", false)) {
            show(Page.ACCESS)
        } else {
            show(Page.HOME)
        }
    }

    private fun confirmClearKeys() {
        dialog?.dismiss()
        dialog = AlertDialog.Builder(this)
            .setTitle(R.string.clear_keys_title)
            .setMessage(R.string.clear_keys_message)
            .setNegativeButton(android.R.string.cancel, null)
            .setPositiveButton(R.string.clear_keys_confirm) { _, _ ->
                store.clearKeys()
                geminiDraft = ""
                openAiDraft = ""
                message = getString(R.string.keys_cleared)
                refresh()
            }
            .show()
    }

    private fun renderAccess() {
        heading("I can use any app you ask me to")
        val controlsName = getString(R.string.controls_name)
        if (controlsEnabled) {
            paragraph("You can turn off $controlsName in Accessibility at any time.")
            action("Continue") { finishSetup() }
            return
        }
        when (accessStep) {
            AccessStep.INTRO -> {
                paragraph(getString(R.string.enable_controls, controlsName))
                action("Enable app access") { enableAccess() }
                action("Skip for now") { skip() }
            }
            AccessStep.GUIDE -> {
                paragraph("Find $controlsName in the Accessibility list and turn it on, then come back.")
                action("Open app info") { openAppInfo() }
                action("Back") { goBack() }
            }
            AccessStep.RETRY -> {
                paragraph("If $controlsName is not listed, open app info and allow restricted settings.")
                action("Open app info") { openAppInfo() }
                action("Back") { goBack() }
            }
        }
    }

    private fun renderHome() {
        heading("Opendive")
        val selection = store.selected
        if (selection == null) {
            paragraph(getString(R.string.provider_required))
            action("Set up providers") { show(Page.PROVIDERS) }
            renderOptions()
            return
        }
        val status = when {
            live -> getString(R.string.session_active)
            controlsWait.deadline != 0L -> getString(R.string.controls_wait)
            pendingStart -> getString(R.string.connecting)
            else -> message
        }
        if (status.isNotEmpty()) paragraph(status)
        paragraph("${selection.provider.title}: ${selection.model}")
        if (live) {
            action("Stop session") { SkydiveForeground.active?.end() }
        } else {
            action("Start", enabled = !pendingStart) { startVoice() }
        }
        if (offerWidget) {
            action("Add widget") { addWidget() }
        }
        renderOptions()
    }

    private fun renderOptions() {
        if (live || pendingStart) return
        action("More…") { anchor -> options(anchor) }
    }

    private fun heading(text: String) {
        content.addView(TextView(this).apply {
            this.text = text
            textSize = 28f
            setTextColor(Color.WHITE)
            typeface = Typeface.create("sans-serif-medium", Typeface.NORMAL)
            setPadding(0, 0, 0, dp(16))
        })
    }

    private fun paragraph(text: String) {
        content.addView(TextView(this).apply {
            this.text = text
            textSize = 16f
            setTextColor(0xffd0d0d0.toInt())
            setPadding(0, 0, 0, dp(16))
        })
    }

    private fun action(label: String, enabled: Boolean = true, onClick: (View) -> Unit) {
        content.addView(Button(this).apply {
            text = label
            isEnabled = enabled
            isAllCaps = false
            setOnClickListener { view -> onClick(view) }
            layoutParams = LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT).apply { bottomMargin = dp(12) }
        })
    }

    private fun dp(value: Int) = (value * resources.displayMetrics.density).toInt()

    private fun showAccessGuide() {
        accessStep = AccessStep.GUIDE
        refresh()
    }

    private fun openAppInfo() {
        try {
            startActivity(
                Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", packageName, null)),
            )
            accessStep = AccessStep.RETRY
        } catch (_: ActivityNotFoundException) {
            Toast.makeText(this, "Open Android Settings to change app access.", Toast.LENGTH_LONG).show()
        }
    }

    private fun enableAccess() {
        if (controlsEnabled) return finishSetup()
        try {
            // Stock Settings scrolls to and highlights this preference. Other Settings apps can ignore it.
            startActivity(
                Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS)
                    .putExtra(":settings:fragment_args_key", controls.flattenToString()),
            )
            accessStep = AccessStep.GUIDE
            Toast.makeText(
                this, getString(R.string.controls_hint, getString(R.string.controls_name)), Toast.LENGTH_LONG,
            ).show()
        } catch (_: ActivityNotFoundException) {
            Toast.makeText(this, "Open Accessibility in Android Settings.", Toast.LENGTH_LONG).show()
        }
    }

    private fun skip() {
        pendingStart = false
        finishSetup()
    }

    private fun finishSetup() {
        accessStep = AccessStep.INTRO
        setup.edit().putBoolean("finished", true).apply()
        val resumeStart = pendingStart
        pendingStart = false
        show(Page.HOME)
        if (resumeStart) startVoice()
    }

    private fun addWidget() {
        offerWidget = false
        refresh()
        if (!StartWidget.requestPin(this, setup)) {
            dialog = AlertDialog.Builder(this)
                .setTitle(R.string.add_widget).setMessage(R.string.manual_widget)
                .setPositiveButton(android.R.string.ok, null).show()
        }
    }

    private fun addTile() {
        val manager = getSystemService(StatusBarManager::class.java)
        if (manager == null) {
            Toast.makeText(this, R.string.manual_tile, Toast.LENGTH_LONG).show()
            return
        }
        manager.requestAddTileService(
            ComponentName(this, StartTile::class.java),
            getString(R.string.app_name),
            Icon.createWithResource(this, R.drawable.notification_cursor),
            mainExecutor,
        ) { result ->
            when (result) {
                StatusBarManager.TILE_ADD_REQUEST_RESULT_TILE_ADDED ->
                    Toast.makeText(this, R.string.tile_added, Toast.LENGTH_SHORT).show()
                StatusBarManager.TILE_ADD_REQUEST_RESULT_TILE_NOT_ADDED -> Unit
                StatusBarManager.TILE_ADD_REQUEST_RESULT_TILE_ALREADY_ADDED ->
                    Toast.makeText(this, R.string.tile_already_added, Toast.LENGTH_SHORT).show()
                else -> Toast.makeText(this, R.string.manual_tile, Toast.LENGTH_LONG).show()
            }
        }
    }

    private fun options(anchor: View) {
        if (live || pendingStart || popup != null) return
        val options = PopupMenu(this, anchor, Gravity.END, 0, R.style.InstantPopupMenu)
        options.menu.add(R.string.add_widget).setOnMenuItemClickListener {
            addWidget()
            true
        }
        options.menu.add(R.string.add_tile).setOnMenuItemClickListener {
            addTile()
            true
        }
        options.menu.add(R.string.providers_menu).setOnMenuItemClickListener {
            show(Page.PROVIDERS)
            true
        }
        if (applicationInfo.flags and ApplicationInfo.FLAG_DEBUGGABLE != 0) {
            options.menu.add(R.string.replay_setup).setOnMenuItemClickListener {
                show(Page.WELCOME)
                true
            }
        }
        options.setOnDismissListener { popup = null }
        popup = options
        options.show()
    }

    private fun startVoice() {
        if (page != Page.HOME || live || pendingStart) return
        offerWidget = false
        message = ""
        if (store.selected == null) {
            show(Page.PROVIDERS)
            return
        }
        pendingStart = true
        controlsWait.begin(SystemClock.uptimeMillis())
        refresh()
    }

    private fun requestVoicePermissions() {
        if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            requestPermissions(arrayOf(Manifest.permission.RECORD_AUDIO), MICROPHONE)
        } else {
            share()
        }
    }

    private fun share() {
        val manager = getSystemService(MediaProjectionManager::class.java)!!
        startActivityForResult(
            manager.createScreenCaptureIntent(MediaProjectionConfig.createConfigForDefaultDisplay()), SCREEN,
        )
    }

    override fun onRequestPermissionsResult(code: Int, names: Array<String>, grants: IntArray) {
        super.onRequestPermissionsResult(code, names, grants)
        if (code != MICROPHONE || !pendingStart) return
        if (grants.firstOrNull() == PackageManager.PERMISSION_GRANTED) {
            share()
        } else {
            pendingStart = false
            message = getString(R.string.allow_microphone)
            refresh()
        }
    }

    override fun onActivityResult(code: Int, result: Int, data: Intent?) {
        super.onActivityResult(code, result, data)
        if (code != SCREEN || !pendingStart) return
        pendingStart = false
        if (result == RESULT_OK && data != null && !live && store.selected != null) {
            if (!connected) {
                message = getString(R.string.controls_timeout)
            } else {
                message = getString(R.string.connecting)
                try {
                    startForegroundService(
                        Intent(this, SkydiveForeground::class.java)
                            .putExtra("projection", data)
                            .putExtra("resultCode", result),
                    )
                } catch (_: Exception) {
                    message = getString(R.string.start_failed)
                }
            }
        }
        refresh()
    }

    // Only the private widget alias may request Start. Recents and ordinary launches just open the UI.
    private fun isWidgetStart(source: Intent?) =
        source?.component?.className == "$packageName.WidgetStart" &&
            source.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY == 0

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        widgetStart = isWidgetStart(intent)
    }

    override fun onResume() {
        super.onResume()
        shown = this
        refresh()
        if (widgetStart) {
            widgetStart = false
            if (page == Page.HOME && !live && !pendingStart) {
                dialog?.dismiss()
                startVoice()
            }
        }
    }

    override fun onPause() {
        main.removeCallbacks(reconnectTimeout)
        popup?.dismiss()
        offerWidget = false
        if (shown === this) shown = null
        super.onPause()
    }

    override fun onDestroy() {
        dialog?.dismiss()
        super.onDestroy()
    }

    companion object {
        internal fun isServiceEnabled(resolver: ContentResolver, service: ComponentName): Boolean {
            val enabled = Settings.Secure.getString(resolver, Settings.Secure.ENABLED_ACCESSIBILITY_SERVICES)
            return enabled?.split(':')?.any { ComponentName.unflattenFromString(it) == service } == true
        }

        private const val MICROPHONE = 1
        private const val SCREEN = 2
        private const val REQUEST_SCREEN = SCREEN
        private var shown: MainActivity? = null
        private var message = ""

        fun update(text: String? = null) {
            if (text != null) message = text
            shown?.refresh()
        }
    }
}
