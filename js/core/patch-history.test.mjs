/** Regression coverage: Shared navigation, account access, reporting and release infrastructure: patch history. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {publicReleases,releaseNotifications,releaseForRole} from './patch-history.mjs';
import {notificationTarget} from './notification-routing.mjs';
import {notificationVisible} from './notification-visibility.mjs';
const release={version:'2026.10.18.4',status:'published',public:true,releasedAt:'2026-10-18',title:'Review update',summary:'Public improvement',changes:[{type:'Fixed',area:'Review',text:'Clearer controls'}]};
test('prepared staging versions are not fabricated historical releases or account notices',()=>{
  const history=JSON.parse(readFileSync('patch-history.json','utf8'));
  const manifest=JSON.parse(readFileSync('site-release.json','utf8'));
  const releases=publicReleases(history,Date.parse(manifest.releasedAt+'T23:59:59+08:00'));
  assert.ok(releases.some(item=>item.version===manifest.version));
  for(const version of ['2026.10.19.1','2026.10.19.2'])assert.ok(!releaseNotifications(releases).some(notice=>notice.key==='release:'+version));
  assert.ok(releases.some(item=>item.version==='2026.10.18.4'));
});
test('only explicitly published public releases produce one notification per relevant role',()=>{
  const releases=publicReleases({releases:[release,release,{...release,version:'2026.10.18.5',public:false},{...release,version:'2026.10.18.6',status:'draft'},{...release,version:'2099.10.18.1',releasedAt:'2099-10-18'}]},Date.parse('2026-10-20'));
  assert.equal(releases.length,1);
  const [notice]=releaseNotifications(releases,'teacher');assert.equal(notice.key,'release:2026.10.18.4');assert.equal(notificationTarget(notice.target),notice.target);
  assert.equal(notificationVisible(notice,'teacher'),true);
  assert.equal(notificationVisible(notice,'admin'),true);
  assert.equal(releaseNotifications(releases,'student').length,0);
});
test('explicit audiences override legacy inference and mixed releases project per role',()=>{
  const mixed=publicReleases({releases:[{...release,changes:[
    {type:'Fixed',area:'School administration',text:'Admin-only control',audience:['admin']},
    {type:'Fixed',area:'Lesson Planner',text:'Teacher lesson fix',audience:['teacher','admin']},
    {type:'Fixed',area:'Code Playground',text:'Student coding fix',audience:['student','admin']},
    {type:'Updated',area:'Navigation',text:'Site-wide navigation fix',audience:['all']}
  ]}]},Date.parse('2026-10-20'))[0];
  assert.equal(releaseForRole(mixed,'teacher').changes.length,2);
  assert.equal(releaseForRole(mixed,'student').changes.length,2);
  assert.equal(releaseForRole(mixed,'admin').changes.length,4);
  assert.deepEqual(mixed.changes[0].audience,['admin']);
});
test('public projection excludes private metadata and malformed releases',()=>{
  const [result]=publicReleases({releases:[{...release,internalNotes:'not public',studentEmail:'private@example.edu'}]},Date.parse('2026-10-20'));
  assert.equal(result.internalNotes,undefined);assert.equal(result.studentEmail,undefined);
  assert.equal(publicReleases({releases:[{...release,version:'<script>'}]}).length,0);
});
test('shipped patch manifest contains only curated public fields and system labels',()=>{
  const data=JSON.parse(readFileSync('patch-history.json','utf8'));
  for(const item of data.releases){
    assert.deepEqual(Object.keys(item).sort(),['version','status','public','releasedAt','title','summary','changes',...(item.displayVersion?['displayVersion']:[]),...(item.publishedAt?['publishedAt']:[]),...(item.highlights?['highlights']:[]),...(item.development?['development']:[])].sort());
    if(item.displayVersion)assert.match(item.displayVersion,/^\d+\.\d+\.\d+$/);
    assert.equal(typeof item.public,"boolean");if(item.status==="published")assert.equal(item.public,true);assert.doesNotMatch(JSON.stringify(item),/@|api[_ -]?key|ruleset|studentId/i);
    for(const change of item.changes){
      const allowed=['area','text','type',...(change.audience?['audience']:[]),...(change.impact?['impact']:[])].sort();
      assert.deepEqual(Object.keys(change).sort(),allowed);
    }
    for(const highlight of item.highlights||[]){
      assert.deepEqual(Object.keys(highlight).sort(),['title','summary',...(highlight.audience?['audience']:[]),...(highlight.why?['why']:[]),...(highlight.media?['media']:[])].sort());
      if(highlight.media){
        assert.deepEqual(Object.keys(highlight.media).sort(),['src','alt',...(highlight.media.caption?['caption']:[]),...(highlight.media.redactions?['redactions']:[])].sort());
        assert.match(highlight.media.src,/^assets\/releases\/[A-Za-z0-9._/-]+\.(?:png|jpe?g|webp|avif)$/i);
        assert.ok(!highlight.media.src.includes('..'));
        for(const redaction of highlight.media.redactions||[]){
          assert.deepEqual(Object.keys(redaction).sort(),['x','y','width','height',...(redaction.label?['label']:[])].sort());
          for(const key of ['x','y','width','height'])assert.ok(Number.isFinite(Number(redaction[key])));
        }
      }
    }
    for(const development of item.development||[]){
      assert.deepEqual(Object.keys(development).sort(),['title','summary',...(development.audience?['audience']:[])].sort());
    }
  }
});

test('content impact includes downstream learners even for a teacher-owned grading change',()=>{
  const changes=[{
    type:'Updated',area:'Gradebook',text:'The teacher can use AI-assisted draft evaluation.',
    audience:['teacher'],impact:{
      student:'An automated tool may suggest a score. Your teacher decides and publishes the final grade.',
      teacher:'Check AI suggestions before publishing; the grade stays private until approved.'
    }
  }];
  const [published]=publicReleases({releases:[{...release,changes}]},Date.parse('2026-10-20'));
  const student=releaseForRole(published,'student');
  assert.ok(student);
  assert.equal(student.changes.length,1);
  assert.ok(student.changes[0].impact.student.includes('automated'));
  assert.equal(student.changes[0].impact.teacher,undefined);
  assert.match(releaseNotifications([published],'student')[0].body,/Your teacher decides/);
  assert.equal(releaseForRole(published,'teacher').changes[0].impact.student,undefined);
});

test('release index preserves curated source and explicit version links while deferring details',()=>{
 const page=readFileSync('patch-notes.html','utf8'),client=readFileSync('js/core/patch-notes.mjs','utf8');
 assert.match(page,/id="patchOverview"/);assert.match(client,/releases=await loadPublicReleases\(\)/);
 assert.match(client,/const disclosure=node\("details","","av-release-full"\)/);
 assert.match(client,/if\(disclosure.open\)\{buildDetails\(\)/);
 assert.match(client,/if\(linked\)expandedVersions.add\(linked.version\)/);
 assert.match(client,/field\("patchAudience"\).value="all";render\(\);release=match/);
});
