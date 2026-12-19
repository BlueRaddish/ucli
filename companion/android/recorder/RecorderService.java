package dev.blueraddish.ucli.companion;

import android.Manifest;
import android.app.*;
import android.content.*;
import android.content.pm.PackageManager;
import android.media.*;
import android.os.*;
import android.service.notification.StatusBarNotification;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicReference;

public final class RecorderService extends Service {
    static final String CHANNEL = "ucli.microphone.v1";
    static final int NOTICE = 66;
    static volatile boolean visible;
    static volatile Session active;
    static volatile Take review;
    static volatile String status = "Ready when you are";
    private Session running;

    static final class Session {
        final String token = UUID.randomUUID().toString();
        final int device;
        final String name;
        final boolean locked;
        final AtomicReference<String> stop = new AtomicReference<>();
        volatile boolean started;
        volatile int samples;
        Session(int device, String name, boolean locked) {
            this.device=device; this.name=name; this.locked=locked;
        }
    }

    static boolean screenLocked(Context c) {
        return !c.getSystemService(PowerManager.class).isInteractive()
            || c.getSystemService(KeyguardManager.class).isKeyguardLocked();
    }
    static boolean permitted(Context c) {
        return c.checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED;
    }
    static void createChannel(Context c) {
        NotificationChannel channel = new NotificationChannel(CHANNEL,"Active microphone", NotificationManager.IMPORTANCE_LOW);
        channel.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
        channel.setDescription("Shows an ongoing recording and a Stop action");
        c.getSystemService(NotificationManager.class).createNotificationChannel(channel);
    }
    static boolean notifications(Context c, boolean locked) {
        NotificationManager nm = c.getSystemService(NotificationManager.class);
        NotificationChannel channel = nm.getNotificationChannel(CHANNEL);
        return (Build.VERSION.SDK_INT < 33 || c.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS)
            == PackageManager.PERMISSION_GRANTED) && nm.areNotificationsEnabled() && channel != null
            && channel.getImportance() >= NotificationManager.IMPORTANCE_LOW
            && (!locked || channel.getLockscreenVisibility()!=Notification.VISIBILITY_SECRET);
    }
    // Main-thread entrypoint called solely by the visible activity's confirmation.
    static void begin(Context c, int device, String name, boolean locked) {
        if (active != null || review != null || !visible || screenLocked(c)) return;
        if (!permitted(c) || !notifications(c, locked)) {
            status="Microphone and visible notifications are required"; return;
        }
        Session s = new Session(device,name,locked);
        active=s; status="Preparing notification";
        try {
            c.startForegroundService(new Intent(c,RecorderService.class).setAction("start."+s.token));
        } catch (RuntimeException error) {
            active=null; status="Android could not start the recorder";
        }
    }
    static void stopTake(String reason) {
        Session s=active;
        if (s!=null) s.stop.compareAndSet(null,reason);
    }

    @Override public IBinder onBind(Intent intent) { return null; }

    @Override public int onStartCommand(Intent intent,int flags,int startId) {
        Session s=active;
        String action=intent==null ? "" : intent.getAction();
        if (s==null) { stopSelf(); return START_NOT_STICKY; }
        if (("stop."+s.token).equals(action)) stopTake("Stopped");
        if (!("start."+s.token).equals(action) || running!=null) return START_NOT_STICKY;
        running=s;
        if (!visible || screenLocked(this) || s.stop.get()!=null || !permitted(this) || !notifications(this,s.locked)) {
            finishTake(s,null,"Start canceled"); return START_NOT_STICKY;
        }
        try {
            int immutable=PendingIntent.FLAG_UPDATE_CURRENT|PendingIntent.FLAG_IMMUTABLE;
            PendingIntent stop=PendingIntent.getService(this,NOTICE,
                new Intent(this,RecorderService.class).setAction("stop."+s.token),immutable);
            PendingIntent open=PendingIntent.getActivity(this,NOTICE,
                new Intent(this,RecorderActivity.class).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP),immutable);
            Notification.Builder b=new Notification.Builder(this,CHANNEL)
                .setSmallIcon(android.R.drawable.ic_btn_speak_now)
                .setContentTitle("UCLI microphone active")
                .setContentText(s.name+"  •  Stop to review this take")
                .setVisibility(Notification.VISIBILITY_PUBLIC)
                .setOngoing(true).setOnlyAlertOnce(true).setUsesChronometer(true)
                .setContentIntent(open).setDeleteIntent(stop)
                .addAction(new Notification.Action.Builder(
                    android.graphics.drawable.Icon.createWithResource(this,android.R.drawable.ic_media_pause),"Stop",stop).build());
            if (Build.VERSION.SDK_INT>=31) b.setForegroundServiceBehavior(Notification.FOREGROUND_SERVICE_IMMEDIATE);
            startForeground(NOTICE,b.build());
            new Thread(()->record(s,stop),"ucli-recorder").start();
        } catch (RuntimeException error) { finishTake(s,null,"Foreground recording unavailable"); }
        return START_NOT_STICKY;
    }

    private boolean noticeVisible(Session s,PendingIntent stop) {
        if (!notifications(this,s.locked)) return false;
        for (StatusBarNotification entry:getSystemService(NotificationManager.class).getActiveNotifications()) {
            Notification n=entry.getNotification();
            if (entry.getId()!=NOTICE || !entry.isOngoing() || n.actions==null) continue;
            for (Notification.Action a:n.actions) if (stop.equals(a.actionIntent)) return true;
        }
        return false;
    }

    private void record(Session s,PendingIntent stop) {
        Take take=null;
        AudioRecord recorder=null;
        String reason="Recording interrupted";
        try {
            int checks=0;
            while (s.stop.get()==null && !noticeVisible(s,stop) && checks++<40) SystemClock.sleep(50);
            if (s.stop.get()!=null || !visible || screenLocked(this) || !noticeVisible(s,stop)) {
                reason="Recording canceled or notification unavailable"; return;
            }
            AudioManager audio=getSystemService(AudioManager.class);
            AudioDeviceInfo input=null;
            for (AudioDeviceInfo device:audio.getDevices(AudioManager.GET_DEVICES_INPUTS))
                if (device.getId()==s.device) input=device;
            if (input==null) { reason="Selected input disconnected"; return; }
            int size=AudioRecord.getMinBufferSize(Take.RATE,AudioFormat.CHANNEL_IN_MONO,AudioFormat.ENCODING_PCM_16BIT);
            if (size<=0) { reason="16 kHz mono input unavailable"; return; }
            take=new Take();
            recorder=new AudioRecord(MediaRecorder.AudioSource.MIC,Take.RATE,AudioFormat.CHANNEL_IN_MONO,
                    AudioFormat.ENCODING_PCM_16BIT,Math.max(8192,size*2));
            if (recorder.getState()!=AudioRecord.STATE_INITIALIZED || !recorder.setPreferredDevice(input)) {
                reason="Selected input unavailable"; return;
            }
            if (s.stop.get()!=null || !visible || screenLocked(this) || !noticeVisible(s,stop)) {
                reason="Recording canceled"; return;
            }
            recorder.startRecording();
            s.started=true;
            long start=SystemClock.elapsedRealtime(),last=start,checked=start;
            short[] buffer=new short[1600];
            Take.Wake wake=new Take.Wake();
            while (s.stop.get()==null) {
                long now=SystemClock.elapsedRealtime();
                boolean notice=true;
                if (now-checked>=200) { notice=noticeVisible(s,stop); checked=now; }
                AudioDeviceInfo routed=recorder.getRoutedDevice();
                boolean muted=audio.isMicrophoneMute() || audio.getMode()!=AudioManager.MODE_NORMAL
                    || recorder.getRecordingState()!=AudioRecord.RECORDSTATE_RECORDING;
                if (Build.VERSION.SDK_INT>=29) {
                    AudioRecordingConfiguration config=recorder.getActiveRecordingConfiguration();
                    if (config!=null && config.isClientSilenced()) muted=true;
                }
                boolean locked=screenLocked(this), foreground=visible;
                now=SystemClock.elapsedRealtime();
                Take.Wake.Action action=wake.next(foreground,s.locked,locked,now);
                boolean permitted=permitted(this), same=routed!=null && routed.getId()==s.device;
                if (action==Take.Wake.Action.HOLD && notice && permitted && same && !muted &&
                        now-start<Take.MAX_SECONDS*1000L && now-last<3000) {
                    SystemClock.sleep(15);
                    continue;
                }
                String interrupted=Take.interruption(foreground,s.locked,locked,notice,
                    permitted,same,muted,now-start,now-last);
                if (interrupted!=null) { reason=interrupted; break; }
                if (action==Take.Wake.Action.END) { reason="Recorder did not return after unlocking"; break; }
                int read=recorder.read(buffer,0,buffer.length,AudioRecord.READ_NON_BLOCKING);
                if (read<0) { reason="Audio input interrupted"; break; }
                routed=recorder.getRoutedDevice();
                if (routed==null || routed.getId()!=s.device) { reason="Selected input disconnected"; break; }
                if (s.stop.get()!=null) break;
                // A lock or unlock can also race the nonblocking read itself.
                Take.Wake.Action after=wake.next(visible,s.locked,screenLocked(this),SystemClock.elapsedRealtime());
                if (after==Take.Wake.Action.END) { reason="Recorder no longer visible or screen locked"; break; }
                if (read==0) {
                    if (action==Take.Wake.Action.DRAIN && after==Take.Wake.Action.DRAIN) wake.drained();
                    SystemClock.sleep(20);
                    continue;
                }
                if (action!=Take.Wake.Action.ACCEPT || after!=Take.Wake.Action.ACCEPT) continue;
                last=now;
                boolean full=take.append(buffer,read);
                s.samples=take.count();
                if (full) { reason="Five-minute limit reached"; break; }
            }
        } catch (RuntimeException failure) {
            reason="Android interrupted the microphone";
        } finally {
            if (recorder!=null) {
                try { recorder.stop(); } catch (RuntimeException ignored) {}
                recorder.release();
            }
            if (take!=null && take.count()>0) take.seal();
            final Take result=take!=null && take.count()>0 ? take : null;
            final String message=s.stop.get()!=null ? s.stop.get() : reason;
            new Handler(Looper.getMainLooper()).post(()->finishTake(s,result,message));
        }
    }
    private void finishTake(Session s,Take result,String reason) {
        if (active!=s) return;
        review=result;
        status=reason;
        active=null;
        running=null;
        stopForeground(STOP_FOREGROUND_REMOVE);
        stopSelf();
    }
    @Override public void onTaskRemoved(Intent root) {
        stopTake("Recorder closed"); super.onTaskRemoved(root);
    }
    @Override public void onDestroy() {
        if (running!=null) running.stop.compareAndSet(null,"Recording interrupted");
        super.onDestroy();
    }
}
