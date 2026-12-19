package dev.blueraddish.ucli.companion;

import android.Manifest;
import android.app.Activity;
import android.app.AlertDialog;
import android.app.NotificationManager;
import android.content.Intent;
import android.content.ActivityNotFoundException;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.media.*;
import android.net.Uri;
import android.os.*;
import android.provider.Settings;
import android.view.*;
import android.widget.*;
import java.io.*;
import java.util.*;

public final class RecorderActivity extends Activity {
    private static final int ACCESS=11, EXPORT=12;
    private static final int INK=0xfff4f6f8, SUB=0xffb7c3d3, MINT=0xff77e1c0, RED=0xffff998f, DARK=0xff0e1824;
    private final Handler main=new Handler(Looper.getMainLooper());
    private final ArrayList<AudioDeviceInfo> devices=new ArrayList<>();
    private AudioManager audio;
    private TextView phase,duration,caption,readiness;
    private Button start,play,export,discard,settings;
    private String accessHint;
    private boolean headset;
    private AlertDialog confirmation;
    private Spinner input;
    private CheckBox locked;
    private LinearLayout body;
    private MediaPlayer player;
    private Take pending;
    private static volatile boolean saving;
    private int dp(int n) { return Math.round(n*getResources().getDisplayMetrics().density); }
    private LinearLayout.LayoutParams row(int top) {
        LinearLayout.LayoutParams p=new LinearLayout.LayoutParams(-1,-2); p.topMargin=dp(top);return p;
    }
    private TextView text(String label,int size,int color,int margin) {
        TextView v=new TextView(this);
        v.setText(label);v.setTextSize(size);v.setTextColor(color);v.setLineSpacing(dp(2),1);
        body.addView(v,row(margin));return v;
    }
    private Button button(String title,View.OnClickListener listener) {
        Button b=new Button(this);b.setText(title);b.setAllCaps(false);
        b.setTextSize(16);b.setMinHeight(dp(52));b.setOnClickListener(listener);
        paint(b,0xff223247,INK);body.addView(b,row(10));return b;
    }
    private void paint(Button b,int bg,int fg) {
        GradientDrawable d=new GradientDrawable();d.setCornerRadius(dp(13));d.setColor(bg);
        b.setBackground(d);b.setTextColor(fg);
    }
    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        RecorderService.createChannel(this);
        audio=getSystemService(AudioManager.class);
        ScrollView scroll=new ScrollView(this);scroll.setBackgroundColor(DARK);
        body=new LinearLayout(this);body.setOrientation(LinearLayout.VERTICAL);
        body.setPadding(dp(24),dp(32),dp(24),dp(34));scroll.addView(body);
        if (Build.VERSION.SDK_INT>=30) scroll.setOnApplyWindowInsetsListener((view,window)->{
            android.graphics.Insets in=window.getInsets(WindowInsets.Type.systemBars()|WindowInsets.Type.displayCutout());
            view.setPadding(in.left,in.top,in.right,in.bottom);return window;
        });
        text("UCLI   /   RECORDER",12,MINT,0).setLetterSpacing(.13f);
        text("Phone microphone",27,INK,8).setTypeface(Typeface.DEFAULT_BOLD);
        phase=text("Microphone off",16,MINT,20);
        phase.setAccessibilityLiveRegion(View.ACCESSIBILITY_LIVE_REGION_POLITE);
        duration=text("00:00",49,INK,0);duration.setTypeface(Typeface.MONOSPACE);
        caption=text("",14,SUB,2);
        text("Audio input",15,INK,22).setTypeface(Typeface.DEFAULT_BOLD);
        input=new Spinner(this);input.setMinimumHeight(dp(48));body.addView(input,row(0));
        readiness=text("",14,SUB,4);
        locked=new CheckBox(this);locked.setText("Continue this take on the lock screen");
        locked.setTextColor(INK);locked.setMinHeight(dp(48));body.addView(locked,row(12));
        start=button("Start recording",v->startOrStop());
        settings=button("Open Android settings",v->openSettings());
        settings.setVisibility(View.GONE);
        locked.setOnCheckedChangeListener((button,checked)->refreshAccess(false));
        play=button("Play take",v->play());
        export=button("Export WAV",v->export());
        discard=button("Discard take",v->discard());
        text("Up to 5 minutes  •  16 kHz mono PCM",14,SUB,16);
        text("This recorder has no network access. Review the take before saving. Unsaved audio lives in memory and can be lost if Android closes the app.",14,SUB,8);
        setContentView(scroll);
    }
    private static boolean bluetooth(int type) {
        return type==AudioDeviceInfo.TYPE_BLUETOOTH_SCO || type==AudioDeviceInfo.TYPE_BLE_HEADSET;
    }
    private static String name(int type) {
        if (bluetooth(type))return "Bluetooth headset";
        switch(type){
            case AudioDeviceInfo.TYPE_BUILTIN_MIC:return "Phone microphone";
            case AudioDeviceInfo.TYPE_USB_DEVICE:
            case AudioDeviceInfo.TYPE_USB_HEADSET:return "USB microphone";
            case AudioDeviceInfo.TYPE_WIRED_HEADSET:return "Wired headset";
            default:return null;
        }
    }
    private final AudioDeviceCallback changes=new AudioDeviceCallback(){
        @Override public void onAudioDevicesAdded(AudioDeviceInfo[] added){refreshInputs(false);}
        @Override public void onAudioDevicesRemoved(AudioDeviceInfo[] removed){
            RecorderService.Session s=RecorderService.active;
            AudioDeviceInfo old=selected();
            boolean lost=false;
            for(AudioDeviceInfo d:removed){
                if(s!=null && s.device==d.getId())RecorderService.stopTake("Selected input disconnected");
                if(old!=null && old.getId()==d.getId())lost=true;
            }
            refreshInputs(lost);
        }
    };
    private AudioDeviceInfo selected(){
        int i=input.getSelectedItemPosition();
        return i<0||i>=devices.size()?null:devices.get(i);
    }
    private void refreshInputs(boolean lost){
        AudioDeviceInfo old=selected();
        boolean pendingChoice=old==null&&!devices.isEmpty();
        devices.clear();
        List<String> names=new ArrayList<>();
        headset=false;
        int choice=-1;
        for(AudioDeviceInfo d:audio.getDevices(AudioManager.GET_DEVICES_INPUTS)){
            String label=name(d.getType());if(label==null)continue;
            if(old!=null&&old.getId()==d.getId()&&old.getType()==d.getType())choice=devices.size();
            if(bluetooth(d.getType()))headset=true;
            names.add(label+"  ·  "+d.getId());devices.add(d);
        }
        // Keep a real empty choice across device callbacks, including a quick
        // reconnect that reports the same Android port ID as the lost input.
        if(lost||pendingChoice||devices.isEmpty()||(old!=null&&choice<0)){
            names.add(0,devices.isEmpty()?"No supported microphone reported":"Choose an input");
            devices.add(0,null);
            choice=0;
            if(confirmation!=null)confirmation.cancel();
            locked.setChecked(false);
        }
        input.setAdapter(new ArrayAdapter<String>(this,android.R.layout.simple_spinner_dropdown_item,names));
        input.setSelection(Math.max(0,choice));
        render();
    }
    private final Runnable tick=new Runnable(){@Override public void run(){render();main.postDelayed(this,250);}};
    // Updating unchanged text repeatedly keeps accessibility services from seeing an idle window.
    private static void updateLabel(TextView view,String value){
        if(!value.contentEquals(view.getText()))view.setText(value);
    }
    private Boolean recordingStyle;
    private void render(){
        RecorderService.Session s=RecorderService.active;
        Take take=RecorderService.review;
        boolean active=s!=null,ready=take!=null&&!active;
        String label=active?(s.stop.get()!=null?"Stopping…":s.started?"●  Recording":"Starting…"):ready?"Review take":"Microphone off";
        if(!label.contentEquals(phase.getText()))phase.setText(label);
        if(recordingStyle==null||recordingStyle!=active){
            phase.setTextColor(active?RED:MINT);
            paint(start,active?RED:MINT,DARK);
            recordingStyle=active;
        }
        int secs=(active?s.samples:ready?take.count():0)/Take.RATE;
        updateLabel(duration,String.format(Locale.ROOT,"%02d:%02d",secs/60,secs%60));
        updateLabel(caption,active?s.name+"  •  "+(s.locked?"Lock screen enabled":"Foreground only"):
            saving?"Saving local copy…":!ready&&accessHint!=null?accessHint:RecorderService.status);
        settings.setVisibility(!active&&!ready&&accessHint!=null?View.VISIBLE:View.GONE);
        updateLabel(readiness,(selected()==null?"Choose a microphone before recording. ":"")+
            (headset?"Bluetooth input listed. Android must confirm the selected route during recording.":
            "No Bluetooth input reported. Connect a headset in Android settings to use it here."));
        start.setVisibility(ready?View.GONE:View.VISIBLE);
        updateLabel(start,active?"Stop recording":"Start recording");
        start.setEnabled(active||selected()!=null);
        start.setAlpha(start.isEnabled()?1f:.6f);
        updateLabel(play,player!=null?"Stop playback":"Play take");
        for(Button b:new Button[]{play,discard,export}){
            b.setVisibility(ready?View.VISIBLE:View.GONE);
            b.setEnabled(ready&&!saving&&pending==null);
        }
        input.setEnabled(!active&&!ready);locked.setEnabled(!active&&!ready);
    }
    private void openSettings(){
        if(RecorderService.active!=null||RecorderService.review!=null)return;
        Intent intent=new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
            Uri.fromParts("package",getPackageName(),null));
        try {startActivity(intent);}
        catch(ActivityNotFoundException|SecurityException error){
            Toast.makeText(this,"Android app settings unavailable",Toast.LENGTH_SHORT).show();
        }
    }
    private void refreshAccess(boolean requested){
        String prior=accessHint;
        ArrayList<String> issues=new ArrayList<>();
        if(!RecorderService.permitted(this))issues.add("Microphone access is off.");
        if((Build.VERSION.SDK_INT>=33&&checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS)!=PackageManager.PERMISSION_GRANTED)
                ||!getSystemService(NotificationManager.class).areNotificationsEnabled())
            issues.add("Notifications are off.");
        else if(!RecorderService.notifications(this,false))
            issues.add("Enable the Active microphone notification channel.");
        else if(locked.isChecked()&&!RecorderService.notifications(this,true))
            issues.add("Show the recording notification on the lock screen or turn off lock screen recording.");
        accessHint=issues.isEmpty()?null:String.join(" ",issues);
        if(accessHint==null&&(requested||prior!=null)&&RecorderService.active==null&&RecorderService.review==null)
            RecorderService.status="Ready. Tap Start recording to confirm.";
        render();
    }
    private void startOrStop(){
        if(RecorderService.active!=null){RecorderService.stopTake("Stopped");render();return;}
        refreshInputs(false);
        AudioDeviceInfo d=selected();if(d==null||RecorderService.review!=null)return;
        boolean onLock=locked.isChecked();
        ArrayList<String> permissions=new ArrayList<>();
        if(!RecorderService.permitted(this))permissions.add(Manifest.permission.RECORD_AUDIO);
        if(Build.VERSION.SDK_INT>=33&&checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS)!=PackageManager.PERMISSION_GRANTED)
            permissions.add(Manifest.permission.POST_NOTIFICATIONS);
        if(!permissions.isEmpty()){
            requestPermissions(permissions.toArray(new String[0]),ACCESS);
            return;
        }
        refreshAccess(false);
        if(accessHint!=null)return;
        String source=name(d.getType())+" "+d.getId();
        confirmation=new AlertDialog.Builder(this).setTitle("Start recording?")
            .setMessage(source+"\n\n"+(onLock?"Recording may continue while locked. Use Stop in the recording notification.":"Recording stops when you lock the screen or leave the app.")+
                "\n\nOnly record with permission. The five-minute limit applies to this take.")
            .setNegativeButton("Cancel",null).setPositiveButton("Record", (dialog,which)->{
                refreshInputs(false);
                if(selected()==null||selected().getId()!=d.getId()||selected().getType()!=d.getType()){
                    RecorderService.status="Input changed. Choose again.";return;
                }
                refreshAccess(false);
                if(accessHint!=null)return;
                RecorderService.begin(this,d.getId(),source,onLock);render();
            }).setOnDismissListener(dialog->{confirmation=null;locked.setChecked(false);}).show();
    }
    @Override public void onRequestPermissionsResult(int code,String[] permissions,int[] results){
        super.onRequestPermissionsResult(code,permissions,results);
        if(code==ACCESS)refreshAccess(true);
    }
    private void stopPlayback(){
        MediaPlayer old=player;player=null;
        if(old!=null)old.release();
    }
    private void play(){
        if(player!=null){stopPlayback();render();return;}
        Take take=RecorderService.review;if(take==null)return;
        MediaPlayer media=new MediaPlayer();player=media;
        try{
            media.setDataSource(new MediaDataSource(){
                @Override public long getSize(){return take.length();}
                @Override public int readAt(long position,byte[] data,int offset,int size){return take.read(position,data,offset,size);}
                @Override public void close(){}
            });
            media.setOnPreparedListener(m->{if(player==m)m.start();});
            media.setOnCompletionListener(m->{if(player==m)stopPlayback();});
            media.setOnErrorListener((m,what,extra)->{if(player==m)stopPlayback();RecorderService.status="Playback unavailable";return true;});
            media.prepareAsync();
        }catch(Exception error){stopPlayback();RecorderService.status="Playback unavailable";}
        render();
    }
    private void discard(){
        stopPlayback();
        Take take=RecorderService.review;
        new AlertDialog.Builder(this).setTitle("Discard this take?")
            .setMessage("Clears the in-memory audio. Any exported copies stay where you saved them.")
            .setNegativeButton("Cancel",null).setPositiveButton("Discard",(d,w)->{
                if(take!=null&&take==RecorderService.review&&!saving){
                    take.discard();RecorderService.review=null;RecorderService.status="Take discarded";render();
                }
            }).show();
    }
    private void export(){
        stopPlayback();
        Take take=RecorderService.review;if(take==null||saving)return;
        new AlertDialog.Builder(this).setTitle("Save a local WAV?")
            .setMessage(String.format(Locale.ROOT,"%.2f seconds  •  %d bytes\n\nChoose a private location on this device. Transfer the file yourself, then use Import WAV in UCLI Voice.",take.count()/(double)Take.RATE,take.length()))
            .setNegativeButton("Cancel",null).setPositiveButton("Choose file",(dialog,which)->{
                if(take!=RecorderService.review||saving)return;
                pending=take;
                Intent pick=new Intent(Intent.ACTION_CREATE_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE)
                    .setType("audio/wav").putExtra(Intent.EXTRA_LOCAL_ONLY,true)
                    .putExtra(Intent.EXTRA_TITLE,"UCLI-"+System.currentTimeMillis()+".wav");
                try{startActivityForResult(pick,EXPORT);}
                catch(ActivityNotFoundException e){pending=null;RecorderService.status="Local document picker unavailable";}
            }).show();
    }
    @Override protected void onActivityResult(int code,int result,Intent data){
        super.onActivityResult(code,result,data);
        if(code!=EXPORT)return;
        Take take=pending;pending=null;
        Uri uri=data==null?null:data.getData();
        if(result!=RESULT_OK||take==null||take!=RecorderService.review||uri==null||!"content".equals(uri.getScheme())){
            RecorderService.status="Export canceled";return;
        }
        saving=true;
        new Thread(()->{
            try(OutputStream stream=getContentResolver().openOutputStream(uri,"wt")){
                if(stream==null)throw new IOException();
                take.write(stream);
                stream.flush();
                RecorderService.status="WAV written. Check the saved file before discarding.";
            }catch(Exception error){RecorderService.status="Export failed. Check for a partial file and try again.";}
            finally{saving=false;}
        },"ucli-export").start();
    }
    @Override protected void onStart(){
        super.onStart();RecorderService.visible=true;
        audio.registerAudioDeviceCallback(changes,main);refreshInputs(false);tick.run();
    }
    @Override protected void onResume(){
        super.onResume();
        refreshAccess(false);
    }
    @Override protected void onPause(){
        if(confirmation!=null)confirmation.cancel();
        stopPlayback();
        RecorderService.Session s=RecorderService.active;
        if(s!=null&&!s.locked)RecorderService.stopTake("Recorder paused");
        super.onPause();
    }
    @Override protected void onStop(){
        RecorderService.visible=false;
        RecorderService.Session s=RecorderService.active;
        if(s!=null&&!(s.locked&&RecorderService.screenLocked(this)))RecorderService.stopTake("Recorder closed");
        audio.unregisterAudioDeviceCallback(changes);
        main.removeCallbacks(tick);
        super.onStop();
    }
}
