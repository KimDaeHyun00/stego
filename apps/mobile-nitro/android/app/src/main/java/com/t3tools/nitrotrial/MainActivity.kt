package dev.stego.nitro

import android.content.Intent
import android.os.Bundle
import android.view.KeyEvent
import androidx.core.view.WindowCompat
import com.margelo.nitro.app.stegoclerk.HybridStegoClerk
import com.margelo.nitro.app.stegoplatform.HybridStegoPlatform
import com.margelo.nitro.app.stegouikit.HybridStegoUIKit
import com.margelo.nitro.navigation.AndroidNavigationChrome
import com.margelo.nitroui.runtime.NitroActivity
import org.json.JSONObject

class MainActivity : NitroActivity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    // Preload libghostty-vt.so before NitroUIRuntime loads so Android's linker satisfies its SONAME.
    System.loadLibrary("ghostty-vt")
    HybridStegoPlatform.startStartupPrefetch(applicationContext)
    val launchedFromHistory = isLaunchedFromHistory(intent)
    if (savedInstanceState != null || launchedFromHistory) {
      clearNavigationIntent()
    }
    super.onCreate(savedInstanceState)
    WindowCompat.setDecorFitsSystemWindows(window, false)
    AndroidNavigationChrome.applyWindowChrome(this)
    if (savedInstanceState == null && !launchedFromHistory) {
      forwardIntent(intent)
    }
  }

  override fun onNewIntent(intent: Intent) {
    super.onNewIntent(intent)
    setIntent(intent)
    if (isLaunchedFromHistory(intent)) {
      clearNavigationIntent()
      return
    }
    forwardIntent(intent)
  }

  override fun dispatchKeyEvent(event: KeyEvent): Boolean {
    if (HybridStegoUIKit.handleHardwareKeyEvent(event)) return true
    return super.dispatchKeyEvent(event)
  }

  private fun isLaunchedFromHistory(intent: Intent?): Boolean =
    intent != null && (intent.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY) != 0

  private fun clearNavigationIntent() {
    setIntent(Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER))
  }

  private fun forwardIntent(intent: Intent?) {
    if (intent == null) return
    if (intent.action == Intent.ACTION_SEND || intent.action == Intent.ACTION_SEND_MULTIPLE) {
      if (HybridStegoPlatform.handleIncomingShareIntent(this, intent)) {
        clearNavigationIntent()
      }
      return
    }
    val shortcutHref = intent.getStringExtra(HybridStegoPlatform.EXTRA_SHORTCUT_HREF)
    if (!shortcutHref.isNullOrBlank()) {
      HybridStegoPlatform.handleAppShortcut(shortcutHref)
      clearNavigationIntent()
      return
    }
    var consumed = false
    val url = intent.dataString
    if (url != null) {
      if (
        (url.startsWith("stegonitro://") || url.startsWith("stegonitro-dev://")) &&
        HybridStegoClerk.handleOAuthCallback(url)
      ) {
        clearNavigationIntent()
        return
      }
      if (
        url.startsWith("stegonitro://") ||
        url.startsWith("stegonitro-dev://") ||
        url.startsWith("stego://") ||
        url.startsWith("stego-dev://") ||
        url.startsWith("stego-preview://") ||
        url.startsWith("https://app.t3.codes")
      ) {
        HybridStegoPlatform.handleOpenURL(url)
        consumed = true
      }
    }
    extractNotificationBody(intent)?.let { bodyJson ->
      HybridStegoPlatform.handleNotificationResponse(bodyJson)
      consumed = true
    }
    if (consumed) {
      clearNavigationIntent()
    }
  }

  private fun extractNotificationBody(intent: Intent): String? {
    val explicit = intent.getStringExtra(HybridStegoPlatform.EXTRA_NOTIFICATION_BODY)
    if (!explicit.isNullOrBlank()) return explicit
    val extras = intent.extras ?: return null
    val rawBody = extras.getString("body")
    if (!rawBody.isNullOrBlank()) return rawBody
    val envId = extras.getString("environmentId")
    val threadId = extras.getString("threadId")
    val deepLink = extras.getString("deepLink")
    if (envId.isNullOrBlank() && threadId.isNullOrBlank() && deepLink.isNullOrBlank()) return null
    return JSONObject().apply {
      if (!envId.isNullOrBlank()) put("environmentId", envId)
      if (!threadId.isNullOrBlank()) put("threadId", threadId)
      if (!deepLink.isNullOrBlank()) put("deepLink", deepLink)
    }.toString()
  }
}
