package com.oakdale.clockin;

import android.content.*;
import android.os.*;
import android.provider.Settings;
import android.util.Base64;
import android.location.Location;
import org.json.*;
import org.bouncycastle.crypto.params.Ed25519PublicKeyParameters;
import org.bouncycastle.crypto.signers.Ed25519Signer;
import java.util.*;
import java.io.*;
import java.net.*;
import java.nio.charset.StandardCharsets;
import java.security.*;
import javax.crypto.*;
import javax.crypto.spec.SecretKeySpec;

final class Phone {
    static final int VERSION=10000;
    static final Object SYNC=new Object();
    static final String ROOT="https://oakdale-clockin.vercel.app/api/v1/";
    final Vault vault;
    final Context context;
    Phone(Context c)throws Exception{context=c.getApplicationContext();vault=new Vault(context);}
    static JSONObject obj(Object... fields)throws JSONException{
        JSONObject j=new JSONObject(); for(int i=0;i<fields.length;i+=2)j.put((String)fields[i],fields[i+1]);return j;
    }
    static byte[] utf(String s){return s.getBytes(StandardCharsets.UTF_8);}
    static String hex(byte[] b){char[] out=new char[b.length*2],digits="0123456789abcdef".toCharArray();for(int i=0;i<b.length;i++){out[i*2]=digits[(b[i]&255)>>4];out[i*2+1]=digits[b[i]&15];}return new String(out);}
    static byte[] unhex(String s){if(!s.matches("(?:[0-9a-fA-F]{2})+"))throw new IllegalArgumentException("Key unavailable");byte[] b=new byte[s.length()/2];for(int i=0;i<b.length;i++)b[i]=(byte)Integer.parseInt(s.substring(2*i,2*i+2),16);return b;}
    static Mac mac(String key)throws Exception{Mac m=Mac.getInstance("HmacSHA256");m.init(new SecretKeySpec(unhex(key),"HmacSHA256"));return m;}
    static boolean pin(String input,String salt,String hash)throws Exception{
        if(!input.matches("[0-9]{4,6}")||salt.isEmpty()||hash.isEmpty())return false;
        Mac m=mac(salt);byte[] v=m.doFinal(utf(input));for(int i=0;i<4000;i++)v=m.doFinal(v);
        return MessageDigest.isEqual(v,unhex(hash));
    }
    boolean unlock(String key,String input,String salt,String hash)throws Exception{
        JSONObject state=vault.get("lock:"+key);
        if(state.optLong("until")>System.currentTimeMillis())throw new IOException("Too many attempts. Try again in five minutes.");
        if(pin(input,salt,hash)){vault.remove("lock:"+key);return true;}
        int tries=state.optInt("tries")+1;
        vault.put("lock:"+key,obj("tries",tries%5,"until",tries%5==0?System.currentTimeMillis()+300000:0));
        return false;
    }
    static JSONObject request(String path,String token,byte[] body,String type)throws Exception{
        HttpURLConnection conn=(HttpURLConnection)new URL(ROOT+path).openConnection();
        try{
            conn.setInstanceFollowRedirects(false);conn.setConnectTimeout(15000);conn.setReadTimeout(30000);
            conn.setRequestProperty("X-App-Version-Code",String.valueOf(VERSION));
            if(!token.isEmpty())conn.setRequestProperty("Authorization","Bearer "+token);
            if(body!=null){conn.setRequestMethod("POST");conn.setDoOutput(true);conn.setRequestProperty("Content-Type",type);
                conn.setFixedLengthStreamingMode(body.length);try(OutputStream out=conn.getOutputStream()){out.write(body);}}
            int code=conn.getResponseCode();
            if(code!=200)throw new IOException("Office returned HTTP "+code+(code==401?". Check enrolment with the office.":""));
            try(BufferedReader reader=new BufferedReader(new InputStreamReader(conn.getInputStream(),StandardCharsets.UTF_8))){
                StringBuilder text=new StringBuilder();String line;while((line=reader.readLine())!=null)text.append(line);return new JSONObject(text.toString());}
        }finally{conn.disconnect();}
    }
    int boot(){return Settings.Global.getInt(context.getContentResolver(),"boot_count",-1);}
    void enrol(JSONObject credentials)throws Exception{
        String id=UUID.randomUUID().toString();
        credentials.put("device_uuid",id).put("model",Build.MANUFACTURER+" "+Build.MODEL).put("version","1.0.0");
        JSONObject device=request("devices/enrol","",utf(credentials.toString()),"application/json");device.put("uuid",id);
        vault.put("device",device);sync();
    }
    static long time(String iso)throws Exception{
        java.util.regex.Matcher m=java.util.regex.Pattern.compile("^(.*?)(?:\\.(\\d+))?(Z|[+-]\\d{2}:\\d{2})$").matcher(iso);
        if(!m.matches())throw new IOException("Office returned an invalid timestamp.");
        String fraction=((m.group(2)==null?"":m.group(2))+"000").substring(0,3);
        java.text.SimpleDateFormat parser=new java.text.SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSSXXX",Locale.US);
        parser.setLenient(false);
        return parser.parse(m.group(1)+"."+fraction+m.group(3)).getTime();
    }
    void sync()throws Exception{synchronized(SYNC){
        JSONObject device=vault.get("device");String token=device.getString("token");
        JSONObject cache=request("sync/bootstrap",token,null,null);
        cache.put("anchor",time(cache.getString("server_time"))).put("elapsed",SystemClock.elapsedRealtime()).put("boot",boot());vault.put("cache",cache);
        for(String key:vault.ids("pending:")){
            JSONObject item=vault.get(key),r=item.getJSONObject("record");String id=r.getString("client_uuid");
            JSONObject result=request("sync/records",token,utf(obj("records",new JSONArray().put(r),"pending_count",vault.ids("pending:").size()).toString()),"application/json");
            if(!result.getJSONArray("accepted").toString().contains(id))throw new IOException("Office rejected a saved record: "+result.optString("rejected"));
            if(result.getJSONArray("needs_photo").length()>0)request("sync/records/"+id+"/selfie",token,Base64.decode(item.getString("photo"),Base64.DEFAULT),"image/jpeg");
            vault.put("history:"+id,obj("staff",r.getLong("staff_id"),"event",r.getString("event_type"),"time",r.getLong("device_wall_time")));
            vault.remove(key);
        }
        BatteryManager battery=(BatteryManager)context.getSystemService(Context.BATTERY_SERVICE);
        request("devices/heartbeat",token,utf(obj("pending_count",vault.ids("pending:").size(),"battery",Math.max(0,Math.min(100,battery.getIntProperty(BatteryManager.BATTERY_PROPERTY_CAPACITY))),"app_version","1.0.0").toString()),"application/json");
    }}
    long gate(String text,JSONObject cache)throws Exception{
        String[] parts=text.split("\\.");if(parts.length!=3||!parts[0].equals("SCQ1"))throw new IOException("Scan the Oakdale gate poster.");
        byte[] bytes=Base64.decode(parts[1],Base64.URL_SAFE),sig=Base64.decode(parts[2],Base64.URL_SAFE);
        Ed25519Signer verifier=new Ed25519Signer();verifier.init(false,new Ed25519PublicKeyParameters(unhex(cache.getString("qr_public_key")),0));verifier.update(bytes,0,bytes.length);
        if(!verifier.verifySignature(sig))throw new IOException("Gate signature is invalid.");
        JSONObject qr=new JSONObject(new String(bytes,StandardCharsets.UTF_8));
        if(qr.getInt("v")!=1||qr.getLong("school_id")!=cache.getJSONObject("config").getLong("school_id"))throw new IOException("Wrong school or QR version.");
        long id=qr.getLong("qr_id");JSONArray revoked=cache.getJSONArray("revoked_qr_ids");for(int i=0;i<revoked.length();i++)if(revoked.getLong(i)==id)throw new IOException("This poster was revoked.");return id;
    }
    void save(JSONObject staff,String event,long gate,byte[] photo,Location location)throws Exception{
        JSONObject device=vault.get("device"),cache=vault.get("cache");long now=System.currentTimeMillis(),elapsed=SystemClock.elapsedRealtime();
        String id=UUID.randomUUID().toString(),digest=hex(MessageDigest.getInstance("SHA-256").digest(photo));
        JSONObject r=obj("client_uuid",id,"school_id",cache.getJSONObject("config").getLong("school_id"),"staff_id",staff.getLong("id"),"device_uuid",device.getString("uuid"),"event_type",event,"device_wall_time",now,"elapsed_realtime_ms",elapsed,"boot_count",boot(),"sync_anchor_server_time",cache.getLong("anchor"),"sync_anchor_elapsed_ms",cache.getLong("elapsed"),"sync_anchor_boot_count",cache.getInt("boot"),"is_mock_location",location!=null&&location.isFromMockProvider(),"selfie_sha256",digest,"qr_payload_id",gate,"created_offline_at",now);
        if(location!=null){r.put("lat",location.getLatitude()).put("lng",location.getLongitude()).put("accuracy_m",location.getAccuracy());if("gps".equals(location.getProvider()))r.put("gnss_time",location.getTime());}
        List<String> fields=new ArrayList<>();
        for(String k:"client_uuid school_id staff_id device_uuid event_type device_wall_time gnss_time elapsed_realtime_ms boot_count sync_anchor_server_time sync_anchor_elapsed_ms sync_anchor_boot_count lat lng accuracy_m is_mock_location selfie_sha256 qr_payload_id created_offline_at".split(" ")){
            if(!r.has(k))fields.add("-");else if(k.equals("lng")||k.equals("lat"))fields.add(String.format(Locale.US,"%.6f",r.getDouble(k)));else if(k.equals("accuracy_m"))fields.add(String.format(Locale.US,"%.1f",r.getDouble(k)));else fields.add(r.getString(k));
        }
        r.put("hmac",hex(mac(device.getString("hmac_secret")).doFinal(utf(android.text.TextUtils.join("|",fields)))));
        vault.put("pending:"+id,obj("record",r,"photo",Base64.encodeToString(photo,Base64.NO_WRAP)));
    }
}
