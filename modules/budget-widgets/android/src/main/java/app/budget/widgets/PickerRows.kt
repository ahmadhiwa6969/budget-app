package app.budget.widgets

import android.content.Context
import android.view.LayoutInflater
import android.view.View
import android.view.ViewGroup
import android.widget.BaseAdapter
import android.widget.CheckedTextView
import android.widget.ImageView
import android.widget.TextView

/** A row of a picker dialog (R.layout.picker_row). [dot] null hides the dot; [checkable] false hides the check mark. */
internal class PickerRow(
  val label: String,
  val detail: String? = null,
  val dot: Int? = null,
  val checked: Boolean = false,
  val checkable: Boolean = true,
)

/** Renders [rows] with R.layout.picker_row; the check marks come from the rows, not ListView's choice state. */
internal class PickerRowAdapter(private val context: Context, private val rows: List<PickerRow>) : BaseAdapter() {
  override fun getCount(): Int = rows.size

  override fun getItem(position: Int): Any = rows[position]

  override fun getItemId(position: Int): Long = position.toLong()

  override fun getView(position: Int, convertView: View?, parent: ViewGroup): View {
    val view = convertView ?: LayoutInflater.from(context).inflate(R.layout.picker_row, parent, false)
    val r = rows[position]
    view.findViewById<TextView>(R.id.picker_text).text = r.label
    view.findViewById<TextView>(R.id.picker_detail).apply {
      text = r.detail ?: ""
      visibility = if (r.detail == null) View.GONE else View.VISIBLE
    }
    view.findViewById<ImageView>(R.id.picker_dot).apply {
      visibility = if (r.dot == null) View.GONE else View.VISIBLE
      if (r.dot != null) setColorFilter(r.dot)
    }
    view.findViewById<CheckedTextView>(R.id.picker_check).apply {
      visibility = if (r.checkable) View.VISIBLE else View.GONE
      isChecked = r.checked
    }
    return view
  }
}
