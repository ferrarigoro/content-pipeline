const { launchBrowser } = require('./config/puppeteer.config');
const { scrapeDailyText } = require('./scrapers/dailyTextScraper');
const {
  scrapeWeeklyMeetingLinks,
  scrapeWatchtowerData,
  scrapeMidweekData,
} = require('./scrapers/meetingsScraper');
const {
  resetSongsCache,
  getSongCatalogDrift,
  scrapeSongsMap,
  resolveOrderedSongs,
} = require('./scrapers/songsScraper');
const {
  scrapeMemorialDates,
  extractMemorialFromDailyText,
  buildMemorialMetadata,
} = require('./scrapers/memorialScraper');
const { scrapeWhatsNew } = require('./scrapers/whatsNewScraper');
const {
  resetImageCache,
  processMediaInBlocks,
  processMeetingItemsMedia,
} = require('./utils/mediaProcessor');
const { configureLightweightPage } = require('./utils/browserHelper');
const { getUtcDateWithOffset, getIsoWeekData } = require('./utils/dateUtils');
const { cleanOutputDir, computeContentHash, saveJson } = require('./utils/fileSystem');
const { compileQuizBank } = require('./services/quiz/compiler');

const DAILY_TEXT_START_OFFSET = -2;
const DAILY_TEXT_END_OFFSET = 14;
const DAILY_TEXT_CRITICAL_MAX_OFFSET = 3;

const MEETINGS_START_WEEK_OFFSET = -1;
const MEETINGS_END_WEEK_OFFSET = 4;

async function main() {
  console.log('Iniciando motor de extracción por lotes (Batch)...');

  const runStartTime = new Date();
  let browser = null;

  try {
    await cleanOutputDir();
    resetSongsCache();
    resetImageCache();

    browser = await launchBrowser();
    const page = await browser.newPage();
    await configureLightweightPage(page);

    const contentHashes = {};
    const fallbackMemorialDates = [];
    let fallbackMemorialSourceUrl = null;

    // ==========================================
    // 1. LOTE DE TEXTOS DIARIOS (Secuencial para respetar límites WAF)
    // ==========================================
    for (let i = DAILY_TEXT_START_OFFSET; i <= DAILY_TEXT_END_OFFSET; i++) {
      const { year, month, day, dateId } = getUtcDateWithOffset(i, runStartTime);
      const dUrl = `https://wol.jw.org/es/wol/h/r4/lp-s/${year}/${month}/${day}`;

      let dailyTextData;
      try {
        dailyTextData = await scrapeDailyText(page, dUrl);
      } catch (err) {
        if (i <= DAILY_TEXT_CRITICAL_MAX_OFFSET) {
          throw err;
        }
        console.warn(
          `⚠️ No se pudo extraer texto diario futuro (${dateId}, offset +${i}); se omite sin bloquear el despliegue: ${err.message}`
        );
        continue;
      }

      // Fallback secundario: detección de Conmemoración en el texto diario
      const detectedMemorial = extractMemorialFromDailyText({
        dateId,
        scrapedDate: dailyTextData.scrapedDate,
        scripture: dailyTextData.scripture,
        body: dailyTextData.body,
        additional: dailyTextData.additional,
      });

      if (detectedMemorial && !fallbackMemorialDates.some((d) => d.year === detectedMemorial.year)) {
        fallbackMemorialDates.push(detectedMemorial);
        if (!fallbackMemorialSourceUrl) {
          fallbackMemorialSourceUrl = dUrl;
        }
        console.log(`\nFecha de Conmemoración detectada en texto diario (fallback): ${detectedMemorial.isoDate}`);
      }

      const dailyTextFile = `daily_text_${dateId}.json`;
      const dailyTextModel = {
        dateId,
        dateHeading: dailyTextData.scrapedDate,
        scriptureDetails: dailyTextData.scripture,
        body: dailyTextData.body,
        additionalInfo: dailyTextData.additional || null,
      };
      await saveJson(dailyTextFile, dailyTextModel);
      contentHashes[dailyTextFile] = computeContentHash(dailyTextModel);
    }

    // ==========================================
    // 2. LOTE DE REUNIONES (1 semana pasada + actual + 4 semanas a futuro)
    // ==========================================
    for (let w = MEETINGS_START_WEEK_OFFSET; w <= MEETINGS_END_WEEK_OFFSET; w++) {
      const { isoYear, weekNumber, weekId } = getIsoWeekData(w, runStartTime);
      const meetingsUrl = `https://wol.jw.org/es/wol/meetings/r4/lp-s/${isoYear}/${weekNumber}`;
      console.log(`\nProcesando Semana ISO ${weekNumber} (${isoYear}) [weekId=${weekId}]...`);

      const weeklyLinks = await scrapeWeeklyMeetingLinks(page, meetingsUrl);

      const wtSongsRaw = [];
      const vymSongsRaw = [];
      let finalWtModel = null;
      let finalVymModel = null;

      // --- LA ATALAYA ---
      if (weeklyLinks.watchtower.hasArticle && weeklyLinks.watchtower.link) {
        const wtData = await scrapeWatchtowerData(page, weeklyLinks.watchtower.link);
        if (wtData.song1) wtSongsRaw.push(wtData.song1);
        if (wtData.song2) wtSongsRaw.push(wtData.song2);
        await processMediaInBlocks(page, wtData.contentBlocks);
        finalWtModel = {
          weekId,
          weekRange: wtData.weekRange || weeklyLinks.weekRange,
          hasArticle: true,
          articleLink: weeklyLinks.watchtower.link,
          title: wtData.title,
          themeScripture: wtData.themeScripture || null,
          theme: wtData.theme || null,
          source: wtData.source || null,
          articleContent: wtData.contentBlocks,
          reviewTitle: wtData.reviewTitle || null,
          reviewItems: wtData.reviewItems || null,
        };
      } else {
        finalWtModel = {
          weekId,
          weekRange: weeklyLinks.weekRange || `Semana ${weekNumber}`,
          hasArticle: false,
        };
      }

      // --- VIDA Y MINISTERIO ---
      if (weeklyLinks.midweek.hasMeeting && weeklyLinks.midweek.link) {
        const vymData = await scrapeMidweekData(page, weeklyLinks.midweek.link);
        if (Array.isArray(vymData.songs)) vymSongsRaw.push(...vymData.songs);
        await processMeetingItemsMedia(page, [
          ...vymData.treasures,
          ...vymData.ministry,
          ...vymData.life,
        ]);
        finalVymModel = {
          weekId,
          weekRange: vymData.weekRange || weeklyLinks.weekRange,
          meetingLink: weeklyLinks.midweek.link,
          bibleReading: vymData.bibleReading || null,
          hasMeeting: true,
          treasuresItems: vymData.treasures,
          ministryItems: vymData.ministry,
          lifeItems: vymData.life,
        };
      } else {
        finalVymModel = {
          weekId,
          weekRange: weeklyLinks.weekRange || `Semana ${weekNumber}`,
          hasMeeting: false,
        };
      }

      // --- CANCIONES (con caché en memoria y orden exacto por reunión) ---
      const songsMap = await scrapeSongsMap(page, [...wtSongsRaw, ...vymSongsRaw]);
      if (finalWtModel && finalWtModel.hasArticle) {
        finalWtModel.songs = resolveOrderedSongs(wtSongsRaw, songsMap);
      }
      if (finalVymModel && finalVymModel.hasMeeting) {
        finalVymModel.songs = resolveOrderedSongs(vymSongsRaw, songsMap);
      }

      if (finalWtModel) {
        const wtFile = `watchtower_${weekId}.json`;
        await saveJson(wtFile, finalWtModel);
        contentHashes[wtFile] = computeContentHash(finalWtModel);
      }
      if (finalVymModel) {
        const vymFile = `midweek_${weekId}.json`;
        await saveJson(vymFile, finalVymModel);
        contentHashes[vymFile] = computeContentHash(finalVymModel);
      }
    }

    const songDrift = getSongCatalogDrift();
    if (songDrift.length > 0) {
      const summary = songDrift
        .map((d) =>
          d.status === 'missing_in_catalog'
            ? `#${d.number} (nueva)`
            : `#${d.number} (${d.changedFields.join('/')})`
        )
        .join(', ');
      console.warn(
        `\n🔔 Se detectaron ${songDrift.length} canción(es) desactualizada(s) respecto a songs_catalog.json: ${summary}`
      );
      console.warn(
        '   Sugerencia: ejecutar `npm run sync:songs -- --out ../jwwatch-database/Songs/songs_catalog.json` para actualizar el respaldo.'
      );
    }

    // ==========================================
    // 3. FECHAS DE PRÓXIMAS CONMEMORACIONES (jw.org + fallback)
    // ==========================================
    let primaryMemorialDates = [];
    let primaryMemorialSourceUrl;
    try {
      console.log('\nExtrayendo fechas oficiales de próximas Conmemoraciones...');
      const memorialScrape = await scrapeMemorialDates(browser);
      primaryMemorialDates = memorialScrape.dates;
      primaryMemorialSourceUrl = memorialScrape.sourceUrl;
    } catch (memorialError) {
      console.warn(
        `⚠️ No se pudieron obtener las fechas de Conmemoración desde jw.org (se usará fallback si está disponible): ${memorialError.message}`
      );
    }

    const memorialMetadata = buildMemorialMetadata({
      primaryDates: primaryMemorialDates,
      fallbackDates: fallbackMemorialDates,
      sourceUrl: primaryMemorialSourceUrl,
      fallbackSourceUrl: fallbackMemorialSourceUrl,
      referenceDate: runStartTime,
    });

    // ==========================================
    // 4. LO NUEVO (VIDEOS Y ARTÍCULOS DE jw.org)
    // ==========================================
    try {
      console.log('\nExtrayendo sección "Lo nuevo" (videos y artículos) desde jw.org...');
      const whatsNewResult = await scrapeWhatsNew(browser);
      const whatsNewFile = 'whats_new.json';
      const whatsNewModel = {
        items: whatsNewResult.items,
      };
      await saveJson(whatsNewFile, whatsNewModel);
      contentHashes[whatsNewFile] = computeContentHash(whatsNewModel);
    } catch (whatsNewError) {
      console.warn(
        `⚠️ No se pudo extraer "Lo nuevo" desde jw.org; se omite sin bloquear el despliegue: ${whatsNewError.message}`
      );
    }

    // ==========================================
    // 5. EXPORTACIÓN DEL QUIZ Y METADATOS
    // ==========================================
    console.log('\nProcesando compilación del banco de preguntas (Quiz)...');
    const quizResult = await compileQuizBank();

    const sortedContentHashes = Object.fromEntries(
      Object.entries(contentHashes).sort(([a], [b]) => a.localeCompare(b, 'en'))
    );

    const systemMetadata = {
      memorialDateId: memorialMetadata.memorialDateId,
      memorial: memorialMetadata.memorial,
      contentHashes: sortedContentHashes,
    };
    if (!quizResult.skipped && quizResult.metadataSummary) {
      systemMetadata.quiz = quizResult.metadataSummary;
    }

    await saveJson('system_metadata.json', systemMetadata);
  } catch (error) {
    console.error('Error crítico durante la extracción:', error);
    process.exitCode = 1;
  } finally {
    if (browser) {
      await browser.close().catch((closeErr) => {
        console.warn('⚠️ Error cerrando navegador:', closeErr.message);
      });
    }
    if (process.exitCode) {
      console.error('Proceso de Lote (Batch) finalizado con errores. Se aborta el despliegue.');
    } else {
      console.log('Proceso de Lote (Batch) finalizado exitosamente.');
    }
  }
}

main();
