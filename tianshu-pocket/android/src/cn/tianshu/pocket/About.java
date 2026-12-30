package cn.tianshu.pocket;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.graphics.Typeface;
import android.net.Uri;
import android.os.Build;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.View;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import android.widget.Toast;
import java.io.IOException;
import java.io.InputStreamReader;
import java.nio.charset.StandardCharsets;
import java.util.zip.ZipEntry;
import java.util.zip.ZipFile;

/** Native, available before pairing. Only explicit taps open the two project links. */
final class About {
    private static final int INK=0xff19253a, MUTED=0xff596b85, BLUE=0xff2856ac, RULE=0xffdce3ed;
    private static final int FILL=-1, WRAP=-2;
    private final Activity activity;

    static void show(Activity activity) {
        if (!activity.isFinishing() && !activity.isDestroyed()) new About(activity).present();
    }

    private About(Activity activity) { this.activity=activity; }

    private String version() {
        try {
            PackageInfo info=activity.getPackageManager().getPackageInfo(activity.getPackageName(),0);
            long code=Build.VERSION.SDK_INT>=28 ? info.getLongVersionCode() : info.versionCode;
            return "版本 "+info.versionName+"（"+code+"）";
        } catch (PackageManager.NameNotFoundException unavailable) {
            return "暂时无法读取版本";
        }
    }

    private int dp(int n) {
        return Math.round(activity.getResources().getDisplayMetrics().density*n);
    }

    private TextView text(String value, int size, int color, boolean bold) {
        TextView label=new TextView(activity);
        label.setText(value);
        label.setTextSize(size);
        label.setTextColor(color);
        if (bold) label.setTypeface(Typeface.DEFAULT,Typeface.BOLD);
        return label;
    }

    private LinearLayout column() {
        LinearLayout layout=new LinearLayout(activity);
        layout.setOrientation(LinearLayout.VERTICAL);
        return layout;
    }

    private void section(LinearLayout body, String title) {
        View rule=new View(activity);
        rule.setBackgroundColor(RULE);
        LinearLayout.LayoutParams line=new LinearLayout.LayoutParams(FILL,1);
        line.setMargins(dp(20),dp(8),dp(20),0);
        body.addView(rule,line);
        TextView heading=text(title,13,MUTED,true);
        heading.setPadding(dp(20),dp(13),dp(20),dp(2));
        if (Build.VERSION.SDK_INT>=28) heading.setAccessibilityHeading(true);
        body.addView(heading);
    }

    private void action(LinearLayout body, String title, String address, View.OnClickListener listener) {
        LinearLayout row=new LinearLayout(activity);
        row.setGravity(Gravity.CENTER_VERTICAL);
        row.setMinimumHeight(dp(48));
        row.setPadding(dp(20),dp(9),dp(20),dp(9));
        TypedValue background=new TypedValue();
        if (activity.getTheme().resolveAttribute(android.R.attr.selectableItemBackground,background,true))
            row.setBackgroundResource(background.resourceId);
        LinearLayout labels=column();
        labels.addView(text(title,15,INK,false));
        if (address!=null) labels.addView(text(address,13,BLUE,false));
        row.addView(labels,new LinearLayout.LayoutParams(0,WRAP,1));
        TextView arrow=text(address==null?"›":"↗",18,address==null?MUTED:BLUE,false);
        arrow.setPadding(dp(8),0,0,0);
        row.addView(arrow);
        row.setContentDescription(address==null ? title+"，查看许可全文" : title+"，打开 "+address);
        row.setFocusable(true);
        row.setOnClickListener(listener);
        body.addView(row,FILL,WRAP);
    }

    private void project(LinearLayout body, String title, String repo) {
        String address="github.com/"+repo;
        action(body,title,address,v->{
            Intent intent=new Intent(Intent.ACTION_VIEW,Uri.parse("https://"+address));
            intent.addCategory(Intent.CATEGORY_BROWSABLE);
            try { activity.startActivity(intent); }
            catch (RuntimeException unavailable) {
                Toast.makeText(activity,"没有可打开此链接的应用",Toast.LENGTH_SHORT).show();
            }
        });
    }

    private void present() {
        ScrollView scroll=new ScrollView(activity);
        LinearLayout body=column();
        scroll.addView(body,FILL,WRAP);
        LinearLayout header=new LinearLayout(activity);
        header.setGravity(Gravity.CENTER_VERTICAL);
        header.setPadding(dp(20),dp(22),dp(20),dp(12));
        ImageView icon=new ImageView(activity);
        icon.setImageResource(R.drawable.ic_launcher);
        header.addView(icon,dp(48),dp(48));
        LinearLayout name=column();
        name.setPadding(dp(12),0,0,0);
        name.addView(text("天枢随行",21,INK,true));
        name.addView(text(version(),14,MUTED,false));
        header.addView(name,new LinearLayout.LayoutParams(0,WRAP,1));
        body.addView(header);
        TextView developer=text("随行开发者　csslaw",15,INK,false);
        developer.setPadding(dp(20),0,dp(20),dp(6));
        body.addView(developer);
        section(body,"项目来源");
        project(body,"天枢原项目","doctorllll/tianshu");
        project(body,"天枢基于 T3 Code 开发","pingdotgg/t3code");
        section(body,"开源许可");
        action(body,"天枢与 T3 Code · MIT",null,v->license("MIT","Tianshu.txt"));
        action(body,"ZXing Core 3.5.3 · Apache 2.0",null,v->license("Apache 2.0","Apache-2.0.txt"));
        AlertDialog dialog=new AlertDialog.Builder(activity).setView(scroll)
                .setPositiveButton("关闭",null).show();
        dialog.getButton(AlertDialog.BUTTON_POSITIVE).setTextColor(BLUE);
    }

    private void license(String title, String filename) {
        // build.sh packages these notices directly in the signed APK.
        StringBuilder document=new StringBuilder();
        try (ZipFile apk=new ZipFile(activity.getApplicationInfo().sourceDir)) {
            ZipEntry entry=apk.getEntry("notices/"+filename);
            if (entry==null) throw new IOException();
            try (InputStreamReader in=new InputStreamReader(apk.getInputStream(entry),StandardCharsets.UTF_8)) {
                char[] chunk=new char[2048];
                int n;
                while ((n=in.read(chunk))!=-1) document.append(chunk,0,n);
            }
        } catch (IOException unavailable) {
            Toast.makeText(activity,"无法读取本地许可文件",Toast.LENGTH_SHORT).show();
            return;
        }
        ScrollView scroll=new ScrollView(activity);
        TextView content=text(document.toString().trim(),14,INK,false);
        content.setPadding(dp(20),dp(12),dp(20),dp(12));
        content.setTextIsSelectable(true);
        scroll.addView(content,FILL,WRAP);
        AlertDialog dialog=new AlertDialog.Builder(activity).setTitle(title).setView(scroll)
                .setPositiveButton("返回",null).show();
        dialog.getButton(AlertDialog.BUTTON_POSITIVE).setTextColor(BLUE);
    }
}
