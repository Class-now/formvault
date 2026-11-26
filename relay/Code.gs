/**
 * FormVault relay — JSON in, Google Forms formResponse out.
 *
 * Why: T3's http-with-placeholders resolves {{profile.*}} markers inside the
 * enclave and then parses the resolved body as JSON, so the contract cannot
 * POST application/x-www-form-urlencoded to Google Forms directly. The
 * contract (built with FORMVAULT_RELAY_URL) sends
 *   {"form_id": "1FAIpQL...", "answers": {"entry.123": "Alice", ...}}
 * here, and this script re-posts it to Google as a normal form submission.
 *
 * Privacy: stateless. Nothing is logged or stored; the only outbound call is
 * to docs.google.com/forms/d/e/<form_id>/formResponse. Deploy as
 * "Execute as: me / Who has access: Anyone" and publish this file unchanged
 * in the repo so anyone can check that.
 */
var FORM_ID = /^[A-Za-z0-9_-]{1,120}$/;
var ENTRY = /^entry\.[0-9_]{1,24}$/;
var MAX_FIELDS = 40;
var MAX_TEXT = 2000;

function doPost(e) {
  try {
    var req = JSON.parse((e && e.postData && e.postData.contents) || '');
    if (!FORM_ID.test(req.form_id || '')) return reply_(400, 'invalid form_id');
    var answers = req.answers || {};
    var keys = Object.keys(answers);
    if (keys.length < 1 || keys.length > MAX_FIELDS) return reply_(400, 'answers must be 1..40');
    var payload = {};
    for (var i = 0; i < keys.length; i++) {
      var k = keys[i];
      var v = answers[k];
      if (!ENTRY.test(k) || typeof v !== 'string' || v.length > MAX_TEXT) return reply_(400, 'bad answer ' + k);
      payload[k] = v;
    }
    var res = UrlFetchApp.fetch(
      'https://docs.google.com/forms/d/e/' + req.form_id + '/formResponse',
      { method: 'post', payload: payload, muteHttpExceptions: true, followRedirects: false }
    );
    var code = res.getResponseCode();
    return reply_(code === 200 ? 200 : 502, 'google ' + code);
  } catch (err) {
    return reply_(400, 'bad request');
  }
}

function doGet() {
  return reply_(200, 'FormVault relay: POST JSON {form_id, answers}');
}

// Apps Script web apps cannot set the HTTP status; the contract reads `ok`.
function reply_(status, message) {
  return ContentService.createTextOutput(JSON.stringify({ ok: status === 200, status: status, message: message }))
    .setMimeType(ContentService.MimeType.JSON);
}
