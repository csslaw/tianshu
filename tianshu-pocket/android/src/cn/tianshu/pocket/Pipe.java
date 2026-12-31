package cn.tianshu.pocket;
import android.content.Context;
import android.webkit.CookieManager;
import java.io.*;
import java.net.*;
import java.nio.charset.StandardCharsets;
import java.security.SecureRandom;
import java.util.*;
import java.util.concurrent.*;
import java.util.regex.Pattern;
import javax.net.ssl.*;

/** Private WebView transport. Only loopback is plaintext. Every outbound connection
 * uses the CA received by local scan, DNS/IP verification and the paired gateway. */
final class Pipe implements Closeable {
    private final ServerSocket listener;
    private final SSLSocketFactory factory;
    private final long pairingRevision;
    private final String nonce, host;
    volatile String remote;
    private final Context app;
    private final Runnable failure;
    private final Set<Socket> upgrades=Collections.newSetFromMap(new ConcurrentHashMap<Socket,Boolean>());
    private static final Pattern BUNDLE=Pattern.compile("/assets/[a-zA-Z0-9_$~.-]+-[a-zA-Z0-9_-]{8}[.](?:js|mjs|css|woff2?|otf|ttf|wasm|png|avif|webp)");
    private volatile long epoch;
    private final java.util.concurrent.atomic.AtomicLong nextReport=new java.util.concurrent.atomic.AtomicLong();

    final String local;
    private final Set<Socket> sockets=Collections.newSetFromMap(new ConcurrentHashMap<Socket,Boolean>());
    private final ExecutorService workers=Executors.newFixedThreadPool(12);
    private volatile boolean closed;

    Pipe(Context context,String chosen,Runnable onFailure) throws Exception {
        app=context.getApplicationContext();
        failure=onFailure;
        remote=chosen;
        new URL(remote);
        pairingRevision=Link.revision();
        Link.access(pairingRevision);
        factory=Link.factory(context);
        byte[] value=new byte[32];new SecureRandom().nextBytes(value);
        nonce=Base64.getUrlEncoder().withoutPadding().encodeToString(value);
        listener=new ServerSocket(0,16,InetAddress.getByName("127.0.0.1"));
        host="127.0.0.1:"+listener.getLocalPort();
        local="http://"+host;
    }
    void reroute(String next,boolean reset){
        if(closed||(!reset&&next.equalsIgnoreCase(remote)))return;
        remote=next;
        epoch++;
        // Reconnect the live event channel. Let in-flight HTTP commands finish on the old route.
        for(Socket s:upgrades)dispose(s);
    }
    private void reportFailure(){
        long now=android.os.SystemClock.elapsedRealtime(),before=nextReport.get();
        if(!closed&&now>=before&&nextReport.compareAndSet(before,now+3000))failure.run();
    }
    void start(){
        CookieManager manager=CookieManager.getInstance();
        manager.setAcceptCookie(true);
        manager.setCookie(local,"pocketView="+nonce+"; HttpOnly; Path=/; SameSite=Lax");
        new Thread(()->{
            while(!closed)try{
                Socket next=listener.accept();
                if(closed||sockets.size()>=32){dispose(next);continue;}
                sockets.add(next);
                try{workers.execute(()->handle(next));}catch(RejectedExecutionException e){dispose(next);}
            }catch(IOException stop){break;}
        },"pocket-view").start();
    }
    private void dispose(Socket s){
        if(s==null)return;
        try{s.close();}catch(IOException ignored){}
        sockets.remove(s);
        upgrades.remove(s);
    }
    public void close(){
        closed=true;
        try{listener.close();}catch(IOException ignored){}
        for(Socket s:sockets)dispose(s);
        workers.shutdownNow();
    }
    private static String line(InputStream in)throws IOException{
        ByteArrayOutputStream buf=new ByteArrayOutputStream();
        while(buf.size()<32768){
            int v=in.read();
            if(v<0)throw new EOFException();
            if(v==13){if(in.read()!=10)throw new IOException();return buf.toString("ISO-8859-1");}
            if(v==0||v==10)throw new IOException();
            buf.write(v);
        }
        throw new IOException();
    }
    private static void write(OutputStream out,String data)throws IOException{
        out.write(data.getBytes(StandardCharsets.ISO_8859_1));out.flush();
    }
    private static void stream(InputStream in,OutputStream out,long length)throws IOException{
        byte[] buf=new byte[32768];
        while(length>0){
            int count=in.read(buf,0,(int)Math.min(length,buf.length));
            if(count<0)return;
            out.write(buf,0,count);out.flush();length-=count;
        }
    }
    // Android's HTTPS pool reuses authenticated TLS sessions across the many hashed JS chunks.
    // This path is restricted to immutable static GETs, with no redirects or user API calls.
    private void bundle(OutputStream out,String path,String site) throws Exception {
        for (int attempt=0;attempt<2;attempt++) {
            if(closed||!Link.isPaired(app))return;
            boolean committed=false,consumed=false;
            HttpsURLConnection c=(HttpsURLConnection)new URL(site+path).openConnection(Proxy.NO_PROXY);
            c.setSSLSocketFactory(factory);
            c.setUseCaches(false);
            c.setConnectTimeout(Link.isDirect(app,site)?2600:5600);
            c.setReadTimeout(24000);
            c.setInstanceFollowRedirects(false);
            c.setRequestProperty("Cookie","__Host-pocket="+Link.access(pairingRevision));
            c.setRequestProperty("Accept-Encoding","gzip, identity");
            try {
                int status=c.getResponseCode();
                if(status>=300&&status<400)status=403;
                if(status<100||status>599)throw new IOException();
                if(status==401||status>=500)reportFailure();
                if(status!=200){
                    write(out,"HTTP/1.1 "+status+" Response\r\nConnection: close\r\nContent-Length: 0\r\nCache-Control: no-store\r\n\r\n");
                    return;
                }
                StringBuilder h=new StringBuilder("HTTP/1.1 200 OK\r\nConnection: close\r\n");
                for (String k:new String[]{"Content-Type","Content-Encoding","Vary","Content-Security-Policy","X-Content-Type-Options"}) {
                    String v=c.getHeaderField(k);
                    if(v!=null&&v.indexOf('\n')<0&&v.indexOf('\r')<0)h.append(k).append(": ").append(v).append("\r\n");
                }
                String length=c.getHeaderField("Content-Length");
                boolean chunked=length==null||!length.matches("[0-9]{1,12}");
                h.append(chunked?"Transfer-Encoding: chunked\r\n":"Content-Length: "+length+"\r\n");
                String cache=c.getHeaderField("Cache-Control");
                if(cache==null||!cache.contains("immutable")||cache.contains("no-store"))cache="private, no-store";
                h.append("Cache-Control: ").append(cache).append("\r\n\r\n");
                committed=true;
                write(out,h.toString());
                try(InputStream in=c.getInputStream()){
                    if(!chunked)stream(in,out,Long.MAX_VALUE);
                    else{
                        // An interrupted close-delimited response must not enter the immutable cache.
                        BufferedOutputStream chunks=new BufferedOutputStream(out,32768);
                        byte[] buf=new byte[16384];int n;
                        while((n=in.read(buf))!=-1){
                            if(n==0)continue;
                            chunks.write((Integer.toHexString(n)+"\r\n").getBytes(StandardCharsets.US_ASCII));
                            chunks.write(buf,0,n);chunks.write(13);chunks.write(10);
                        }
                        write(chunks,"0\r\n\r\n");
                    }
                }
                consumed=true;
                return;
            }catch(IOException err) {
                if(closed||committed||attempt!=0||!Link.isPaired(app))throw err;
                reportFailure();
                site=Link.connect(app);
            }finally{if(!consumed)c.disconnect();}
        }
    }
    private void handle(Socket client){
        Socket tcp=null;
        boolean upstreamPending=false;
        SSLSocket tls=null;
        try{
            if(closed)return;
            long revision=epoch;
            String site=remote;
            URL target=new URL(site);
            client.setTcpNoDelay(true);client.setSoTimeout(10000);
            BufferedInputStream in=new BufferedInputStream(client.getInputStream());
            OutputStream out=client.getOutputStream();
            String line=line(in);
            if(!line.matches("(GET|HEAD|POST) /[^ ]* HTTP/1[.]1"))return;
            String path=line.substring(line.indexOf(' ')+1,line.lastIndexOf(' '));
            StringBuilder req=new StringBuilder(line+"\r\n");
            boolean rightHost=false,valid=false,ws=false,origin=false;
            long size=-1;
            int total=0;
            for(;;){
                String h=line(in);
                if(h.isEmpty())break;
                total+=h.length();if(total>65536)return;
                int at=h.indexOf(':');if(at<1)return;
                String k=h.substring(0,at).toLowerCase(Locale.ROOT),v=h.substring(at+1).trim();
                if(!k.matches("[a-z0-9_-]+"))return;
                switch(k){
                    case "host": if(!host.equals(v)||rightHost)return;rightHost=true;continue;
                    case "origin": if(!local.equals(v)||origin)return;origin=true;continue;
                    case "sec-fetch-site": if(!v.equals("none")&&!v.equals("same-origin"))return;continue;
                    case "cookie": for(String c:v.split(";"))if(c.trim().equals("pocketView="+nonce))valid=true;continue;
                    case "content-length": if(size>=0||!v.matches("[0-9]{1,9}"))return;size=Long.parseLong(v);if(size>33554432)return;break;
                    case "upgrade": if(!v.equalsIgnoreCase("websocket"))return;ws=true;continue;
                    case "transfer-encoding":case "expect":return;
                    case "authorization":case "connection":case "proxy-connection":case "referer":continue;
                    default:break;
                }
                req.append(h).append("\r\n");
            }
            if(!rightHost||!valid||closed||(ws&&!origin)){write(out,"HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");return;}
            if(!ws&&size<=0&&line.startsWith("GET ")&&BUNDLE.matcher(path).matches()){
                bundle(out,path,site);
                return;
            }
            req.append("Host: ").append(target.getAuthority()).append("\r\n");
            if(origin)req.append("Origin: ").append(site).append("\r\n");
            req.append("Cookie: __Host-pocket=").append(Link.access(pairingRevision)).append("\r\n");
            req.append(ws?"Connection: Upgrade\r\nUpgrade: websocket\r\n\r\n":"Connection: close\r\n\r\n");
            int port=target.getPort()<0?443:target.getPort();
            tcp=new Socket();sockets.add(tcp);
            if(closed)return;
            upstreamPending=true;
            tcp.setTcpNoDelay(true);tcp.setKeepAlive(true);
            tcp.connect(new InetSocketAddress(target.getHost(),port),Link.isDirect(app,site)?2400:5500);
            tls=(SSLSocket)factory.createSocket(tcp,target.getHost(),port,true);
            SSLParameters params=tls.getSSLParameters();
            params.setEndpointIdentificationAlgorithm("HTTPS");tls.setSSLParameters(params);tls.setSoTimeout(10000);tls.startHandshake();tls.setSoTimeout(45000);
            final OutputStream upstream=tls.getOutputStream();
            write(upstream,req.toString());
            stream(in,upstream,size);
            BufferedInputStream answer=new BufferedInputStream(tls.getInputStream());
            String status=line(answer);
            upstreamPending=false;
            if(status.startsWith("HTTP/1.1 401 ")||status.startsWith("HTTP/1.1 5"))reportFailure();
            StringBuilder hdr=new StringBuilder(status+"\r\n");
            for(;;){
                String h=line(answer);
                if(h.isEmpty())break;
                if(hdr.length()>65536)return;
                if(h.regionMatches(true,0,"Set-Cookie:",0,11)||h.regionMatches(true,0,"Cache-Control:",0,14))continue;
                if(h.regionMatches(true,0,"Content-Security-Policy:",0,24))h=h.replace("wss://"+target.getAuthority(),"ws://"+host);
                hdr.append(h).append("\r\n");
            }
            write(out,hdr.append("Cache-Control: private, no-store\r\n\r\n").toString());
            if(ws&&status.startsWith("HTTP/1.1 101 ")){
                upgrades.add(tcp);
                if(closed||epoch!=revision)return;
                tls.setSoTimeout(0);client.setSoTimeout(0);
                final Socket remoteSocket=tcp;
                new Thread(()->{
                    try{stream(in,upstream,Long.MAX_VALUE);}catch(IOException ignored){}
                    finally{dispose(remoteSocket);}
                },"pocket-ws").start();
            }else tls.setSoTimeout(45000);
            stream(answer,out,Long.MAX_VALUE);
        }catch(Exception ignored){
            if(upstreamPending)reportFailure(); // Never replay a command or a websocket.
        }finally{dispose(tcp);dispose(tls);dispose(client);}
    }
}
