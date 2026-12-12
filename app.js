(() => {
  'use strict';

  const $ = (selector, scope = document) => scope.querySelector(selector);
  const $$ = (selector, scope = document) => Array.from(scope.querySelectorAll(selector));
  const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
  const prefersReducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const isTouchLike = !window.matchMedia('(hover: hover)').matches;

  /* Toast */
  const toast = $('#toast');
  let toastTimer;
  function showToast(message) {
    if (!toast) return;
    toast.textContent = message;
    toast.hidden = false;
    toast.classList.add('is-visible');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      toast.classList.remove('is-visible');
      toast.hidden = true;
    }, 2600);
  }

  /* Download helper */
  function downloadBlob(filename, content, type) {
    const blob = new Blob([content], { type });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  /* PWA — installable app: service worker + dismissible install banner */
  let deferredInstall = null;

  function initPWA() {
    const banner = $('#installBanner');
    const bannerBtn = $('#installBannerBtn');
    const bannerClose = $('#installBannerClose');
    const hint = $('#installBannerHint');
    if (!banner) {
      if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
        navigator.serviceWorker.register('sw.js').catch(() => { /* offline mode unavailable */ });
      }
      return;
    }

    const dismissed = () => { try { return sessionStorage.getItem('gtdc-install-dismissed') === '1'; } catch (error) { return false; } };
    const dismiss = () => {
      banner.hidden = true;
      try { sessionStorage.setItem('gtdc-install-dismissed', '1'); } catch (error) { /* storage unavailable */ }
    };
    const show = () => { if (!dismissed()) banner.hidden = false; };

    window.addEventListener('beforeinstallprompt', event => {
      event.preventDefault();
      deferredInstall = event;
      show();
    });

    bannerBtn?.addEventListener('click', async () => {
      if (!deferredInstall) return;
      try {
        const choice = await Promise.resolve()
          .then(() => deferredInstall.prompt())
          .then(() => deferredInstall.userChoice)
          .catch(error => { throw error; });
        if (choice && choice.outcome === 'accepted') showToast('GTDC installed — find it on your home screen.');
      } catch (error) { /* prompt unavailable without a user gesture */ }
      deferredInstall = null;
      dismiss();
    });

    bannerClose?.addEventListener('click', dismiss);

    window.addEventListener('appinstalled', () => {
      banner.hidden = true;
      showToast('GTDC installed — find it on your home screen.');
    });

    // iOS Safari never fires beforeinstallprompt — show manual instructions instead
    const isIOS = /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    if (isIOS && !window.matchMedia('(display-mode: standalone)').matches) {
      setTimeout(() => {
        if (!deferredInstall) {
          hint.textContent = 'In Safari: tap Share, then “Add to Home Screen”.';
          bannerBtn.hidden = true;
          show();
        }
      }, 1500);
    }

    if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
      navigator.serviceWorker.register('sw.js').catch(() => { /* offline mode unavailable */ });
    }
  }

  /* Cloud layer — optional Supabase backend. Everything degrades to local mode. */
  const cloud = { client: null, ready: false, failed: false, member: null };

  function initCloud() {
    const config = window.GTDC_CONFIG || {};
    if (!config.supabaseUrl || !config.supabaseAnonKey) return Promise.resolve(false);
    return new Promise(resolve => {
      const script = document.createElement('script');
      script.src = 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2';
      script.onload = () => {
        try {
          cloud.client = window.supabase.createClient(config.supabaseUrl, config.supabaseAnonKey);
          cloud.ready = true;
          cloud.client.auth.getSession().then(({ data }) => {
            if (data && data.session) refreshCloudMember().finally(notifyMemberChanged);
          });
          cloud.client.auth.onAuthStateChange((event, session) => {
            if (!session) { cloud.member = null; notifyMemberChanged(); }
            else refreshCloudMember().then(() => notifyMemberChanged());
          });
          resolve(true);
        } catch (error) {
          cloud.failed = true;
          resolve(false);
        }
      };
      script.onerror = () => { cloud.failed = true; resolve(false); };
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
        joined: (profile && profile.joined) || user.created_at
      };
      return cloud.member;
    } catch (error) {
      return null;
    }
  }

  /* Member access — shared across features (RSVPs, downloads, announcements) */
  const memberUiRefreshers = [];
  let openMembersModal = () => {};

  function notifyMemberChanged() {
    memberUiRefreshers.forEach(fn => { try { fn(); } catch (error) { /* keep others running */ } });
  }

  function currentMember() {
    if (cloud.ready && cloud.member) return cloud.member;
    const db = readMembers();
    return (db.session && db.members[db.session]) || null;
  }

  function isCloud() {
    return cloud.ready && !!cloud.member;
  }

  /* Announcements — sample posts locally, live posts from Supabase when connected */
  const SAMPLE_ANNOUNCEMENTS = [
    { title: 'Impeller CAM pass complete', body: 'Five-axis roughing on the centrifugal impeller finished at 92% stock removal. The finishing pass is scheduled for the Saturday session.', daysAgo: 2 },
    { title: 'Static test cell — calibration week', body: 'Thrust-frame load cell calibration is booked with the instrumentation lab. Observer spots at hot fires are open for members.', daysAgo: 6 }
  ];

  function announcementRow(item, isSample) {
    const when = item.created_at || (item.daysAgo != null ? new Date(Date.now() - item.daysAgo * 86400000).toISOString() : new Date().toISOString());
    const date = new Date(when);
    const label = Number.isNaN(date.getTime()) ? '' : new Intl.DateTimeFormat('en-GB', { day: '2-digit', month: 'short' }).format(date);
    return `
      <article class="announcement${isSample ? ' is-sample' : ''}">
        <header><strong>${escapeHtml(item.title)}</strong>${label ? `<time datetime="${when}">${label}</time>` : ''}</header>
        <p>${escapeHtml(item.body)}</p>
      </article>`;
  }

  function renderAnnouncements(container) {
    if (!container) return Promise.resolve();
    if (cloud.ready) {
      return cloud.client.from('announcements').select('title,body,created_at').order('created_at', { ascending: false }).limit(10).then(({ data, error }) => {
        const items = (!error && data) ? data : [];
        container.innerHTML = (items.length ? items.map(item => announcementRow(item, false)).join('') : '<p class="ann-empty">No announcements yet.</p>') +
          (cloud.member && cloud.member.isAdmin ? adminAnnouncementForm() : '');
        bindAdminForm(container);
      });
    }
    container.innerHTML = SAMPLE_ANNOUNCEMENTS.map(item => announcementRow(item, true)).join('') +
      '<p class="ann-empty">Sample posts — connect the club portal (Supabase) for live announcements.</p>';
    return Promise.resolve();
  }

  function adminAnnouncementForm() {
    return `
      <form class="ann-form" id="annForm">
        <input name="title" maxlength="90" required placeholder="Announcement title">
        <textarea name="body" maxlength="600" required placeholder="What should the club know?"></textarea>
        <button class="cta cta-ghost" type="submit">Post announcement</button>
      </form>`;
  }

  function bindAdminForm(container) {
    const form = $('#annForm', container);
    if (!form || !cloud.ready || !cloud.member || !cloud.member.isAdmin) return;
    form.addEventListener('submit', async event => {
      event.preventDefault();
      const data = Object.fromEntries(new FormData(form).entries());
      try {
        const { error } = await cloud.client.from('announcements').insert({ title: (data.title || '').trim(), body: (data.body || '').trim(), author: cloud.member.id });
        if (error) throw error;
        showToast('Announcement posted.');
        renderDashboard(cloud.member);
      } catch (error) {
        showToast('Could not post — check table permissions.');
      }
    });
  }

  /* Shared uploads — build logs & photos. Local: this device only. Cloud: club-wide via Supabase Storage. */
  const sharedKey = 'gtdc-shared-v1';
  const SHARED_MAX_BYTES = 2 * 1024 * 1024;
  const SHARED_MAX_ITEMS = 8;
  let sharedCache = [];

  function readShared() {
    try {
      const parsed = JSON.parse(localStorage.getItem(sharedKey));
      return Array.isArray(parsed) ? parsed : [];
    } catch (error) { return []; }
  }

  function saveShared(list) {
    try { localStorage.setItem(sharedKey, JSON.stringify(list)); }
    catch (error) { showToast('Device storage is full — delete an old file first.'); return false; }
    return true;
  }

  function formatBytes(bytes) {
    if (bytes >= 1048576) return `${(bytes / 1048576).toFixed(1)} MB`;
    if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
    return `${bytes} B`;
  }

  function shortDate(value) {
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? '' : new Intl.DateTimeFormat('en-GB', { day: '2-digit', month: 'short' }).format(date);
  }

  function sharedItemHtml(item) {
    const isImage = (item.mime || '').startsWith('image/');
    const src = item.url || item.dataUrl;
    const thumb = isImage && src
      ? `<img class="shared-thumb" src="${src}" alt="" loading="lazy">`
      : `<span class="shared-thumb" aria-hidden="true">📄</span>`;
    const me = currentMember();
    const mine = me && item.userid === me.userid;
    return `
      <article class="shared-item">
        ${thumb}
        <span class="shared-meta"><strong>${escapeHtml(item.title || item.name)}</strong>
        <small>${escapeHtml(item.uploader || '')} · ${shortDate(item.when)} · ${formatBytes(item.size || 0)}</small></span>
        <span class="shared-actions">
          <button class="shared-dl" type="button" data-shared-dl="${escapeHtml(item.id)}">Get</button>
          ${mine ? `<button class="shared-del" type="button" data-shared-del="${escapeHtml(item.id)}" aria-label="Delete this file">×</button>` : ''}
        </span>
      </article>`;
  }

  function sharedUploadForm() {
    const usingCloud = cloud.ready && isCloud();
    return `
      <div class="upload-row">
        <input type="file" id="sharedFileInput" hidden>
        <span class="upload-controls">
          <button class="cta cta-ghost" id="sharedPick" type="button">Add a file — PDF, photo, CAD, log…</button>
          <input class="shared-caption" id="sharedCaption" maxlength="80" placeholder="Caption (optional)">
        </span>
        <small class="upload-note">${usingCloud ? 'Any file type, shared club-wide · max 25 MB.' : 'Any file type, stored on this device only · max 2 MB, 8 files · portal accounts share club-wide.'}</small>
      </div>`;
  }

  function renderSharedFiles(container) {
    if (!container) return Promise.resolve();
    const member = currentMember();
    if (!member) { container.innerHTML = ''; return Promise.resolve(); }
    if (cloud.ready && isCloud()) {
      return cloud.client.from('shared_files').select('id,name,mime,size,title,path,created_at,profiles:uploader(name,userid)')
        .order('created_at', { ascending: false }).limit(30).then(({ data, error }) => {
          const items = (!error && data) ? data.map(row => ({
            id: row.id, name: row.name, mime: row.mime, size: row.size, title: row.title, path: row.path,
            when: row.created_at, userid: (row.profiles && row.profiles.userid) || '',
            uploader: (row.profiles && row.profiles.name) || 'Member',
            url: cloud.client.storage.from('shared').getPublicUrl(row.path).data ? cloud.client.storage.from('shared').getPublicUrl(row.path).data.publicUrl : ''
          })) : [];
          sharedCache = items;
          container.innerHTML = sharedUploadForm() + (items.length
            ? items.map(sharedItemHtml).join('')
            : '<p class="ann-empty">Nothing shared yet — add the first build log or photo.</p>');
          bindSharedControls(container);
        });
    }
    const items = readShared();
    sharedCache = items;
    container.innerHTML = sharedUploadForm() + (items.length
      ? items.map(sharedItemHtml).join('')
      : '<p class="ann-empty">Nothing shared yet — add the first build log or photo.</p>');
    bindSharedControls(container);
    return Promise.resolve();
  }

  function bindSharedControls(container) {
    const pick = $('#sharedPick', container);
    const input = $('#sharedFileInput', container);
    const caption = $('#sharedCaption', container);
    pick?.addEventListener('click', () => input?.click());
    input?.addEventListener('change', () => {
      const file = input.files && input.files[0];
      handleSharedUpload(file, caption ? caption.value.trim() : '', container);
      input.value = '';
    });
    $$('[data-shared-dl]', container).forEach(button => {
      button.addEventListener('click', () => {
        const item = sharedCache.find(entry => entry.id === button.dataset.sharedDl);
        if (!item) return;
        if (item.url) {
          const link = document.createElement('a');
          link.href = item.url;
          link.download = item.name;
          link.target = '_blank';
          document.body.appendChild(link);
          link.click();
          link.remove();
          showToast(`${item.name} opened.`);
        } else if (item.dataUrl) {
          const [meta, b64] = item.dataUrl.split(',');
          const mime = (meta.match(/data:([^;]+)/) || [])[1] || 'application/octet-stream';
          const bin = atob(b64);
          const bytes = new Uint8Array(bin.length);
          for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
          downloadBlob(item.name, bytes, mime);
          showToast(`${item.name} downloaded.`);
        }
      });
    });
    $$('[data-shared-del]', container).forEach(button => {
      button.addEventListener('click', async () => {
        const item = sharedCache.find(entry => entry.id === button.dataset.sharedDel);
        if (!item) return;
        if (cloud.ready) {
          try {
            if (item.path) await cloud.client.storage.from('shared').remove([item.path]);
            await cloud.client.from('shared_files').delete().eq('id', item.id);
          } catch (error) { showToast('Could not delete — try again.'); return; }
        } else {
          saveShared(readShared().filter(entry => entry.id !== item.id));
        }
        showToast('File removed.');
        renderSharedFiles(container);
      });
    });
  }

  async function handleSharedUpload(file, title, container) {
    const member = currentMember();
    if (!file || !member) return;
    const usingCloud = cloud.ready && isCloud();
    const max = usingCloud ? 25 * 1024 * 1024 : SHARED_MAX_BYTES;
    if (file.size > max) {
      showToast(`Too large — ${usingCloud ? '25 MB' : '2 MB'} max in this mode.`);
      return;
    }
    if (usingCloud) {
      try {
        const safeName = file.name.replace(/[^\w.-]+/g, '_');
        const path = `${member.id}/${Date.now()}-${safeName}`;
        const { error: upErr } = await cloud.client.storage.from('shared').upload(path, file);
        if (upErr) throw upErr;
        const { error: dbErr } = await cloud.client.from('shared_files').insert({
          path, name: file.name, mime: file.type || 'application/octet-stream', size: file.size,
          title: title || file.name, uploader: member.id
        });
        if (dbErr) throw dbErr;
        showToast('Shared with the club.');
        renderSharedFiles(container);
      } catch (error) {
        showToast('Upload failed — check the bucket policies in README-SUPABASE.');
      }
      return;
    }
    const items = readShared();
    if (items.length >= SHARED_MAX_ITEMS) {
      showToast(`Local shelf is full (${SHARED_MAX_ITEMS} files) — delete one first.`);
      return;
    }
    try {
      const dataUrl = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(file);
      });
      items.unshift({
        id: `loc-${Date.now()}`, name: file.name, mime: file.type || 'application/octet-stream',
        size: file.size, title: title || file.name, dataUrl,
        userid: member.userid, uploader: member.name, when: new Date().toISOString()
      });
      if (saveShared(items)) {
        showToast('Saved on this device.');
        renderSharedFiles(container);
      }
    } catch (error) {
      showToast('Could not read that file.');
    }
  }

  /* Member-only document shelf */
  const DOWNLOAD_FILES = {
    testlog: {
      file: 'GTDC-MK-I_run-log-template.csv',
      mime: 'text/csv;charset=utf-8',
      build: () => [
        'run_id,date_time,operator,throttle_pct,rpm,thrust_n,tit_k,opr,ambient_k,fuel_g,notes',
        'MKI-001,2026-01-17T16:35+05:30, ,88,84800,498,1108,3.79,301,412,first full-duration run',
        'MKI-002,2026-01-24T16:40+05:30, ,64,74100,331,986,3.12,300,296,cruise-power hold check',
        'MKI-003,2026-01-31T16:30+05:30, , , , , , , , ,'
      ].join('\n')
    },
    checklist: {
      file: 'GTDC-MK-I_machining-checklist.md',
      mime: 'text/markdown;charset=utf-8',
      build: member => `# MK-I machining & inspection checklist\n\nOperator: ${member.name} (@${member.userid})\n\n## Impeller\n- [ ] Billet 7075-T6 — cert on file\n- [ ] 5-axis rough pass: 0.4 mm stock left\n- [ ] Finishing pass — surface Ra < 1.6 um\n- [ ] Bore-to-shaft fit: H7/g6, verify with gauge\n- [ ] Spin test at 1.15x design speed (burst cage)\n\n## Combustor liner\n- [ ] INCONEL 718 sheet — thickness scan logged\n- [ ] Louver row alignment within 0.15 mm\n- [ ] Weld seam dye-penetrant check\n\n## Turbine\n- [ ] Blade root clearance recorded (cold)\n- [ ] Nozzle guide vane count/condition\n\nSign-off: ______  Date: ______\n`
    },
    telemetry: {
      file: 'GTDC-MK-I_sample-run-telemetry.md',
      mime: 'text/markdown;charset=utf-8',
      build: () => `# Sample run telemetry — MK-I static fire 001\n\nSimulated reference data for test-cell instrumentation bring-up.\n\n| t (s) | throttle | RPM | thrust (N) | TIT (K) | OPR |\n|------:|---------:|----:|-----------:|--------:|----:|\n| 0 | 0 | 0 | 0 | 298 | 1.00 |\n| 3 | 88 | 61200 | 214 | 762 | 2.21 |\n| 8 | 88 | 79600 | 421 | 1044 | 3.38 |\n| 14 | 88 | 84800 | 498 | 1108 | 3.79 |\n| 20 | 88 | 85000 | 500 | 1115 | 3.80 |\n\nNotes: starter phase 1.05 s, light-off at t=1.2 s. No redline events.\n`
    },
    boundaries: {
      file: 'GTDC-MK-I_combustor-CFD-boundaries.md',
      mime: 'text/markdown;charset=utf-8',
      build: () => `# Combustor CFD — baseline boundary conditions\n\nCase: MK-I annular combustor, baseline 500 N design point.\n\n- Inlet (compressor exit): 486 K, 385 kPa, mass flow 0.82 kg/s\n- Fuel: LPG, gamma = 1.13; equivalence ratio 0.85\n- Primary zone target TIT: 1115 K pattern factor < 0.35\n- Liner walls: INCONEL 718, conjugate HT on, backside film coeff 90 W/m2K\n- Turbulence: k-omega SST; combustion: eddy dissipation\n- Mesh: 3.1M cells, y+ < 40 first cell target\n\nDeliverables: exit temp profile, pressure loss (< 6%), wall heat flux map.\n`
    },
    sensormap: {
      file: 'GTDC-MK-I_instrumentation-map.csv',
      mime: 'text/csv;charset=utf-8',
      build: () => [
        'daq_channel,sensor,station,type,range,units,connector,notes',
        'CH01,K-type thermocouple,STN 03,temperature,0-700,K,BNC-1,compressor exit',
        'CH02,K-type thermocouple,STN 04,temperature,0-1300,K,BNC-2,combustor exit (TIT)',
        'CH03,K-type thermocouple,STN 05,temperature,0-1100,K,BNC-3,turbine exit',
        'CH04,Piezo-resistive,STN 03,pressure,0-500,kPa,D9-1,OPR derivation',
        'CH05,Piezo-resistive,STN 08,pressure,0-200,kPa,D9-2,nozzle static',
        'CH06,Load cell S-type,THRUST FRAME,force,0-1000,N,D9-3,calibrated Jan 2026',
        'CH07,Optical RPM,ZERO-SPEED PICKUP,speed,0-120000,RPM,BNC-4,target wheel 60T',
        'CH08,Fuel flow turbine meter,FUEL LINE,flow,0-15,g/s,BNC-5,LPG vapor line'
      ].join('\n')
    },
    campbell: {
      file: 'GTDC-MK-I_rotor-dynamics-data.csv',
      mime: 'text/csv;charset=utf-8',
      build: () => [
        'mode,order,frequency_hz,critical_rpm,margin_vs_85k,notes',
        '1B,1,285,17100,+80%,well below operating range',
        '2B,2,742,44520,+47.6%,clear of cruise range',
        '1T,1,1180,70800,+16.7%,monitor during spool-up',
        'blade-1F,8,11330,679800,n/a,above operating envelope',
        'blade-1A,12,15600,936000,n/a,above operating envelope'
      ].join('\n')
    },
    materials: {
      file: 'GTDC-MK-I_bill-of-materials.csv',
      mime: 'text/csv;charset=utf-8',
      build: () => [
        'item,part,material,qty,stock_status,lead_time_weeks,supplier_notes',
        'IML-001,centrifugal impeller,7075-T6 billet,1,machining,0,in-house 5-axis',
        'DIF-002,diffuser casting,A356-T6,1,on order,6,foundry quote received',
        'CMB-003,combustor liner,INCONEL 718 sheet 0.8mm,1,in stock,0,rolled + welded',
        'TRB-004,main bearings,angular contact ceramic,2,in stock,2,pair-match only',
        'SHF-005,main shaft,17-4PH stainless,1,machining,0,in-house turn',
        'NGV-006,nozzle guide vanes,Haynes 230,12,on order,8,investment cast',
        'BLD-007,turbine blades,INCONEL 713C,33,on order,10,coat after cast',
        'FRL-008,fuel rail + injectors,316L stainless,1,in stock,1,LPG rated',
        'IGN-009,igniter unit,automotive coil upgrade,1,in stock,0,modified CDI'
      ].join('\n')
    },
    fadec: {
      file: 'GTDC-MK-I_FADEC-bringup-notes.md',
      mime: 'text/markdown;charset=utf-8',
      build: () => `# FADEC Rev-B — bring-up notes\n\nTarget: closed-loop TIT + RPM control with automatic fuel cut above 1,180 K.\n\n## Board Rev-B pinout (key pins)\n\n| Pin | Function | Notes |\n|-----|----------|-------|\n| D2 | Thermocouple amp CS | MAX31855, TIT |\n| D3 | Load cell amp | HX711, thrust frame |\n| D5 | Fuel valve PWM | 20 kHz, failsafe closed |\n| D6 | Igniter relay | 12 V coil, interlock chain |\n| A0 | Battery sense | divide by 3 |\n\n## Firmware plan\n1. Bench loggers only — no fuel (safety interlock jumper removed)\n2. Closed-loop RPM on shop air, fuel valve commanded but capped at 15%\n3. Static fire: rate-limit TIT slew 40 K/s, cutoff at 1,180 K for 5 s\n4. Data logging at 50 Hz to SD, mirror over serial\n\n## Open issues\n- HX711 drifts when the fuel pump runs on the same rail — move to separate 5 V regulator\n- Watchdog needs a second independent trip line to the fuel solenoid\n`
    },
    hotfire: {
      file: 'GTDC-MK-I_hot-fire-safety-protocol.md',
      mime: 'text/markdown;charset=utf-8',
      build: () => `# Hot-fire safety protocol — MK-I static test cell\n\nRead fully before any test day. Non-negotiable.\n\n## Access\n- Hot fires: test cell fenced, observers behind the sandbag line, 15 m minimum\n- Only badge-cleared crew inside the cell during fueling and fire\n- One safety officer per test, no exceptions — they own the abort call\n\n## Pre-fire checklist (abbreviated)\n1. Fire extinguisher (ABC + foam) staged at both cell doors\n2. Fuel lines leak-checked at operating pressure, soap test\n3. E-stop chain: fuel solenoid + igniter relay both drop on single button\n4. Area cleared of all non-essential personnel, radios on channel 2\n5. Weather: no test above 25 km/h wind, no test in the dark without extra lighting\n\n## Abort criteria (automatic or called)\n- TIT above 1,180 K (FADEC cuts fuel automatically)\n- Any fuel, oil or smoke where there should not be\n- Vibration or noise outside the known envelope\n- Anything any crew member is uneasy about — call it\n\n## After the run\n- 5-minute cool-down before anyone approaches\n- Fuel lines purged and capped before teardown\n- Log the run the same day — template on the shelf\n`
    },
    handbook: {
      file: 'GTDC-MK-I_member-handbook.md',
      mime: 'text/markdown;charset=utf-8',
      build: member => `# GTDC member handbook\n\nWelcome, ${member.name} (@${member.userid}) — this is how the club runs.\n\n## Sessions\n- Wednesdays and Saturdays, 16:30 IST, Propulsion & Turbomachinery Bay\n- RSVP on the schedule section so we can plan seating and PPE\n\n## Divisions\n- Twelve divisions, from Aerothermodynamics to Manufacturing — pick one, help others\n- Division leads own their section of the document shelf\n\n## The MK-I program\n- One engine, 500 N static thrust, built end-to-end by students\n- Everything is documented: design, manufacturing, test data\n- Ask before you machine. Measure twice, log once.\n\n## Rules\n1. Safety officer's word is final on test days\n2. No solo work in the cell — always at least two people\n3. Log every run, even the boring ones\n4. Share what you learn — that is why the shelf exists\n`
    }
  };

  function initDownloads() {
    const items = $$('.download-item');
    if (!items.length) return;
    const updateLocks = () => items.forEach(item => item.classList.toggle('is-unlocked', !!currentMember()));
    $$('.dl-btn').forEach(button => {
      button.addEventListener('click', () => {
        const item = button.closest('.download-item');
        const member = currentMember();
        if (!member) {
          openMembersModal();
          showToast('Members only — sign in to open the document shelf.');
          return;
        }
        const def = DOWNLOAD_FILES[item.dataset.download];
        if (!def) return;
        downloadBlob(def.file, def.build(member), def.mime);
        showToast(`${def.file} downloaded.`);
      });
    });
    $$('#shelfFilters .filter-button').forEach(button => {
      button.addEventListener('click', () => {
        const filter = button.dataset.shelfFilter;
        $$('#shelfFilters .filter-button').forEach(item => item.classList.toggle('is-active', item === button));
        items.forEach(item => {
          item.hidden = filter !== 'all' && item.dataset.group !== filter;
        });
      });
    });
    updateLocks();
    memberUiRefreshers.push(updateLocks);
  }

  /* Engine simulation */
  const engine = {
    isRunning: true,
    phase: 'ACTIVE',
    phaseTimer: 0,
    targetThrottle: 0.88,
    throttle: 0.88,
    rpm: 85000,
    thrust: 500,
    pressureRatio: 3.8,
    tit: 1115,
    compressorExit: 486,
    time: 0,
    overtemp: 0,
    selectedStation: 2
  };

  const REDLINE_K = 1150;   // ICD-500N hot-section limit
  const CUTOFF_K = 1180;    // FADEC automatic fuel-cut threshold
  const CUTOFF_S = 5;       // seconds above threshold before cutoff
  // Cutaway reference lines sit at these x positions (percent of the 1200-wide SVG)
  const stationMarkers = { 2: 15.83, 3: 31.5, 4: 48.75, 5: 66.08, 8: 83.33 };

  const presets = {
    idle: { throttle: 0.16, label: 'Idle stabilization' },
    cruise: { throttle: 0.64, label: 'Cruise power' },
    design: { throttle: 0.88, label: '500 N design point' },
    max: { throttle: 1.00, label: 'Max thermal ceiling' }
  };

  const stations = {
    2: { code: 'STN 02', name: 'Bellmouth intake', temperature: () => 298, pressure: () => 101 },
    3: { code: 'STN 03', name: 'Centrifugal compressor', temperature: () => Math.round(engine.compressorExit), pressure: () => Math.round(101.3 * engine.pressureRatio) },
    4: { code: 'STN 04', name: 'Annular combustor', temperature: () => Math.round(engine.tit), pressure: () => Math.round(101.3 * engine.pressureRatio * 0.96) },
    5: { code: 'STN 05', name: 'Axial turbine', temperature: () => Math.round(298 + (engine.tit - 298) * 0.76), pressure: () => Math.round(101.3 + (101.3 * engine.pressureRatio - 101.3) * 0.36) },
    8: { code: 'STN 08', name: 'Exhaust nozzle', temperature: () => Math.round(298 + (engine.tit - 298) * 0.68), pressure: () => 105 }
  };

  const sim = {
    throttle: $('#throttle'),
    throttleOutput: $('#throttleOutput'),
    powerButton: $('#powerButton'),
    resetButton: $('#resetButton'),
    statusLed: $('#statusLed'),
    statusText: $('#statusText'),
    runState: $('#runState'),
    heatOverlay: $('#heatOverlay'),
    speedLines: $('#speedLines'),
    stationMarker: $('#stationMarker'),
    thrustValue: $('#thrustValue'),
    rpmValue: $('#rpmValue'),
    prValue: $('#prValue'),
    titValue: $('#titValue'),
    thrustBar: $('#thrustBar'),
    rpmBar: $('#rpmBar'),
    prBar: $('#prBar'),
    titBar: $('#titBar'),
    stationTemp: $('#stationTemp'),
    stationPressure: $('#stationPressure'),
    stationCode: $('#stationCode'),
    stationName: $('#stationName')
  };

  function setRangeFill(input) {
    const min = Number(input.min || 0);
    const max = Number(input.max || 100);
    const fill = (Number(input.value) - min) / (max - min);
    input.style.setProperty('--fill', clamp(fill, 0, 1));
    return fill;
  }

  function setBar(element, ratio, tone = '') {
    if (!element) return;
    element.style.setProperty('--fill', clamp(ratio, 0, 1).toFixed(3));
    element.className = tone;
  }

  function setThrottleUI(value, fromSlider = false) {
    const percent = Math.round(clamp(value, 0, 1) * 100);
    engine.targetThrottle = percent / 100;
    if (!fromSlider && sim.throttle) {
      sim.throttle.value = percent;
      setRangeFill(sim.throttle);
    }
    if (sim.throttleOutput) sim.throttleOutput.textContent = `${percent}%`;
    $$('.preset-grid button').forEach(button => {
      const preset = presets[button.dataset.preset];
      button.classList.toggle('is-active', !!preset && Math.round(preset.throttle * 100) === percent);
    });
  }

  function setPowerUI() {
    if (!sim.powerButton) return;
    sim.powerButton.setAttribute('aria-pressed', String(engine.isRunning));
    sim.powerButton.textContent = engine.isRunning ? 'Shut down engine' : 'Ignite engine';
  }

  function setPreset(key, updateSlider = true) {
    const preset = presets[key];
    if (!preset) return;
    if (!engine.isRunning) startEngine();
    if (updateSlider) setThrottleUI(preset.throttle);
    $$('.preset-grid button').forEach(button => button.classList.toggle('is-active', button.dataset.preset === key));
  }

  function startEngine() {
    engine.isRunning = true;
    engine.phase = 'STARTER';
    engine.phaseTimer = 0;
    setPowerUI();
  }

  function stopEngine() {
    engine.isRunning = false;
    engine.phase = 'SHUTDOWN';
    engine.phaseTimer = 0;
    setPowerUI();
  }

  function stepEngine(dt) {
    engine.time += dt;
    let effective = 0;

    if (!engine.isRunning) {
      effective = 0;
      engine.phase = engine.rpm > 400 ? 'SHUTDOWN' : 'OFF';
    } else if (engine.phase === 'STARTER') {
      engine.phaseTimer += dt;
      effective = 0.08 * Math.min(1, engine.phaseTimer / 1.05);
      if (engine.phaseTimer >= 1.05) {
        engine.phase = 'IGNITION';
        engine.phaseTimer = 0;
      }
    } else if (engine.phase === 'IGNITION') {
      engine.phaseTimer += dt;
      effective = 0.24;
      if (engine.phaseTimer >= 1.15) engine.phase = 'ACTIVE';
    } else {
      effective = engine.targetThrottle;
    }

    const smoothing = 1 - Math.exp(-dt * 3.8);
    engine.throttle += (effective - engine.throttle) * smoothing;

    const targetRpm = engine.isRunning
      ? clamp(20000 + engine.throttle * 74000, 0, 90000)
      : 0;
    engine.rpm += (targetRpm - engine.rpm) * (1 - Math.exp(-dt * 3.1));
    const rpmNorm = clamp(engine.rpm / 85000, 0, 1.06);

    engine.thrust = Math.pow(rpmNorm, 2.15) * 500;
    engine.pressureRatio = 1 + Math.pow(rpmNorm, 1.85) * 2.8;
    engine.compressorExit = 298 + Math.pow(rpmNorm, 1.65) * 188;

    if (engine.phase === 'IGNITION') {
      engine.tit = 298 + 580 * Math.min(1, engine.phaseTimer * 1.4);
    } else if (!engine.isRunning && engine.rpm < 8000) {
      engine.tit += (298 - engine.tit) * smoothing;
    } else {
      const targetTit = 298 + Math.pow(rpmNorm, 1.45) * 817;
      engine.tit += (targetTit - engine.tit) * smoothing;
    }

    // FADEC redline protection: sustained operation above 1,180 K trips the fuel cut
    if (engine.isRunning && engine.tit >= CUTOFF_K) {
      engine.overtemp += dt;
      if (engine.overtemp >= CUTOFF_S) {
        engine.overtemp = 0;
        stopEngine();
        showToast('FADEC redline protection — fuel cut above 1,180 K.');
      }
    } else {
      engine.overtemp = Math.max(0, engine.overtemp - dt * 2);
    }
  }

  function syncTelemetry() {
    const thrust = Math.round(engine.thrust);
    const rpm = Math.round(engine.rpm);
    const pr = engine.pressureRatio.toFixed(2);
    const tit = Math.round(engine.tit);

    if (sim.thrustValue) sim.thrustValue.textContent = thrust.toLocaleString('en-US');
    if (sim.rpmValue) sim.rpmValue.textContent = rpm.toLocaleString('en-US');
    if (sim.prValue) sim.prValue.textContent = pr;
    if (sim.titValue) sim.titValue.textContent = tit.toLocaleString('en-US');

    setBar(sim.thrustBar, thrust / 540);
    setBar(sim.rpmBar, rpm / 90000);
    setBar(sim.prBar, (engine.pressureRatio - 1) / 3.1);
    setBar(sim.titBar, (tit - 298) / 920, tit > 1150 ? 'is-warn' : tit > 1120 ? '' : 'is-safe');

    if (sim.heatOverlay) {
      const heat = clamp((tit - 298) / 852, 0, 1.1);
      sim.heatOverlay.style.opacity = (0.16 + heat * 0.62).toFixed(3);
    }

    if (sim.speedLines) {
      const flow = clamp((rpm - 24000) / 60000, 0, 1);
      sim.speedLines.style.opacity = (flow * 0.9).toFixed(3);
    }

    const labels = {
      OFF: 'Cold standby · ready to ignite',
      SHUTDOWN: 'Spooling down · fuel cut',
      STARTER: 'Stage 1/2 · starter spin-up',
      IGNITION: 'Stage 2/2 · fuel light-off',
      ACTIVE: `Active thrust · ${thrust.toLocaleString('en-US')} N`
    };
    const redline = engine.isRunning && tit >= REDLINE_K;
    const counting = engine.isRunning && engine.tit >= CUTOFF_K;
    if (sim.statusText) {
      sim.statusText.textContent = redline
        ? `TIT redline · ${tit.toLocaleString('en-US')} K`
        : labels[engine.phase] || 'Standby';
    }
    if (sim.runState) {
      sim.runState.textContent = counting
        ? `CUT ${Math.max(1, Math.ceil(CUTOFF_S - engine.overtemp))}s`
        : engine.isRunning ? 'Running' : 'Shutdown';
      sim.runState.classList.toggle('is-redline', redline);
    }
    if (sim.statusLed) {
      sim.statusLed.className = 'status-led';
      if (redline) sim.statusLed.classList.add('is-redline');
      else if (engine.isRunning) sim.statusLed.classList.add('is-running');
      else sim.statusLed.classList.add('is-off');
    }
    updateStationReadout();
  }

  function updateStationReadout() {
    const station = stations[engine.selectedStation];
    if (!station) return;
    if (sim.stationCode) sim.stationCode.textContent = station.code;
    if (sim.stationName) sim.stationName.textContent = station.name;
    if (sim.stationTemp) sim.stationTemp.textContent = `${station.temperature().toLocaleString('en-US')} K`;
    if (sim.stationPressure) sim.stationPressure.textContent = `${station.pressure().toLocaleString('en-US')} kPa`;
    if (sim.stationMarker) {
      const x = stationMarkers[engine.selectedStation];
      if (x != null) sim.stationMarker.style.setProperty('--marker-x', `${x}%`);
      sim.stationMarker.classList.toggle('is-off', !engine.isRunning && engine.rpm < 3000);
    }
  }

  let lastSync = 0;
  function frame(now) {
    const dt = Math.min(0.05, (now - lastSync || performance.now() - now) / 1000);
    stepEngine(dt);
    if (now - lastSync >= 70) {
      lastSync = now;
      syncTelemetry();
    }
    requestAnimationFrame(frame);
  }

  function initSimulator() {
    if (!sim.throttle) return;
    setRangeFill(sim.throttle);
    setPowerUI();
    syncTelemetry();

    sim.throttle.addEventListener('input', () => {
      const value = Number(sim.throttle.value);
      setRangeFill(sim.throttle);
      setThrottleUI(value / 100, true);
      if (!engine.isRunning && value > 0) startEngine();
      const matched = Object.entries(presets).find(([, preset]) => Math.round(preset.throttle * 100) === value);
      $$('.preset-grid button').forEach(button => button.classList.toggle('is-active', matched && button.dataset.preset === matched[0]));
    });

    $$('.preset-grid button').forEach(button => {
      button.addEventListener('click', () => setPreset(button.dataset.preset));
    });

    sim.powerButton?.addEventListener('click', () => {
      if (engine.isRunning) stopEngine();
      else {
        startEngine();
        if (engine.targetThrottle < 0.16) setThrottleUI(0.88);
      }
    });

    sim.resetButton?.addEventListener('click', () => {
      setThrottleUI(0.88);
      setPreset('design');
      if (!engine.isRunning) startEngine();
      showToast('Model reset to the 500 N design point.');
    });

    $$('.station-button').forEach(button => {
      button.addEventListener('click', () => {
        engine.selectedStation = Number(button.dataset.station);
        $$('.station-button').forEach(item => {
          const active = item === button;
          item.classList.toggle('is-active', active);
          item.setAttribute('aria-pressed', String(active));
        });
        updateStationReadout();
      });
    });

    if (prefersReducedMotion) {
      setInterval(() => {
        stepEngine(0.15);
        syncTelemetry();
      }, 150);
    } else {
      requestAnimationFrame(frame);
    }
  }

  /* Live particle flow over the cutaway: intake air, combustor sparks, exhaust diamonds */
  function initFlowCanvas() {
    if (prefersReducedMotion) return;
    const canvas = $('#flowCanvas');
    const view = $('#engineView');
    if (!canvas || !view || !canvas.getContext) return;
    const ctx = canvas.getContext('2d');
    let w = 0;
    let h = 0;

    const resize = () => {
      const rect = view.getBoundingClientRect();
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      w = rect.width;
      h = rect.height;
      canvas.width = Math.max(1, Math.round(w * dpr));
      canvas.height = Math.max(1, Math.round(h * dpr));
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    resize();
    window.addEventListener('resize', resize);

    // Lanes traced from the cutaway airflow paths, as fractions of the 1200x640 frame
    const LANES = [
      [[0.05, 0.445], [0.235, 0.456], [0.31, 0.462], [0.392, 0.384], [0.469, 0.364], [0.546, 0.39], [0.604, 0.414], [0.687, 0.447], [0.762, 0.456], [0.932, 0.467]],
      [[0.05, 0.497], [0.5, 0.497], [0.958, 0.497]],
      [[0.05, 0.545], [0.235, 0.5375], [0.31, 0.526], [0.392, 0.609], [0.469, 0.63], [0.546, 0.603], [0.604, 0.58], [0.687, 0.547], [0.762, 0.5375], [0.932, 0.5266]]
    ];
    const laneY = (lane, x) => {
      const pts = LANES[lane];
      if (x <= pts[0][0]) return pts[0][1];
      for (let i = 1; i < pts.length; i += 1) {
        if (x <= pts[i][0]) {
          const [x0, y0] = pts[i - 1];
          const [x1, y1] = pts[i];
          return y0 + (y1 - y0) * ((x - x0) / (x1 - x0 || 1));
        }
      }
      return pts[pts.length - 1][1];
    };

    const flows = [];
    const sparks = [];
    let phase = 0;
    let last = performance.now();
    let inView = true;
    new IntersectionObserver(entries => { inView = entries[0]?.isIntersecting !== false; }).observe(view);

    const sparkSpot = () => {
      const upper = Math.random() < 0.5;
      return {
        x: 0.405 + Math.random() * 0.175,
        y: upper ? 0.325 + Math.random() * 0.115 : 0.575 + Math.random() * 0.115
      };
    };

    function draw(now) {
      requestAnimationFrame(draw);
      const dt = Math.min(0.05, (now - last) / 1000 || 0.016);
      last = now;
      if (!inView || !w) return;
      ctx.clearRect(0, 0, w, h);

      const rpmNorm = clamp(engine.rpm / 85000, 0, 1.06);
      const active = engine.isRunning ? clamp(rpmNorm, 0.06, 1) : engine.rpm > 3000 ? rpmNorm * 0.7 : 0;
      if (active <= 0) return;
      phase += dt * (2 + rpmNorm * 7);

      // Airflow dashes along the three lanes
      const flowTarget = Math.round(22 + active * 105);
      while (flows.length < flowTarget) {
        flows.push({
          lane: Math.floor(Math.random() * 3),
          x: 0.03 + Math.random() * 0.06,
          offset: (Math.random() - 0.5) * 0.035,
          speed: 0.55 + Math.random() * 0.5,
          seed: Math.random() * Math.PI * 2
        });
      }
      if (flows.length > flowTarget) flows.length = flowTarget;

      ctx.lineCap = 'round';
      for (const p of flows) {
        const boost = p.x > 0.72 ? 2.6 : p.x > 0.33 ? 1.5 : 1;
        p.x += dt * p.speed * boost * (0.03 + active * 0.16);
        if (p.x > 1.02) {
          p.x = 0.03;
          p.lane = Math.floor(Math.random() * 3);
        }
        const hot = p.x > 0.36;
        const y = laneY(p.lane, p.x) + p.offset * (p.x < 0.3 ? 1 : 0.4) + Math.sin(p.seed + p.x * 24) * 0.004;
        const px = p.x * w;
        const py = y * h;
        const alpha = clamp(active * 1.3, 0, 0.85) * (p.x > 0.95 ? (1 - p.x) / 0.07 : 1);
        ctx.strokeStyle = hot
          ? `rgba(255, ${Math.round(150 - active * 45)}, 71, ${alpha})`
          : `rgba(140, 233, 239, ${alpha * 0.8})`;
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.moveTo(px, py);
        ctx.lineTo(px - clamp(boost * active * 10, 2, 16), py);
        ctx.stroke();
      }

      // Combustion sparks inside the liner boxes
      const sparkTarget = engine.isRunning ? Math.round(active * 60) : 0;
      while (sparks.length < sparkTarget) sparks.push({ ...sparkSpot(), life: 0.5 + Math.random() * 0.9, age: Math.random(), size: 0.8 + Math.random() * 1.6, seed: Math.random() * Math.PI * 2 });
      if (sparks.length > sparkTarget) sparks.length = sparkTarget;
      for (const s of sparks) {
        s.age += dt;
        if (s.age > s.life) {
          s.age = 0;
          Object.assign(s, sparkSpot());
        }
        const k = 1 - s.age / s.life;
        const jx = Math.sin(phase * 2.2 + s.seed) * 0.006;
        const jy = Math.cos(phase * 1.8 + s.seed * 1.7) * 0.008;
        ctx.fillStyle = `rgba(255, ${Math.round(150 + 60 * k)}, 90, ${(0.5 * k + 0.2) * clamp(active, 0, 1)})`;
        ctx.beginPath();
        ctx.arc((s.x + jx) * w, (s.y + jy) * h, s.size * (0.6 + 0.6 * k), 0, 6.283);
        ctx.fill();
      }

      // Exhaust cone and shock diamonds
      if (engine.isRunning) {
        const ex = clamp(rpmNorm, 0, 1);
        const flicker = 0.9 + Math.sin(phase * 9) * 0.1;
        const nx = 0.812 * w;
        const ny = 0.497 * h;
        const grad = ctx.createLinearGradient(nx, 0, w, 0);
        grad.addColorStop(0, `rgba(255, 140, 70, ${0.34 * ex * flicker})`);
        grad.addColorStop(1, 'rgba(255, 140, 70, 0)');
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.moveTo(nx, ny - 0.055 * h);
        ctx.lineTo(w, ny - 0.11 * h);
        ctx.lineTo(w, ny + 0.11 * h);
        ctx.lineTo(nx, ny + 0.055 * h);
        ctx.closePath();
        ctx.fill();
        for (let i = 0; i < 4; i += 1) {
          const dx = (0.838 + i * 0.042) * w;
          const size = (0.02 - i * 0.0035) * h;
          const pulse = 0.55 + 0.45 * Math.sin(phase * 5 - i * 1.5);
          ctx.fillStyle = `rgba(190, 230, 255, ${(0.24 + 0.3 * ex) * pulse * flicker})`;
          ctx.beginPath();
          ctx.moveTo(dx, ny - size);
          ctx.lineTo(dx + size * 0.55, ny);
          ctx.lineTo(dx, ny + size);
          ctx.lineTo(dx - size * 0.55, ny);
          ctx.closePath();
          ctx.fill();
        }
      }
    }
    requestAnimationFrame(draw);
  }

  /* Rotor blade illustration */
  function polarPoint(cx, cy, radius, angle) {
    return [cx + Math.cos(angle) * radius, cy + Math.sin(angle) * radius];
  }

  function createBladePath(cx, cy, innerRadius, outerRadius, angle, sweep) {
    const [x1, y1] = polarPoint(cx, cy, innerRadius, angle);
    const [x2, y2] = polarPoint(cx, cy, outerRadius, angle - sweep);
    const [cpx, cpy] = polarPoint(cx, cy, (innerRadius + outerRadius) * 0.52, angle - sweep * 0.45);
    return `M${x1.toFixed(1)} ${y1.toFixed(1)}Q${cpx.toFixed(1)} ${cpy.toFixed(1)} ${x2.toFixed(1)} ${y2.toFixed(1)}`;
  }

  function initRotors() {
    const compressor = $('#compressorBlades');
    const turbine = $('#turbineBlades');
    const svgNS = 'http://www.w3.org/2000/svg';
    if (compressor) {
      for (let i = 0; i < 20; i += 1) {
        const path = document.createElementNS(svgNS, 'path');
        const isSplitter = i % 2 === 1;
        path.setAttribute('d', createBladePath(160, 160, isSplitter ? 64 : 38, 143, i * Math.PI / 10, 0.52));
        path.setAttribute('stroke-width', isSplitter ? '3.4' : '5.4');
        path.setAttribute('opacity', isSplitter ? '.62' : '.9');
        compressor.appendChild(path);
      }
    }
    if (turbine) {
      for (let i = 0; i < 23; i += 1) {
        const path = document.createElementNS(svgNS, 'path');
        path.setAttribute('d', createBladePath(160, 160, 52, 128, i * Math.PI * 2 / 23, 0.34));
        path.setAttribute('stroke-width', '6.8');
        turbine.appendChild(path);
      }
    }
  }

  /* Process tabs */
  function initPhaseTabs() {
    const tabs = $$('.phase-tab');
    const panels = $$('.phase-panel');
    tabs.forEach((tab, index) => {
      tab.addEventListener('click', () => {
        tabs.forEach(item => {
          const active = item === tab;
          item.classList.toggle('is-active', active);
          item.setAttribute('aria-selected', String(active));
          item.tabIndex = active ? 0 : -1;
        });
        panels.forEach((panel, panelIndex) => {
          panel.hidden = panelIndex !== index;
        });
      });
      tab.addEventListener('keydown', event => {
        const nextKey = event.key === 'ArrowRight' || event.key === 'ArrowDown' ? index + 1 : event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? index - 1 : null;
        if (nextKey === null) return;
        event.preventDefault();
        const next = tabs[(nextKey + tabs.length) % tabs.length];
        next.click();
        next.focus();
      });
    });
  }

  /* Division filters and preselection */
  function initDivisions() {
    const filterButtons = $$('.filter-button');
    const cards = $$('.division-card');
    const counts = { all: cards.length };
    cards.forEach(card => {
      const category = card.dataset.category || 'all';
      counts[category] = (counts[category] || 0) + 1;
    });
    filterButtons.forEach(button => {
      button.addEventListener('click', () => {
        const filter = button.dataset.filter;
        filterButtons.forEach(item => {
          const active = item === button;
          item.classList.toggle('is-active', active);
          item.setAttribute('aria-pressed', String(active));
          if (item.querySelector('.count')) {
            item.querySelector('.count').textContent = String(item.dataset.filter === 'all' ? counts.all : counts[item.dataset.filter] || 0);
          }
        });
        cards.forEach(card => card.classList.toggle('is-hidden', filter !== 'all' && card.dataset.category !== filter));
      });
    });

    if ('IntersectionObserver' in window) {
      cards.forEach((card, index) => {
        const delay = (index % 3) * 90;
        card.style.transitionDelay = `0ms, 0ms, ${delay}ms, ${delay}ms`;
      });
      const staggerObserver = new IntersectionObserver((entries, observer) => {
        entries.forEach(entry => {
          if (!entry.isIntersecting) return;
          entry.target.classList.add('is-in');
          observer.unobserve(entry.target);
        });
      }, { threshold: 0.08, rootMargin: '0px 0px -6% 0px' });
      cards.forEach(card => staggerObserver.observe(card));
    } else {
      cards.forEach(card => card.classList.add('is-in'));
    }

    const select = $('#divisionSelect');
    $$('[data-division]').forEach(link => {
      link.addEventListener('click', () => {
        if (select) select.value = link.dataset.division;
      });
    });
  }

  /* Specifications */
  const specRows = [
    ['Static thrust', '500 N', 'Sea-level static design point'],
    ['Design shaft speed', '85,000 RPM', ''],
    ['Overall pressure ratio', '3.8 : 1', ''],
    ['Air mass flow', '0.82 kg/s', ''],
    ['Compressor exit limit', '500 K', '475–500 K operating band'],
    ['Turbine inlet temperature', '1,150 K', '1,050–1,150 K operating band'],
    ['Radial tip clearance', '0.30 mm', '0.25–0.35 mm tolerance'],
    ['Primary rotor alloys', 'Inconel 718', 'hot section / 7075-T6 impeller']
  ];
  const specMarkdown = [
    '# GTDC MK-I 500N — Technical Baseline (ICD-500N-v0.1)',
    '',
    ...specRows.map(([label, value, detail]) => `- **${label}:** ${value}${detail ? ` (${detail})` : ''}`),
    '',
    '_Educational project design targets. Not certified engine data._'
  ].join('\n');

  function initSpecs() {
    const copyButton = $('#copySpecs');
    const downloadButton = $('#downloadSpecs');
    copyButton?.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(specMarkdown);
        showToast('Technical baseline copied.');
      } catch (error) {
        const area = document.createElement('textarea');
        area.value = specMarkdown;
        document.body.appendChild(area);
        area.select();
        document.execCommand('copy');
        area.remove();
        showToast('Technical baseline copied.');
      }
    });
    downloadButton?.addEventListener('click', event => {
      event.preventDefault();
      downloadBlob('ICD-500N-v0.1-spec-sheet.md', specMarkdown, 'text/markdown;charset=utf-8');
      showToast('Spec sheet downloaded.');
    });
  }

  /* Schedule: Asia/Kolkata dates, RSVP (per member, with capacity) and ICS */
  const rsvpStorageKey = 'gtdc-rsvp-v2';
  function readRsvpMap() {
    try {
      const parsed = JSON.parse(localStorage.getItem(rsvpStorageKey));
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
    } catch (error) { /* storage unavailable */ }
    return {};
  }

  function saveRsvpMap(map) {
    try { localStorage.setItem(rsvpStorageKey, JSON.stringify(map)); } catch (error) { /* storage unavailable */ }
  }

  function refreshCloudRsvps() {
    if (!cloud.ready) return Promise.resolve();
    return cloud.client.from('rsvps').select('event_id,member_id').then(({ data, error }) => {
      if (!error && data) {
        cloud.rsvpMap = {};
        data.forEach(row => {
          (cloud.rsvpMap[row.event_id] = cloud.rsvpMap[row.event_id] || []).push(row.member_id);
        });
      }
    });
  }

  function rsvpCountFor(eventId, capacity) {
    if (cloud.ready && cloud.rsvpMap) return { count: (cloud.rsvpMap[eventId] || []).length, capacity };
    const map = readRsvpMap();
    return { count: Array.isArray(map[eventId]) ? map[eventId].length : 0, capacity };
  }

  function myRsvpIds() {
    const member = currentMember();
    if (!member) return [];
    if (cloud.ready && cloud.rsvpMap) {
      return Object.keys(cloud.rsvpMap).filter(id => cloud.rsvpMap[id].includes(member.id));
    }
    const map = readRsvpMap();
    return Object.keys(map).filter(id => Array.isArray(map[id]) && map[id].includes(member.userid));
  }

  function chennaiTodayUTC() {
    const iso = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
    const [year, month, day] = iso.split('-').map(Number);
    return new Date(Date.UTC(year, month - 1, day));
  }

  function nextSessionDate(weekday, weeksAhead) {
    const today = chennaiTodayUTC();
    const delta = (weekday - today.getUTCDay() + 7) % 7 || 7;
    const date = new Date(today);
    date.setUTCDate(today.getUTCDate() + delta + weeksAhead * 7);
    date.setUTCHours(11, 0, 0, 0); // 16:30 IST
    return date;
  }

  function icsStamp(date) {
    return `${date.getUTCFullYear()}${String(date.getUTCMonth() + 1).padStart(2, '0')}${String(date.getUTCDate()).padStart(2, '0')}T${String(date.getUTCHours()).padStart(2, '0')}${String(date.getUTCMinutes()).padStart(2, '0')}00Z`;
  }

  function icsEscape(value) {
    return value.replace(/([,;\\])/g, '\\$1').replace(/\n/g, '\\n');
  }

  function makeIcs(title, location, start, end) {
    return [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'PRODID:-//GTDC SRMIST//MK-I Sessions//EN',
      'CALSCALE:GREGORIAN',
      'METHOD:PUBLISH',
      'BEGIN:VEVENT',
      `UID:${crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-gtdc`}@gtdc-srmist`,
      `DTSTAMP:${icsStamp(new Date())}`,
      `DTSTART:${icsStamp(start)}`,
      `DTEND:${icsStamp(end)}`,
      `SUMMARY:${icsEscape(title)}`,
      `LOCATION:${icsEscape(location)}`,
      'DESCRIPTION:GTDC MK-I 500N recurring lab session. Join in person at SRMIST Kattankulathur.',
      'BEGIN:VTIMEZONE',
      'TZID:Asia/Kolkata',
      'BEGIN:STANDARD',
      'DTSTART:19700101T000000',
      'TZOFFSETFROM:+0530',
      'TZOFFSETTO:+0530',
      'TZNAME:IST',
      'END:STANDARD',
      'END:VTIMEZONE',
      'END:VEVENT',
      'END:VCALENDAR'
    ].join('\r\n');
  }

  function initSchedule() {
    const events = $$('#eventList .event');
    const rsvpRefreshers = [];
    events.forEach(event => {
      const weekday = Number(event.dataset.weekday);
      const weeksAhead = Number(event.dataset.weeks || 0);
      const start = nextSessionDate(weekday, weeksAhead);
      const end = new Date(start.getTime() + 90 * 60 * 1000);
      const dayElement = $('[data-event-day]', event);
      const monthElement = $('[data-event-month]', event);
      if (dayElement) dayElement.textContent = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', day: '2-digit' }).format(start);
      if (monthElement) monthElement.textContent = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', month: 'short' }).format(start);

      const title = $('h3', event)?.textContent || 'GTDC lab session';
      const location = $('.event-copy p:last-child', event)?.textContent || 'SRMIST Kattankulathur';
      const rsvpButton = $('.rsvp-button', event);
      const calendarLink = $('[data-calendar]', event);

      const setRsvpUI = () => {
        const id = event.dataset.id;
        const capacity = Number(event.dataset.capacity || 24);
        const { count } = rsvpCountFor(id, capacity);
        const active = myRsvpIds().includes(id);
        const countElement = $('[data-rsvp-count]', event);
        if (countElement) countElement.textContent = `${count}/${capacity} going`;
        event.classList.toggle('is-rsvp', active);
        rsvpButton.setAttribute('aria-pressed', String(active));
        rsvpButton.textContent = active ? 'Going' : !active && count >= capacity ? 'Full' : 'RSVP';
        rsvpButton.disabled = !active && count >= capacity;
      };

      rsvpButton?.addEventListener('click', async () => {
        const id = event.dataset.id;
        const member = currentMember();
        if (!member) {
          openMembersModal();
          showToast('Members only — sign in to RSVP.');
          return;
        }
        const going = myRsvpIds().includes(id);
        if (cloud.ready) {
          rsvpButton.disabled = true;
          try {
            if (going) await cloud.client.from('rsvps').delete().eq('event_id', id).eq('member_id', member.id);
            else await cloud.client.from('rsvps').insert({ event_id: id, member_id: member.id });
            await refreshCloudRsvps();
            showToast(going ? 'RSVP removed.' : 'RSVP saved — see you in the bay.');
          } catch (error) {
            showToast('Could not save RSVP — check your connection.');
          }
          rsvpButton.disabled = false;
        } else {
          const map = readRsvpMap();
          if (going) {
            map[id] = (map[id] || []).filter(userid => userid !== member.userid);
            showToast('RSVP removed.');
          } else {
            map[id] = [...(map[id] || []), member.userid];
            showToast('RSVP saved on this device.');
          }
          saveRsvpMap(map);
        }
        setRsvpUI();
        notifyMemberChanged();
      });

      calendarLink?.addEventListener('click', clickEvent => {
        clickEvent.preventDefault();
        downloadBlob(`${event.dataset.id || 'gtdc-session'}.ics`, makeIcs(title, location, start, end), 'text/calendar;charset=utf-8');
        showToast('Calendar file downloaded.');
      });

      rsvpRefreshers.push(setRsvpUI);
      setRsvpUI();
    });

    memberUiRefreshers.push(() => rsvpRefreshers.forEach(refresh => refresh()));
    if (cloud.ready) refreshCloudRsvps().then(() => rsvpRefreshers.forEach(refresh => refresh()));
  }

  /* Join application */
  function initJoinForm() {
    const form = $('#joinForm');
    if (!form) return;
    const status = $('#formStatus');
    const copyButton = $('#copyApplication');
    const divisionNames = {
      1: '01 · Aerothermodynamics & Cycle', 2: '02 · Compressor Aerodynamics', 3: '03 · Combustion & Fuel Systems', 4: '04 · Axial Turbine Design',
      5: '05 · Rotordynamics & Bearings', 6: '06 · CAD & Mechanical Packaging', 7: '07 · CFD & Conjugate Heat Transfer', 8: '08 · Structural FEA & Vibration',
      9: '09 · Materials & Thermal Management', 10: '10 · Control Electronics & FADEC', 11: '11 · Test Cell & Data Acquisition', 12: '12 · Manufacturing & CNC Fabrication'
    };
    let currentDraft = '';

    function validateField(field) {
      const value = field.value.trim();
      let valid = field.checkValidity();
      if (field.name === 'email' && valid) valid = /^[^\s@]+@srmist\.edu\.in$/i.test(value);
      if (field.name === 'registration' && valid) valid = /^[A-Za-z0-9-]{6,}$/.test(value);
      field.setAttribute('aria-invalid', String(!valid));
      return valid;
    }

    $$('.join-form input, .join-form select, .join-form textarea', form).forEach(field => {
      field.addEventListener('blur', () => validateField(field));
      field.addEventListener('input', () => {
        if (field.getAttribute('aria-invalid') === 'true') validateField(field);
      });
    });

    form.addEventListener('submit', event => {
      event.preventDefault();
      const fields = $$('input, select, textarea', form);
      const firstInvalid = fields.find(field => !validateField(field));
      if (firstInvalid) {
        status.textContent = firstInvalid.name === 'email'
          ? 'Please use your SRMIST email ending with @srmist.edu.in.'
          : 'Please check the highlighted field and try again.';
        status.classList.add('is-error');
        firstInvalid.focus();
        return;
      }

      const data = Object.fromEntries(new FormData(form).entries());
      const division = divisionNames[data.division] || 'GTDC';
      const interest = (data.interest || '').trim();
      const subject = `GTDC Application — ${data.name} — ${division.split('·')[0].trim()}`;
      const body = [
        `Name: ${data.name}`,
        `Registration No: ${data.registration}`,
        `SRMIST Email: ${data.email}`,
        `Year & Department: ${data.department}`,
        `Preferred Division: ${division}`,
        '',
        'Interest:',
        interest || 'Not provided.',
        '',
        'Submitted from the GTDC MK-I website application form.'
      ].join('\n');

      currentDraft = `To: gtdc@srmist.edu.in\nSubject: ${subject}\n\n${body}`;
      const mailto = `mailto:gtdc@srmist.edu.in?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
      status.classList.remove('is-error');
      status.textContent = 'Draft ready. Your email app should open — press Send to complete your application.';
      copyButton.hidden = false;
      try { window.location.href = mailto; } catch (error) { /* email client unavailable */ }
    });

    copyButton?.addEventListener('click', async () => {
      if (!currentDraft) return;
      try {
        await navigator.clipboard.writeText(currentDraft);
        showToast('Application draft copied.');
      } catch (error) {
        showToast('Copy is unavailable in this browser.');
      }
    });
  }

  /* Hero spec count-up (data-static-count hooks) */
  function initCountUp() {
    const nodes = $$('[data-static-count]');
    if (!nodes.length) return;
    const format = value => Math.round(value).toLocaleString('en-US');
    const animate = el => {
      const target = Number(el.dataset.staticCount);
      if (!Number.isFinite(target) || target <= 0) return;
      if (prefersReducedMotion) {
        el.textContent = format(target);
        return;
      }
      const duration = 1300;
      const start = performance.now();
      const tick = now => {
        const t = clamp((now - start) / duration, 0, 1);
        el.textContent = format(target * (1 - Math.pow(1 - t, 3)));
        if (t < 1) requestAnimationFrame(tick);
      };
      el.textContent = format(0);
      requestAnimationFrame(tick);
    };
    const counter = new IntersectionObserver((entries, observer) => {
      entries.forEach(entry => {
        if (!entry.isIntersecting) return;
        animate(entry.target);
        observer.unobserve(entry.target);
      });
    }, { threshold: 0.5 });
    nodes.forEach(el => counter.observe(el));
  }

  /* Subtle pointer tilt on the hero drawing frame (desktop pointers only) */
  function initTilt() {
    if (prefersReducedMotion || isTouchLike) return;
    const frame = $('.drawing-frame');
    const stage = frame?.parentElement;
    if (!frame || !stage) return;
    let rafId = 0;
    stage.addEventListener('pointermove', event => {
      if (rafId) return;
      const rect = frame.getBoundingClientRect();
      const px = (event.clientX - rect.left) / rect.width - 0.5;
      const py = (event.clientY - rect.top) / rect.height - 0.5;
      rafId = requestAnimationFrame(() => {
        rafId = 0;
        frame.style.transform = `perspective(1100px) rotateX(${(-py * 4).toFixed(2)}deg) rotateY(${(px * 5).toFixed(2)}deg)`;
      });
    });
    stage.addEventListener('pointerleave', () => {
      if (rafId) { cancelAnimationFrame(rafId); rafId = 0; }
      frame.style.transform = '';
    });
  }

  /* Members — local demo accounts (user ID + password, hashed, browser-only) */
  const DIVISION_SHORT = [
    'Aerothermodynamics & Cycle', 'Compressor Aerodynamics', 'Combustion & Fuel Systems', 'Axial Turbine Design',
    'Rotordynamics & Bearings', 'CAD & Mechanical Packaging', 'CFD & Conjugate Heat Transfer', 'Structural FEA & Vibration',
    'Materials & Thermal Management', 'Control Electronics & FADEC', 'Test Cell & Data Acquisition', 'Manufacturing & CNC Fabrication'
  ];
  const membersKey = 'gtdc-members-v1';

  function readMembers() {
    try {
      const parsed = JSON.parse(localStorage.getItem(membersKey));
      if (parsed && typeof parsed.members === 'object') return parsed;
    } catch (error) { /* storage unavailable */ }
    return { members: {}, session: null };
  }

  function writeMembers(db) {
    try { localStorage.setItem(membersKey, JSON.stringify(db)); } catch (error) { /* storage unavailable */ }
  }

  async function hashPassword(password, salt) {
    const bytes = new TextEncoder().encode(`${salt}::${password}`);
    if (window.crypto && crypto.subtle && crypto.subtle.digest) {
      const buffer = await crypto.subtle.digest('SHA-256', bytes);
      return Array.from(new Uint8Array(buffer)).map(b => b.toString(16).padStart(2, '0')).join('');
    }
    let a = 0x811c9dc5;
    let b = 0xdeadbeef;
    bytes.forEach(value => {
      a = Math.imul(a ^ value, 16777619) >>> 0;
      b = Math.imul(b + value, 2654435761) >>> 0;
    });
    return `f${a.toString(16)}${b.toString(16)}`;
  }

  function makeSalt() {
    const arr = new Uint8Array(8);
    if (window.crypto && crypto.getRandomValues) crypto.getRandomValues(arr);
    else arr.forEach((_, i) => { arr[i] = Math.floor(Math.random() * 256); });
    return Array.from(arr).map(b => b.toString(16).padStart(2, '0')).join('');
  }

  /* Seed a demo account so anyone can try the member area immediately */
  async function seedDemoMember() {
    if (isCloud()) return;
    const db = readMembers();
    if (db.members.demo_pilot) return;
    const salt = makeSalt();
    db.members.demo_pilot = {
      userid: 'demo_pilot',
      name: 'Demo Pilot',
      division: '1',
      avatar: '#8ce9ef',
      salt,
      hash: await hashPassword('gtdc2026', salt),
      id: 'GTDC-26-0420',
      joined: new Date().toISOString()
    };
    writeMembers(db);
    notifyMemberChanged();
  }

  function escapeHtml(value) {
    return String(value).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
  }

  function initMembers() {
    const modal = $('#membersModal');
    const openButtons = $$('.members-button');
    if (!modal || !openButtons.length) return;
    const authView = $('#authView');
    const memberView = $('#memberView');
    const form = $('#authForm');
    const status = $('#authStatus');
    const submit = $('#authSubmit');
    const tabLogin = $('#tabLogin');
    const tabRegister = $('#tabRegister');
    const extra = $('#registerExtra');
    const title = $('#authTitle');
    const divisionSelect = $('#authDivision');
    const passwordInput = $('#authPassword');
    const pwToggle = $('#pwToggle');
    const demoFill = $('#demoFill');
    let registerMode = false;
    let lastFocus = null;

    DIVISION_SHORT.forEach((name, index) => {
      const option = document.createElement('option');
      option.value = String(index + 1);
      option.textContent = `${String(index + 1).padStart(2, '0')} · ${name}`;
      divisionSelect.appendChild(option);
    });

    const setMode = isRegister => {
      registerMode = isRegister;
      extra.hidden = !isRegister;
      title.textContent = isRegister ? 'Create member account' : 'Member access';
      submit.textContent = isRegister ? 'Create account' : 'Sign in';
      tabLogin.classList.toggle('is-active', !isRegister);
      tabRegister.classList.toggle('is-active', !!isRegister);
      tabLogin.setAttribute('aria-pressed', String(!isRegister));
      tabRegister.setAttribute('aria-pressed', String(!!isRegister));
      status.textContent = '';
      status.classList.remove('is-ok');
    };

    const emailField = $('#emailField');
    const emailInput = $('input[name="email"]', form);
    const forgot = $('#authForgot');
    const modeNote = $('#authModeNote');

    const setButtons = () => {
      const member = currentMember();
      openButtons.forEach(button => {
        button.classList.toggle('is-authed', !!member);
        if (member) {
          button.textContent = member.userid;
          button.href = 'member-portal.html';
        } else {
          button.textContent = button.id === 'membersButtonMobile' ? 'Member login' : 'Members';
          button.href = 'member-portal.html';
        }
      });
      return member;
    };

    const updateAuthModeUI = () => {
      if (cloud.ready) {
        emailField.hidden = false;
        forgot.hidden = false;
        modeNote.textContent = 'Club portal connected — sign in with email + password, or use the demo: demo_pilot · gtdc2026 (this device).';
      } else if (cloud.failed) {
        modeNote.textContent = 'Cloud unreachable right now — accounts work locally in this browser. Your local account is safe.';
      } else {
        modeNote.textContent = 'Accounts live only in this browser. No account yet? Use the demo — user ID demo_pilot · password gtdc2026.';
      }
    };

    function renderDashboard(member) {
      const initials = member.name.trim().split(/\s+/).map(word => word[0]).slice(0, 2).join('').toUpperCase();
      const joined = new Date(member.joined).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
      memberView.innerHTML = `
        <div class="member-card">
          <div class="member-top">
            <span class="member-avatar" style="--avatar-c: ${escapeHtml(member.avatar || '#ff5b35')}" aria-hidden="true">${initials}</span>
            <span class="member-id"><strong>${escapeHtml(member.name)}</strong><small>@${escapeHtml(member.userid)}</small></span>
          </div>
          <dl class="member-facts">
            <div><dt>Member ID</dt><dd class="mono">${escapeHtml(member.id)}</dd></div>
            <div><dt>Division</dt><dd>${escapeHtml(DIVISION_SHORT[Number(member.division) - 1] || 'Unassigned')}</dd></div>
            <div><dt>Lab RSVPs</dt><dd>${myRsvpIds().length} upcoming</dd></div>
            <div><dt>Joined</dt><dd>${joined}</dd></div>
          </dl>
        </div>
        <div class="dash-section">
          <h4>Announcements</h4>
          <div id="dashAnnouncements" class="ann-list"></div>
        </div>
        <div class="dash-section">
          <h4>Shared files — logs, photos, PDFs &amp; CAD</h4>
          <div id="sharedFiles" class="shared-list"></div>
        </div>
        <div class="dash-actions">
          <button class="cta cta-ghost" id="editProfileButton" type="button">Edit profile</button>
          <button class="cta cta-ghost" id="logoutButton" type="button">Log out</button>
        </div>
        <p class="micro-note">${cloud.ready ? 'Club portal connected — this account syncs across devices.' : 'Account stored only in this browser. Connect the club portal (Supabase) for cross-device accounts.'}</p>`;
      renderAnnouncements($('#dashAnnouncements'));
      renderSharedFiles($('#sharedFiles'));
      $('#logoutButton').addEventListener('click', async () => {
        if (cloud.ready) {
          try { await cloud.client.auth.signOut(); } catch (error) { /* ignore */ }
          cloud.member = null;
        } else {
          const db = readMembers();
          db.session = null;
          writeMembers(db);
        }
        setButtons();
        registerMode = false;
        form.reset();
        showAuth();
        notifyMemberChanged();
        showToast('Logged out.');
      });
      $('#editProfileButton').addEventListener('click', () => renderProfileEditor(member));
    }

    function renderProfileEditor(member) {
      const swatches = ['#ff5b35', '#8ce9ef', '#3fd68b', '#ffd166', '#c792ea', '#f3f4f0'];
      memberView.innerHTML = `
        <form class="profile-form" id="profileForm" novalidate>
          <div class="auth-head">
            <h3>Edit profile</h3>
            <p>Update how you appear to the club.</p>
          </div>
          <label><span>Full name</span><input name="name" value="${escapeHtml(member.name)}" maxlength="80" required></label>
          <label><span>Division</span><select name="division">${DIVISION_SHORT.map((name, index) => `<option value="${index + 1}"${String(member.division) === String(index + 1) ? ' selected' : ''}>${String(index + 1).padStart(2, '0')} · ${name}</option>`).join('')}</select></label>
          <label><span>Avatar colour</span><span class="avatar-swatches">${swatches.map(color => `<label><input type="radio" name="avatar" value="${color}"${(member.avatar || '#ff5b35') === color ? ' checked' : ''}><span class="swatch" style="background:${color}"></span></label>`).join('')}</span></label>
          <p class="auth-status" id="profileStatus" role="status" aria-live="polite"></p>
          <div class="dash-actions">
            <button class="cta cta-primary" type="submit">Save changes</button>
            <button class="cta cta-ghost" type="button" id="cancelProfile">Cancel</button>
          </div>
        </form>`;
      $('#cancelProfile').addEventListener('click', () => renderDashboard(member));
      $('#profileForm').addEventListener('submit', async event => {
        event.preventDefault();
        const data = Object.fromEntries(new FormData($('#profileForm')).entries());
        const name = (data.name || '').trim();
        if (name.length < 2) {
          $('#profileStatus').textContent = 'Please keep at least 2 characters in your name.';
          return;
        }
        member.name = name;
        member.division = data.division || member.division;
        member.avatar = data.avatar || member.avatar;
        if (isCloud()) {
          try {
            await cloud.client.from('profiles').update({ name: member.name, division: member.division, avatar: member.avatar }).eq('id', member.id);
          } catch (error) {
            $('#profileStatus').textContent = 'Could not save to the cloud — changes kept locally.';
          }
        } else {
          const db = readMembers();
          if (db.members[member.userid]) {
            Object.assign(db.members[member.userid], { name: member.name, division: member.division, avatar: member.avatar });
            writeMembers(db);
          }
        }
        setButtons();
        notifyMemberChanged();
        renderDashboard(member);
        showToast('Profile updated.');
      });
    }

    const card = modal.querySelector('.modal-card');

    function showDashboard(member) {
      renderDashboard(member);
      authView.hidden = true;
      memberView.hidden = false;
      card.classList.add('is-member');
    }

    function showAuth() {
      memberView.hidden = true;
      authView.hidden = false;
      card.classList.remove('is-member');
      setButtons();
      setMode(registerMode);
    }

    const open = () => {
      lastFocus = document.activeElement;
      modal.hidden = false;
      document.body.style.overflow = 'hidden';
      const member = setButtons();
      if (member) showDashboard(member);
      else showAuth();
      const firstInput = modal.querySelector(member ? '.modal-close' : '#authForm input[name="userid"]');
      if (firstInput) firstInput.focus();
    };

    const close = () => {
      modal.hidden = true;
      document.body.style.overflow = '';
      if (lastFocus && lastFocus.focus) lastFocus.focus();
    };

    openButtons.forEach(button => button.addEventListener('click', open));
    $('#authClose').addEventListener('click', close);
    modal.addEventListener('click', event => { if (event.target === modal) close(); });
    window.addEventListener('keydown', event => {
      if (event.key === 'Escape' && !modal.hidden) close();
    });
    tabLogin.addEventListener('click', () => setMode(false));
    tabRegister.addEventListener('click', () => setMode(true));
    pwToggle?.addEventListener('click', () => {
      const show = passwordInput.type === 'password';
      passwordInput.type = show ? 'text' : 'password';
      pwToggle.classList.toggle('is-on', show);
      pwToggle.setAttribute('aria-label', show ? 'Hide password' : 'Show password');
      passwordInput.focus();
    });
    demoFill?.addEventListener('click', () => {
      setMode(false);
      form.querySelector('input[name=userid]').value = 'demo_pilot';
      passwordInput.value = 'gtdc2026';
      status.textContent = '';
      passwordInput.focus();
    });

    form.addEventListener('submit', async event => {
      event.preventDefault();
      const data = Object.fromEntries(new FormData(form).entries());
      const userid = (data.userid || '').trim().toLowerCase();
      const password = data.password || '';
      status.classList.remove('is-ok');

      if (!/^[a-z0-9_]{4,20}$/.test(userid)) {
        status.textContent = 'User ID must be 4–20 letters, numbers or underscores.';
        return;
      }
      if (password.length < 6) {
        status.textContent = 'Password must be at least 6 characters.';
        return;
      }

      const email = (data.email || '').trim().toLowerCase();
      const hasEmail = !!email;
      if (cloud.ready && (hasEmail || registerMode)) {
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
          status.textContent = 'Please add a valid email for your cloud account.';
          return;
        }
        try {
          submit.disabled = true;
          if (registerMode) {
            const name = (data.name || '').trim();
            if (name.length < 2) {
              status.textContent = 'Please add your full name.';
              return;
            }
            const { data: signUp, error } = await cloud.client.auth.signUp({
              email,
              password,
              options: { data: { userid, name, division: data.division || '1' } }
            });
            if (error) throw error;
            if (signUp.user) {
              await cloud.client.from('profiles').upsert({
                id: signUp.user.id, userid, name, division: data.division || '1', avatar: '#ff5b35'
              });
            }
            await refreshCloudMember();
            if (!cloud.member) {
              status.textContent = 'Account created! Check your email inbox and confirm your address, then sign in.';
              status.classList.add('is-ok');
              return;
            }
            setButtons();
            showDashboard(cloud.member);
            notifyMemberChanged();
            showToast(`Welcome to GTDC, ${(cloud.member.name || userid).split(' ')[0]}!`);
          } else {
            const { error } = await cloud.client.auth.signInWithPassword({ email, password });
            if (error) {
              status.textContent = 'Wrong email or password.';
              return;
            }
            await refreshCloudMember();
            setButtons();
            showDashboard(cloud.member);
            notifyMemberChanged();
            showToast(`Signed in as ${(cloud.member.name || userid).split(' ')[0]}.`);
          }
        } catch (error) {
          status.textContent = error && error.message ? error.message : 'Cloud sign-in failed — try again.';
        } finally {
          submit.disabled = false;
        }
        return;
      }

      const db = readMembers();
      if (registerMode) {
        const name = (data.name || '').trim();
        if (name.length < 2) {
          status.textContent = 'Please add your full name.';
          return;
        }
        if (db.members[userid]) {
          status.textContent = 'That user ID is already taken in this browser.';
          return;
        }
        const salt = makeSalt();
        db.members[userid] = {
          userid,
          name,
          division: data.division || '1',
          avatar: '#ff5b35',
          salt,
          hash: await hashPassword(password, salt),
          id: `GTDC-26-${Math.floor(1000 + Math.random() * 9000)}`,
          joined: new Date().toISOString()
        };
        db.session = userid;
        writeMembers(db);
        setButtons();
        showDashboard(db.members[userid]);
        notifyMemberChanged();
        showToast(`Welcome to GTDC, ${name.split(' ')[0]}!`);
      } else {
        const member = db.members[userid];
        const hash = await hashPassword(password, member ? member.salt : 'nosalt');
        if (!member || member.hash !== hash) {
          status.textContent = 'Wrong user ID or password.';
          return;
        }
        db.session = userid;
        writeMembers(db);
        setButtons();
        showDashboard(member);
        notifyMemberChanged();
        showToast(`Signed in as ${member.name.split(' ')[0]}.`);
      }
    });

    forgot.addEventListener('click', async () => {
      if (!cloud.ready) return;
      const email = (emailInput.value || '').trim();
      if (!email) {
        status.textContent = 'Enter your email above first, then tap the reset link.';
        return;
      }
      try {
        const { error } = await cloud.client.auth.resetPasswordForEmail(email);
        status.textContent = error ? error.message : 'Reset link sent — check your inbox.';
        status.classList.toggle('is-ok', !error);
      } catch (error) {
        status.textContent = 'Could not send the reset email.';
      }
    });

    setButtons();
    updateAuthModeUI();
    openMembersModal = open;
    memberUiRefreshers.push(() => { setButtons(); updateAuthModeUI(); });
  }

  /* Navigation, menu, scroll and reveals */
  function initNavigation() {
    const header = $('#siteHeader');
    const menuButton = $('#menuButton');
    const mobileMenu = $('#mobileMenu');
    const backToTop = $('#backToTop');
    const progress = $('#scrollProgress');
    let isMenuOpen = false;

    const setMenu = open => {
      isMenuOpen = open;
      menuButton.setAttribute('aria-expanded', String(open));
      mobileMenu.hidden = !open;
      mobileMenu.classList.toggle('is-open', open);
      document.body.style.overflow = open ? 'hidden' : '';
    };

    menuButton?.addEventListener('click', () => setMenu(!isMenuOpen));
    $$('a', mobileMenu).forEach(link => link.addEventListener('click', () => setMenu(false)));
    window.addEventListener('keydown', event => {
      if (event.key === 'Escape' && isMenuOpen) {
        setMenu(false);
        menuButton.focus();
      }
    });

    const onScroll = () => {
      const scrollY = window.scrollY;
      const max = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
      if (progress) progress.style.width = `${max ? (scrollY / max) * 100 : 0}%`;
      header?.classList.toggle('is-scrolled', scrollY > 20);
      backToTop.hidden = scrollY <= 600;
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    onScroll();

    backToTop?.addEventListener('click', () => window.scrollTo({ top: 0, behavior: prefersReducedMotion ? 'auto' : 'smooth' }));

    const navLinks = $$('.primary-nav a, .mobile-menu nav > a:not(.cta)');
    const sections = $$('main section[id]');
    const navObserver = new IntersectionObserver(entries => {
      entries.forEach(entry => {
        if (!entry.isIntersecting) return;
        navLinks.forEach(link => link.classList.toggle('is-active', link.getAttribute('href') === `#${entry.target.id}`));
      });
    }, { rootMargin: '-45% 0px -50% 0px' });
    sections.forEach(section => navObserver.observe(section));

    const revealObserver = new IntersectionObserver((entries, observer) => {
      entries.forEach(entry => {
        if (!entry.isIntersecting) return;
        entry.target.classList.add('is-visible');
        observer.unobserve(entry.target);
      });
    }, { threshold: 0.12, rootMargin: '0px 0px -8% 0px' });
    $$('.reveal').forEach(element => revealObserver.observe(element));
  }

  /* Smooth anchor scrolling */
  function initAnchors() {
    $$('a[href^="#"]:not([download]):not([data-calendar])').forEach(link => {
      link.addEventListener('click', event => {
        const target = document.getElementById(link.getAttribute('href').slice(1));
        if (!target) return;
        event.preventDefault();
        target.scrollIntoView({ behavior: prefersReducedMotion ? 'auto' : 'smooth', block: 'start' });
      });
    });
  }

  function init() {
    initPWA();
    initSimulator();
    initFlowCanvas();
    initRotors();
    initPhaseTabs();
    initDivisions();
    initSpecs();
    initSchedule();
    initJoinForm();
    initMembers();
    initDownloads();
    seedDemoMember();
    initCountUp();
    initTilt();
    initNavigation();
    initAnchors();
    const yearElement = $('#year');
    if (yearElement) yearElement.textContent = String(new Date().getFullYear());
    initCloud().then(connected => {
      if (connected && cloud.ready) {
        refreshCloudRsvps().then(() => notifyMemberChanged());
      } else if (cloud.failed) {
        notifyMemberChanged();
      }
    });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
