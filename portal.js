
async function resolveDivisionFromMail(client, user) {
  if (!client || !user) return null;
  const email = (user.email || '').trim().toLowerCase();
  const { data: byId } = await client
    .from('profiles')
    .select('id, userid, name, division, is_admin, is_lead, portal_role')
    .eq('id', user.id)
    .maybeSingle();
  if (byId && byId.division) return byId;

  if (email) {
    const handle = email.split('@')[0];
    const { data: byUserId } = await client
      .from('profiles')
      .select('id, userid, name, division, is_admin, is_lead, portal_role')
      .ilike('userid', handle)
      .maybeSingle();
    if (byUserId && byUserId.division) return byUserId;
  }
  return byId || null;
}

async function requireVerifiedMember(supabaseClient) {
  const { data: { session }, error: sessErr } = await supabaseClient.auth.getSession();
  if (sessErr || !session || !session.user) {
    window.location.replace('portal.html?auth=required');
    return null;
  }
  return { session, user: session.user };
}

(() => {
  'use strict';

  const $ = (selector, scope = document) => scope.querySelector(selector);
  const $$ = (selector, scope = document) => Array.from(scope.querySelectorAll(selector));

  const DIVISION_SHORT = [
    'Performance Cycle', 'Compressor and Intake', 'Electrical Generator and Power System', 'Combustor Design',
    'Turbine and Exhaust Nozzle', 'CFD Aerodynamic Analysis', 'Structural & Rotordynamics', 'Materials & Thermal Management',
    'Systems Engineering', 'Controls and Instrumentation', 'CAD, Integration & Manufacturing', 'Manufacturing'
  ];

  /* ---------- tiny utils ---------- */
  const escapeHtml = value => String(value).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
  const fmtDate = value => {
    const d = new Date(value);
    return Number.isNaN(d.getTime()) ? '' : new Intl.DateTimeFormat('en-GB', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false }).format(d);
  };
  const fmtDay = value => {
    const d = new Date(value);
    return Number.isNaN(d.getTime()) ? '' : new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: '2-digit', month: 'short' }).format(d);
  };
  const daysUntil = value => Math.ceil((new Date(value).getTime() - Date.now()) / 86400000);
  const relDue = value => {
    const n = daysUntil(value);
    if (Number.isNaN(n)) return '';
    if (n < 0) return `${Math.abs(n)}d overdue`;
    if (n === 0) return 'due today';
    if (n === 1) return 'due tomorrow';
    return `in ${n} days`;
  };
  const formatBytes = bytes => bytes >= 1048576 ? `${(bytes / 1048576).toFixed(1)} MB` : bytes >= 1024 ? `${Math.round(bytes / 1024)} KB` : `${bytes} B`;
  const toIso = local => local ? new Date(local).toISOString() : null;
  const pad2 = n => String(n).padStart(2, '0');
  const divisionLabel = d => d === 'all' ? 'Club-wide' : `${pad2(Number(d))} · ${DIVISION_SHORT[Number(d) - 1] || '?'}`;

  const toast = $('#toastRegion');
  let toastTimer;
  function showToast(message) {
    if (!toast) return;
    toast.textContent = message;
    toast.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { toast.hidden = true; }, 2800);
  }

  /* ---------- local member accounts (same storage as the main site) ---------- */
  const membersKey = 'gtdc-members-v1';
  const readMembers = () => {
    try { const p = JSON.parse(localStorage.getItem(membersKey)); if (p && typeof p.members === 'object') return p; } catch (e) { /* empty */ }
    return { members: {}, session: null };
  };
  const writeMembers = db => {};

  async function hashPassword(password, salt) {
    const bytes = new TextEncoder().encode(`${salt}::${password}`);
    if (window.crypto && crypto.subtle && crypto.subtle.digest) {
      const buffer = await crypto.subtle.digest('SHA-256', bytes);
      return Array.from(new Uint8Array(buffer)).map(b => b.toString(16).padStart(2, '0')).join('');
    }
    let a = 0x811c9dc5, b = 0xdeadbeef;
    bytes.forEach(v => { a = Math.imul(a ^ v, 16777619) >>> 0; b = Math.imul(b + v, 2654435761) >>> 0; });
    return `f${a.toString(16)}${b.toString(16)}`;
  }
  const makeSalt = () => {
    const arr = new Uint8Array(8);
    if (window.crypto && crypto.getRandomValues) crypto.getRandomValues(arr);
    else arr.forEach((_, i) => { arr[i] = Math.floor(Math.random() * 256); });
    return Array.from(arr).map(b => b.toString(16).padStart(2, '0')).join('');
  };

  async function seedDemoMember() {}

  /* ---------- cloud (Supabase) ---------- */
  const cloud = { client: null, ready: false, failed: false, member: null };

  function initCloud() {
    const config = window.GTDC_CONFIG || {};
    if (!config.supabaseUrl || !config.supabaseAnonKey) return Promise.resolve(false);
    return new Promise(resolve => {
      let settled = false;
      const done = (ok) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(ok);
      };
      const timer = setTimeout(() => {
        cloud.failed = true;
        done(false);
      }, 6000);

      const script = document.createElement('script');
      script.src = 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2';
      script.onload = () => {
        try {
          if (!window.supabase || !window.supabase.createClient) {
            cloud.failed = true;
            return done(false);
          }
          cloud.client = window.supabase.createClient(config.supabaseUrl, config.supabaseAnonKey);
          cloud.ready = true;
          cloud.client.auth.onAuthStateChange((event, session) => {
            if (!session) { cloud.member = null; boot(); }
            else refreshCloudMember().finally(boot);
          });
          Promise.race([
            cloud.client.auth.getSession(),
            new Promise(r => setTimeout(() => r({ data: { session: null } }), 5000))
          ]).then(({ data }) => {
            if (data && data.session) refreshCloudMember().finally(boot);
            else boot();
          }).catch(() => boot());
          done(true);
        } catch (error) {
          cloud.failed = true;
          done(false);
        }
      };
      script.onerror = () => { cloud.failed = true; done(false); };
      document.head.appendChild(script);
    });
  }

  async function refreshCloudMember() {
    if (!cloud.ready) return null;
    try {
      const { data } = await cloud.client.auth.getUser();
      if (!data || !data.user) { cloud.member = null; return null; }
      const user = data.user;
      const { data: profile } = await cloud.client.from('profiles').select('*').eq('id', user.id).maybeSingle();
      cloud.member = {
        id: user.id,
        userid: (profile && profile.userid) || (user.user_metadata && user.user_metadata.userid) || user.email.split('@')[0],
        name: (profile && profile.name) || (user.user_metadata && user.user_metadata.name) || user.email.split('@')[0],
        division: String((profile && profile.division) || (user.user_metadata && user.user_metadata.division) || '1'),
        avatar: (profile && profile.avatar) || '#ff5b35',
        isAdmin: !!((profile && profile.is_admin)),
        isLead: !!((profile && profile.is_lead)),
        joined: (profile && profile.joined) || user.created_at
      };
      return cloud.member;
    } catch (error) { return null; }
  }

  const isCloud = () => cloud.ready && !!cloud.member;
  function currentMember() {
    if (cloud.ready && cloud.member) return cloud.member;
    const db = readMembers();
    return (db.session && db.members[db.session]) || null;
  }
  const canPublish = m => !!(m && (m.isAdmin || m.isLead));
  const visibleTo = (m, division) => division === 'all' || String(division) === String(m.division) || canPublish(m);

  /* ---------- local fallback store (portal tables, no cloud) ---------- */
  const localKey = null;
  const readLocal = () => {
    try { const p = JSON.parse(localStorage.getItem(localKey)); if (p) return p; } catch (e) { /* empty */ }
    return { assignments: [], deadlines: [], meetings: [], files: [] };
  };
  const writeLocal = data => {};

  const SAMPLE_ASSIGNMENTS = [
    { id: 's1', title: 'Combustor CFD — mesh independence study', division: 'all', body: 'Run the baseline case at 1.6M / 3.1M cells. Report pressure loss and exit pattern factor.', due_date: new Date(Date.now() + 6 * 86400000).toISOString(), author: 'Faculty mentor' },
    { id: 's2', title: 'Rotor Campbell diagram refresh', division: '5', body: 'Add the measured bearing stiffness values and re-check the 1T margin at 85k RPM.', due_date: new Date(Date.now() + 13 * 86400000).toISOString(), author: 'Division 05 lead' }
  ];
  const SAMPLE_MEETINGS = [
    { id: 'sample-test-1', title: 'Combustor & sensor rig calibration check', agenda: 'Verify pressure transducers and thermocouple channels before cold-flow run.', division: 'all', domains: ['all'], session_type: 'testing', starts_at: '2026-12-18T16:30:00+05:30', location: 'Propulsion & Turbomachinery Bay', link: '', rsvps: [] },
    { id: 'sample-design-1', title: 'Radial compressor & hot-section thermal review', agenda: 'Sign off impeller blade tip clearance and Inconel liner wall temps.', division: 'all', domains: ['all'], session_type: 'design', starts_at: '2026-12-20T16:30:00+05:30', location: 'Aerospace Engineering Block', link: '', rsvps: [] },
    { id: 'sample-lab-1', title: 'Instrumentation & test-cell bay prep', agenda: 'Assemble fuel feed line and safety interlock checklist.', division: 'all', domains: ['all'], session_type: 'lab', starts_at: '2026-12-23T16:30:00+05:30', location: 'Propulsion & Turbomachinery Bay', link: '', rsvps: [] },
    { id: 'm1', title: 'Weekly lab session — static test cell', division: 'all', agenda: 'Load cell calibration review, hot-fire observer briefing.', starts_at: nextWed(16, 30), location: 'Propulsion & Turbomachinery Bay', link: '' },
    { id: 'm2', title: 'Division 05 sync — bearings & rotordynamics', division: '5', agenda: 'Bring your Campbell tables. Decide on damper spec.', starts_at: nextWed(18, 0), location: 'CAD lab 2', link: '' }
  ];
  function nextWed(h, m) {
    const d = new Date(); d.setDate(d.getDate() + ((3 - d.getDay() + 7) % 7 || 7)); d.setHours(h, m, 0, 0); return d.toISOString();
  }

  /* ================= AUTH UI ================= */
  const authSection = $('#authSection');
  const appSection = $('#appSection');
  const form = $('#authForm') || $('#loginForm');
  const status = $('#authStatus') || $('#loginStatus');
  const submit = $('#authSubmit') || $('#loginButton');

  function renderAssignmentDomains() {
    const assignBox = document.getElementById('assignmentDomains');
    if (!assignBox) return;
    assignBox.innerHTML = [
      `<label class="domain-chip"><input type="checkbox" name="assignDomain" value="all"><span>Club-wide (all 12)</span></label>`
    ].concat(DIVISION_SHORT.map((name, i) =>
      `<label class="domain-chip"><input type="checkbox" name="assignDomain" value="${i + 1}"><span>${pad2(i + 1)} · ${name}</span></label>`
    )).join('');
  }

  function renderMeetingDomains() {
    const box = document.getElementById('meetingDomains');
    if (!box || typeof DIVISION_SHORT === 'undefined' || typeof pad2 !== 'function') return;
    box.innerHTML = [
      '<label class="domain-chip"><input type="checkbox" name="meetingDomain" value="all"><span>Club-wide (all 12)</span></label>'
    ].concat(DIVISION_SHORT.map((name, i) =>
      `<label class="domain-chip"><input type="checkbox" name="meetingDomain" value="${i + 1}"><span>${pad2(i + 1)} · ${name}</span></label>`
    )).join('');
  }


  function fillDivisionSelects() {
    const all = [`<option value="all">Club-wide (all 12 divisions)</option>`]
      .concat(DIVISION_SHORT.map((name, i) => `<option value="${i + 1}">${pad2(i + 1)} · ${name}</option>`)).join('');
    ['authDivision', 'deadlineDivision', 'meetingDivision'].forEach(id => { const el = document.getElementById(id); if (el) el.innerHTML = all; });
    renderAssignmentDomains();
    renderMeetingDomains();
    const fileDiv = $('#fileDivision');
    if (fileDiv) fileDiv.innerHTML = DIVISION_SHORT.map((name, i) => `<option value="${i + 1}">${pad2(i + 1)} · ${name}</option>`).join('');
    const authDiv = $('#authDivision');
    if (authDiv) authDiv.innerHTML = DIVISION_SHORT.map((name, i) => `<option value="${i + 1}">${pad2(i + 1)} · ${name}</option>`).join('');
  }

  function updateAuthModeUI() {
    const note = $('#authModeEyebrow');
    if (cloud.ready) {
      const forgot = $('#authForgot'); if (forgot) forgot.hidden = false;
      if (note) note.textContent = 'Club portal connected — sign in with your Supabase member email and password.';
    
    ['#signupTab', '#createAccountTab', '#demoBox', '#demoAccess', '#demoFill', '#demoButton',
     '#loginUserIdField', '#signupUserIdField', '#signupPasswordField', '#signupFullNameField', '#signupDivisionField'
    ].forEach(sel => {
      document.querySelectorAll(sel).forEach(el => { el.hidden = true; el.style.display = 'none'; });
    });
  } else if (cloud.failed) {
      if (note) note.textContent = 'Cloud unreachable right now — accounts work locally in this browser.';
    } else {
      if (note) note.textContent = 'Sign in requires an active account in Supabase Users.';
    }
  }

  function updateUserChrome(member) {
    const nameEl = $('#memberName');
    const useridEl = $('#memberUserid');
    const roleEl = $('#memberRole');
    const avatarEl = $('#memberAvatar');
    const logout = $('#portalLogout') || $('#logoutButton');
    if (member) {
      if (nameEl) nameEl.hidden = false; if (logout) logout.hidden = false;
      if (nameEl) nameEl.textContent = member.name || 'Member';
      if (useridEl) useridEl.textContent = `@${member.userid}`;
      if (avatarEl) avatarEl.textContent = (member.name || 'GT').slice(0, 2).toUpperCase();
      if (roleEl) { if (canPublish(member)) { roleEl.hidden = false; roleEl.textContent = member.isAdmin ? 'Officer' : 'Division lead'; } else roleEl.hidden = true; }
    } else {
      if (logout) logout.hidden = true; if (roleEl) roleEl.hidden = true;
    }
  }

  async function doLogout() {
    if (cloud.ready) {
      try { await cloud.client.auth.signOut(); } catch (e) { /* ignore */ }
      cloud.member = null;
    }
    const db = readMembers(); db.session = null; writeMembers(db);
    showToast('Logged out.');
    boot();
  }

  function bindAuth() {
    $('#authForgot')?.addEventListener('click', async () => {
      if (!cloud.ready) return;
      const email = ((form.querySelector('input[name=email]') || form.querySelector('input[name=userid]'))?.value || '').trim();
      if (!email) { status.textContent = 'Enter your email above first.'; return; }
      try {
        const { error } = await cloud.client.auth.resetPasswordForEmail(email);
        status.textContent = error ? error.message : 'Reset link sent — check your inbox.';
        status.classList.toggle('is-ok', !error);
      } catch (e) { status.textContent = 'Could not send the reset email.'; }
    });
    ($('#portalLogout') || $('#logoutButton'))?.addEventListener('click', doLogout);

    form?.addEventListener('submit', async event => {
      event.preventDefault();
      const data = Object.fromEntries(new FormData(form).entries());
      const userid = (data.userid || '').trim().toLowerCase();
      const password = data.password || '';
      status.classList.remove('is-ok');

      if (!/^[a-z0-9_]{4,20}$/.test(userid)) { status.textContent = 'User ID must be 4–20 letters, numbers or underscores.'; return; }
      if (password.length < 6) { status.textContent = 'Password must be at least 6 characters.'; return; }

      const email = (data.email || '').trim().toLowerCase();
      const authEmail = email || (userid.includes('@') ? userid : `${userid}@srmist.edu.in`);
      if (!cloud.ready || !cloud.client) { status.textContent = 'Account service not ready — check config/Supabase.'; return; }
      if (userid || email) {
        try {
          submit.disabled = true;
          const { error } = await cloud.client.auth.signInWithPassword({ email: authEmail, password });
          if (error) { status.textContent = error.message || 'Wrong user ID or password.'; return; }
          await refreshCloudMember();
          const displayName = (cloud.member && (cloud.member.name || cloud.member.userid)) || userid || authEmail;
          showToast(`Signed in as ${String(displayName).split(' ')[0]}.`);
          boot();
        } catch (error) {
          status.textContent = (error && error.message) || 'Cloud sign-in failed — try again.';
        } finally {
          submit.disabled = false;
        }
        return;
      }

      const db = readMembers();
const member = db.members[userid];
        const hash = await hashPassword(password, member ? member.salt : 'nosalt');
        if (!member || member.hash !== hash) { status.textContent = 'Wrong user ID or password.'; return; }
        db.session = userid;
        writeMembers(db);
        showToast(`Signed in as ${member.name.split(' ')[0]}.`);
      
      boot();
    });
  }

  /* ================= DATA LAYER ================= */
  async function loadAssignments(member) {
    if (isCloud()) {
      const { data, error } = await cloud.client.from('assignments').select('*, author_profile:created_by(name)').order('due_date', { ascending: true });
      if (error) { showToast('Could not load assignments.'); return []; }
      let mine = [];
      if (data) {
        const { data: comps } = await cloud.client.from('assignment_completions').select('*').eq('member_id', member.id);
        const doneMap = {};
        (comps || []).forEach(c => { doneMap[c.assignment_id] = c; });
        mine = data.filter(row => matchesDomainList(member, row)).map(row => ({ ...row, author: (row.author_profile && row.author_profile.name) || 'Officer', completion: doneMap[row.id] || null }));
      }
      return mine;
    }
    const store = readLocal();
    return (store.assignments.length ? store.assignments : SAMPLE_ASSIGNMENTS).filter(a => matchesDomainList(member, a))
      .map(a => ({ ...a, completion: (a.doneBy || {})[member.userid] || null }));
  }

  async function loadDeadlines(member) {
    if (isCloud()) {
      const { data, error } = await cloud.client.from('deadlines').select('*').order('due_date', { ascending: true });
      if (error) { showToast('Could not load deadlines.'); return []; }
      return (data || []).filter(row => row.member_id === null && visibleTo(member, row.division));
    }
    const store = readLocal();
    return store.deadlines.filter(d => !d.userid && visibleTo(member, d.division))
      .sort((a, b) => new Date(a.due_date) - new Date(b.due_date));
  }

  async function loadMeetings(member) {
    if (isCloud()) {
      const { data, error } = await cloud.client.from('meetings').select('*').order('starts_at', { ascending: true });
      if (error) { showToast('Could not load meetings.'); return []; }
      const rows = (data || []).filter(row => Array.isArray(row.domains) && row.domains.length ? row.domains.some(d => visibleTo(member, d)) : visibleTo(member, row.division));
      if (!rows.length) return SAMPLE_MEETINGS.filter(m => Array.isArray(m.domains) && m.domains.length ? m.domains.some(d => visibleTo(member, d)) : visibleTo(member, m.division));
      if (!cloud.client) return rows;
      const ids = rows.map(r => r.id).filter(Boolean);
      const { data: rsvpRows } = await cloud.client.from('meeting_rsvps').select('*').in('meeting_id', ids);
      const byMeeting = new Map();
      (rsvpRows || []).forEach(r => {
        if (r.status && r.status !== 'going') return;
        const arr = byMeeting.get(String(r.meeting_id)) || [];
        arr.push(r);
        byMeeting.set(String(r.meeting_id), arr);
      });
      return rows.map(r => ({ ...r, rsvps: byMeeting.get(String(r.id)) || [] }));
    }
    const store = readLocal();
    return (store.meetings.length ? store.meetings : SAMPLE_MEETINGS).filter(m => Array.isArray(m.domains) && m.domains.length ? m.domains.some(d => visibleTo(member, d)) : visibleTo(member, m.division));
  }

  async function loadFiles() {
    if (isCloud()) {
      const { data, error } = await cloud.client.from('drive_files').select('*, profiles:uploader(name,userid)').order('created_at', { ascending: false }).limit(60);
      if (error) { showToast('Could not load files.'); return []; }
      return (data || []).map(row => ({
        id: row.id, name: row.name, kind: row.kind, folder: row.folder, url: row.web_url,
        size: row.size, when: row.created_at, via: row.folder.includes('/') ? 'drive' : 'portal',
        uploader: (row.profiles && (row.profiles.name || row.profiles.userid)) || 'Member'
      }));
    }
    return readLocal().files;
  }

  /* ================= RENDER ================= */
  let cache = { assignments: [], deadlines: [], meetings: [], files: [] };

  function tagForDue(due, done) {
    if (done) return '<span class="tag is-calm">done</span>';
    const n = daysUntil(due);
    if (Number.isNaN(n)) return '';
    if (n < 0) return '<span class="tag is-hot">overdue</span>';
    if (n <= 2) return '<span class="tag is-hot">' + relDue(due) + '</span>';
    return `<span class="tag">${relDue(due)}</span>`;
  }

  async function renderAll(member) {
    const [assignments, deadlines, meetings, files] = await Promise.all([
      loadAssignments(member), loadDeadlines(member), loadMeetings(member), loadFiles()
    ]);
    cache = { assignments, deadlines, meetings, files };
    renderStats(member);
    renderNext(member);
    renderAnnouncements(member);
    renderAssignments(member);
    renderDeadlines(member);
    renderMeetings(member);
    renderFiles();
    bindSectionTabs();
    bindPortalActions();
  }

  function renderStats(member) {
    const open = cache.assignments.filter(a => !a.completion).length;
    const upcoming = cache.deadlines.filter(d => !d.done && daysUntil(d.due_date) >= 0);
    const nextMeeting = cache.meetings.find(m => new Date(m.starts_at) > new Date());
    const setText = (sel, val) => { const el = $(sel); if (el) el.textContent = val; };

    setText('#openStat', String(open));
    setText('#openStatNote', `${cache.assignments.length} total in view`);
    setText('#deadlineStat', upcoming[0] ? fmtDay(upcoming[0].due_date) : '—');
    setText('#deadlineStatNote', upcoming[0] ? `${upcoming.length} active deadline${upcoming.length === 1 ? '' : 's'}` : 'No upcoming deadline');
    setText('#meetingStat', nextMeeting ? fmtDay(nextMeeting.starts_at) : '—');
    setText('#meetingStatNote', nextMeeting ? nextMeeting.title : 'No session scheduled');
    setText('#fileStat', String(cache.files.length));
    setText('#fileStatNote', 'Visible to your account');

    const grid = $('#statGrid');
    if (grid) {
      grid.innerHTML = `
        <div class="stat-card"><dt>Open assignments</dt><dd>${open}</dd><small>${cache.assignments.length} total in view</small></div>
        <div class="stat-card"><dt>Active deadlines</dt><dd>${upcoming.length}</dd><small>${upcoming[0] ? `next: ${fmtDay(upcoming[0].due_date)}` : 'none pending'}</small></div>
        <div class="stat-card"><dt>Next meeting</dt><dd style="font-size:20px">${nextMeeting ? fmtDay(nextMeeting.starts_at) : '—'}</dd><small>${nextMeeting ? escapeHtml(nextMeeting.title) : 'nothing scheduled'}</small></div>
        <div class="stat-card"><dt>Files filed</dt><dd>${cache.files.length}</dd><small>club Drive &amp; portal storage</small></div>`;
    }
  }

  function renderNext() {
    const rows = [];
    const dl = cache.deadlines.filter(d => !d.done).sort((a, b) => new Date(a.due_date) - new Date(b.due_date))[0];
    if (dl) rows.push(`<div class="next-item"><span><strong>${escapeHtml(dl.title)}</strong><small>Deadline</small></span><span class="when">${fmtDate(dl.due_date)}</span></div>`);
    const as = cache.assignments.filter(a => !a.completion)[0];
    if (as) rows.push(`<div class="next-item"><span><strong>${escapeHtml(as.title)}</strong><small>Assignment · ${escapeHtml(divisionLabel(as.division))}</small></span><span class="when">${fmtDate(as.due_date)}</span></div>`);
    const mt = cache.meetings.find(m => new Date(m.starts_at) > new Date());
    if (mt) rows.push(`<div class="next-item"><span><strong>${escapeHtml(mt.title)}</strong><small>Meeting</small></span><span class="when">${fmtDate(mt.starts_at)}</span></div>`);
    const dashNext = $('#dashNext'); if (dashNext) dashNext.innerHTML = rows.join('') || '<p class="next-empty">All clear — nothing scheduled.</p>';
  }

  const SAMPLE_ANNOUNCEMENTS = [
    { title: 'Impeller CAM pass complete', body: 'Five-axis roughing on the centrifugal impeller finished at 92% stock removal. Finishing pass is scheduled for the Saturday session.', daysAgo: 2 },
    { title: 'Static test cell — calibration week', body: 'Thrust-frame load cell calibration is booked with the instrumentation lab. Observer spots at hot fires are open for members.', daysAgo: 6 }
  ];

  function renderAnnouncements(member) {
    const box = $('#dashAnnouncements');
    if (!box) return;
    if (cloud.ready) {
      cloud.client.from('announcements').select('title,body,created_at').order('created_at', { ascending: false }).limit(8)
        .then(({ data, error }) => {
          const items = (!error && data) ? data : [];
          box.innerHTML = (items.length ? items.map(annRow).join('') : '<p class="ann-empty">No announcements yet.</p>')
            + (member && member.isAdmin ? `
              <form class="ann-form" id="annForm">
                <input name="title" maxlength="90" required placeholder="Announcement title">
                <textarea name="body" maxlength="600" required placeholder="What should the club know?"></textarea>
                <button class="cta cta-ghost" type="submit">Post announcement</button>
              </form>` : '');
          const f = $('#annForm');
          if (f) f.addEventListener('submit', async e => {
            e.preventDefault();
            const d = Object.fromEntries(new FormData(f).entries());
            try {
              const { error: err } = await cloud.client.from('announcements').insert({ title: d.title.trim(), body: d.body.trim(), author: member.id });
              if (err) throw err;
              showToast('Announcement posted.');
              renderAnnouncements(member);
            } catch (err) { showToast('Could not post — check table permissions.'); }
          });
        });
      return;
    }
    box.innerHTML = SAMPLE_ANNOUNCEMENTS.map(a => annRow({
      title: a.title, body: a.body, created_at: new Date(Date.now() - a.daysAgo * 86400000).toISOString()
    }, true)).join('') + '<p class="ann-empty">Sample posts — connect the club portal (Supabase) for live announcements.</p>';
  }

  function annRow(item, isSample) {
    const when = item.created_at || new Date().toISOString();
    const label = fmtDay(when);
    return `<article class="announcement${isSample ? ' is-sample' : ''}">
      <header><strong>${escapeHtml(item.title)}</strong><time datetime="${when}">${label}</time></header>
      <p>${escapeHtml(item.body)}</p></article>`;
  }

  function matchesDomainList(member, item) {
    const list = Array.isArray(item.domains) && item.domains.length ? item.domains : [item.division];
    return list.some(d => d && visibleTo(member, d));
  }

  function renderAssignments(member) {
    const box = $('#assignmentList');
    const items = cache.assignments;
    box.innerHTML = items.length ? items.map(a => {
      const done = !!a.completion;
      return `<article class="item-card${done ? ' is-done' : ''}" data-id="${escapeHtml(a.id)}">
        <div class="item-top">
          <span class="item-title">${escapeHtml(a.title)}</span>
          <span class="item-tags">${(Array.isArray(a.domains) && a.domains.length ? a.domains : [a.division]).filter(Boolean).map(d => `<span class="tag">${escapeHtml(divisionLabel(d))}</span>`).join('')}${tagForDue(a.due_date, done)}</span>
        </div>
        ${a.body ? `<p class="item-body">${escapeHtml(a.body)}</p>` : ''}
        <div class="item-meta">
          <span>Due ${fmtDate(a.due_date)} · ${relDue(a.due_date)}</span>
          <span>by ${escapeHtml(a.author || a.profiles && a.profiles.name || 'Officer')}</span>
          ${a.completion && a.completion.file_url ? `<a href="${escapeHtml(a.completion.file_url)}" target="_blank" rel="noopener">submission ↗</a>` : ''}
        </div>
        ${done
          ? `<div class="item-actions"><button class="mini-btn" data-act="uncomplete" type="button">Reopen</button></div>`
          : `<div class="submission-row">
               <input type="file" data-subfile aria-label="Submission file (optional)">
               <button class="mini-btn" data-act="complete" type="button">Mark done &amp; attach</button>
             </div>`}
        ${canPublish(member) ? `<div class="item-actions"><button class="mini-btn is-danger" data-act="del" type="button">Delete</button></div>` : ''}
      </article>`;
    }).join('') : '<p class="list-empty">No assignments for your division yet.</p>';

    $$('[data-act]', box).forEach(btn => btn.addEventListener('click', () => actOnAssignment(member, btn)));
  }

  async function actOnAssignment(member, btn) {
    const card = btn.closest('.item-card');
    const id = card.dataset.id;
    const item = cache.assignments.find(a => String(a.id) === id);
    if (!item) return;
    const act = btn.dataset.act;
    try {
      if (act === 'complete') {
        const fileInput = card.querySelector('[data-subfile]');
        let fileUrl = null;
        const file = fileInput && fileInput.files ? fileInput.files[0] : null;
        if (file) {
          btn.disabled = true; btn.textContent = 'Uploading…';
          const up = await uploadFile(member, file, 'Assignments', item.division);
          fileUrl = up.url;
        }
        if (isCloud()) {
          const { error } = await cloud.client.from('assignment_completions')
            .upsert({ assignment_id: id, member_id: member.id, file_url: fileUrl, note: '' });
          if (error) throw error;
        } else {
          const store = readLocal();
          const target = store.assignments.find(a => String(a.id) === id);
          if (target) {
            target.doneBy = target.doneBy || {};
            target.doneBy[member.userid] = { file_url: fileUrl, done_at: new Date().toISOString() };
            writeLocal(store);
          }
        }
        showToast('Assignment marked done.');
      } else if (act === 'uncomplete') {
        if (isCloud()) {
          const { error } = await cloud.client.from('assignment_completions').delete().eq('assignment_id', id).eq('member_id', member.id);
          if (error) throw error;
        } else {
          const store = readLocal();
          const target = store.assignments.find(a => String(a.id) === id);
          if (target && target.doneBy) { delete target.doneBy[member.userid]; writeLocal(store); }
        }
        showToast('Assignment reopened.');
      } else if (act === 'del') {
        if (!confirm('Delete this assignment for everyone?')) return;
        if (isCloud()) {
          const { error } = await cloud.client.from('assignments').delete().eq('id', id);
          if (error) throw error;
        } else {
          const store = readLocal();
          store.assignments = store.assignments.filter(a => String(a.id) !== id);
          writeLocal(store);
        }
        showToast('Assignment deleted.');
      }
    } catch (e) {
      showToast('Action failed — check permissions.');
    }
    try {
      renderAll(member);
    } catch (err) {
      console.error('renderAll partial error:', err);
    }
  }

  function renderDeadlines(member) {
    const box = $('#deadlineList');
    const items = cache.deadlines;
    box.innerHTML = items.length ? items.map(d => `
      <article class="item-card${d.done ? ' is-done' : ''}" data-id="${escapeHtml(d.id)}">
        <div class="item-top">
          <span class="item-title">${escapeHtml(d.title)}</span>
          <span class="item-tags">
            <span class="tag">${escapeHtml(divisionLabel(d.division))}</span>
            ${tagForDue(d.due_date, d.done)}
          </span>
        </div>
        <div class="item-meta"><span>Due ${fmtDate(d.due_date)} · ${relDue(d.due_date)}</span></div>
        <div class="item-actions">
          <button class="mini-btn" data-act="${d.done ? 'reopen' : 'done'}" type="button">${d.done ? 'Reopen' : 'Mark done'}</button>
          ${canPublish(member) ? '<button class="mini-btn is-danger" data-act="del" type="button">Delete</button>' : ''}
        </div>
      </article>`).join('') : '<p class="list-empty">No deadlines assigned yet. Officers can assign deadlines using the button above.</p>';

    $$('[data-act]', box).forEach(btn => btn.addEventListener('click', () => actOnDeadline(member, btn)));
  }

  async function actOnDeadline(member, btn) {
    const card = btn.closest('.item-card');
    const id = card.dataset.id;
    const act = btn.dataset.act;
    try {
      if (isCloud()) {
        if (act === 'done' || act === 'reopen') {
          const { error } = await cloud.client.from('deadlines').update({ done: act === 'done' }).eq('id', id);
          if (error) throw error;
        } else if (act === 'del') {
          const { error } = await cloud.client.from('deadlines').delete().eq('id', id);
          if (error) throw error;
        }
      } else {
        const store = readLocal();
        const target = store.deadlines.find(d => String(d.id) === id);
        if (!target) return;
        if (act === 'done' || act === 'reopen') target.done = act === 'done';
        else if (act === 'del') store.deadlines = store.deadlines.filter(d => String(d.id) !== id);
        writeLocal(store);
      }
      showToast(act === 'del' ? 'Deadline deleted.' : act === 'done' ? 'Nice — deadline cleared.' : 'Deadline reopened.');
    } catch (e) {
      showToast('Action failed — check permissions.');
    }
    renderAll(member);
  }

  
  const SESSION_TYPE_LABELS = {
    testing: 'Testing',
    design: 'Design',
    lab: 'Lab',
    general: 'Meeting'
  };

  function meetingRsvpsFor(m) {
    if (Array.isArray(m.rsvps)) return m.rsvps;
    return [];
  }

  async function toggleMeetingRsvp(member, meetingId) {
    if (!member) return;
    const target = cache.meetings.find(item => String(item.id) === String(meetingId));
    if (!target) return;
    const currentList = meetingRsvpsFor(target);
    const uid = String(member.id || member.email || member.name || 'member');
    const existingIdx = currentList.findIndex(r => String(r.user_id || r.id) === uid);
    const going = existingIdx === -1;

    try {
      if (isCloud() && cloud.client) {
        if (going) {
          const { error } = await cloud.client.from('meeting_rsvps').upsert({
            meeting_id: meetingId,
            user_id: member.id,
            member_name: member.name || member.email || 'Member',
            status: 'going'
          });
          if (error) throw error;
        } else {
          const { error } = await cloud.client.from('meeting_rsvps').delete().eq('meeting_id', meetingId).eq('user_id', member.id);
          if (error) throw error;
        }
      } else {
        const store = readLocal();
        const list = (store.meetings || []).map(item => {
          if (String(item.id) !== String(meetingId)) return item;
          const prev = meetingRsvpsFor(item).filter(r => String(r.user_id || r.id) !== uid);
          if (going) prev.push({ user_id: uid, member_name: member.name || 'Member', status: 'going' });
          return { ...item, rsvps: prev };
        });
        store.meetings = list;
        writeLocal(store);
      }
      if (going) {
        target.rsvps = currentList.concat([{ user_id: uid, member_name: member.name || 'Member', status: 'going' }]);
        showToast('RSVP confirmed.');
      } else {
        target.rsvps = currentList.filter(r => String(r.user_id || r.id) !== uid);
        showToast('RSVP removed.');
      }
    } catch (err) {
      showToast('Could not update RSVP — check permissions.');
    }
    renderMeetings(member);
  }

  let activeMeetingTrack = 'all';

  function renderMeetings(member) {
    const box = $('#meetingList');
    const now = Date.now();
    const filtered = activeMeetingTrack === 'all'
      ? cache.meetings
      : cache.meetings.filter(m => String(m.session_type || m.sessionType || 'general').toLowerCase() === activeMeetingTrack);
    const sorted = filtered.slice().sort((a, b) => new Date(a.starts_at) - new Date(b.starts_at));
    const trackBar = `<div class="filter-row" style="display:flex;flex-wrap:wrap;gap:8px;margin-bottom:14px;">` +
      [['all', 'All'], ['testing', 'Testing'], ['design', 'Design'], ['lab', 'Lab']].map(([key, label]) =>
        `<button class="mini-btn${activeMeetingTrack === key ? ' is-active' : ''}" type="button" data-meeting-track="${key}">${label}</button>`
      ).join('') + `</div>`;
    box.innerHTML = trackBar + (sorted.length ? sorted.map(m => {
      const past = new Date(m.starts_at).getTime() < now;
      const rsvps = meetingRsvpsFor(m);
      const uid = String((member && (member.id || member.email || member.name)) || '');
      const isGoing = rsvps.some(r => String(r.user_id || r.id) === uid);
      const trackLabel = SESSION_TYPE_LABELS[(m.session_type || m.sessionType || 'general').toLowerCase()] || 'Meeting';
      const domainList = Array.isArray(m.domains) && m.domains.length ? m.domains : [m.division];
      const domainBadges = domainList.map(d => `<span class="tag">${escapeHtml(divisionLabel(d))}</span>`).join('');
      const rsvpNames = rsvps.slice(0, 4).map(r => escapeHtml(r.member_name || r.name || 'Member')).join(', ');
      const extraCount = rsvps.length > 4 ? ` +${rsvps.length - 4}` : '';
      return `<article class="item-card${past ? ' is-done' : ''}" data-id="${escapeHtml(m.id)}">
        <div class="item-top">
          <span class="item-title">${escapeHtml(m.title)}</span>
          <span class="item-tags"><span class="tag">${escapeHtml(trackLabel)}</span>${domainBadges}${past ? '<span class="tag">past</span>' : ''}</span>
        </div>
        ${m.agenda ? `<p class="item-body">${escapeHtml(m.agenda)}</p>` : ''}
        <div class="item-meta">
          <span>${fmtDate(m.starts_at)}</span>
          ${m.location ? `<span>📍 ${escapeHtml(m.location)}</span>` : ''}
          ${m.link ? `<a href="${escapeHtml(m.link)}" target="_blank" rel="noopener">Join meeting ↗</a>` : ''}
          <span>${rsvps.length} RSVP${rsvps.length === 1 ? '' : 's'}${rsvps.length ? ` (${rsvpNames}${extraCount})` : ''}</span>
        </div>
        <div class="item-actions">
          <button class="mini-btn${isGoing ? ' is-active' : ''}" data-rsvp-meeting type="button">${isGoing ? 'Going ✓' : 'RSVP'}</button>
          ${canPublish(member) ? `<button class="mini-btn is-danger" data-del-meeting type="button">Delete</button>` : ''}
        </div>
      </article>`;
    }).join('') : '<p class="list-empty">No sessions in this track.</p>');

    $$('[data-meeting-track]', box).forEach(btn => btn.addEventListener('click', () => {
      activeMeetingTrack = btn.dataset.meetingTrack || 'all';
      renderMeetings(member);
    }));

    $$('[data-rsvp-meeting]', box).forEach(btn => btn.addEventListener('click', () => {
      const id = btn.closest('.item-card').dataset.id;
      toggleMeetingRsvp(member, id);
    }));

    $$('[data-del-meeting]', box).forEach(btn => btn.addEventListener('click', async () => {
      const id = btn.closest('.item-card').dataset.id;
      if (!confirm('Delete this meeting?')) return;
      try {
        if (isCloud()) {
          const { error } = await cloud.client.from('meetings').delete().eq('id', id);
          if (error) throw error;
        } else {
          const store = readLocal();
          store.meetings = store.meetings.filter(m => String(m.id) !== id);
          writeLocal(store);
        }
        showToast('Meeting deleted.');
      } catch (e) { showToast('Action failed — check permissions.'); }
      renderAll(member);
    }));
  }

  function renderFiles() {
    const box = $('#fileList');
    const items = cache.files;
    box.innerHTML = items.length ? items.map(f => `
      <article class="item-card">
        <div class="item-top">
          <span class="item-title">${escapeHtml(f.name)}</span>
          <span class="item-tags"><span class="tag">${escapeHtml(f.kind || 'General')}</span><span class="tag">${f.via === 'drive' ? 'Google Drive' : 'Portal storage'}</span></span>
        </div>
        <div class="item-meta">
          <span>${escapeHtml(f.uploader || '')} · ${f.when ? fmtDay(f.when) : ''} · ${formatBytes(f.size || 0)}</span>
          ${f.folder ? `<span>📁 ${escapeHtml(f.folder)}</span>` : ''}
          <a href="${escapeHtml(f.url)}" target="_blank" rel="noopener">Open ↗</a>
        </div>
      </article>`).join('') : '<p class="list-empty">Nothing filed yet — upload the first document.</p>';
  }

  /* ================= PUBLISH FORMS (officers & leads) ================= */
  function bindPublishForms() {
    const member = currentMember();
    const show = id => { const el = $(id); if (el) el.hidden = false; };
    const hide = id => { const el = $(id); if (el) el.hidden = true; };

    if (canPublish(member)) {
      const b1 = $('#newAssignmentBtn'); if (b1) b1.hidden = false;
      const b2 = $('#newDeadlineBtn'); if (b2) b2.hidden = false;
      const b3 = $('#newMeetingBtn'); if (b3) b3.hidden = false;
    }

    $('#newAssignmentBtn')?.addEventListener('click', () => {
      if (typeof renderAssignmentDomains === 'function') {
        renderAssignmentDomains();
      } else {
        const assignBox = document.getElementById('assignmentDomains');
        if (assignBox && typeof DIVISION_SHORT !== 'undefined' && typeof pad2 === 'function') {
          assignBox.innerHTML = [
            '<label class="domain-chip"><input type="checkbox" name="assignDomain" value="all"><span>Club-wide (all 12)</span></label>'
          ].concat(DIVISION_SHORT.map((name, i) =>
            `<label class="domain-chip"><input type="checkbox" name="assignDomain" value="${i + 1}"><span>${pad2(i + 1)} · ${name}</span></label>`
          )).join('');
        }
      }
      show('#assignmentForm');
    });
    $('#assignmentCancel')?.addEventListener('click', () => hide('#assignmentForm'));
    $('#newDeadlineBtn')?.addEventListener('click', () => show('#deadlineForm'));
    $('#deadlineCancel')?.addEventListener('click', () => hide('#deadlineForm'));
    $('#newMeetingBtn')?.addEventListener('click', () => { renderMeetingDomains(); show('#meetingForm'); });
    const quickScheduleBtn = $('#quickScheduleMeetingBtn');
    if (quickScheduleBtn) {
      quickScheduleBtn.addEventListener('click', () => {
        show('#meetingForm');
        const form = $('#meetingForm');
        if (form) form.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      });
    }
    $('#meetingCancel')?.addEventListener('click', () => hide('#meetingForm'));

    $('#assignmentForm')?.addEventListener('submit', async e => {
      const member = currentMember();
      e.preventDefault();
      const d = Object.fromEntries(new FormData(e.target).entries());
      const dueVal = d.due || d.dueAt;
      const selectedDomains = Array.from(
        e.target.querySelectorAll('input[name="assignDomain"]:checked')
      ).map(box => box.value);
      if (!d.title.trim() || !dueVal) { showToast('Title and due date are required.'); return; }
      if (!selectedDomains.length) { showToast('Pick at least one domain.'); return; }
      try {
        if (isCloud()) {
          const { error } = await cloud.client.from('assignments')
            .insert({ title: d.title.trim(), body: (d.body || '').trim(), division: selectedDomains[0], domains: selectedDomains, due_date: toIso(dueVal), created_by: member.id });
          if (error) throw error;
        } else {
          const store = readLocal();
          store.assignments.unshift({
            id: `loc-${Date.now()}`, title: d.title.trim(), body: (d.body || '').trim(),
            division: selectedDomains[0], domains: selectedDomains, due_date: toIso(dueVal), author: member.name, doneBy: {}
          });
          writeLocal(store);
        }
        showToast('Assignment published.');
        e.target.reset(); hide('#assignmentForm');
      } catch (err) { showToast('Could not publish — check table permissions.'); }
      renderAll(member);
    });

    $('#deadlineForm')?.addEventListener('submit', async e => {
      const member = currentMember();
      e.preventDefault();
      const d = Object.fromEntries(new FormData(e.target).entries());
      if (!d.title.trim() || !d.due) { showToast('Title and due date are required.'); return; }
      try {
        if (isCloud()) {
          const { error } = await cloud.client.from('deadlines')
            .insert({ title: d.title.trim(), division: d.division, due_date: toIso(dueVal), created_by: member.id, member_id: null });
          if (error) throw error;
        } else {
          const store = readLocal();
          store.deadlines.push({ id: `loc-${Date.now()}`, title: d.title.trim(), division: d.division, due_date: toIso(dueVal), done: false, userid: null });
          writeLocal(store);
        }
        showToast('Deadline assigned.');
        e.target.reset(); hide('#deadlineForm');
      } catch (err) { showToast('Could not assign — check table permissions.'); }
      renderAll(member);
    });

    $('#meetingForm')?.addEventListener('submit', async e => {
      const member = currentMember();
      e.preventDefault();
      const d = Object.fromEntries(new FormData(e.target).entries());
      const checkedDomains = Array.from(e.target.querySelectorAll('input[name="meetingDomain"]:checked')).map(b => b.value);
      const selectedDomains = checkedDomains.length ? checkedDomains : (d.division ? [d.division] : ['all']);
      const primaryDivision = selectedDomains.includes('all') ? 'all' : selectedDomains[0];
      const sessionType = (d.sessionType || 'general').toLowerCase();
      if (!d.title.trim() || !d.starts) { showToast('Title and start time are required.'); return; }
      try {
        if (isCloud()) {
          const { error } = await cloud.client.from('meetings')
            .insert({ title: d.title.trim(), agenda: (d.agenda || '').trim(), division: primaryDivision, domains: selectedDomains, session_type: sessionType, starts_at: toIso(d.starts), location: (d.location || '').trim(), link: (d.link || '').trim(), created_by: member.id });
          if (error) throw error;
        } else {
          const store = readLocal();
          store.meetings.unshift({
            id: `loc-${Date.now()}`, title: d.title.trim(), agenda: (d.agenda || '').trim(),
            division: primaryDivision, domains: selectedDomains, session_type: sessionType, starts_at: toIso(d.starts), location: (d.location || '').trim(), link: (d.link || '').trim(), rsvps: []
          });
          writeLocal(store);
        }
        showToast('Meeting scheduled.');
        e.target.reset(); hide('#meetingForm');
      } catch (err) { showToast('Could not schedule — check table permissions.'); }
      renderAll(member);
    });
  }

  /* ================= FILE UPLOAD (Google Drive via Apps Script, Supabase fallback) ================= */
  function academicYear() {
    const now = new Date();
    const y = now.getMonth() >= 6 ? now.getFullYear() : now.getFullYear() - 1;
    return `${y}-${String((y + 1) % 100).padStart(2, '0')}`;
  }

  function fileToBase64(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result).split(',')[1] || '');
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(file);
    });
  }

  async function uploadFile(member, file, kind, division) {
    const cfg = window.GTDC_CONFIG || {};
    const year = academicYear();
    const divName = division === 'all' ? 'Club-wide' : `Division ${pad2(Number(division))}`;
    const folderPath = `GTDC MK-I/${year}/${divName}/${kind}`;
    const safeName = file.name.replace(/[^\w.-]+/g, '_');

    if (cfg.driveEndpoint && cfg.driveToken) {
      const data = await fileToBase64(file);
      const resp = await fetch(cfg.driveEndpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify({ token: cfg.driveToken, path: folderPath, name: file.name, mime: file.type || 'application/octet-stream', data })
      });
      if (!resp.ok) throw new Error('drive upload failed');
      const json = await resp.json();
      return { url: json.url, folder: folderPath, via: 'drive' };
    }

    if (isCloud()) {
      const path = `${divName}/${kind}/${Date.now()}-${safeName}`;
      const { error: upErr } = await cloud.client.storage.from('shared').upload(path, file);
      if (upErr) throw upErr;
      const { data: pub } = cloud.client.storage.from('shared').getPublicUrl(path);
      return { url: pub.publicUrl, folder: folderPath, via: 'supabase' };
    }
    throw new Error('No storage configured');
  }

  function bindUpload() {
    const cfg = window.GTDC_CONFIG || {};
    const _el_filesModeNote = $('#filesModeNote'); if (_el_filesModeNote) _el_filesModeNote.textContent = (cfg.driveEndpoint && cfg.driveToken)
      ? 'Uploads are filed automatically into the club Google Drive: academic year → division → category.'
      : 'Google Drive not connected yet — uploads go to portal storage (Supabase). See README-PORTAL.md for the Drive hookup.';

    $('#fileUploadForm')?.addEventListener('submit', async e => {
      const member = currentMember();
      e.preventDefault();
      const d = Object.fromEntries(new FormData(e.target).entries());
      const input = $('#fileInput');
      const file = input.files && input.files[0];
      if (!file) { showToast('Pick a file first.'); return; }
      const btn = e.target.querySelector('button[type=submit]');
      btn.disabled = true; btn.textContent = 'Filing…';
      try {
        const up = await uploadFile(member, file, d.kind, d.division);
        if (isCloud()) {
          const { error } = await cloud.client.from('drive_files').insert({
            name: file.name, kind: d.kind, folder: up.folder, web_url: up.url,
            size: file.size, mime: file.type || '', uploader: member.id
          });
          if (error) throw error;
        } else {
          const store = readLocal();
          store.files.unshift({ id: `loc-${Date.now()}`, name: file.name, kind: d.kind, folder: up.folder, url: up.url, size: file.size, when: new Date().toISOString(), uploader: member.name, via: 'portal' });
          writeLocal(store);
        }
        showToast(`Filed under ${up.folder}`);
        input.value = '';
      } catch (err) {
        showToast('Upload failed — check the Drive app / storage policies.');
      }
      btn.disabled = false; btn.textContent = 'Upload to Drive';
      renderAll(member);
    });
  }

  /* ================= SHELL ================= */
/* GTDC data-go-view & sync bindings */
  function bindPortalActions() {
    document.querySelectorAll('[data-go-view]').forEach(btn => {
      if (btn.dataset.boundGoView) return;
      btn.dataset.boundGoView = '1';
      btn.addEventListener('click', () => {
        const view = btn.getAttribute('data-go-view');
        const tab = document.querySelector(`[data-tab="${view}"], [data-view="${view}"]`);
        if (tab) { tab.click(); return; }
        const sec = document.getElementById(view) || document.querySelector(`[data-section="${view}"]`);
        if (sec) sec.scrollIntoView({ behavior: 'smooth', block: 'start' });
      });
    });
    const syncBtn = document.querySelector('#syncBtn, #portalSync, [data-sync]');
    if (syncBtn && !syncBtn.dataset.boundSync) {
      syncBtn.dataset.boundSync = '1';
      syncBtn.addEventListener('click', async () => {
        if (typeof renderAll === 'function' && cloud?.member) await renderAll(cloud.member);
      });
    }
  }

  function bindTabs() {
    $$('.portal-tab').forEach(tab => tab.addEventListener('click', () => {
      $$('.portal-tab').forEach(t => t.classList.toggle('is-active', t === tab));
      ['dashboard', 'assignments', 'meetings', 'files'].forEach(name => {
        const panelEl = $(`#panel-${name}`); if (panelEl) panelEl.hidden = name !== tab.dataset.tab;
      });
    }));
  }

  function bindSectionTabs() {
    $$('.section-tab').forEach(tab => tab.addEventListener('click', () => {
      $$('.section-tab').forEach(t => t.classList.toggle('is-active', t === tab));
      ['assignments', 'deadlines'].forEach(name => {
        const panel = $(`#view-${name}`);
        if (panel) panel.hidden = name !== tab.dataset.view;
      });
    }));
  }

  let booted = false;
  function boot() {
    const member = currentMember();
    updateUserChrome(member);
    if (!member) {
      const lv = document.getElementById('loginView');
      const pv = document.getElementById('portalView');
      document.body.classList.remove('is-authenticated');
      if (lv) lv.hidden = false;
      if (pv) pv.hidden = true;
      updateAuthModeUI();
      return;
    }
    const lv = document.getElementById('loginView');
    const pv = document.getElementById('portalView');
    document.body.classList.add('is-authenticated');
    if (lv) lv.hidden = true;
    if (pv) pv.hidden = false;
    const welcomeTitle = $('#welcomeTitle'); if (welcomeTitle) welcomeTitle.textContent = `Welcome back, ${member.name.split(' ')[0]}`;
    const welcomeSub = $('#welcomeSubtitle'); if (welcomeSub) welcomeSub.textContent = `${divisionLabel(member.division)} · Member ID ${member.id}`;
    if (!booted) {
      booted = true;
      bindTabs();
      bindPublishForms();
      bindUpload();
    }
    renderAll(member);
  }

  function init() {
    fillDivisionSelects();
    bindAuth();
    // seedDemoMember() disabled for strict Supabase auth
    initCloud().then(connected => {
      if (!connected) boot();
      setTimeout(boot, 1500);
    }).catch(() => boot());
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();

