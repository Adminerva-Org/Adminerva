import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
const read=p=>readFileSync(new URL("../"+p,import.meta.url),"utf8");
test("phone Home dock reuses admitted navigation and has no parallel data routes",()=>{
 const nav=read("js/core/adminerva-nav.js"),css=read("css/home-layout.css");
 const dock=nav.slice(nav.indexOf("// Shared phone Home dock"),nav.indexOf("const workspaceFilter=root.querySelector",nav.indexOf("// Shared phone Home dock")));
 assert.match(dock,/phoneHome&&root.dataset.verifiedRole&&root.dataset.verifiedAccountUid/);
 for(const selector of [".av-module-switcher>summary","#av-alert-toggle",".av-account-menu>summary"])assert.ok(dock.includes(selector));
 assert.match(dock,/location.href=homeRoute/);assert.doesNotMatch(dock,/fetch\(|httpsCallable\(|collection\(/);
 assert.match(css,/\.av-phone-dock\{display:none\}/);assert.match(css,/max-width:767px/);
 assert.match(css,/safe-area-inset-bottom/);assert.match(css,/body:has\(dialog\[open\]\)/);
 for(const page of ["student-home.html","teacher-home.html"])assert.match(read(page),/home-layout\.css\?v=20261213-phone-home1/);
});
