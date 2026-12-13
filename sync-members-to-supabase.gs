/**
 * Google Apps Script to sync GTDC members from Google Sheets to Supabase
 * 
 * SETUP:
 * 1. Open your Google Sheet: https://docs.google.com/spreadsheets/d/1whyeABrATjA9yTMa7woACW1VEk1ELd3E-5q4r5WE13M
 * 2. Extensions → Apps Script
 * 3. Paste this entire file
 * 4. Add your Supabase credentials in the CONFIG section below
 * 5. Run setup() once to create the menu
 * 6. Use the "GTDC Sync" menu in the sheet
 */

// ============ CONFIG - FILL THESE IN ============
const CONFIG = {
  // Get from Supabase Dashboard → Settings → API
  SUPABASE_URL: 'https://axwcaffeeskkheuziidi.supabase.co',
  SERVICE_ROLE_KEY: 'YOUR_SERVICE_ROLE_KEY_HERE',  // ⚠️ Keep secret! Not the anon key
  
  // Sheet column mapping (adjust to match your headers)
  COLUMNS: {
    EMAIL: 'College Email',      // Column header for email
    COLLEGE_ID: 'College ID',    // Column header for college ID
    NAME: 'Name',                // Column header for full name
    DIVISION: 'Division',        // Column header for division (1-12)
  },
  
  // Settings
  DEFAULT_DIVISION: '1',         // Fallback if division missing
  USER_ID_LENGTH: 6,             // First N chars of college ID
  SKIP_CONFIRMATION: true,       // Set false to require email confirmation
  
  // Invite flow (Option B)
  USE_INVITE_FLOW: true,         // Send invite email so members create own password
  INVITE_REDIRECT_URL: 'https://gtdc.srmist.edu.in/portal.html',  // Your custom domain
};

// ============ DON'T EDIT BELOW ============

function onOpen() {
  const ui = SpreadsheetApp.getUi();
  ui.createMenu('GTDC Sync')
    .addItem('🔄 Sync All Members to Supabase', 'syncAllMembers')
    .addItem('🔄 Sync Selected Rows Only', 'syncSelectedRows')
    .addItem('📨 Send Invite Emails (Set Password)', 'sendInviteEmails')
    .addItem('📧 Send Password Reset Emails', 'sendResetEmails')
    .addItem('📊 Preview Import (Dry Run)', 'previewImport')
    .addSeparator()
    .addItem('⚙️ Configure Columns', 'configureColumns')
    .addToUi();
}

function configureColumns() {
  const sheet = SpreadsheetApp.getActiveSheet();
  const headers = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0];
  
  const html = HtmlService.createHtmlOutput(`
    <div style="font-family: Arial; padding: 20px; max-width: 500px;">
      <h3>📋 Column Mapping</h3>
      <p>Current sheet headers: <code>${headers.join(', ')}</code></p>
      <p>Update the <code>CONFIG.COLUMNS</code> object in the script to match:</p>
      <pre style="background: #f5f5f5; padding: 10px;">
COLUMNS: {
  EMAIL: '${headers.find(h => /email/i.test(h)) || 'College Email'}',
  COLLEGE_ID: '${headers.find(h => /id/i.test(h)) || 'College ID'}',
  NAME: '${headers.find(h => /name/i.test(h)) || 'Name'}',
  DIVISION: '${headers.find(h => /div/i.test(h)) || 'Division'}',
}
      </pre>
      <button onclick="google.script.host.close()">Got it</button>
    </div>
  `).setWidth(550).setHeight(400);
  
  SpreadsheetApp.getUi().showModalDialog(html, 'Configure Columns');
}

/**
 * Main sync function - processes all data rows
 */
function syncAllMembers() {
  const sheet = SpreadsheetApp.getActiveSheet();
  const data = sheet.getDataRange().getValues();
  if (data.length < 2) {
    SpreadsheetApp.getUi().alert('No data rows found!');
    return;
  }
  
  const headers = data[0];
  const rows = data.slice(1);
  processRows(rows, headers, false);
}

/**
 * Sync only selected rows
 */
function syncSelectedRows() {
  const sheet = SpreadsheetApp.getActiveSheet();
  const selection = sheet.getActiveRange();
  if (selection.getNumRows() < 1) {
    SpreadsheetApp.getUi().alert('Select at least one data row first!');
    return;
  }
  
  const headers = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0];
  const rows = selection.getValues();
  processRows(rows, headers, false);
}

/**
 * Preview what would be imported without making changes
 */
function previewImport() {
  const sheet = SpreadsheetApp.getActiveSheet();
  const data = sheet.getDataRange().getValues();
  if (data.length < 2) return;
  
  const headers = data[0];
  const rows = data.slice(1);
  const preview = rows.slice(0, 10).map((row, i) => buildMember(row, headers, i + 2));
  
  const html = HtmlService.createHtmlOutput(`
    <div style="font-family: Arial; padding: 20px; max-width: 800px;">
      <h3>👀 Preview (first 10 rows)</h3>
      <table style="width: 100%; border-collapse: collapse; font-size: 13px;">
        <thead>
          <tr style="background: #f0f0f0;">
            <th style="padding: 8px; border: 1px solid #ddd;">Row</th>
            <th style="padding: 8px; border: 1px solid #ddd;">Name</th>
            <th style="padding: 8px; border: 1px solid #ddd;">Email</th>
            <th style="padding: 8px; border: 1px solid #ddd;">User ID</th>
            <th style="padding: 8px; border: 1px solid #ddd;">Division</th>
            <th style="padding: 8px; border: 1px solid #ddd;">Status</th>
          </tr>
        </thead>
        <tbody>
          ${preview.map(p => `
            <tr>
              <td style="padding: 8px; border: 1px solid #ddd;">${p.rowNum}</td>
              <td style="padding: 8px; border: 1px solid #ddd;">${p.name}</td>
              <td style="padding: 8px; border: 1px solid #ddd;">${p.email}</td>
              <td style="padding: 8px; border: 1px solid #ddd;"><code>${p.userId}</code></td>
              <td style="padding: 8px; border: 1px solid #ddd;">${p.division}</td>
              <td style="padding: 8px; border: 1px solid #ddd; color: ${p.valid ? 'green' : 'red'};">
                ${p.valid ? '✓ Ready' : p.errors.join(', ')}
              </td>
            </tr>
          `).join('')}
        </tbody>
      </table>
      <p>Total rows to process: <strong>${rows.length}</strong></p>
      <button onclick="google.script.host.close()">Close</button>
    </div>
  `).setWidth(850).setHeight(500);
  
  SpreadsheetApp.getUi().showModalDialog(html, 'Import Preview');
}

/**
 * Process rows and create Supabase users
 */
function processRows(rows, headers, isPreview) {
  const results = { success: 0, failed: 0, errors: [] };
  
  // Show progress dialog
  const progressHtml = HtmlService.createHtmlOutput(`
    <div style="font-family: Arial; padding: 20px; text-align: center;">
      <h3>⏳ Syncing to Supabase...</h3>
      <div id="progress">Starting...</div>
      <div id="bar" style="width: 100%; height: 20px; background: #eee; border-radius: 10px; margin: 10px 0; overflow: hidden;">
        <div id="fill" style="width: 0%; height: 100%; background: #ff5b35; transition: width 0.3s;"></div>
      </div>
      <div id="stats">0 / ${rows.length}</div>
    </div>
  `).setWidth(400).setHeight(200);
  
  const dialog = SpreadsheetApp.getUi().showModelessDialog(progressHtml, 'GTDC Sync Progress');
  
  rows.forEach((row, index) => {
    const rowNum = index + 2; // +1 for header, +1 for 1-based
    const member = buildMember(row, headers, rowNum);
    
    // Update progress
    const pct = Math.round(((index + 1) / rows.length) * 100);
    updateProgress(dialog, pct, index + 1, rows.length, member.name);
    
    if (!member.valid) {
      results.failed++;
      results.errors.push(`Row ${rowNum}: ${member.errors.join(', ')}`);
      return;
    }
    
    if (isPreview) return;
    
    const result = createSupabaseUser(member);
    if (result.success) {
      results.success++;
      // Optionally write back user ID to sheet
      writeResultToSheet(rowNum, result.userId);
    } else {
      results.failed++;
      results.errors.push(`Row ${rowNum} (${member.email}): ${result.error}`);
    }
    
    // Rate limiting - be nice to Supabase
    Utilities.sleep(100);
  });
  
  dialog.close();
  
  // Show results
  let msg = `✅ Success: ${results.success}\n❌ Failed: ${results.failed}`;
  if (results.errors.length) {
    msg += '\n\nErrors:\n' + results.errors.slice(0, 10).join('\n');
    if (results.errors.length > 10) msg += `\n... and ${results.errors.length - 10} more`;
  }
  SpreadsheetApp.getUi().alert(msg);
}

/**
 * Build member object from sheet row
 */
function buildMember(row, headers, rowNum) {
  const getVal = (key) => {
    const colIndex = headers.indexOf(CONFIG.COLUMNS[key]);
    return colIndex >= 0 ? String(row[colIndex] || '').trim() : '';
  };
  
  const email = getVal('EMAIL');
  const collegeId = getVal('COLLEGE_ID');
  const name = getVal('NAME');
  const division = getVal('DIVISION') || CONFIG.DEFAULT_DIVISION;
  
  const errors = [];
  if (!email || !email.includes('@')) errors.push('Invalid email');
  if (!name) errors.push('Missing name');
  if (!/^\d+$/.test(division) || division < 1 || division > 12) errors.push('Invalid division (1-12)');
  
  // Generate user ID: prefer College ID column, fallback to email prefix
  let userId;
  if (collegeId) {
    // Use College ID column (e.g., BS6801 → bs680)
    userId = collegeId.replace(/[^a-zA-Z0-9]/g, '').slice(0, CONFIG.USER_ID_LENGTH).toLowerCase();
  } else {
    // Fallback: extract from email prefix (bs6801@srmist.edu.in → bs6801)
    const emailPrefix = email.split('@')[0];
    userId = emailPrefix.replace(/[^a-zA-Z0-9]/g, '').slice(0, CONFIG.USER_ID_LENGTH).toLowerCase();
  }
  if (userId.length < 3) errors.push('User ID too short (need 3+ chars from college ID or email)');
  
  return {
    rowNum,
    email,
    name,
    collegeId,
    division,
    userId,
    valid: errors.length === 0,
    errors
  };
}

/**
 * Create user in Supabase via Admin API
 */
function createSupabaseUser(member) {
  const url = `${CONFIG.SUPABASE_URL}/auth/v1/admin/users`;
  const payload = {
    email: member.email,
    email_confirm: CONFIG.SKIP_CONFIRMATION,
    user_metadata: {
      userid: member.userId,
      name: member.name,
      division: member.division
    }
  };
  
  const options = {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${CONFIG.SERVICE_ROLE_KEY}`,
      'apikey': CONFIG.SERVICE_ROLE_KEY
    },
    payload: JSON.stringify(payload),
    muteHttpExceptions: true
  };
  
  try {
    const response = UrlFetchApp.fetch(url, options);
    const data = JSON.parse(response.getContentText());
    
    if (response.getResponseCode() >= 400) {
      // Check if user already exists
      if (data.message?.includes('already registered') || data.msg?.includes('already')) {
        // Try to get existing user and update profile
        return updateExistingUser(member);
      }
      return { success: false, error: data.message || data.msg || `HTTP ${response.getResponseCode()}` };
    }
    
    // Create profile
    const profileResult = createProfile(data.user.id, member);
    if (!profileResult.success) {
      return { success: false, error: 'User created but profile failed: ' + profileResult.error };
    }
    
    // Send invite email so member can set their own password
    if (CONFIG.USE_INVITE_FLOW) {
      const inviteResult = sendInviteEmail(member.email);
      if (!inviteResult.success) {
        return { success: false, error: 'User created but invite failed: ' + inviteResult.error };
      }
    }
    
    return { success: true, userId: data.user.id };
    
  } catch (e) {
    return { success: false, error: e.toString() };
  }
}

/**
 * Update profile for existing user
 */
function updateExistingUser(member) {
  // Find user by email
  const listUrl = `${CONFIG.SUPABASE_URL}/auth/v1/admin/users?per_page=1000`;
  const listOptions = {
    headers: { 'Authorization': `Bearer ${CONFIG.SERVICE_ROLE_KEY}`, 'apikey': CONFIG.SERVICE_ROLE_KEY },
    muteHttpExceptions: true
  };
  
  try {
    const listResp = UrlFetchApp.fetch(listUrl, listOptions);
    const users = JSON.parse(listResp.getContentText());
    const existing = users.users?.find(u => u.email === member.email);
    
    if (!existing) return { success: false, error: 'User exists but not found in list' };
    
    // Update user metadata
    const updateUrl = `${CONFIG.SUPABASE_URL}/auth/v1/admin/users/${existing.id}`;
    const updatePayload = {
      user_metadata: {
        userid: member.userId,
        name: member.name,
        division: member.division
      }
    };
    
    UrlFetchApp.fetch(updateUrl, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${CONFIG.SERVICE_ROLE_KEY}`, 'apikey': CONFIG.SERVICE_ROLE_KEY },
      payload: JSON.stringify(updatePayload),
      muteHttpExceptions: true
    });
    
    // Create/update profile
    return createProfile(existing.id, member);
    
  } catch (e) {
    return { success: false, error: 'Update failed: ' + e.toString() };
  }
}

/**
 * Create profile in public.profiles table
 */
function createProfile(userId, member) {
  const url = `${CONFIG.SUPABASE_URL}/rest/v1/profiles`;
  const payload = {
    id: userId,
    userid: member.userId,
    name: member.name,
    division: member.division,
    avatar: '#ff5b35'
  };
  
  const options = {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${CONFIG.SERVICE_ROLE_KEY}`,
      'apikey': CONFIG.SERVICE_ROLE_KEY,
      'Prefer': 'resolution=merge-duplicates'  // Upsert behavior
    },
    payload: JSON.stringify(payload),
    muteHttpExceptions: true
  };
  
  try {
    const response = UrlFetchApp.fetch(url, options);
    if (response.getResponseCode() >= 400) {
      const err = JSON.parse(response.getContentText());
      return { success: false, error: err.message || `HTTP ${response.getResponseCode()}` };
    }
    return { success: true };
  } catch (e) {
    return { success: false, error: e.toString() };
  }
}

/**
 * Send invite email so member can set their own password
 * Uses Supabase Admin API: inviteUserByEmail
 */
function sendInviteEmail(email) {
  const url = `${CONFIG.SUPABASE_URL}/auth/v1/admin/invite`;
  const payload = {
    email: email,
    options: {
      redirectTo: CONFIG.INVITE_REDIRECT_URL
    }
  };
  
  const options = {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${CONFIG.SERVICE_ROLE_KEY}`,
      'apikey': CONFIG.SERVICE_ROLE_KEY
    },
    payload: JSON.stringify(payload),
    muteHttpExceptions: true
  };
  
  try {
    const response = UrlFetchApp.fetch(url, options);
    const data = JSON.parse(response.getContentText());
    
    if (response.getResponseCode() >= 400) {
      return { success: false, error: data.message || data.msg || `HTTP ${response.getResponseCode()}` };
    }
    return { success: true };
  } catch (e) {
    return { success: false, error: e.toString() };
  }
}

/**
 * Send invite emails to all synced members
 * Members click link → set their own password → log in
 */
function sendInviteEmails() {
  const sheet = SpreadsheetApp.getActiveSheet();
  const data = sheet.getDataRange().getValues();
  if (data.length < 2) return;
  
  const headers = data[0];
  const rows = data.slice(1);
  let sent = 0, failed = 0;
  
  rows.forEach((row, i) => {
    const email = String(row[headers.indexOf(CONFIG.COLUMNS.EMAIL)] || '').trim();
    if (!email || !email.includes('@')) return;
    
    const result = sendInviteEmail(email);
    if (result.success) sent++;
    else failed++;
    
    Utilities.sleep(50);
  });
  
  SpreadsheetApp.getUi().alert(`📨 Invite emails sent: ${sent}\nFailed: ${failed}\n\nMembers will receive email to set their password.`);
}

/**
 * Send password reset emails to synced members
 */
function sendResetEmails() {
  const sheet = SpreadsheetApp.getActiveSheet();
  const data = sheet.getDataRange().getValues();
  if (data.length < 2) return;
  
  const headers = data[0];
  const rows = data.slice(1);
  let sent = 0, failed = 0;
  
  rows.forEach((row, i) => {
    const email = String(row[headers.indexOf(CONFIG.COLUMNS.EMAIL)] || '').trim();
    if (!email || !email.includes('@')) return;
    
    const url = `${CONFIG.SUPABASE_URL}/auth/v1/recover`;
    const options = {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${CONFIG.SERVICE_ROLE_KEY}`,
        'apikey': CONFIG.SERVICE_ROLE_KEY
      },
      payload: JSON.stringify({ email, type: 'recovery' }),
      muteHttpExceptions: true
    };
    
    try {
      const resp = UrlFetchApp.fetch(url, options);
      if (resp.getResponseCode() < 400) sent++;
      else failed++;
    } catch (e) { failed++; }
    
    Utilities.sleep(50);
  });
  
  SpreadsheetApp.getUi().alert(`📧 Reset emails sent: ${sent}\nFailed: ${failed}`);
}

/**
 * Write Supabase user ID back to sheet (optional - add a column)
 */
function writeResultToSheet(rowNum, userId) {
  const sheet = SpreadsheetApp.getActiveSheet();
  // Add "Supabase UID" column if not exists
  const headers = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0];
  let colIdx = headers.indexOf('Supabase UID');
  
  if (colIdx === -1) {
    colIdx = headers.length;
    sheet.getRange(1, colIdx + 1).setValue('Supabase UID');
  }
  sheet.getRange(rowNum, colIdx + 1).setValue(userId);
}

/**
 * Update progress dialog
 */
function updateProgress(dialog, pct, current, total, name) {
  // Note: Can't directly update modeless dialog from server side
  // This is a placeholder - in practice you'd use a different approach
  // For now, progress is shown in the final alert
}

/**
 * Test with a single email (for debugging)
 */
function testSingleUser() {
  const email = SpreadsheetApp.getUi().prompt('Test email:').getResponseText();
  if (!email) return;
  
  const url = `${CONFIG.SUPABASE_URL}/auth/v1/admin/users`;
  const options = {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${CONFIG.SERVICE_ROLE_KEY}`, 'apikey': CONFIG.SERVICE_ROLE_KEY },
    payload: JSON.stringify({ email, email_confirm: true, user_metadata: { userid: 'test01', name: 'Test User', division: '1' } }),
    muteHttpExceptions: true
  };
  
  const resp = UrlFetchApp.fetch(url, options);
  const data = JSON.parse(resp.getContentText());
  Logger.log(data);
  SpreadsheetApp.getUi().alert(`Status: ${resp.getResponseCode()}\n${JSON.stringify(data, null, 2)}`);
}