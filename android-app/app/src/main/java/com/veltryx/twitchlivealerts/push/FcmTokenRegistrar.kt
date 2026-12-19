package com.veltryx.twitchlivealerts.push

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.os.Build
import android.util.Log
import androidx.core.content.ContextCompat
import com.google.firebase.FirebaseApp
import com.google.firebase.messaging.FirebaseMessaging
import com.veltryx.twitchlivealerts.BuildConfig
import com.veltryx.twitchlivealerts.TwitchAlertsApp
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest
import java.util.concurrent.Executors

object FcmTokenRegistrar {
    private const val TAG = "TLA.FcmRegistrar"
    private val executor = Executors.newSingleThreadExecutor()

    fun onSessionReady(context: Context, userId: String) {
        if (!hasNotificationPermission(context) || FirebaseApp.getApps(context).isEmpty()) return
        FirebaseMessaging.getInstance().token
            .addOnSuccessListener { token -> register(context.applicationContext, userId, token) }
            .addOnFailureListener { Log.w(TAG, "FCM token unavailable") }
    }

    fun onTokenRefresh(context: Context, token: String) {
        if (!hasNotificationPermission(context) || FirebaseApp.getApps(context).isEmpty()) return
        InstallationStore.registeredUser(context)?.let { register(context.applicationContext, it, token) }
    }

    fun unregister(context: Context, onComplete: (() -> Unit)? = null) {
        val app = context.applicationContext
        executor.execute {
            try {
                val userId = InstallationStore.registeredUser(app)
                if (!userId.isNullOrBlank()) {
                    post(app, "/api/fcm/unregister", JSONObject().put("installation_id", InstallationStore.installationId(app)))
                }
            } catch (e: Exception) {
                Log.w(TAG, "Device unregistration will be retried by server cleanup", e)
            } finally {
                InstallationStore.clearRegistration(app)
                onComplete?.invoke()
            }
        }
    }

    fun register(context: Context, userId: String, token: String) {
        val app = context.applicationContext
        executor.execute {
            try {
                val body = JSONObject()
                    .put("token", token)
                    .put("installation_id", InstallationStore.installationId(app))
                    .put("app_version", BuildConfig.VERSION_NAME)
                val connection = post(app, "/api/fcm/register", body)
                if (connection.responseCode in 200..299) {
                    InstallationStore.rememberRegistration(app, userId, sha256(token))
                } else {
                    Log.w(TAG, "Token registration rejected (HTTP ${connection.responseCode})")
                }
            } catch (e: Exception) {
                Log.w(TAG, "Token registration failed; next app session/token refresh retries", e)
            }
        }
    }

    private fun post(context: Context, path: String, body: JSONObject): HttpURLConnection {
        val url = URL(TwitchAlertsApp.DASHBOARD_URL.trimEnd('/') + path)
        val cookie = android.webkit.CookieManager.getInstance().getCookie(TwitchAlertsApp.DASHBOARD_URL)
        require(!cookie.isNullOrBlank()) { "Dashboard session cookie not available" }
        val connection = (url.openConnection() as HttpURLConnection).apply {
            requestMethod = "POST"
            connectTimeout = 12_000
            readTimeout = 12_000
            doOutput = true
            setRequestProperty("Content-Type", "application/json; charset=utf-8")
            setRequestProperty("Accept", "application/json")
            setRequestProperty("Cookie", cookie)
            setRequestProperty("X-Requested-With", "com.veltryx.twitchlivealerts")
        }
        connection.outputStream.use { it.write(body.toString().toByteArray(Charsets.UTF_8)) }
        val code = connection.responseCode
        if (code in 200..299) connection.inputStream?.close() else connection.errorStream?.close()
        connection.disconnect()
        // Return response code via a lightweight connection wrapper is unnecessary;
        // callers only need success and the connection already has its status.
        return object : HttpURLConnection(url) {
            override fun disconnect() = Unit
            override fun usingProxy() = false
            override fun connect() = Unit
            override fun getResponseCode(): Int = code
        }
    }

    private fun hasNotificationPermission(context: Context): Boolean =
        Build.VERSION.SDK_INT < 33 || ContextCompat.checkSelfPermission(
            context,
            Manifest.permission.POST_NOTIFICATIONS,
        ) == PackageManager.PERMISSION_GRANTED

    private fun sha256(value: String): String = MessageDigest.getInstance("SHA-256")
        .digest(value.toByteArray())
        .joinToString("") { "%02x".format(it) }
}
