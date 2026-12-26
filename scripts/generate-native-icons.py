"""Generate native launcher artwork from the canonical Adminerva brand badge.
Run only against disposable build projects. Does not touch signing or app identity.
Requires Pillow; see native workflows for pinned installation.
"""
import argparse
import json
from pathlib import Path
from xml.etree import ElementTree as ET
from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
SOURCE = ROOT / "assets/adminerva-brand-badge-192.png"
NAVY = (16, 38, 61, 255)

def image(size, fraction=0.80, opaque=True):
    src = Image.open(SOURCE).convert("RGBA")
    bounds = src.getbbox()
    if not bounds:
        raise ValueError("Brand badge is empty")
    src = src.crop(bounds)
    src.thumbnail((max(1, round(size*fraction)),)*2, Image.Resampling.LANCZOS)
    # thumbnail will not enlarge small canonical art; resize proportionally
    # for high-density OS artwork without changing the original mark.
    ratio = min(size*fraction/src.width, size*fraction/src.height)
    src = src.resize((max(1, round(src.width*ratio)), max(1, round(src.height*ratio))), Image.Resampling.LANCZOS)
    canvas = Image.new("RGBA", (size,size), NAVY if opaque else (0,0,0,0))
    canvas.alpha_composite(src, ((size-src.width)//2,(size-src.height)//2))
    return canvas

def school_channel(project):
    marker = project / "adminerva-pilot-build.json"
    return marker.is_file() and json.loads(marker.read_text(encoding="utf-8")).get("channel") in {
        "school-android", "production-android", "school-ios"
    }

def android_school_launch(res):
    # Keep the existing Capacitor launch theme and post-launch activity.
    styles = res / "values/styles.xml"
    tree = ET.parse(styles)
    launch = tree.getroot().find("./style[@name='AppTheme.NoActionBarLaunch']")
    if launch is None or launch.get("parent") != "Theme.SplashScreen":
        raise ValueError("Unexpected Android launch theme")
    if tree.getroot().find("./style[@name='AppTheme.NoActionBar']") is None:
        raise ValueError("Missing post-launch Android theme")
    folder = res / "drawable-nodpi"
    folder.mkdir(exist_ok=True)
    image(432, fraction=0.60, opaque=False).save(folder / "adminerva_launch_mark.png")
    values = {
        "windowSplashScreenBackground": "@color/adminerva_launcher_background",
        "windowSplashScreenAnimatedIcon": "@drawable/adminerva_launch_mark",
        "postSplashScreenTheme": "@style/AppTheme.NoActionBar",
    }
    for item in list(launch):
        if item.tag == "item" and item.get("name") in (set(values) | {"android:background"}):
            launch.remove(item)
    for name, value in values.items():
        ET.SubElement(launch, "item", name=name).text = value
    tree.write(styles, encoding="utf-8", xml_declaration=True)

def ios_school_launch(project):
    app = project / "ios/App/App"
    storyboard = app / "Base.lproj/LaunchScreen.storyboard"
    if not storyboard.is_file():
        raise ValueError("Missing iOS launch storyboard")
    asset = app / "Assets.xcassets/AdminervaLaunchMark.imageset"
    asset.mkdir(exist_ok=True)
    images = []
    for scale in (1, 2, 3):
        filename = f"mark-{scale}x.png"
        image(120 * scale, fraction=0.86, opaque=False).save(asset / filename)
        images.append({"filename": filename, "idiom": "universal", "scale": f"{scale}x"})
    (asset / "Contents.json").write_text(json.dumps({"images": images, "info": {"author": "xcode", "version": 1}}, indent=2)+"\n", encoding="utf-8")
    # Keep the Capacitor/Xcode document metadata (toolsVersion, device,
    # dependencies, scene and controller identity). Replace only the launch
    # view and its image resource, not the entire storyboard document.
    tree = ET.parse(storyboard)
    document = tree.getroot()
    controller = document.find(".//viewController")
    if document.get("launchScreen") != "YES" or not document.get("toolsVersion") or controller is None:
        raise ValueError("Unexpected iOS launch template")
    # Capacitor templates can use an imageView as the root view, not a
    # plain view. Both are UIKit views; retain the existing controller.
    root_views = [child for child in controller if child.get("key") == "view"
                  and child.tag in {"view", "imageView"}]
    if len(root_views) != 1:
        raise ValueError("Missing or ambiguous iOS launch view")
    old_view = root_views[0]
    replacement = ET.fromstring("""<?xml version="1.0" encoding="UTF-8"?>
<document type="com.apple.InterfaceBuilder3.CocoaTouch.Storyboard.XIB" version="3.0" targetRuntime="iOS.CocoaTouch" useAutolayout="YES" launchScreen="YES" initialViewController="avc-launch">
    <dependencies><deployment identifier="iOS"/><plugIn identifier="com.apple.InterfaceBuilder.IBCocoaTouchPlugin" version="1"/></dependencies>
    <scenes><scene sceneID="avs-launch"><objects>
        <viewController id="avc-launch" sceneMemberID="viewController">
            <view key="view" contentMode="scaleToFill" id="avv-launch">
                <rect key="frame" x="0.0" y="0.0" width="393" height="852"/>
                <autoresizingMask key="autoresizingMask" widthSizable="YES" heightSizable="YES"/>
                <subviews>
                    <imageView userInteractionEnabled="NO" contentMode="scaleAspectFit" image="AdminervaLaunchMark" translatesAutoresizingMaskIntoConstraints="NO" id="avi-mark">
                        <rect key="frame" x="136.5" y="366" width="120" height="120"/>
                        <constraints><constraint firstAttribute="width" constant="120" id="avw-mark"/><constraint firstAttribute="height" constant="120" id="avh-mark"/></constraints>
                    </imageView>
                </subviews>
                <color key="backgroundColor" red="0.062745098" green="0.149019608" blue="0.239215686" alpha="1" colorSpace="custom" customColorSpace="sRGB"/>
                <constraints><constraint firstItem="avi-mark" firstAttribute="centerX" secondItem="avv-launch" secondAttribute="centerX" id="avx-mark"/><constraint firstItem="avi-mark" firstAttribute="centerY" secondItem="avv-launch" secondAttribute="centerY" id="avy-mark"/></constraints>
            </view>
        </viewController>
        <placeholder placeholderIdentifier="IBFirstResponder" id="avf-launch" sceneMemberID="firstResponder"/>
    </objects></scene></scenes>
    <resources><image name="AdminervaLaunchMark" width="120" height="120"/></resources>
</document>
""")
    new_view = replacement.find(".//viewController/view")
    controller.remove(old_view)
    controller.append(new_view)
    resources = document.find("resources")
    if resources is None:
        resources = ET.SubElement(document, "resources")
    for element in list(resources):
        if element.tag == "image" and element.get("name") in {"Splash", "AdminervaLaunchMark"}:
            resources.remove(element)
    resources.append(replacement.find("./resources/image"))
    tree.write(storyboard, encoding="utf-8", xml_declaration=True)

def desktop(project):
    dest = project / "build"
    dest.mkdir(exist_ok=True)
    master = image(1024)
    master.save(dest/"icon.png")
    master.resize((256,256),Image.Resampling.LANCZOS).save(dest/"icon.ico",sizes=[(16,16),(24,24),(32,32),(48,48),(64,64),(128,128),(256,256)])
    master.save(dest/"icon.icns")
    tiles = dest/"appx"
    tiles.mkdir(exist_ok=True)
    for name, size in (("StoreLogo",50),("Square44x44Logo",44),("Square150x150Logo",150),("Square310x310Logo",310)):
        image(size).save(tiles/(name+".png"))

def android(project):
    res = project/"android/app/src/main/res"
    if not res.is_dir():
        raise ValueError("Generate the Android project before branding")
    sizes = {"mdpi":48,"hdpi":72,"xhdpi":96,"xxhdpi":144,"xxxhdpi":192}
    for density, size in sizes.items():
        folder = res/("mipmap-"+density)
        folder.mkdir(exist_ok=True)
        for name in ("ic_launcher","ic_launcher_round"):
            image(size).save(folder/(name+".png"))
        # Android adaptive-icon safe zone is 66 of 108 dp.
        image(size*108//48, fraction=0.60, opaque=False).save(folder/"ic_launcher_foreground.png")
    values=res/"values"; values.mkdir(exist_ok=True)
    (values/"adminerva_launcher.xml").write_text('<resources><color name="adminerva_launcher_background">#10263D</color></resources>\n',encoding="utf-8")
    folder=res/"mipmap-anydpi-v26"; folder.mkdir(exist_ok=True)
    for name in ("ic_launcher","ic_launcher_round"):
        (folder/(name+".xml")).write_text('<?xml version="1.0" encoding="utf-8"?>\n<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android"><background android:drawable="@color/adminerva_launcher_background"/><foreground android:drawable="@mipmap/ic_launcher_foreground"/></adaptive-icon>\n',encoding="utf-8")

    if school_channel(project):
        android_school_launch(res)

def ios(project):
    dest=project/"ios/App/App/Assets.xcassets/AppIcon.appiconset"
    if not dest.is_dir():
        raise ValueError("Generate the iOS project before branding")
    image(1024).convert("RGB").save(dest/"Adminerva-AppIcon.png")
    (dest/"Contents.json").write_text(json.dumps({"images":[{"filename":"Adminerva-AppIcon.png","idiom":"universal","platform":"ios","size":"1024x1024"}],"info":{"author":"xcode","version":1}},indent=2)+"\n",encoding="utf-8")

    if school_channel(project):
        ios_school_launch(project)

if __name__=="__main__":
    parser=argparse.ArgumentParser()
    parser.add_argument("platform", choices=("desktop","android","ios"))
    parser.add_argument("project",type=Path)
    args=parser.parse_args()
    project=args.project.resolve(strict=True)
    if not (project/"package.json").is_file():
        raise ValueError("Not an application build project")
    {"desktop":desktop,"android":android,"ios":ios}[args.platform](project)
