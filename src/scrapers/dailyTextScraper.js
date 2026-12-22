const { gotoWithRetry } = require('../utils/browserHelper');

async function scrapeDailyText(page, url) {
  console.log(`Extrayendo texto diario de: ${url}`);

  await gotoWithRetry(page, url, { label: `texto diario (${url})` });

  // Mantenemos innerText para conservar saltos de párrafo (<p>, <br>) del User-Agent stylesheet
  const data = await page.evaluate(() => {
    const result = {
      scrapedDate: '',
      scripture: '',
      body: '',
      additional: '',
    };

    const getCleanInline = (el) =>
      el ? (el.innerText || el.textContent || '').replace(/[\s\u00A0]+/g, ' ').trim() : '';

    // 1. AISLAR EL CONTENEDOR CORRECTO
    const pathMatch = window.location.pathname.match(/\/(\d{4})\/(\d{1,2})\/(\d{1,2})\/?$/);
    let container = null;

    if (pathMatch) {
      const year = pathMatch[1];
      const month = pathMatch[2].padStart(2, '0');
      const day = pathMatch[3].padStart(2, '0');
      const dataDateStr = `${year}-${month}-${day}`;

      container = document.querySelector(`[data-date="${dataDateStr}"]`);
    }

    if (!container) {
      container =
        document.querySelector('.itemActive') ||
        document.querySelector('.carousel-item.active') ||
        document.querySelector('.tabContent.active') ||
        document;
    }

    // 2. EXTRAER DATOS
    const header = container.querySelector('header h2') || container.querySelector('h2');
    if (header) {
      result.scrapedDate = getCleanInline(header);
    }

    const themeEl = container.querySelector('.themeScrp');
    if (themeEl) {
      result.scripture = getCleanInline(themeEl);
    } else {
      const firstP = container.querySelector('.article p') || container.querySelector('p');
      if (firstP) result.scripture = getCleanInline(firstP);
    }

    const bodyContainer = container.querySelector('.bodyTxt');
    if (bodyContainer) {
      result.body = (bodyContainer.innerText || '').trim();
    } else {
      const bodyParagraphs = container.querySelectorAll('.pGroup p');
      const bodyArr = [];
      for (let i = 0; i < bodyParagraphs.length; i++) {
        if (!bodyParagraphs[i].classList.contains('themeScrp')) {
          const text = getCleanInline(bodyParagraphs[i]);
          if (text) bodyArr.push(text);
        }
      }
      result.body = bodyArr.join('\n\n');
    }

    return result;
  });

  if (!data.scripture && !data.body) {
    throw new Error(`Contenido vacío al extraer texto diario de ${url}`);
  }

  return data;
}

module.exports = { scrapeDailyText };
