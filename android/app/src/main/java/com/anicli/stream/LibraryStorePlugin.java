package com.anicli.stream;

import android.content.ContentValues;
import android.content.Context;
import android.database.Cursor;
import android.database.sqlite.SQLiteDatabase;
import android.database.sqlite.SQLiteFullException;
import android.database.sqlite.SQLiteOpenHelper;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import org.json.JSONArray;
import org.json.JSONObject;

/**
 * The phone's database for the library (streamkit/src/core/libraryStore.ts): watch history and episode
 * progress, one row per title or episode, so saving a position writes one row and not the whole list.
 * What a row means is the app's business; here it is a key, a time and a text.
 *
 * It also tells the page when the app comes to the front. KeepAliveWebView keeps the page "visible"
 * for good, so the browser's own event for that never fires.
 */
@CapacitorPlugin(name = "LibraryStore")
public class LibraryStorePlugin extends Plugin {
    private static final String DB_NAME = "library.db";
    private static final long LOW_SPACE_BYTES = 1024 * 1024;
    // One per process: the activity (and with it this plugin) can be created again.
    private static SQLiteOpenHelper helper;

    private static synchronized SQLiteDatabase open(Context context) {
        if (helper == null) {
            helper = new SQLiteOpenHelper(context.getApplicationContext(), DB_NAME, null, 1) {
                @Override
                public void onCreate(SQLiteDatabase db) {
                    db.execSQL("CREATE TABLE records (collection TEXT NOT NULL, id TEXT NOT NULL, at INTEGER NOT NULL, data TEXT NOT NULL, PRIMARY KEY (collection, id))");
                }

                @Override
                public void onUpgrade(SQLiteDatabase db, int from, int to) { }

                // An older app version installed over a newer one keeps the data instead of crashing.
                @Override
                public void onDowngrade(SQLiteDatabase db, int from, int to) { }
            };
            helper.setWriteAheadLoggingEnabled(true);
        }
        return helper.getWritableDatabase();
    }

    @Override
    protected void handleOnResume() {
        super.handleOnResume();
        getBridge().triggerWindowJSEvent("streamkit:resume");
    }

    // The WebView is kept "visible" in the background (KeepAliveWebView), so the page is told when the
    // app leaves the front: the moment to finish what was waiting.
    @Override
    protected void handleOnPause() {
        super.handleOnPause();
        getBridge().triggerWindowJSEvent("streamkit:pause");
    }

    /** { collection } -> { rows: [text, ...] }, newest first. */
    @PluginMethod
    public void load(PluginCall call) {
        try {
            JSObject ret = new JSObject();
            ret.put("rows", read(getContext(), call.getString("collection", "")));
            call.resolve(ret);
        } catch (Exception e) {
            fail(call, e);
        }
    }

    static JSArray read(Context context, String collection) {
        JSArray rows = new JSArray();
        try (Cursor c = open(context).rawQuery("SELECT data FROM records WHERE collection = ? ORDER BY at DESC", new String[] { collection })) {
            while (c.moveToNext()) rows.put(c.getString(0));
        }
        return rows;
    }

    /** { ops: [{ collection, remove?: [id], put?: [{ id, at, data }] }] }: all of them, or none. */
    @PluginMethod
    public void apply(PluginCall call) {
        try {
            write(getContext(), call.getArray("ops", new JSArray()));
            call.resolve();
        } catch (Exception e) {
            fail(call, e);
        }
    }

    static void write(Context context, JSONArray ops) throws Exception {
        SQLiteDatabase db = open(context);
        db.beginTransaction();
        try {
            for (int i = 0; i < ops.length(); i++) applyOne(db, ops.getJSONObject(i));
            db.setTransactionSuccessful();
        } finally {
            db.endTransaction();
        }
    }

    private static void applyOne(SQLiteDatabase db, JSONObject op) throws Exception {
        String collection = op.getString("collection");
        JSONArray remove = op.optJSONArray("remove");
        for (int i = 0; remove != null && i < remove.length(); i++) {
            db.delete("records", "collection = ? AND id = ?", new String[] { collection, remove.getString(i) });
        }
        JSONArray put = op.optJSONArray("put");
        for (int i = 0; put != null && i < put.length(); i++) {
            JSONObject row = put.getJSONObject(i);
            ContentValues v = new ContentValues();
            v.put("collection", collection);
            v.put("id", row.getString("id"));
            v.put("at", row.optLong("at", 0));
            v.put("data", row.getString("data"));
            db.insertWithOnConflict("records", null, v, SQLiteDatabase.CONFLICT_REPLACE);
        }
    }

    /** Whether the phone has room to save anything: the browser's own storage fails without a word. */
    @PluginMethod
    public void space(PluginCall call) {
        JSObject ret = new JSObject();
        ret.put("full", lowSpace());
        call.resolve(ret);
    }

    private boolean lowSpace() {
        return getContext().getFilesDir().getUsableSpace() < LOW_SPACE_BYTES;
    }

    private void fail(PluginCall call, Exception e) {
        boolean full = e instanceof SQLiteFullException || lowSpace();
        call.reject(e.getMessage() != null ? e.getMessage() : e.toString(), full ? "STORAGE_FULL" : "STORAGE_ERROR");
    }
}
