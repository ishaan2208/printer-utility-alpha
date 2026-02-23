// main.js
const { app, BrowserWindow, nativeTheme } = require("electron");
const path = require("path");
const express = require("express");
const cors = require("cors");

// -----------------------------
// Runtime & Print Preferences
// -----------------------------
// PAPER_WIDTH: "58" or "80" (mm). Affects column widths.
const PAPER_WIDTH = process.env.PAPER_WIDTH === "58" ? "58" : "80";
// PRINTER_IFACE: "USB" | "NET" | "SERIAL"
const PRINTER_IFACE = process.env.PRINTER_IFACE || "USB";
// For NET
const PRINTER_HOST = process.env.PRINTER_HOST || "192.168.0.100";
const PRINTER_PORT = parseInt(process.env.PRINTER_PORT || "9100", 10);
// For SERIAL
const SERIAL_PORT = process.env.SERIAL_PORT || "/dev/ttyUSB0";
const SERIAL_BAUD = parseInt(process.env.SERIAL_BAUD || "19200", 10);
// Encoding (codepage)
const PRINTER_ENCODING = process.env.PRINTER_ENCODING || "CP437";

// Server port (your requirement)
const HTTP_PORT = 8001;

let mainWindow;

// -----------------------------
// Electron Window (simple status UI)
// -----------------------------
function createWindow() {
  nativeTheme.themeSource = "dark";
  mainWindow = new BrowserWindow({
    width: 940,
    height: 640,
    minWidth: 760,
    minHeight: 520,
    title: "AlphaStore Print Server",
    backgroundColor: "#0b1220",
    icon: path.join(__dirname, "assets/icons/64x64.png"),
    autoHideMenuBar: true,
    show: false,
    titleBarStyle: process.platform === "darwin" ? "hiddenInset" : "default",
    trafficLightPosition:
      process.platform === "darwin" ? { x: 14, y: 12 } : undefined,
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      enableRemoteModule: false,
      nodeIntegration: false,
      devTools: true,
    },
  });

  mainWindow.loadFile("index.html");

  mainWindow.once("ready-to-show", () => {
    mainWindow.show();
    safeSend("log", `[ready] Listening on http://localhost:${HTTP_PORT}`);
    safeSend(
      "log",
      `[printer] IFACE=${PRINTER_IFACE} PAPER=${PAPER_WIDTH} ENCODING=${PRINTER_ENCODING}`
    );
  });

  mainWindow.on("closed", () => {
    mainWindow = null;
  });
}

function safeSend(channel, message) {
  try {
    if (mainWindow && mainWindow.webContents) {
      mainWindow.webContents.send(channel, String(message));
    }
  } catch {
    // ignore
  }
}

// -----------------------------
// ESC/POS helpers
// -----------------------------
function getPrinter() {
  const escpos = require("escpos");
  let device;

  if (PRINTER_IFACE === "USB") {
    escpos.USB = require("escpos-usb");
    device = new escpos.USB();
  } else if (PRINTER_IFACE === "NET") {
    escpos.Network = require("escpos-network");
    device = new escpos.Network(PRINTER_HOST, PRINTER_PORT);
  } else if (PRINTER_IFACE === "SERIAL") {
    escpos.Serial = require("escpos-serialport");
    device = new escpos.Serial(SERIAL_PORT, { baudRate: SERIAL_BAUD });
  } else {
    escpos.USB = require("escpos-usb");
    device = new escpos.USB();
  }

  const printer = new escpos.Printer(device, { encoding: PRINTER_ENCODING });
  return { device, printer };
}

function printJob(run) {
  return new Promise((resolve, reject) => {
    const { device, printer } = getPrinter();
    device.open(async (openErr) => {
      if (openErr) return reject(openErr);
      try {
        await run(printer);
        setTimeout(() => {
          try {
            printer.close();
          } catch {
            // already closed
          }
          resolve();
        }, 20);
      } catch (err) {
        try {
          printer.close();
        } finally {
          reject(err);
        }
      }
    });
  });
}

// Dynamic line width based on paper size + font A
const LINE_WIDTH = PAPER_WIDTH === "58" ? 32 : 48;
const dash = (ch = "-") => ch.repeat(LINE_WIDTH);

const padEndSafe = (v, w) =>
  String(v ?? "")
    .slice(0, w)
    .padEnd(w);

const padStartSafe = (v, w) =>
  String(v ?? "")
    .slice(0, w)
    .padStart(w);

function wrapText(text, width) {
  const words = String(text ?? "").split(/\s+/);
  const out = [];
  let line = "";
  for (const w of words) {
    const next = line ? line + " " + w : w;
    if (next.length <= width) {
      line = next;
    } else {
      if (line) out.push(line);
      line = w.length > width ? w.slice(0, width) : w;
    }
  }
  if (line) out.push(line);
  return out;
}

// Prefer escpos.tableCustom if available; otherwise fallback to padded text.
function tableRow(printer, columns) {
  if (typeof printer.tableCustom === "function") {
    printer.tableCustom(
      columns.map((c) => ({
        text: String(c.text ?? ""),
        align: c.align || "LEFT",
        bold: !!c.bold,
        width: c.width, // fraction
      }))
    );
  } else {
    const parts = [];
    for (const c of columns) {
      const widthChars = Math.max(1, Math.floor((c.width || 0.25) * LINE_WIDTH));
      if (c.align === "RIGHT") parts.push(padStartSafe(c.text ?? "", widthChars));
      else parts.push(padEndSafe(c.text ?? "", widthChars));
    }
    printer.text(parts.join(""));
  }
}

function fmtMoneyPaisa(paisa) {
  const n = Number(paisa);
  if (!Number.isFinite(n)) return "0.00";
  return (n / 100).toFixed(2);
}

function fmtQty(q) {
  const n = Number(q);
  if (!Number.isFinite(n)) return "0";
  // keep readable for weight items too
  const s = n.toFixed(3);
  return s.replace(/\.?0+$/, "");
}

function titleCase(s) {
  return String(s || "")
    .toLowerCase()
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

function moneyLine(printer, left, right, opts = {}) {
  tableRow(printer, [
    { text: left, align: "LEFT", width: 0.65, bold: !!opts.boldLeft },
    { text: right, align: "RIGHT", width: 0.35, bold: !!opts.boldRight },
  ]);
}

function formatBillDateTime(iso, timezone) {
  // Uses Intl so you don't need date-fns-tz.
  const d = new Date(iso);
  if (!d || isNaN(d.getTime())) return { date: "-", time: "-" };

  const tz = timezone || "Asia/Kolkata";

  const dateFmt = new Intl.DateTimeFormat("en-GB", {
    timeZone: tz,
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
  });

  const timeFmt = new Intl.DateTimeFormat("en-GB", {
    timeZone: tz,
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });

  return { date: dateFmt.format(d), time: timeFmt.format(d) };
}

// INR words (good enough for receipts; supports up to crores)
function numberToWordsINR(amount) {
  const n = Math.floor(Number(amount));
  if (!Number.isFinite(n) || n < 0) return "";

  const a = [
    "",
    "One",
    "Two",
    "Three",
    "Four",
    "Five",
    "Six",
    "Seven",
    "Eight",
    "Nine",
    "Ten",
    "Eleven",
    "Twelve",
    "Thirteen",
    "Fourteen",
    "Fifteen",
    "Sixteen",
    "Seventeen",
    "Eighteen",
    "Nineteen",
  ];
  const b = ["", "", "Twenty", "Thirty", "Forty", "Fifty", "Sixty", "Seventy", "Eighty", "Ninety"];

  function twoDigits(num) {
    if (num < 20) return a[num];
    return `${b[Math.floor(num / 10)]}${num % 10 ? " " + a[num % 10] : ""}`.trim();
  }

  function threeDigits(num) {
    const h = Math.floor(num / 100);
    const r = num % 100;
    if (h && r) return `${a[h]} Hundred ${twoDigits(r)}`.trim();
    if (h) return `${a[h]} Hundred`.trim();
    return twoDigits(r).trim();
  }

  let num = n;
  const crore = Math.floor(num / 10000000);
  num %= 10000000;
  const lakh = Math.floor(num / 100000);
  num %= 100000;
  const thousand = Math.floor(num / 1000);
  num %= 1000;
  const hundred = num;

  const parts = [];
  if (crore) parts.push(`${twoDigits(crore)} Crore`);
  if (lakh) parts.push(`${twoDigits(lakh)} Lakh`);
  if (thousand) parts.push(`${twoDigits(thousand)} Thousand`);
  if (hundred) parts.push(threeDigits(hundred));

  const out = parts.join(" ").replace(/\s+/g, " ").trim();
  return out || "Zero";
}

// -----------------------------
// Retail Invoice Printer
// -----------------------------
function validatePrintPayload(p) {
  const errs = [];
  if (!p || typeof p !== "object") errs.push("payload must be an object");
  if (!p?.store?.name) errs.push("store.name missing");
  if (!p?.invoiceNo) errs.push("invoiceNo missing");
  if (!p?.billDate) errs.push("billDate missing");
  if (!Array.isArray(p?.lines)) errs.push("lines must be an array");
  if (!Number.isFinite(Number(p?.totalPaisa))) errs.push("totalPaisa missing/invalid");
  if (!Array.isArray(p?.paymentBreakup)) errs.push("paymentBreakup must be an array (can be empty)");
  return errs;
}

async function printRetailInvoice(printer, payload) {
  const store = payload.store || {};
  const tz = store.timezone || "Asia/Kolkata";
  const dt = formatBillDateTime(payload.billDate, tz);

  const customerName = payload.customerName ? String(payload.customerName) : "CASH";

  const itemsCount = Array.isArray(payload.lines) ? payload.lines.length : 0;
  const qtySum = (payload.lines || []).reduce((t, l) => t + Number(l.qty || 0), 0);
  const discountSumPaisa = (payload.lines || []).reduce((t, l) => t + Number(l.discountPaisa || 0), 0);

  // Payment breakup mapping (receipt style)
  const byMethod = new Map(); // method => paisa
  for (const p of payload.paymentBreakup || []) {
    const k = String(p.method || "").toUpperCase();
    const v = Number(p.amountPaisa || 0);
    byMethod.set(k, (byMethod.get(k) || 0) + v);
  }

  const cashPaisa = byMethod.get("CASH") || 0;
  const cardPaisa = byMethod.get("CARD") || 0;
  const upiPaisa = byMethod.get("UPI") || 0;
  const neftPaisa = byMethod.get("NEFT") || 0;
  const chequePaisa = byMethod.get("CHEQUE") || 0;
  const adjustmentPaisa = byMethod.get("ADJUSTMENT") || 0;

  const totalPaisa = Number(payload.totalPaisa || 0);
  const paidPaisa = Number(payload.paidPaisa || 0);
  const cashReturnPaisa = Math.max(0, paidPaisa - totalPaisa);

  // Columns like your sample bill: PRODUCT | QTY | MRP | RATE | AMOUNT
  const COLS =
    PAPER_WIDTH === "58"
      ? { ITEM: 0.46, QTY: 0.12, MRP: 0.14, RATE: 0.14, AMT: 0.14 }
      : { ITEM: 0.50, QTY: 0.10, MRP: 0.13, RATE: 0.13, AMT: 0.14 };

  // ---------------- Header ----------------
  printer
    .font("a")
    .align("ct")
    .style("B")
    .size(0.5, 0.5);

  // A small promo / top line like sample (use store.tagline if available)
  if (store.tagline) {
    wrapText(String(store.tagline), LINE_WIDTH).forEach((ln) => printer.text(ln));
  }
  printer.text("Thanks for Shopping & Visit Again.");
  printer.text("E. & O. E.");
  printer.newLine();

  // Store title block
  printer.size(1, 1).text(String(store.name || "STORE")).size(0.5, 0.5);

  if (store.address) {
    wrapText(String(store.address), LINE_WIDTH).forEach((ln) => printer.text(ln));
  }
  if (store.phone) printer.text(`Phone : ${store.phone}`);

  // If you later add gstin to store in payload, it will print automatically
  if (store.gstin) printer.text(`GSTIN : ${store.gstin}`);

  printer
    .newLine()
    .style("B")
    .text("RETAIL INVOICE")
    .style("NORMAL")
    .align("lt");

  // ---------------- Meta (Bill No / Date / Customer / Time) ----------------
  printer.text(dash());

  // Two-column meta layout
  const leftW = Math.floor(LINE_WIDTH * 0.58);
  const rightW = LINE_WIDTH - leftW;

  const lineLR = (l, r) => printer.text(padEndSafe(l, leftW) + padStartSafe(r, rightW));

  lineLR(`Bill No. : ${payload.invoiceNo}`, `Date : ${dt.date}`);
  lineLR(`Customer : ${customerName}`, `Time : ${dt.time}`);

  // Optional: show kind/status/paymentStatus compactly
  const meta2 = [
    payload.kind ? `Kind: ${String(payload.kind)}` : null,
    payload.paymentStatus ? `Pay: ${String(payload.paymentStatus)}` : null,
    payload.status ? `Status: ${String(payload.status)}` : null,
  ].filter(Boolean);

  if (meta2.length) {
    wrapText(meta2.join(" | "), LINE_WIDTH).forEach((ln) => printer.text(ln));
  }

  printer.text(dash());

  // ---------------- Items table ----------------
  tableRow(printer, [
    { text: "PRODUCT", align: "LEFT", width: COLS.ITEM, bold: true },
    { text: "QTY.", align: "RIGHT", width: COLS.QTY, bold: true },
    { text: "MRP", align: "RIGHT", width: COLS.MRP, bold: true },
    { text: "RATE", align: "RIGHT", width: COLS.RATE, bold: true },
    { text: "AMOUNT", align: "RIGHT", width: COLS.AMT, bold: true },
  ]);
  printer.text(dash());

  for (const ln of payload.lines || []) {
    const itemName = String(ln.itemName || "");
    const qty = fmtQty(ln.qty);
    // You don't have explicit MRP in payload; we mirror sample bill by showing unitPrice as MRP + RATE.
    const mrp = fmtMoneyPaisa(ln.unitPricePaisa);
    const rate = fmtMoneyPaisa(ln.unitPricePaisa);
    const amt = fmtMoneyPaisa(ln.lineTotalPaisa);

    const wrapped = wrapText(itemName, Math.floor(COLS.ITEM * LINE_WIDTH));
    wrapped.forEach((nm, idx) => {
      if (idx === 0) {
        tableRow(printer, [
          { text: nm, align: "LEFT", width: COLS.ITEM },
          { text: qty, align: "RIGHT", width: COLS.QTY },
          { text: mrp, align: "RIGHT", width: COLS.MRP },
          { text: rate, align: "RIGHT", width: COLS.RATE },
          { text: amt, align: "RIGHT", width: COLS.AMT },
        ]);
      } else {
        tableRow(printer, [
          { text: nm, align: "LEFT", width: COLS.ITEM },
          { text: "", align: "RIGHT", width: COLS.QTY },
          { text: "", align: "RIGHT", width: COLS.MRP },
          { text: "", align: "RIGHT", width: COLS.RATE },
          { text: "", align: "RIGHT", width: COLS.AMT },
        ]);
      }
    });

    // HSN line like sample (shown under product)
    if (ln.hsnCode) {
      const h = String(ln.hsnCode);
      printer.text(h.slice(0, LINE_WIDTH));
    }
  }

  // ---------------- Totals block like sample ----------------
  printer.text(dash());

  // Row: ITEMS / SAVED / BILL TOTAL
  tableRow(printer, [
    { text: `ITEMS - ${itemsCount}`, align: "LEFT", width: 0.33, bold: true },
    {
      text: `You Have Saved Rs. ${fmtMoneyPaisa(discountSumPaisa)}`,
      align: "LEFT",
      width: 0.40,
    },
    { text: `Bill Total ${fmtMoneyPaisa(totalPaisa)}`, align: "RIGHT", width: 0.27, bold: true },
  ]);

  // Row: QTY summary
  tableRow(printer, [
    { text: `QTY -- ${fmtQty(qtySum)}`, align: "LEFT", width: 0.5 },
    { text: "", align: "LEFT", width: 0.2 },
    { text: "", align: "RIGHT", width: 0.3 },
  ]);

  printer.text(dash());

  // NET PAYABLE (bold, bigger)
  printer.align("lt").style("B").size(1, 1);
  lineLR("NET PAYABLE", fmtMoneyPaisa(totalPaisa));
  printer.size(0.5, 0.5).style("NORMAL");

  printer.text(dash());

  // ---------------- Payment breakup like sample ----------------
  const payLine = (label, paisa) => {
    const left = `${label} :`;
    const right = fmtMoneyPaisa(paisa);
    lineLR(left, right);
  };

  payLine("Cash Received", cashPaisa);
  payLine("C.Card", cardPaisa);
  payLine("UPI Payment", upiPaisa);

  // Print additional methods only when used (keeps receipt clean)
  if (neftPaisa) payLine("NEFT", neftPaisa);
  if (chequePaisa) payLine("Cheque", chequePaisa);
  if (adjustmentPaisa) payLine("Adjustment", adjustmentPaisa);

  // Outstanding (if any)
  const outstanding = Number(payload.outstandingPaisa || 0);
  if (outstanding > 0) {
    printer.text(dash());
    moneyLine(printer, "Outstanding", fmtMoneyPaisa(outstanding), { boldRight: true });
  }

  printer.text(dash());

  // Cash Return emphasis
  printer.align("lt").style("B").size(1, 1);
  lineLR("Cash Return :", fmtMoneyPaisa(cashReturnPaisa));
  printer.size(0.5, 0.5).style("NORMAL");

  // Amount in words
  const rupees = Math.round(totalPaisa / 100);
  printer.newLine();
  printer.text(`RUPEE ${numberToWordsINR(rupees)} Only`);

  // Footer notes (like sample)
  printer.text(dash());
  printer.text("(1) Goods once sold will not be taken back");
  printer.text(`(2) Subject to ${String(store.state || "Local").toUpperCase()} Jurisdiction.`);
  printer.text("(3) Rate inclusive of all GST/taxes.");
  printer.text(dash());

  // Bottom call-to-action (use tagline if you want)
  printer.align("ct");
  printer.text("Become an ALPHA Store Member");
  printer.newLine();
  printer.cut();
}

// -----------------------------
// App & HTTP server
// -----------------------------
app.on("ready", () => {
  createWindow();

  const server = express();
  server.use(express.json({ limit: "2mb" }));
  server.use(cors());

  server.get("/", (req, res) => {
    res.send(`AlphaStore Print server running on port ${HTTP_PORT}`);
  });

  server.get("/health", (req, res) => {
    res.json({
      ok: true,
      port: HTTP_PORT,
      paperWidth: PAPER_WIDTH,
      printerIface: PRINTER_IFACE,
      printerEncoding: PRINTER_ENCODING,
    });
  });

  // ------------------------------------
  // POST /print  (your cashier payload)
  // ------------------------------------
  server.post("/print", async (req, res) => {
    // Accept either direct payload OR { data: payload } (tolerant)
    const payload = req.body?.store ? req.body : req.body?.data;

    const errs = validatePrintPayload(payload);
    if (errs.length) {
      safeSend("log", `[error] /print invalid payload: ${errs.join(", ")}`);
      return res.status(400).json({ status: "error", message: errs.join("; ") });
    }

    try {
      safeSend("log", `[print] invoice=${payload.invoiceNo} total=${fmtMoneyPaisa(payload.totalPaisa)}`);
      await printJob(async (printer) => {
        await printRetailInvoice(printer, payload);
      });
      safeSend("log", `[ok] printed invoice=${payload.invoiceNo}`);
      res.json({ status: "success" });
    } catch (error) {
      console.error("PRINT error:", error);
      safeSend("log", `[error] print failed: ${error?.message || String(error)}`);
      res.status(500).json({ status: "error", message: error.message });
    }
  });

  // ------------------------------------
  // POST /raw (optional manual testing)
  // body: { data: "line1\nline2" }
  // ------------------------------------
  server.post("/raw", async (req, res) => {
    const data = req.body?.data;
    if (!data) return res.status(400).json({ status: "error", message: "Missing data" });

    try {
      await printJob(async (printer) => {
        printer
          .font("a")
          .align("ct")
          .style("B")
          .size(1, 1)
          .text("RAW PRINT")
          .size(0.5, 0.5)
          .text(dash())
          .align("lt");

        String(data)
          .split(/\r?\n/)
          .forEach((ln) => printer.text(ln));

        printer.text(dash()).newLine().align("ct").text("— Done —").newLine().cut();
      });

      res.json({ status: "success" });
    } catch (error) {
      console.error("RAW error:", error);
      res.status(500).json({ status: "error", message: error.message });
    }
  });

  server.listen(HTTP_PORT, () => {
    console.log(`Print server running on port ${HTTP_PORT}`);
    safeSend("log", `[ready] Server running on port ${HTTP_PORT}`);
  });
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});

app.on("activate", () => {
  if (mainWindow === null) createWindow();
});