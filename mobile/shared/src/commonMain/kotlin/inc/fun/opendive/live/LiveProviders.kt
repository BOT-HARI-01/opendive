package inc.`fun`.opendive.live

/** Realtime providers supported by the mobile live session. */
enum class LiveProvider(val title: String) {
    GEMINI("Gemini Live"),
    OPENAI("OpenAI Realtime"),
}

/** Provider preference stored in settings, mirroring desktop auto/gemini/openai. */
enum class ProviderPreference(val label: String) {
    AUTO("Auto"),
    GEMINI("Gemini"),
    OPENAI("OpenAI");

    fun next(): ProviderPreference = when (this) {
        AUTO -> GEMINI
        GEMINI -> OPENAI
        OPENAI -> AUTO
    }
}

data class LiveSelection(val provider: LiveProvider, val model: String)

/** Live model allowlists matching the desktop build. */
object LiveModels {
    val gemini: List<String> = listOf("gemini-4-live", "gemini-3.8-live")
    val openai: List<String> = listOf("gpt-realtime-2.1", "gpt-realtime-2.1-mini")

    fun defaultFor(provider: LiveProvider): String = when (provider) {
        LiveProvider.GEMINI -> gemini.first()
        LiveProvider.OPENAI -> openai.first()
    }

    fun next(provider: LiveProvider, current: String): String {
        val models = allowed(provider)
        val index = models.indexOf(current)
        return models[(index + 1).mod(models.size)]
    }

    fun allowed(provider: LiveProvider): List<String> = when (provider) {
        LiveProvider.GEMINI -> gemini
        LiveProvider.OPENAI -> openai
    }

    fun sanitize(provider: LiveProvider, model: String): String =
        model.takeIf { it in allowed(provider) } ?: defaultFor(provider)
}

/** Resolve provider preference the same way desktop resolves its live provider. */
fun resolveLiveProvider(
    preference: ProviderPreference,
    hasGeminiKey: Boolean,
    hasOpenAiKey: Boolean,
): LiveProvider? = when (preference) {
    ProviderPreference.GEMINI -> LiveProvider.GEMINI.takeIf { hasGeminiKey }
    ProviderPreference.OPENAI -> LiveProvider.OPENAI.takeIf { hasOpenAiKey }
    ProviderPreference.AUTO -> when {
        hasGeminiKey -> LiveProvider.GEMINI
        hasOpenAiKey -> LiveProvider.OPENAI
        else -> null
    }
}

fun resolveLiveSelection(
    preference: ProviderPreference,
    hasGeminiKey: Boolean,
    hasOpenAiKey: Boolean,
    geminiModel: String,
    openaiModel: String,
): LiveSelection? {
    val provider = resolveLiveProvider(preference, hasGeminiKey, hasOpenAiKey) ?: return null
    val model = when (provider) {
        LiveProvider.GEMINI -> LiveModels.sanitize(provider, geminiModel)
        LiveProvider.OPENAI -> LiveModels.sanitize(provider, openaiModel)
    }
    return LiveSelection(provider, model)
}
