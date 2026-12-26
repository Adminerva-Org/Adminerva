import {workspaceQueryTerms,matchesWorkspaceQuery,workspaceResultMessage} from "./workspace-search.mjs?v=20261227-ux3";
/**
 * Home experience: optional, role-scoped navigation and visual storytelling.
 * Uses links already present in the page, never fetches or fabricates school metrics.
 */
const home = document.querySelector('main[data-home-experience]');
if (home) {
  const role = home.dataset.homeExperience;
  const flows = {
    student: {
      heading: 'Your next moves', label: 'LEARNING FLOW',
      items: [
        ['01', 'See your assignments', 'Review tasks, evidence and feedback', 'student-assessments.html'],
        ['02', 'Continue your project', 'Your repository and contributions', 'student-dashboard.html'],
        ['03', 'Practise a skill', 'Short guided coding missions', 'student-practice.html']
      ]
    },
    teacher: {
      heading: 'Teaching workflow', label: 'START HERE',
      items: [
        ['01', 'Review & Grade', 'Review project evidence and progress', 'repofetch.html'],
        ['02', 'Prepare a lesson', 'Plan the next learning activity', 'lesson-planner.html'],
        ['03', 'Open Gradebook', 'Manage reviewed grades and feedback', 'gradebook.html']
      ]
    },
    admin: {
      heading: 'School operations', label: 'ADMIN WORKFLOW',
      items: [
        ['01', 'Review support reports', 'Handle issues requiring attention', 'issues.html'],
        ['02', 'Manage enrollment', 'Student records and school access', 'users.html'],
        ['03', 'Assign teaching access', 'Staff, sections and permissions', 'teacher-accounts.html']
      ]
    }
  };
  const flow = flows[role];
  if (flow && !home.hasAttribute('data-home-stable')) {
    const hero = home.querySelector(role === 'admin' ? '.av-admin-motion-hero' : '.av-home-hero');
    if (hero) {
      hero.classList.add('av-experience-hero');
      let copy = role === 'student' ? hero.querySelector('.max-w-3xl') : null;
      if (copy) copy.classList.add('av-experience-copy');
      else {
        copy = document.createElement('div');
        copy.className = 'av-experience-copy';
        const children = [...hero.children].filter(node => !node.classList.contains('av-motion-ambient'));
        children[0]?.before(copy);
        children.forEach(node => copy.append(node));
      }
      const board = document.createElement('aside');
      board.className = 'av-experience-board';
      board.setAttribute('aria-label', flow.heading);
      const top = document.createElement('div');
      top.className = 'av-experience-board-top';
      const heading = document.createElement('strong');
      heading.textContent = flow.heading;
      const label = document.createElement('span');
      label.textContent = flow.label;
      top.append(heading, label);
      board.append(top);
      flow.items.forEach(([index, title, description, href]) => {
        const link = document.createElement('a');
        link.href = href;
        const sequence = document.createElement('span');
        sequence.className = 'av-exp-sequence';
        sequence.textContent = index;
        sequence.setAttribute('aria-hidden', 'true');
        const action = document.createElement('span');
        action.className = 'av-exp-action';
        const strong = document.createElement('strong');
        strong.textContent = title;
        const small = document.createElement('small');
        small.textContent = description;
        action.append(strong, small);
        const arrow = document.createElement('span');
        arrow.className = 'av-exp-arrow';
        arrow.textContent = '↗';
        arrow.setAttribute('aria-hidden', 'true');
        link.append(sequence, action, arrow);
        board.append(link);
      });
      // The redesigned student Home uses its real destination links instead of a second journey board.
      if(!home.querySelector('.avx-world-destinations,.avx-teaching-workflow'))hero.append(board);
    }
  }

  if (role === 'public' && !home.hasAttribute('data-home-stable')) {
    const stages = [
      ['Prepare & assign', 'Create a task and connect it to a teaching section.'],
      ['Build & practise', 'Code in a playground, complete practice missions and prepare project evidence.'],
      ['Review & improve', 'Examine verified work, give feedback and decide when to publish reviewed grades.']
    ];
    const preview = home.querySelector('.av-public-preview');
    const steps = [...(preview?.querySelectorAll('ol > li') || [])];
    if (steps.length === stages.length) {
      const detail = document.createElement('div');
      detail.className = 'av-story-detail';
      detail.setAttribute('role', 'status');
      detail.setAttribute('aria-live', 'polite');
      const title = document.createElement('strong');
      const summary = document.createElement('p');
      detail.append(title, summary);
      preview.append(detail);
      const select = selected => {
        steps.forEach((step, index) => {
          step.querySelector('button')?.setAttribute('aria-pressed', String(selected === index));
        });
        title.textContent = stages[selected][0];
        summary.textContent = stages[selected][1];
      };
      steps.forEach((step, index) => {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'av-story-pick';
        const number = document.createElement('span');
        number.textContent = String(index + 1);
        number.setAttribute('aria-hidden', 'true');
        const copy = document.createElement('span');
        copy.className = 'av-story-copy';
        const heading = document.createElement('strong');
        heading.textContent = stages[index][0];
        const description = document.createElement('span');
        description.textContent = step.querySelector('p')?.textContent?.trim() || stages[index][1];
        copy.append(heading, description);
        button.append(number, copy);
        button.addEventListener('click', () => select(index));
        step.replaceChildren(button);
      });
      select(0);
    }
  }

  // Shared quick-jump search is populated only with visible links from this page.
  // This avoids leaking unavailable administrator routes into student/guest lists.
  const createLauncher = () => {
    if (typeof HTMLDialogElement === 'undefined') return;
    const target = home.querySelector('.av-experience-copy, .av-public-hero > div:first-child, .av-motion-hero-copy');
    if (!target) return;
    const existing = target.querySelector('[data-home-jump]');
    const launcher = existing || document.createElement('button');
    launcher.className = 'av-experience-launch';
    launcher.type = 'button';
    launcher.setAttribute('aria-haspopup', 'dialog');
    const launchLabel = document.createElement('span');
    launchLabel.className = 'av-experience-launch-label';
    launchLabel.textContent = 'Find a workspace tool';
    if(!existing)launcher.replaceChildren(launchLabel);
    const shortcut = document.createElement('kbd');
    shortcut.textContent = 'Ctrl K';
    shortcut.setAttribute('aria-hidden', 'true');
    if(!existing)launcher.append(shortcut);
    if(!existing)target.append(launcher);
    launcher.disabled=false;

    const dialog = document.createElement('dialog');
    dialog.className = 'av-experience-dialog';
    dialog.setAttribute('aria-label', 'Find a workspace tool');
    dialog.id='av-home-workspace-search';
    launcher.setAttribute('aria-controls',dialog.id);
    launcher.setAttribute('aria-expanded','false');
    const header = document.createElement('div');
    header.className = 'av-jump-header';
    const heading = document.createElement('strong');
    heading.textContent = 'Jump to a workspace';
    const close = document.createElement('button');
    close.type = 'button';
    close.className = 'av-jump-close';
    close.textContent = '×';
    close.setAttribute('aria-label', 'Close workspace search');
    header.append(heading, close);
    const search = document.createElement('input');
    search.type = 'search';
    search.placeholder = 'Search available pages or actions…';
    search.setAttribute('aria-label', 'Search workspace destinations');
    search.autocomplete = 'off';
    const results = document.createElement('nav');
    results.className = 'av-jump-results';
    results.setAttribute('aria-label', 'Matching destinations');
    const footer = document.createElement('footer');
    footer.textContent = '↑ ↓ to navigate · Enter to open · Esc to close';
    const searchRow=document.createElement('div');searchRow.className='av-jump-search-row';
    const clear=document.createElement('button');clear.type='button';clear.className='av-home-search-clear';clear.textContent='Clear';clear.hidden=true;
    searchRow.append(search,clear);
    const status=document.createElement('p');status.className='av-jump-status';status.setAttribute('role','status');status.setAttribute('aria-live','polite');status.setAttribute('aria-atomic','true');
    dialog.append(header, searchRow, status, results, footer);
    document.body.append(dialog);

    let choices = [];
    let active = 0;
    const pageLinks = () => {
      const seen = new Set();
      return [...document.querySelectorAll('main a[href], .av-documentation-nav a[href], .av-public-header a[href]')]
        .filter(link => {
          if (!link.getAttribute('href') || link.getAttribute('href').startsWith('#')) return false;
          if (link.closest('[hidden], .hidden, [aria-hidden="true"]')) return false;
          if (!link.getClientRects().length) return false;
          const key = new URL(link.getAttribute('href'), location.href).href;
          if (seen.has(key)) return false;
          seen.add(key);
          return true;
        }).map(link => {
          const title = link.querySelector('h3, h2, strong')?.textContent?.trim()
            || link.getAttribute('aria-label') || link.textContent.trim();
          return {href: link.href, title: title.replace(/\s+/g, ' ').slice(0, 92),
            searchText: link.textContent.toLowerCase(), path: new URL(link.href).pathname.split('/').pop() || 'Home'};
        }).filter(item => item.title);
    };
    const updateActive = () => {
      [...results.querySelectorAll('a')].forEach((link, index) => link.dataset.active = String(index === active));
    };
    const render = () => {
      const terms=workspaceQueryTerms(search.value);
      const matched=pageLinks().filter(item=>matchesWorkspaceQuery(item.title+' '+item.searchText+' '+item.path,terms));
      choices=matched.slice(0,14);
      clear.hidden=!search.value;
      status.textContent=workspaceResultMessage(choices.length,{total:matched.length,query:terms.length>0});
      active = 0;
      results.replaceChildren();
      if (!choices.length) {
        const empty = document.createElement('p');
        empty.className = 'av-jump-empty';
        empty.textContent = 'Try a shorter search, or clear it to browse available destinations.';
        results.append(empty);
      }
      for (const item of choices) {
        const link = document.createElement('a');
        link.href = item.href;
        const title = document.createElement('span');
        title.textContent = item.title;
        const path = document.createElement('small');
        path.textContent = item.path;
        link.append(title, path);
        results.append(link);
      }
      updateActive();
    };
    let returnFocus = null;
    const restoreFocus = () => {
      const target = returnFocus?.isConnected && returnFocus.getClientRects().length
        ? returnFocus : launcher;
      returnFocus = null;
      if (target.isConnected && target.getClientRects().length) target.focus({preventScroll:true});
    };
    const dismiss = () => {
      if (!dialog.open) return;
      dialog.close();
      launcher.setAttribute('aria-expanded','false');
      restoreFocus();
    };
    const open = () => {
      if (document.body.classList.contains('hidden') || dialog.open || document.querySelector('dialog[open]')) return;
      returnFocus = document.activeElement;
      search.value = '';
      dialog.showModal();
      launcher.setAttribute('aria-expanded','true');
      render();
      search.focus();
    };
    launcher.addEventListener('click', open);
    close.addEventListener('click', dismiss);
    // A search field can consume Escape to clear its query. Close explicitly
    // before that default action, including when focus is on a result.
    dialog.addEventListener('keydown', event => {
      if (event.key !== 'Escape' || !dialog.open) return;
      event.preventDefault();
      event.stopPropagation();
      dismiss();
    }, true);
    dialog.addEventListener('cancel', event => {
      event.preventDefault();
      dismiss();
    });
    dialog.addEventListener('close', () => {
      if (!dialog.open){launcher.setAttribute('aria-expanded','false');if(returnFocus)restoreFocus();}
    });
    search.addEventListener('input', render);
    clear.addEventListener('click',()=>{search.value='';render();search.focus();});
    search.addEventListener('keydown', event => {
      if (!choices.length) return;
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        active = (active + (event.key === 'ArrowDown' ? 1 : -1) + choices.length) % choices.length;
        updateActive();
        results.querySelectorAll('a')[active]?.scrollIntoView({block: 'nearest'});
        status.textContent='Selected '+choices[active].title+' · '+(active+1)+' of '+choices.length+'.';
      } else if (event.key === 'Enter') {
        event.preventDefault();
        location.assign(choices[active].href);
      }
    });
    dialog.addEventListener('click', event => {
      if(event.target===dialog){const box=dialog.getBoundingClientRect();if(event.clientX<box.left||event.clientX>box.right||event.clientY<box.top||event.clientY>box.bottom)dismiss();}
    });
    document.addEventListener('keydown', event => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k' && !event.altKey) {
        if (document.body.classList.contains('hidden') || (!dialog.open && document.querySelector('dialog[open]'))) return;
        event.preventDefault();
        if (dialog.open) dismiss(); else open();
      }
    });
    home.dispatchEvent(new Event('adminerva:workspace-launcher-ready'));
  };
  createLauncher();
}
