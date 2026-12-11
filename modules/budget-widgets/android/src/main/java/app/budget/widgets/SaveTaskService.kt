package app.budget.widgets

import android.content.Intent
import android.os.Bundle
import com.facebook.react.HeadlessJsTaskService
import com.facebook.react.bridge.Arguments
import com.facebook.react.jstasks.HeadlessJsTaskConfig

/**
 * Runs the JS task `BudgetWidgetSave` (registered in index.js) without opening the UI, so a widget
 * save is written by the TS services. Uses the app's ReactHost (Expo's MainApplication is a
 * ReactApplication), starting React if it is not running.
 */
class SaveTaskService : HeadlessJsTaskService() {
  override fun getTaskConfig(intent: Intent?): HeadlessJsTaskConfig =
    HeadlessJsTaskConfig(
      TASK_NAME,
      Arguments.fromBundle(intent?.extras ?: Bundle()),
      TIMEOUT_MS,
      true, // allowed while the app is in the foreground
    )

  companion object {
    const val TASK_NAME = "BudgetWidgetSave"
    const val TIMEOUT_MS = 15_000L
  }
}
