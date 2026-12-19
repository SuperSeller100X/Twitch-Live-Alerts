package com.veltryx.twitchlivealerts.push

import android.content.Context
import android.provider.Settings
import java.util.UUID

object InstallationStore {
    private const val PREFS = "native_notification_registration"
    private const val KEY_INSTALLATION = "installation_id"
    private const val KEY_USER = "registered_user_id"
    private const val KEY_TOKEN_HASH = "registered_token_hash"

    fun installationId(context: Context): String {
        val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        prefs.getString(KEY_INSTALLATION, null)?.let { return it }
        val generated = UUID.randomUUID().toString()
        prefs.edit().putString(KEY_INSTALLATION, generated).apply()
        return generated
    }

    fun registeredUser(context: Context): String? =
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString(KEY_USER, null)

    fun rememberRegistration(context: Context, userId: String, tokenHash: String) {
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit()
            .putString(KEY_USER, userId)
            .putString(KEY_TOKEN_HASH, tokenHash)
            .apply()
    }

    fun clearRegistration(context: Context) {
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit()
            .remove(KEY_USER)
            .remove(KEY_TOKEN_HASH)
            .apply()
    }

    @Suppress("unused")
    fun deviceLabel(context: Context): String = Settings.Secure.getString(
        context.contentResolver,
        Settings.Secure.ANDROID_ID,
    ) ?: "Android"
}
