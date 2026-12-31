package cn.tianshu.pocket;

import android.Manifest;
import android.app.Activity;
import android.app.AlertDialog;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.graphics.Insets;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.provider.Settings;
import android.text.InputFilter;
import android.text.InputType;
import android.text.TextUtils;
import android.view.Gravity;
import android.view.View;
import android.view.WindowInsets;
import android.view.WindowManager;
import android.view.inputmethod.EditorInfo;
import android.view.inputmethod.InputMethodManager;
import android.webkit.CookieManager;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebStorage;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.EditText;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.ProgressBar;
import android.widget.ScrollView;
import android.widget.TextView;
import android.widget.Toast;
import java.io.ByteArrayInputStream;
import java.io.File;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/** Native pairing and navigation shell. No native objects are exposed to web documents. */
public final class MainActivity extends Activity {
    private static final int INK=0xff19253a, MUTED=0xff596b85, BG=0xfff4f6f9, PAPER=0xffffffff;
    private static final int BLUE=0xff2856ac, RULE=0xffdce3ed, GREEN=0xff057760;
    private static final int FILL=-1, WRAP=-2, ASK_ALERTS=17;
    private Pipe pipe;
    private static final ExecutorService worker=Executors.newSingleThreadExecutor();
    private LinearLayout root;
    private String origin, pending;
    private boolean busy, closed;
    private WebView web,desk,full;
    private ProgressBar progress;
    private int navigation,fullFloor;
    private String failedDesk,failedFull;
    private WebView retriedView;
    private String retriedUrl;
    private int retriedNavigation;
    private boolean resumed,probeAgain,resetRoute;
    private boolean reconnecting;
    private int missed;
    private long lastCrash;
    private final Runnable retryConnect=()->{
        if(!closed&&resumed&&!busy&&web==null&&reconnecting){
            if(Link.isPaired(this))connect(null,null,null,null);
            else{reconnecting=false;pairPage("电脑授权已结束，请重新扫码。");}
        }
    };
    private final Runnable repeatProbe=()->probe(web,true);
    private final Runnable warm=()->{
        if(!closed&&resumed&&desk!=null&&web==desk&&full==null&&Link.isPaired(this)&&desk.getUrl()!=null&&"/pocket/".equals(Uri.parse(desk.getUrl()).getPath())){
            full=createView();full.loadUrl(origin+"/rooms/");
        }
    };
    private TextView alerts,warning,updateBanner,route,up,home,brandTitle;
    private boolean pendingActivity,downloadingUpdate,pendingInstallPermission;
    private ConnectivityManager.NetworkCallback networks;
    private final SharedPreferences.OnSharedPreferenceChangeListener watchChange=(prefs,key)->{
        if ("watch".equals(key)||"watchEnabled".equals(key)) updateWatch();
        if (web!=null&&!Link.isPaired(this))lostSession();
    };

    private final Runnable recheck=new Runnable(){
        @Override public void run(){
            if(closed||web==null)return;
            if(!Link.isPaired(MainActivity.this)){lostSession();return;}
            probe(web,false);root.postDelayed(this,20000);
        }
    };
    private void lostSession(){
        if(closed||web==null)return;
        web.clearCache(true);dropWeb();pending=null;pendingActivity=false;origin=null;
        WatchService.stopWatching(this);
        Link.forget(this);
        ApkProvider.updateFile(this).delete();
        getSystemService(NotificationManager.class).cancelAll();
        CookieManager.getInstance().removeAllCookies(null);
        WebStorage.getInstance().deleteAllData();
        pairPage("电脑授权已结束，请重新扫码。");
    }
    @Override protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        getWindow().setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE);
        root=column();
        root.setBackgroundColor(BG);
        getWindow().getDecorView().setSystemUiVisibility(
                View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR | View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR);
        if (Build.VERSION.SDK_INT>=30) {
            getWindow().setDecorFitsSystemWindows(false);
            root.setOnApplyWindowInsetsListener((view,insets)->{
                Insets i=insets.getInsets(WindowInsets.Type.systemBars()|WindowInsets.Type.displayCutout()|WindowInsets.Type.ime());
                view.setPadding(i.left,i.top,i.right,i.bottom);
                return WindowInsets.CONSUMED;
            });
        }
        getWindow().setStatusBarColor(BG);
        getWindow().setNavigationBarColor(BG);
        setContentView(root);
        if (Build.VERSION.SDK_INT>=33) getOnBackInvokedDispatcher().registerOnBackInvokedCallback(
                android.window.OnBackInvokedDispatcher.PRIORITY_DEFAULT, this::back);
        Link.prefs(this).registerOnSharedPreferenceChangeListener(watchChange);
        watchNetworks();
        if (Link.isPaired(this)) {
            consumeNotification(getIntent());
            connect(null,null,null,null);
        } else {
            if(Link.prefs(this).contains("sealed")){
                Link.forget(this);
                CookieManager.getInstance().removeAllCookies(null);
                WebStorage.getInstance().deleteAllData();
            }
            pairPage(null);
        }
    }
    private boolean consumeNotification(Intent intent) {
        boolean recent=intent.getBooleanExtra("recentActivity",false);
        intent.removeExtra("recentActivity");
        String id=intent.getStringExtra("threadId");
        intent.removeExtra("threadId");
        String validId=id!=null && id.length()>0 && id.length()<=512 ? id : null;
        if (validId==null && !recent) return false;
        pending=validId;
        pendingActivity=recent && validId==null;
        return true;
    }
    @Override protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        if(!Link.isPaired(this)){pendingActivity=false;return;}
        if(!consumeNotification(intent))return;
        if (web!=null) openDesk();
        else if (!busy) connect(null,null,null,null);
    }

    private int dp(int n) { return Math.round(n*getResources().getDisplayMetrics().density); }
    private LinearLayout column() {
        LinearLayout v=new LinearLayout(this);
        v.setOrientation(LinearLayout.VERTICAL);
        return v;
    }
    private LinearLayout row() {
        LinearLayout v=new LinearLayout(this);
        v.setGravity(Gravity.CENTER_VERTICAL);
        return v;
    }
    private LinearLayout.LayoutParams grow() { return new LinearLayout.LayoutParams(0,WRAP,1); }
    private GradientDrawable box(int color,int radius,int stroke) {
        GradientDrawable d=new GradientDrawable();
        d.setCornerRadius(dp(radius));
        d.setColor(color);
        if(stroke!=0) d.setStroke(dp(1),stroke);
        return d;
    }
    private TextView label(String value,int sp,int color,boolean bold) {
        TextView t=new TextView(this);
        t.setText(value);
        t.setTextSize(sp);
        t.setTextColor(color);
        t.setIncludeFontPadding(false);
        if (bold) t.setTypeface(Typeface.DEFAULT,Typeface.BOLD);
        t.setLineSpacing(dp(3),1);
        return t;
    }
    private TextView tap(String title,View.OnClickListener click) {
        TextView t=label(title,14,BLUE,true);
        t.setGravity(Gravity.CENTER);
        t.setMinHeight(dp(44));
        t.setMinWidth(dp(42));
        t.setSingleLine(true);
        t.setFocusable(true);
        t.setPadding(dp(6),0,dp(6),0);
        t.setOnClickListener(click);
        t.setAccessibilityDelegate(new View.AccessibilityDelegate(){
            @Override public void onInitializeAccessibilityNodeInfo(View v,android.view.accessibility.AccessibilityNodeInfo info) {
                super.onInitializeAccessibilityNodeInfo(v,info);
                info.setClassName("android.widget.Button");
            }
        });
        t.setBackgroundResource(android.R.drawable.list_selector_background);
        return t;
    }
    private TextView mainButton(String text,View.OnClickListener click) {
        TextView t=tap(text,click);
        t.setTextColor(PAPER);
        t.setTextSize(16);
        t.setMinHeight(dp(52));
        t.setBackground(box(BLUE,15,0));
        return t;
    }
    private void add(LinearLayout parent, View child,int top) {
        LinearLayout.LayoutParams lp=new LinearLayout.LayoutParams(FILL,WRAP);
        lp.topMargin=dp(top);
        parent.addView(child,lp);
    }
    private LinearLayout page(String title,String sub) {
        root.removeAllViews();
        ScrollView scroll=new ScrollView(this);
        scroll.setFillViewport(true);
        LinearLayout page=column();
        page.setGravity(Gravity.CENTER);
        page.setPadding(dp(20),dp(30),dp(20),dp(30));
        page.setFocusableInTouchMode(true);
        page.requestFocus();
        LinearLayout inner=column();
        int width=Math.min(getResources().getDisplayMetrics().widthPixels-dp(40),dp(470));
        page.addView(inner,Math.max(dp(225),width),WRAP);
        scroll.addView(page,FILL,WRAP);
        root.addView(scroll,FILL,FILL);
        LinearLayout brand=row();
        ImageView icon=new ImageView(this);
        icon.setImageResource(R.drawable.ic_launcher);
        brand.addView(icon,dp(54),dp(54));
        LinearLayout name=column();
        name.setPadding(dp(13),0,0,0);
        add(name,label("天枢随行",23,INK,true),0);
        add(name,label("移动工作台",13,MUTED,false),3);
        brand.addView(name,grow());
        brand.addView(tap("关于",v->About.show(this)));
        add(inner,brand,0);
        add(inner,label(title,25,INK,true),26);
        add(inner,label(sub,14,MUTED,false),9);
        return inner;
    }
    private String issue(Exception ex, String fallback) {
        String msg=ex.getMessage();
        if (msg==null || msg.length()>145) return fallback;
        // Link's localized messages only. Never echo server responses, credentials or URLs.
        if ((ex.getClass()==Exception.class || ex.getClass()==java.io.IOException.class)
                && msg.replace("HTTPS","").matches("[一-龥。，（）、 ]+")) return msg;
        return fallback;
    }
    private void pairPage(String error) {
        reconnecting=false;root.removeCallbacks(retryConnect);
        LinearLayout page=page("连接你的电脑","首次配对时，请将手机和电脑连到同一局域网。");
        LinearLayout guide=column();
        guide.setPadding(dp(18),dp(17),dp(18),dp(17));
        guide.setBackground(box(PAPER,19,RULE));
        add(page,guide,21);
        add(guide,label("01    打开电脑天枢的「手机连接」",16,INK,true),0);
        add(guide,label("选择配对二维码，下载安装用的二维码不能用于配对。",14,MUTED,false),7);
        add(guide,label("02    扫码进入工作台",16,INK,true),20);
        add(guide,label("无官方云服务。手机优先局域网直连电脑；如需外出使用，请在电脑端配置自建中转服务器。",14,MUTED,false),7);
        if(error!=null)add(page,label(error,14,0xffa82e39,false),14);
        add(page,mainButton("扫描电脑二维码",v->startActivityForResult(new Intent(this,ScannerActivity.class),81)),22);
        add(page,label("只扫描自己电脑的配对码。配对后可查看项目、发起任务和审批。所有对话及协作室默认提醒，首次使用请允许通知。",13,MUTED,false),13);
    }
    @Override protected void onActivityResult(int request,int result,Intent data) {
        super.onActivityResult(request,result,data);
        if(request!=81||result!=RESULT_OK||data==null||busy)return;
        try{
            String qr=data.getStringExtra("qr");
            if(qr==null||qr.length()>4000||!qr.startsWith("ts1:"))throw new Exception();
            org.json.JSONObject obj=new org.json.JSONObject(qr.substring(4));
            long remain=obj.getLong("until")-System.currentTimeMillis();
            if(remain<=0||remain>20*60*1000){pairPage("二维码已过期，请在电脑上刷新后再扫。");return;}
            String host=obj.getString("direct");
            String ip=new java.net.URI(host).getHost();
            if(ip==null||!ip.matches("(10[.]|192[.]168[.]|172[.](1[6-9]|2[0-9]|3[01])[.])[0-9.]+"))throw new Exception();
            connect(host,obj.getString("relay"),obj.getString("code"),obj.getString("cert"));
        }catch(Exception error){pairPage("二维码无效，请扫描电脑上天枢随行生成的新二维码。");}
    }
    private void connect(String host,String relay,String code,String cert) {
        if (closed||busy) return;
        busy=true;
        root.removeCallbacks(retryConnect);
        if(code!=null)reconnecting=false;
        getSystemService(InputMethodManager.class).hideSoftInputFromWindow(root.getWindowToken(),0);
        dropWeb();
        if(!reconnecting){
            LinearLayout wait=page(code==null?"正在连接电脑":"正在安全配对","优先尝试直连，暂不可用时自动切换线路。");
            add(wait,new ProgressBar(this),24);
        }
        worker.execute(()->{
            try {
                if (code!=null) Link.pair(getApplicationContext(),host,relay,code,cert);
                String url=Link.connect(getApplicationContext());
                Pipe next=new Pipe(getApplicationContext(),url,()->runOnUiThread(()->probe(web,false)));
                runOnUiThread(()->{
                    if(closed||isFinishing()||!Link.isPaired(this)){next.close();busy=false;return;}
                    busy=false;
                    reconnecting=false;
                    pipe=next;
                    origin=pipe.local;
                    pipe.start();
                    showWeb();
                });
            } catch(Exception ex) {
                runOnUiThread(()->{
                    if(closed||isFinishing())return;
                    busy=false;
                    if (!Link.isPaired(this)) {
                        pending=null;
                        if (code!=null) pairPage(issue(ex,"配对失败。请确认手机和电脑已连到同一局域网，再扫描电脑上的二维码。"));
                        else pairPage("电脑授权已失效，请重新扫码。");
                        return;
                    }
                    reconnecting=true;
                    if(resumed)root.postDelayed(retryConnect,9000);
                    LinearLayout p=page("正在尝试恢复连接",issue(ex,"请确认电脑没有休眠，且天枢随行正在运行。若配对已失效，请重新扫码。"));
                    add(p,mainButton("立即重试",v->connect(null,null,null,null)),24);
                    add(p,tap("清除本机配对",v->confirmForget()),8);
                });
            }
        });
    }
    private void confirmForget() {
        new AlertDialog.Builder(this).setTitle("清除本机配对？")
            .setMessage("这会停止提醒，清除手机上的连接凭证和网页缓存。电脑上的任务会继续。\n\n如需重新扫码，请先在电脑「手机连接」中选择「解除手机授权」。仅清除本机配对不会撤销电脑端授权。")
            .setNegativeButton("取消",null).setPositiveButton("清除本机配对",(dialog,id)->{

                reconnecting=false;root.removeCallbacks(retryConnect);
                WatchService.stopWatching(this);
                getSystemService(NotificationManager.class).cancelAll();
                if (web!=null) web.clearCache(true);
                dropWeb();
                Link.forget(this);
                ApkProvider.updateFile(this).delete();
                WebStorage.getInstance().deleteAllData();
                CookieManager.getInstance().removeAllCookies(null);
                pending=null;pendingActivity=false;
                origin=null;
                pairPage(null);
            }).show();
    }
    private void reconnect() {
        if(web==null)return;
        warn("正在检查直连和中转，请稍候…");
        resetRoute=true;
        Link.networkChanged();
        probe(web,true);
    }
    private void disposeView(WebView view){
        if(view==null)return;
        root.removeView(view);
        view.stopLoading();
        view.destroy();
    }
    private void dropWeb() {
        root.removeCallbacks(recheck);
        root.removeCallbacks(warm);
        root.removeCallbacks(repeatProbe);
        navigation++;
        if(pipe!=null){pipe.close();pipe=null;}
        web=null;
        up=home=brandTitle=alerts=null;
        warning=updateBanner=null;
        downloadingUpdate=false;
        pendingInstallPermission=false;
        disposeView(desk);disposeView(full);
        desk=null;full=null;
        failedDesk=failedFull=null;
        retriedView=null;retriedUrl=null;
    }
    private boolean atDesk(String url){
        return url!=null&&url.startsWith(origin+"/pocket/")&&"/pocket/".equals(Uri.parse(url).getPath());
    }
    private void updateBar(WebView view,String url){
        if(view!=web||up==null)return;
        boolean secondary=view==full||(url!=null&&!atDesk(url));
        up.setVisibility(secondary?View.VISIBLE:View.GONE);
        home.setVisibility(secondary?View.VISIBLE:View.GONE);
        brandTitle.setVisibility(secondary?View.GONE:View.VISIBLE);
    }
    private void display(WebView target){
        if(web!=target&&web!=null)web.setVisibility(View.GONE);
        web=target;
        updateBar(target,target.getUrl());
        target.setVisibility(View.VISIBLE);
        progress.setProgress(target.getProgress());
        progress.setVisibility(target.getProgress()<100?View.VISIBLE:View.INVISIBLE);
        if(resumed)target.onResume();
        target.requestFocus();
    }
    private void openDesk() {
        if(desk==null)return;
        int key=++navigation;
        String id=pending;
        boolean recent=pendingActivity&&id==null;
        pending=null;pendingActivity=false;
        display(desk);
        String url=origin+"/pocket/"+(recent?"?activity=recent":id==null?"":"?threadId="+Uri.encode(id));
        String current=desk.getUrl();
        if(!atDesk(current)||failedDesk!=null){
            failedDesk=null;
            desk.loadUrl(url);
            return;
        }
        String value=id==null?"null":org.json.JSONObject.quote(id);
        desk.evaluateJavascript("typeof window.__pocketResume==='function'&&window.__pocketResume("+value+","+recent+")",ok->{
            if(key==navigation&&web==desk&&desk!=null&&(id!=null||recent)&&!"true".equals(ok))desk.loadUrl(url);
        });
    }
    private void openFull(String path) {
        if(web==null||!path.startsWith("/")||path.startsWith("//")||path.indexOf('\\')>=0)return;
        root.removeCallbacks(warm);
        int key=++navigation;
        if(full==null||failedFull!=null){
            if(full==null)full=createView();
            failedFull=null;
            display(full);
            fullFloor=Math.max(0,full.copyBackForwardList().getCurrentIndex()+1);
            full.loadUrl(origin+path);
            return;
        }
        // A quick Back while the router is starting must not reopen the previous session.
        fullFloor=Math.max(0,full.copyBackForwardList().getCurrentIndex());
        display(full);
        // Booting the desktop shell can take several seconds on mobile. Wait for the
        // router to mount instead of starting another shell or losing the selection.
        navigate(path,key,android.os.SystemClock.elapsedRealtime()+12000);
    }
    private void navigate(String path,int key,long deadline){
        if(key!=navigation||full==null||web!=full||closed)return;
        String arg=org.json.JSONObject.quote(path);
        int before=full.copyBackForwardList().getCurrentIndex();
        full.evaluateJavascript("typeof window.__pocketNavigate==='function'&&window.__pocketNavigate("+arg+")",ok->{
            if(key!=navigation||full==null||web!=full||closed)return;
            if("true".equals(ok)){
                fullFloor=Math.max(0,before);
            }else if(failedFull==null&&android.os.SystemClock.elapsedRealtime()<deadline){
                root.postDelayed(()->navigate(path,key,deadline),160);
            }else{
                failedFull=null;fullFloor=Math.max(0,before+1);
                full.loadUrl(origin+path);
            }
        });
    }
    private void showWeb() {
        root.removeAllViews();
        LinearLayout bar=row();
        bar.setPadding(dp(2),0,dp(4),0);
        bar.setBackgroundColor(PAPER);
        up=tap("‹",v->navigateUp());
        up.setTextSize(28);
        up.setContentDescription("返回上一级");
        bar.addView(up,dp(48),FILL);
        home=tap("工作台",v->openDesk());
        home.setContentDescription("回到工作台");
        bar.addView(home,WRAP,FILL);
        brandTitle=label("天枢随行",17,INK,true);
        brandTitle.setSingleLine(true);
        brandTitle.setPadding(dp(14),0,dp(6),0);
        bar.addView(brandTitle);
        boolean direct=Link.isDirect(this,pipe.remote);
        route=label(direct?"●  直连":"●  中转",12,direct?GREEN:BLUE,true);
        route.setGravity(Gravity.CENTER);
        route.setSingleLine(true);
        route.setEllipsize(TextUtils.TruncateAt.END);
        bar.addView(route,grow());
        alerts=tap("任务提醒",v->watch());
        bar.addView(alerts,WRAP,FILL);
        TextView menu=tap("•••",v->{
            Link.ApkUpdate upd=Link.availableUpdate(this);
            List<String> items=new ArrayList<>();
            items.add(upd!=null ? "立即更新随行（"+upd.versionName+"）" : "检查随行更新");
            items.add("重新检查线路");
            items.add("刷新当前页面");
            items.add("关于天枢随行");
            items.add("清除本机配对…");
            new AlertDialog.Builder(this).setTitle("天枢随行")
                .setItems(items.toArray(new String[0]),(dialog,index)->{
                    if(index==0)checkOrStartApkUpdate();
                    else if(index==1)reconnect();
                    else if(index==2)new AlertDialog.Builder(this).setTitle("刷新当前页面？")
                        .setMessage("未发送的内容可能丢失。已发出的操作不会自动重发，请先核对任务进度。")
                        .setNegativeButton("取消",null).setPositiveButton("刷新",(d,i)->{
                            if(web!=null&&web.getUrl()!=null&&web.getUrl().startsWith(origin+"/")){
                                navigation++;
                                if(web==desk)failedDesk=null;else failedFull=null;
                                web.reload();
                            }
                        }).show();
                    else if(index==3)About.show(this);
                    else confirmForget();
                }).show();
        });
        menu.setContentDescription("更多设置与关于");
        bar.addView(menu,dp(48),FILL);
        root.addView(bar,FILL,dp(50));
        updateWatch();
        warning=tap("",v->reconnect());
        warning.setSingleLine(false);
        warning.setTextSize(13);
        warning.setTextColor(0xff8a4d04);
        warning.setBackgroundColor(0xfffff3df);
        warning.setAccessibilityLiveRegion(View.ACCESSIBILITY_LIVE_REGION_POLITE);
        warning.setVisibility(View.GONE);
        root.addView(warning,FILL,WRAP);
        updateBanner=tap("",v->startApkUpdate());
        updateBanner.setSingleLine(false);
        updateBanner.setTextSize(13);
        updateBanner.setTextColor(GREEN);
        updateBanner.setBackgroundColor(0xffe6f4ef);
        updateBanner.setPadding(dp(12),dp(8),dp(12),dp(8));
        updateBanner.setVisibility(View.GONE);
        root.addView(updateBanner,FILL,WRAP);
        refreshUpdateBanner();
        progress=new ProgressBar(this,null,android.R.attr.progressBarStyleHorizontal);
        root.addView(progress,FILL,dp(2));
        desk=createView();
        root.postDelayed(recheck,20000);
        openDesk();
        autoWatch();
    }
    private WebView createView(){
        WebView web=new WebView(this);
        web.setVisibility(View.GONE);
        web.setSaveEnabled(false);
        web.setImportantForAutofill(View.IMPORTANT_FOR_AUTOFILL_NO_EXCLUDE_DESCENDANTS);
        root.addView(web,new LinearLayout.LayoutParams(FILL,0,1));
        WebSettings s=web.getSettings();
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        s.setAllowFileAccessFromFileURLs(false);
        s.setAllowUniversalAccessFromFileURLs(false);
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        s.setJavaScriptCanOpenWindowsAutomatically(false);
        s.setGeolocationEnabled(false);
        s.setDomStorageEnabled(true);
        s.setJavaScriptEnabled(true);
        s.setCacheMode(WebSettings.LOAD_DEFAULT);
        CookieManager.getInstance().setAcceptThirdPartyCookies(web,false);
        web.setDownloadListener((url,agent,disposition,mime,len)->toast("请在工作台的“查看成果”中打开预览。"));
        web.setWebChromeClient(new WebChromeClient(){
            @Override public boolean onShowFileChooser(WebView view,android.webkit.ValueCallback<Uri[]> callback,FileChooserParams params){
                if(view==MainActivity.this.web)toast("随行暂不支持从手机添加附件，请在电脑端添加。");
                callback.onReceiveValue(null);
                return true;
            }
            @Override public void onProgressChanged(WebView v,int value) {
                if(v!=MainActivity.this.web)return;
                progress.setProgress(value);
                progress.setVisibility(value<100?View.VISIBLE:View.INVISIBLE);
            }
        });
        web.setWebViewClient(new LocalClient(origin));
        return web;
    }
    private final class LocalClient extends WebViewClient {
        private final String trusted;
        LocalClient(String url){trusted=url;}
        private boolean allowed(Uri u) {
            return "http".equals(u.getScheme()) && u.getUserInfo()==null &&
                   trusted.equalsIgnoreCase("http://"+u.getEncodedAuthority());
        }
        private boolean localData(Uri u) {
            return "data".equals(u.getScheme()) || "blob".equals(u.getScheme())
                    || "about:srcdoc".equals(u.toString()) || "about:blank".equals(u.toString());
        }
        @Override public boolean shouldOverrideUrlLoading(WebView w,WebResourceRequest req) {
            Uri u=req.getUrl();
            if(!req.isForMainFrame()&&localData(u)) return false;
            if(!allowed(u)) {
                if(req.isForMainFrame()) toast("已拦截外部链接。");
                return true;
            }
            if("/pocket/about".equals(u.getPath())){
                if(w==desk&&w==web&&req.isForMainFrame()&&req.hasGesture()&&"GET".equals(req.getMethod())&&atDesk(w.getUrl()))
                    About.show(MainActivity.this);
                return true;
            }
            if("/pocket/route".equals(u.getPath())){
                if(req.isForMainFrame())probe(web,false);
                return true;
            }
            if("/pocket/reconnect".equals(u.getPath())) {
                if(req.isForMainFrame())probe(web,true);
                return true;
            }
            if(req.isForMainFrame()&&"GET".equals(req.getMethod())){
                if(w==desk&&!u.getEncodedPath().startsWith("/pocket/")){
                    if(web==desk&&u.toString().startsWith(trusted+"/"))openFull(u.toString().substring(trusted.length()));
                    return true;
                }
                if(w==full&&"/pocket/".equals(u.getPath())){
                    if(web==full)openDesk();
                    return true;
                }
            }
            return false;
        }
        @Override public void doUpdateVisitedHistory(WebView w,String url,boolean reload) {
            updateBar(w,url);
        }
        @Override public void onPageStarted(WebView w,String url,android.graphics.Bitmap icon) {
            if(w==retriedView&&!java.util.Objects.equals(url,retriedUrl))retriedView=null;
            if(w==desk&&!java.util.Objects.equals(url,failedDesk))failedDesk=null;
            if(w==full&&!java.util.Objects.equals(url,failedFull))failedFull=null;
            updateBar(w,url);
        }
        @Override public void onPageFinished(WebView w,String url) {
            if(w!=desk&&w!=full)return;
            updateBar(w,w.getUrl());
            if(w==desk&&atDesk(url)&&atDesk(w.getUrl()))
                w.evaluateJavascript("window.__pocketCanShowAbout=true",null);
            if(w==desk&&failedDesk==null&&url!=null&&url.startsWith(trusted+"/pocket/")&&full==null){
                root.removeCallbacks(warm);root.postDelayed(warm,1200);
            }
        }
        @Override public boolean onRenderProcessGone(WebView gone,android.webkit.RenderProcessGoneDetail detail) {
            boolean active=web==gone;
            if(gone==desk)desk=null;
            if(gone==full)full=null;
            if(active)web=null;
            root.removeView(gone);gone.destroy();
            if(active&&!closed){
                long now=android.os.SystemClock.elapsedRealtime();
                if(lastCrash!=0&&now-lastCrash<15000){
                    dropWeb();
                    LinearLayout p=page("页面暂不可用","请稍后重试，或检查手机系统的网页组件是否有更新。");
                    add(p,mainButton("重新打开",v->connect(null,null,null,null)),20);
                }else{
                    lastCrash=now;
                    root.post(()->{if(!closed&&pipe!=null&&web==null){if(desk==null)desk=createView();openDesk();}});
                }
            }else if(!closed&&desk==null&&pipe!=null&&web!=null)desk=createView();
            return true;
        }
        @Override public WebResourceResponse shouldInterceptRequest(WebView w,WebResourceRequest req) {
            if(allowed(req.getUrl()) || (!req.isForMainFrame()&&localData(req.getUrl())))return null;
            return new WebResourceResponse("text/plain","utf-8",403,"Blocked",null,new ByteArrayInputStream(new byte[0]));
        }
        @Override public void onReceivedError(WebView w, WebResourceRequest req, WebResourceError e) {
            if(!req.isForMainFrame()||!"GET".equals(req.getMethod())||!allowed(req.getUrl()))return;
            failedRead(w,req,"页面连接中断，正在自动恢复",false);
        }
        private void failedRead(WebView w,WebResourceRequest req,String message,boolean force){
            // Only a failed top-level GET is eligible. Never replay a form or a background request.
            if(!"GET".equals(req.getMethod()))return;
            String url=req.getUrl().toString();
            if(w==retriedView&&navigation==retriedNavigation&&url.equals(retriedUrl)){
                if(w==web)toast("页面暂时无法打开，请稍后刷新。");
                return;
            }
            if(w==desk)failedDesk=url;
            if(w==full)failedFull=url;
            if(w==web){warn(message);probe(w,force);}
        }
        @Override public void onReceivedHttpError(WebView w, WebResourceRequest req, WebResourceResponse res) {
            if(!req.isForMainFrame()||!allowed(req.getUrl()))return;
            int code=res.getStatusCode();
            if(code==401)failedRead(w,req,"正在恢复连接",true);
            else if(code==403&&w==web)toast("当前内容无访问权限");
            else if(code>=500)failedRead(w,req,"电脑暂时不可用，正在重试",false);
        }
        @Override public void onFormResubmission(WebView view,android.os.Message cancel,android.os.Message resend) {
            cancel.sendToTarget();
        }
    }
    private boolean choosing;
    private long lastProbe;
    private void probe(WebView view,boolean force){
        if (view==null||view!=web||busy||closed||!resumed||!Link.isPaired(this))return;
        if(choosing){probeAgain|=force;return;}
        long now=android.os.SystemClock.elapsedRealtime();
        if(!force&&lastProbe>0&&now-lastProbe<3000){
            root.removeCallbacks(repeatProbe);
            root.postDelayed(repeatProbe,3100-(now-lastProbe));
            return;
        }
        choosing=true;
        lastProbe=now;
        root.removeCallbacks(repeatProbe);
        Pipe checking=pipe;
        long beforeAccess=Link.accessVersion();
        worker.execute(()->{
            String result=null;
            String issue=null;
            try{result=Link.connect(getApplicationContext());}catch(Exception problem){issue=problem.getMessage();}
            final String reason=issue!=null && (issue.startsWith("直连")||issue.startsWith("已连到随行"))?issue:"连接中断，正在重试";
            final String chosen=result;
            final boolean accessChanged=Link.accessVersion()!=beforeAccess;
            runOnUiThread(()->{
                choosing=false;
                if(closed||web==null||busy||checking!=pipe)return;
                if(!Link.isPaired(this)){lostSession();return;}
                if(probeAgain){probeAgain=false;probe(web,true);return;}
                if(chosen==null){
                    warn(reason+" · 点此重试");
                    missed=Math.min(missed+1,3);
                    if(resumed)root.postDelayed(repeatProbe,2000L<<missed);
                    return;
                }
                boolean changed=!chosen.equalsIgnoreCase(pipe.remote);
                pipe.reroute(chosen,resetRoute||missed>0);
                resetRoute=false;missed=0;
                boolean direct=Link.isDirect(this,chosen);
                route.setText(direct?"●  直连":"●  中转");
                route.setTextColor(direct?GREEN:BLUE);
                if(changed&&resumed)toast(direct?"已改用直连":"已切换至中转");
                warning.setVisibility(View.GONE);
                refreshUpdateBanner();
                String failed=web==desk?failedDesk:failedFull;
                if(web==desk)failedDesk=null;else failedFull=null;
                if(failed!=null&&failed.equals(web.getUrl())){
                    retriedView=web;retriedUrl=failed;retriedNavigation=navigation;
                    web.reload();
                }else if((changed||accessChanged)&&web==desk){
                    desk.evaluateJavascript("typeof window.__pocketResume==='function'&&window.__pocketResume(null)",null);
                }
            });
        });
    }
    private void watchNetworks() {
        ConnectivityManager manager=getSystemService(ConnectivityManager.class);
        networks=new ConnectivityManager.NetworkCallback(){
            private Network current;
            private boolean first=true;
            @Override public void onAvailable(Network next) {
                if(!first&&!next.equals(current)){
                    Link.networkChanged();
                    runOnUiThread(()->{
                        if(closed)return;
                        resetRoute=true;
                        if(web!=null){warn("网络已恢复，正在检查线路");probe(web,true);}
                        else if(reconnecting){root.removeCallbacks(retryConnect);root.post(retryConnect);}
                    });
                }
                current=next;first=false;
            }
            @Override public void onLost(Network network) {
                if(network.equals(current)){
                    current=null;
                    runOnUiThread(()->warn("网络连接中断，恢复后将自动重连"));
                }
            }
        };
        try {manager.registerDefaultNetworkCallback(networks);}
        catch(RuntimeException e) { networks=null; }
    }
    private void warn(String text) {
        if (warning==null || closed) return;
        warning.setText(text);
        warning.setVisibility(View.VISIBLE);
    }
    private void toast(String text) { Toast.makeText(this,text,Toast.LENGTH_SHORT).show(); }
    private void refreshUpdateBanner() {
        if (updateBanner==null || closed) return;
        if (downloadingUpdate) {
            updateBanner.setVisibility(View.VISIBLE);
            return;
        }
        Link.ApkUpdate upd=Link.availableUpdate(this);
        if (upd!=null) {
            updateBanner.setText("发现随行新版 "+upd.versionName+" · 点此立即更新");
            updateBanner.setVisibility(View.VISIBLE);
        } else {
            updateBanner.setVisibility(View.GONE);
        }
    }
    private void checkOrStartApkUpdate() {
        if (downloadingUpdate || closed) return;
        if (Link.availableUpdate(this)!=null) {
            startApkUpdate();
            return;
        }
        toast("正在检查随行更新…");
        worker.execute(()->{
            try {
                Link.connect(getApplicationContext());
                runOnUiThread(()->{
                    if (closed || isFinishing()) return;
                    refreshUpdateBanner();
                    if (Link.availableUpdate(this)!=null) startApkUpdate();
                    else toast("当前已是最新版本");
                });
            } catch (Exception ex) {
                runOnUiThread(()->{
                    if (!closed && !isFinishing()) toast(issue(ex,"检查更新失败，请确认电脑已连接。"));
                });
            }
        });
    }
    private void startApkUpdate() {
        if (downloadingUpdate || closed || !Link.isPaired(this)) return;
        Link.ApkUpdate upd=Link.availableUpdate(this);
        if (upd==null) {
            refreshUpdateBanner();
            toast("当前已是最新版本");
            return;
        }
        downloadingUpdate=true;
        if (updateBanner!=null) {
            updateBanner.setText("正在下载随行 "+upd.versionName+"（0%）…");
            updateBanner.setVisibility(View.VISIBLE);
        }
        final String preferred=pipe!=null ? pipe.remote : null;
        worker.execute(()->{
            try {
                Link.downloadApk(getApplicationContext(), upd, preferred, pct->runOnUiThread(()->{
                    if (!closed && downloadingUpdate && updateBanner!=null) {
                        updateBanner.setText("正在下载随行 "+upd.versionName+"（"+pct+"%）…");
                    }
                }));
                runOnUiThread(()->{
                    downloadingUpdate=false;
                    if (closed || isFinishing()) return;
                    refreshUpdateBanner();
                    launchApkInstaller();
                });
            } catch (Exception ex) {
                runOnUiThread(()->{
                    downloadingUpdate=false;
                    if (closed || isFinishing()) return;
                    refreshUpdateBanner();
                    if (!Link.isPaired(this)) {
                        lostSession();
                        return;
                    }
                    toast(issue(ex,"下载更新失败，请稍后重试。"));
                });
            }
        });
    }
    private void launchApkInstaller() {
        File apk=ApkProvider.updateFile(this);
        if (!apk.isFile()) {
            toast("更新安装包不存在，请重新下载。");
            return;
        }
        if (!getPackageManager().canRequestPackageInstalls()) {
            pendingInstallPermission=true;
            new AlertDialog.Builder(this).setTitle("允许安装应用更新")
                .setMessage("请在系统设置中开启「天枢随行」的安装未知应用权限，返回后将自动继续安装。")
                .setNegativeButton("取消",(d,i)->pendingInstallPermission=false)
                .setPositiveButton("前往设置",(d,i)->{
                    try {
                        startActivity(new Intent(
                            Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                            Uri.parse("package:"+getPackageName())
                        ));
                    } catch (RuntimeException unavailable) {
                        pendingInstallPermission=false;
                        toast("请从系统设置中允许天枢随行安装应用。");
                    }
                }).show();
            return;
        }
        pendingInstallPermission=false;
        Intent intent=new Intent(Intent.ACTION_VIEW);
        intent.setDataAndType(ApkProvider.UPDATE_URI,"application/vnd.android.package-archive");
        intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
        try {
            startActivity(intent);
        } catch (RuntimeException unavailable) {
            toast("无法打开系统安装器，请检查系统设置。");
        }
    }
    private boolean permissionPending;
    private boolean notificationsAvailable(){
        NotificationManager nm=getSystemService(NotificationManager.class);
        NotificationChannel channel=nm.getNotificationChannel("pocket-alerts");
        return nm.areNotificationsEnabled() && (channel==null||channel.getImportance()!=NotificationManager.IMPORTANCE_NONE);
    }
    private boolean watching() {return WatchService.isActive()&&notificationsAvailable();}
    private void updateWatch() {
        if (alerts==null)return;
        boolean on=watching();
        boolean wanted=WatchService.wanted(this);
        alerts.setText(on?"提醒已开":wanted?"提醒暂停":"提醒已关");
        alerts.setContentDescription((on?"全局提醒已开启":wanted?"全局提醒已暂停":"全局提醒已关闭")+"，点按设置");
        alerts.setTextColor(on?GREEN:BLUE);
    }
    private void watch() {
        boolean on=watching();
        boolean wanted=WatchService.wanted(this);
        String status=on?"已开启全局提醒。":!wanted?"已关闭全局提醒。":
                notificationsAvailable()?"监看已暂停，可尝试恢复。":"系统通知未开启，提醒已暂停。";
        AlertDialog.Builder dialog=new AlertDialog.Builder(this).setTitle("所有对话和协作室的提醒")
            .setMessage(status+"\n\n任务完成、失败、等你回复或审批时，手机会提醒你。通知隐藏项目名称和消息正文。\n\n电脑需保持唤醒并开启手机连接。系统省电限制或后台运行时限可能暂停提醒。")
            .setNegativeButton("取消",null);
        if(!on)dialog.setPositiveButton(wanted?"恢复提醒":"开启全局提醒",(d,i)->{
            WatchService.setWanted(this,true);
            startWatch(true);
            updateWatch();
        });
        if(wanted||on)dialog.setNeutralButton("关闭全局提醒",(d,i)->{
            WatchService.setWanted(this,false);
            updateWatch();
        });
        dialog.show();
    }
    private void autoWatch(){
        if(!resumed||closed||!Link.isPaired(this)||!WatchService.wanted(this))return;
        startWatch(false);
    }
    private void startWatch(boolean manual) {
        if(!resumed||!Link.isPaired(this)||isFinishing()||permissionPending||watching())return;
        SharedPreferences prefs=Link.prefs(this);
        if(Build.VERSION.SDK_INT>=33&&checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS)!=PackageManager.PERMISSION_GRANTED
                &&(!prefs.getBoolean("askedNotifications",false)||(manual&&shouldShowRequestPermissionRationale(Manifest.permission.POST_NOTIFICATIONS)))){
            permissionPending=true;
            prefs.edit().putBoolean("askedNotifications",true).apply();
            requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS},ASK_ALERTS);
            return;
        }
        if(!notificationsAvailable()){
            if(!manual)return;
            new AlertDialog.Builder(this).setTitle("需要允许通知")
                .setMessage("请在系统设置中允许天枢随行发送任务提醒，返回后会自动开始监看。")
                .setNegativeButton("取消",null).setPositiveButton("通知设置",(d,i)->{
                    try {startActivity(new Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE,getPackageName()));}
                    catch(RuntimeException unavailable){toast("请从系统设置打开应用通知。");}
                }).show();
            return;
        }
        try {startForegroundService(new Intent(this,WatchService.class));}
        catch(RuntimeException e) {toast("暂时无法启动全局提醒，请检查后台运行权限。");}
    }
    @Override public void onRequestPermissionsResult(int code,String[] permissions,int[] grants) {
        super.onRequestPermissionsResult(code,permissions,grants);
        if(code==ASK_ALERTS) {
            permissionPending=false;
            if(grants.length>0&&grants[0]==PackageManager.PERMISSION_GRANTED)autoWatch();
            else toast("全局提醒暂未开启，可在顶部再次设置。");
            updateWatch();
        }
    }
    // An in-app control must never send the user to the launcher, even during a transition.
    private void navigateUp(){
        if(web==null)return;
        if(web==full){
            navigation++; // cancel any pending warm navigation
            if(failedFull==null&&full.canGoBack()&&full.copyBackForwardList().getCurrentIndex()>fullFloor)
                full.goBack();
            else openDesk();
            return;
        }
        String url=desk.getUrl();
        if(url==null||atDesk(url))return;
        // A preview may replace itself with the list. Skip duplicate list entries on the way home.
        boolean list="/pocket/artifacts".equals(Uri.parse(url).getPath());
        android.webkit.WebBackForwardList history=desk.copyBackForwardList();
        for(int i=history.getCurrentIndex()-1;i>=0;i--){
            String previous=history.getItemAtIndex(i).getUrl();
            if(atDesk(previous)||(!list&&previous!=null&&previous.startsWith(origin+"/pocket/artifacts?"))){
                navigation++;failedDesk=null;
                desk.goBackOrForward(i-history.getCurrentIndex());
                return;
            }
        }
        openDesk();
    }
    private void back() {
        if(web==null){moveTaskToBack(true);return;}
        if(web==full||!atDesk(web.getUrl())){navigateUp();return;}
        int key=navigation;
        WebView target=web;
        target.evaluateJavascript("typeof window.__pocketBack==='function' && window.__pocketBack()",handled->{
            if("false".equals(handled)&&key==navigation&&resumed&&web==target&&atDesk(target.getUrl()))
                moveTaskToBack(true);
        });
    }
    @Override public void onBackPressed(){back();}
    @Override protected void onResume() {
        super.onResume();
        resumed=true;
        if(web!=null){
            if(!Link.isPaired(this))lostSession();
            else{
                web.onResume();root.removeCallbacks(recheck);root.post(recheck);
                if(full==null&&web==desk&&desk.getProgress()==100)root.postDelayed(warm,1200);
            }
        }else if(reconnecting)root.post(retryConnect);
        autoWatch();
        updateWatch();
        refreshUpdateBanner();
        if (pendingInstallPermission && getPackageManager().canRequestPackageInstalls()) {
            pendingInstallPermission=false;
            root.post(this::launchApkInstaller);
        }
    }
    @Override protected void onPause() {
        resumed=false;
        root.removeCallbacks(recheck);
        root.removeCallbacks(retryConnect);
        root.removeCallbacks(repeatProbe);
        root.removeCallbacks(warm);
        if(web!=null)web.onPause();
        super.onPause();
    }
    @Override protected void onDestroy() {
        closed=true;
        Link.prefs(this).unregisterOnSharedPreferenceChangeListener(watchChange);
        if(networks!=null) {
            try{getSystemService(ConnectivityManager.class).unregisterNetworkCallback(networks);}
            catch(RuntimeException ignored){}
        }
        dropWeb();
        super.onDestroy();
    }
}
