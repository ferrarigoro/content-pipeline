const puppeteer = require('puppeteer-extra');
const StealthPlugin = require('puppeteer-extra-plugin-stealth');

// Activamos el plugin de evasión
puppeteer.use(StealthPlugin());

const DEFAULT_PROTOCOL_TIMEOUT_MS = 60000;

/**
 * Inicializa y retorna una instancia de navegador lista para usar.
 * Desde Puppeteer v22+, `headless: true` ejecuta el nuevo modo headless oficial de Chrome.
 */
async function launchBrowser() {
  return await puppeteer.launch({
    headless: true,
    protocolTimeout: DEFAULT_PROTOCOL_TIMEOUT_MS,
    args: [
      '--no-sandbox', // Obligatorio para entornos CI/CD como GitHub Actions
      '--disable-setuid-sandbox',
      '--disable-blink-features=AutomationControlled',
      '--disable-dev-shm-usage', // Evita cuelgues por falta de memoria compartida en contenedores
    ],
    defaultViewport: {
      width: 1280,
      height: 720,
      isMobile: false,
    },
  });
}

module.exports = { launchBrowser, DEFAULT_PROTOCOL_TIMEOUT_MS };
