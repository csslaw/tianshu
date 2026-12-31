package cn.tianshu.pocket;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.SystemClock;
import org.json.JSONArray;
import org.json.JSONObject;
import java.time.Instant;
import java.time.format.DateTimeParseException;
import java.util.HashMap;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.RejectedExecutionException;

/** Permission-gated, bounded foreground observation. No transcript, project name or credential is persisted here. */
public final class WatchService extends Service {
    private static final String CHANNEL = "pocket-observer";
    private static final String ALERTS = "pocket-alerts";
    private static final String STOP = "cn.tianshu.pocket.STOP_WATCH";
    private static final int CARD = 731;
    private static final int FLAGS = PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT;
    private static final long INTERVAL = 12_000L;
    private final Handler main = new Handler(Looper.getMainLooper());
    private final ExecutorService worker = Executors.newSingleThreadExecutor();
    private final Runnable tick = this::poll;
    private NotificationManager manager;
    private Map<String,Sample> previous;
    private long lastPollStarted;
    private String environment;
    private boolean watching;
    private int failures;
    private int nextId = 4096 + (int)(SystemClock.elapsedRealtime() % 1000000000L);
    private String cardText = "";

    private static volatile boolean live;
    static boolean isActive(){return live;}
    static boolean wanted(Context context){
        return Link.prefs(context).getBoolean("watchEnabled",true);
    }
    static void setWanted(Context context,boolean enabled){
        Link.prefs(context).edit().putBoolean("watchEnabled",enabled).apply();
        if(!enabled){
            Link.prefs(context).edit().remove("eventCursor").apply();
            stopWatching(context);
        }
    }

    public static void stopWatching(Context context) {
        live=false;
        Link.prefs(context).edit().putBoolean("watch",false).apply();
        context.stopService(new Intent(context, WatchService.class));
    }

    @Override public IBinder onBind(Intent intent) { return null; }

    private boolean polling;
    private final android.net.ConnectivityManager.NetworkCallback network=new android.net.ConnectivityManager.NetworkCallback(){
        @Override public void onAvailable(android.net.Network n){
            main.post(()->{
                if(!watching)return;
                Link.networkChanged();
                failures=0;
                if(!polling){main.removeCallbacks(tick);main.postDelayed(tick,500);}
            });
        }
    };

    @Override public void onCreate() {
        super.onCreate();
        try{getSystemService(android.net.ConnectivityManager.class).registerDefaultNetworkCallback(network);}catch(RuntimeException ignored){}
        manager = getSystemService(NotificationManager.class);
        NotificationChannel card = new NotificationChannel(CHANNEL,"任务监看",NotificationManager.IMPORTANCE_LOW);
        card.setShowBadge(false);
        card.setLockscreenVisibility(Notification.VISIBILITY_PRIVATE);
        manager.createNotificationChannel(card);
        NotificationChannel alerts = new NotificationChannel(ALERTS,"任务提醒",NotificationManager.IMPORTANCE_HIGH);
        alerts.setLockscreenVisibility(Notification.VISIBILITY_PRIVATE);
        manager.createNotificationChannel(alerts);
    }

    @Override public int onStartCommand(Intent intent, int flags, int startId) {
        if(intent!=null&&STOP.equals(intent.getAction())){
            Link.prefs(this).edit().putBoolean("watchEnabled",false).remove("eventCursor").apply();
        }
        if (!wanted(this)||!Link.isPaired(this)||!alertsEnabled()) {
            finishWatch();
            return START_NOT_STICKY;
        }
        if (watching) return START_STICKY;
        try {
            cardText = "正在连接电脑";
            Notification card = card(cardText);
            if (Build.VERSION.SDK_INT >= 29) {
                startForeground(CARD,card,ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC);
            } else {
                startForeground(CARD,card);
            }
        } catch (RuntimeException denied) {
            finishWatch();
            return START_NOT_STICKY;
        }
        live=true;
        watching = true;
        previous = null;
        Link.prefs(this).edit().putBoolean("watch",true).apply();
        main.post(tick);
        return START_STICKY;
    }

    private PendingIntent open(int code, String threadId, boolean recent) {
        Intent intent = new Intent(this,MainActivity.class)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        if (recent) intent.putExtra("recentActivity",true);
        else if (threadId != null) intent.putExtra("threadId",threadId);
        return PendingIntent.getActivity(this,code,intent,FLAGS);
    }

    private Notification card(String text) {
        PendingIntent stop = PendingIntent.getService(this,1,new Intent(this,WatchService.class).setAction(STOP),FLAGS);
        Notification.Builder builder = new Notification.Builder(this,CHANNEL)
                .setSmallIcon(R.drawable.ic_stat)
                .setContentTitle("天枢 · 任务监看")
                .setContentText(text)
                .setVisibility(Notification.VISIBILITY_PRIVATE)
                .setCategory(Notification.CATEGORY_SERVICE)
                .setShowWhen(false)
                .setOngoing(true)
                .setOnlyAlertOnce(true)
                .setContentIntent(open(0,null,false))
                .addAction(new Notification.Action.Builder(android.graphics.drawable.Icon.createWithResource(
                        this, R.drawable.ic_stat),"关闭全局提醒",stop).build());
        if (Build.VERSION.SDK_INT >= 31) builder.setForegroundServiceBehavior(Notification.FOREGROUND_SERVICE_IMMEDIATE);
        return builder.build();
    }

    private void update(String text) {
        if (!text.equals(cardText)) {
            manager.notify(CARD,card(text));
            cardText = text;
        }
    }

    private void alert(String text, String threadId, boolean recent) {
        int id = nextId++;
        Notification notice = new Notification.Builder(this,ALERTS)
                .setSmallIcon(R.drawable.ic_stat)
                .setContentTitle("天枢")
                .setContentText(text)
                .setVisibility(Notification.VISIBILITY_PRIVATE)
                .setAutoCancel(true)
                .setCategory(Notification.CATEGORY_STATUS)
                .setContentIntent(open(id,threadId,recent)).build();
        manager.notify(id,notice);
    }

    private boolean alertsEnabled() {
        NotificationChannel channel = manager.getNotificationChannel(ALERTS);
        return manager.areNotificationsEnabled() && channel != null
                && channel.getImportance() != NotificationManager.IMPORTANCE_NONE;
    }

    private boolean allowed() {
        return watching && wanted(this) && Link.isPaired(this) && Link.prefs(this).getBoolean("watch",false)
                && alertsEnabled();
    }

    private void poll() {
        if (!allowed()) { finishWatch(); return; }
        try {
            if(polling)return;
            polling=true;
            worker.execute(() -> {
                long started = System.currentTimeMillis();
                try {
                    JSONObject data = Link.fetchStatus(this);
                    main.post(() -> {polling=false;receive(data,started);});
                } catch (Exception unavailable) {
                    main.post(() -> {polling=false;receive(null,started);});
                }
            });
        } catch (RejectedExecutionException stopped) {
            finishWatch();
        }
    }

    private static boolean active(String phase) {
        return "running".equals(phase) || "queued".equals(phase) || "approval".equals(phase) || "input".equals(phase);
    }

    private static final class Sample {
        final String phase, run, settled;
        final long updated;

        Sample(String phase, String run, long updated, Sample before) {
            this.phase = phase;
            this.run = run;
            this.updated = updated;
            boolean terminal = "completed".equals(phase) || "failed".equals(phase) || "stopped".equals(phase);
            settled = terminal && !run.isEmpty() ? run : before == null ? "" : before.settled;
        }

        // Tianshu v2's IdAllocator derives run:thread:<encoded id>:ordinal:N (N starts at 1).
        long ordinal() {
            int marker = run.lastIndexOf(":ordinal:");
            if (!run.startsWith("run:thread:") || marker < 0) return 0;
            try { return Long.parseLong(run.substring(marker + 9)); }
            catch (NumberFormatException ignored) { return 0; }
        }
    }

    private static long timestamp(String iso) {
        try { return Instant.parse(iso).toEpochMilli(); }
        catch (DateTimeParseException | ArithmeticException invalid) { return 0; }
    }

    private static int change(Sample before, Sample next, boolean member, long since, long received) {
        String now = next.phase;
        boolean fresh = since > 0 && next.updated > since && next.updated <= received;
        boolean newRun = before != null && !next.run.isEmpty() && !before.run.equals(next.run);
        if (before == null) {
            // Additional history may appear after startup. Only an observed first turn can
            // qualify as a new, already-finished thread. A pending prompt only needs recency.
            if (!fresh) return 0;
        } else {
            if (now.equals(before.phase) && !newRun) return 0;
            // Child activity may temporarily make a running parent look newer than its own result.
            if (!active(before.phase) && next.updated > 0 && next.updated < before.updated) return 0;
        }
        if ("approval".equals(now)) return 4;
        if ("input".equals(now)) return 3;
        if (!"failed".equals(now) && !"completed".equals(now)) return 0;
        if (before != null && !next.run.isEmpty() && next.run.equals(before.settled)) return 0;
        if (before == null || !active(before.phase)) {
            // Catch entire turns that started and ended between two polls. A title edit or
            // an unarchive on its own is insufficient evidence of new work.
            if (before == null || before.run.isEmpty()) {
                if (!fresh || next.ordinal() != 1) return 0;
            } else {
                if (!newRun) return 0;
                if (next.ordinal() > 0 && before.ordinal() > 0) {
                    if (next.ordinal() <= before.ordinal()) return 0;
                } else if (next.updated <= before.updated) return 0;
            }
        }
        if ("failed".equals(now)) return 2;
        // A member finishing is not evidence that the entire room or workflow finished.
        return !member && "completed".equals(now) ? 1 : 0;
    }

    private void receive(JSONObject data, long started) {
        if (!watching) return;
        if (!allowed()) { finishWatch(); return; }
        JSONArray rows = data == null ? null : data.optJSONArray("threads");
        try {
            if (rows == null) {
                failures = Math.min(4,failures+1);
                update("连接中断，正在重试");
                main.postDelayed(tick,Math.min(30000L,4000L << (failures-1)));
                return;
            }
            failures = 0;
            String current = data.optString("environmentId","");
            boolean baseline = previous == null || !current.equals(environment);
            long received = System.currentTimeMillis();
            Map<String,Sample> next = new HashMap<>();
            int priority = 0, changes = 0;
            String target = null;
            boolean memberFailed = false,roomFinished=false;
            // Persist only a timestamp. Desktop events can cover a restart or a mobile network gap.
            long since=Link.prefs(this).getLong("eventCursor",-1),cursor=Math.max(0,since);
            JSONArray events=data.optJSONArray("events");
            Map<String,String> recent=new HashMap<>();
            if(events!=null)for(int i=0;i<events.length();i++){
                JSONObject e=events.optJSONObject(i);
                if(e==null)continue;
                long at=e.optLong("at",0);
                cursor=Math.max(cursor,at);
                if(since>=0&&at>since)recent.putIfAbsent(e.optString("threadId",""),e.optString("phase",""));
            }
            for (int i=0; i<rows.length(); i++) {
                JSONObject row = rows.optJSONObject(i);
                if (row == null) continue;
                String id = row.optString("id","");
                String phase = row.optString("phase","");
                if (id.isEmpty() || phase.isEmpty() || next.containsKey(id)) continue;
                Sample before = baseline ? null : previous.get(id);
                Sample sample = new Sample(phase,row.optString("runId",""),
                        timestamp(row.optString("updatedAt","")),before);
                next.put(id,sample);
                boolean room="room".equals(row.optString("groupKind",""))&&!row.optString("roomId","").isEmpty();
                boolean member = !room&&(!row.optString("groupKind","").isEmpty()
                        || !row.optString("parentId","").isEmpty()
                        || id.startsWith("thread:room:") || id.startsWith("thread:wf:") || id.startsWith("thread:swarm:"));
                int kind=baseline?0:change(before,sample,member,lastPollStarted,received);
                if(kind==0&&phase.equals(recent.get(id))){
                    if("approval".equals(phase))kind=4;
                    else if("input".equals(phase))kind=3;
                    else if("failed".equals(phase))kind=2;
                    else if("completed".equals(phase)&&!member)kind=1;
                }
                if (kind == 0) continue;
                changes++;
                if (kind > priority) {
                    priority = kind;
                    target = id;
                    memberFailed = member && kind == 2;
                    roomFinished = room && kind == 1;
                }
            }
            environment = current;
            lastPollStarted = started;
            previous = next;
            if (target != null) {
                String text;
                if (changes > 1) text = priority >= 3 ? "多项任务有更新，等待你处理" : "多项任务有更新";
                else if (priority == 4) text = "有一项任务等你审批";
                else if (priority == 3) text = "一项任务需要你答复";
                else if (priority == 2) text = memberFailed ? "协作中有成员执行失败" : "一项任务执行失败";
                else text = roomFinished?"协作室已完成本轮工作":"有一项任务已完成本轮工作";
                alert(text,target,changes>1);
            }
            if(events!=null&&cursor!=since)Link.prefs(this).edit().putLong("eventCursor",cursor).apply();
            update("已关注所有对话和协作室");
            main.postDelayed(tick,INTERVAL);
        } catch (SecurityException denied) {
            finishWatch();
        }
    }

    private void finishWatch() {
        live=false;
        watching = false;
        main.removeCallbacksAndMessages(null);
        Link.prefs(this).edit().putBoolean("watch",false).apply();
        stopForeground(STOP_FOREGROUND_REMOVE);
        stopSelf();
    }

    @Override public void onTimeout(int startId, int type) {
        finishWatch();
        try {
            if (alertsEnabled()) alert("系统暂时停止后台监看，请打开天枢随行恢复提醒",null,false);
        } catch (SecurityException ignored) {}
    }

    @Override public void onDestroy() {
        try{getSystemService(android.net.ConnectivityManager.class).unregisterNetworkCallback(network);}catch(RuntimeException ignored){}
        live=false;
        watching = false;
        main.removeCallbacksAndMessages(null);
        worker.shutdownNow();
        Link.prefs(this).edit().putBoolean("watch",false).apply();
        super.onDestroy();
    }
}
