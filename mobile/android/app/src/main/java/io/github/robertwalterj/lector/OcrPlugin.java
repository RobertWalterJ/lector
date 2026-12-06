// SPDX-License-Identifier: GPL-3.0-or-later
package io.github.robertwalterj.lector;

import android.content.Context;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Matrix;
import android.graphics.Rect;
import android.media.ExifInterface;
import android.net.Uri;
import android.util.Base64;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.google.mlkit.vision.common.InputImage;
import com.google.mlkit.vision.text.Text;
import com.google.mlkit.vision.text.TextRecognition;
import com.google.mlkit.vision.text.TextRecognizer;
import com.google.mlkit.vision.text.latin.TextRecognizerOptions;
import java.io.ByteArrayInputStream;
import java.io.File;
import java.io.InputStream;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Reads the text in a picture of a page, on the phone. Uses Google ML Kit Text Recognition v2 with the
 * Latin model that is bundled in the app: no download, no network, nothing sent to Google. The image
 * comes from a file the app owns (a page the web layer drew, or a photo the camera plugin took) or as
 * base64; nothing else on the phone can be named.
 *
 * recognize({path | base64}) resolves {width, height, text, blocks:[{text, box, lines:[{text, box, confidence}]}]}
 * where every box is {left, top, right, bottom} in pixels of the image as it was read (after any
 * camera rotation was applied), the same pixels the web layer gave.
 */
@CapacitorPlugin(name = "Ocr")
public class OcrPlugin extends Plugin {

    /** Pictures larger than this on the long side are shrunk while decoding: a phone photo is 4000+ px. */
    private static final int MAX_SIDE = 4096;
    private static final long MAX_BYTES = 40L * 1024 * 1024;

    private final ExecutorService worker = Executors.newSingleThreadExecutor();
    private TextRecognizer recognizer;

    @Override
    protected void handleOnDestroy() {
        worker.shutdownNow();
        if (recognizer != null) recognizer.close();
        super.handleOnDestroy();
    }

    @PluginMethod
    public void recognize(final PluginCall call) {
        final String path = call.getString("path");
        final String b64 = call.getString("base64");
        if ((path == null || path.isEmpty()) && (b64 == null || b64.isEmpty())) {
            call.reject("no-image");
            return;
        }
        worker.execute(() -> {
            Bitmap bmp = null;
            try {
                bmp = (b64 != null && !b64.isEmpty()) ? fromBase64(b64) : fromPath(path);
                if (bmp == null) {
                    call.reject("unreadable-image");
                    return;
                }
                final Bitmap image = bmp;
                if (recognizer == null) recognizer = TextRecognition.getClient(TextRecognizerOptions.DEFAULT_OPTIONS);
                recognizer
                    .process(InputImage.fromBitmap(image, 0))
                    .addOnSuccessListener(
                        text -> {
                            try {
                                call.resolve(toJs(text, image.getWidth(), image.getHeight()));
                            } finally {
                                image.recycle();
                            }
                        }
                    )
                    .addOnFailureListener(
                        e -> {
                            image.recycle();
                            call.reject("recognition-failed", e);
                        }
                    );
            } catch (SecurityException e) {
                if (bmp != null) bmp.recycle();
                call.reject("not-allowed");
            } catch (OutOfMemoryError e) {
                if (bmp != null) bmp.recycle();
                call.reject("too-big");
            } catch (Exception e) {
                if (bmp != null) bmp.recycle();
                call.reject("unreadable-image", e);
            }
        });
    }

    private static JSObject toJs(Text text, int width, int height) {
        JSObject out = new JSObject();
        out.put("width", width);
        out.put("height", height);
        out.put("text", text.getText());
        JSArray blocks = new JSArray();
        for (Text.TextBlock block : text.getTextBlocks()) {
            JSObject b = new JSObject();
            b.put("text", block.getText());
            b.put("box", box(block.getBoundingBox()));
            JSArray lines = new JSArray();
            for (Text.Line line : block.getLines()) {
                JSObject l = new JSObject();
                l.put("text", line.getText());
                l.put("box", box(line.getBoundingBox()));
                l.put("confidence", (double) line.getConfidence());
                lines.put(l);
            }
            b.put("lines", lines);
            blocks.put(b);
        }
        out.put("blocks", blocks);
        return out;
    }

    private static JSObject box(Rect r) {
        JSObject o = new JSObject();
        if (r == null) return o;
        o.put("left", r.left);
        o.put("top", r.top);
        o.put("right", r.right);
        o.put("bottom", r.bottom);
        return o;
    }

    private Bitmap fromBase64(String b64) throws Exception {
        int comma = b64.indexOf(',');
        if (b64.startsWith("data:") && comma > 0) b64 = b64.substring(comma + 1);
        byte[] bytes = Base64.decode(b64, Base64.DEFAULT);
        if (bytes.length > MAX_BYTES) throw new OutOfMemoryError();
        return decode(bytes, null);
    }

    private Bitmap fromPath(String path) throws Exception {
        Context ctx = getContext();
        if (path.startsWith("content://")) {
            Uri uri = Uri.parse(path);
            // Only this app's own providers (the camera plugin's photo, a file Lector shared itself).
            if (uri.getAuthority() == null || !uri.getAuthority().startsWith(ctx.getPackageName())) throw new SecurityException("authority");
            try (InputStream in = ctx.getContentResolver().openInputStream(uri)) {
                if (in == null) return null;
                java.io.ByteArrayOutputStream buf = new java.io.ByteArrayOutputStream();
                byte[] chunk = new byte[64 * 1024];
                int r;
                while ((r = in.read(chunk)) != -1) {
                    buf.write(chunk, 0, r);
                    if (buf.size() > MAX_BYTES) throw new OutOfMemoryError();
                }
                return decode(buf.toByteArray(), null);
            }
        }
        File f = new File(path.startsWith("file://") ? Uri.parse(path).getPath() : path).getCanonicalFile();
        if (!insideOwnFolders(ctx, f)) throw new SecurityException("outside app folders");
        if (!f.isFile() || f.length() > MAX_BYTES) return null;
        return decode(java.nio.file.Files.readAllBytes(f.toPath()), f.getAbsolutePath());
    }

    private static boolean insideOwnFolders(Context ctx, File f) throws Exception {
        File[] roots = { ctx.getCacheDir(), ctx.getFilesDir(), ctx.getExternalCacheDir(), ctx.getExternalFilesDir(null) };
        String p = f.getPath();
        for (File r : roots) {
            if (r == null) continue;
            String rp = r.getCanonicalPath();
            if (p.equals(rp) || p.startsWith(rp + File.separator)) return true;
        }
        return false;
    }

    /** Decodes with a sample size so the long side is at most MAX_SIDE, and turns it upright from EXIF when there is a file. */
    private static Bitmap decode(byte[] bytes, String filePathForExif) throws Exception {
        BitmapFactory.Options bounds = new BitmapFactory.Options();
        bounds.inJustDecodeBounds = true;
        BitmapFactory.decodeByteArray(bytes, 0, bytes.length, bounds);
        if (bounds.outWidth <= 0 || bounds.outHeight <= 0) return null;
        int sample = 1;
        while (Math.max(bounds.outWidth, bounds.outHeight) / sample > MAX_SIDE) sample *= 2;
        BitmapFactory.Options opts = new BitmapFactory.Options();
        opts.inSampleSize = sample;
        Bitmap bmp = BitmapFactory.decodeStream(new ByteArrayInputStream(bytes), null, opts);
        if (bmp == null) return null;
        int degrees = 0;
        try {
            ExifInterface exif = filePathForExif != null ? new ExifInterface(filePathForExif) : new ExifInterface(new ByteArrayInputStream(bytes));
            switch (exif.getAttributeInt(ExifInterface.TAG_ORIENTATION, ExifInterface.ORIENTATION_NORMAL)) {
                case ExifInterface.ORIENTATION_ROTATE_90: degrees = 90; break;
                case ExifInterface.ORIENTATION_ROTATE_180: degrees = 180; break;
                case ExifInterface.ORIENTATION_ROTATE_270: degrees = 270; break;
                default: break;
            }
        } catch (Exception ignored) {
            // No EXIF (a PNG, or a page drawn by the app): already upright.
        }
        if (degrees == 0) return bmp;
        Matrix m = new Matrix();
        m.postRotate(degrees);
        Bitmap turned = Bitmap.createBitmap(bmp, 0, 0, bmp.getWidth(), bmp.getHeight(), m, true);
        if (turned != bmp) bmp.recycle();
        return turned;
    }
}
