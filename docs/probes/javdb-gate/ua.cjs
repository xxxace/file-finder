const { app, BrowserWindow } = require('electron');
app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: false, webPreferences: { nodeIntegration: false } });
  await win.loadURL('about:blank');
  const d = await win.webContents.executeJavaScript(`(async function(){
    const u = navigator.userAgent;
    let brands = null, full = null;
    try { const h = await navigator.userAgentData.getHighEntropyValues(['brands','fullVersionList','platform','platformVersion']); brands = h.brands; full = h.fullVersionList; } catch(e) { brands = 'ERR'; }
    return { ua: u, brands, full, webdriver: navigator.webdriver, langs: navigator.languages.join(','), plugins: navigator.plugins.length, chromeObj: typeof window.chrome, hasProcess: typeof window.process };
  })()`);
  require('fs').writeFileSync(require('path').join(__dirname,'ua-facts.txt'), JSON.stringify(d,null,1),'utf8');
  setTimeout(()=>app.exit(0), 300);
});
