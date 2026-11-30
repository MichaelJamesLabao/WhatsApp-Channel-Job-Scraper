const SHEET_NAME = 'Jobs';
const DAYS_TO_KEEP = 7;

/**
 * Handles incoming job post webhook requests.
 * @param {GoogleAppsScript.Events.DoPost} e The HTTP POST event.
 * @returns {GoogleAppsScript.Content.TextOutput} JSON response.
 */
function doPost(e) {
  try {
    if (!e || !e.postData || !e.postData.contents) {
      console.warn('Missing POST body.');
      return jsonResponse({ status: 'error', message: 'Missing request body' });
    }

    const payload = JSON.parse(e.postData.contents);

    // 1. Validate secret token from Script Properties
    const expectedToken = PropertiesService.getScriptProperties().getProperty('SECRET_TOKEN');
    if (!expectedToken) {
      console.error('SECRET_TOKEN is not configured in Script Properties.');
      return jsonResponse({ status: 'error', message: 'Server configuration error' });
    }
    if (!payload || payload.token !== expectedToken) {
      console.warn('Unauthorized webhook request.');
      return jsonResponse({ status: 'error', message: 'Unauthorized' });
    }

    // 2. Require a non-empty message hash for deduplication
    const hash = payload.hash ? String(payload.hash).trim() : '';
    if (!hash) {
      console.warn('Request rejected: missing Message Hash.');
      return jsonResponse({ status: 'error', message: 'Missing message hash' });
    }

    // 3. Enforce 7-day window on incoming postDate (if provided)
    const cutoffDate = new Date(Date.now() - DAYS_TO_KEEP * 24 * 60 * 60 * 1000);
    if (payload.postDate) {
      const postDate = new Date(payload.postDate);
      if (isNaN(postDate.getTime())) {
        console.warn('Invalid postDate received: ' + payload.postDate);
        return jsonResponse({ status: 'error', message: 'Invalid postDate' });
      }
      if (postDate < cutoffDate) {
        console.warn('Skipped post older than 7 days.');
        return jsonResponse({ status: 'skipped', message: 'Post older than 7 days' });
      }
    }

    // 4. Lock around read/write to prevent race-condition duplicates
    const lock = LockService.getScriptLock();
    lock.waitLock(10000);

    try {
      const ss = SpreadsheetApp.getActiveSpreadsheet();
      let sheet = ss.getSheetByName(SHEET_NAME);

      // Auto-create sheet & headers if missing
      if (!sheet) {
        sheet = ss.insertSheet(SHEET_NAME);
        sheet.appendRow([
          'Date Added',
          'Position',
          'Location',
          'Experience',
          'Contact',
          'Raw Text',
          'Message Hash'
        ]);
      }

      // 5. Server-side deduplication using Message Hash (Column G) within the last 7 days
      const lastRow = sheet.getLastRow();
      if (lastRow > 1) {
        const numRows = lastRow - 1;
        const dates = sheet.getRange(2, 1, numRows, 1).getValues();
        const hashes = sheet.getRange(2, 7, numRows, 1).getValues();
        const recentHashes = new Set();

        for (let i = 0; i < numRows; i++) {
          const dateAdded = dates[i][0];
          const existingHash = hashes[i][0];
          if (existingHash && dateAdded instanceof Date && dateAdded >= cutoffDate) {
            recentHashes.add(String(existingHash));
          }
        }

        if (recentHashes.has(hash)) {
          return jsonResponse({ status: 'skipped', message: 'Duplicate post' });
        }
      }

      // 6. Append new job row with formula-injection protection
      const contact = payload.contact || payload.email || '';
      sheet.appendRow([
        new Date(),
        sanitizeCell(payload.position),
        sanitizeCell(payload.location),
        sanitizeCell(payload.experience),
        sanitizeCell(contact),
        sanitizeCell(payload.rawText),
        hash
      ]);

      console.log('Appended job post: ' + (payload.position || 'Untitled'));
      return jsonResponse({ status: 'success', position: payload.position || '' });
    } finally {
      lock.releaseLock();
    }
  } catch (err) {
    console.error('doPost failed: ' + err.toString());
    return jsonResponse({ status: 'error', message: err.toString() });
  }
}

/**
 * Escapes leading formula characters to prevent spreadsheet formula injection.
 * @param {*} value Raw field value.
 * @returns {string} Sanitized cell string.
 */
function sanitizeCell(value) {
  if (value === null || value === undefined) return '';
  const str = String(value);
  return /^[=+\-@]/.test(str) ? "'" + str : str;
}

/**
 * Builds a JSON HTTP response.
 * @param {Object} obj Response payload.
 * @returns {GoogleAppsScript.Content.TextOutput} JSON output.
 */
function jsonResponse(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}
