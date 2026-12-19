package com.veltryx.twitchlivealerts

import android.app.Application
import android.app.NotificationChannel
import android.app.NotificationManager
import android.os.Build

class TwitchAlertsApp : Application() {
    override fun onCreate() {
        super.onCreate()
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val channel = NotificationChannel(
                CHANNEL_ID,
                getString(R.string.notification_channel_name),
                NotificationManager.IMPORTANCE_HIGH,
            ).apply {
                description = getString(R.string.notification_channel_description)
                enableVibration(true)
            }
            getSystemService(NotificationManager::class.java).createNotificationChannel(channel)
        }
    }

    companion object {
        const val CHANNEL_ID = "twitch_live_alerts"
        const val DASHBOARD_URL = "https://twitch-live-alerts.vercel.app/"
    }
}
