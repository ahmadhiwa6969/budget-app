package app.budget.widgets

import android.content.Context
import expo.modules.kotlin.exception.Exceptions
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

    AsyncFunction("clearAll") {
      WidgetStore.clearAll(context)
      WidgetStore.broadcastRefresh(context)
    }
  }
}
