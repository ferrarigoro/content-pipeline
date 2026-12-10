# Content Pipeline

Herramienta de procesamiento automatizado de información web, desarrollada con **Node.js**.

El proyecto recopila información de fuentes web configuradas, procesa los datos obtenidos y genera archivos JSON estáticos para su posterior consulta e integración con otras aplicaciones.

## Características

- Recopilación automatizada de información.
- Procesamiento y optimización de recursos multimedia.
- Generación de archivos JSON.
- Actualización periódica mediante GitHub Actions.
- Publicación de los resultados mediante GitHub Pages.

## Tecnologías

- Node.js
- Puppeteer
- Sharp
- GitHub Actions
- GitHub Pages

## Ejecución local

Requisitos:
- Node.js 20 o superior.
- Git.

Instalación de dependencias:

```bash
npm install
```

Ejecución:

```bash
npm start
```

Los resultados generados estarán disponibles en el directorio `output/`.

## Licencia

ISC

---

La recopilación y redistribución de información debe realizarse respetando las condiciones de uso y los permisos correspondientes a cada fuente.
