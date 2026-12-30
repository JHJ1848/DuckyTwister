package com.duckytwister.chat.preview;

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
import java.util.UUID;

/** No directory exports. Only single-purpose, random files with explicit per-URI grants. */
public final class TransferProvider extends ContentProvider {
    static final String AUTHORITY = "com.duckytwister.chat.preview.transfer";
    static final String APK = "application/vnd.android.package-archive";

    static File allocate(Context context, boolean apk) throws java.io.IOException {
        File folder = new File(context.getCacheDir(), "handoff");
        if (!folder.isDirectory() && !folder.mkdir()) throw new java.io.IOException();
        File file = new File(folder, UUID.randomUUID() + (apk ? ".apk" : ".jpg"));
        if (!file.createNewFile()) throw new java.io.IOException();
        return file;
    }
    static Uri uri(File file) { return new Uri.Builder().scheme("content").authority(AUTHORITY).appendPath(file.getName()).build(); }
    static void clean(Context context) {
        File[] files = new File(context.getCacheDir(), "handoff").listFiles();
        if (files == null) return;
        for (File file : files) if (file.lastModified() < System.currentTimeMillis() - 86400000L) file.delete();
    }
    private File resolve(Uri uri) {
        String name = uri.getLastPathSegment();
        if (name == null || !name.matches("[a-f0-9-]{36}\\.(jpg|apk)") || uri.getPathSegments().size() != 1 ||
                !AUTHORITY.equals(uri.getAuthority())) throw new SecurityException("Invalid handoff");
        return new File(new File(getContext().getCacheDir(), "handoff"), name);
    }
    @Override public boolean onCreate() { return true; }
    @Override public String getType(Uri uri) { return resolve(uri).getName().endsWith(".apk") ? APK : "image/jpeg"; }
    @Override public ParcelFileDescriptor openFile(Uri uri, String mode) throws FileNotFoundException {
        File file = resolve(uri);
        if (!file.isFile() || (!mode.equals("r") && !file.getName().endsWith(".jpg"))) throw new FileNotFoundException();
        return ParcelFileDescriptor.open(file, ParcelFileDescriptor.parseMode(mode));
    }
    @Override public Cursor query(Uri uri, String[] columns, String selection, String[] args, String order) {
        File file = resolve(uri);
        if (columns == null) columns = new String[]{OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE};
        MatrixCursor rows = new MatrixCursor(columns);
        MatrixCursor.RowBuilder row = rows.newRow();
        for (String key : columns) {
            if (OpenableColumns.DISPLAY_NAME.equals(key)) row.add(file.getName());
            else if (OpenableColumns.SIZE.equals(key)) row.add(file.length());
            else row.add(null);
        }
        return rows;
    }
    @Override public Uri insert(Uri uri, ContentValues values) { throw new UnsupportedOperationException(); }
    @Override public int update(Uri uri, ContentValues v, String s, String[] a) { throw new UnsupportedOperationException(); }
    @Override public int delete(Uri uri, String s, String[] a) { throw new UnsupportedOperationException(); }
}
