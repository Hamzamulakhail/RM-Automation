#!/usr/bin/env python3
"""
Configure Android native assets & system bar separation for RM Automation:
1. Generates crisp launcher icons (legacy, round, adaptive foreground) from public/pwa-512x512.png
2. Generates branded dark obsidian splash drawables (portrait & landscape)
3. Patches styles.xml and MainActivity.java so content never scrolls behind the status bar / battery / wifi icons
"""

from pathlib import Path
import re
from PIL import Image, ImageDraw, ImageFilter

ROOT = Path(__file__).resolve().parent.parent
RES_DIR = ROOT / "android" / "app" / "src" / "main" / "res"
MAIN_JAVA_CANDIDATES = list((ROOT / "android" / "app" / "src" / "main" / "java").rglob("MainActivity.java"))

BG_COLOR = (9, 10, 13, 255)      # #090a0d
GLOW_COLOR = (59, 130, 246, 78)  # subtle brand blue glow
ICON_SRC = ROOT.parent / "public" / "pwa-512x512.png"
MASKABLE_SRC = ROOT.parent / "public" / "pwa-maskable-512x512.png"


def make_rounded_icon(src: Image.Image, size: int, radius_ratio: float = 0.22) -> Image.Image:
    base = Image.new("RGBA", (size, size), BG_COLOR)
    inner = src.resize((size, size), Image.Resampling.LANCZOS).convert("RGBA")
    mask = Image.new("L", (size, size), 0)
    draw = ImageDraw.Draw(mask)
    r = int(round(size * radius_ratio))
    draw.rounded_rectangle([0, 0, size - 1, size - 1], radius=r, fill=255)
    base.paste(inner, (0, 0), mask)
    return base


def make_round_icon(src: Image.Image, size: int) -> Image.Image:
    base = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    inner = src.resize((size, size), Image.Resampling.LANCZOS).convert("RGBA")
    mask = Image.new("L", (size, size), 0)
    draw = ImageDraw.Draw(mask)
    draw.ellipse([0, 0, size - 1, size - 1], fill=255)
    base.paste(inner, (0, 0), mask)
    return base


def make_adaptive_foreground(src: Image.Image, size: int) -> Image.Image:
    canvas = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    # Keep logo inside Android's 66% adaptive safe zone with crisp padding
    inner_size = int(round(size * 0.62))
    logo = src.resize((inner_size, inner_size), Image.Resampling.LANCZOS).convert("RGBA")
    mask = Image.new("L", (inner_size, inner_size), 0)
    draw = ImageDraw.Draw(mask)
    draw.ellipse([0, 0, inner_size - 1, inner_size - 1], fill=255)
    offset = (size - inner_size) // 2
    canvas.paste(logo, (offset, offset), mask)
    return canvas


def make_splash(src: Image.Image, width: int, height: int) -> Image.Image:
    canvas = Image.new("RGBA", (width, height), BG_COLOR)
    short = min(width, height)

    # Soft centered blue aura glow
    glow_layer = Image.new("RGBA", (width, height), (0, 0, 0, 0))
    gdraw = ImageDraw.Draw(glow_layer)
    gr = int(short * 0.34)
    cx, cy = width // 2, height // 2
    gdraw.ellipse([cx - gr, cy - gr, cx + gr, cy + gr], fill=GLOW_COLOR)
    glow_layer = glow_layer.filter(ImageFilter.GaussianBlur(radius=max(12, int(short * 0.14))))
    canvas = Image.alpha_composite(canvas, glow_layer)

    # Crisp centered circular logo with thin subtle ring
    logo_size = int(short * 0.34)
    ring_pad = max(4, int(logo_size * 0.06))
    ring_layer = Image.new("RGBA", (width, height), (0, 0, 0, 0))
    rdraw = ImageDraw.Draw(ring_layer)
    rr = logo_size // 2 + ring_pad
    rdraw.ellipse(
        [cx - rr, cy - rr, cx + rr, cy + rr],
        outline=(59, 130, 246, 130),
        width=max(2, int(short * 0.006)),
    )
    canvas = Image.alpha_composite(canvas, ring_layer)

    logo = src.resize((logo_size, logo_size), Image.Resampling.LANCZOS).convert("RGBA")
    mask = Image.new("L", (logo_size, logo_size), 0)
    mdraw = ImageDraw.Draw(mask)
    mdraw.ellipse([0, 0, logo_size - 1, logo_size - 1], fill=255)
    canvas.paste(logo, (cx - logo_size // 2, cy - logo_size // 2), mask)
    return canvas.convert("RGB")


def generate_icons():
    if not ICON_SRC.exists():
        raise FileNotFoundError(f"Missing icon source: {ICON_SRC}")
    src = Image.open(ICON_SRC).convert("RGBA")
    fg_src = Image.open(MASKABLE_SRC).convert("RGBA") if MASKABLE_SRC.exists() else src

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
        make_rounded_icon(src, legacy_sz).save(d / "ic_launcher.png", "PNG")
        make_round_icon(src, legacy_sz).save(d / "ic_launcher_round.png", "PNG")
        make_adaptive_foreground(fg_src, fg_sz).save(d / "ic_launcher_foreground.png", "PNG")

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
    print("Generated Android launcher icons (legacy, round, adaptive).")


def generate_splashes():
    src = Image.open(ICON_SRC).convert("RGBA")
    targets = {
        "drawable": (720, 1280),
        "drawable-port-mdpi": (320, 480),
        "drawable-port-hdpi": (480, 800),
        "drawable-port-xhdpi": (720, 1280),
        "drawable-port-xxhdpi": (960, 1600),
        "drawable-port-xxxhdpi": (1280, 1920),
        "drawable-land-mdpi": (480, 320),
        "drawable-land-hdpi": (800, 480),
        "drawable-land-xhdpi": (1280, 720),
        "drawable-land-xxhdpi": (1600, 960),
        "drawable-land-xxxhdpi": (1920, 1280),
    }
    for folder, (w, h) in targets.items():
        d = RES_DIR / folder
        d.mkdir(parents=True, exist_ok=True)
        make_splash(src, w, h).save(d / "splash.png", "PNG", optimize=True)
    print("Generated Android branded splash drawables.")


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

    # Separate v35 override for Android 15+ edge-to-edge opt-out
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
    print("Patched Android styles.xml + values-v35/styles.xml for safe status bar separation & splash.")


def patch_main_activity():
    if not MAIN_JAVA_CANDIDATES:
        print("MainActivity.java not found, skipping.")
        return
    java_path = MAIN_JAVA_CANDIDATES[0]
    original = java_path.read_text(encoding="utf-8")
    pkg_match = re.search(r"package\s+([^;]+);", original)
    pkg = pkg_match.group(1).strip() if pkg_match else "com.rmautomation.app"

    java_code = f"""package {pkg};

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
    java_path.write_text(java_code, encoding="utf-8")
    print(f"Patched {java_path} for strict status/nav bar separation on Android 10-16.")


if __name__ == "__main__":
    if not RES_DIR.exists():
        raise SystemExit(f"Android res directory not found: {RES_DIR}")
    generate_icons()
    generate_splashes()
    patch_styles()
    patch_main_activity()
    print("Done configuring Android native branding & system bar insets.")
