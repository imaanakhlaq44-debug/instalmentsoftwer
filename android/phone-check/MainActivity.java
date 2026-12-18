package pk.almassdm.phonecheck;
import android.app.Activity;
import android.app.admin.DevicePolicyManager;
import android.content.pm.*;
import android.graphics.drawable.GradientDrawable;
import android.os.*;
import android.view.*;
import android.widget.*;

public class MainActivity extends Activity {
    static final String DPC="pk.almassdm.dpc";
    LinearLayout body;
    StringBuilder report;
    int dp(int n){return Math.round(n*getResources().getDisplayMetrics().density);}
    TextView line(String s,int size,int color,boolean bold){
        TextView v=new TextView(this);
        v.setText(s);v.setTextSize(size);v.setTextColor(color);
        if(bold)v.setTypeface(android.graphics.Typeface.DEFAULT_BOLD);
        v.setPadding(0,dp(6),0,dp(6));body.addView(v);return v;
    }
    void card(String label,String value,String note,int color){
        line(label,13,0xff456071,true);
        TextView v=line(value,20,color,true);
        GradientDrawable g=new GradientDrawable();
        g.setColor(0xffffffff);g.setCornerRadius(dp(12));v.setBackground(g);
        v.setPadding(dp(16),dp(14),dp(16),dp(14));
        line(note+"\n",15,0xff344958,false);
        report.append(label+" = "+value+"\n"+note+"\n");
    }
    protected void onResume(){
        super.onResume();
        ScrollView scroll=new ScrollView(this);
        scroll.setBackgroundColor(0xffeff5f6);
        body=new LinearLayout(this);body.setOrientation(LinearLayout.VERTICAL);
        body.setPadding(dp(22),dp(44),dp(22),dp(48));
        scroll.addView(body);setContentView(scroll);
        int ink=0xff102d42,teal=0xff00695c,amber=0xff915007;
        String phone=Build.MANUFACTURER+" "+Build.MODEL+" / Android "+Build.VERSION.RELEASE+" (API "+Build.VERSION.SDK_INT+")";
        report=new StringBuilder("Almas Phone Check 1.0\n"+phone+"\n");
        line("ALMAS SDM    /    OFFLINE",13,teal,true);
        line("Phone check",30,ink,true);
        line(phone+"\n",16,ink,false);
        PackageManager pm=getPackageManager();
        boolean has=pm.hasSystemFeature(PackageManager.FEATURE_DEVICE_LOCK);
        card("01    ANDROID DEVICE LOCK",has?"Feature maujood hai":"Feature report nahi hua",
            has?"Phone ye feature dikhata hai. Financing approval aur enrollment abhi verify nahi hue.":"Is phone par standard Android Device Lock ka support confirm nahi hua.",has?teal:amber);
        try {
            PackageInfo info=pm.getPackageInfo(DPC,0);
            card("02    ALMAS DPC","Installed / "+info.versionName,"Is user profile mein Almas DPC mili.",ink);
        }catch(PackageManager.NameNotFoundException ex){
            card("02    ALMAS DPC","DPC nazar nahi aayi","Is profile mein app nahi mili. Is se installation fail hone ki wajah maloom nahi hoti.",amber);
        }
        DevicePolicyManager policy=getSystemService(DevicePolicyManager.class);
        String result="Check available nahi";
        try{if(policy!=null)result=policy.isDeviceOwnerApp(DPC)?"Almas DPC device owner hai":"Almas DPC device owner nahi hai";}catch(SecurityException ignored){}
        card("03    DEVICE OWNER",result,"Ye status lock lagne ya payment system chalne ka saboot nahi hai.",ink);
        Button share=new Button(this);share.setText("Copy report");share.setAllCaps(false);
        share.setOnClickListener(new View.OnClickListener(){public void onClick(View v){
            getSystemService(android.content.ClipboardManager.class).setPrimaryClip(android.content.ClipData.newPlainText("Almas check",report.toString()));
            Toast.makeText(MainActivity.this,"Report copied",Toast.LENGTH_SHORT).show();
        }});body.addView(share);
        line("Koi IMEI, location ya customer data collect nahi hota. Report khud share kar sakte hain.",13,ink,false);
    }
}
