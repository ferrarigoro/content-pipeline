const { gotoWithRetry } = require('../utils/browserHelper');

const MAX_PARAGRAPH_RANGE_SPAN = 50;
const MAX_PARAGRAPH_NUMBER = 200;

/**
 * Resuelve la descripción de una imagen para el campo `caption`, priorizando el texto
 * alternativo accesible (`alt`, leído por lectores de pantalla con detalles visuales ricos)
 * y usando el epígrafe (`<figcaption>`) como respaldo cuando `alt` está vacío o ausente.
 */
function resolveImageCaption(altText, figcaptionText) {
  const clean = (value) =>
    typeof value === 'string' ? value.replace(/[\s\u00A0]+/g, ' ').trim() : '';

  const alt = clean(altText);
  if (alt) return alt;

  const fig = clean(figcaptionText);
  if (fig) return fig;

  return null;
}

/**
 * Expande prefijos numéricos de preguntas de La Atalaya (ej. "1-3.", "4, 5.", "1–3, 5.")
 * con límites defensivos para evitar expansiones descontroladas ante texto anómalo.
 */
function expandQuestionParagraphs(text) {
  if (typeof text !== 'string' || !text.trim()) return [];

  const rawNumbersMatch = text.trim().match(/^(\d+(?:[\s\u00A0,\-\u2013\u2014]+\d+)*)\./);
  if (!rawNumbersMatch) return [];

  const numStr = rawNumbersMatch[1]
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/[^\d,\-]/g, '');

  const paragraphs = [];
  const seen = new Set();
  const parts = numStr.split(',');

  for (const part of parts) {
    if (!part) continue;

    if (part.includes('-')) {
      const bounds = part.split('-');
      if (bounds.length !== 2) continue;
      const start = parseInt(bounds[0], 10);
      const end = parseInt(bounds[1], 10);

      if (
        Number.isInteger(start) &&
        Number.isInteger(end) &&
        start >= 1 &&
        start <= end &&
        end <= MAX_PARAGRAPH_NUMBER &&
        end - start <= MAX_PARAGRAPH_RANGE_SPAN
      ) {
        for (let i = start; i <= end; i++) {
          if (!seen.has(i)) {
            seen.add(i);
            paragraphs.push(i);
          }
        }
      }
    } else {
      const n = parseInt(part, 10);
      if (Number.isInteger(n) && n >= 1 && n <= MAX_PARAGRAPH_NUMBER && !seen.has(n)) {
        seen.add(n);
        paragraphs.push(n);
      }
    }
  }

  return paragraphs;
}

/**
 * Extrae el texto restante de la primera línea de un ítem numerado de Vida y Ministerio
 * sin perder la duración "(N mins.)" cuando el título no lleva dos puntos.
 */
function stripMidweekTitleFromFirstLine(rawLine, cleanTitle) {
  let line = String(rawLine || '').replace(/^\d+\.\s*/, '').trim();
  const title = String(cleanTitle || '').trim();

  if (title && line.toLowerCase().startsWith(title.toLowerCase())) {
    line = line.slice(title.length).trim();
  } else {
    // Solo cortar por ":" si aparece antes de cualquier duración "(N min"
    const colonIdx = line.indexOf(':');
    const durationIdx = line.search(/\(\d+\s*min/i);
    if (colonIdx !== -1 && (durationIdx === -1 || colonIdx < durationIdx)) {
      line = line.slice(colonIdx + 1).trim();
    }
  }

  return line.replace(/^[:\-]\s*/, '').trim();
}

/**
 * Detecta si un enlace de Vida y Ministerio corresponde a un video, cubriendo tanto
 * enlaces explícitos ("video") como enlaces de JW Finder multimedia (lank=pub-mwbv_, pub-jwb, etc.).
 */
function isVideoLink(href, linkText = '') {
  if (!href || typeof href !== 'string') return false;
  const lowerHref = href.toLowerCase();
  const lowerText = String(linkText || '').toLowerCase();

  if (lowerHref.includes('video') || lowerText.includes('video')) {
    return true;
  }

  if (
    lowerHref.includes('jw.org/finder') &&
    /[?&]lank=(?:pub-mwbv|pub-jwb|pub-jwbcov|pub-jwbm|pub-osg|docid-)/i.test(lowerHref)
  ) {
    return true;
  }

  return false;
}

/**
 * Extrae los enlaces de La Atalaya y Vida y Ministerio en una ÚNICA navegación por semana.
 */
async function scrapeWeeklyMeetingLinks(page, url) {
  console.log(`Buscando enlaces de reuniones de la semana en: ${url}`);
  await gotoWithRetry(page, url, { label: `reuniones semana (${url})` });

  return await page.evaluate(() => {
    const cleanText = (el) =>
      el ? (el.innerText || el.textContent || '').replace(/[\s\u00A0]+/g, ' ').trim() : '';

    const result = {
      weekRange: '',
      watchtower: { link: '', hasArticle: false },
      midweek: { link: '', hasMeeting: false },
    };

    const headerStrong = document.querySelector('header strong');
    const h1 = document.querySelector('h1');

    if (headerStrong) {
      const fullDate = cleanText(headerStrong);
      result.weekRange = fullDate.replace(/[\s\u00A0]+de[\s\u00A0]+\d{4}/i, '').trim();
    } else if (h1) {
      result.weekRange = cleanText(h1);
    }

    function findFirstWolDocumentLinkAfter(headerEl) {
      let sibling = headerEl.nextElementSibling;
      while (sibling) {
        const tag = sibling.tagName.toUpperCase();
        if (tag === 'H2') break;
        if (tag === 'UL' || sibling.classList.contains('directory') || sibling.querySelector('a[href*="/wol/d/"]')) {
          const aTag = sibling.querySelector('a[href*="/wol/d/"]');
          if (aTag && aTag.href) {
            return aTag.href;
          }
        }
        sibling = sibling.nextElementSibling;
      }
      return '';
    }

    const headers = document.querySelectorAll('h2');
    for (let i = 0; i < headers.length; i++) {
      const headingText = cleanText(headers[i]).toLowerCase();

      if (!result.watchtower.hasArticle && headingText.includes('atalaya')) {
        const link = findFirstWolDocumentLinkAfter(headers[i]);
        if (link) {
          result.watchtower = { link, hasArticle: true };
        }
      } else if (!result.midweek.hasMeeting && headingText.includes('ministerio')) {
        const link = findFirstWolDocumentLinkAfter(headers[i]);
        if (link) {
          result.midweek = { link, hasMeeting: true };
        }
      }
    }

    return result;
  });
}

// Wrappers retrocompatibles por si algún caller externo los importa directamente
async function scrapeWatchtowerLink(page, url) {
  const weekly = await scrapeWeeklyMeetingLinks(page, url);
  return { weekRange: weekly.weekRange, ...weekly.watchtower };
}

async function scrapeMidweekLink(page, url) {
  const weekly = await scrapeWeeklyMeetingLinks(page, url);
  return { ...weekly.midweek };
}

async function scrapeWatchtowerData(page, url) {
  console.log(`Extrayendo artículo de La Atalaya: ${url}`);
  await gotoWithRetry(page, url, { label: `La Atalaya (${url})` });

  const rawData = await page.evaluate(() => {
    const getText = (el) => (el ? (el.innerText || el.textContent || '').trim() : '');
    const getCleanCaptionText = (el) => {
      if (!el) return '';
      const clone = el.cloneNode(true);
      const footnotes = clone.querySelectorAll('a.fn, sup.fn');
      for (let f = 0; f < footnotes.length; f++) {
        footnotes[f].remove();
      }
      return (clone.textContent || '').replace(/[\s\u00A0]+/g, ' ').trim();
    };
    const songPattern = /canci[oó]n\s+\d+/i;

    const articleContainer =
      document.querySelector('.article') || document.querySelector('.bodyTxt') || document.body;

    const title = getText(document.querySelector('article h1, .article h1, h1'));

    // --- Selectores semánticos PRIMARIOS (resistentes a cambios en #ttN) ---
    const allParagraphs = Array.from(articleContainer.querySelectorAll('p'));
    const songMatches = [];
    for (const p of allParagraphs) {
      const txt = getText(p);
      if (songPattern.test(txt) && txt.length <= 120) {
        songMatches.push(txt);
      }
    }

    let song1 = songMatches[0] || '';
    if (!song1) {
      const tt4Text = getText(document.getElementById('tt4'));
      if (songPattern.test(tt4Text)) song1 = tt4Text;
    }

    let song2 = songMatches.length > 1 ? songMatches[songMatches.length - 1] : '';
    if (!song2) {
      const tt37Text = getText(document.getElementById('tt37'));
      if (songPattern.test(tt37Text) && tt37Text !== song1) song2 = tt37Text;
    }

    const themeScrpEl =
      articleContainer.querySelector('.themeScrp') || document.getElementById('tt8');
    const themeScrp = getText(themeScrpEl);

    let theme = '';
    const themeCandidate =
      articleContainer.querySelector('.theme') ||
      allParagraphs.find((p) => /^tema\b/i.test(getText(p))) ||
      document.getElementById('tt10');
    if (themeCandidate) {
      theme = getText(themeCandidate).replace(/^tema\s*:?\s*/i, '').trim();
    }

    let weekRange = '';
    const strongs = document.querySelectorAll('header strong');
    for (let i = 0; i < strongs.length; i++) {
      const txt = getText(strongs[i]);
      if (/\d/.test(txt) && txt.toUpperCase().includes('DE')) {
        weekRange = txt.replace(/[\s\u00A0]+de[\s\u00A0]+\d{4}/i, '').trim();
        break;
      }
    }

    // --- Recuadro de repaso (lectura no destructiva: sin removeChild) ---
    const reviewItems = [];
    let reviewTitle = '';
    const teachBlock = document.querySelector('.blockTeach');

    if (teachBlock) {
      const heading = teachBlock.querySelector('h2, h3, h4');
      reviewTitle = heading ? getText(heading) : '¿Qué respondería?';

      let items = teachBlock.querySelectorAll('li');
      if (items.length === 0) items = teachBlock.querySelectorAll('p');

      let count = 0;
      for (let k = 0; k < items.length && count < 3; k++) {
        const txt = getText(items[k]);
        if (txt.length > 5 && txt !== reviewTitle && !songPattern.test(txt)) {
          reviewItems.push(txt.split(/\s*Respuesta/i)[0].trim());
          count++;
        }
      }
    }

    const blocks = [];
    const elements = articleContainer.querySelectorAll('h2, h3, figure, p.qu');

    for (let j = 0; j < elements.length; j++) {
      const el = elements[j];
      // Excluir elementos pertenecientes al recuadro de repaso sin mutar el DOM
      if (el.closest('.blockTeach') !== null) continue;

      const tag = el.tagName.toUpperCase();

      if (tag === 'H2' || tag === 'H3') {
        const text = getText(el);
        if (text.length > 0 && text !== title) {
          const isBox = el.closest('.boxSupplement') !== null;
          blocks.push({
            type: isBox ? 'boxTitle' : 'subtitle',
            content: text,
          });
        }
      } else if (tag === 'FIGURE') {
        const img = el.querySelector('img');
        if (img) {
          const src = img.src || img.getAttribute('data-img-uri') || '';
          const figcaption = el.querySelector('figcaption');
          const figcaptionText = figcaption ? getCleanCaptionText(figcaption) : '';
          const altText = img.getAttribute('alt') || '';

          if (src) {
            blocks.push({
              type: 'image',
              url: src,
              figcaption: figcaptionText,
              alt: altText,
            });
          }
        }
      } else if (tag === 'P' && el.classList.contains('qu')) {
        const text = getText(el);
        blocks.push({
          type: 'question',
          content: text,
        });
      }
    }

    return {
      title,
      weekRange,
      themeScripture: themeScrp,
      theme,
      song1,
      song2,
      source: '',
      contentBlocks: blocks,
      reviewTitle,
      reviewItems,
    };
  });

  // Expandir los números de párrafo y normalizar captions en Node con funciones puras y testeadas
  rawData.contentBlocks = rawData.contentBlocks.map((block) => {
    if (block.type === 'question') {
      return {
        type: 'question',
        paragraphs: expandQuestionParagraphs(block.content),
        content: block.content,
      };
    }
    if (block.type === 'image') {
      return {
        type: 'image',
        url: block.url,
        caption: resolveImageCaption(block.alt, block.figcaption),
      };
    }
    return block;
  });

  return rawData;
}

async function scrapeMidweekData(page, url) {
  console.log(`Extrayendo datos de Vida y Ministerio: ${url}`);
  await gotoWithRetry(page, url, { label: `Vida y Ministerio (${url})` });

  const rawData = await page.evaluate(() => {
    const getText = (el) =>
      el ? (el.innerText || el.textContent || '').replace(/[\s\u00A0]+/g, ' ').trim() : '';

    const getCleanCaptionText = (el) => {
      if (!el) return '';
      const clone = el.cloneNode(true);
      const footnotes = clone.querySelectorAll('a.fn, sup.fn');
      for (let f = 0; f < footnotes.length; f++) {
        footnotes[f].remove();
      }
      return (clone.textContent || '').replace(/[\s\u00A0]+/g, ' ').trim();
    };

    const getBlockTextWithoutFigures = (el) => {
      if (!el || el.tagName === 'FIGURE') return '';
      if (!el.querySelector('figure')) {
        return el.innerText || el.textContent || '';
      }
      const clone = el.cloneNode(true);
      const figures = clone.querySelectorAll('figure');
      for (let f = 0; f < figures.length; f++) {
        figures[f].remove();
      }
      return (clone.textContent || '').trim();
    };

    function extractMedia(element, obj, prepend) {
      if (!element) return;
      const links = element.querySelectorAll('a');
      for (let v = 0; v < links.length; v++) {
        const href = links[v].href;
        if (href) {
          const entry = { href, text: getText(links[v]) };
          if (prepend) obj.rawLinks.unshift(entry);
          else obj.rawLinks.push(entry);
        }
      }
      const imgs = element.querySelectorAll('img');
      for (let i = 0; i < imgs.length; i++) {
        const img = imgs[i];
        const src = img.src || img.getAttribute('data-img-uri');
        if (src) {
          const figure = img.closest('figure');
          const figcaptionEl = figure ? figure.querySelector('figcaption') : null;
          const entry = {
            type: 'image',
            url: src,
            figcaption: figcaptionEl ? getCleanCaptionText(figcaptionEl) : '',
            alt: img.getAttribute('alt') || '',
          };
          if (prepend) obj.images.unshift(entry);
          else obj.images.push(entry);
        }
      }
    }

    const result = { weekRange: '', bibleReading: '', songs: [], treasures: [], ministry: [], life: [] };
    let currentSection = 0;
    const allElements = document.querySelectorAll('h1, h2, h3, h4, strong, p.themeScrp');
    const processedNums = new Set();
    let passedH1 = false;

    for (let i = 0; i < allElements.length; i++) {
      const el = allElements[i];
      const txt = getText(el);
      if (!txt) continue;

      if (el.tagName === 'H1') {
        result.weekRange = txt;
        passedH1 = true;
        continue;
      }

      if (passedH1 && result.bibleReading === '' && result.songs.length === 0) {
        const lower = txt.toLowerCase();
        if (
          !lower.includes('canción') &&
          !lower.includes('cancion') &&
          !lower.includes('tesoros') &&
          !lower.includes('semana') &&
          txt !== result.weekRange &&
          txt.length > 3
        ) {
          result.bibleReading = txt;
          continue;
        }
      }

      if (el.tagName === 'H2') {
        const lower = txt.toLowerCase();
        if (lower.includes('maestros')) currentSection = 1;
        if (lower.includes('vida cristiana')) currentSection = 2;
        continue;
      }

      const songRegex = /canci[oó]n\s+\d+/i;
      if (songRegex.test(txt)) {
        let cleanSong = txt;
        if (txt.includes('|')) {
          const parts = txt.split('|');
          for (let p = 0; p < parts.length; p++) {
            if (songRegex.test(parts[p])) {
              cleanSong = parts[p].trim();
              break;
            }
          }
        } else {
          cleanSong = cleanSong.trim();
        }

        const songNumMatch = cleanSong.match(/\d+/);
        if (songNumMatch) cleanSong = songNumMatch[0];

        if (result.songs.length === 0 || result.songs[result.songs.length - 1] !== cleanSong) {
          result.songs.push(cleanSong);
        }
        continue;
      }

      const match = txt.match(/^(\d+)\.\s*(.*)/);
      if (match) {
        const num = parseInt(match[1], 10);
        const cleanTitle = match[2].trim();
        if (processedNums.has(num)) continue;
        processedNums.add(num);

        const container = el.tagName === 'STRONG' ? el.parentElement : el;
        if (!container) continue;

        const itemObj = {
          number: num,
          title: cleanTitle,
          rawBlocks: [],
          rawLinks: [],
          images: [],
        };

        if (num === 1) {
          let prev = container.previousElementSibling;
          while (prev && !['H1', 'H2', 'H3', 'H4'].includes(prev.tagName)) {
            const strongInPrev = prev.querySelector('strong');
            if (strongInPrev && getText(strongInPrev).match(/^\d+\./)) break;
            extractMedia(prev, itemObj, true);
            prev = prev.previousElementSibling;
          }
        }

        // Conservamos innerText para mantener los saltos de línea del User-Agent stylesheet
        const firstBlockText = getBlockTextWithoutFigures(container);
        if (firstBlockText) {
          itemObj.rawBlocks.push({
            text: firstBlockText,
            isFirst: true,
          });
        }
        extractMedia(container, itemObj, false);

        let sibling = container.nextElementSibling;
        while (sibling && !['H1', 'H2', 'H3', 'H4'].includes(sibling.tagName)) {
          const strongInSib = sibling.querySelector('strong');
          if (strongInSib && getText(strongInSib).match(/^\d+\./)) break;
          const sibLower = getText(sibling).toLowerCase();
          if (sibLower.includes('seamos mejores maestros') || sibLower.includes('nuestra vida cristiana')) break;
          const siblingText = getBlockTextWithoutFigures(sibling);
          if (siblingText) {
            itemObj.rawBlocks.push({
              text: siblingText,
              isFirst: false,
            });
          }
          extractMedia(sibling, itemObj, false);
          sibling = sibling.nextElementSibling;
        }

        if (currentSection === 0) result.treasures.push(itemObj);
        else if (currentSection === 1) result.ministry.push(itemObj);
        else if (currentSection === 2) result.life.push(itemObj);
      }
    }

    return result;
  });

  // Post-procesamiento puro en Node (testeable y consistente)
  const finalizeSection = (rawItems) =>
    rawItems.map((raw) => {
      const extraParts = [];

      for (const block of raw.rawBlocks) {
        const lines = String(block.text || '').split('\n');
        for (let l = 0; l < lines.length; l++) {
          let line = lines[l].trim().replace(/\s{2,}/g, ' ');
          if (!line) continue;

          if (block.isFirst && l === 0) {
            line = stripMidweekTitleFromFirstLine(line, raw.title);
          }

          line = line.replace(/\bRespuesta\b:?/gi, '').trim();
          if (!line) continue;
          if ((line.startsWith('¿') || line.endsWith('?')) && !line.startsWith('•')) {
            line = '• ' + line;
          }
          extraParts.push(line);
        }
      }

      const videos = [
        ...new Set(
          raw.rawLinks
            .filter((entry) => isVideoLink(entry.href, entry.text))
            .map((entry) => entry.href)
        ),
      ];

      const uniqueImages = [];
      const seenUrls = new Set();
      for (const img of raw.images) {
        if (img.url && !seenUrls.has(img.url)) {
          seenUrls.add(img.url);
          uniqueImages.push({
            type: 'image',
            url: img.url,
            caption: resolveImageCaption(img.alt, img.figcaption),
          });
        }
      }

      let extraInfo = extraParts.join('\n\n').trim();
      let duration = null;

      const timeMatch = extraInfo.match(/^\((\d+)\s*min(?:s)?\.?\)/i);
      if (timeMatch) {
        duration = timeMatch[1].trim();
        extraInfo = extraInfo
          .replace(timeMatch[0], '')
          .trim()
          .replace(/^[:\-]\s*/, '')
          .trim();
      }

      return {
        number: raw.number,
        title: raw.title,
        duration,
        extra: extraInfo,
        videos,
        images: uniqueImages,
      };
    });

  return {
    weekRange: rawData.weekRange,
    bibleReading: rawData.bibleReading,
    songs: rawData.songs,
    treasures: finalizeSection(rawData.treasures),
    ministry: finalizeSection(rawData.ministry),
    life: finalizeSection(rawData.life),
  };
}

module.exports = {
  resolveImageCaption,
  expandQuestionParagraphs,
  stripMidweekTitleFromFirstLine,
  isVideoLink,
  scrapeWeeklyMeetingLinks,
  scrapeWatchtowerLink,
  scrapeMidweekLink,
  scrapeWatchtowerData,
  scrapeMidweekData,
};
