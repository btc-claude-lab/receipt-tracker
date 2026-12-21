// Reads receipts on the phone. Nothing leaves the device: Tesseract (open-source OCR)
// turns the photo into text, then the rules below pick out the store, date, total and items.
(() => {
  const CATS = ["Groceries", "Dining out", "Coffee & snacks", "Transport", "Shopping", "Household", "Health", "Entertainment", "Bills & subscriptions", "Other"];
  const abs = p => new URL(p, location.href).href;

  let workerP = null, progress = null;
  function worker() {
    if (!workerP) {
      workerP = Tesseract.createWorker("eng", 1, {
        workerPath: abs("ocr/worker.min.js"),
        corePath: abs("ocr"),
        langPath: abs("ocr"),
        gzip: true,
        logger: m => progress && progress(m),
      }).then(async w => {
        await w.setParameters({ tessedit_pageseg_mode: "6", preserve_interword_spaces: "1" });
        return w;
      });
      workerP.catch(() => { workerP = null; });
    }
    return workerP;
  }

  // Grey, contrast-stretched copy at a size Tesseract reads well.
  async function prepare(blob) {
    let img;
    try { img = await createImageBitmap(blob); }
    catch { img = await new Promise((ok, no) => { const i = new Image(); i.onload = () => ok(i); i.onerror = no; i.src = URL.createObjectURL(blob); }); }
    const long = Math.max(img.width, img.height), s = Math.min(1, 2000 / long); // shrink big photos; enlarging hurts accuracy
    const c = document.createElement("canvas");
    c.width = Math.round(img.width * s); c.height = Math.round(img.height * s);
    const g = c.getContext("2d", { willReadFrequently: true });
    g.drawImage(img, 0, 0, c.width, c.height);
    const d = g.getImageData(0, 0, c.width, c.height), px = d.data, hist = new Uint32Array(256);
    for (let i = 0; i < px.length; i += 4) { const y = (px[i] * 299 + px[i + 1] * 587 + px[i + 2] * 114) / 1000 | 0; px[i] = y; hist[y]++; }
    const n = c.width * c.height; let lo = 0, hi = 255, acc = 0;
    for (; lo < 255 && (acc += hist[lo]) < n * 0.02; lo++);
    acc = 0; for (; hi > 0 && (acc += hist[hi]) < n * 0.02; hi--);
    const span = Math.max(1, hi - lo);
    for (let i = 0; i < px.length; i += 4) { const v = Math.max(0, Math.min(255, (px[i] - lo) * 255 / span)); px[i] = px[i + 1] = px[i + 2] = v; }
    g.putImageData(d, 0, 0);
    return c;
  }

  /* ---------- text rules ---------- */
  const AMT = /(?:^|[^\d.,])(-?\d{1,3}(?:[,.' ]\d{3})*[.,]\d{2}|-?\d+[.,]\d{2})(?![\d])/g;
  function num(tok) {
    tok = tok.replace(/['\s]/g, "");
    const last = Math.max(tok.lastIndexOf("."), tok.lastIndexOf(","));
    const v = parseFloat(tok.slice(0, last).replace(/[.,]/g, "") + "." + tok.slice(last + 1));
    return isFinite(v) ? Math.round(v * 100) / 100 : NaN;
  }
  // Fix common OCR slips inside numbers: O→0, l/I→1, S→5 next to digits.
  const clean = l => l.replace(/(?<=\d)[Oo]|[Oo](?=\d)/g, "0").replace(/(?<=\d)[lI|]|[lI|](?=\d)/g, "1").replace(/(?<=\d)S|S(?=\d)/g, "5").replace(/(\d)\s+([.,])\s*(\d{2})\b/g, "$1$2$3");
  const amounts = l => [...l.matchAll(AMT)].map(m => num(m[1])).filter(v => isFinite(v) && Math.abs(v) < 100000);

  const TOTAL_STRONG = /\b(grand\s*total|amount\s*due|balance\s*due|total\s*due|total\s*to\s*pay|to\s*pay|total\s*amount|amount\s*payable|net\s*total|total\s*sale)\b/i;
  const TOTAL = /\b(total|totale|gesamt|summe|montant|importe|sum)\b/i;
  const NOT_TOTAL = /sub\s*-?\s*total|\btax\b|\bvat\b|\bgst\b|\bhst\b|saving|saved|discount|you\s*save|items?\s*(total|count)|\btip\b|points/i;
  const PAYMENT = /\b(change|cash|tender(ed)?|card|visa|master\s*card|amex|debit|credit|payment|paid|auth|approval|ref\b|terminal)\b/i;
  const NOT_ITEM = /sub\s*-?\s*total|\btotal\b|\btax\b|\bvat\b|\bgst\b|\bhst\b|balance|amount|change|cash|tender|card|visa|master|amex|debit|credit|payment|paid|saving|discount|rounding|\bqty\b|receipt|invoice|tel\b|phone/i;
  const NOT_MERCHANT = /\b(receipt|invoice|tax|vat|gst|tel|phone|fax|www\.|http|@|welcome|thank|customer|copy|order|table|server|cashier|date|time|st\.?|street|ave|avenue|road|rd\.?|blvd|suite|floor|shop\s*\d)\b/i;

  const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12 };
  const pad = n => String(n).padStart(2, "0");
  const dayFirst = !/^en-(US|PH)$|^en$/.test(navigator.language || "en-US");
  function validDate(y, m, d) {
    if (y < 100) y += 2000;
    if (m < 1 || m > 12 || d < 1 || d > 31) return "";
    const t = new Date(y, m - 1, d), now = new Date();
    if (t.getMonth() !== m - 1 || t - now > 2 * 864e5 || now - t > 3 * 365 * 864e5) return "";
    return `${y}-${pad(m)}-${pad(d)}`;
  }
  function findDate(text) {
    let m;
    for (m of text.matchAll(/\b(20\d{2})[-/.](\d{1,2})[-/.](\d{1,2})\b/g)) { const r = validDate(+m[1], +m[2], +m[3]); if (r) return r; }
    for (m of text.matchAll(/\b(\d{1,2})[-/.](\d{1,2})[-/.](\d{2}|20\d{2})\b/g)) {
      const a = +m[1], b = +m[2], y = +m[3];
      const r = a > 12 ? validDate(y, b, a) : b > 12 ? validDate(y, a, b) : dayFirst ? validDate(y, b, a) : validDate(y, a, b);
      if (r) return r;
    }
    for (m of text.matchAll(/\b(\d{1,2})\s*([A-Za-z]{3,9})\.?,?\s*(20\d{2}|\d{2})\b/g)) { const mo = MONTHS[m[2].slice(0, 4).toLowerCase()] || MONTHS[m[2].slice(0, 3).toLowerCase()]; if (mo) { const r = validDate(+m[3], mo, +m[1]); if (r) return r; } }
    for (m of text.matchAll(/\b([A-Za-z]{3,9})\.?\s*(\d{1,2}),?\s*(20\d{2}|\d{2})\b/g)) { const mo = MONTHS[m[1].slice(0, 4).toLowerCase()] || MONTHS[m[1].slice(0, 3).toLowerCase()]; if (mo) { const r = validDate(+m[3], mo, +m[2]); if (r) return r; } }
    return "";
  }

  function findCurrency(text, fallback) {
    const rules = [[/HK\$|\bHKD\b/, "HKD"], [/S\$|\bSGD\b/, "SGD"], [/A\$|\bAUD\b/, "AUD"], [/C\$|\bCAD\b/, "CAD"], [/NZ\$|\bNZD\b/, "NZD"], [/€|\bEUR\b/, "EUR"], [/£|\bGBP\b/, "GBP"], [/₹|\bINR\b|\bRs\.?\s?\d/, "INR"], [/\bJPY\b|円/, "JPY"], [/\bRMB\b|\bCNY\b|元/, "CNY"], [/\bCHF\b/, "CHF"], [/\bMYR\b|\bRM\s?\d/, "MYR"], [/\bUSD\b|US\$/, "USD"]];
    for (const [re, c] of rules) if (re.test(text)) return c;
    return fallback || "";
  }

  const CAT_WORDS = [
    ["Coffee & snacks", /coffee|caf[eé]|espresso|latte|cappuccino|starbucks|costa|tim hortons|dunkin|pret|bakery|donut|tea\b|bubble|boba|snack|7-?eleven|circle k/i],
    ["Dining out", /restaurant|bistro|grill|kitchen|diner|pizza|burger|sushi|ramen|noodle|taco|bar\b|pub\b|tavern|mcdonald|kfc|subway|chipotle|wendy|domino|nando|eatery|food court|dine|table \d|server|gratuity|tip\b/i],
    ["Groceries", /supermarket|grocer|market|mart\b|foods?\b|tesco|sainsbury|asda|aldi|lidl|kroger|safeway|walmart|costco|whole foods|trader joe|wellcome|parknshop|fairprice|woolworths|coles|countdown|carrefour|produce|milk|bread|eggs|banana|veg/i],
    ["Transport", /fuel|petrol|gasoline|diesel|shell|esso|bp\b|chevron|exxon|caltex|parking|uber|lyft|taxi|transit|metro|rail|train|bus\b|toll|octopus/i],
    ["Health", /pharmacy|chemist|drug|clinic|dental|doctor|medical|cvs|walgreens|boots|watsons|mannings|vitamin|gym|fitness/i],
    ["Household", /hardware|home|ikea|homegoods|depot|lowe|b&q|bunnings|cleaning|detergent|laundry|furniture|kitchenware/i],
    ["Entertainment", /cinema|movie|theat(re|er)|ticket|concert|museum|game|steam|netflix|spotify|bowling|arcade|book(s|store)?\b/i],
    ["Bills & subscriptions", /subscription|monthly plan|electric|water bill|gas bill|utility|internet|broadband|mobile plan|telecom|insurance|rent\b/i],
    ["Shopping", /clothing|apparel|fashion|shoes|uniqlo|zara|h&m|electronics|best buy|apple store|amazon|department|mall|boutique/i],
  ];
  function guessCategory(merchant, items, receipts) {
    const key = merchant.trim().toLowerCase();
    if (key) {
      const seen = (receipts || []).filter(r => (r.merchant || "").trim().toLowerCase() === key && r.category);
      if (seen.length) return seen[seen.length - 1].category; // learn from what you saved before
    }
    const hay = merchant + " " + items.map(i => i.name).join(" ");
    for (const [cat, re] of CAT_WORDS) if (re.test(hay)) return cat;
    return "Other";
  }

  const titleCase = s => (s === s.toUpperCase() && /[A-Z]{3}/.test(s)) ? s.toLowerCase().replace(/\b[a-z]/g, c => c.toUpperCase()) : s;

  function parse(text, opts = {}) {
    const lines = text.split(/\n/).map(l => clean(l).replace(/\s{2,}/g, " ").trim()).filter(Boolean);
    const notes = [];

    // Total
    let total = 0, how = "";
    const pick = (i) => { const a = amounts(lines[i]); if (a.length) return a[a.length - 1]; const nx = lines[i + 1] && amounts(lines[i + 1]); return nx && nx.length && !TOTAL.test(lines[i + 1]) ? nx[nx.length - 1] : 0; };
    for (let i = lines.length - 1; i >= 0 && !total; i--) if (TOTAL_STRONG.test(lines[i]) && !NOT_TOTAL.test(lines[i])) { total = pick(i); how = "label"; }
    if (!total) for (let i = lines.length - 1; i >= 0 && !total; i--) if (TOTAL.test(lines[i]) && !NOT_TOTAL.test(lines[i]) && !PAYMENT.test(lines[i])) { total = pick(i); how = "label"; }
    if (!total) {
      const all = lines.filter(l => !PAYMENT.test(l) && !NOT_TOTAL.test(l)).flatMap(amounts).filter(v => v > 0);
      if (all.length) { total = Math.max(...all); how = "largest"; notes.push("Couldn't find the word \"total\", so the largest amount was used."); }
    }
    total = Math.abs(total);

    // Merchant
    let merchant = "";
    for (const l of lines.slice(0, 8)) {
      const letters = (l.match(/[A-Za-z\u00C0-\u024F]/g) || []).length;
      if (letters >= 3 && letters / l.length > 0.55 && !NOT_MERCHANT.test(l) && !amounts(l).length) { merchant = titleCase(l.replace(/[^\w&'’.\- ]+/g, "").trim()).slice(0, 60); break; }
    }
    if (!merchant) notes.push("Store name not found.");

    // Items
    const items = [];
    for (const l of lines) {
      const a = amounts(l);
      if (!a.length || NOT_ITEM.test(l)) continue;
      const price = a[a.length - 1];
      let name = l.slice(0, l.lastIndexOf(String(l.match(AMT).pop()).trim())).replace(/^\s*\d+\s*[x@*]\s*/i, "").replace(/\b\d{5,}\b/g, "").replace(/[$€£¥₹]|\b[A-Z]{3}\b(?=\s*$)/g, "").replace(/[^\w&'’%./\- ]+/g, " ").replace(/\s{2,}/g, " ").trim();
      if ((name.match(/[A-Za-z]/g) || []).length < 2 || price <= 0 || (total && price > total + 0.01)) continue;
      items.push({ name: titleCase(name).slice(0, 60), price });
      if (items.length >= 60) break;
    }

    // A price whose decimal point was misread ("7325" for 7.25): if the items fall short of the
    // subtotal (or total) by an amount whose digits sit inside that number, use the shortfall.
    const subLine = lines.find(l => /sub\s*-?\s*total/i.test(l)), subtotal = subLine && amounts(subLine).pop();
    const target = subtotal || total;
    if (target && items.length) {
      const short = Math.round((target - items.reduce((t, i) => t + i.price, 0)) * 100) / 100;
      if (short > 0) for (const l of lines) {
        const m = l.match(/^(.*?[A-Za-z].*?)\s+(\d{3,6})\)?\s*$/);
        if (!m || NOT_ITEM.test(l) || amounts(l).length) continue;
        const want = short.toFixed(2).replace(".", ""), have = m[2];
        let k = 0; for (const ch of have) if (ch === want[k]) k++;
        if (k === want.length) { items.push({ name: titleCase(m[1].trim()).slice(0, 60), price: short }); notes.push(`Check the price of ${titleCase(m[1].trim())}.`); break; }
      }
    }
    const date = findDate(lines.join("\n"));
    if (!date) notes.push("Date not found, so today's date was used.");
    const sum = items.reduce((t, i) => t + i.price, 0);
    const itemsMatch = items.length && total && Math.abs(sum - total) / total < 0.12;
    const conf = opts.confidence ?? 70;
    const confidence = !total ? "low" : how === "label" && date && merchant && conf >= 70 && (itemsMatch || !items.length) ? "high" : how === "label" ? "medium" : "low";
    if (!total) notes.push("No total found. Type it in.");
    return {
      merchant, date, total, currency: findCurrency(text, ""),
      category: guessCategory(merchant, items, opts.receipts), items, confidence,
      note: notes.join(" ") || (confidence === "high" ? "" : "Check the fields; the photo was hard to read in places."),
    };
  }

  async function read(blob, opts = {}) {
    progress = m => {
      if (!opts.onProgress) return;
      if (m.status === "recognizing text") opts.onProgress("Reading the receipt…", Math.round(m.progress * 100));
      else if (/load|initializ/.test(m.status)) opts.onProgress("Getting the text reader ready…", Math.round((m.progress || 0) * 100));
    };
    try {
      const [w, canvas] = await Promise.all([worker(), prepare(blob)]);
      const { data } = await w.recognize(canvas);
      return parse(data.text || "", { receipts: opts.receipts, confidence: data.confidence });
    } catch (e) {
      throw { code: "ocr", message: "Couldn't read the photo on this phone. Fill it in by hand." };
    } finally { progress = null; }
  }

  window.LocalReader = { read, parse, CATS };
})();
