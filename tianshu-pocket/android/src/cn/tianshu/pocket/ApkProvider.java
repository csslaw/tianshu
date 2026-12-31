package cn.tianshu.pocket;

import android.content.ContentProvider;
import android.content.ContentValues;
import android.content.Context;
import android.database.Cursor;
import android.database.MatrixCursor;
import android.net.Uri;
import android.os.ParcelFileDescriptor;
import android.provider.OpenableColumns;
import java.io.File;
import java.io.FileNotFoundException;

/** Strictly read-only provider exposing only the verified cached update APK to the system installer. */
public final class ApkProvider extends ContentProvider {
    static final Uri UPDATE_URI = Uri.parse("content://cn.tianshu.pocket.apk/update.apk");
    private static final String APK_MIME = "application/vnd.android.package-archive";
    private static final String UPDATE_PATH = "/update.apk";

    static File updateFile(Context ctx) {
        return new File(ctx.getCacheDir(), "update.apk");
    }

    @Override public boolean onCreate() { return true; }

    @Override public String getType(Uri uri) {
        return uri != null && UPDATE_PATH.equals(uri.getPath()) ? APK_MIME : null;
    }

    @Override public Cursor query(Uri uri, String[] projection, String selection, String[] selectionArgs, String sortOrder) {
        Context ctx = getContext();
        if (ctx == null || uri == null || !UPDATE_PATH.equals(uri.getPath())) return null;
        File file = updateFile(ctx);
        if (!file.isFile()) return null;
        String[] cols = projection != null && projection.length > 0
                ? projection
                : new String[]{OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE};
        MatrixCursor cursor = new MatrixCursor(cols, 1);
        Object[] row = new Object[cols.length];
        for (int i = 0; i < cols.length; i++) {
            if (OpenableColumns.DISPLAY_NAME.equals(cols[i])) row[i] = "Tianshu-Pocket-update.apk";
            else if (OpenableColumns.SIZE.equals(cols[i])) row[i] = file.length();
        }
        cursor.addRow(row);
        return cursor;
    }

    @Override public ParcelFileDescriptor openFile(Uri uri, String mode) throws FileNotFoundException {
        Context ctx = getContext();
        if (ctx == null || uri == null || !UPDATE_PATH.equals(uri.getPath()) || !"r".equals(mode)) {
            throw new FileNotFoundException("denied");
        }
        File file = updateFile(ctx);
        if (!file.isFile()) throw new FileNotFoundException("missing");
        return ParcelFileDescriptor.open(file, ParcelFileDescriptor.MODE_READ_ONLY);
    }

    @Override public Uri insert(Uri uri, ContentValues values) { throw new UnsupportedOperationException(); }
    @Override public int delete(Uri uri, String selection, String[] selectionArgs) { throw new UnsupportedOperationException(); }
    @Override public int update(Uri uri, ContentValues values, String selection, String[] selectionArgs) { throw new UnsupportedOperationException(); }
}
