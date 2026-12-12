"""Generate native launcher artwork from the canonical Adminerva brand badge.
Run only against disposable build projects. Does not touch signing or app identity.
Requires Pillow; see native workflows for pinned installation.
"""
import argparse
import json
from pathlib import Path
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

def ios(project):
    dest=project/"ios/App/App/Assets.xcassets/AppIcon.appiconset"
    if not dest.is_dir():
        raise ValueError("Generate the iOS project before branding")
    image(1024).convert("RGB").save(dest/"Adminerva-AppIcon.png")
    (dest/"Contents.json").write_text(json.dumps({"images":[{"filename":"Adminerva-AppIcon.png","idiom":"universal","platform":"ios","size":"1024x1024"}],"info":{"author":"xcode","version":1}},indent=2)+"\n",encoding="utf-8")

if __name__=="__main__":
    parser=argparse.ArgumentParser()
    parser.add_argument("platform", choices=("desktop","android","ios"))
    parser.add_argument("project",type=Path)
    args=parser.parse_args()
    project=args.project.resolve(strict=True)
    if not (project/"package.json").is_file():
        raise ValueError("Not an application build project")
    {"desktop":desktop,"android":android,"ios":ios}[args.platform](project)
