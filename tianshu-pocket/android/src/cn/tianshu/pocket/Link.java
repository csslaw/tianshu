package cn.tianshu.pocket;

import android.content.Context;
import android.content.SharedPreferences;
import android.os.SystemClock;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.Proxy;
import java.net.URI;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import java.security.cert.CertificateFactory;
import java.security.cert.X509Certificate;
import java.util.Arrays;
import java.util.Base64;
import java.util.Locale;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.ExecutorCompletionService;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.FutureTask;
import java.util.concurrent.TimeUnit;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;
import javax.net.ssl.HttpsURLConnection;
import javax.net.ssl.SSLContext;
import javax.net.ssl.SSLException;
import javax.net.ssl.SSLSocketFactory;
import javax.net.ssl.TrustManagerFactory;
import org.json.JSONException;
import org.json.JSONObject;

/** Shared by the foreground watcher and the browser. Network operations run on workers. */
final class Link {
    private static final String PROVIDER = "AndroidKeyStore";
    private static final String KEY = "cn.tianshu.pocket.link.v1";
    private static String access;
    private static long accessVersion;
    static synchronized long revision(){ return generation; }
    static synchronized long accessVersion(){ return accessVersion; }
    static synchronized String access(long revision) throws IOException {
        if(revision!=generation || access==null)throw new IOException("请等待手机恢复连接");
        return access;
    }
    private static final long COOLDOWN = 45_000L;
    private static long probeAt, generation, networkVersion;
    private static String preferredDirect;
    static boolean isDirect(Context ctx,String url) {return !url.equalsIgnoreCase(relay(ctx));}
    // The authenticated gateway can announce a changed DHCP lease. Never change what
    // binds the sealed token to the original QR, or add a remote/public destination.
    private static String announced(String address){
        try{
            if(!address.endsWith(":43773"))return null;
            String ip=new URI(origin(address,false)).getHost();
            if(ip==null||!ip.matches("(10[.]|192[.]168[.]|172[.](1[6-9]|2[0-9]|3[01])[.])[0-9.]+"))return null;
            if(!address.equals("https://"+ip+":43773"))return null;
            return address;
        }catch(Exception ignored){return null;}
    }

    private static final ExecutorService probes=Executors.newFixedThreadPool(4);
    private static FutureTask<Result> inFlight;
    private static long flightGeneration, flightNetwork;

    static synchronized void networkChanged() {
        probeAt=0;
        networkVersion++;
    }

    private static SSLSocketFactory cachedFactory;
    private static String cachedCert;

    private Link() {}

    static SharedPreferences prefs(Context ctx) {
        return ctx.getSharedPreferences("pocket",Context.MODE_PRIVATE);
    }
    static String direct(Context ctx) { return prefs(ctx).getString("direct",""); }
    static String relay(Context ctx) { return prefs(ctx).getString("relay",""); }
    static boolean isPaired(Context ctx) {
        SharedPreferences p = prefs(ctx);
        return p.getBoolean("trustedV4",false) && p.contains("sealed") && p.contains("iv") && p.contains("cert")
                && !direct(ctx).isEmpty() && p.getLong("expires",0) > System.currentTimeMillis();
    }

    // Only HTTPS origins are accepted from the scanned pairing record.
    private static String origin(String input, boolean optional) throws Exception {
        String value = input == null ? "" : input.trim();
        if (optional && value.isEmpty()) return "";
        try {
            URI uri = new URI(value).parseServerAuthority();
            String host = uri.getHost();
            int port = uri.getPort();
            if ("https".equalsIgnoreCase(uri.getScheme()) && host != null && !host.endsWith(".")
                    && !host.contains("%") && uri.getRawUserInfo() == null
                    && uri.getRawQuery() == null && uri.getRawFragment() == null
                    && ("".equals(uri.getRawPath()) || "/".equals(uri.getRawPath()))
                    && port != 0 && port <= 65535 && !uri.getRawAuthority().endsWith(":")) {
                if (host.matches("[0-9.]+") && !host.matches("(?:0|[1-9][0-9]{0,2})(?:\\.(?:0|[1-9][0-9]{0,2})){3}"))
                    throw new IllegalArgumentException();
                return "https://" + host.toLowerCase(Locale.ROOT) + (port < 0 || port == 443 ? "" : ":"+port);
            }
        } catch (IllegalArgumentException | java.net.URISyntaxException invalid) {
            // Do not echo an invalid URL: it may contain credentials.
        }
        throw new Exception("二维码中的"+(optional ? "中转" : "直连")+"地址无效，请重新扫码。");
    }

    private static synchronized SecretKey key(boolean create) throws Exception {
        KeyStore store = KeyStore.getInstance(PROVIDER);
        store.load(null);
        SecretKey existing = (SecretKey)store.getKey(KEY,null);
        if (existing != null) return existing;
        if (!create) throw new Exception("手机密钥不可用，请重新配对。");
        KeyGenerator generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES,PROVIDER);
        generator.init(new KeyGenParameterSpec.Builder(KEY,
                KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256).build());
        return generator.generateKey();
    }

    private static byte[] binding(String direct, String relay, long expires, String cert) {
        return (direct+"\n"+relay+"\n"+expires+"\n"+cert).getBytes(StandardCharsets.UTF_8);
    }

    private static SSLSocketFactory trust(String encoded) throws Exception {
        try {
            if (encoded == null || encoded.isEmpty() || encoded.length() > 16384)
                throw new IllegalArgumentException();
            byte[] der = Base64.getDecoder().decode(encoded);
            X509Certificate ca = (X509Certificate)CertificateFactory.getInstance("X.509")
                    .generateCertificate(new ByteArrayInputStream(der));
            boolean[] usage = ca.getKeyUsage();
            if (!Arrays.equals(der,ca.getEncoded()) || ca.getBasicConstraints() < 0
                    || (usage != null && (usage.length <= 5 || !usage[5])))
                throw new IllegalArgumentException();
            ca.checkValidity();
            // Empty, app-private trust store. Never add the scanned CA to any global store.
            KeyStore roots = KeyStore.getInstance(KeyStore.getDefaultType());
            roots.load(null,null);
            roots.setCertificateEntry("paired-computer",ca);
            TrustManagerFactory managers = TrustManagerFactory.getInstance(TrustManagerFactory.getDefaultAlgorithm());
            managers.init(roots);
            SSLContext tls = SSLContext.getInstance("TLS");
            tls.init(null,managers.getTrustManagers(),null);
            return tls.getSocketFactory();
        } catch (Exception e) { throw new Exception("配对证书无效或已过期，请核对手机时间并重新扫码。"); }
    }

    static synchronized String token(Context ctx) throws Exception {
        if (!isPaired(ctx)) throw new Expired();
        SharedPreferences p = prefs(ctx);
        try {
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            byte[] iv = Base64.getDecoder().decode(p.getString("iv",""));
            cipher.init(Cipher.DECRYPT_MODE,key(false),new GCMParameterSpec(128,iv));
            cipher.updateAAD(binding(direct(ctx),relay(ctx),p.getLong("expires",0),p.getString("cert","")));
            return new String(cipher.doFinal(Base64.getDecoder().decode(p.getString("sealed",""))),StandardCharsets.UTF_8);
        } catch (Exception e) { throw new Exception("无法读取配对信息，请解锁手机或重新扫码。"); }
    }

    static synchronized SSLSocketFactory factory(Context ctx) throws Exception {
        if (!isPaired(ctx)) throw new Expired();
        String cert = prefs(ctx).getString("cert","");
        if (cachedFactory == null || !cert.equals(cachedCert)) {
            token(ctx); // Authenticate the stored CA alongside the paired addresses before trusting it.
            cachedFactory = trust(cert);
            cachedCert = cert;
        }
        return cachedFactory;
    }

    static synchronized void forget(Context ctx) {
        generation++; access=null; accessVersion++;
        probeAt = 0;
        preferredDirect=null;
        cachedFactory = null;
        cachedCert = null;
        prefs(ctx).edit().remove("trustedV4").remove("sealed").remove("iv").remove("expires").remove("cert")
                .remove("direct").remove("relay").remove("eventCursor").putBoolean("watch",false).apply();
    }

    private static synchronized void ensureCurrent(long revision) throws Exception {
        if (revision != generation) throw new Exception("连接信息已更改，请重新连接。");
    }

    static void pair(Context ctx, String direct, String relay, String code, String cert) throws Exception {
        String d = origin(direct,false), r = origin(relay,true);
        if (d.equals(r)) throw new Exception("二维码中的直连和中转地址重复。");
        if (code == null || !code.matches("[A-Za-z0-9_-]{32}")) throw new Exception("二维码中的配对信息无效，请重新扫码。");
        final long revision;
        synchronized (Link.class) { revision = ++generation; }
        SSLSocketFactory tls = trust(cert);
        Cipher cipher;
        try {
            cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.ENCRYPT_MODE,key(true));
        } catch (Exception e) { throw new Exception("手机安全存储不可用，请解锁手机后再试。"); }
        ensureCurrent(revision);
        // A code is one-use. Never send it via relay, redirect or retry the POST.
        JSONObject data = request(tls,d,null,new JSONObject().put("code",code).put("protocol",4).toString(),false);
        String token = data.optString("token","");
        if(data.optInt("protocol")!=4)throw new Exception("请更新电脑端随行服务，解除旧配对后再扫码。");
        // Pairing stays valid until explicitly revoked. Marker is authenticated with the sealed secret.
        long expires = Long.MAX_VALUE;
        if (!token.matches("[A-Za-z0-9_-]{43}"))
            throw new Exception("配对凭证无效，请重新配对。");
        String sealed, iv;
        try {
            cipher.updateAAD(binding(d,r,expires,cert));
            sealed = Base64.getEncoder().encodeToString(cipher.doFinal(token.getBytes(StandardCharsets.UTF_8)));
            iv = Base64.getEncoder().encodeToString(cipher.getIV());
        } catch (Exception e) { throw new Exception("手机无法加密配对信息，请重新配对。"); }
        synchronized (Link.class) {
            ensureCurrent(revision);
            generation++; access=null;
            probeAt = 0;
            preferredDirect=null;
            cachedFactory = tls;
            cachedCert = cert;
            if (!prefs(ctx).edit().putBoolean("trustedV4",true).putString("direct",d).putString("relay",r).putLong("expires",expires)
                    .remove("eventCursor").putString("cert",cert).putString("iv",iv).putString("sealed",sealed).commit()) {
                forget(ctx);
                throw new Exception("手机无法保存配对信息，请检查存储空间。");
            }
        }
    }

    static JSONObject fetchStatus(Context ctx) throws Exception { return check(ctx).data; }
    static String connect(Context ctx) throws Exception { return check(ctx).origin; }

    private static final class Result {
        final JSONObject data;
        final String origin;
        Result(JSONObject data, String origin) { this.data = data; this.origin = origin; }
    }
    private static final class Expired extends Exception {
        Expired() { super("电脑授权已失效，请重新配对。"); }
    }

    private static Result check(Context ctx) throws Exception {
        // The foreground watcher and the visible app share any ongoing status probe.
        final FutureTask<Result> work;
        final long revision;
        synchronized (Link.class) {
            revision=generation;
            if(inFlight==null||inFlight.isDone()||revision!=flightGeneration||flightNetwork!=networkVersion) {
                flightGeneration=revision;
                flightNetwork=networkVersion;
                inFlight=new FutureTask<>(()->choose(ctx,revision));
            }
            work=inFlight;
        }
        work.run(); // FutureTask executes the request only on the first caller's worker.
        try {
            Result result=work.get();
            ensureCurrent(revision);
            return result;
        } catch(ExecutionException e) {
            if(e.getCause() instanceof Exception)throw (Exception)e.getCause();
            throw new IOException("连接暂时不可用。");
        }
    }

    private static Result choose(Context ctx,long revision) throws Exception {
        final String d,r,token;
        final SSLSocketFactory tls;
        final boolean relayFirst;
        final long version;
        synchronized (Link.class) {
            ensureCurrent(revision);
            if (!isPaired(ctx)) throw new Expired();
            version=networkVersion;
            d = preferredDirect==null?origin(direct(ctx),false):preferredDirect;
            r = origin(relay(ctx),true);
            relayFirst = !r.isEmpty() && SystemClock.elapsedRealtime() < probeAt;
            token = token(ctx);
            tls = factory(ctx);
        }
        String first=relayFirst?r:d, other=relayFirst?d:r;
        // Only the idempotent status read may race. Never retry pairing, an approval or a message.
        ExecutorCompletionService<Result> queue=new ExecutorCompletionService<>(probes);
        Future<Result> primary=queue.submit(()->new Result(request(tls,first,token,null,relayFirst),first));
        Future<Result> secondary=null;
        boolean desktopUnavailable=false;
        try {
            Future<Result> done=queue.poll(other.isEmpty()?16_000:600,TimeUnit.MILLISECONDS);
            for (int attempts=0; attempts<(other.isEmpty()?1:2); attempts++) {
                if (done==null) {
                    if (!other.isEmpty() && secondary==null)
                        secondary=queue.submit(()->new Result(request(tls,other,token,null,!relayFirst),other));
                    done=queue.poll(16,TimeUnit.SECONDS);
                    if(done==null)break;
                }
                try {
                    Result result=done.get();
                    synchronized(Link.class) {
                        ensureCurrent(revision);
                        if(!isPaired(ctx))throw new Expired();
                        String freshAccess=result.data.optString("access","");
                        if(!freshAccess.matches("[A-Za-z0-9_-]{43}"))throw new IOException("电脑未签发访问凭证");
                        result.data.remove("access");
                        if(!freshAccess.equals(access))accessVersion++;
                        access=freshAccess;
                        if(networkVersion==version) {
                            if(result.origin.equals(d))probeAt=0;
                            else if(!relayFirst)probeAt=SystemClock.elapsedRealtime()+COOLDOWN;
                            String fresh=announced(result.data.optString("direct",""));
                            if(fresh!=null&&!fresh.equals(d)&&!fresh.equals(r)){
                                preferredDirect=fresh;probeAt=0;
                            }
                        }
                    }
                    return result;
                } catch (ExecutionException problem) {
                    Throwable cause=problem.getCause();
                    if(cause instanceof Expired) {
                        synchronized(Link.class){if(revision==generation)forget(ctx);}
                        throw (Expired)cause;
                    }
                    if(cause instanceof IOException && String.valueOf(cause.getMessage()).contains("电脑天枢"))desktopUnavailable=true;
                    if(!(cause instanceof IOException)) {
                        if(cause instanceof Exception)throw (Exception)cause;
                        break;
                    }
                    done=null;
                }
            }
            if(desktopUnavailable)throw new IOException("已连到随行服务，电脑天枢暂不可用");
            throw new IOException(other.isEmpty()?"直连暂不可用。请检查电脑网络和手机连接服务。":"直连和中转均不可达，请检查电脑是否唤醒及中转状态。");
        } finally {
            primary.cancel(true);
            if(secondary!=null)secondary.cancel(true);
        }
    }

    // Only IO failures on the read-only status endpoint may trigger an alternate route.
    private static JSONObject request(SSLSocketFactory tls, String host, String token, String body, boolean viaRelay) throws Exception {
        boolean pairing = body != null;
        HttpsURLConnection conn = (HttpsURLConnection)new URL(host + (pairing ? "/pocket/pair" : "/pocket/resume")).openConnection(Proxy.NO_PROXY);
        try {
            // Keep Android's hostname verifier. Only the trust anchors change.
            conn.setSSLSocketFactory(tls);
            conn.setInstanceFollowRedirects(false);
            conn.setConnectTimeout(viaRelay ? 4800 : 2300);
            conn.setReadTimeout(pairing ? 38000 : 10000);
            conn.setUseCaches(false);
            conn.setRequestProperty("Accept","application/json");
            conn.setRequestProperty("Cache-Control","no-store");
            if (pairing) {
                byte[] bytes = body.getBytes(StandardCharsets.UTF_8);
                conn.setRequestMethod("POST");
                conn.setRequestProperty("Content-Type","application/json; charset=utf-8");
                conn.setDoOutput(true);
                conn.setFixedLengthStreamingMode(bytes.length);
                try (OutputStream out = conn.getOutputStream()) { out.write(bytes); }
            } else {
                conn.setRequestMethod("GET");
                conn.setRequestProperty("Authorization","Bearer " + token);
            }
            int status = conn.getResponseCode();
            if (!pairing && status == 401) throw new Expired();
            if (pairing && status == 426) throw new Exception("请更新手机和电脑的随行版本后重新扫码。");
            if (pairing && status == 403) throw new Exception("请将手机和电脑连到同一局域网，再扫描电脑上的二维码。");
            if (pairing && (status == 400 || status == 401 || status == 410))
                throw new Exception("二维码不正确或已过期，请扫描电脑上新生成的二维码。");
            if (status == 429) throw new Exception("请求过于频繁，请稍后再试。");
            if (status == 403) throw new Exception("电脑拒绝访问，请检查授权。");
            if (status >= 300 && status < 400) throw new Exception("已阻止地址跳转，请确认二维码来自自己的电脑。");
            if (status == 503) throw new IOException("电脑天枢暂不可用，请确认桌面端已启动");
            if (status == 408 || status >= 500) throw new IOException("服务暂不可用");
            if (status < 200 || status >= 300) throw new Exception("连接请求未通过，请检查服务状态（"+status+"）。");
            String type = conn.getContentType();
            if (type == null || !"application/json".equalsIgnoreCase(type.split(";",2)[0].trim())) throw new JSONException("type");
            int limit = pairing ? 16384 : 8 * 1024 * 1024;
            ByteArrayOutputStream bytes = new ByteArrayOutputStream();
            try (InputStream in = conn.getInputStream()) {
                byte[] buffer = new byte[8192];
                int n;
                while ((n=in.read(buffer)) != -1) {
                    if (bytes.size() + n > limit) throw new Exception("电脑返回的数据过大。");
                    bytes.write(buffer,0,n);
                }
            }
            JSONObject json = new JSONObject(bytes.toString("UTF-8"));
            if (!pairing && json.optJSONArray("threads") == null) throw new JSONException("threads");
            return json;
        } catch (JSONException invalid) {
            throw new Exception("电脑返回的数据格式错误，请检查地址和服务版本。");
        } catch (SSLException invalidCertificate) {
            throw new IOException("证书或安全连接验证失败，请核对地址和手机时间");
        } catch (IOException unavailable) {
            if(!pairing && String.valueOf(unavailable.getMessage()).startsWith("电脑天枢"))throw unavailable;
            throw new IOException(pairing ? "配对未确认，请检查电脑服务，必要时重新扫码。" : "暂不可用");
        } finally {
            conn.disconnect();
        }
    }
}
