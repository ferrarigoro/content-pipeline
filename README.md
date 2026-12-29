# Content Pipeline

Herramienta de procesamiento automatizado de información web y compilación de datos estáticos desarrollada con **Node.js**.

Recopila contenido diario y semanal, extrae fechas oficiales de próximas Conmemoraciones, compila y valida el banco de preguntas del Quiz desde el repositorio privado `jwwatch-database`, y genera archivos JSON estáticos optimizados para su publicación en **GitHub Pages**.

## Características

- Extracción de textos diarios y reuniones semanales (*La Atalaya* y *Vida y Ministerio*) con cálculo ISO-8601 en UTC y reintentos ante fallos transitorios.
- Optimización de imágenes a WebP mediante **Sharp** con caché en memoria por corrida y concurrencia acotada.
- Extracción automática de las próximas fechas de Conmemoración desde `jw.org` con respaldo secundario desde el texto diario.
- Extracción de la sección **Lo nuevo** (videos vía Mediator API + artículos) desde `jw.org`, ordenada por fecha descendente y con soporte para actualización ligera a las +12 h en GitHub Actions (despliegue condicional solo si cambia el hash).
- Compilación, validación editorial/técnica y versionado del banco del Quiz (`/api/v1/quiz/`).
- Publicación de hashes determinísticos (`contentHashes` y hashes por paquete del Quiz) para sincronización incremental desde la aplicación móvil.
- Pruebas unitarias nativas (`node:test`) integradas en CI/CD.

## Tecnologías

- Node.js 24 LTS (compatible desde `>=22.12.0`)
- Puppeteer v25
- Sharp (libvips)
- GitHub Actions & GitHub Pages

## Estructura de salida (`output/`)

```text
output/
├── daily_text_YYYYMMDD.json
├── watchtower_YYYYMMDD.json
├── midweek_YYYYMMDD.json
├── whats_new.json                  # Videos y artículos recientes de "Lo nuevo" ordenados por fecha
├── system_metadata.json            # memorialDateId, memorial, contentHashes, quiz
└── api/
    └── v1/
        └── quiz/
            ├── manifest.json       # Categorías, paquetes publicados y hashes SHA-256
            └── packs/
                └── <pack_id>.json
```

## Ejecución local

Requisitos:
- Node.js 24 LTS (o `>=22.12.0`).
- Git.

Instalación de dependencias:

```bash
npm ci
```

Comandos disponibles:

```bash
# Ejecutar el pipeline completo (scraper + conmemoración + lo nuevo + compilación del Quiz)
npm start

# Actualizar únicamente whats_new.json sobre un output/ existente
npm run update:whats-new

# Ejecutar la suite de pruebas unitarias (100% offline)
npm test

# Compilar solo el Quiz usando una copia local de jwwatch-database
npm run build:quiz -- --quiz-dir ../jwwatch-database/Quiz

# Auditar todos los paquetes del Quiz incluyendo borradores (sin escribir archivos)
npm run validate:quiz -- --quiz-dir ../jwwatch-database/Quiz --include-unpublished

# Sincronizar/generar el catálogo de respaldo de canciones (letras + duraciones) en jwwatch-database
npm run sync:songs -- --out ../jwwatch-database/Songs/songs_catalog.json

# Actualizar solo canciones faltantes o solo duraciones en el catálogo existente
npm run sync:songs -- --out ../jwwatch-database/Songs/songs_catalog.json --only-missing
npm run sync:songs -- --out ../jwwatch-database/Songs/songs_catalog.json --durations-only
```

## Variables de entorno opcionales

| Variable | Descripción |
|---|---|
| `QUIZ_DATA_DIR` | Ruta alternativa a la carpeta `Quiz/` de `jwwatch-database` (por defecto `./private_data/Quiz`). |
| `SONGS_CATALOG_PATH` | Ruta alternativa al catálogo de respaldo `songs_catalog.json` (por defecto `./private_data/Songs/songs_catalog.json`). |
| `REQUIRE_QUIZ_DATA` | Si es `true`, falla si no existe `QUIZ_DATA_DIR` (activo por defecto cuando `CI=true`). |
| `MEMORIAL_DATES_URL` | Sobreescribe la URL HTTPS de `jw.org` para extraer fechas de próximas Conmemoraciones. |
| `WHATS_NEW_URL` | Sobreescribe la URL HTTPS de `jw.org` para extraer la sección "Lo nuevo". |
| `MALLOC_ARENA_MAX` | Recomendado en `2` en entornos Linux/glibc para reducir fragmentación de memoria con Sharp. |

## Licencia

ISC
