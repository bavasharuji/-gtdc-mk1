/**
 * GTDC central Google Drive connector.
 *
 * Deploy as a Google Apps Script web app owned by the club Google account.
 * No Google credential is shipped to GitHub Pages. The browser sends its
 * short-lived Supabase access token over HTTPS; this script validates it with
 * Supabase and re-reads the caller's profile and target record before upload.
 *
 * Required Script Properties:
 *   SUPABASE_URL       e.g. https://YOUR_PROJECT.supabase.co
 *   SUPABASE_ANON_KEY  the public anon key from config.js
 * Optional:
 *   ROOT_FOLDER_ID     a folder in My Drive or a shared drive owned by the club
 */

var MAX_FILE_BYTES = 12 * 1024 * 1024;
var ROOT_FOLDER_NAME = 'GTDC MK-I Portal';
var DIVISION_NAMES = [
  'Performance Cycle', 'Compressor and Intake',
  'Electrical Generator and Power System', 'Combustor Design',
  'Turbine and Exhaust Nozzle', 'CFD Aerodynamic Analysis',
  'Structural & Rotordynamics', 'Materials & Thermal Management',
  'Systems Engineering', 'Controls and Instrumentation',
  'CAD, Integration & Manufacturing', 'Manufacturing'
];

function doGet() {
  return json_({ ok: true, service: 'GTDC Drive connector', method: 'POST required' });
}

function doPost(e) {
  try {
    if (!e || !e.postData || !e.postData.contents) throw new Error('Empty request.');
    var input = JSON.parse(e.postData.contents);
    var context = authenticate_(input.access_token);

    if (input.action === 'status') {
      var root = getRootFolder_();
      return json_({
        ok: true,
        connected: true,
        rootUrl: root.getUrl(),
        maxFileBytes: MAX_FILE_BYTES,
        member: context.profile.userid
      });
    }

    if (input.action === 'upload') {
      return json_(upload_(input, context));
    }

    throw new Error('Unsupported action.');
  } catch (error) {
    return json_({ ok: false, error: String(error.message || error) });
  }
}

function authenticate_(token) {
  if (!token || typeof token !== 'string' || token.length > 8192) {
    throw new Error('Sign in again before using Drive.');
  }

  var props = PropertiesService.getScriptProperties();
  var baseUrl = String(props.getProperty('SUPABASE_URL') || '').replace(/\/$/, '');
  var anonKey = String(props.getProperty('SUPABASE_ANON_KEY') || '');
  if (!baseUrl || !anonKey) throw new Error('Drive connector is missing its Supabase configuration.');

  var headers = { apikey: anonKey, Authorization: 'Bearer ' + token };
  var userResponse = UrlFetchApp.fetch(baseUrl + '/auth/v1/user', {
    method: 'get', headers: headers, muteHttpExceptions: true
  });
  if (userResponse.getResponseCode() !== 200) throw new Error('Your member session expired. Sign in again.');

  var user = JSON.parse(userResponse.getContentText());
  if (!user.id || !user.email) throw new Error('The member account has no verified identity.');
  var profileRows = supabaseGet_(baseUrl, headers, 'profiles?id=eq.' + encodeURIComponent(user.id) +
    '&select=userid,name,division,is_admin,is_division_lead&limit=1');
  if (!profileRows.length) throw new Error('No GTDC member profile is attached to this account.');

  return { user: user, profile: profileRows[0], baseUrl: baseUrl, headers: headers };
}

function supabaseGet_(baseUrl, headers, query) {
  var response = UrlFetchApp.fetch(baseUrl + '/rest/v1/' + query, {
    method: 'get', headers: headers, muteHttpExceptions: true
  });
  if (response.getResponseCode() < 200 || response.getResponseCode() >= 300) {
    throw new Error('Supabase rejected the Drive permission check.');
  }
  return JSON.parse(response.getContentText());
}

function upload_(input, context) {
  var profile = context.profile;
  var category = String(input.category || '');
  if (['assignment', 'meeting', 'general'].indexOf(category) === -1) {
    throw new Error('Choose a valid record category.');
  }

  var fileName = cleanName_(input.fileName, 180);
  if (!fileName) throw new Error('Choose a file to upload.');
  if (!input.fileData || typeof input.fileData !== 'string') throw new Error('The file data is missing.');
  if (input.fileData.length > Math.ceil(MAX_FILE_BYTES / 3) * 4 + 8) {
    throw new Error('The file exceeds the 12 MB upload limit.');
  }

  var bytes;
  try {
    bytes = Utilities.base64Decode(input.fileData);
  } catch (error) {
    throw new Error('The file could not be read. Try uploading it again.');
  }
  if (bytes.length > MAX_FILE_BYTES) throw new Error('The file exceeds the 12 MB upload limit.');

  var target = null;
  var folderParts;
  var entityId;

  if (category === 'assignment') {
    entityId = String(input.assignmentId || '');
    if (!isUuid_(entityId)) throw new Error('The assignment reference is invalid.');
    var assignments = supabaseGet_(context.baseUrl, context.headers,
      'assignments?id=eq.' + encodeURIComponent(entityId) + '&select=title,division,due_at&limit=1');
    if (!assignments.length) throw new Error('This assignment is not available to your account.');
    target = assignments[0];
    if (target.division && String(target.division) !== String(profile.division) && !profile.is_admin) {
      throw new Error('This assignment belongs to another division.');
    }
    folderParts = [
      '01 Assignments', safeYear_(target.due_at), divisionLabel_(profile.division),
      cleanName_(target.title, 90), memberLabel_(profile)
    ];
  } else if (category === 'meeting') {
    entityId = String(input.meetingId || '');
    if (!isUuid_(entityId)) throw new Error('The meeting reference is invalid.');
    var meetings = supabaseGet_(context.baseUrl, context.headers,
      'meetings?id=eq.' + encodeURIComponent(entityId) + '&select=title,division,starts_at&limit=1');
    if (!meetings.length) throw new Error('This meeting is not available to your account.');
    target = meetings[0];
    var isOwnerDivision = target.division && String(target.division) === String(profile.division);
    if (!profile.is_admin && !(profile.is_division_lead && isOwnerDivision)) {
      throw new Error('Only an officer or the meeting division lead can add meeting records.');
    }
    folderParts = [
      '02 Meeting records', safeYear_(target.starts_at),
      target.division ? divisionLabel_(target.division) : 'Club-wide',
      cleanName_(safeDate_(target.starts_at) + ' ' + target.title, 100)
    ];
  } else {
    folderParts = [
      '03 Division documents', safeYear_(new Date().toISOString()),
      divisionLabel_(profile.division), memberLabel_(profile)
    ];
  }

  var mimeType = String(input.mimeType || 'application/octet-stream');
  if (!/^[\w.+-]+\/[\w.+-]+$/.test(mimeType)) mimeType = 'application/octet-stream';
  var timestamp = new Date().toISOString().replace(/[:.]/g, '-');
  var storedName = cleanName_(timestamp + ' ' + fileName, 220);
  var blob = Utilities.newBlob(bytes, mimeType, storedName);

  // Prevent duplicate folders when two members upload at the same moment.
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(30000)) throw new Error('Drive is busy. Wait a moment and try again.');
  try {
    var root = getRootFolder_();
    var folder = root;
    for (var i = 0; i < folderParts.length; i++) {
      folder = getOrCreateFolder_(folder, folderParts[i]);
    }
    var file = folder.createFile(blob);

    // On a shared drive, its group permissions already apply. This extra grant
    // lets the uploader open a file when the connector uses a private My Drive.
    try {
      file.addViewer(context.user.email);
    } catch (permissionError) {
      // The upload still succeeds when the root shared drive controls access.
    }

    return {
      ok: true,
      file: {
        id: file.getId(),
        name: storedName,
        url: file.getUrl(),
        size: bytes.length,
        mimeType: mimeType,
        folderPath: folderParts.join(' / '),
        folderUrl: folder.getUrl()
      }
    };
  } finally {
    lock.releaseLock();
  }
}

function getRootFolder_() {
  var id = PropertiesService.getScriptProperties().getProperty('ROOT_FOLDER_ID');
  if (id) return DriveApp.getFolderById(id);
  var folders = DriveApp.getFoldersByName(ROOT_FOLDER_NAME);
  if (folders.hasNext()) return folders.next();
  return DriveApp.createFolder(ROOT_FOLDER_NAME);
}

function getOrCreateFolder_(parent, name) {
  var folders = parent.getFoldersByName(name);
  if (folders.hasNext()) return folders.next();
  return parent.createFolder(name);
}

function divisionLabel_(division) {
  var number = Number(division);
  if (number < 1 || number > 12 || number % 1 !== 0) throw new Error('Your profile has no valid division.');
  return ('0' + number).slice(-2) + ' ' + DIVISION_NAMES[number - 1];
}

function memberLabel_(profile) {
  return cleanName_((profile.name || profile.userid || 'Member') + ' [' + profile.userid + ']', 100);
}

function cleanName_(value, maxLength) {
  return String(value || '')
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '-')
    .replace(/\s+/g, ' ')
    .replace(/^\.+|\.+$/g, '')
    .trim()
    .slice(0, maxLength || 100);
}

function safeYear_(isoDate) {
  var date = new Date(isoDate);
  if (isNaN(date.getTime())) throw new Error('A portal record contains an invalid date.');
  return String(date.getUTCFullYear());
}

function safeDate_(isoDate) {
  var date = new Date(isoDate);
  if (isNaN(date.getTime())) throw new Error('A portal record contains an invalid date.');
  return Utilities.formatDate(date, 'Asia/Kolkata', 'yyyy-MM-dd');
}

function isUuid_(value) {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

function json_(value) {
  return ContentService.createTextOutput(JSON.stringify(value)).setMimeType(ContentService.MimeType.JSON);
}
