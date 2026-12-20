<h1 align="center"><img src="docs/showcase/mark.svg" alt="" width="36" height="36"> Artoday</h1>

<p align="center">
  <strong>Convierte una foto o un clip de referencia en imágenes de producto y vídeos cortos.</strong><br>
  Un estudio de IA de código abierto con apps listas para usar, un lienzo infinito y un editor plano a plano.
</p>

<p align="center">
  <a href="https://github.com/eriodesign/artoday/actions/workflows/ci.yml"><img src="https://github.com/eriodesign/artoday/actions/workflows/ci.yml/badge.svg?branch=main" alt="CI en main"></a>
  <a href="https://github.com/eriodesign/artoday/releases/latest"><img src="https://img.shields.io/github/v/release/eriodesign/artoday?color=556b12" alt="Última versión"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-AGPL--3.0--or--later-202712" alt="AGPL-3.0-or-later"></a>
</p>

<p align="center"><a href="README.md">English</a> · <a href="README.zh-CN.md">简体中文</a> · <a href="README.ja.md">日本語</a> · <a href="README.ko.md">한국어</a> · <strong>Español</strong> · <a href="README.fr.md">Français</a> · <a href="README.de.md">Deutsch</a></p>

<p align="center">
  <a href="#inicio-rápido"><strong>Inicio rápido</strong></a> · <a href="INSTALL.md#ai-installation">Instalar con IA</a> · <a href="#dentro-del-estudio">Lienzo</a> · <a href="https://artoday.app">Estudio alojado</a>
</p>

<a href="docs/showcase/lune.mp4"><img src="docs/showcase/lune.gif" alt="Un plano de perfume de cinco segundos con luz cálida a la izquierda y una edición de estudio en azul frío a la derecha. Una gota cae al agua en ambos clips." width="100%"></a>

**Vídeo de referencia · LUNE 07** &nbsp; Original a la izquierda, edición con IA a la derecha. Fíjate en la onda del agua y el reflejo en la base del frasco.

[Original · 5 s](docs/showcase/lune-source.mp4) &nbsp; / &nbsp; [Comparativa con sonido · MP4](docs/showcase/lune.mp4) &nbsp; / &nbsp; [Plano extendido · 10 s](docs/showcase/lune-extended.mp4)

<details>
<summary>Prueba los dos prompts de vídeo</summary>

Usa el clip original en cada tarea y elige un modelo que admita la entrada de vídeo correspondiente.

**Editar la escena**

> Cambia el fondo a un estudio azul frío manteniendo el frasco de perfume y el movimiento de cámara.

**Extender el plano**

> Continúa el mismo plano sin cortes. La cámara se aleja lentamente y las ondas del agua se disipan.

Son resultados guardados. El resultado varía según el modelo; revisa etiquetas, movimiento y cortes antes de publicar.

</details>

| Boceto a render | Cambio de color de producto | Probador virtual |
| :---: | :---: | :---: |
| [![Dibujo de líneas y una lámpara de mesa naranja renderizada](frontend/public/market/sketch_render-example.webp)](frontend/public/market/sketch_render-example.webp) | [![El mismo bolso en azul y en naranja](frontend/public/market/product_recolor-cover.webp)](frontend/public/market/product_recolor-cover.webp) | [![Una chaqueta roja y una modelo llevándola puesta](frontend/public/market/outfit_series-cover.webp)](frontend/public/market/outfit_series-cover.webp) |

**Imágenes de referencia** · Cada par es un ejemplo integrado del Centro de Apps. Sube una foto propia y especifica el cambio, por ejemplo: «Mantén el ángulo y el cierre metálico. Cambia solo el cuero azul a naranja».

## Inicio rápido

**Pruébalo sin clave de modelo.** El modo demo ofrece imágenes de marcador, clips de ejemplo y respuestas simuladas para explorar el flujo de trabajo. Los ejemplos anteriores se generaron con modelos reales.

### Deja que un asistente de código lo instale

Copia esto en un asistente que pueda ejecutar comandos en tu equipo.

> Instala Artoday desde https://github.com/eriodesign/artoday siguiendo los pasos de AI installation en INSTALL.md. Conserva los datos existentes y mantén las credenciales en privado. Verifica /api/health y /login en modo demo. Devuélveme la URL local, la ruta del archivo de contraseñas y el comando para detenerlo. Omite modelos de pago.

### Instalador local

En macOS o Linux con Python 3.9+, el instalador usa herramientas nativas si están disponibles o un motor Docker en ejecución con Compose v2. La primera compilación requiere conexión a internet.

```bash
git clone https://github.com/eriodesign/artoday.git
cd artoday
./install.sh auto
```

1. Abre la URL de inicio de sesión impresa en la terminal. El instalador busca un puerto libre y muestra una lista con lo que está listo y lo que falta por configurar (como claves de modelos o funciones opcionales).
2. Consulta `ADMIN_EMAIL` y `ADMIN_PASSWORD` en `.artoday/.env` en tu máquina. Mantén este archivo en privado.
3. Abre el **Centro de Apps** o crea un lienzo. Para usar modelos reales, configura [SuanXi](https://suanxi.app) o [tus propias claves](docs/providers.md) en `.artoday/.env` y reinicia (`./install.sh stop && ./install.sh`). Las llamadas reales pueden generar cargos.

Usa `./install.sh status` para ver la URL y los elementos sin configurar, `./install.sh doctor` para revisar los requisitos, `./install.sh stop` para detener y `./install.sh` para reanudar. Consulta [instalación, copias de seguridad y actualizaciones](INSTALL.md).

<details>
<summary>Ejecutar de forma nativa sin Docker</summary>

Instala Go 1.24+, Node.js 22.13+ con npm, servidor y cliente MySQL 8, Redis 6+ (o Valkey), FFmpeg y ffprobe. Ejecuta `./install.sh doctor` y luego `./install.sh` para una instalación nativa nueva. El instalador inicia servicios de base de datos aislados en tu equipo.

</details>

### Docker Compose directo

Para una instalación nueva solo con Docker, usa Compose v2. Este método usa sus propios volúmenes de datos y no requiere Python en el host. Sigue usando el mismo método en una instancia ya existente.

```bash
git clone https://github.com/eriodesign/artoday.git
cd artoday
docker compose up -d --build --wait
docker compose logs backend
```

Guarda en privado la contraseña de la línea `first account`. Inicia sesión en [localhost:5173/login](http://localhost:5173/login) con `admin@localhost`. La cuenta inicial solo se crea cuando la base de datos está vacía.

<details>
<summary>Puertos, claves de modelos y seguridad de datos</summary>

- Si el puerto 5173 está ocupado, define `WEB_PORT=5174` en el archivo `.env` raíz y vuelve a arrancar. Usa `docker compose ps` para revisar el estado de los servicios.
- Antes de activar modelos reales, guarda la primera contraseña, copia `.env.example` a `.env` solo si no existe, sigue la [configuración de proveedores](docs/providers.md) y ejecuta `docker compose up -d --wait`. Comprueba también las variables exportadas en tu entorno.
- Usa `docker compose stop` y `docker compose start`. Conserva el nombre del proyecto Compose y `APP_KEY`. Haz copia de seguridad de la base de datos, el almacenamiento y las claves antes de actualizar. `docker compose down -v` elimina los volúmenes.

</details>

## Dentro del estudio

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/showcase/canvas-dark.png">
  <img src="docs/showcase/canvas-light.png" alt="Lienzo de Artoday mostrando un brief de producto, un nodo de generación de imagen y dos fotos guardadas de un perfume." width="100%">
</picture>

**Un brief, dos tomas.** Este lienzo local reúne resultados guardados a partir del mismo prompt. Compara el vidrio esmerilado de la izquierda con las sombras más nítidas de la derecha. [Abrir la primera foto a tamaño completo](docs/showcase/lune-07.webp).

<details>
<summary>Copiar el prompt de fotografía de producto</summary>

> Square premium commercial photograph. On pale cream travertine stands one frosted olive-green glass perfume bottle with a brushed brass cap. Centered white label, exact black typography on two lines: LUNE then 07. Exactly two fresh green pears sit to its right. Long diagonal late-afternoon sunlight, translucent glass caustics, crisp contact shadows, realistic imperfections. No other type, no watermark.

Para probar una edición con referencia, adjunta la [imagen guardada](docs/showcase/lune-07.webp) a un nodo de imagen y prueba: «Sustituye ambas peras por dos limones. Mantén el frasco, la etiqueta, el ángulo de cámara y las sombras».

</details>

- **Empieza con una app.** Sube un producto y elige una tarea como reemplazo de fondo, probador virtual o un lote de imágenes para ficha de producto. Las ejecuciones en el servidor continúan aunque cierres la pestaña.
- **Dirige el lienzo.** Menciona recursos con `@` en el chat. Inspecciona los nodos del agente, ramifica desde un resultado y vuelve a ejecutar solo el cambio que editaste. Guarda cualquier flujo como una app reutilizable.
- **Revisa el vídeo.** Compara el original y el resultado lado a lado, salta a cualquier plano y ajusta el corte en la línea de tiempo.
- **Trabaja en equipo.** Comparte un lienzo, revisa versiones anteriores y exporta a PNG, PSD, PPTX o DOCX. Conecta herramientas externas mediante la [API](docs/api.md) o [MCP](mcp/README.md).

<details>
<summary>Ver el Centro de Apps</summary>

![El Centro de Apps en una instalación local con flujos de vídeo e imagen](docs/showcase/apps.png)

</details>

## Desarrollo

Usa una copia nativa del repositorio con los requisitos anteriores. Espera a que terminen los trabajos activos y detén la vista previa antes de pasar al modo de desarrollo.

```bash
./install.sh dev
```

Vite recarga en caliente los cambios del frontend. Después de modificar código Go, reinicia con `./install.sh stop` y `./install.sh dev`. Consulta la [guía de contribución y pruebas](CONTRIBUTING.md) y el [registro de cambios](CHANGELOG.md).

| Componente | Implementación | Referencia |
| --- | --- | --- |
| [Estudio](frontend/) | React, TypeScript, Vite, React Flow | [Formato del lienzo](docs/canvas-schema.md) |
| [API y motor de flujos](backend/) | Go, MySQL, Redis, FFmpeg | [Pasarela de modelos](docs/gateway-protocol.md) |
| [Conector de lienzo](mcp/) | Node.js | [Guía de MCP](mcp/README.md) |

Reporta vulnerabilidades de forma [privada](SECURITY.md). Artoday se distribuye bajo licencia [AGPL-3.0-or-later](LICENSE). Consulta los [avisos de terceros](NOTICE).
