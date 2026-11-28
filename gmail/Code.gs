// Each sender must correspond to one tracker account.
function settings() {
  const props = PropertiesService.getScriptProperties();
  const url = props.getProperty("TRACKER_URL");
  const key = props.getProperty("GMAIL_IMPORT_SECRET");
  const configuredRoutes = props.getProperty("BANK_SENDERS");
  const routes = configuredRoutes ? JSON.parse(configuredRoutes) : {
    "transaction.alerts@idfcfirstbank.com": "IDFC",
    "alerts@hdfcbank.bank.in": "IDFC"
  };
  if (!/^https:\/\/[^/?#@]+\/?$/.test(url) || !key || !Object.keys(routes).length ||
      !Object.entries(routes).every(([s, a]) => /^[a-z0-9._+-]+@[a-z0-9.-]+\.[a-z]+$/.test(s) && typeof a === "string" && a.trim())) {
    throw Error("Check TRACKER_URL, GMAIL_IMPORT_SECRET and BANK_SENDERS in Script Properties.");
  }
  return {props, url: url.replace(/\/$/, "") + "/api/gmail-import", key, routes};
}

function connectGmail() {
  const {props} = settings();
  Gmail.Users.getProfile("me");
  if (!props.getProperty("cursor")) props.setProperty("cursor", String(Math.floor(Date.now()/1000)));
  if (!ScriptApp.getProjectTriggers().some(t => t.getHandlerFunction() === "syncBankMail")) {
    ScriptApp.newTrigger("syncBankMail").timeBased().everyMinutes(5).create();
  }
}

function syncBankMail() {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(1000)) return;
  try {
    const {props, url, key, routes} = settings();
    const start = Number(props.getProperty("cursor"));
    if (!start) throw Error("Run connectGmail first.");
    // Leave time for Gmail indexing. Freeze the window until every page succeeds.
    const end = Number(props.getProperty("windowEnd")) || Math.floor(Date.now()/1000) - 120;
    if (end <= start) return;
    props.setProperty("windowEnd", String(end));
    const senders = Object.keys(routes).map(s => "from:" + s).join(" ");
    const page = Gmail.Users.Messages.list("me", {q: "{" + senders + "} after:" + (start-1) + " before:" + end,
      pageToken: props.getProperty("page") || undefined, maxResults: 25});
    for (const ref of (page.messages || []).reverse()) {
      const m = Gmail.Users.Messages.get("me", ref.id, {format:"full"});
      const headers = m.payload.headers;
      const header = name => (headers.find(h => h.name.toLowerCase() === name) || {}).value || "";
      const from = header("from").trim().toLowerCase();
      const sender = (from.match(/<([^<>]+)>$/) || [null, from])[1];
      const auth = header("authentication-results");
      if (!Object.prototype.hasOwnProperty.call(routes, sender) || !/^mx\.google\.com\s*;/i.test(auth) ||
          !/\bdmarc=pass\b/i.test(auth) || auth.toLowerCase().match(/\bdmarc=pass\b[^;]*?\bheader\.from=([\w.-]+)/)?.[1] !== sender.split("@")[1]) continue;
      const alert = parseTrackerAlert(sender, header("subject"), readBody(m.payload));
      if (!alert) {
        console.info("Skipped unsupported or non-transaction email " + ref.id);
        continue;
      }
      const response = UrlFetchApp.fetch(url, {method:"post", headers:{Authorization:"Bearer " + key},
        contentType:"application/json", followRedirects:false, muteHttpExceptions:true,
        payload:JSON.stringify({...alert, account:routes[sender], messageId:m.id, receivedAt:new Date(Number(m.internalDate)).toISOString()})});
      if (response.getResponseCode() !== 200) throw Error("Tracker import failed (HTTP " + response.getResponseCode() + "). Check deployment, account mapping and secret.");
    }
    if (page.nextPageToken) props.setProperty("page", page.nextPageToken);
    else {
      props.setProperty("cursor", String(end));
      props.deleteProperty("page");
      props.deleteProperty("windowEnd");
    }
  } finally { lock.releaseLock(); }
}

function readBody(payload) {
  const bodies = {};
  function visit(part) {
    if (part.filename) return;
    if (["text/plain","text/html"].includes(part.mimeType) && part.body.data && !bodies[part.mimeType]) {
      let bytes = part.body.data;
      if (typeof bytes === "string") {
        const base64 = bytes.replace(/-/g, "+").replace(/_/g, "/").replace(/\s/g, "");
        bytes = Utilities.base64Decode(base64.padEnd(Math.ceil(base64.length / 4) * 4, "="));
      }
      bodies[part.mimeType] = Utilities.newBlob(bytes).getDataAsString();
    }
    (part.parts || []).forEach(visit);
  }
  visit(payload);
  return bodies["text/plain"] || (bodies["text/html"] || "").replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi," ")
    .replace(/<[^>]*>/g," ").replace(/&nbsp;|&#160;/gi," ").replace(/&#8377;|&#x20b9;/gi,"₹");
}

function parseBankAlert(subject, body) {
  const text = (subject + "\n" + body).replace(/\s+/g," ");
  if (/\b(otp|one.time password)\b/i.test(subject) || /\b(otp|one.time password)\s*(?:is|for|:)\s*\d/i.test(body)) return null;
  if (/\b(?:not|never)\s+(?:been\s+)?(?:debited|credited|spent|withdrawn|deposited)\b/i.test(text)) return null;
  if (/\b(declined|failed|unsuccessful|pending|scheduled|will be|would be|attempted|payment due|mandate request)\b/i.test(text)) return null;
  const money = String.raw`(?:INR|Rs\.?|₹)\s*((?:\d{1,3}(?:,\d{2,3})+|\d+)(?:\.\d{1,2})?)(?!\d|[.,]\d)`;
  const verb = "\\b(debited|credited|spent|withdrawn|deposited)";
  const patterns = [
    [new RegExp(verb + "\\s+(?:(?:with|by|for|of|an?|the|amount|sum)\\s+)*" + money,"gi"), 1, 2],
    [new RegExp(money + "\\s+(?:(?:has|have|been|was|is|successfully)\\s+)*" + verb,"gi"), 2, 1]
  ];
  const candidates = new Map();
  for (const [pattern, v, a] of patterns) {
    for (const m of text.matchAll(pattern)) {
      const type = /credited|deposited/i.test(m[v]) ? "credit" : "debit";
      const amount = Number(m[a].replace(/,/g,""));
      if (amount > 0) candidates.set(type + amount, {type, amount});
    }
  }
  return candidates.size === 1 ? Array.from(candidates.values())[0] : null;
}

// HDFC card purchases reduce the IDFC ledger as soon as the purchase alert arrives.
function parseTrackerAlert(sender, subject, body) {
  if (sender === "alerts@hdfcbank.bank.in") {
    if (/\bUPI transaction made using your RuPay Credit Card\b/i.test(body)) {
      const rupayMatches = body.replace(/\s+/g, " ").match(/(?:Rs\.?|INR|₹)\s*[\d,]+(?:\.\d{1,2})?\s+has been debited from your RuPay Credit Card\b/gi) || [];
      if (rupayMatches.length !== 1) return null;
      const alert = parseBankAlert(subject, rupayMatches[0]);
      return alert ? { ...alert, source: "hdfc_card" } : null;
    }
    if (!/^A payment was made using your Credit Card[.!]?$/i.test(subject.trim())) return null;
    const purchase = /(?:Rs\.?|INR|₹)\s*[\d,]+(?:\.\d{1,2})?\s+has been debited from your HDFC Bank Credit Card\b/gi;
    const matches = body.replace(/\s+/g, " ").match(purchase) || [];
    if (matches.length !== 1) return null;
    const alert = parseBankAlert(subject, matches[0]);
    if (!alert) return null;
    const merchant = body.replace(/\s+/g, " ").match(/Credit Card\s+ending\s+[X*\d]+\s+towards\s+(.{1,180}?)\s+on\s+\d{1,2}\b/i);
    if (merchant) {
      const name = merchant[1];
      if (/\bmyntra\b/i.test(name)) alert.category = "fashion";
      else if (/\b(swiggy|zomato)\b/i.test(name)) alert.category = "food";
    }
    return { ...alert, source: "hdfc_card" };
  }
  if (sender === "transaction.alerts@idfcfirstbank.com" &&
      /\bHDFC(?:\s+Bank)?\s+(?:credit\s*card|CC)\s+(?:bill\s+)?(?:payment|repayment|autopay)\b/i.test(subject + " " + body)) return null;
  return parseBankAlert(subject, body);
}
