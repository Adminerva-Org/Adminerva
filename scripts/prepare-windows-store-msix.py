"""Prepare and inspect a Store-only MSIX from the existing Electron pilot.
No production publisher defaults. Synthetic packages are never distributed.
"""
import argparse
import json
import os
import re
import shutil
import xml.etree.ElementTree as ET
import zipfile
from urllib.parse import unquote
from pathlib import Path

F="http://schemas.microsoft.com/appx/manifest/foundation/windows10"
U="http://schemas.microsoft.com/appx/manifest/uap/windows10"
R="http://schemas.microsoft.com/appx/manifest/foundation/windows10/restrictedcapabilities"
ET.register_namespace("",F)
ET.register_namespace("uap",U)
ET.register_namespace("rescap",R)
def q(ns,local): return "{"+ns+"}"+local
def identities(mode):
    if mode=="fixture":
        return ("Adminerva.SyntheticFixture","CN=Adminerva Synthetic Fixture","Adminerva Synthetic Fixture")
    if os.environ.get("ADMINERVA_STORE_IDENTITY_APPROVED")!="true":
        raise ValueError("Store publisher correction and identity approval required")
    name,publisher,display=(os.environ.get(k,"") for k in ("ADMINERVA_STORE_PACKAGE_NAME","ADMINERVA_STORE_PUBLISHER","ADMINERVA_STORE_PUBLISHER_DISPLAY_NAME"))
    if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9.-]{2,49}",name) or not publisher.startswith("CN=") or len(publisher)>512 or not display.strip() or len(display)>256 or any(c in name+publisher+display for c in "\r\n\t"):
        raise ValueError("Complete Microsoft-confirmed package identity required")
    if "syntheticfixture" in name.lower() or "synthetic fixture" in (publisher+display).lower():
        raise ValueError("Synthetic identity cannot be used for Store submission")
    return name,publisher,display

def prepare(project,mode):
    name,publisher,display=identities(mode)
    version=json.loads((project/"package.json").read_text(encoding="utf-8"))["version"]
    if not re.fullmatch(r"(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)",version) or any(int(v)>65535 for v in version.split(".")):
        raise ValueError("Invalid Store package version")
    root=project/"dist-store-staging/win-unpacked"
    exe="Adminerva Desktop School Pilot.exe"
    if not (root/exe).is_file() or not (root/"resources/app.asar").is_file():
        raise ValueError("Missing staged native application")
    assets=root/"StoreAssets"
    assets.mkdir(exist_ok=False)
    for logo in ("StoreLogo.png","Square44x44Logo.png","Square150x150Logo.png"):
        shutil.copyfile(project/"build/appx"/logo,assets/logo)
    package=ET.Element(q(F,"Package"),{"IgnorableNamespaces":"uap rescap"})
    ET.SubElement(package,q(F,"Identity"),{"Name":name,"Publisher":publisher,"Version":version+".0","ProcessorArchitecture":"x64"})
    props=ET.SubElement(package,q(F,"Properties"))
    for tag,value in (("DisplayName","Adminerva"),("PublisherDisplayName",display),("Logo","StoreAssets\\StoreLogo.png")):
        ET.SubElement(props,q(F,tag)).text=value
    deps=ET.SubElement(package,q(F,"Dependencies"))
    ET.SubElement(deps,q(F,"TargetDeviceFamily"),{"Name":"Windows.Desktop","MinVersion":"10.0.19041.0","MaxVersionTested":"10.0.26100.0"})
    resources=ET.SubElement(package,q(F,"Resources"))
    ET.SubElement(resources,q(F,"Resource"),{"Language":"en-US"})
    apps=ET.SubElement(package,q(F,"Applications"))
    app=ET.SubElement(apps,q(F,"Application"),{"Id":"Adminerva","Executable":exe,"EntryPoint":"Windows.FullTrustApplication"})
    ET.SubElement(app,q(U,"VisualElements"),{"DisplayName":"Adminerva","Description":"Adminerva school workspace","BackgroundColor":"#10263D","Square150x150Logo":"StoreAssets\\Square150x150Logo.png","Square44x44Logo":"StoreAssets\\Square44x44Logo.png"})
    caps=ET.SubElement(package,q(F,"Capabilities"))
    ET.SubElement(caps,q(R,"Capability"),{"Name":"runFullTrust"})
    ET.ElementTree(package).write(root/"AppxManifest.xml",encoding="utf-8",xml_declaration=True)
    return root

def archive_parts(z):
    """OPC ZIP part names may encode spaces or other URI characters.
    Decode once; reject aliases, traversal and malformed paths rather than
    accepting an ambiguous payload. Retain the original ZIP member name.
    """
    result={}
    folded=set()
    for raw in z.namelist():
        if raw.endswith("/"):
            continue
        if re.search(r"%(?![0-9a-fA-F]{2})",raw):
            raise ValueError("Malformed package part encoding")
        # Separators must be literal, not hidden inside URI escapes.
        if re.search(r"%2f|%5c|%00",raw,re.I):
            raise ValueError("Encoded package path separator")
        name=unquote(raw,errors="strict").replace("\\","/")
        if not name or any(part in ("",".","..") for part in name.split("/")) or ":" in name or any(ord(c)<32 for c in name):
            raise ValueError("Unsafe package part path")
        if name.casefold() in folded:
            raise ValueError("Duplicate package part")
        folded.add(name.casefold())
        result[name]=raw
    return result

def verify(project,package,mode):
    name,publisher,display=identities(mode)
    version=json.loads((project/"package.json").read_text(encoding="utf-8"))["version"]+".0"
    with zipfile.ZipFile(package) as z:
        names=archive_parts(z)
        root=ET.fromstring(z.read(names["AppxManifest.xml"]))
        identity=root.find(q(F,"Identity"))
        assert identity.attrib=={"Name":name,"Publisher":publisher,"Version":version,"ProcessorArchitecture":"x64"}
        assert root.find(q(F,"Properties")).find(q(F,"PublisherDisplayName")).text==display
        assert [e.attrib["Name"] for e in root.find(q(F,"Capabilities"))]==["runFullTrust"]
        apps=root.find(q(F,"Applications"))
        assert len(apps)==1 and apps[0].attrib["EntryPoint"]=="Windows.FullTrustApplication"
        assert apps[0].attrib["Executable"]=="Adminerva Desktop School Pilot.exe"
        for required in ("AppxBlockMap.xml","Adminerva Desktop School Pilot.exe","resources/app.asar","StoreAssets/StoreLogo.png","StoreAssets/Square44x44Logo.png","StoreAssets/Square150x150Logo.png"):
            assert required in names, required
        assert "AppxSignature.p7x" not in names, "Unexpected signature in Store upload package"
        assert z.testzip() is None
    print("Store package identity, assets, capabilities and archive verified; not published.")

if __name__=="__main__":
    p=argparse.ArgumentParser()
    p.add_argument("mode",choices=("fixture","submission"))
    p.add_argument("project",type=Path)
    p.add_argument("--verify",type=Path)
    a=p.parse_args()
    if a.verify: verify(a.project,a.verify,a.mode)
    else: prepare(a.project,a.mode)
