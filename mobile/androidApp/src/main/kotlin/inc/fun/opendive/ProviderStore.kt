package inc.`fun`.opendive

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import inc.`fun`.opendive.live.LiveModels
import inc.`fun`.opendive.live.LiveProvider
import inc.`fun`.opendive.live.LiveSelection
import inc.`fun`.opendive.live.ProviderPreference
import inc.`fun`.opendive.live.resolveLiveSelection
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/**
 * Provider settings and API keys. Keys are encrypted with Android Keystore
 * AES-GCM and never written in plaintext or logged.
 */
class ProviderStore(context: Context) {
    companion object {
        private const val ALIAS = "opendive.providers"
        private const val PREFS = "providers"
    }

    private val prefs = context.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

    private fun key(): SecretKey {
        val keys = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        return keys.getKey(ALIAS, null) as? SecretKey ?: KeyGenerator.getInstance("AES", "AndroidKeyStore").run {
            init(
                KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                    .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                    .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                    .build(),
            )
            generateKey()
        }
    }

    private fun encrypt(value: String): String? = runCatching {
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, key())
        Base64.encodeToString(cipher.iv + cipher.doFinal(value.toByteArray(Charsets.UTF_8)), Base64.NO_WRAP)
    }.getOrNull()

    private fun decrypt(value: String): String? = runCatching {
        val data = Base64.decode(value, Base64.NO_WRAP)
        if (data.size < 29) return@runCatching null
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(128, data, 0, 12))
        String(cipher.doFinal(data, 12, data.size - 12), Charsets.UTF_8)
    }.getOrNull()

    private fun readKey(name: String): String =
        prefs.getString(name, null)?.let { decrypt(it) }?.trim().orEmpty()

    private fun storeKey(name: String, value: String): Boolean {
        val trimmed = value.trim()
        if (trimmed.isEmpty()) return prefs.edit().remove(name).commit()
        val encrypted = encrypt(trimmed) ?: return false
        return prefs.edit().putString(name, encrypted).commit()
    }

    fun setGeminiKey(value: String): Boolean = storeKey("gemini_key", value)
    fun setOpenAiKey(value: String): Boolean = storeKey("openai_key", value)

    val geminiKey: String get() = readKey("gemini_key")
    val openAiKey: String get() = readKey("openai_key")
    val hasGeminiKey: Boolean get() = geminiKey.isNotEmpty()
    val hasOpenAiKey: Boolean get() = openAiKey.isNotEmpty()

    val preference: ProviderPreference
        get() = runCatching {
            ProviderPreference.valueOf(prefs.getString("provider", ProviderPreference.AUTO.name) ?: ProviderPreference.AUTO.name)
        }.getOrDefault(ProviderPreference.AUTO)

    val geminiModel: String
        get() = LiveModels.sanitize(
            LiveProvider.GEMINI,
            prefs.getString("gemini_model", null) ?: LiveModels.defaultFor(LiveProvider.GEMINI),
        )

    val openAiModel: String
        get() = LiveModels.sanitize(
            LiveProvider.OPENAI,
            prefs.getString("openai_model", null) ?: LiveModels.defaultFor(LiveProvider.OPENAI),
        )

    fun saveSettings(preference: ProviderPreference, geminiModel: String, openAiModel: String): Boolean {
        return prefs.edit()
            .putString("provider", preference.name)
            .putString("gemini_model", LiveModels.sanitize(LiveProvider.GEMINI, geminiModel))
            .putString("openai_model", LiveModels.sanitize(LiveProvider.OPENAI, openAiModel))
            .commit()
    }

    val selected: LiveSelection?
        get() = resolveLiveSelection(
            preference,
            hasGeminiKey,
            hasOpenAiKey,
            geminiModel,
            openAiModel,
        )

    fun keyFor(provider: LiveProvider): String = when (provider) {
        LiveProvider.GEMINI -> geminiKey
        LiveProvider.OPENAI -> openAiKey
    }

    fun clearKeys(): Boolean {
        val cleared = prefs.edit().remove("gemini_key").remove("openai_key").commit()
        runCatching { KeyStore.getInstance("AndroidKeyStore").apply { load(null) }.deleteEntry(ALIAS) }
        return cleared
    }
}
