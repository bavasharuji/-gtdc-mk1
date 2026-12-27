/* Public browser configuration for GTDC.
   Supabase's anon key is safe to expose only when row-level security is enabled.
   Never put a Google service-account key or Apps Script secret in this file. */
window.GTDC_CONFIG = {
  supabaseUrl: 'https://axwcaffeeskkheuziidi.supabase.co',
  supabaseAnonKey: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImF4d2NhZmZlZXNra2hldXppaWRpIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTY1MDE0MjAsImV4cCI6MjExMjA3NzQyMH0.MBYgchmjqWrpAZk9CL69KAeASFNxw7He20sbbJNbC2I',

  /* Deploy drive/Code.gs as a Google Apps Script web app, then paste its /exec
     URL here. Leave blank to keep Drive uploads safely disabled until setup. */
  driveApiUrl: 'https://script.google.com/macros/s/AKfycbzhTdJesXxINZHB1CmRQvIt-MsUZR6geb_PB3TvsRXP5aOrQsPhvBxg2kblyM-e5V6d/exec',
};
