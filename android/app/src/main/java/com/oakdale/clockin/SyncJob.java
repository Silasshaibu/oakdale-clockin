package com.oakdale.clockin;
import android.app.job.*;
import android.content.*;
public class SyncJob extends JobService {
    static void schedule(Context c){JobScheduler jobs=(JobScheduler)c.getSystemService(JOB_SCHEDULER_SERVICE);
        if(jobs.getPendingJob(851)==null)jobs.schedule(new JobInfo.Builder(851,new ComponentName(c,SyncJob.class)).setPersisted(true).setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY).setPeriodic(15*60*1000L).build());}
    public boolean onStartJob(JobParameters job){new Thread(()->{boolean retry=false;try{Phone p=new Phone(this);try{if(p.vault.get("device").has("token"))p.sync();}finally{p.vault.close();}}catch(Exception e){retry=true;}jobFinished(job,retry);}).start();return true;}
    public boolean onStopJob(JobParameters job){return true;}
}
