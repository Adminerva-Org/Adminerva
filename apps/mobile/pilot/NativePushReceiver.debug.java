package io.adminerva.mobilepilot;
import com.google.firebase.messaging.FirebaseMessagingService;
import com.google.firebase.messaging.RemoteMessage;
/** Debug school-pilot service; data messages only, never display remote content. */
public final class NativePushReceiver extends FirebaseMessagingService {
    @Override public void onMessageReceived(RemoteMessage message){
        if(message.getNotification()==null)NativePushSession.receive(getApplicationContext(),message.getData());
    }
    @Override public void onNewToken(String token){NativePushSession.tokenChanged(getApplicationContext(),token);}
}
