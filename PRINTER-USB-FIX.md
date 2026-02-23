# Printer USB / escpos-usb: Fix for `usb.on is not a function`

This document describes a known compatibility issue when using **escpos-usb** with the **usb** (node-usb) package, and how to fix it so future developers and AI agents can resolve it quickly.

---

## The Problem

When running the print server (e.g. `node main.js` or `npm start`), you may see:

```text
PRINT error: TypeError: usb.on is not a function
    at new USB (node_modules/escpos-usb/index.js:52:7)
    at getPrinter (main.js:90:14)
    ...
```

The error occurs inside `escpos-usb` when it calls `usb.on('detach', ...)` — the `usb` object in use does not have an `.on()` method.

---

## Windows: Zadig + libusbK Driver Required

For **USB printing to work on Windows**, the printer must use a driver that exposes the device via **libusb**. The node **usb** package (and thus escpos-usb) relies on this.

1. **Install Zadig**  
   Download and run [Zadig](https://zadig.akeo.ie/) (e.g. from https://zadig.akeo.ie/).

2. **Connect the USB printer** and ensure it is powered on and recognized by Windows.

3. **In Zadig:**
   - From the menu: **Options → List All Devices** (so the printer appears).
   - Select your **USB printer** from the dropdown.
   - Set the driver to **libusbK** (libusb-win32 is also possible; libusbK is preferred).
   - Click **Replace Driver** (or **Install Driver** if no driver is installed).

4. After the driver is replaced with **libusbK**, the printer will be accessible to the **usb** library and the escpos-usb + code patch arrangement will work.

**Summary:** Without Zadig and the **libusbK** driver for the USB printer, the app may still throw `usb.on is not a function` after the code fix, or fail to open/find the device. Setting the printer to **libusbK** in Zadig is required for the whole arrangement to work.

---

## Root Cause

- **escpos-usb** expects the **usb** package to be the classic Node.js API: a single object that is an `EventEmitter` (with `.on()`, `.emit()`, etc.).
- The **usb** package (node-usb v2.x) now uses a different **main export**: its entry point (`dist/index.js`) exports an object with named properties, e.g. `{ usb, findByIds, getDeviceList, ... }`.
- The actual EventEmitter (the object that has `.on()`) is **`require('usb').usb`**, not `require('usb')`.
- escpos-usb does `usb = require('usb')`, so it gets the wrapper object, which has no `.on()` → **TypeError: usb.on is not a function**.

---

## Solution: Patch escpos-usb

Update **`node_modules/escpos-usb/index.js`** so that when loading the `usb` module, it uses the EventEmitter when the package exports it under `.usb`:

**In both places where `usb` is assigned from `require('usb')`**, change:

```javascript
if (!usb) {
  usb = require('usb');
}
```

to:

```javascript
if (!usb) {
  const usbModule = require('usb');
  usb = usbModule.usb || usbModule;
}
```

There are **two** such blocks in `node_modules/escpos-usb/index.js`:

1. Inside the **`USB` constructor** (around line 26–28).
2. Inside **`USB.findPrinter`** (around line 67–69).

After this change, the app should run without the `usb.on is not a function` error.

---

## Making the Fix Permanent (Survives `npm install`)

Changes under `node_modules` are overwritten when you run `npm install` again. To keep this fix:

### Option A: Use patch-package (recommended)

1. Install **patch-package** and add a postinstall script:

   ```bash
   npm install patch-package --save-dev
   ```

2. In `package.json`, under `"scripts"`, add:

   ```json
   "postinstall": "patch-package"
   ```

3. After applying the fix manually once to `node_modules/escpos-usb/index.js`, create a patch:

   ```bash
   npx patch-package escpos-usb
   ```

4. This creates `patches/escpos-usb+<version>.patch`. Commit that file; future `npm install` will auto-apply it.

### Option B: Document and re-apply manually

Keep this MD file in the repo and re-apply the two edits above to `node_modules/escpos-usb/index.js` whenever you run a fresh `npm install` (or add a short note in the project README pointing to this file).

---

## References

- [Stack Overflow: TypeError: usb.on is not a function](https://stackoverflow.com/questions/78482333/typeerror-usb-on-is-not-a-function)
- [node-escpos GitHub issue #428](https://github.com/song940/node-escpos/issues/428)
- [patch-package](https://www.npmjs.com/package/patch-package)

---

## Quick Checklist for AI Agents / Future Developers

- [ ] **Windows USB:** User has installed **Zadig**, set the USB printer’s driver to **libusbK**, and replaced/installed the driver so the device is accessible via libusb.
- [ ] Error is `usb.on is not a function` and stack trace points to `escpos-usb/index.js`.
- [ ] Open `node_modules/escpos-usb/index.js`.
- [ ] Replace both occurrences of `usb = require('usb')` with the `usbModule.usb || usbModule` pattern as above.
- [ ] (Optional) Set up `patch-package` so the fix persists after `npm install`.
