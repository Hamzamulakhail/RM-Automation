#!/usr/bin/env python3
"""
Configure Android native branding, HD assets, status bar separation,
and full in-app APK auto-updater plugin for RM Automation.
"""

import os
import re
from pathlib import Path
from PIL import Image, ImageDraw, ImageFilter

ROOT = Path(__file__).resolve().parent.parent
ANDROID_DIR = ROOT / "android"
APP_DIR = ANDROID_DIR / "app"
MAIN_DIR = APP_DIR / "src" / "main"
RES_DIR = MAIN_DIR / "res"
MANIFEST_PATH = MAIN_DIR / "AndroidManifest.xml"
BUILD_GRADLE_PATH = APP_DIR / "build.gradle"
MAIN_JAVA_CANDIDATES = list((MAIN_DIR / "java").rglob("MainActivity.java"))

BG_COLOR = (9, 10, 13, 255)      # #090a0d
GLOW_COLOR = (59, 130, 246, 84)  # crisp brand blue aura
ICON_SRC = ROOT.parent / "public" / "pwa-512x512.png"


def extract_clean_logo(src: Image.Image) -> Image.Image:
    """
    Crops cleanly inside the source rounded-square icon corners so zero
    white corner pixels ever appear in launcher icons or splash drawables.
    """
    rgba = src.convert("RGBA")
    w, h = rgba.size
    # Trim a tiny 3% margin where original rounded mask could leave white edge pixels
    trim = max(2, int(round(min(w, h) * 0.03)))
    cropped = rgba.crop((trim, trim, w - trim, h - trim))
    # Resize high-quality square then apply razor-sharp anti-aliased circular mask
    sz = max(cropped.size)
    hi = cropped.resize((sz * 2, sz * 2), Image.Resampling.LANCZOS)
    mask = Image.new("L", (sz * 2, sz * 2), 0)
    ImageDraw.Draw(mask).ellipse([0, 0, sz * 2 - 1, sz * 2 - 1], fill=255)
    clean = Image.new("RGBA", (sz * 2, sz * 2), (0, 0, 0, 0))
    clean.paste(hi, (0, 0), mask)
    return clean.resize((sz, sz), Image.Resampling.LANCZOS)


def make_rounded_icon(clean_src: Image.Image, size: int) -> Image.Image:
    canvas = Image.new("RGBA", (size, size), BG_COLOR)
    inner_sz = int(round(size * 0.90))
    logo = clean_src.resize((inner_sz, inner_sz), Image.Resampling.LANCZOS)
    offset = (size - inner_sz) // 2
    canvas.paste(logo, (offset, offset), logo)
    # Apply clean rounded-square launcher mask
    mask = Image.new("L", (size, size), 0)
    ImageDraw.Draw(mask).rounded_rectangle(
        [0, 0, size - 1, size - 1],
        radius=int(round(size * 0.22)),
        fill=255,
    )
    out = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    out.paste(canvas, (0, 0), mask)
    return out


def make_round_icon(clean_src: Image.Image, size: int) -> Image.Image:
    canvas = Image.new("RGBA", (size, size), BG_COLOR)
    inner_sz = int(round(size * 0.90))
    logo = clean_src.resize((inner_sz, inner_sz), Image.Resampling.LANCZOS)
    offset = (size - inner_sz) // 2
    canvas.paste(logo, (offset, offset), logo)
    mask = Image.new("L", (size, size), 0)
    ImageDraw.Draw(mask).ellipse([0, 0, size - 1, size - 1], fill=255)
    out = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    out.paste(canvas, (0, 0), mask)
    return out


def make_adaptive_foreground(clean_src: Image.Image, size: int) -> Image.Image:
    # Adaptive safe zone is ~66%; fill 68% crisply with zero clipping & zero white edges
    canvas = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    inner_sz = int(round(size * 0.68))
    logo = clean_src.resize((inner_sz, inner_sz), Image.Resampling.LANCZOS)
    offset = (size - inner_sz) // 2
    canvas.paste(logo, (offset, offset), logo)
    return canvas


def make_splash(clean_src: Image.Image, width: int, height: int) -> Image.Image:
    canvas = Image.new("RGBA", (width, height), BG_COLOR)
    short = min(width, height)
    cx, cy = width // 2, height // 2

    # Soft radial blue glow
    glow = Image.new("RGBA", (width, height), (0, 0, 0, 0))
    gr = int(short * 0.34)
    ImageDraw.Draw(glow).ellipse([cx - gr, cy - gr, cx + gr, cy + gr], fill=GLOW_COLOR)
    glow = glow.filter(ImageFilter.GaussianBlur(radius=max(16, int(short * 0.14))))
    canvas = Image.alpha_composite(canvas, glow)

    # Crisp centered HD logo + subtle glowing ring
    logo_size = int(short * 0.38)
    ring_pad = max(6, int(logo_size * 0.055))
    ring_layer = Image.new("RGBA", (width, height), (0, 0, 0, 0))
    rr = logo_size // 2 + ring_pad
    ImageDraw.Draw(ring_layer).ellipse(
        [cx - rr, cy - rr, cx + rr, cy + rr],
        outline=(96, 165, 250, 150),
        width=max(2, int(short * 0.0055)),
    )
    canvas = Image.alpha_composite(canvas, ring_layer)

    logo = clean_src.resize((logo_size, logo_size), Image.Resampling.LANCZOS)
    canvas.paste(logo, (cx - logo_size // 2, cy - logo_size // 2), logo)
    return canvas.convert("RGB")


def generate_icons(clean_src: Image.Image):
    densities = {
        "mdpi": (48, 108),
        "hdpi": (72, 162),
        "xhdpi": (96, 216),
        "xxhdpi": (144, 324),
        "xxxhdpi": (192, 432),
    }
    for name, (legacy_sz, fg_sz) in densities.items():
        d = RES_DIR / f"mipmap-{name}"
        d.mkdir(parents=True, exist_ok=True)
        make_rounded_icon(clean_src, legacy_sz).save(d / "ic_launcher.png", "PNG", compress_level=3)
        make_round_icon(clean_src, legacy_sz).save(d / "ic_launcher_round.png", "PNG", compress_level=3)
        make_adaptive_foreground(clean_src, fg_sz).save(d / "ic_launcher_foreground.png", "PNG", compress_level=3)

    anydpi = RES_DIR / "mipmap-anydpi-v26"
    anydpi.mkdir(parents=True, exist_ok=True)
    adaptive_xml = """<?xml version="1.0" encoding="utf-8"?>
<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">
    <background android:drawable="@color/ic_launcher_background"/>
    <foreground android:drawable="@mipmap/ic_launcher_foreground"/>
</adaptive-icon>
"""
    (anydpi / "ic_launcher.xml").write_text(adaptive_xml, encoding="utf-8")
    (anydpi / "ic_launcher_round.xml").write_text(adaptive_xml, encoding="utf-8")

    values = RES_DIR / "values"
    values.mkdir(parents=True, exist_ok=True)
    bg_xml = """<?xml version="1.0" encoding="utf-8"?>
<resources>
    <color name="ic_launcher_background">#090a0d</color>
    <color name="status_bar_dark">#090a0d</color>
</resources>
"""
    (values / "ic_launcher_background.xml").write_text(bg_xml, encoding="utf-8")
    print("Generated crisp HD Android launcher icons (zero white edges).")


def generate_splashes(clean_src: Image.Image):
    targets = {
        "drawable": (1080, 1920),
        "drawable-port-mdpi": (480, 800),
        "drawable-port-hdpi": (720, 1280),
        "drawable-port-xhdpi": (960, 1600),
        "drawable-port-xxhdpi": (1080, 1920),
        "drawable-port-xxxhdpi": (1440, 2560),
        "drawable-land-mdpi": (800, 480),
        "drawable-land-hdpi": (1280, 720),
        "drawable-land-xhdpi": (1600, 960),
        "drawable-land-xxhdpi": (1920, 1080),
        "drawable-land-xxxhdpi": (2560, 1440),
    }
    for folder, (w, h) in targets.items():
        d = RES_DIR / folder
        d.mkdir(parents=True, exist_ok=True)
        make_splash(clean_src, w, h).save(d / "splash.png", "PNG", compress_level=3)
    print("Generated crisp HD Android splash drawables.")


def patch_styles():
    styles_path = RES_DIR / "values" / "styles.xml"
    if not styles_path.exists():
        print("styles.xml not found, skipping.")
        return

    xml = """<?xml version="1.0" encoding="utf-8"?>
<resources>
    <style name="AppTheme" parent="Theme.AppCompat.DayNight.NoActionBar">
        <item name="colorPrimary">#3b82f6</item>
        <item name="colorPrimaryDark">#090a0d</item>
        <item name="colorAccent">#3b82f6</item>
        <item name="android:windowBackground">#090a0d</item>
        <item name="android:statusBarColor">#090a0d</item>
        <item name="android:navigationBarColor">#090a0d</item>
        <item name="android:windowLightStatusBar">false</item>
        <item name="android:fitsSystemWindows">true</item>
    </style>

    <style name="AppTheme.NoActionBar" parent="AppTheme">
        <item name="windowActionBar">false</item>
        <item name="windowNoTitle">true</item>
        <item name="android:background">@null</item>
    </style>

    <style name="AppTheme.NoActionBarLaunch" parent="Theme.SplashScreen">
        <item name="windowSplashScreenBackground">#090a0d</item>
        <item name="windowSplashScreenAnimatedIcon">@mipmap/ic_launcher_foreground</item>
        <item name="postSplashScreenTheme">@style/AppTheme.NoActionBar</item>
        <item name="android:background">@drawable/splash</item>
        <item name="android:statusBarColor">#090a0d</item>
        <item name="android:navigationBarColor">#090a0d</item>
    </style>
</resources>
"""
    styles_path.write_text(xml, encoding="utf-8")

    v35_dir = RES_DIR / "values-v35"
    v35_dir.mkdir(parents=True, exist_ok=True)
    v35_xml = """<?xml version="1.0" encoding="utf-8"?>
<resources>
    <style name="AppTheme" parent="Theme.AppCompat.DayNight.NoActionBar">
        <item name="colorPrimary">#3b82f6</item>
        <item name="colorPrimaryDark">#090a0d</item>
        <item name="colorAccent">#3b82f6</item>
        <item name="android:windowBackground">#090a0d</item>
        <item name="android:statusBarColor">#090a0d</item>
        <item name="android:navigationBarColor">#090a0d</item>
        <item name="android:windowLightStatusBar">false</item>
        <item name="android:fitsSystemWindows">true</item>
        <item name="android:windowOptOutEdgeToEdgeEnforcement">true</item>
    </style>

    <style name="AppTheme.NoActionBarLaunch" parent="Theme.SplashScreen">
        <item name="windowSplashScreenBackground">#090a0d</item>
        <item name="windowSplashScreenAnimatedIcon">@mipmap/ic_launcher_foreground</item>
        <item name="postSplashScreenTheme">@style/AppTheme.NoActionBar</item>
        <item name="android:background">@drawable/splash</item>
        <item name="android:statusBarColor">#090a0d</item>
        <item name="android:navigationBarColor">#090a0d</item>
        <item name="android:windowOptOutEdgeToEdgeEnforcement">true</item>
    </style>
</resources>
"""
    (v35_dir / "styles.xml").write_text(v35_xml, encoding="utf-8")
    print("Patched styles.xml + values-v35/styles.xml.")


def patch_manifest_and_file_paths():
    xml_dir = RES_DIR / "xml"
    xml_dir.mkdir(parents=True, exist_ok=True)
    file_paths = xml_dir / "file_paths.xml"
    file_paths.write_text(
        """<?xml version="1.0" encoding="utf-8"?>
<paths xmlns:android="http://schemas.android.com/apk/res/android">
    <external-path name="my_images" path="." />
    <cache-path name="my_cache_images" path="." />
    <cache-path name="apk_updates" path="updates/" />
</paths>
""",
        encoding="utf-8",
    )

    if not MANIFEST_PATH.exists():
        print("AndroidManifest.xml not found, skipping.")
        return
    manifest = MANIFEST_PATH.read_text(encoding="utf-8")
    if "REQUEST_INSTALL_PACKAGES" not in manifest:
        manifest = manifest.replace(
            "</manifest>",
            '    <uses-permission android:name="android.permission.REQUEST_INSTALL_PACKAGES" />\n</manifest>',
        )
    MANIFEST_PATH.write_text(manifest, encoding="utf-8")
    print("Patched AndroidManifest.xml (REQUEST_INSTALL_PACKAGES) & file_paths.xml.")


def patch_build_gradle():
    if not BUILD_GRADLE_PATH.exists():
        print("app/build.gradle not found, skipping.")
        return
    gradle = BUILD_GRADLE_PATH.read_text(encoding="utf-8")
    ver_code = os.environ.get("RM_ANDROID_VERSION_CODE", "").strip()
    ver_name = os.environ.get("RM_ANDROID_VERSION_NAME", "").strip()
    if ver_code.isdigit():
        gradle = re.sub(r"versionCode\s+\d+", f"versionCode {ver_code}", gradle, count=1)
    if ver_name:
        gradle = re.sub(r'versionName\s+"[^"]+"', f'versionName "{ver_name}"', gradle, count=1)

    ks_path = os.environ.get("RM_KEYSTORE_PATH", "").strip()
    ks_pass = os.environ.get("RM_KEYSTORE_PASSWORD", "").strip()
    key_alias = os.environ.get("RM_KEY_ALIAS", "").strip()
    key_pass = os.environ.get("RM_KEY_PASSWORD", "").strip()
    if ks_path and ks_pass and key_alias and key_pass and "signingConfigs" not in gradle:
        signing_block = f"""
    signingConfigs {{
        release {{
            storeFile file("{ks_path}")
            storePassword "{ks_pass}"
            keyAlias "{key_alias}"
            keyPassword "{key_pass}"
        }}
    }}
"""
        gradle = gradle.replace("buildTypes {", signing_block + "\n    buildTypes {", 1)
        gradle = gradle.replace(
            "minifyEnabled false",
            "minifyEnabled false\n            signingConfig signingConfigs.release",
            1,
        )
    BUILD_GRADLE_PATH.write_text(gradle, encoding="utf-8")
    print(f"Patched app/build.gradle (versionCode={ver_code or 'default'}, versionName={ver_name or 'default'}).")


def write_updater_plugin_and_main_activity():
    if not MAIN_JAVA_CANDIDATES:
        print("MainActivity.java not found, skipping.")
        return
    java_path = MAIN_JAVA_CANDIDATES[0]
    original = java_path.read_text(encoding="utf-8")
    pkg_match = re.search(r"package\s+([^;]+);", original)
    pkg = pkg_match.group(1).strip() if pkg_match else "com.rmautomation.app"

    plugin_code = f"""package {pkg};

import android.content.Intent;
import android.content.pm.PackageInfo;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;
import androidx.core.content.FileProvider;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.BufferedInputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;

@CapacitorPlugin(name = "AppUpdater")
public class AppUpdaterPlugin extends Plugin {{

    @PluginMethod
    public void getInstalledVersion(PluginCall call) {{
        try {{
            PackageInfo info = getContext().getPackageManager()
                .getPackageInfo(getContext().getPackageName(), 0);
            long code = Build.VERSION.SDK_INT >= Build.VERSION_CODES.P
                ? info.getLongVersionCode()
                : info.versionCode;
            JSObject ret = new JSObject();
            ret.put("versionName", info.versionName != null ? info.versionName : "1.0.0");
            ret.put("versionCode", code);
            call.resolve(ret);
        }} catch (Exception e) {{
            call.reject("Unable to read installed version", e);
        }}
    }}

    @PluginMethod
    public void downloadAndInstall(PluginCall call) {{
        String rawUrl = call.getString("url", "");
        if (rawUrl == null || !rawUrl.startsWith("https://")) {{
            call.reject("Valid HTTPS APK URL is required");
            return;
        }}

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
                && !getContext().getPackageManager().canRequestPackageInstalls()) {{
            Intent permIntent = new Intent(
                Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                Uri.parse("package:" + getContext().getPackageName())
            );
            permIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(permIntent);
            JSObject ret = new JSObject();
            ret.put("started", false);
            ret.put("needsPermission", true);
            call.resolve(ret);
            return;
        }}

        new Thread(() -> {{
            HttpURLConnection conn = null;
            try {{
                File updateDir = new File(getContext().getCacheDir(), "updates");
                if (!updateDir.exists()) updateDir.mkdirs();
                File apkFile = new File(updateDir, "RM-Automation-latest.apk");
                if (apkFile.exists()) apkFile.delete();

                String targetUrl = rawUrl;
                int redirects = 0;
                while (redirects < 6) {{
                    URL url = new URL(targetUrl);
                    conn = (HttpURLConnection) url.openConnection();
                    conn.setInstanceFollowRedirects(false);
                    conn.setConnectTimeout(15000);
                    conn.setReadTimeout(30000);
                    conn.setRequestProperty("User-Agent", "RM-Automation-Android-Updater");
                    int code = conn.getResponseCode();
                    if (code == HttpURLConnection.HTTP_MOVED_TEMP
                            || code == HttpURLConnection.HTTP_MOVED_PERM
                            || code == HttpURLConnection.HTTP_SEE_OTHER
                            || code == 307 || code == 308) {{
                        String next = conn.getHeaderField("Location");
                        conn.disconnect();
                        if (next == null || !next.startsWith("https://")) {{
                            throw new Exception("Invalid redirect URL");
                        }}
                        targetUrl = next;
                        redirects++;
                        continue;
                    }}
                    if (code < 200 || code >= 300) {{
                        throw new Exception("Download failed (HTTP " + code + ")");
                    }}
                    break;
                }}

                long total = conn.getContentLengthLong();
                long downloaded = 0;
                int lastPct = -1;
                try (InputStream in = new BufferedInputStream(conn.getInputStream());
                     FileOutputStream out = new FileOutputStream(apkFile)) {{
                    byte[] buf = new byte[16384];
                    int n;
                    while ((n = in.read(buf)) != -1) {{
                        out.write(buf, 0, n);
                        downloaded += n;
                        if (total > 0) {{
                            int pct = (int) Math.min(100, (downloaded * 100L) / total);
                            if (pct != lastPct) {{
                                lastPct = pct;
                                JSObject evt = new JSObject();
                                evt.put("percent", pct);
                                evt.put("downloaded", downloaded);
                                evt.put("total", total);
                                notifyListeners("downloadProgress", evt);
                            }}
                        }}
                    }}
                    out.flush();
                }}

                Uri apkUri = FileProvider.getUriForFile(
                    getContext(),
                    getContext().getPackageName() + ".fileprovider",
                    apkFile
                );
                Intent installIntent = new Intent(Intent.ACTION_VIEW);
                installIntent.setDataAndType(apkUri, "application/vnd.android.package-archive");
                installIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_GRANT_READ_URI_PERMISSION);
                getContext().startActivity(installIntent);

                JSObject ret = new JSObject();
                ret.put("started", true);
                ret.put("needsPermission", false);
                call.resolve(ret);
            }} catch (Exception e) {{
                call.reject(e.getMessage() != null ? e.getMessage() : "Update failed", e);
            }} finally {{
                if (conn != null) conn.disconnect();
            }}
        }}).start();
    }}
}}
"""
    (java_path.parent / "AppUpdaterPlugin.java").write_text(plugin_code, encoding="utf-8")

    main_code = f"""package {pkg};

import android.graphics.Color;
import android.os.Bundle;
import android.view.View;
import android.view.Window;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {{
    @Override
    protected void onCreate(Bundle savedInstanceState) {{
        registerPlugin(AppUpdaterPlugin.class);
        super.onCreate(savedInstanceState);

        Window window = getWindow();
        if (window != null) {{
            WindowCompat.setDecorFitsSystemWindows(window, true);
            window.setStatusBarColor(Color.parseColor("#090a0d"));
            window.setNavigationBarColor(Color.parseColor("#090a0d"));
            window.getDecorView().setBackgroundColor(Color.parseColor("#090a0d"));
        }}

        View rootView = findViewById(android.R.id.content);
        if (rootView != null) {{
            rootView.setBackgroundColor(Color.parseColor("#090a0d"));
            ViewCompat.setOnApplyWindowInsetsListener(rootView, (v, windowInsets) -> {{
                Insets bars = windowInsets.getInsets(
                    WindowInsetsCompat.Type.systemBars() | WindowInsetsCompat.Type.displayCutout()
                );
                v.setPadding(bars.left, bars.top, bars.right, bars.bottom);
                return WindowInsetsCompat.CONSUMED;
            }});
            ViewCompat.requestApplyInsets(rootView);
        }}
    }}
}}
"""
    java_path.write_text(main_code, encoding="utf-8")
    print("Installed AppUpdaterPlugin.java & patched MainActivity.java.")


if __name__ == "__main__":
    if not RES_DIR.exists():
        raise SystemExit(f"Android res directory not found: {RES_DIR}")
    if not ICON_SRC.exists():
        raise SystemExit(f"Missing high-res icon source: {ICON_SRC}")
    clean = extract_clean_logo(Image.open(ICON_SRC))
    generate_icons(clean)
    generate_splashes(clean)
    patch_styles()
    patch_manifest_and_file_paths()
    patch_build_gradle()
    write_updater_plugin_and_main_activity()
    print("Done configuring RM Automation Android native build.")
