package com.oakdale.clockin;

import android.app.Activity;
import android.content.Intent;
import android.os.Bundle;
import android.view.*;
import android.widget.*;
import android.hardware.Camera;
import android.graphics.*;
import com.google.zxing.*;
import com.google.zxing.common.HybridBinarizer;
import com.google.zxing.qrcode.QRCodeReader;
import java.io.ByteArrayOutputStream;
import java.util.List;

@SuppressWarnings("deprecation")
public class CaptureActivity extends Activity implements SurfaceHolder.Callback {
    Camera camera; boolean selfie,finished; int orientation; Button capture; SurfaceView preview;
    public void onCreate(Bundle state){super.onCreate(state);selfie=getIntent().getBooleanExtra("selfie",false);
        LinearLayout column=new LinearLayout(this);column.setOrientation(1);column.setFitsSystemWindows(true);
        TextView title=new TextView(this);title.setText(selfie?"Take a live selfie":"Scan the gate QR poster");title.setPadding(24,24,24,24);title.setTextSize(22);column.addView(title);
        preview=new SurfaceView(this);column.addView(preview,new LinearLayout.LayoutParams(-1,0,1));preview.getHolder().addCallback(this);
        if(selfie){capture=new Button(this);capture.setText("Capture attendance photo");capture.setEnabled(false);column.addView(capture);capture.setOnClickListener(v->{if(camera==null)return;capture.setEnabled(false);try{camera.takePicture(null,null,(data,c)->photo(data));}catch(RuntimeException e){fail("Camera capture failed.");}});}
        setContentView(column);
    }
    void fail(String text){if(finished)return;finished=true;Toast.makeText(this,text,Toast.LENGTH_LONG).show();finish();}
    public void surfaceCreated(SurfaceHolder holder){
        try{Camera.CameraInfo info=new Camera.CameraInfo();int selected=-1;
            for(int i=0;i<Camera.getNumberOfCameras();i++){Camera.getCameraInfo(i,info);if(info.facing==(selfie?Camera.CameraInfo.CAMERA_FACING_FRONT:Camera.CameraInfo.CAMERA_FACING_BACK)){selected=i;break;}}
            if(selected<0){fail("Required camera unavailable.");return;}
            orientation=info.orientation;camera=Camera.open(selected);Camera.Parameters params=camera.getParameters();
            List<String> focus=params.getSupportedFocusModes();if(focus!=null&&focus.contains(Camera.Parameters.FOCUS_MODE_CONTINUOUS_PICTURE))params.setFocusMode(Camera.Parameters.FOCUS_MODE_CONTINUOUS_PICTURE);
            Camera.Size chosen=null;for(Camera.Size s:params.getSupportedPictureSizes())if(s.width>=640&&(chosen==null||s.width<chosen.width))chosen=s;
            if(chosen!=null)params.setPictureSize(chosen.width,chosen.height);camera.setParameters(params);
            camera.setDisplayOrientation(selfie?(360-orientation)%360:orientation);camera.setPreviewDisplay(holder);
            if(!selfie)camera.setPreviewCallback((bytes,c)->scan(bytes,c.getParameters().getPreviewSize()));
            camera.startPreview();if(selfie)capture.setEnabled(true);
        }catch(Exception e){fail("Camera could not start. Check camera permission.");}
    }
    void scan(byte[] bytes,Camera.Size s){if(finished||bytes==null)return;
        try{PlanarYUVLuminanceSource source=new PlanarYUVLuminanceSource(bytes,s.width,s.height,0,0,s.width,s.height,false);
            String code=new QRCodeReader().decode(new BinaryBitmap(new HybridBinarizer(source))).getText();
            finished=true;setResult(RESULT_OK,new Intent().putExtra("code",code));finish();
        }catch(ReaderException ignored){}}
    void photo(byte[] bytes){try{
        Bitmap original=BitmapFactory.decodeByteArray(bytes,0,bytes.length);float scale=640f/Math.max(original.getWidth(),original.getHeight());
        Matrix transform=new Matrix();transform.postScale(scale,scale);transform.postRotate(orientation);
        Bitmap rotated=Bitmap.createBitmap(original,0,0,original.getWidth(),original.getHeight(),transform,true);
        Bitmap image=rotated.copy(Bitmap.Config.ARGB_8888,true);Canvas canvas=new Canvas(image);Paint ink=new Paint(Paint.ANTI_ALIAS_FLAG);
        ink.setColor(0xb0000000);canvas.drawRect(0,image.getHeight()-54,image.getWidth(),image.getHeight(),ink);
        ink.setColor(0xffffffff);ink.setTextSize(16);canvas.drawText(getIntent().getStringExtra("overlay"),10,image.getHeight()-31,ink);canvas.drawText(new java.util.Date().toString(),10,image.getHeight()-9,ink);
        ByteArrayOutputStream jpeg=new ByteArrayOutputStream();image.compress(Bitmap.CompressFormat.JPEG,70,jpeg);
        setResult(RESULT_OK,new Intent().putExtra("photo",jpeg.toByteArray()));finished=true;finish();
        }catch(Exception e){fail("Photo could not be processed. Please retry.");}}
    public void surfaceChanged(SurfaceHolder h,int f,int w,int t){}
    public void surfaceDestroyed(SurfaceHolder h){if(camera!=null){camera.setPreviewCallback(null);camera.release();camera=null;}}
}
