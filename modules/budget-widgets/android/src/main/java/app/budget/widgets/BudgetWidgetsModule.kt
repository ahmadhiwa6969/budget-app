package app.budget.widgets

import android.content.Context
import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/** JS bridge (src/platform/widgets.ts): storage plus a widget refresh. No money logic here. */
class BudgetWidgetsModule : Module() {
  private val context: Context
    get() = appContext.reactContext ?: throw Exceptions.ReactContextLost()

  override fun definition() = ModuleDefinition {
    Name("BudgetWidgets")

    AsyncFunction("setSnapshot") { json: String ->
      WidgetStore.setSnapshot(context, json)
      WidgetStore.broadcastRefresh(context)
    }

    AsyncFunction<String>("takePending") {
      WidgetStore.pending(context)
    }

    AsyncFunction("completeEntries") { json: String ->
      WidgetStore.completeEntries(context, json)
      WidgetStore.broadcastRefresh(context)
    }

    /** The save log: a JSON array of {at, stage}, oldest first (More → Widgets → Widget save log). */
    AsyncFunction<String>("getDiagnostics") {
      WidgetStore.saveLog(context)
    }

    /** A save step from the JS task ("JS task entered", "JS done …", "JS error: …"). */
    AsyncFunction("logSaveEvent") { stage: String ->
      WidgetStore.logSave(context, stage)
    }

    /** The JS task could not apply the queue: widgets say "Couldn't start saving — open Budget to finish". */
    AsyncFunction("markStalled") {
      QuickAdd.markStalled(context)
    }.runOnQueue(Queues.MAIN) // widget state is read and written on the main thread


    AsyncFunction("clearAll") {
      WidgetStore.clearAll(context)
      WidgetStore.broadcastRefresh(context)
    }
  }
}
