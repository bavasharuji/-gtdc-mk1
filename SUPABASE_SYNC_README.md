# GTDC Member Sync to Supabase

## 🚀 Quick Setup (5 minutes)

### 1. Get Supabase Service Role Key
1. Go to [Supabase Dashboard](https://supabase.com/dashboard/project/axwcaffeeskkheuziidi)
2. Settings → API → **service_role** key (NOT the anon/public key)
3. Copy it - you'll need it in the script

### 2. Add Script to Google Sheets
1. Open your sheet: https://docs.google.com/spreadsheets/d/1whyeABrATjA9yTMa7woACW1VEk1ELd3E-5q4r5WE13M
2. **Extensions → Apps Script**
3. Delete any existing code
4. Paste the entire contents of `sync-members-to-supabase.gs`
5. **Save** (Ctrl+S)

### 3. Configure
In the script, update the `CONFIG` section at the top:

```javascript
const CONFIG = {
  SUPABASE_URL: 'https://axwcaffeeskkheuziidi.supabase.co',  // Already correct
  SERVICE_ROLE_KEY: 'PASTE_YOUR_SERVICE_ROLE_KEY_HERE',      // ← PASTE HERE
  
  COLUMNS: {
    EMAIL: 'College Email',      // Match your exact column header
    COLLEGE_ID: 'College ID',    // Match your exact column header
    NAME: 'Name',                // Match your exact column header
    DIVISION: 'Division',        // Match your exact column header
  },
  // ... rest stays same
};
```

### 4. Run Setup
1. In Apps Script toolbar, select `onOpen` function
2. Click **Run** ▶️
3. Authorize permissions when prompted
4. Go back to your Google Sheet → refresh
5. You'll see a new **GTDC Sync** menu

---

## 📋 Menu Options

| Option | What it does |
|--------|--------------|
| **🔄 Sync All Members** | Creates Supabase accounts for every row |
| **🔄 Sync Selected Rows** | Only processes highlighted rows |
| **👀 Preview Import** | Shows what would happen (no changes) |
| **📧 Send Password Reset Emails** | Sends "set your password" emails to all synced members |
| **⚙️ Configure Columns** | Helps map your sheet headers |

---

## 🔑 How Login Works for Members

After sync:

1. **Member goes to portal** → clicks **"Forgot password?"**
2. **Enters their college email**
3. **Gets reset email** → clicks link → **sets their own password**
4. **Logs in** with:
   - **Email**: their college email
   - **Password**: what they just created

**User ID** (used internally): First 5 alphanumeric chars of their College ID
- e.g., College ID `SRM2021001234` → User ID `srm20`

---

## 📊 Expected Sheet Format

| College Email | College ID | Name | Division |
|---------------|------------|------|----------|
| arjun@srmist.edu.in | SRM2021001234 | Arjun Kumar | 1 |
| priya@srmist.edu.in | SRM2022005678 | Priya Sharma | 3 |

**Division** = 1-12 (matches your 12 divisions)

---

## ⚠️ Important Notes

### Security
- **Service Role Key** = full admin access. Never commit to GitHub!
- The script runs in Google's servers, not yours
- Consider regenerating the key after initial sync

### Rate Limits
- Script adds 100ms delay between users
- Supabase allows ~100 requests/sec - you're fine
- For 100+ members, it takes ~10-15 seconds

### Existing Users
- If email already exists in Supabase, script **updates** their metadata & profile
- Won't create duplicates
- Won't reset their password

### After Sync
Members **must** use "Forgot password?" to set their password first time.
You can also use **"Send Password Reset Emails"** to email everyone at once.

---

## 🐛 Troubleshooting

| Error | Fix |
|-------|-----|
| `401 Unauthorized` | Wrong service role key |
| `422 email already registered` | User exists - script handles this |
| `Column not found` | Check `CONFIG.COLUMNS` matches exact headers |
| `Division invalid` | Must be 1-12 |
| `User ID too short` | College ID needs 3+ alphanumeric chars |

### Debug
Open Apps Script → **View → Execution logs** to see detailed output.

---

## 🔄 Re-syncing Later

When new members join:
1. Add rows to sheet
2. Highlight new rows
3. **GTDC Sync → Sync Selected Rows**

---

## 📝 Next Steps (Optional)

1. **Auto-sync on form submit**: Add `onFormSubmit` trigger
2. **Welcome email**: Customize the reset email template in Supabase → Auth → Email Templates
3. **Division leads**: Set `is_lead: true` in profile for division heads
4. **Admins**: Set `is_admin: true` in profile for officers

```javascript
// In createProfile, add for admins/leads:
is_admin: false,    // or true for officers
is_lead: false,     // or true for division leads
```