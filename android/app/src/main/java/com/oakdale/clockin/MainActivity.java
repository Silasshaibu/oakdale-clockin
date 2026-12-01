package com.oakdale.clockin;

import android.Manifest;
import android.app.*;
import android.content.*;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.location.*;
import android.net.Uri;
import android.os.*;
import android.view.*;
import android.widget.*;
import org.json.*;
import java.util.*;
import java.util.concurrent.Executors;
import java.util.concurrent.ExecutorService;

public class MainActivity extends Activity {
    Phone phone; LinearLayout panel; String event;long gate;JSONObject staff;
    final ExecutorService worker=Executors.newSingleThreadExecutor();
    Location fix;final LocationListener listener=new LocationListener(){
        public void onLocationChanged(Location l){fix=l;}
        public void onProviderEnabled(String s){} public void onProviderDisabled(String s){} public void onStatusChanged(String s,int i,Bundle b){}
    };
    interface Action {void run()throws Exception;}
    public void onCreate(Bundle state){super.onCreate(state);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
        try{phone=new Phone(this);if(state!=null){event=state.getString("event");gate=state.getLong("gate");if(state.containsKey("staff"))staff=new JSONObject(state.getString("staff"));}
            SyncJob.schedule(this);home();}catch(Exception e){error(e);}}
    public void onSaveInstanceState(Bundle b){super.onSaveInstanceState(b);b.putString("event",event);b.putLong("gate",gate);if(staff!=null)b.putString("staff",staff.toString());}
    void error(Exception e){new AlertDialog.Builder(this).setTitle("Oakdale Clock-In").setMessage(e.getMessage()==null?"Please retry.":e.getMessage()).setPositiveButton("OK",null).show();}
    void guard(Action a){try{a.run();}catch(Exception e){error(e);}}
    int dp(int x){return Math.round(getResources().getDisplayMetrics().density*x);}
    void page(String title){ScrollView scroll=new ScrollView(this);scroll.setFitsSystemWindows(true);scroll.setBackgroundColor(0xfff4f7f2);
        panel=new LinearLayout(this);panel.setOrientation(1);int pad=dp(22);panel.setPadding(pad,pad,pad,pad);scroll.addView(panel);setContentView(scroll);
        label("OAKDALE  /  SCHOOL GATE",13);label(title,30);}
    void label(String s,int size){TextView t=new TextView(this);t.setText(s);t.setTextSize(size);t.setTextColor(0xff193b30);t.setPadding(0,dp(5),0,dp(9));panel.addView(t);}
    Button button(String s,Action a){Button b=new Button(this);b.setAllCaps(false);b.setText(s);panel.addView(b);b.setOnClickListener(v->guard(a));return b;}
    EditText input(String hint,int type){EditText e=new EditText(this);e.setHint(hint);e.setSingleLine();e.setInputType(type);panel.addView(e);return e;}
    void runTask(String title,Action a){page(title);panel.addView(new ProgressBar(this));worker.execute(()->{Exception failure=null;try{a.run();}catch(Exception e){failure=e;}final Exception problem=failure;
        runOnUiThread(()->{if(isFinishing()||isDestroyed())return;guard(this::home);if(problem!=null)error(problem);});});}
    void home()throws Exception{
        if(!phone.vault.get("device").has("token")){setup(false);return;}
        JSONObject cache=phone.vault.get("cache");page("Staff attendance");
        label(cache.optJSONObject("config")==null?"Sync to download school records.":cache.getJSONObject("config").getString("name"),18);
        label(phone.vault.ids("pending:").size()+" pending upload",17);
        if(cache.has("anchor"))label("Last sync · "+new Date(cache.getLong("anchor")),14);
        JSONObject policy=cache.optJSONObject("update_policy");boolean blocked=false;
        if(policy!=null&&policy.optInt("latest")>Phone.VERSION){
            label("A phone update is available.",17);String url=policy.optString("apk_url");
            if(url.startsWith("https://github.com/Silasshaibu/oakdale-clockin/releases/download/"))button("Download signed update",()->startActivity(new Intent(Intent.ACTION_VIEW,Uri.parse(url))));
            long trusted=cache.optInt("boot")==phone.boot()?cache.optLong("anchor")+SystemClock.elapsedRealtime()-cache.optLong("elapsed"):System.currentTimeMillis();
            blocked=policy.optInt("min")>Phone.VERSION&&!policy.isNull("grace_until")&&trusted>=Phone.time(policy.getString("grace_until"));}
        if(blocked)label("Update required before taking new attendance. Saved records can still sync.",16);
        else if(cache.has("staff")){button("Clock in",()->startClock("IN"));button("Clock out",()->startClock("OUT"));button("My records",()->pick(true));}
        button("Sync now",()->runTask("Syncing records",phone::sync));
        button("Phone settings",()->settings(cache));
    }
    void settings(JSONObject cache)throws Exception{
        JSONObject c=cache.getJSONObject("config");if(c.optString("device_admin_pin_hash").isEmpty())throw new Exception("Ask the office to set a phone settings PIN.");
        page("Phone settings");EditText p=input("Settings PIN",18);button("Unlock settings",()->{
            if(!phone.unlock("settings",p.getText().toString(),c.getString("device_admin_pin_salt"),c.getString("device_admin_pin_hash")))throw new Exception("Incorrect PIN.");
            page("Enrolled phone");label(android.os.Build.MODEL+" · Oakdale 1.0.0",18);label("Device ID · "+phone.vault.get("device").getString("uuid"),14);button("Back",this::home);
        });button("Back",this::home);
    }
    void setup(boolean login){page("Enrol this phone");label("Connect to the internet for setup. Attendance is saved on this phone when offline.",17);
        EditText id=input(login?"Office email address":"One-time enrolment code",login?33:1);EditText pw=login?input("Office password",129):null;
        button("Enrol phone",()->{JSONObject credentials=login?Phone.obj("email",id.getText().toString().trim(),"password",pw.getText().toString()):Phone.obj("code",id.getText().toString().trim());runTask("Enrolling phone",()->phone.enrol(credentials));});
        button(login?"Use an enrolment code":"Use office sign-in",()->setup(!login));}
    void startClock(String type)throws Exception{
        JSONObject cache=phone.vault.get("cache");if(cache.isNull("qr_public_key"))throw new Exception("Ask the office to issue a gate poster, then sync this phone.");
        event=type;if(checkSelfPermission(Manifest.permission.CAMERA)!=PackageManager.PERMISSION_GRANTED||checkSelfPermission(Manifest.permission.ACCESS_COARSE_LOCATION)!=PackageManager.PERMISSION_GRANTED){
            requestPermissions(new String[]{Manifest.permission.CAMERA,Manifest.permission.ACCESS_COARSE_LOCATION,Manifest.permission.ACCESS_FINE_LOCATION},9);return;}scan();}
    public void onRequestPermissionsResult(int r,String[] names,int[] grants){super.onRequestPermissionsResult(r,names,grants);if(r==9){if(checkSelfPermission(Manifest.permission.CAMERA)!=PackageManager.PERMISSION_GRANTED){error(new Exception("Camera access is required for the gate QR and live selfie."));return;}scan();}}
    @SuppressWarnings("MissingPermission") void scan(){
        LocationManager lm=(LocationManager)getSystemService(LOCATION_SERVICE);fix=null;
        for(String source:new String[]{"network","gps"})try{lm.requestLocationUpdates(source,1000,0,listener);}catch(Exception ignored){}
        startActivityForResult(new Intent(this,CaptureActivity.class),1);}
    void stopLocation(){try{((LocationManager)getSystemService(LOCATION_SERVICE)).removeUpdates(listener);}catch(Exception ignored){}}
    void pick(boolean history)throws Exception{page(history?"My records":"Choose your name");JSONArray roster=phone.vault.get("cache").getJSONArray("staff");int count=0;
        for(int i=0;i<roster.length();i++){JSONObject person=roster.getJSONObject(i);if(person.optBoolean("active")){count++;button(person.getString("name")+" · "+person.getString("staff_code"),()->pin(person,history));}}
        if(count==0)label("No active staff. Ask the office to add staff, then sync.",16);
        button("Back",()->{stopLocation();home();});}
    void pin(JSONObject person,boolean history)throws Exception{
        page(person.getString("name"));EditText p=input("Staff PIN",18);
        button("Continue",()->{if(!phone.unlock("staff:"+person.getLong("id"),p.getText().toString(),person.getString("pin_salt"),person.getString("pin_hash")))throw new Exception("Incorrect PIN.");
            staff=person;if(history){records();return;}
            startActivityForResult(new Intent(this,CaptureActivity.class).putExtra("selfie",true).putExtra("overlay",person.getString("staff_code")+"  "+event),2);});
        button("Back",()->pick(history));}
    void records()throws Exception{page("My attendance");int count=0;long myId=staff.getLong("id");
        for(String prefix:new String[]{"pending:","history:"})for(String key:phone.vault.ids(prefix)){
            JSONObject row=phone.vault.get(key);boolean pending=prefix.equals("pending:");if(pending)row=row.getJSONObject("record");
            if(row.getLong(pending?"staff_id":"staff")!=myId)continue;count++;
            label(row.getString(pending?"event_type":"event")+" · "+new Date(row.getLong(pending?"device_wall_time":"time"))+(pending?" · Pending":" · Uploaded"),16);}
        if(count==0)label("No attendance saved on this phone.",16);button("Back",this::home);}
    public void onActivityResult(int request,int result,Intent data){super.onActivityResult(request,result,data);
        if(result!=RESULT_OK||data==null){stopLocation();guard(this::home);return;}
        guard(()->{if(request==1){gate=phone.gate(data.getStringExtra("code"),phone.vault.get("cache"));pick(false);}
            if(request==2){Location l=fix;stopLocation();if(l!=null&&SystemClock.elapsedRealtimeNanos()-l.getElapsedRealtimeNanos()>120000000000L)l=null;
                phone.save(staff,event,gate,data.getByteArrayExtra("photo"),l);
                page("Attendance saved");label(staff.getString("name")+" · "+event,20);button("Done",this::home);
                LinearLayout saved=panel;panel.postDelayed(()->{if(panel==saved&&!isDestroyed())guard(this::home);},10000);
                worker.execute(()->{try{phone.sync();}catch(Exception ignored){/* Durable outbox is retried by SyncJob. */}});}
        });}
    public void onBackPressed(){stopLocation();guard(this::home);}
    public void onDestroy(){stopLocation();worker.shutdown();super.onDestroy();}
}
