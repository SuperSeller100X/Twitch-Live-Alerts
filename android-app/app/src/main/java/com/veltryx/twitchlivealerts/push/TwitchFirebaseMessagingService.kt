package com.veltryx.twitchlivealerts.push

import android.app.PendingIntent
import android.content.Intent
import android.net.Uri
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import com.google.firebase.messaging.FirebaseMessagingService
import com.google.firebase.messaging.RemoteMessage
import com.veltryx.twitchlivealerts.MainActivity
import com.veltryx.twitchlivealerts.R
import com.veltryx.twitchlivealerts.TwitchAlertsApp
import java.util.concurrent.atomic.AtomicInteger

class TwitchFirebaseMessagingService : FirebaseMessagingService() {
    override fun onNewToken(token: String) {
        super.onNewToken(token)
        FcmTokenRegistrar.onTokenRefresh(applicationContext, token)
    }

    override fun onMessageReceived(message: RemoteMessage) {
        super.onMessageReceived(message)
        // FCM notification messages are displayed by Android when the app is
        // backgrounded. This path displays them only while the app is active.
        val title = message.notification?.title ?: "Twitch Live Alerts"
        val body = message.notification?.body ?: "A followed channel is live."
        showNotification(title, body, message.data)
    }

    private fun showNotification(title: String, body: String, payloadData: Map<String, String>) {
        val destination = safeDestination(payloadData["url"], payloadData["login"])
        val intent = Intent(this, MainActivity::class.java).apply {
            action = MainActivity.ACTION_OPEN_NOTIFICATION
            data = Uri.parse(destination)
            flags = Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP
        }
        val pending = PendingIntent.getActivity(
            this,
            destination.hashCode(),
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT or if (Build.VERSION.SDK_INT >= 23) PendingIntent.FLAG_IMMUTABLE else 0,
        )
        val notification = NotificationCompat.Builder(this, TwitchAlertsApp.CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_stat_twitch_alert)
            .setColor(getColorCompat())
            .setContentTitle(title)
            .setContentText(body)
            .setStyle(NotificationCompat.BigTextStyle().bigText(body))
            .setAutoCancel(true)
            .setContentIntent(pending)
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .build()
        NotificationManagerCompat.from(this).notify(nextId(), notification)
    }

    private fun safeDestination(raw: String?, login: String?): String {
        val root = TwitchAlertsApp.DASHBOARD_URL.trimEnd('/')
        if (!raw.isNullOrBlank()) {
            val uri = Uri.parse(raw)
            if (uri.isRelative) return root + "/" + raw.trimStart('/')
            if (uri.scheme == "https" && (uri.host == Uri.parse(root).host || uri.host == "www.twitch.tv")) return uri.toString()
        }
        if (!login.isNullOrBlank() && login.matches(Regex("[A-Za-z0-9_]{1,25}"))) {
            return "$root/?streamer=${Uri.encode(login)}"
        }
        return root + "/"
    }

    @Suppress("DEPRECATION")
    private fun getColorCompat(): Int = if (Build.VERSION.SDK_INT >= 23) getColor(R.color.purple_500) else resources.getColor(R.color.purple_500)

    companion object {
        private val ids = AtomicInteger(100)
        private fun nextId(): Int = ids.incrementAndGet()
    }
}
