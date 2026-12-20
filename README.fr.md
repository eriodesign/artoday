<h1 align="center"><img src="docs/showcase/mark.svg" alt="" width="36" height="36"> Artoday</h1>

<p align="center">
  <strong>Transformez une photo ou un clip de référence en visuels produit et vidéos courtes.</strong><br>
  Un studio d’IA open source avec des apps prêtes à l’emploi, un canevas infini et un éditeur plan par plan.
</p>

<p align="center">
  <a href="https://github.com/eriodesign/artoday/actions/workflows/ci.yml"><img src="https://github.com/eriodesign/artoday/actions/workflows/ci.yml/badge.svg?branch=main" alt="CI sur main"></a>
  <a href="https://github.com/eriodesign/artoday/releases/latest"><img src="https://img.shields.io/github/v/release/eriodesign/artoday?color=556b12" alt="Dernière version"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-AGPL--3.0--or--later-202712" alt="AGPL-3.0-or-later"></a>
</p>

<p align="center"><a href="README.md">English</a> · <a href="README.zh-CN.md">简体中文</a> · <a href="README.ja.md">日本語</a> · <a href="README.ko.md">한국어</a> · <a href="README.es.md">Español</a> · <strong>Français</strong> · <a href="README.de.md">Deutsch</a></p>

<p align="center">
  <a href="#démarrage-rapide"><strong>Démarrage rapide</strong></a> · <a href="INSTALL.md#ai-installation">Installer avec l’IA</a> · <a href="#dans-le-studio">Canevas</a> · <a href="https://artoday.app">Studio hébergé</a>
</p>

<a href="docs/showcase/lune.mp4"><img src="docs/showcase/lune.gif" alt="Un plan de parfum de cinq secondes à lumière chaude à gauche et une retouche studio bleu froid à droite. Une goutte tombe dans l’eau dans les deux clips." width="100%"></a>

**Vidéo de référence · LUNE 07** &nbsp; Original à gauche, retouche IA à droite. Observez l’onde sur l’eau et le reflet à la base du flacon.

[Original · 5 s](docs/showcase/lune-source.mp4) &nbsp; / &nbsp; [Côte à côte avec son · MP4](docs/showcase/lune.mp4) &nbsp; / &nbsp; [Plan prolongé · 10 s](docs/showcase/lune-extended.mp4)

<details>
<summary>Essayer les deux prompts vidéo</summary>

Utilisez le clip original pour chaque tâche et choisissez un modèle prenant en charge l’entrée vidéo correspondante.

**Modifier la scène**

> Remplacez l’arrière-plan par un studio bleu froid tout en conservant le flacon de parfum et le mouvement de caméra.

**Prolonger le plan**

> Poursuivez le même plan sans raccord visible. La caméra recule lentement et les ondulations s’apaisent.

Il s’agit de générations enregistrées. Les résultats varient selon les modèles ; vérifiez les étiquettes, les mouvements et les coupes avant publication.

</details>

| Croquis vers rendu | Recoloration produit | Essayage virtuel |
| :---: | :---: | :---: |
| [![Dessin au trait et rendu d’une lampe de table orange](frontend/public/market/sketch_render-example.webp)](frontend/public/market/sketch_render-example.webp) | [![Le même sac à main en bleu et en orange](frontend/public/market/product_recolor-cover.webp)](frontend/public/market/product_recolor-cover.webp) | [![Une veste rouge et un mannequin qui la porte](frontend/public/market/outfit_series-cover.webp)](frontend/public/market/outfit_series-cover.webp) |

**Images de référence** · Chaque paire est un exemple intégré au Centre d’Apps. Essayez avec votre propre photo et précisez la modification, par exemple : « Conservez l’angle et le fermoir métallique. Passez uniquement le cuir bleu en orange. »

## Démarrage rapide

**Testez sans clé de modèle.** Le mode démo fournit des images factices, des clips d’exemple et des réponses simulées pour explorer le flux de travail. Les exemples ci-dessus utilisent de vrais modèles.

### Installer avec un assistant de code

Copiez ce texte dans un assistant capable d’exécuter des commandes sur votre ordinateur.

> Installe Artoday depuis https://github.com/eriodesign/artoday en suivant les étapes AI installation de INSTALL.md. Préserve les données existantes et garde les identifiants confidentiels. Vérifie /api/health et /login en mode démo. Retourne l’URL locale, le chemin du fichier de mot de passe et la commande d’arrêt. N’utilise pas de modèles payants.

### Installateur local

Sur macOS ou Linux avec Python 3.9+, l’installateur utilise les outils natifs lorsqu’ils sont disponibles, ou un moteur Docker actif avec Compose v2. La première compilation nécessite un accès internet.

```bash
git clone https://github.com/eriodesign/artoday.git
cd artoday
./install.sh auto
```

1. Ouvrez l’URL de connexion affichée dans le terminal. L’installateur choisit un port libre et affiche la liste de ce qui est prêt et de ce qui reste à configurer (clés de modèles ou fonctions optionnelles).
2. Consultez `ADMIN_EMAIL` et `ADMIN_PASSWORD` dans `.artoday/.env` sur votre machine. Gardez ce fichier confidentiel.
3. Ouvrez le **Centre d’Apps** ou créez un canevas. Pour utiliser de vrais modèles, configurez [SuanXi](https://suanxi.app) ou [vos propres clés](docs/providers.md) dans `.artoday/.env` puis redémarrez (`./install.sh stop && ./install.sh`). Les appels réels peuvent entraîner des frais.

Utilisez `./install.sh status` pour afficher l’URL et les éléments non configurés, `./install.sh doctor` pour vérifier les prérequis, `./install.sh stop` pour arrêter et `./install.sh` pour relancer. Voir [installation, sauvegardes et mises à jour](INSTALL.md).

<details>
<summary>Exécuter en natif sans Docker</summary>

Installez Go 1.24+, Node.js 22.13+ avec npm, serveur et client MySQL 8, Redis 6+ (ou Valkey), FFmpeg et ffprobe. Lancez `./install.sh doctor`, puis `./install.sh` pour une installation native neuve. L’installateur démarre des services de base de données isolés sur votre machine.

</details>

### Docker Compose direct

Pour une nouvelle installation uniquement avec Docker, utilisez Compose v2. Cette méthode gère ses propres volumes de données et ne nécessite pas Python sur l’hôte. Conservez toujours la même méthode pour une instance existante.

```bash
git clone https://github.com/eriodesign/artoday.git
cd artoday
docker compose up -d --build --wait
docker compose logs backend
```

Conservez en lieu sûr le mot de passe indiqué sur la ligne `first account`. Connectez-vous sur [localhost:5173/login](http://localhost:5173/login) avec `admin@localhost`. Le compte initial n’est créé que sur une base de données vide.

<details>
<summary>Ports, clés de modèles et sécurité des données</summary>

- Si le port 5173 est occupé, définissez `WEB_PORT=5174` dans le `.env` racine et relancez. Utilisez `docker compose ps` pour vérifier l’état des services.
- Pour activer de vrais modèles, sauvegardez d’abord le mot de passe initial, copiez `.env.example` vers `.env` uniquement s’il n’existe pas, suivez la [configuration des fournisseurs](docs/providers.md), puis lancez `docker compose up -d --wait`. Vérifiez aussi les variables d’environnement exportées.
- Utilisez `docker compose stop` et `docker compose start`. Conservez votre nom de projet Compose et `APP_KEY`. Sauvegardez la base de données, le stockage et les clés avant toute mise à jour. `docker compose down -v` supprime les volumes.

</details>

## Dans le studio

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/showcase/canvas-dark.png">
  <img src="docs/showcase/canvas-light.png" alt="Canevas Artoday affichant un brief produit, un nœud de génération d’image et deux photos de parfum enregistrées." width="100%">
</picture>

**Un brief, deux prises.** Ce canevas local rassemble des sorties enregistrées à partir du même prompt. Comparez le verre dépoli à gauche avec les ombres plus nettes à droite. [Ouvrir la première photo en taille réelle](docs/showcase/lune-07.webp).

<details>
<summary>Copier le prompt de photographie produit</summary>

> Square premium commercial photograph. On pale cream travertine stands one frosted olive-green glass perfume bottle with a brushed brass cap. Centered white label, exact black typography on two lines: LUNE then 07. Exactly two fresh green pears sit to its right. Long diagonal late-afternoon sunlight, translucent glass caustics, crisp contact shadows, realistic imperfections. No other type, no watermark.

Pour une retouche par référence, joignez l’[image enregistrée](docs/showcase/lune-07.webp) à un nœud image et essayez : « Remplacez les deux poires par deux citrons. Conservez le flacon, l’étiquette, l’angle de caméra et les ombres. »

</details>

- **Commencez par une app.** Importez un produit et choisissez une tâche comme le remplacement d’arrière-plan, l’essayage virtuel ou un lot de visuels fiche produit. Les tâches lancées sur le serveur se poursuivent même après la fermeture de l’onglet.
- **Dirigez le canevas.** Mentionnez vos médias avec `@` dans le chat. Inspectez les nœuds de l’agent, créez une branche à partir d’un résultat et ne relancez que l’étape modifiée. Enregistrez un workflow en tant qu’app réutilisable.
- **Vérifiez vos vidéos.** Comparez source et résultat côte à côte, sautez à un plan précis et affinez la coupe sur la timeline.
- **Travaillez en équipe.** Partagez un canevas, parcourez l’historique des versions et exportez en PNG, PSD, PPTX ou DOCX. Connectez des outils externes via l’[API](docs/api.md) ou [MCP](mcp/README.md).

<details>
<summary>Voir le Centre d’Apps</summary>

![Le Centre d’Apps sur une installation locale avec des workflows vidéo et image](docs/showcase/apps.png)

</details>

## Développement

Utilisez un dépôt natif disposant des prérequis ci-dessus. Attendez la fin des tâches en cours et arrêtez l’aperçu avant de basculer en mode développement.

```bash
./install.sh dev
```

Vite recharge à chaud les modifications du frontend. Après une modification Go, redémarrez avec `./install.sh stop` puis `./install.sh dev`. Voir [contribuer et tester](CONTRIBUTING.md) et le [journal des modifications](CHANGELOG.md).

| Composant | Implémentation | Référence |
| --- | --- | --- |
| [Studio](frontend/) | React, TypeScript, Vite, React Flow | [Format du canevas](docs/canvas-schema.md) |
| [API et moteur de workflow](backend/) | Go, MySQL, Redis, FFmpeg | [Passerelle de modèles](docs/gateway-protocol.md) |
| [Connecteur de canevas](mcp/) | Node.js | [Guide MCP](mcp/README.md) |

Signalez les vulnérabilités en [privé](SECURITY.md). Artoday est distribué sous licence [AGPL-3.0-or-later](LICENSE). Voir les [notices tierces](NOTICE).
