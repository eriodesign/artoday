<h1 align="center"><img src="docs/showcase/mark.svg" alt="" width="36" height="36"> Artoday</h1>

<p align="center">
  <strong>Verwandle ein Referenzfoto oder einen Clip in Produktbilder und Kurzvideos.</strong><br>
  Ein Open-Source-KI-Studio mit fertigen Apps, unendlichem Canvas und Shot-für-Shot-Editor.
</p>

<p align="center">
  <a href="https://github.com/eriodesign/artoday/actions/workflows/ci.yml"><img src="https://github.com/eriodesign/artoday/actions/workflows/ci.yml/badge.svg?branch=main" alt="CI auf main"></a>
  <a href="https://github.com/eriodesign/artoday/releases/latest"><img src="https://img.shields.io/github/v/release/eriodesign/artoday?color=556b12" alt="Neueste Version"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-AGPL--3.0--or--later-202712" alt="AGPL-3.0-or-later"></a>
</p>

<p align="center"><a href="README.md">English</a> · <a href="README.zh-CN.md">简体中文</a> · <a href="README.ja.md">日本語</a> · <a href="README.ko.md">한국어</a> · <a href="README.es.md">Español</a> · <a href="README.fr.md">Français</a> · <strong>Deutsch</strong></p>

<p align="center">
  <a href="#schnellstart"><strong>Schnellstart</strong></a> · <a href="INSTALL.md#ai-installation">Mit KI installieren</a> · <a href="#einblick-ins-studio">Canvas</a> · <a href="https://artoday.app">Gehostetes Studio</a>
</p>

<a href="docs/showcase/lune.mp4"><img src="docs/showcase/lune.gif" alt="Ein fünfsekündiger Parfüm-Clip mit warmem Licht links und einer kühlen blauen Studio-Bearbeitung rechts. In beiden Clips trifft ein Tropfen auf das Wasser." width="100%"></a>

**Referenzvideo · LUNE 07** &nbsp; Links das Original, rechts die KI-Bearbeitung. Achte auf die Wasserwellen und die Spiegelung am Boden des Flakons.

[Original · 5 s](docs/showcase/lune-source.mp4) &nbsp; / &nbsp; [Direktvergleich mit Ton · MP4](docs/showcase/lune.mp4) &nbsp; / &nbsp; [Verlängerter Shot · 10 s](docs/showcase/lune-extended.mp4)

<details>
<summary>Die beiden Video-Prompts ausprobieren</summary>

Verwende für beide Aufgaben den Originalclip und wähle ein Modell, das die entsprechende Videoeingabe unterstützt.

**Szene bearbeiten**

> Ändere den Hintergrund in ein kühles blaues Studio und behalte dabei den Parfümflakon sowie die Kamerabewegung bei.

**Shot verlängern**

> Setze denselben Shot nahtlos fort. Die Kamera fährt langsam zurück und die Wellen auf dem Wasser legen sich.

Dies sind gespeicherte Generierungen. Ergebnisse variieren je nach Modell; prüfe Etiketten, Bewegung und Schnitte vor der Veröffentlichung.

</details>

| Skizze zu Render | Produkt umfärben | Virtuelle Anprobe |
| :---: | :---: | :---: |
| [![Strichzeichnung und gerenderte orangefarbene Tischlampe](frontend/public/market/sketch_render-example.webp)](frontend/public/market/sketch_render-example.webp) | [![Dieselbe Handtasche in Blau und Orange](frontend/public/market/product_recolor-cover.webp)](frontend/public/market/product_recolor-cover.webp) | [![Eine rote Jacke und ein Model, das sie trägt](frontend/public/market/outfit_series-cover.webp)](frontend/public/market/outfit_series-cover.webp) |

**Referenzbilder** · Jedes Paar ist ein integriertes Beispiel aus dem App Center. Probiere ein eigenes Foto aus und beschreibe die gewünschte Änderung, zum Beispiel: „Behalte Perspektive und Metallverschluss bei. Ändere nur das blaue Leder in Orange.“

## Schnellstart

**Auch ohne Modell-API-Key ausprobieren.** Im Demo-Modus stehen Platzhalterbilder, Beispielclips und simulierte Antworten bereit, um den Workflow kennenzulernen. Die Beispiele oben wurden mit echten Modellen erzeugt.

### Installation per Coding-Assistent

Kopiere diese Anweisung in einen Assistenten, der Terminalbefehle auf deinem Rechner ausführen kann.

> Installiere Artoday von https://github.com/eriodesign/artoday gemäß den AI installation-Schritten in INSTALL.md. Behalte bestehende Daten bei und gib keine Zugangsdaten aus. Prüfe /api/health und /login im Demo-Modus. Gib mir die lokale URL, den Pfad zur Passwortdatei und den Stopp-Befehl zurück. Überspringe kostenpflichtige Modelle.

### Lokaler Installer

Unter macOS oder Linux mit Python 3.9+ nutzt der Installer vorhandene native Werkzeuge oder eine laufende Docker-Engine mit Compose v2. Für den ersten Build ist eine Internetverbindung erforderlich.

```bash
git clone https://github.com/eriodesign/artoday.git
cd artoday
./install.sh auto
```

1. Öffne die im Terminal ausgegebene Login-URL. Der Installer sucht automatisch einen freien Port und zeigt eine Checkliste an, was einsatzbereit ist und was noch konfiguriert werden muss (z. B. Modell-Keys oder optionale Funktionen).
2. Lies `ADMIN_EMAIL` und `ADMIN_PASSWORD` aus `.artoday/.env` auf deinem Rechner. Halte diese Datei privat.
3. Öffne das **App Center** oder erstelle ein Canvas. Für echte Modelle konfiguriere [SuanXi](https://suanxi.app) oder [deine eigenen Keys](docs/providers.md) in `.artoday/.env` und starte neu (`./install.sh stop && ./install.sh`). Echte Aufrufe können Kosten verursachen.

Nutze `./install.sh status` für URL und offene Konfigurationen, `./install.sh doctor` zur Prüfung der Voraussetzungen, `./install.sh stop` zum Stoppen und `./install.sh` zum erneuten Starten. Siehe [Installation, Backups und Updates](INSTALL.md).

<details>
<summary>Nativ ohne Docker ausführen</summary>

Installiere Go 1.24+, Node.js 22.13+ mit npm, MySQL 8 Server und Client, Redis 6+ (oder Valkey), FFmpeg und ffprobe. Führe `./install.sh doctor` aus und starte danach `./install.sh` für eine frische native Installation. Der Installer startet isolierte Datenbankdienste auf deinem Rechner.

</details>

### Direkt mit Docker Compose

Für eine frische reine Docker-Installation nutze Compose v2. Diese Methode verwendet eigene Daten-Volumes und benötigt kein Python auf dem Host. Bleibe bei bestehenden Instanzen stets bei derselben Methode.

```bash
git clone https://github.com/eriodesign/artoday.git
cd artoday
docker compose up -d --build --wait
docker compose logs backend
```

Speichere das Passwort aus der Zeile `first account` privat ab. Melde dich unter [localhost:5173/login](http://localhost:5173/login) als `admin@localhost` an. Das Erstkonto wird nur bei leerer Datenbank angelegt.

<details>
<summary>Ports, Modell-Keys und Datensicherheit</summary>

- Falls Port 5173 belegt ist, setze `WEB_PORT=5174` in der Root-`.env` und starte erneut. Mit `docker compose ps` prüfst du den Zustand der Dienste.
- Sichere zuerst das initiale Passwort, bevor du echte Modelle aktivierst. Kopiere `.env.example` nur nach `.env`, falls noch keine existiert, folge der [Provider-Einrichtung](docs/providers.md) und führe `docker compose up -d --wait` aus. Prüfe auch exportierte Umgebungsvariablen.
- Nutze `docker compose stop` und `docker compose start`. Behalte deinen Compose-Projektnamen und `APP_KEY` bei. Sichere Datenbank, Speicher und Keys vor Updates. `docker compose down -v` löscht die Volumes.

</details>

## Einblick ins Studio

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/showcase/canvas-dark.png">
  <img src="docs/showcase/canvas-light.png" alt="Artoday-Canvas mit einem Produkt-Briefing, einem Bildgenerierungs-Node und zwei gespeicherten Parfümfotos." width="100%">
</picture>

**Ein Briefing, zwei Takes.** Dieses lokale Canvas bringt gespeicherte Ergebnisse desselben Prompts zusammen. Vergleiche das matte Glas links mit den schärferen Schatten rechts. [Erstes Foto in voller Größe öffnen](docs/showcase/lune-07.webp).

<details>
<summary>Produktfotografie-Prompt kopieren</summary>

> Square premium commercial photograph. On pale cream travertine stands one frosted olive-green glass perfume bottle with a brushed brass cap. Centered white label, exact black typography on two lines: LUNE then 07. Exactly two fresh green pears sit to its right. Long diagonal late-afternoon sunlight, translucent glass caustics, crisp contact shadows, realistic imperfections. No other type, no watermark.

Für eine Referenzbearbeitung hänge das [gespeicherte Standbild](docs/showcase/lune-07.webp) an einen Bild-Node an und probiere: „Ersetze beide Birnen durch zwei Zitronen. Behalte Flakon, Etikett, Kamerawinkel und Schatten bei.“

</details>

- **Mit einer App starten.** Lade ein Produkt hoch und wähle eine Aufgabe wie Hintergrundtausch, virtuelle Anprobe oder eine Serie von Shop-Bildern. Serverseitige Läufe laufen auch nach dem Schließen des Tabs weiter.
- **Das Canvas steuern.** Erwähne Assets im Chat mit `@`. Prüfe die Nodes des Agenten, verzweige ab einem Ergebnis und führe nur den geänderten Schritt neu aus. Speichere Workflows als wiederverwendbare App.
- **Videos prüfen.** Vergleiche Quelle und Ergebnis nebeneinander, springe direkt zu einem Shot und verfeinere den Schnitt in der Timeline.
- **Im Team arbeiten.** Teile ein Canvas, rufe frühere Versionen auf und exportiere nach PNG, PSD, PPTX oder DOCX. Binde externe Tools über die [API](docs/api.md) oder [MCP](mcp/README.md) an.

<details>
<summary>App Center ansehen</summary>

![Das App Center auf einer lokalen Installation mit Video- und Bild-Workflows](docs/showcase/apps.png)

</details>

## Entwicklung

Nutze einen nativen Checkout mit den oben genannten Voraussetzungen. Warte den Abschluss laufender Jobs ab und stoppe die Vorschau, bevor du in den Entwicklungsmodus wechselst.

```bash
./install.sh dev
```

Vite lädt Frontend-Änderungen per Hot Reload neu. Nach Go-Änderungen starte mit `./install.sh stop` und `./install.sh dev` neu. Siehe [Mitwirken und Tests](CONTRIBUTING.md) sowie das [Changelog](CHANGELOG.md).

| Komponente | Implementierung | Referenz |
| --- | --- | --- |
| [Studio](frontend/) | React, TypeScript, Vite, React Flow | [Canvas-Format](docs/canvas-schema.md) |
| [API und Workflow-Engine](backend/) | Go, MySQL, Redis, FFmpeg | [Modell-Gateway](docs/gateway-protocol.md) |
| [Canvas-Connector](mcp/) | Node.js | [MCP-Leitfaden](mcp/README.md) |

Melde Sicherheitslücken [vertraulich](SECURITY.md). Artoday steht unter der Lizenz [AGPL-3.0-or-later](LICENSE). Siehe [Drittanbieter-Hinweise](NOTICE).
