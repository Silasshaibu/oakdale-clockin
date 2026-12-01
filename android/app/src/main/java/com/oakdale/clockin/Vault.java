package com.oakdale.clockin;

import android.content.*;
import android.database.Cursor;
import android.database.sqlite.*;
import android.security.keystore.*;
import java.security.*;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import javax.crypto.*;
import javax.crypto.spec.GCMParameterSpec;
import org.json.*;

// Each entry is atomically committed. The non-exportable device key protects both cache and outbox.
final class Vault extends SQLiteOpenHelper {
    private final SecretKey key;
    Vault(Context context) throws Exception {
        super(context,"oakdale.db",null,1);
        synchronized(Vault.class) {
            KeyStore store=KeyStore.getInstance("AndroidKeyStore");
            store.load(null);
            if(!store.containsAlias("OakdaleVault")) {
                KeyGenerator generator=KeyGenerator.getInstance("AES","AndroidKeyStore");
                generator.init(new KeyGenParameterSpec.Builder("OakdaleVault",3)
                    .setBlockModes("GCM").setEncryptionPaddings("NoPadding").build());
                generator.generateKey();
            }
            key=(SecretKey)store.getKey("OakdaleVault",null);
        }
    }
    public void onCreate(SQLiteDatabase db){db.execSQL("CREATE TABLE entries(id TEXT PRIMARY KEY, box BLOB NOT NULL)");}
    public void onUpgrade(SQLiteDatabase db,int a,int b){throw new IllegalStateException("Unsupported database version");}
    void put(String id,JSONObject value) throws Exception {
        Cipher c=Cipher.getInstance("AES/GCM/NoPadding");
        c.init(Cipher.ENCRYPT_MODE,key);
        c.updateAAD(id.getBytes(StandardCharsets.UTF_8));
        byte[] cipher=c.doFinal(value.toString().getBytes(StandardCharsets.UTF_8)), iv=c.getIV();
        byte[] box=Arrays.copyOf(iv,iv.length+cipher.length);
        System.arraycopy(cipher,0,box,iv.length,cipher.length);
        ContentValues fields=new ContentValues(); fields.put("id",id);fields.put("box",box);
        if(getWritableDatabase().replaceOrThrow("entries",null,fields)<0)throw new IllegalStateException("Save failed");
    }
    JSONObject get(String id) throws Exception {
        try(Cursor rows=getReadableDatabase().rawQuery("SELECT box FROM entries WHERE id=?",new String[]{id})){
            if(!rows.moveToFirst())return new JSONObject();
            byte[] box=rows.getBlob(0);
            Cipher c=Cipher.getInstance("AES/GCM/NoPadding");
            c.init(Cipher.DECRYPT_MODE,key,new GCMParameterSpec(128,box,0,12));
            c.updateAAD(id.getBytes(StandardCharsets.UTF_8));
            return new JSONObject(new String(c.doFinal(box,12,box.length-12),StandardCharsets.UTF_8));
        }
    }
    java.util.List<String> ids(String prefix){
        java.util.List<String> list=new java.util.ArrayList<>();
        try(Cursor rows=getReadableDatabase().rawQuery("SELECT id FROM entries WHERE id LIKE ? ORDER BY rowid",new String[]{prefix+"%"})){
            while(rows.moveToNext())list.add(rows.getString(0));
        }
        return list;
    }
    void remove(String id){getWritableDatabase().delete("entries","id=?",new String[]{id});}
}
