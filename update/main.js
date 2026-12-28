const { app, BrowserWindow, ipcMain, dialog, shell, Notification } = require('electron');
// Notification Windows quand une mise a jour s'installe
function notifyUpdate(label) {
  try {
    if (Notification && Notification.isSupported && Notification.isSupported()) {
      const n = new Notification({ title: 'Randomizer Yo-kai Watch', body: 'Mise à jour installée : ' + (label || 'nouvelle version') + '. L\'appli se recharge.' });
      n.show();
    }
  } catch (e) {}
}
const path = require('path');
const fs = require('fs');
const { spawn } = require('child_process');
const os = require('os');

// ---- Mise a jour automatique via GitHub ----
const BUNDLED_VERSION = 31; // version embarquee dans cet exe
const UPDATE_BASE = 'https://raw.githubusercontent.com/katsukidu34/randomizer-ykw/main/update/';

// Evite l'ecran gris sur certaines config graphiques Windows
app.disableHardwareAcceleration();

let win;

// ---- Journal de debogage (ecrit dans Telechargements\ykw-debug.txt) ----
function dbgPath() {
  try { return path.join(app.getPath('downloads'), 'ykw-debug.txt'); } catch (e) {}
  try { return path.join(os.homedir(), 'Downloads', 'ykw-debug.txt'); } catch (e) {}
  try { return path.join(os.homedir(), 'ykw-debug.txt'); } catch (e) {}
  return null;
}
function dbg(s) { try { const p = dbgPath(); if (p) fs.appendFileSync(p, new Date().toISOString() + '  ' + s + '\n'); } catch (e) {} }
dbg('=== demarrage pid=' + process.pid + ' electron=' + process.versions.electron + ' node=' + process.versions.node + ' exe=' + process.execPath + ' ===');
process.on('uncaughtException', (e) => { dbg('UNCAUGHT ' + ((e && e.stack) || String(e))); });
process.on('unhandledRejection', (e) => { dbg('REJECT ' + ((e && e.stack) || String(e))); });
try { app.on('render-process-gone', (ev, wc, det) => dbg('RENDER-GONE ' + JSON.stringify(det))); } catch (e) {}
try { app.on('child-process-gone', (ev, det) => dbg('CHILD-GONE ' + JSON.stringify(det))); } catch (e) {}

// ---- Emplacement du moteur (la partie qui se met a jour) ----
// On garde une copie dans le dossier de donnees de l'appli (modifiable),
// pour que l'utilisateur puisse remplacer juste ce petit fichier sans
// jamais retoucher le gros appli.
// --- Dossier "live" (modifiable, persistant) : l'interface + le moteur y vivent ---
// On installe le gros exe UNE fois ; ensuite les mises a jour sont de petits fichiers
// (index.html, YKWrandomizer.exe) copies ici par le bouton "Mettre a jour".
function liveDir() { return path.join(app.getPath('userData'), 'live'); }
function ensureLive() {
  const live = liveDir();
  try { fs.mkdirSync(path.join(live, 'engine'), { recursive: true }); } catch (e) {}
  try {
    // Marqueur de version du bundle : si on reinstalle un nouvel exe, on re-seed.
    let bundleVer = '';
    try { bundleVer = String(fs.statSync(path.join(__dirname, 'index.html')).size) + '_' + String(fs.statSync(path.join(__dirname, 'engine', 'YKWrandomizer.exe')).size); } catch (e) {}
    const marker = path.join(live, '.bundlever');
    let cur = ''; try { cur = fs.readFileSync(marker, 'utf8'); } catch (e) {}
    if (!fs.existsSync(path.join(live, 'index.html')) || cur !== bundleVer) {
      try { fs.copyFileSync(path.join(__dirname, 'index.html'), path.join(live, 'index.html')); } catch (e) {}
      try { fs.copyFileSync(path.join(__dirname, 'engine', 'YKWrandomizer.exe'), path.join(live, 'engine', 'YKWrandomizer.exe')); } catch (e) {}
      try { fs.writeFileSync(marker, bundleVer); } catch (e) {}
      // nouvel exe installe : on repart de la version embarquee
      try { fs.writeFileSync(path.join(app.getPath('userData'), '.updatever'), String(BUNDLED_VERSION)); } catch (e) {}
    }
  } catch (e) {}
  return live;
}
function enginePath() { return path.join(liveDir(), 'engine', 'YKWrandomizer.exe'); }
function ensureEngine() { ensureLive(); return enginePath(); }

function updateMarker() { return path.join(app.getPath('userData'), '.updatever'); }
function localVersion() {
  try { const v = parseInt(fs.readFileSync(updateMarker(), 'utf8'), 10); if (!isNaN(v)) return v; } catch (e) {}
  return BUNDLED_VERSION;
}
async function dl(url, dest) {
  const r = await fetch(url + '?t=' + Date.now(), { cache: 'no-store' });
  if (!r.ok) throw new Error('HTTP ' + r.status);
  const buf = Buffer.from(await r.arrayBuffer());
  fs.writeFileSync(dest, buf);
}
function sendUpd(obj) { if (win && win.webContents) { try { win.webContents.send('update-status', obj); } catch (e) {} } }
async function checkForUpdate() {
  try {
    ensureLive();
    const r = await fetch(UPDATE_BASE + 'version.json?t=' + Date.now(), { cache: 'no-store' });
    if (!r.ok) { dbg('update: version.json HTTP ' + r.status); return { ok: false }; }
    const info = await r.json();
    const remote = parseInt(info.version, 10);
    const label = info.label || '';
    const local = localVersion();
    dbg('update: remote=' + remote + ' local=' + local);
    if (isNaN(remote) || !(remote > local)) return { ok: true, updated: false, label: label };
    sendUpd({ state: 'available', label: label });
    // Interface + moteur : appliques a chaud (rechargement)
    await dl(UPDATE_BASE + 'index.html', path.join(liveDir(), 'index.html'));
    try { await dl(UPDATE_BASE + 'YKWrandomizer.exe', enginePath()); } catch (e) { dbg('update: moteur inchange (' + String(e) + ')'); }
    // Coque de l'appli (main.js / preload.js) : necessite un redemarrage pour s'appliquer
    let shellChanged = false;
    for (const f of ['main.js', 'preload.js']) {
      try {
        const dest = path.join(__dirname, f);
        const before = fs.existsSync(dest) ? fs.readFileSync(dest) : null;
        await dl(UPDATE_BASE + f, dest + '.new');
        const after = fs.readFileSync(dest + '.new');
        if (!before || !before.equals(after)) { fs.renameSync(dest + '.new', dest); shellChanged = true; }
        else { try { fs.unlinkSync(dest + '.new'); } catch (e) {} }
      } catch (e) { dbg('update: ' + f + ' inchange (' + String(e) + ')'); }
    }
    try { fs.writeFileSync(updateMarker(), String(remote)); } catch (e) {}
    dbg('update: applique v' + remote + (shellChanged ? ' (coque maj)' : ''));
    notifyUpdate(label);
    if (shellChanged) {
      sendUpd({ state: 'ready', label: label });
      try {
        const rr = dialog.showMessageBoxSync(win, { type: 'info', buttons: ['Redémarrer maintenant', 'Plus tard'], defaultId: 0, cancelId: 1, title: 'Mise à jour prête', message: 'Nouvelle version prête' + (label ? ' (' + label + ')' : '') + '.', detail: 'Un redémarrage termine l\'installation.' });
        if (rr === 0) { app.relaunch(); app.exit(0); }
      } catch (e) { dbg('dlg ' + String(e)); }
    } else {
      sendUpd({ state: 'installed', label: label });
      if (win) { setTimeout(() => { try { win.reload(); } catch (e) {} }, 1400); }
    }
    return { ok: true, updated: true, label: label, shellChanged: shellChanged };
  } catch (e) { dbg('update ERR ' + String(e)); return { ok: false }; }
}
ipcMain.handle('check-update-now', async () => await checkForUpdate());
function engineInfo() {
  const p = enginePath();
  try {
    const st = fs.statSync(p);
    return { path: p, exists: true, size: st.size, mtime: st.mtimeMs };
  } catch (e) {
    return { path: p, exists: false };
  }
}

// ---- FUSION AUTOMATIQUE (Blasters) : base + Lapin Lunaire, fichiers de langue inclus ----
// Appelee avant la randomisation. Si une MAJ Lapin Lunaire existe, on fusionne
// yw_a.fa ET les fichiers de langue (qui contiennent les noms) dans un dossier cache.
async function ensureFused(baseDir) {
  try {
    const appData = app.getPath('appData');
    const emus = ['AzaharPlus', 'Azahar', 'citra-emu'];
    // Deduit base + mise a jour depuis l'ID du dossier, quelle que soit la region.
    // ID titre = 16 hex : 00040000<xxxxxx00> (base) / 0004000E<xxxxxx00> (MAJ).
    let title = path.basename(baseDir);
    let realBase = baseDir;
    if (/^0004000E/i.test(title) && title.length === 16) {
      // on nous a donne le dossier de MISE A JOUR -> retrouver la base a cote
      const baseTitle = '00040000' + title.slice(8);
      const cand = path.join(path.dirname(baseDir), baseTitle);
      try { if (fs.existsSync(path.join(cand, 'yw_a.fa'))) { realBase = cand; title = baseTitle; } } catch (x) {}
    }
    let upd = null;
    if (title.length === 16) {
      const updTitle = '0004000E' + title.slice(8);
      // d'abord a cote de la base (meme dump/romfs), puis dans les emulateurs connus
      const sib = path.join(path.dirname(realBase), updTitle);
      try { if (fs.existsSync(path.join(sib, 'yw_a.fa'))) upd = sib; } catch (x) {}
      if (!upd) for (const em of emus) { const d = path.join(appData, em, 'dump', 'romfs', updTitle); try { if (!upd && fs.existsSync(path.join(d, 'yw_a.fa'))) upd = d; } catch (x) {} }
    }
    if (!upd || !fs.existsSync(path.join(realBase, 'yw_a.fa'))) return realBase;
    const fused = path.join(app.getPath('userData'), 'fused');
    try { fs.mkdirSync(fused, { recursive: true }); } catch (e) {}
    const sig = (p) => { try { const s = fs.statSync(p); return s.size + '_' + Math.round(s.mtimeMs); } catch (e) { return '0'; } };
    const want = sig(path.join(realBase, 'yw_a.fa')) + '|' + sig(path.join(upd, 'yw_a.fa'));
    const marker = path.join(fused, '.sig');
    let cur = ''; try { cur = fs.readFileSync(marker, 'utf8'); } catch (e) {}
    if (cur === want && fs.existsSync(path.join(fused, 'yw_a.fa'))) return fused;
    const engineExe = ensureEngine();
    try { if (win) win.webContents.send('progress', 'Fusion base + mise à jour (~1 min)…'); } catch (e) {}
    const mergeOne = (name) => new Promise((res) => {
      const b = path.join(realBase, name), u = path.join(upd, name), o = path.join(fused, name);
      if (!fs.existsSync(b)) { res(false); return; }
      if (!fs.existsSync(u)) { try { fs.copyFileSync(b, o); } catch (e) {} res(true); return; }
      const c = spawn(engineExe, ['--merge', b, u, o], { windowsHide: true });
      c.on('error', () => res(false));
      c.on('close', () => res(fs.existsSync(o)));
    });
    const okMain = await mergeOne('yw_a.fa');
    if (!okMain) return realBase;
    try { for (const lf of fs.readdirSync(realBase)) { if (/_lg_.*\.fa$/i.test(lf)) await mergeOne(lf); } } catch (e) {}
    try { fs.writeFileSync(marker, want); } catch (e) {}
    return fs.existsSync(path.join(fused, 'yw_a.fa')) ? fused : realBase;
  } catch (e) { return baseDir; }
}

function createWindow() {
  win = new BrowserWindow({
    width: 980,
    height: 820,
    minWidth: 720,
    minHeight: 560,
    backgroundColor: '#26272a',
    autoHideMenuBar: true,
    title: 'Randomizer Yo-kai Watch',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false
    }
  });
  win.setMenuBarVisibility(false);
  // Chemin absolu : evite l'ecran gris si le dossier courant n'est pas celui de l'appli
  ensureLive();
  dbg('createWindow live=' + liveDir() + ' indexExists=' + fs.existsSync(path.join(liveDir(), 'index.html')) + ' engineExists=' + fs.existsSync(enginePath()));
  win.loadFile(path.join(liveDir(), 'index.html')).then(() => dbg('loadFile OK')).catch((e) => {
    dbg('loadFile FAIL ' + String(e));
    try { win.loadURL('data:text/html,<body style="background:%2326272a;color:%23ccc;font:14px sans-serif;padding:20px">Erreur chargement interface: ' + encodeURIComponent(String(e)) + '</body>'); } catch (x) {}
  });
  win.webContents.on('did-fail-load', (ev, code, desc) => {
    dbg('did-fail-load ' + code + ' ' + desc);
    try { win.loadURL('data:text/html,<body style="background:%2326272a;color:%23ccc;font:14px sans-serif;padding:20px">Interface non chargee (' + code + ' ' + encodeURIComponent(desc) + ')</body>'); } catch (x) {}
  });
}

app.whenReady().then(() => {
  dbg('whenReady');
  try { app.setAppUserModelId('com.katsukidu.randomizer-ykw'); } catch (e) {}
  ensureEngine();
  createWindow();
  setTimeout(() => { checkForUpdate(); }, 2000);
  setInterval(() => { checkForUpdate(); }, 30 * 60 * 1000);
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });

// ---- IPC : choisir un dossier ----
ipcMain.handle('pick-folder', async (e, title) => {
  const r = await dialog.showOpenDialog(win, {
    title: title || 'Choisir un dossier',
    properties: ['openDirectory']
  });
  if (r.canceled || !r.filePaths.length) return null;
  return r.filePaths[0];
});

// ---- IPC : detecte QUEL jeu est dumpe (pour ne pas ouvrir sur Blasters par defaut) ----
ipcMain.handle('detect-game', async () => {
  try {
    const appData = app.getPath('appData');
    const emus = ['AzaharPlus', 'Azahar', 'citra-emu'];
    const BLASTERS = ['001CEC00', '001CF000', '001CEB00', '001CEF00'];
    for (const e of emus) {
      const root = path.join(appData, e, 'dump', 'romfs');
      let subs = [];
      try { subs = fs.readdirSync(root).slice().sort((a, b) => (/^00040000/i.test(a) ? 0 : 1) - (/^00040000/i.test(b) ? 0 : 1)); } catch (x) { continue; }
      for (const sub of subs) {
        const d = path.join(root, sub);
        try {
          if (!fs.statSync(d).isDirectory()) continue;
          if (fs.existsSync(path.join(d, 'yw1_a.fa'))) return { game: 'yw1', title: sub };
          if (fs.existsSync(path.join(d, 'yw2_a.fa'))) return { game: 'yw2', title: sub };
          if (fs.existsSync(path.join(d, 'yw_a.fa'))) return { game: BLASTERS.some(b => sub.toUpperCase().includes(b)) ? 'ywb' : 'yw3', title: sub };
        } catch (x) {}
      }
    }
  } catch (e) {}
  return { game: null };
});

// ---- IPC : detection automatique des dossiers (dump + mods) ----
// Scanne les emplacements standards des emulateurs et trouve le bon dossier
// grace au fichier .fa attendu, donc ca marche quelle que soit la version
// du jeu (RD / WH / Lapin Lunaire) sans deviner l'ID du titre.
ipcMain.handle('detect-folders', async (e, game) => {
  const appData = app.getPath('appData'); // %AppData%\Roaming sous Windows
  const NAMES = { yw1: 'yw1_a.fa', yw2: 'yw2_a.fa', yw3: 'yw_a.fa', ywb: 'yw_a.fa', ywb2: 'yw_a.fa' };
  const fa = NAMES[game] || 'yw_a.fa';
  // YW3 et Blasters partagent le MEME fichier yw_a.fa -> on les distingue par ID de titre.
  const BLASTERS = ['001CEC00', '001CF000', '001CEB00', '001CEF00']; // Blasters Chat Rouge / Chien Blanc (EU/US)
  const titleOK = (sub) => {
    const u = (sub || '').toUpperCase();
    const isBl = BLASTERS.some(b => u.includes(b));
    if (game === 'ywb') return isBl;   // Blasters : uniquement les ID Blasters
    if (game === 'yw3') return !isBl;  // YW3 : tout sauf Blasters (evite de piquer son dossier)
    return true;                        // yw1/yw2 : le nom de fichier est deja unique
  };
  const res = { input: null, output: null, title: null };
  const emus = ['AzaharPlus', 'Azahar', 'citra-emu'];
  // --- Dossier du jeu (dump) : on cherche le sous-dossier qui contient le .fa ---
  for (const emu of emus) {
    const root = path.join(appData, emu, 'dump', 'romfs');
    try {
      if (!fs.existsSync(root)) continue;
      // priorite au jeu de BASE (00040000...) sur le dossier de MAJ (0004000E...)
      const subsOrdered = fs.readdirSync(root).slice().sort((a, b) => (/^00040000/i.test(a) ? 0 : 1) - (/^00040000/i.test(b) ? 0 : 1));
      for (const sub of subsOrdered) {
        const p = path.join(root, sub);
        try {
          if (fs.statSync(p).isDirectory() && fs.existsSync(path.join(p, fa)) && titleOK(sub)) {
            res.input = p; res.title = sub; break;
          }
        } catch (e2) {}
      }
    } catch (e3) {}
    if (res.input) break;
  }
  // --- Dossier mods (sortie) : meme ID de titre, sous un emulateur existant ---
  // On PRIORISE le dossier qui contient DEJA un yw_a.fa (= la version deja randomisee du joueur),
  // pour ne jamais retomber sur un dossier mods vide (ex: Azahar vide alors que le jeu est dans AzaharPlus).
  if (res.title) {
    let best = null, fallback = null;
    for (const emu of emus) {
      const romfs = path.join(appData, emu, 'load', 'mods', res.title, 'romfs');
      try {
        if (fs.existsSync(path.join(romfs, fa))) { best = romfs; break; }
        if (!fallback && fs.existsSync(path.join(appData, emu, 'load', 'mods'))) fallback = romfs;
      } catch (e4) {}
    }
    res.output = best || fallback || path.join(appData, 'AzaharPlus', 'load', 'mods', res.title, 'romfs');
  }
  return res;
});

// ---- IPC : préparation automatique du jeu (1er lancement) ----
// Trouve le jeu + la MAJ Lapin Lunaire, fusionne, et renvoie un dossier prêt.
ipcMain.handle('prepare-game', async () => {
  return new Promise((resolve) => {
    try {
      const appData = app.getPath('appData');
      const emus = ['AzaharPlus', 'Azahar', 'citra-emu'];
      const BLASTERS = ['001CEC00', '001CF000', '001CEB00', '001CEF00']; // Blasters RD/WH EU/US
      // Detecte N'IMPORTE QUEL jeu Yo-kai Watch dumpe
      let found = null; // {dir, game, title, emu, fa}
      for (const e of emus) {
        const root = path.join(appData, e, 'dump', 'romfs');
        let subs = [];
        try { subs = fs.readdirSync(root).slice().sort((a, b) => (/^00040000/i.test(a) ? 0 : 1) - (/^00040000/i.test(b) ? 0 : 1)); } catch (x) { continue; }
        for (const sub of subs) {
          const d = path.join(root, sub);
          try {
            if (!fs.statSync(d).isDirectory()) continue;
            let game = null, fa = null;
            if (fs.existsSync(path.join(d, 'yw1_a.fa'))) { game = 'yw1'; fa = 'yw1_a.fa'; }
            else if (fs.existsSync(path.join(d, 'yw2_a.fa'))) { game = 'yw2'; fa = 'yw2_a.fa'; }
            else if (fs.existsSync(path.join(d, 'yw_a.fa'))) { fa = 'yw_a.fa'; game = BLASTERS.some(b => sub.toUpperCase().includes(b)) ? 'ywb' : 'yw3'; }
            if (game) { found = { dir: d, game: game, title: sub, emu: e, fa: fa }; break; }
          } catch (x) {}
        }
        if (found) break;
      }
      if (!found) { resolve({ ok: false, reason: 'notfound' }); return; }

      // Dossier mods pour ce titre
      let mods = null;
      for (const e of emus) { try { if (!mods && fs.existsSync(path.join(appData, e, 'load'))) mods = path.join(appData, e, 'load', 'mods', found.title, 'romfs'); } catch (x) {} }
      if (!mods) mods = path.join(appData, found.emu, 'load', 'mods', found.title, 'romfs');

      const prepared = path.join(app.getPath('userData'), 'prepared');
      try { fs.mkdirSync(prepared, { recursive: true }); } catch (e) {}
      // Copie le(s) fichier(s) de langue francais a cote (pour les noms)
      try { for (const lf of fs.readdirSync(found.dir)) { if (/fr\.fa$/i.test(lf) && lf !== found.fa) { try { fs.copyFileSync(path.join(found.dir, lf), path.join(prepared, lf)); } catch (e2) {} } } } catch (e) {}

      try { if (win) win.webContents.send('prepare-progress', 'found'); } catch (e) {}

      // Blasters : cherche la MAJ Lapin Lunaire pour fusionner
      let upd = null;
      if (found.game === 'ywb' && found.title.length === 16) {
        const updTitle = '0004000E' + found.title.slice(8); // MAJ = meme ID, groupe '000E', toute region
        const sib = path.join(path.dirname(found.dir), updTitle);
        try { if (fs.existsSync(path.join(sib, 'yw_a.fa'))) upd = sib; } catch (x) {}
        if (!upd) for (const e of emus) { const d = path.join(appData, e, 'dump', 'romfs', updTitle); try { if (!upd && fs.existsSync(path.join(d, 'yw_a.fa'))) upd = d; } catch (x) {} }
      }

      const exe = ensureEngine();
      const outFa = path.join(prepared, found.fa);
      try { if (fs.existsSync(outFa)) fs.unlinkSync(outFa); } catch (e) {}

      if (upd) {
        try { if (win) win.webContents.send('prepare-progress', 'merge'); } catch (e) {}
        const child = spawn(exe, ['--merge', path.join(found.dir, found.fa), path.join(upd, found.fa), outFa], { windowsHide: true });
        child.on('error', (er) => resolve({ ok: false, reason: String(er) }));
        child.on('close', () => {
          try { if (win) win.webContents.send('prepare-progress', 'finalize'); } catch (e) {}
          if (fs.existsSync(outFa)) resolve({ ok: true, input: prepared, output: mods, game: found.game, hasLapin: true });
          else resolve({ ok: false, reason: 'merge' });
        });
      } else {
        try { if (win) win.webContents.send('prepare-progress', 'finalize'); } catch (e) {}
        try { fs.copyFileSync(path.join(found.dir, found.fa), outFa); resolve({ ok: true, input: prepared, output: mods, game: found.game, hasLapin: false }); }
        catch (e) { resolve({ ok: false, reason: String(e) }); }
      }
    } catch (er) { resolve({ ok: false, reason: String(er) }); }
  });
});

// ---- IPC : infos moteur ----
ipcMain.handle('engine-info', async () => engineInfo());

// ---- IPC : version du moteur (lance l'exe avec --version) ----
function getEngineVersion() {
  return new Promise((resolve) => {
    try {
      const exe = enginePath();
      if (!fs.existsSync(exe)) { resolve(null); return; }
      const child = spawn(exe, ['--version'], { windowsHide: true });
      let out = '', done = false;
      const t = setTimeout(() => { if (!done) { done = true; try { child.kill(); } catch (e) {} resolve(null); } }, 2500);
      child.stdout.on('data', (d) => { out += d.toString(); });
      child.on('close', () => { if (done) return; done = true; clearTimeout(t); const m = out.match(/v[\w.\-]+/); resolve(m ? m[0] : null); });
      child.on('error', () => { if (done) return; done = true; clearTimeout(t); resolve(null); });
    } catch (e) { resolve(null); }
  });
}
ipcMain.handle('engine-version', async () => await getEngineVersion());

// ---- IPC : mise a jour (moteur .exe ET/OU interface index.html / main.js) ----
ipcMain.handle('update-files', async () => {
  const r = await dialog.showOpenDialog(win, {
    title: 'Choisir le(s) fichier(s) de mise a jour',
    properties: ['openFile', 'multiSelections'],
    filters: [{ name: 'Mise a jour', extensions: ['exe', 'html', 'js'] }]
  });
  if (r.canceled || !r.filePaths.length) return { ok: false };
  const done = [];
  let uiChanged = false;
  try {
    for (const f of r.filePaths) {
      const base = path.basename(f).toLowerCase();
      let dest = null;
      if (base.endsWith('.exe')) dest = enginePath();
      else if (base === 'index.html') { dest = path.join(liveDir(), 'index.html'); uiChanged = true; }
      else if (base === 'main.js') { dest = path.join(__dirname, 'main.js'); uiChanged = true; }
      else if (base === 'preload.js') { dest = path.join(__dirname, 'preload.js'); uiChanged = true; }
      if (!dest) continue;
      fs.copyFileSync(f, dest);
      done.push(path.basename(f));
    }
    return { ok: done.length > 0, done, uiChanged, info: engineInfo() };
  } catch (e) {
    return { ok: false, error: String(e) };
  }
});

// ---- IPC : lancer la randomisation ----
ipcMain.handle('randomize', async (e, cfg) => {
  // Fusion automatique pour Blasters (base + Lapin Lunaire) avant de randomiser
  let effInput = cfg.input;
  if (cfg.game === 'ywb' && effInput) { try { effInput = await ensureFused(effInput); } catch (e) {} }
  // Re-randomiser depuis une version deja randomisee (page Nouveautes) :
  //  - un dossier mods randomise ne contient que yw_a.fa (pas les fichiers de langue ywb_lg_*.fa, qui ont les noms)
  //  - l'entree et la sortie peuvent etre le meme dossier
  // On prepare un dossier temporaire : yw_a.fa de l'entree + fichiers de langue repris du dump de base.
  try {
    const sameInOut = effInput && cfg.outputFolder && path.resolve(effInput) === path.resolve(cfg.outputFolder);
    let hasLang = false; try { hasLang = fs.readdirSync(effInput).some(f => /_lg_.*\.fa$/i.test(f)); } catch (e) {}
    const needTemp = effInput && (sameInOut || (cfg.game === 'ywb' && !hasLang));
    if (needTemp) {
      const tmp = path.join(app.getPath('userData'), 'nouv_src');
      try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) {}
      fs.mkdirSync(tmp, { recursive: true });
      // 1) les .fa de l'entree (dont le yw_a.fa deja randomise)
      for (const f of fs.readdirSync(effInput)) { if (/\.fa$/i.test(f)) { try { fs.copyFileSync(path.join(effInput, f), path.join(tmp, f)); } catch (e) {} } }
      // 2) fichiers de langue manquants -> depuis le dump de base
      if (cfg.game === 'ywb' && !fs.readdirSync(tmp).some(f => /_lg_.*\.fa$/i.test(f))) {
        const appData = app.getPath('appData'); const emus = ['AzaharPlus', 'Azahar', 'citra-emu'];
        let title = ''; try { title = path.basename(path.dirname(effInput)); } catch (e) {}
        let langSrc = null;
        for (const em of emus) { const d = path.join(appData, em, 'dump', 'romfs', title); try { if (fs.existsSync(d) && fs.readdirSync(d).some(f => /_lg_.*\.fa$/i.test(f))) { langSrc = d; break; } } catch (e) {} }
        if (!langSrc) { for (const em of emus) { const root = path.join(appData, em, 'dump', 'romfs'); try { for (const sub of fs.readdirSync(root)) { const d = path.join(root, sub); if (fs.existsSync(path.join(d, 'yw_a.fa')) && fs.readdirSync(d).some(f => /_lg_.*\.fa$/i.test(f))) { langSrc = d; break; } } } catch (e) {} if (langSrc) break; } }
        if (langSrc) { for (const f of fs.readdirSync(langSrc)) { if (/_lg_.*\.fa$/i.test(f)) { try { fs.copyFileSync(path.join(langSrc, f), path.join(tmp, f)); } catch (e) {} } } }
      }
      effInput = tmp;
    }
  } catch (e) {}
  return new Promise((resolve) => {
    try {
      const input = effInput;
      if (!input || !cfg.outputFolder) { resolve({ ok: false, error: 'Dossiers manquants' }); return; }
      // Nom du fichier de sortie selon le jeu
      const NAMES = { yw1: 'yw1_a.fa', yw2: 'yw2_a.fa', yw3: 'yw_a.fa', ywb: 'yw_a.fa', ywb2: 'yw_a.fa' };
      const fname = NAMES[cfg.game] || 'yw_a.fa';
      const output = path.join(cfg.outputFolder, fname);
      try { fs.mkdirSync(cfg.outputFolder, { recursive: true }); } catch (e) {}
      // Supprime un ancien fichier pour eviter un faux succes si la randomisation echoue
      try { if (fs.existsSync(output)) fs.unlinkSync(output); } catch (e) {}

      // Ecrit le fichier de config key=value
      const lines = [];
      // Valeurs brutes : soit un mode (unchanged/random/swap), soit 1/0 pour les cases
      for (const k in cfg.options) lines.push(k + '=' + cfg.options[k]);
      lines.push('input=' + input);
      lines.push('output=' + output);
      lines.push('game=' + (cfg.game || 'ywb'));
      lines.push('lang=' + (cfg.lang || 'fr'));
      if (cfg.wildLevel != null) lines.push('wildLevel=' + cfg.wildLevel);
      if (cfg.staticLevel != null) lines.push('staticLevel=' + cfg.staticLevel);
      if (cfg.bossBaseStat != null) lines.push('bossBaseStat=' + cfg.bossBaseStat);

      const cfgPath = path.join(app.getPath('userData'), 'ykw_run.cfg');
      fs.writeFileSync(cfgPath, lines.join('\r\n'), 'utf8');

      const exe = ensureEngine();
      if (!fs.existsSync(exe)) { resolve({ ok: false, error: 'Moteur introuvable' }); return; }

      const child = spawn(exe, ['--headless', cfgPath], { windowsHide: true });
      let errTxt = '';
      const onData = (buf) => {
        const s = buf.toString();
        s.split(/\r?\n/).forEach((line) => {
          line = line.trim();
          if (!line) return;
          if (line.startsWith('STEP:')) win.webContents.send('progress', line.slice(5));
          else if (line.startsWith('ERROR:')) { errTxt = line.slice(6); }
        });
      };
      child.stdout.on('data', onData);
      child.stderr.on('data', onData);
      child.on('error', (er) => resolve({ ok: false, error: String(er) }));
      child.on('close', (code) => {
        // Vrai succes = fichier present ET de taille realiste (pas un en-tete vide de ~92 octets)
        let okFile = false, sz = 0;
        try { if (fs.existsSync(output)) { sz = fs.statSync(output).size; okFile = sz > 1000000; } } catch (e) {}
        if (okFile) resolve({ ok: true, output, size: sz });
        else if (sz > 0 && sz <= 1000000) resolve({ ok: false, error: 'Le jeu n\'a pas pu etre charge : verifie que le "Dossier du jeu" contient bien ' + fname + '. ' + (errTxt || '') });
        else resolve({ ok: false, error: errTxt || ('Le moteur s\'est arrete (code ' + code + ')') });
      });
    } catch (er) {
      resolve({ ok: false, error: String(er) });
    }
  });
});

// ---- IPC : donnees du Wiki (lance l'exe --export, lit le JSON) ----
ipcMain.handle('wiki-data', async (e, cfg) => {
  return new Promise((resolve) => {
    try {
      if (!cfg || !cfg.input) { resolve({ ok: false, error: 'Choisis d\'abord le Dossier du jeu.' }); return; }
      const outJson = path.join(app.getPath('userData'), 'wiki.json');
      try { if (fs.existsSync(outJson)) fs.unlinkSync(outJson); } catch (e2) {}
      const lines = ['input=' + cfg.input, 'game=' + (cfg.game || 'ywb'), 'lang=' + (cfg.lang || 'fr'), 'out=' + outJson];
      const cfgPath = path.join(app.getPath('userData'), 'ykw_export.cfg');
      fs.writeFileSync(cfgPath, lines.join('\r\n'), 'utf8');
      const exe = ensureEngine();
      if (!fs.existsSync(exe)) { resolve({ ok: false, error: 'Moteur introuvable' }); return; }
      const child = spawn(exe, ['--export', cfgPath], { windowsHide: true });
      let err = '';
      const onErr = (d) => { const s = d.toString(); const m = s.match(/ERROR:(.*)/); if (m) err = m[1].trim(); };
      child.stdout.on('data', onErr);
      child.stderr.on('data', onErr);
      child.on('error', (er) => resolve({ ok: false, error: String(er) }));
      child.on('close', () => {
        try {
          const txt = fs.readFileSync(outJson, 'utf8');
          const data = JSON.parse(txt);
          // copie aussi dans le dossier mods (pour debug/partage)
          try { if (cfg.outputFolder) fs.copyFileSync(outJson, path.join(cfg.outputFolder, 'ykw_wiki.json')); } catch (e3) {}
          resolve({ ok: true, data });
        } catch (e4) { resolve({ ok: false, error: err || ('Lecture impossible : ' + e4) }); }
      });
    } catch (er) { resolve({ ok: false, error: String(er) }); }
  });
});

// ---- IPC : ouvrir un dossier dans l'explorateur ----
ipcMain.handle('open-path', async (e, p) => { try { shell.showItemInFolder(p); } catch (er) {} });
