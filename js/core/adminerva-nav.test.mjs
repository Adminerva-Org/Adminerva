/** Regression coverage for navigation destinations, page state and disclosure behavior. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import vm from 'node:vm';
import { roleHome } from './session-destination.mjs';

// Run the production information architecture in the same VM as the navigation
// fixture. The browser loads it as an async ESM chunk; the fixture supplies the
// already-resolved module so legacy synchronous DOM assertions remain meaningful.
const navigationIA = readFileSync('js/core/navigation-ia.mjs','utf8').replace(
  /^export function buildNavigationIA/m, 'function fixtureNavigationIA').replace(/^export function contextualGroupLimit/m,'function fixtureContextualGroupLimit').replace(/^export function compactPlatformNavigation/m,'function fixtureCompactPlatformNavigation').replace(/^export function /gm,'function ');
const source = readFileSync('js/core/adminerva-nav.js', 'utf8');
const forFixture = code => navigationIA + '\n' +
  code.replace(/await import\("\.\/navigation-ia\.mjs\?v=[^"]+"\)/,
    '({buildNavigationIA:fixtureNavigationIA,contextualGroupLimit:fixtureContextualGroupLimit,compactPlatformNavigation:fixtureCompactPlatformNavigation})')
    .replace(/\bimport\(/g,'fixtureImport(');
class Element {
  constructor(tag = 'div') {
    this.tagName = tag;
    this.children = []; this.dataset = {}; this.attributes = {}; this.events = {};
    this.className = ''; this.textContent = ''; this.open = false;
  }
  get childNodes(){return this.children;}
  append(...items) { for (const item of items) { item.parentNode = this; this.children.push(item); } }
  replaceChildren(...items) { this.children = []; this.append(...items); }
  setAttribute(key, value) { this.attributes[key] = value; }
  addEventListener(type, callback) { (this.events[type] ||= []).push(callback); }
  dispatch(type, event = {}) { return (this.events[type] || []).map(callback => callback({ target: this, ...event })); }
  contains(target) { return this === target || this.children.some(child => child.contains(target)); }
  querySelectorAll(query) {
    const matches = item => query === 'details' ? item.tagName === 'details'
      : query === 'details[open]' ? item.tagName === 'details' && item.open
      : query === 'a' ? item.tagName === 'a' : query === '#signOutBtn' ? item.id === 'signOutBtn' : false;
    return this.children.flatMap(child => [...(matches(child) ? [child] : []), ...child.querySelectorAll(query)]);
  }
  querySelector(query) { return query === 'summary' ? this.children.find(child => child.tagName === 'summary') : this.querySelectorAll(query)[0]; }
  closest(query) {
    if (query === '#signOutBtn' && this.id === 'signOutBtn') return this;
    if (query === 'a[data-native-account-switch]' && this.tagName === 'a' && this.dataset.nativeAccountSwitch !== undefined) return this;
    if (query === 'details[open]' && this.tagName === 'details' && this.open) return this;
    return this.parentNode?.closest(query) || null;
  }
  focus() { this.focused = true; }
}
function mount(module = 'educator', page = 'dashboard', role = 'teacher', storageThrows = false, integrations = {}) {
  const desktop = new Element(), mobile = new Element(), moduleSwitch = new Element('details');
  moduleSwitch.append(new Element('summary'), new Element());
  const root = new Element(); root.append(moduleSwitch, desktop, mobile);
  Object.assign(root.dataset, integrations.dataset || {});
  const attrs = { 'data-module': module, 'data-page': page };
  root.getAttribute = key => attrs[key];
  const originalQuery = root.querySelector.bind(root);
  root.querySelector = query => query === '#av-desktop-nav' ? desktop : query === '#av-mobile-nav' ? mobile : originalQuery(query);
  const documentEvents = {};
  const document = {
    head: new Element('head'), documentElement: new Element('html'),
    createElement: tag => new Element(tag),
    querySelectorAll: () => [],
    querySelector: query => document.head.children.find(child => query === 'link[rel="' + child.rel + '"]') || null,
    getElementById: id => id === 'adminerva-nav' ? root : document.head.children.find(child => child.id === id) || null,
    addEventListener: (type, callback) => (documentEvents[type] ||= []).push(callback)
  };
  const routeByPage={xml:'student-xml-lab.html',practice:'student-practice.html',ide:'student-playground.html',
    'studio-submissions':'studio-submissions.html',home:role==='student'?'student-home.html':'teacher-home.html',dashboard:module==='student'?'student-home.html':'teacher-home.html'};
  const pathname='/'+(routeByPage[page]||page+'.html');
  const window = {
    location: { href: 'https://adminerva.example'+pathname, pathname, search:integrations.search||'', hash:integrations.hash||'' },
    addEventListener(){},
    dispatchEvent: event => !event.defaultPrevented
  };
  class CustomEvent {
    constructor(type,options={}){this.type=type;this.cancelable=Boolean(options.cancelable);this.defaultPrevented=false;}
    preventDefault(){if(this.cancelable)this.defaultPrevented=true;}
  }
  const localStorage = { getItem: () => { if (storageThrows) throw new Error('Unavailable'); return role; } };
  const fixtureImport=()=>Promise.resolve({
    mountInformationMenu(){},mountNotificationCenter(){},mountAccountContextSwitcher(){},
    mountSiteUpdates(){},startPushSync(){},clearConnectionPreferences(){},
    departPushAccount:async()=>{},getAuth:()=>({}),signOut:async()=>{},
    switchDesktopAccount:integrations.switchDesktopAccount||(()=>{throw Error("Unexpected direct switch");})
  });
  vm.runInNewContext(forFixture(integrations.source || source), {
    document,window,location:window.location,localStorage,fixtureImport,
    URLSearchParams,CustomEvent,console:{warn(){}},...integrations
  });
  documentEvents.DOMContentLoaded[0]();
  const clickOutside = () => { for (const callback of documentEvents.click) callback({ target: new Element(), preventDefault() {} }); };
  const roleReady = role => { for (const callback of documentEvents['adminerva:role-ready'] || []) callback({ detail: { role } }); };
  return { desktop, mobile, root, moduleSwitch, clickOutside, roleReady, documentEvents, document, window };
}
const links = element => element.querySelectorAll('a');
const groupNames = element => element.children.map(group => group.children[0]?.children[0]?.textContent||group.children[0]?.textContent);

test('navigation installs analytics, the manifest and brand icons once before rendering', () => {
  const view = mount();
  assert.equal(view.document.head.children.length, 7);
  const analytics = view.document.getElementById('adminerva-analytics-script');
  assert.equal(analytics.tagName, 'script');
  assert.match(analytics.src, /^js\/core\/adminerva-analytics\.js\?v=/);
  assert.equal(analytics.defer, true);
  const prefetch=view.document.getElementById('adminerva-navigation-prefetch');
  const loadingPolish=view.document.getElementById('adminerva-loading-polish');
  assert.match(prefetch.src,/^js\/core\/navigation-prefetch\.js\?v=/);
  assert.match(loadingPolish.src,/^js\/core\/loading-polish\.js\?v=/);
  assert.equal(prefetch.defer,true);
  assert.equal(loadingPolish.defer,true);
  assert.equal(view.document.querySelector('link[rel="manifest"]').href, 'manifest.webmanifest');
  assert.equal(view.document.querySelector('link[rel="apple-touch-icon"]').href, 'assets/adminerva-touch-icon-180.png');
  assert.equal(view.document.querySelector('link[rel="apple-touch-icon"]').sizes, '180x180');
  assert.equal(view.document.querySelector('link[rel="icon"]').href, 'assets/adminerva-favicon-32.png');
  assert.equal(view.document.querySelector('link[rel="icon"]').sizes, '32x32');
  view.roleReady('superadmin');
  assert.equal(view.document.head.children.length, 7);
});

test('home is a direct link and switching workspaces is an explicit disclosure', () => {
  for (const [module, role, route] of [['lesson', 'teacher', 'teacher-home.html'], ['student', 'student', 'student-home.html']]) {
    const { root } = mount(module, 'dashboard', role);
    assert.match(root.innerHTML, new RegExp('href="' + route + '" class="av-nav-home'));
    assert.match(root.innerHTML, /<details class="av-module-switcher relative group">/);
    assert.match(root.innerHTML, /aria-label="Switch workspace"/);
    assert.match(root.innerHTML, /<span>Workspaces<\/span>/);
    assert.doesNotMatch(root.innerHTML, /group-hover:block|onclick="window.history/);
  }
});

test('assessment authoring stays in Preparation while live assessment work is class-centered',()=>{
  const authored=mount('assessment','assessment-studio');
  const preparationGroups=groupNames(authored.desktop);
  assert.ok(preparationGroups.includes('Assessment Design ▾'));
  assert.ok(preparationGroups.includes('Plan & Prepare ▾'));
  const preparationRoutes=links(authored.desktop).map(link=>link.href);
  for(const route of ['assessment-studio.html','lesson-planner.html','presentation.html','library.html'])
    assert.ok(preparationRoutes.includes(route),'Missing preparation route '+route);
  assert.ok(!preparationRoutes.includes('users.html'));
  assert.match(authored.root.innerHTML,/href="teacher-home.html"/);
  assert.match(authored.root.innerHTML,/av-workspace-card-title">Classes<\/span>/);

  const live=mount('grading','school-gradebook','teacher',false,{dataset:{schoolTeacher:'true'}});
  const liveRoutes=links(live.desktop).map(link=>link.href);
  for(const route of [
    'teacher-classroom.html',
    'school-gradebook.html?view=submissions',
    'school-gradebook.html?view=review',
    'school-gradebook.html?view=results',
    'class-record.html'
  ])assert.ok(liveRoutes.includes(route),'Missing class-centered live assessment route '+route);
});

test('school Class Record is separate from repository grading',()=>{
  const teacher=mount('grading','class-record','teacher',false,{dataset:{schoolTeacher:'true'}});
  const routes=links(teacher.desktop).map(link=>link.href);
  assert.ok(routes.includes('class-record.html'));
  assert.ok(!routes.includes('gradebook.html'));
  assert.ok(!routes.includes('repofetch.html'));
  const schoolOnly=mount('grading','class-record','teacher',false,{dataset:{schoolTeacher:'true',v4OnlyTeacher:'true'}});
  assert.ok(links(schoolOnly.desktop).some(link=>link.href==='class-record.html'));
});

test('student and teacher active destinations are announced once per navigation surface',()=>{
  for(const [module,page,route,role] of [
    ['assessment','assessment-studio','assessment-studio.html','teacher'],
    ['preparation','lesson-planner','lesson-planner.html','teacher'],
    ['student-practice','practice','student-practice.html','student'],
    ['student-playground','ide','student-playground.html','student']
  ]){
    const {desktop,mobile,root}=mount(module,page,role);
    const seen=surface=>links(surface).filter(link=>link.attributes['aria-current']==='page').map(link=>link.href);
    assert.deepEqual(seen(desktop),[route]);
    assert.deepEqual(seen(mobile),[route]);
    assert.match(root.innerHTML,/href="(teacher-home|student-home)\.html"/);
  }
});

test('active mobile group expands without opening the entire navigation',()=>{
  const {mobile}=mount('assessment','assessment-studio','teacher');
  assert.equal(mobile.children[0]?.open,false);
  const groups=mobile.children[0].children[1].children.filter(node=>node.tagName==='details');
  assert.ok(groups.length>0);
  assert.equal(groups.filter(group=>group.open).length,1);
});

test('Teaching Resources contains preparation tools while the timetable belongs to Classes',()=>{
  const {desktop}=mount('preparation','lesson-planner','teacher');
  const groups=groupNames(desktop);
  assert.ok(groups.includes('Plan & Prepare ▾'));
  assert.ok(groups.includes('Assessment Design ▾'));
  assert.ok(!groups.includes('Schedule ▾'));
  const routes=links(desktop).map(link=>link.href);
  for(const route of ['lesson-planner.html','presentation.html','library.html','assessment-studio.html'])
    assert.ok(routes.includes(route),'Missing preparation route '+route);
  assert.ok(!routes.includes('teacher-analytics.html'));
  assert.ok(!routes.includes('schedule.html'));
  const classes=mount('teacher','teacher-classroom','teacher',false,{dataset:{schoolTeacher:'true'}});
  assert.ok(links(classes.desktop).some(link=>link.href==='schedule.html'));
});

test('student and teacher navigation never exposes platform management shortcuts',()=>{
  for(const role of ['teacher','student'])for(const module of ['assessment','preparation','student-practice']){
    const {desktop,mobile,root}=mount(module,'dashboard',role);
    const routes=[...links(desktop),...links(mobile)].map(link=>link.href);
    assert.ok(!routes.some(route=>['users.html','teacher-accounts.html','manage-sections.html','admin-analytics.html'].includes(route)));
    assert.doesNotMatch(root.innerHTML,/href="users.html"/);
  }
});

test('student classroom, games and laboratory remain distinct functional workspaces',()=>{
  const classroom=mount('student','student-assessments','student',false,{dataset:{schoolStudent:'true'}});
  const classRoutes=links(classroom.desktop).map(link=>link.href);
  for(const route of ['student-classroom.html','student-assessments.html'])assert.ok(classRoutes.includes(route));
  assert.ok(!classRoutes.includes('school-student-grades.html'));
  assert.ok(!classRoutes.includes('school-student-projects.html'));
  const progress=mount('student','school-student-grades','student',false,{dataset:{schoolStudent:'true'}});
  assert.ok(links(progress.desktop).some(link=>link.href==='school-student-grades.html'));
  const projects=mount('student','school-student-projects','student',false,{dataset:{schoolStudent:'true'}});
  assert.ok(links(projects.desktop).some(link=>link.href==='school-student-projects.html'));
  const games=mount('student-practice','practice','student');
  assert.ok(links(games.desktop).some(link=>link.href==='student-practice.html'));
  const lab=mount('student-playground','ide','student');
  for(const route of ['student-playground.html','student-xml-lab.html'])
    assert.ok(links(lab.desktop).some(link=>link.href===route));
  for(const view of [classroom,games,lab])assert.doesNotMatch(view.root.innerHTML,/href="settings.html"/);
});

test('student and teacher home links are stable, including support pages',()=>{
  for(const [module,page,role,home] of [
    ['student-home','home','student','student-home.html'],
    ['staff-home','home','teacher','teacher-home.html'],
    ['global','issues','student','student-home.html'],
    ['global','issues','teacher','teacher-home.html']
  ]){
    const {root,desktop,mobile}=mount(module,page,role);
    assert.match(root.innerHTML,new RegExp('href="'+home+'"'));
    if(page==='home'){assert.deepEqual(groupNames(desktop),['Dashboard ▾','Discover ▾','Apps & Updates ▾']);assert.equal(mobile.hidden,false);}
  }
});

test('all rendered links, including legacy grading and XML, resolve to existing pages', () => {
  for (const [module, page, role] of [
    ['student', 'dashboard', 'student'], ['student-playground', 'ide', 'student'],
    ['student-practice', 'xml', 'student'], ['educator', 'dashboard', 'teacher'],
    ['admin', 'directory', 'superadmin'], ['lesson', 'planner', 'teacher'],
    ['settings', 'settings', 'teacher'], ['global', 'issues', 'student']
  ]) {
    const { root, desktop, mobile } = mount(module, page, role);
    const routes = [...root.innerHTML.matchAll(/href="([^"]+\.html)"/g)].map(match => match[1]);
    routes.push(...links(desktop).map(link => link.href), ...links(mobile).map(link => link.href));
    for (const route of routes) assert.ok(existsSync(String(route).split(/[?#]/)[0]), module + ' links to missing route ' + route);
  }
});

test('opening a peer closes the previous disclosure and outside clicks close menus', () => {
  const { desktop, moduleSwitch, clickOutside } = mount('assessment','assessment-studio');
  const [teaching, evidence] = desktop.children;
  teaching.open = true; teaching.dispatch('toggle');
  evidence.open = true; evidence.dispatch('toggle');
  assert.equal(teaching.open, false);
  moduleSwitch.open = true; moduleSwitch.dispatch('toggle');
  assert.equal(evidence.open, false);
  clickOutside(); assert.equal(moduleSwitch.open, false);
});

test('nested mobile disclosure keeps its parent open; Escape restores summary focus', () => {
  const { root, mobile, documentEvents } = mount('grading', 'school-gradebook','teacher',false,{dataset:{schoolTeacher:'true'}});
  const outer = mobile.children[0], group = outer.children[1].children.filter(node=>node.tagName==='details')[1];
  const keydown = event => documentEvents.keydown[0]({defaultPrevented:false,...event});
  outer.open = true; outer.dispatch('toggle');
  group.open = true; group.dispatch('toggle');
  assert.equal(outer.open, true);
  let prevented = false;
  keydown({ key: 'Escape', target: group.children[1], preventDefault() { prevented = true; } });
  assert.equal(group.open, false); assert.equal(outer.open, true);
  assert.equal(group.children[0].focused, true); assert.equal(prevented, true);
  keydown({ key: 'Escape', target: outer.children[0], preventDefault() {} });
  assert.equal(outer.open, false); assert.equal(outer.children[0].focused, true);
});

test('storage failures preserve student navigation without exposing staff routes', () => {
  const { desktop, root } = mount('student-practice', 'practice', null, true);
  assert.equal(links(desktop)[0].href, 'student-practice.html');
  assert.match(root.innerHTML, /href="student-home.html"/);
  assert.doesNotMatch(root.innerHTML, /href="teacher-home.html"|href="users.html"/);
});

test('verified role changes replace stale student or teacher links without multiplying listeners',()=>{
  const view=mount('assessment','assessment-studio','student');
  const counts=()=>Object.fromEntries(Object.entries(view.documentEvents).map(([type,callbacks])=>[type,callbacks.length]));
  const before=counts();
  view.roleReady('teacher');
  assert.ok(links(view.desktop).some(link=>link.href==='assessment-studio.html'));
  view.roleReady('student');
  assert.ok(!links(view.desktop).some(link=>link.href==='repofetch.html'));
  assert.match(view.root.innerHTML,/href="student-home.html"/);
  assert.deepEqual(counts(),before);
  assert.equal(view.documentEvents.keydown.length,1);
});

test('verified V4 student settings routes use the canonical school settings surface',()=>{
  const view=mount('student','school-student-settings','student',false,{dataset:{schoolStudent:'true'}});
  const routes=links(view.desktop).map(link=>link.href);
  assert.match(view.root.innerHTML,/href="school-student-settings\.html"/);
  assert.doesNotMatch(view.root.innerHTML,/title="Account settings"[^>]+href="student-settings\.html"/);
  assert.ok(routes.includes('school-student-settings.html#connected-services'));
});

test('verified student access replaces stale teacher navigation in the same tab',()=>{
  const view=mount('student-practice','xml','teacher');
  view.roleReady('student');
  const routes=links(view.desktop).map(link=>link.href);
  assert.ok(routes.includes('student-xml-lab.html'));
  assert.ok(routes.includes('student-playground.html'));
  assert.match(view.root.innerHTML,/href="student-settings.html"/);
  assert.doesNotMatch(view.root.innerHTML,/href="settings.html"/);
  assert.ok(!routes.includes('gradebook.html'));
});

async function checkGuard({ role = 'admin', path = '/users.html', students = [], verified = true, mockRole = null, signedIn = true, teacherPreferences = null, switchDuringLookup = false } = {}) {
  const guard = readFileSync('js/core/auth-guard.js', 'utf8').replace(/^import[\s\S]*?from\s+["'][^"']+["'];?\s*/gm, '');
  let authCallback;
  const events = [], cacheCalls = [], connectionWrites = [], documentEvents = {}, nav = { dataset: {} }, storage = new Map(mockRole ? [['Adminerva_Mock_Role', mockRole]] : []);
  const user = signedIn ? { uid: 'test-user', email: 'staff@example.test', emailVerified: verified } : null;
  const auth = { currentUser: user };
  const window = { location: { pathname: path, search: '', hash: '', href: 'https://adminerva.example' + path, replace(value) { this.href = value; } }, beginLoading: () => () => {}, addEventListener() {} };
  const document = {
    body: { inert: false },
    getElementById: id => id === 'adminerva-nav' ? nav : null,
    querySelectorAll: () => [], addEventListener: (type, callback) => (documentEvents[type] ||= []).push(callback), dispatchEvent: event => events.push(event)
  };
  const context = vm.createContext({
    auth, onAuthStateChanged: (_auth, callback) => { authCallback = callback; }, signOut: async () => { cacheCalls.push('signout'); },
    activateConnectionOwner: uid => cacheCalls.push('activate:' + uid), clearConnectionPreferences: () => cacheCalls.push('clear'),
    writeConnectionPreferences: (uid, preferences) => { cacheCalls.push('hydrate:' + uid); connectionWrites.push({ uid, preferences }); },
    resolveAccountAccess: async () => {
      cacheCalls.push('resolve'); if (switchDuringLookup) auth.currentUser = { uid: 'another-account' };
      return { role, students, teachers: teacherPreferences ? [{ data: () => teacherPreferences }] : [], needsTeacherApproval: false };
    },
    window, location: window.location, URL, document, console, roleHome, rememberWorkspace() {}, CustomEvent: class { constructor(type, options) { this.type = type; this.detail = options.detail; } },
    localStorage: { getItem: key => storage.get(key), setItem: (key, value) => storage.set(key, value), removeItem: key => storage.delete(key) }
  });
  vm.runInContext(guard, context);
  // Firebase's listener starts an asynchronous access check without returning it.
  // Wait for that check, including sign-out cleanup, before inspecting the UI.
  const emitAuth = async value => {
    authCallback(value);
    for (let attempt = 0; attempt < 20 && vm.runInContext('checkingAccess', context); attempt++) await new Promise(setImmediate);
    assert.equal(vm.runInContext('checkingAccess', context), false, 'access check should settle');
  };
  await emitAuth(user);
  return { events, nav, window, storage, cacheCalls, connectionWrites, authCallback: emitAuth, documentEvents };
}

test('guard publishes verified presentation after successful admission and page authorization', async () => {
  const view = await checkGuard();
  assert.equal(view.events.length, 1);
  assert.equal(view.events[0].type, 'adminerva:role-ready');
  assert.equal(view.events[0].detail.role, 'superadmin');
  assert.equal(view.nav.dataset.verifiedRole, 'superadmin');
  assert.equal(view.nav.dataset.accountEmail, 'staff@example.test');
  assert.equal(view.storage.get('Adminerva_Role'), 'superadmin');
});

test('unauthorized, unverified and guest routes never publish successful role presentation', async () => {
  for (const options of [{ role: 'teacher' }, { verified: false }, { role: null }]) {
    const view = await checkGuard(options);
    assert.equal(view.events.length, 0);
    assert.equal(view.nav.dataset.verifiedRole, undefined);
    assert.notEqual(view.window.location.href, 'https://adminerva.example/users.html');
  }
});

test('verified staff simulation preserves the restricted student presentation', async () => {
  const view = await checkGuard({ role: 'teacher', path: '/student-practice.html', mockRole: 'student' });
  assert.equal(view.events[0].detail.role, 'student');
  assert.equal(view.storage.get('Adminerva_Role'), 'student');
  assert.match(view.nav.dataset.accountEmail, /Simulating: student/);
});

test('guard activates credential ownership before any asynchronous admission lookup', async () => {
  const view = await checkGuard();
  assert.deepEqual(view.cacheCalls.slice(0, 2), ['activate:test-user', 'resolve']);
  await view.authCallback({ uid: 'next-account', email: 'next@example.test', emailVerified: true });
  assert.equal(view.cacheCalls.at(-1), 'activate:next-account');
  assert.match(view.window.location.href, /account-changed/);
});

test('staff connections hydrate from the already-fetched own teacher profile after owner activation', async () => {
  const preferences = { githubToken: 'synthetic-own-key', geminiKey: 'synthetic-own-gemini-key', aiModel: 'saved-model', engineMode: 'cloud' };
  const view = await checkGuard({ teacherPreferences: preferences });
  assert.deepEqual(view.cacheCalls.slice(0, 3), ['activate:test-user', 'resolve', 'hydrate:test-user']);
  assert.equal(view.connectionWrites.length, 1);
  assert.equal(view.connectionWrites[0].uid, 'test-user');
  assert.equal(view.connectionWrites[0].preferences, preferences);
});

test('student accounts and account changes during lookup never hydrate staff connections', async () => {
  for (const options of [{ role: null, students: [{}] }, { switchDuringLookup: true }]) {
    const view = await checkGuard({ ...options, teacherPreferences: { geminiKey: 'must-not-hydrate' } });
    assert.equal(view.connectionWrites.length, 0);
  }
});

test('guard clears cached credentials for signed-out accounts and before forced sign-out', async () => {
  const signedOut = await checkGuard({ signedIn: false });
  assert.deepEqual(signedOut.cacheCalls, ['clear']);
  const unverified = await checkGuard({ verified: false });
  assert.deepEqual(unverified.cacheCalls, ['activate:test-user', 'clear', 'signout']);
});

test('guard fallback sign-out clears credentials before calling Firebase and respects handled clicks', async () => {
  const view = await checkGuard();
  const click = view.documentEvents.click[0], before = view.cacheCalls.length;
  click({ defaultPrevented: true, target: { id: 'signOutBtn' } });
  assert.equal(view.cacheCalls.length, before);
  click({ defaultPrevented: false, target: { id: 'signOutBtn' }, preventDefault() {} });
  await new Promise(setImmediate);
  assert.deepEqual(view.cacheCalls.slice(-2), ['clear', 'signout']);
});

test('navigation sign-out clears cached connection credentials before Firebase signs out', async () => {
  const calls = [];
  const injected = source
    .replace('import("https://www.gstatic.com/firebasejs/10.13.0/firebase-auth.js")', 'Promise.resolve(firebaseModule)')
    .replace(/import\("\.\/connection-cache\.mjs\?v=[^"]+"\)/, 'Promise.resolve(connectionModule)');
  const view = mount('repo', 'gradebook', 'teacher', false, {
    source: injected,
    firebaseModule: { getAuth: () => ({}), signOut: async () => calls.push('signout') },
    connectionModule: { clearConnectionPreferences: () => calls.push('clear') }
  });
  const button = new Element('button'); button.id = 'signOutBtn'; view.root.append(button);
  await Promise.all(view.root.dispatch('click', { target: button, preventDefault() {}, stopPropagation() {} }));
  assert.deepEqual(calls, ['clear', 'signout']);
  assert.equal(view.window.location.href, 'login.html');
});
test('account menu remains discoverable independently of email and role visibility',()=>{
  for(const [module,role] of [['admin','schooladmin'],['system','platformowner'],['lesson','teacher'],['student','student']]){
    const {root}=mount(module,'overview',role);
    const summary=root.innerHTML.match(/<summary class="av-account-trigger[^>]*>[\s\S]*?<\/summary>/)?.[0];
    assert.ok(summary);
    assert.match(summary,/<span>Account<\/span>/);
    assert.doesNotMatch(summary,/userEmailDisplay|av-nav-role/);
    assert.match(root.innerHTML,/href="login\.html\?switch=1"[^>]*>Switch account<\/a>/);
    assert.match(root.innerHTML,/class="av-nav-menu-panel av-account-panel[\s\S]*?id="signOutBtn"/);
    assert.equal((root.innerHTML.match(/id="signOutBtn"/g)||[]).length,1);
  }
  assert.match(source,/\.av-account-trigger\{display:flex[^}]*min-height:44px/);
  assert.match(source,/\.av-account-panel #userEmailDisplay\{display:block!important/);
  assert.match(source,/\.av-account-panel \.av-nav-role\{display:block!important/);
  assert.match(source,/mountAccountContextSwitcher\(root\)/);
});


test('workspace search shares the heading row and stacks on narrow screens',()=>{
  const {root}=mount('educator','dashboard','teacher');
  assert.match(root.innerHTML,/<div class="av-workspace-menu-head">\s*<div class="av-workspace-menu-intro">[\s\S]*?<\/div>\s*<div class="av-workspace-search">/);
  assert.match(root.innerHTML,/<label class="av-workspace-filter-label" for="av-workspace-filter">Find a workspace<\/label>/);
  assert.match(root.innerHTML,/<svg class="av-workspace-search-icon"[^>]*aria-hidden="true"/);
  assert.equal((root.innerHTML.match(/id="av-workspace-filter"/g)||[]).length,1);
  assert.match(source,/\.av-workspace-menu-head\{display:grid;grid-template-columns:minmax\(0,1fr\) minmax\(0,22rem\);align-items:center/);
  assert.match(source,/@media\(max-width:639px\)\{\s*#adminerva-nav \.av-workspace-menu-head\{grid-template-columns:minmax\(0,1fr\)/);
});


test('native account switch honors the Studio save guard and closes the current host before switching',async()=>{
  for(const kind of ['desktop','android','ios']){
    const calls=[];
    const view=mount('student','ide','student',false);
    const button=new Element('button');button.id='signOutBtn';view.root.append(button);
    const link=new Element('a');link.dataset.nativeAccountSwitch='';view.root.append(link);
    view.window.adminervaClient={kind,protocol:1,reportSignedOut:async()=>{calls.push('host-closed');return true;}};
    view.window.location.replace=url=>calls.push(url);
    view.window.dispatchEvent=event=>{assert.equal(event.type,'adminerva:before-signout');return false;};
    let prevented=0;
    const click=()=>Promise.all(view.root.dispatch('click',{target:link,preventDefault(){prevented++;},stopPropagation(){}}));
    await click();assert.equal(prevented,1);assert.deepEqual(calls,[]);assert.match(button.textContent,/Cloud save pending/);
    view.window.dispatchEvent=()=>true;
    await click();assert.equal(prevented,2);assert.equal(calls[0],'host-closed');
    if(kind==='desktop')assert.equal(calls[1],'guest-home.html');
    else assert.equal(calls.length,1);
  }
  const browser=mount('student','ide','student');const link=new Element('a');link.dataset.nativeAccountSwitch='';
  browser.root.append(link);let prevented=false;
  await Promise.all(browser.root.dispatch('click',{target:link,preventDefault(){prevented=true;},stopPropagation(){}}));
  assert.equal(prevented,false,'browser account switching keeps the canonical route');
});


test('current desktop uses one direct switch after save guard without guest navigation',async()=>{
 const calls=[];
 const view=mount('student','ide','student',false,{switchDesktopAccount:async(_auth,signOut)=>{assert.equal(typeof signOut,'function');calls.push('direct-switch');}});
 const button=new Element('button');button.id='signOutBtn';view.root.append(button);
 const link=new Element('a');link.dataset.nativeAccountSwitch='';view.root.append(link);
 view.window.adminervaClient={kind:'desktop',protocol:1,getSessionAccount:async()=>'uid',reportSignedOut:async()=>{calls.push('duplicate-close');return true;}};
 view.window.location.replace=url=>calls.push(url);
 view.window.dispatchEvent=()=>true;
 await Promise.all(view.root.dispatch('click',{target:link,preventDefault(){},stopPropagation(){}}));
 assert.deepEqual(calls,['direct-switch']);
});

test('platform governance compact navigation preserves management handoffs and active review',()=>{
 const view=mount('admin','platform-governance','superadmin',false,{search:'?view=security',dataset:{verifiedRole:'superadmin',verifiedAccountUid:'owner',platformAdmin:'true'}});
 const routes=links(view.desktop).map(link=>link.href);
 assert.ok(routes.includes('platform-governance.html?view=audit'));
 assert.ok(routes.includes('platform-governance.html?view=security'));
 assert.ok(routes.includes('system-users.html?workspace=platform-governance'));
 assert.ok(!routes.includes('platform-governance.html?view=budget'));
});
