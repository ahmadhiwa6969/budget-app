package app.budget.testpay;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/** Shows one notification: am broadcast -n app.budget.testpay/.Post --es text "…" */
public class Post extends BroadcastReceiver {
  @Override
  public void onReceive(Context context, Intent intent) {
    NotificationManager manager = context.getSystemService(NotificationManager.class);
    manager.createNotificationChannel(new NotificationChannel("payments", "Payments", NotificationManager.IMPORTANCE_DEFAULT));
    String text = intent.getStringExtra("text");
    Notification notification = new Notification.Builder(context, "payments")
      .setSmallIcon(android.R.drawable.stat_notify_chat)
      .setContentTitle("Test Pay")
      .setContentText(text)
      .build();
    manager.notify(text.hashCode(), notification);
  }
}
