const host=document.getElementById("schoolAssessmentStudioHost");

if(host){
  const style=document.createElement("style");
  style.textContent=`
    #schoolAssessmentStudioHost{min-width:0}
    #schoolAssessmentStudioHost .tl-muted{font-size:.82rem;color:#64748b}
    #schoolAssessmentStudioHost #tl-list{display:grid;grid-template-columns:repeat(1,minmax(0,1fr));gap:1rem}
    #schoolAssessmentStudioHost .tl-row{
      display:flex;flex-direction:column;min-height:220px;padding:0;overflow:hidden;
      border:1px solid #e2e8f0;border-radius:14px;background:#fff;box-shadow:0 1px 2px #0f172a0d;
      transition:transform .15s ease,box-shadow .15s ease,border-color .15s ease
    }
    #schoolAssessmentStudioHost .tl-row:hover{transform:translateY(-1px);box-shadow:0 12px 30px #0f172a14;border-color:#cbd5e1}
    #schoolAssessmentStudioHost .tl-row>div:first-child{
      width:100%;min-height:108px;padding:1rem 1rem .9rem;background:#1e293b;color:#fff
    }
    #schoolAssessmentStudioHost .tl-row>div:first-child h3{font-size:1rem;line-height:1.35;color:#fff}
    #schoolAssessmentStudioHost .tl-row>div:first-child .tl-muted{margin-top:.4rem;color:#cbd5e1;line-height:1.45}
    #schoolAssessmentStudioHost .tl-row>.tl-actions{
      width:100%;margin-top:auto;padding:.9rem 1rem 1rem;display:flex;flex-wrap:wrap;gap:.45rem;background:#fff
    }
    #schoolAssessmentStudioHost .tl-action{
      min-height:39px;border:0;border-radius:8px;background:#2563eb;color:#fff;font:inherit;
      font-size:.78rem;font-weight:800;padding:.5rem .78rem;cursor:pointer
    }
    #schoolAssessmentStudioHost .tl-action:hover{filter:brightness(.96)}
    #schoolAssessmentStudioHost .tl-action.alt{background:#e2e8f0;color:#0f172a}
    #schoolAssessmentStudioHost .tl-action:disabled{opacity:.5;cursor:not-allowed}
    #schoolAssessmentStudioHost .tl-input{
      min-height:44px;width:100%;border:1px solid #cbd5e1;border-radius:9px;padding:.7rem .78rem;
      margin:.3rem 0 .9rem;font:inherit;background:#fff;color:#0f172a
    }
    #schoolAssessmentStudioHost textarea.tl-input{min-height:unset;resize:vertical}
    #schoolAssessmentStudioHost #tl-deploy-dialog .flatpickr-wrapper{display:block;width:100%}
    #schoolAssessmentStudioHost #tl-deploy-dialog .flatpickr-calendar.static{
      top:calc(100% + .25rem);left:0;right:auto;z-index:30
    }
    #schoolAssessmentStudioHost .tl-dialog{
      border:0;border-radius:16px;max-width:min(820px,calc(100vw - 1.25rem));width:100%;
      max-height:calc(100dvh - 1.25rem);overflow:auto;padding:0;box-shadow:0 24px 90px #02061766
    }
    #schoolAssessmentStudioHost #tl-editor-dialog.tl-choice-mode{max-width:min(1440px,calc(100vw - 2rem));width:100%}
    #schoolAssessmentStudioHost .tl-dialog::backdrop{background:#020617b8;backdrop-filter:blur(4px)}
    #schoolAssessmentStudioHost .tl-dialog-inner{padding:0;background:#f8fafc}
    #schoolAssessmentStudioHost .tl-dialog-body{padding:1rem}
    #schoolAssessmentStudioHost .tl-dialog-footer{
      position:sticky;bottom:0;display:flex;justify-content:flex-end;flex-wrap:wrap;gap:.55rem;
      border-top:1px solid #e2e8f0;background:#fff;padding:1rem
    }
    #schoolAssessmentStudioHost .tl-section{border:1px solid #e2e8f0;border-radius:12px;background:#fff;padding:1rem}
    #schoolAssessmentStudioHost .tl-section+.tl-section{margin-top:.85rem}
    #schoolAssessmentStudioHost .tl-choice-row{min-width:0;border:1px solid #cbd5e1;border-radius:12px;padding:.8rem;background:#f8fafc}
    #schoolAssessmentStudioHost .tl-choice-row legend{max-width:100%;padding:0 .35rem;color:#334155}
    #schoolAssessmentStudioHost .tl-choice-layout{display:grid;grid-template-columns:minmax(0,1fr);gap:1rem;align-items:start}
    #schoolAssessmentStudioHost .tl-choice-prompt-pane,#schoolAssessmentStudioHost .tl-choice-answer-pane{min-width:0}
    #schoolAssessmentStudioHost .tl-choice-prompt{min-height:104px;margin:.4rem 0 .65rem}
    #schoolAssessmentStudioHost .tl-choice-label{font-size:.8rem;font-weight:800;color:#334155}
    #schoolAssessmentStudioHost .tl-choice-question-actions{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:.5rem}
    #schoolAssessmentStudioHost .tl-choice-item-tools{display:flex;flex-wrap:wrap;gap:.35rem;align-items:center;min-width:0}
    #schoolAssessmentStudioHost .tl-choice-item-tools .tl-choice-ai-mode{width:auto;max-width:100%;min-height:44px;font-size:.8rem}
    #schoolAssessmentStudioHost .tl-choice-item-tools .tl-action{min-height:44px;padding:.4rem .65rem;font-size:.75rem}
    #schoolAssessmentStudioHost .tl-choice-item-tools .tl-action:disabled{opacity:.4;cursor:not-allowed}
    #schoolAssessmentStudioHost .tl-choice-points{display:flex;align-items:center;gap:.5rem;font-size:.8rem;font-weight:700}
    #schoolAssessmentStudioHost .tl-choice-points .tl-input{width:82px;margin:0;padding:.5rem}
    #schoolAssessmentStudioHost .tl-choice-options{display:grid;gap:.4rem;margin-top:.35rem}
    #schoolAssessmentStudioHost .tl-choice-option{display:grid;grid-template-columns:44px minmax(0,1fr) 44px;align-items:start;gap:.35rem;border-radius:9px}
    #schoolAssessmentStudioHost .tl-choice-option:has(input:checked){background:#ecfdf5;box-shadow:inset 0 0 0 1px #86efac}
    #schoolAssessmentStudioHost .tl-choice-option:has(input:checked) .tl-input{border-color:#16a34a}
    #schoolAssessmentStudioHost .tl-choice-remove-option{display:grid;place-items:center;min-height:44px;width:44px;border:1px solid transparent;border-radius:8px;background:transparent;color:#64748b;font-size:1.45rem;line-height:1;cursor:pointer}
    #schoolAssessmentStudioHost .tl-choice-remove-option:hover:not(:disabled){background:#fee2e2;color:#b91c1c;border-color:#fecaca}
    #schoolAssessmentStudioHost .tl-choice-remove-option:disabled{opacity:.3;cursor:not-allowed}
    #schoolAssessmentStudioHost .tl-choice-add-option{margin:.5rem 0 0 calc(44px + .35rem);width:calc(100% - 88px - .7rem);min-height:44px;border:1px dashed #94a3b8;border-radius:9px;background:#fff;color:#475569;font:inherit;font-size:.85rem;font-weight:700;text-align:left;padding:.65rem .85rem;cursor:pointer}
    #schoolAssessmentStudioHost .tl-choice-add-option:hover:not(:disabled){border-color:#2563eb;color:#1d4ed8;background:#eff6ff}
    #schoolAssessmentStudioHost .tl-choice-add-option:disabled{opacity:.5;cursor:not-allowed}
    #schoolAssessmentStudioHost .tl-choice-settings{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,230px),1fr));gap:.5rem;margin:.6rem 0 1rem}
    #schoolAssessmentStudioHost .tl-choice-setting{display:flex;align-items:flex-start;gap:.6rem;border:1px solid #cbd5e1;border-radius:9px;background:#fff;padding:.7rem;cursor:pointer;font-size:.8rem}
    #schoolAssessmentStudioHost .tl-choice-setting input{width:1.1rem;height:1.1rem;flex-shrink:0;accent-color:#2563eb;margin-top:.15rem}
    #schoolAssessmentStudioHost :is(#tl-choice-jump,#tl-identification-jump){width:min(100%,220px);margin:0;min-height:44px;padding:.45rem .7rem}
    @media(min-width:900px){#schoolAssessmentStudioHost .tl-choice-layout{grid-template-columns:minmax(0,1fr) minmax(0,1.15fr);gap:1.25rem}}
    @media(max-width:700px){#schoolAssessmentStudioHost #tl-editor-dialog.tl-choice-mode{max-width:100vw}}
    #schoolAssessmentStudioHost .tl-choice-option .tl-input{margin:.15rem 0;min-width:0}
    #schoolAssessmentStudioHost .tl-choice-option input[type=radio]{appearance:none!important;box-sizing:border-box!important;width:20px!important;height:20px!important;min-width:20px!important;min-height:20px!important;max-width:20px!important;max-height:20px!important;padding:0!important;margin:0!important;aspect-ratio:1;display:grid;place-content:center;border:1.5px solid #94a3b8;border-radius:5px;background:#fff;cursor:pointer;flex-shrink:0}
    #schoolAssessmentStudioHost .tl-choice-option input[type=radio]:checked{background:#15803d;border-color:#15803d}
    #schoolAssessmentStudioHost .tl-choice-option input[type=radio]:checked::before{content:"";display:block;width:.35rem;height:.65rem;border:solid white;border-width:0 2px 2px 0;transform:rotate(45deg)}
    #schoolAssessmentStudioHost .tl-choice-option input[type=checkbox]{width:20px!important;height:20px!important;min-width:20px!important;min-height:20px!important;max-width:20px!important;max-height:20px!important;margin:0!important;padding:0!important;accent-color:#15803d;cursor:pointer;flex-shrink:0}
    #schoolAssessmentStudioHost .tl-choice-option .tl-choice-key-target{display:flex;align-items:center;justify-content:center;width:100%;height:44px;min-height:44px;margin:.15rem 0 0;padding:0;cursor:pointer;border-radius:8px}
    #schoolAssessmentStudioHost .tl-choice-key-target:hover{background:#e2e8f0}
    #schoolAssessmentStudioHost .tl-choice-key-target:has(input:focus-visible){outline:2px solid #2563eb;outline-offset:1px}
    #schoolAssessmentStudioHost .tl-choice-option .tl-choice-remove-option{margin-top:.15rem}
    @media(forced-colors:active){#schoolAssessmentStudioHost .tl-choice-option input[type=radio]{appearance:auto!important}#schoolAssessmentStudioHost .tl-choice-option input[type=radio]:checked::before{display:none}}
    #schoolAssessmentStudioHost .tl-choice-row :is(button,input,textarea):focus-visible{outline:2px solid #2563eb;outline-offset:2px}
    #schoolAssessmentStudioHost .tl-choice-option:focus-within{border-radius:8px;background:#eaf2ff}
    #schoolAssessmentStudioHost .tl-choice-row:focus-within{border-color:#93c5fd}
    #schoolAssessmentStudioHost .tl-choice-row.tl-invalid{border-color:#dc2626;background:#fff7f7}
    #schoolAssessmentStudioHost .tl-choice-row [aria-invalid=true]{outline:2px solid #dc2626;outline-offset:1px;border-radius:6px}
    #schoolAssessmentStudioHost .tl-choice-error{color:#991b1b;font-size:.82rem;font-weight:700;margin-top:.5rem;overflow-wrap:anywhere}
    #schoolAssessmentStudioHost .tl-content-tools{min-width:0;margin:.15rem 0 .5rem}
    #schoolAssessmentStudioHost .tl-content-tools [hidden]{display:none!important}
    #schoolAssessmentStudioHost .tl-content-tabs{display:flex;align-items:center;gap:.125rem;flex-wrap:wrap}
    #schoolAssessmentStudioHost .tl-content-tab,#schoolAssessmentStudioHost .tl-content-button{display:inline-flex;align-items:center;justify-content:center;position:relative;box-sizing:border-box;min-width:40px;min-height:36px;padding:.3rem .5rem;border:1px solid transparent;border-radius:7px;background:transparent;color:#475569;font:inherit;font-size:.85rem;font-weight:700;line-height:1;cursor:pointer}
    #schoolAssessmentStudioHost .tl-content-tab svg,#schoolAssessmentStudioHost .tl-content-button svg{width:19px;height:19px;flex:none;pointer-events:none}
    #schoolAssessmentStudioHost .tl-content-tab:hover,#schoolAssessmentStudioHost .tl-content-button:hover{background:#e2e8f0}
    #schoolAssessmentStudioHost .tl-content-tab[aria-expanded=true]{color:#1d4ed8;background:#dbeafe;border-color:#93c5fd}
    #schoolAssessmentStudioHost .tl-content-tab.tl-content-used::after{content:"";position:absolute;right:5px;top:5px;width:5px;height:5px;border-radius:50%;background:currentColor}
    #schoolAssessmentStudioHost .tl-content-panel{border:1px solid #cbd5e1;border-radius:8px;padding:.4rem;background:#fff;margin:.2rem 0;min-width:0}
    #schoolAssessmentStudioHost .tl-content-message:empty{display:none}
    @media(pointer:coarse){#schoolAssessmentStudioHost .tl-content-tab,#schoolAssessmentStudioHost .tl-content-button{min-width:44px;min-height:44px}}
    #schoolAssessmentStudioHost .tl-content-toolbar{display:flex;flex-wrap:wrap;gap:.25rem;margin:.35rem 0}
    #schoolAssessmentStudioHost .tl-content-button{border-color:#e2e8f0;background:#fff}
    #schoolAssessmentStudioHost .tl-content-button:disabled{opacity:.45;cursor:not-allowed}
    #schoolAssessmentStudioHost .tl-content-tools .tl-input{margin:.25rem 0;font-size:.82rem}
    #schoolAssessmentStudioHost .tl-content-preview{padding:.6rem;border:1px solid #cbd5e1;border-radius:8px;background:white;font-size:.9rem}
    #schoolAssessmentStudioHost .tl-content-message{font-size:.72rem;color:#475569;overflow-wrap:anywhere}
    #schoolAssessmentStudioHost .tl-deploy-class:focus{outline:2px solid #2563eb;outline-offset:-2px;background:#eff6ff}
    #schoolAssessmentStudioHost .tl-dialog-footer{z-index:5}
    @media(max-width:400px){#schoolAssessmentStudioHost .tl-choice-option{grid-template-columns:36px minmax(0,1fr) 36px;gap:.2rem}
      #schoolAssessmentStudioHost .tl-choice-remove-option{width:36px;font-size:1.35rem}
      #schoolAssessmentStudioHost .tl-choice-add-option{margin-left:calc(36px + .2rem);width:calc(100% - 72px - .4rem)}
      #schoolAssessmentStudioHost .tl-choice-question-actions{align-items:flex-start}
      #schoolAssessmentStudioHost .tl-choice-row{padding:.55rem}
      #schoolAssessmentStudioHost #tl-editor-dialog .tl-section{padding:.65rem}
    }
    #schoolAssessmentStudioHost .tl-actions{display:flex;flex-wrap:wrap;gap:.5rem}
    #schoolAssessmentStudioHost [hidden]{display:none!important}
    #schoolAssessmentStudioHost #tl-list:has(.tl-deploy-overview){display:flex;flex-direction:column;gap:.85rem}
    #schoolAssessmentStudioHost .tl-deploy-overview{display:flex;flex-wrap:wrap;align-items:baseline;gap:.25rem 1rem}
    #schoolAssessmentStudioHost .tl-deploy-overview h3{font-weight:800;font-size:1rem;color:#0f172a}
    #schoolAssessmentStudioHost .tl-deploy-group,#schoolAssessmentStudioHost .tl-deploy-history{
      min-width:0;border:1px solid #cbd5e1;border-radius:13px;background:#fff;overflow:hidden
    }
    #schoolAssessmentStudioHost .tl-deploy-group-header{padding:.85rem 1rem;background:#eaf2ff}
    #schoolAssessmentStudioHost .tl-deploy-group-header{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:.65rem}
    #schoolAssessmentStudioHost .tl-deploy-group-header h3{font-size:1rem;font-weight:800;color:#0f172a}
    #schoolAssessmentStudioHost .tl-bulk-class-select{display:flex;align-items:flex-start;gap:.65rem;border:1px solid #e2e8f0;border-radius:8px;padding:.75rem;font-size:.85rem;cursor:pointer}
    #schoolAssessmentStudioHost .tl-bulk-class-select input{width:1rem;height:1rem;flex-shrink:0;margin-top:.2rem}
    #schoolAssessmentStudioHost .tl-bulk-setting-field{display:flex;align-items:center;gap:.6rem;margin-top:1rem;font-size:.9rem}
    #schoolAssessmentStudioHost .tl-bulk-setting-value{display:flex;align-items:center;gap:.6rem;margin:.6rem 0 .6rem 1.3rem;font-size:.85rem}
    #schoolAssessmentStudioHost .tl-bulk-preview-line{border-top:1px solid #e2e8f0;padding:.5rem 0;overflow-wrap:anywhere}
    #schoolAssessmentStudioHost #tl-bulk-settings-dialog .tl-section+.tl-section{margin-top:.85rem}
    #schoolAssessmentStudioHost .tl-deploy-class{padding:.85rem 1rem;border-top:1px solid #e2e8f0}
    #schoolAssessmentStudioHost .tl-deploy-class-main{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:.65rem}
    #schoolAssessmentStudioHost .tl-deploy-class-info{flex:1 1 230px;min-width:0}
    #schoolAssessmentStudioHost .tl-deploy-class-info h4{overflow-wrap:anywhere}
    #schoolAssessmentStudioHost .tl-deploy-quick,#schoolAssessmentStudioHost .tl-deploy-more-actions{display:flex;flex-wrap:wrap;gap:.4rem}
    #schoolAssessmentStudioHost .tl-deploy-class-more{margin-top:.45rem}
    #schoolAssessmentStudioHost .tl-deploy-class-more summary{display:inline-block;cursor:pointer;color:#1d4ed8;font-weight:750;font-size:.8rem}
    #schoolAssessmentStudioHost .tl-deploy-class-more[open] summary{margin-bottom:.65rem}
    #schoolAssessmentStudioHost .tl-deploy-class-more .tl-muted{margin-top:.5rem}
    #schoolAssessmentStudioHost .tl-deploy-history>summary{cursor:pointer;padding:1rem;font-weight:800}
    #schoolAssessmentStudioHost .tl-deploy-history-help{padding:0 1rem 1rem}
    #schoolAssessmentStudioHost .tl-deploy-legacy-item{border-top:1px solid #e2e8f0}
    #schoolAssessmentStudioHost .tl-deploy-legacy-item>summary{cursor:pointer;padding:.8rem 1rem;font-weight:750;overflow-wrap:anywhere}
    #schoolAssessmentStudioHost .tl-deploy-legacy-class{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:.6rem;padding:.65rem 1rem;border-top:1px solid #f1f5f9}
    #schoolAssessmentStudioHost .tl-deploy-legacy-item>.tl-deploy-more-actions{padding:1rem}
    #schoolAssessmentStudioHost .tl-deploy-notice{padding:.9rem;border-radius:10px;background:#f1f5f9;font-size:.85rem;color:#475569}
    @media(max-width:520px){
      #schoolAssessmentStudioHost .tl-deploy-quick{width:100%}
      #schoolAssessmentStudioHost .tl-deploy-class{padding:.8rem}
      #schoolAssessmentStudioHost .tl-deploy-quick .tl-action{flex:1 1 auto;text-align:center}
    }
    #schoolAssessmentStudioHost .tl-empty{
      grid-column:1/-1;border:2px dashed #cbd5e1;border-radius:14px;background:#f8fafc;
      padding:3rem 1rem;text-align:center;color:#64748b;font-size:.9rem
    }
    @media(min-width:760px){#schoolAssessmentStudioHost #tl-list{grid-template-columns:repeat(2,minmax(0,1fr))}}
    @media(min-width:1120px){#schoolAssessmentStudioHost #tl-list{grid-template-columns:repeat(3,minmax(0,1fr))}}
    @media(max-width:700px){
      #schoolAssessmentStudioHost .tl-dialog{height:calc(100dvh - .5rem);max-height:none;max-width:100vw;border-radius:16px 16px 0 0;margin:auto 0 0}
      #schoolAssessmentStudioHost .tl-dialog-body{padding:.8rem}
    }
    @media(max-width:380px){
      #schoolAssessmentStudioHost #tl-deploy-dialog .flatpickr-calendar.static{
        left:50%;margin-left:-154px
      }
    }
  `;
  document.head.append(style);

  host.innerHTML=`
    <div class="mb-4 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
      <p id="tl-status" class="text-sm text-slate-600" role="status" aria-live="polite">Checking verified school access…</p>
      <div id="tl-school-switcher" hidden class="w-full lg:w-auto lg:min-w-[230px]"></div>
    </div>

    <section id="tl-workspace" hidden>
      <div class="mb-4 flex flex-wrap items-center justify-between gap-2">
        <div>
          <p class="text-xs font-extrabold uppercase tracking-wider text-slate-500">Assessment blueprints</p>
          <p class="mt-1 text-xs text-slate-500">Create once, then choose how learners respond when you deploy.</p>
        </div>        <div class="flex flex-wrap gap-2">
          <button id="tl-refresh" class="tl-action alt" type="button">Refresh</button>
        </div>
      </div>
      <div id="tl-list" role="list"></div>
    </section>

    <dialog id="tl-editor-dialog" class="tl-dialog" aria-labelledby="tl-editor-heading">
      <form class="tl-dialog-inner" id="tl-create">
        <header class="bg-slate-800 px-5 py-5 text-white">
          <p class="text-[10px] font-extrabold uppercase tracking-[.18em] text-cyan-300">Assessment Studio</p>
          <h2 id="tl-editor-heading" class="mt-1 text-xl font-extrabold">Create Assessment</h2>
          <p class="mt-1 text-xs leading-5 text-slate-300">Choose a response format and prepare the assessment. Class and schedule are selected when you deploy.</p>
        </header>
        <div class="tl-dialog-body">
          <section class="tl-section">
            <div class="flex flex-wrap items-center justify-between gap-2"><h3 class="font-extrabold text-slate-900">1. Task details</h3><button type="button" class="tl-action alt" id="tl-ai-details">Enhance details with AI</button></div>
            <p class="mt-1 mb-3 text-xs text-slate-500">These are the learner-facing assessment details.</p>
            <label class="text-sm font-bold text-slate-700">Assessment title *
              <input name="title" class="tl-input" maxlength="140" required placeholder="e.g. Encapsulation mini performance task">
            </label>
            <div class="grid sm:grid-cols-3 gap-3">
              <label class="text-sm font-bold text-slate-700">Subject *
                <input name="subject" class="tl-input" maxlength="120" required value="General" placeholder="e.g. Computer Programming">
              </label>
              <label class="text-sm font-bold text-slate-700">Assessment type *
                <select name="assessmentType" class="tl-input">
                  <option value="Assessment">Assessment</option>
                  <option value="Assignment">Assignment</option>
                  <option value="Exam">Exam</option>
                  <option value="Written Work">Written Work</option>
                  <option value="Performance Task">Performance Task</option>
                  <option value="Mini PETA">Mini PETA</option>
                  <option value="Practical Exam">Practical Exam</option>
                  <option value="Formative">Formative</option>
                  <option value="Quiz">Quiz</option>
                </select>
                <span class="block text-xs font-medium text-slate-600">Quiz / Exam: one final submission. Coursework: revisions before grading, according to response format. Exam integrity monitoring is not enabled by this setting.</span>
              </label>
              <label class="text-sm font-bold text-slate-700">Response format *
                <select name="defaultSubmissionSource" class="tl-input">
                  <option value="text">Written response</option>
                  <option value="multiple_choice">Multiple choice</option>
                  <option value="multiple_answer" disabled>Multiple answer · private draft</option>
                  <option value="identification" disabled>Identification · private draft</option>
                   <option value="matching" disabled>Matching Type · private draft</option>
                  <option value="link">Submission link</option>
                  <option value="studio">Adminerva Studio</option>
                  <option value="github">GitHub / Repository</option>
                </select>
              </label>
            </div>
            <div id="tl-studio-project-profile-wrap" hidden class="rounded-xl border border-cyan-200 bg-cyan-50 p-3">
              <label class="text-sm font-bold text-cyan-950">Studio project setup
                <select name="studioProjectProfile" class="tl-input">
                  <option value="auto">Auto · infer conservatively from the task</option>
                  <option value="java-console">Java Console · fundamentals / OOP / CLI</option>
                  <option value="java-desktop">Java Desktop · Swing / AWT / GUI</option>
                  <option value="java-database">Java + Database · console + Adminerva DB / JDBC / SQL</option>
                  <option value="java-desktop-database">Java Desktop + Database · Swing / AWT + DB</option>
                  <option value="web">Web · HTML / CSS / JavaScript</option>
                  <option value="python-console">Python Console</option>
                </select>
              </label>
              <p class="mt-1 text-xs text-cyan-900">This controls the project Adminerva creates when a learner opens the assessment. Auto will not assume a GUI or database unless the task explicitly requires one.</p>
            </div>
            <label class="text-sm font-bold text-slate-700">Short description
              <textarea name="description" class="tl-input" maxlength="2000" rows="3" placeholder="A concise teacher/library summary."></textarea>
            </label>
            <label class="text-sm font-bold text-slate-700">Student instructions
              <textarea name="instructions" class="tl-input" maxlength="20000" rows="6" placeholder="What learners must do, produce, submit, and observe."></textarea>
            </label>
            <section id="tl-ai-details-panel" class="rounded-lg border border-indigo-200 bg-indigo-50 p-3 space-y-3 mt-2" hidden aria-label="Review AI detail suggestions"></section>
          </section>

          <section class="tl-section" id="tl-choice-editor" hidden>
            <div class="flex flex-wrap items-center justify-between gap-2"><h3 class="font-extrabold text-slate-900">2. Questions &amp; answer key</h3><div class="flex flex-wrap gap-2"><button type="button" class="tl-action alt" id="tl-ai-question-set">Generate question set with AI</button><button type="button" class="tl-action alt" id="tl-ai-quality">Quality inspection</button></div></div>
            <section id="tl-ai-question-set-panel" class="rounded-lg border border-indigo-200 bg-indigo-50 p-3 space-y-3 mt-2" hidden aria-label="Review AI generated question set"></section>
            <section id="tl-ai-quality-panel" class="rounded-lg border border-indigo-200 bg-indigo-50 p-3 space-y-3 mt-2" hidden aria-label="Question quality findings"></section>
            <p id="tl-choice-instructions" class="mt-1 mb-3 text-xs text-slate-600">Select one correct answer for each question using the check control. Points are calculated automatically. The answer key stays private.</p>
            <fieldset class="mb-3"><legend class="text-sm font-extrabold text-slate-800">General settings</legend>
              <div class="tl-choice-settings">
                <label class="tl-choice-setting"><input type="checkbox" name="shuffleQuestions"><span><strong>Shuffle questions</strong><span class="block text-xs text-slate-600 mt-1">Vary question order for each student.</span></span></label>
                <label class="tl-choice-setting"><input type="checkbox" name="shuffleChoices"><span><strong>Shuffle answer choices</strong><span class="block text-xs text-slate-600 mt-1">Vary option order within each question.</span></span></label>
              </div>
              <p class="text-xs text-slate-500">Each student's order remains consistent when returning to the assessment. Avoid order-dependent choices such as “all of the above” when shuffling choices. Settings are frozen on deployment.</p>
            </fieldset>
            <div class="flex flex-wrap items-center justify-between gap-2 mb-3"><label class="text-sm font-bold text-slate-700" for="tl-choice-jump">Go to question</label><select id="tl-choice-jump" class="tl-input" aria-label="Go to question"></select></div>
            <div id="tl-choice-questions" class="space-y-3"></div>
            <div class="flex flex-wrap gap-2 mt-3"><button type="button" class="tl-action alt" id="tl-choice-add">Add question</button><button type="button" class="tl-action alt" id="tl-true-false-add" title="Start with two editable options; select the correct answer">Add True / False</button></div>
            <p id="tl-choice-total" class="sr-only" aria-live="polite"></p>
          </section>
          <section class="tl-section" id="tl-identification-editor" hidden>
            <div class="flex flex-wrap items-center justify-between gap-2">
              <h3 class="font-extrabold text-slate-900">2. Identification questions</h3>
              <p id="tl-identification-total" class="text-sm font-bold" aria-live="polite"></p>
            </div>
            <p id="tl-identification-description" class="mt-1 mb-3 text-xs text-slate-600">Prepare private questions and accepted answers. Deployment is not yet enabled for this school.</p>
            <button type="button" class="tl-action alt mb-3" id="tl-ai-identification-set">Generate identification questions with AI</button>
            <section id="tl-ai-identification-set-panel" class="rounded-lg border border-indigo-200 bg-indigo-50 p-3 space-y-3 mb-3" hidden aria-label="Review generated identification questions"></section>
            <div class="flex flex-wrap items-center justify-between gap-2 mb-3"><label class="text-sm font-bold text-slate-700" for="tl-identification-jump">Go to question</label><select id="tl-identification-jump" class="tl-input" aria-label="Go to identification question" disabled></select></div>
            <div id="tl-identification-questions" class="space-y-3"></div>
            <button type="button" class="tl-action alt mt-3" id="tl-identification-add">Add question</button>
          </section>
          <section class="tl-section" id="tl-matching-editor" hidden>
            <h3 class="font-extrabold text-slate-900">2. Matching groups &amp; answer key</h3>
            <p class="text-xs text-slate-600 my-2">Private preparation only. Set a shared answer bank, match each prompt, and assign raw points. Deployment is not available.</p>
            <div class="flex flex-wrap gap-3 my-3">
              <label class="flex gap-2 items-center"><input type="checkbox" name="matchingShuffleQuestions"> Shuffle prompts within groups</label>
              <label class="flex gap-2 items-center"><input type="checkbox" name="matchingShuffleChoices"> Shuffle each answer bank</label>
            </div>
            <div id="tl-matching-groups" class="space-y-3"></div>
            <button type="button" class="tl-action alt mt-3" id="tl-matching-add">Add matching group</button>
            <p id="tl-matching-total" class="text-sm font-bold mt-2" aria-live="polite"></p>
          </section>
          <section class="tl-section" id="tl-rubric-section">
            <div class="flex flex-wrap items-center justify-between gap-2"><h3 class="font-extrabold text-slate-900">2. Rubric</h3><button type="button" class="tl-action alt" id="tl-ai-rubric">Generate rubric with AI</button></div>
            <section id="tl-ai-rubric-panel" class="rounded-lg border border-indigo-200 bg-indigo-50 p-3 space-y-3 mt-2" hidden aria-label="Review AI rubric proposal"></section>
            <p class="mt-1 mb-3 text-xs text-slate-500">Use one criterion per line in the format <strong>Criterion | points</strong>.</p>
            <label class="text-sm font-bold text-slate-700">Published evaluation criteria
              <textarea name="rubric" class="tl-input font-mono text-sm" rows="7" maxlength="4000" placeholder="Task requirements | 10&#10;Correctness | 10&#10;Clarity | 5"></textarea>
            </label>
          </section>

          <section class="tl-section" id="tl-assessment-mode-section">
            <h3 class="font-extrabold text-slate-900">3. Assessment mode</h3>
            <label class="mt-3 block text-sm font-bold text-slate-700">Mode
              <select name="personalizationMode" id="tl-personalization-mode" class="tl-input">
                <option value="standard">Standard · same task for the class</option>
                <option value="personalized">Personalized · unique Adminerva Studio task per learner attempt</option>
              </select>
            </label>
            <div id="tl-personalization-fields" hidden class="rounded-xl border border-violet-200 bg-violet-50 p-3">
              <p class="text-sm font-semibold text-violet-950">Variant requirements are calculated from your selected classes during deployment.</p>
              <p class="text-xs text-violet-900">Existing private variants can be reused across independent class deployments. Previously assigned student variants are never replaced.</p>
              <label class="text-sm font-bold text-violet-950">Variation guidance
                <textarea name="variationGuidance" class="tl-input" maxlength="3000" rows="4" placeholder="What may vary and what must remain fixed across learner scenarios."></textarea>
              </label>
              <p class="text-xs text-violet-900">Personalized mode currently deploys through Adminerva Studio and assigns frozen private variants.</p>
            </div>
          </section>

          <details class="tl-section">
            <summary class="cursor-pointer font-extrabold text-slate-900">Teacher-only checking guidance</summary>
            <p class="mt-2 text-xs text-slate-500">Private evaluator instructions, accepted alternatives, exclusions, or evidence requirements. Never shown to students.</p>
            <textarea name="checkingInstructions" class="tl-input" maxlength="8000" rows="5" placeholder="Optional private checking instructions."></textarea>
          </details>
        </div>
        <footer class="tl-dialog-footer">
          <p id="tl-editor-status" class="w-full text-sm text-slate-700 break-words" role="status" aria-live="polite" hidden></p>
          <div class="w-full text-xs text-slate-700 space-y-1"><label class="flex items-start gap-2"><input type="checkbox" id="tl-draft-recovery-enabled"> <span>Keep private draft recovery in this tab (not for shared devices)</span></label><p id="tl-draft-recovery-status" role="status" aria-live="polite"></p><div class="flex flex-wrap gap-2"><button type="button" id="tl-draft-recovery-restore" class="tl-action alt" hidden>Restore recovery copy</button><button type="button" id="tl-draft-recovery-discard" class="tl-action alt" hidden>Discard recovery copy</button></div></div>
          <p id="tl-choice-footer-total" class="w-full text-xs font-bold text-slate-600" hidden></p>
          <button type="button" id="tl-editor-cancel" class="tl-action alt">Cancel</button>
          <button class="tl-action" type="submit">Save Assessment</button>
        </footer>
      </form>
    </dialog>

    <dialog id="tl-share-dialog" class="tl-dialog">
      <form id="tl-share-form" class="tl-dialog-inner">
        <header class="bg-slate-800 px-5 py-5 text-white"><h2 class="text-xl font-extrabold">Share Assessment</h2><p id="tl-share-title" class="mt-1 text-xs text-slate-300"></p></header>
        <div class="tl-dialog-body">
          <section class="tl-section">
            <fieldset>
              <legend class="font-extrabold">Audience</legend>
              <label class="block py-2"><input type="radio" name="visibility" value="private" checked> Only me</label>
              <label class="block py-2"><input type="radio" name="visibility" value="selected_teachers"> Selected teachers</label>
              <label class="block py-2"><input type="radio" name="visibility" value="school_teachers"> All active teachers at this school</label>
            </fieldset>
            <div id="tl-recipient-container" hidden class="mt-3">
              <p class="font-bold mb-2">Choose teachers</p>
              <div id="tl-recipients" class="max-h-60 overflow-y-auto rounded-lg border p-2"></div>
            </div>
            <p class="mt-3 text-xs text-slate-500">Recipients may preview and make independent copies. Your private checking instructions, submissions and grades are not shared.</p>
          </section>
        </div>
        <footer class="tl-dialog-footer"><button type="button" class="tl-action alt" id="tl-cancel-share">Cancel</button><button type="submit" class="tl-action">Save sharing</button></footer>
      </form>
    </dialog>

    <dialog id="tl-preview-dialog" class="tl-dialog">
      <div class="tl-dialog-inner">
        <header class="bg-slate-800 px-5 py-5 text-white"><h2 id="tl-preview-heading" class="text-xl font-extrabold"></h2><p id="tl-preview-meta" class="mt-1 text-xs text-slate-300"></p></header>
        <div class="tl-dialog-body">
          <section class="tl-section"><h3 class="font-extrabold">Student view details</h3><p id="tl-preview-description" class="mt-2 whitespace-pre-wrap text-sm text-slate-700"></p><p id="tl-preview-instructions" class="mt-3 whitespace-pre-wrap text-sm text-slate-700"></p></section>
          <section id="tl-preview-matching" class="tl-section" hidden><h3 class="font-extrabold">Student interaction preview</h3><p class="text-xs text-slate-600 my-2">Preview only: selections are not submitted or graded.</p><div id="tl-preview-matching-response"></div></section>
          <section class="tl-section"><div class="flex flex-wrap items-center justify-between gap-2"><h3 id="tl-preview-rubric-title" class="font-extrabold">Rubric</h3><button id="tl-preview-key-toggle" type="button" class="tl-action alt min-h-11" aria-expanded="false" aria-controls="tl-preview-rubric" hidden>Show teacher answer key</button></div><ul id="tl-preview-rubric" class="mt-2 list-disc pl-5 text-sm text-slate-700"></ul></section>
          <p id="tl-preview-personalization" class="mt-3 text-xs text-slate-500"></p>
        </div>
        <footer class="tl-dialog-footer"><button type="button" id="tl-preview-close" class="tl-action alt">Close</button></footer>
      </div>
    </dialog>

    <dialog id="tl-personalization-dialog" class="tl-dialog">
      <div class="tl-dialog-inner">
        <header class="bg-slate-800 px-5 py-5 text-white"><h2 class="text-xl font-extrabold">Personalized Variants</h2><p id="tl-personalization-title" class="mt-1 text-xs text-slate-300"></p></header>
        <div class="tl-dialog-body">
          <section class="tl-section border-violet-200"><p id="tl-personalization-status" class="text-sm text-violet-950" role="status"></p><p id="tl-personalization-roster-note" class="mt-2 text-xs text-violet-800"></p><div id="tl-personalization-samples" class="grid gap-2 mt-3"></div></section>
          <section class="tl-section">
            <div class="tl-actions"><button id="tl-personalization-copy" type="button" class="tl-action alt">Copy next external AI package</button><button id="tl-personalization-activate" type="button" class="tl-action">Activate pool</button></div>
            <label class="mt-4 block text-sm font-bold">External response JSON<textarea id="tl-personalization-response" class="tl-input font-mono text-xs" rows="9"></textarea></label>
          </section>
        </div>
        <footer class="tl-dialog-footer"><button id="tl-personalization-import" type="button" class="tl-action">Import variants</button><button id="tl-personalization-close" type="button" class="tl-action alt">Close</button></footer>
      </div>
    </dialog>

    <dialog id="tl-deploy-dialog" class="tl-dialog">
      <form id="tl-deploy-form" class="tl-dialog-inner">
        <header class="bg-slate-800 px-5 py-5 text-white"><p class="text-[10px] font-extrabold uppercase tracking-[.18em] text-cyan-300">Deployment</p><h2 class="mt-1 text-xl font-extrabold">Deploy Assessment</h2><p id="tl-deploy-title" class="mt-1 text-xs text-slate-300"></p></header>
        <div class="tl-dialog-body">
          <section class="tl-section">
            <div>
              <label for="tl-deploy-offering-search" class="text-sm font-bold">Assigned classes / subjects *</label>
              <p class="mt-1 text-xs text-slate-600">Select one or more classes. Each class receives an independent deployment with these same settings.</p>
              <input id="tl-deploy-offering-search" type="search" class="tl-input" placeholder="Search subject, section, year or term" autocomplete="off">
              <div class="mb-2 flex flex-wrap gap-2">
                <button id="tl-deploy-select-visible" type="button" class="tl-action alt" disabled>Select available</button>
                <button id="tl-deploy-clear" type="button" class="tl-action alt">Clear selection</button>
              </div>
              <div id="tl-deploy-selected" class="mb-2 flex flex-wrap items-center gap-2" hidden></div>
              <div id="tl-deploy-offerings" class="max-h-52 overflow-y-auto rounded-lg border border-slate-300 bg-white" role="group" aria-label="Assigned classes"></div>
              <p id="tl-deploy-selection-status" class="mt-2 text-xs text-slate-600" role="status">Loading your assigned classes…</p>
              <div id="tl-deploy-variant-review" hidden class="mt-3 rounded-lg border border-violet-200 bg-violet-50 p-3 text-sm text-violet-950" role="status" aria-live="polite"></div>
            </div>
            <label class="text-sm font-bold">How will learners respond?
              <select name="submissionSource" class="tl-input" required>
                <option value="text">Written response in Adminerva</option>
                <option value="multiple_choice">Multiple choice in Adminerva</option>
                <option value="multiple_answer" disabled>Multiple answer in Adminerva</option>
                <option value="identification" disabled>Identification in Adminerva</option>
                 <option value="matching" disabled>Matching Type in Adminerva</option>
                <option value="link">Submission link</option>
                <option value="studio">Adminerva Studio project</option>
                <option value="github">GitHub / repository evidence</option>
              </select>
            </label>
            <p id="tl-deploy-choice-settings" hidden class="rounded-lg bg-indigo-50 border border-indigo-200 p-3 text-sm text-indigo-900"></p>
            <label id="tl-manual-exam-option" class="mt-3 flex items-start gap-3 rounded-lg border border-indigo-200 bg-indigo-50 p-3 text-sm text-indigo-950" hidden>
              <input name="manualOpenRequired" type="checkbox" class="mt-1 h-4 w-4 shrink-0">
              <span><strong>Teacher-controlled class sessions</strong><span class="mt-1 block text-xs">Publish the Studio exam in advance, but keep its instructions and project locked until you select Open exam for this section. Select Close exam at the end of class to lock active editors and initiate final cloud checkpoints. Open again at the next class session.</span></span>
            </label>
            <p class="text-xs text-slate-600">For retroactive deployments, enter the original date it was assigned in class as the opening reference time. Set a later deadline. For scheduled assessments, the opening time controls availability; for teacher-controlled Studio exams, the teacher's Open exam action controls the start. Deadline enforcement continues in both modes. Students cannot submit before publication.</p>
            <div class="mt-4">
              <label for="tl-deploy-date-range" class="text-sm font-bold">Duration &amp; schedule</label>
              <div class="mt-2 flex flex-wrap gap-2">
                <button type="button" class="tl-action alt" data-deploy-range-days="3">3 days</button>
                <button type="button" class="tl-action alt" data-deploy-range-days="7">7 days</button>
                <button type="button" class="tl-action alt" data-deploy-range-days="14">14 days</button>
                <button type="button" class="tl-action alt" data-deploy-range-days="30">30 days</button>
                <button type="button" id="tl-deploy-custom-range" class="tl-action alt">Choose dates</button>
              </div>
              <input id="tl-deploy-date-range" class="tl-input" type="text" readonly
                placeholder="Choose the opening and deadline dates" aria-label="Select opening and deadline dates">
              <p class="text-xs text-slate-600">Select any two dates in the calendar. The earlier becomes the opening date and the later becomes the deadline. Past opening dates are allowed for historical assignments.</p>
              <div class="mt-3 grid sm:grid-cols-2 gap-3">
                <label class="text-sm font-bold">Opens at<input name="opensAt" type="datetime-local" class="tl-input" required></label>
                <label class="text-sm font-bold">Deadline<input name="dueAt" type="datetime-local" class="tl-input" required></label>
              </div>
              <p class="text-xs text-slate-500">Edit the exact opening and deadline times above if necessary. Teacher-controlled Studio exams still require the teacher to open each class session.</p>
            </div>
            <label class="mt-3 flex items-start gap-3 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-950">
              <input name="allowLateSubmissions" type="checkbox" class="mt-1 h-4 w-4 shrink-0">
              <span><strong>Allow late submissions</strong><span class="mt-1 block text-xs">Students may submit after the deadline while this deployment remains active. Adminerva still records the original deadline and submission time.</span></span>
            </label>
            <p class="text-xs text-slate-500">The current instructions, rubric and private checking guidance are frozen for each deployment. Every class remains private until its deployment is published individually.</p>
            <p id="tl-deploy-feedback" class="text-sm text-slate-700" role="status" aria-live="polite"></p>
            <button type="button" id="tl-deploy-forget" class="tl-action alt" hidden>Discard local retry record</button>
          </section>
        </div>
        <footer class="tl-dialog-footer"><button type="button" id="tl-cancel-deploy" class="tl-action alt">Cancel</button><button type="submit" class="tl-action" id="tl-deploy-submit">Continue to variant review</button></footer>
      </form>
    </dialog>

    <dialog id="tl-deployment-settings-dialog" class="tl-dialog">
      <form id="tl-deployment-settings-form" class="tl-dialog-inner">
        <header class="bg-slate-800 px-5 py-5 text-white">
          <p class="text-[10px] font-extrabold uppercase tracking-[.18em] text-cyan-300">Deployment settings</p>
          <h2 class="mt-1 text-xl font-extrabold">Edit Assessment Deployment</h2>
          <p id="tl-deployment-settings-title" class="mt-1 text-xs text-slate-300"></p>
        </header>
        <div class="tl-dialog-body">
          <section class="tl-section">
            <p class="mb-3 text-xs text-slate-500">These settings affect the deployed class task. The frozen task instructions, rubric and personalized pool remain unchanged.</p>
            <div class="grid sm:grid-cols-2 gap-3">
              <label class="text-sm font-bold">Opens at<input name="opensAt" type="datetime-local" class="tl-input" required></label>
              <label class="text-sm font-bold">Deadline<input name="dueAt" type="datetime-local" class="tl-input" required></label>
            </div>
            <label class="mt-3 flex items-start gap-3 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-950">
              <input name="allowLateSubmissions" type="checkbox" class="mt-1 h-4 w-4 shrink-0">
              <span><strong>Allow late submissions</strong><span class="mt-1 block text-xs">When enabled, new submissions remain accepted after the deadline until the assessment is closed, archived or cancelled.</span></span>
            </label>
            <label id="tl-settings-manual-exam-option" class="mt-3 flex items-start gap-3 rounded-lg border border-indigo-200 bg-indigo-50 p-3 text-sm text-indigo-950" hidden>
              <input name="manualOpenRequired" type="checkbox" class="mt-1 h-4 w-4 shrink-0">
              <span><strong>Teacher-controlled class sessions</strong><span class="mt-1 block text-xs">Available for Studio assessments. Open this section's exam during class; close it afterward to lock student editors and save their progress. Reopen for the next class session. Disabling this while a session is active is not permitted.</span></span>
            </label>
            <label class="mt-3 block text-sm font-bold">Reason for change
              <textarea name="reason" class="tl-input" minlength="12" maxlength="1000" rows="3" required placeholder="Explain the schedule or submission-policy change."></textarea>
            </label>
          </section>
        </div>
        <footer class="tl-dialog-footer"><button type="button" id="tl-deployment-settings-cancel" class="tl-action alt">Cancel</button><button type="submit" class="tl-action">Save deployment settings</button></footer>
      </form>
    </dialog>

    <dialog id="tl-lifecycle-dialog" class="tl-dialog">
      <form id="tl-lifecycle-form" class="tl-dialog-inner">
        <header class="bg-slate-800 px-5 py-5 text-white"><h2 id="tl-lifecycle-heading" class="text-xl font-extrabold">Update deployment</h2><p id="tl-lifecycle-task" class="mt-1 text-xs text-slate-300"></p></header>
        <div class="tl-dialog-body">
          <section class="tl-section"><p id="tl-lifecycle-help" class="text-sm text-slate-700 mb-3"></p><label class="text-sm font-bold">Reason<textarea name="reason" class="tl-input" minlength="12" maxlength="1000" rows="3" required></textarea></label><label id="tl-lifecycle-deadline-field" hidden class="text-sm font-bold">New deadline<input name="newDueAt" type="datetime-local" class="tl-input"></label></section>
        </div>
        <footer class="tl-dialog-footer"><button type="button" id="tl-lifecycle-cancel" class="tl-action alt">Cancel</button><button type="submit" class="tl-action">Save change</button></footer>
      </form>
    </dialog>


  `;

  await import("../repo-review/teacher-assessment-library.mjs?v=20261229-multiple-answer-preparation");
}
