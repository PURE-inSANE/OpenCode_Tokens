# opencode-token-usage

[English](README.md) · [Deutsch](README.de.md) · [Français](README.fr.md)

Rapport de tokens, de temps et de coûts pour la session OpenCode active – sous forme
de panneau HTML natif dans OpenCode Desktop ou de boîte de dialogue dans le client
terminal. Tout s'exécute localement : aucun prompt n'est envoyé et aucun tour de
modèle n'est créé.

## Fonctionnalités

- **Panneau Desktop** – `/tokens` ouvre `Token-Verbrauch` avec tableaux HTML, en-têtes gras, chiffres alignés à droite et bouton d'actualisation.
- **Panneaux de comparaison** – `/tokens neu` (ou `new`) ouvre un panneau horodaté
  supplémentaire ; chaque panneau charge son propre rapport, ce qui permet de comparer
  deux états côte à côte.
- **Dialogue TUI** – `/tokens` ouvre une grande boîte de dialogue centrée avec
  sortie Markdown. `tokens 5` règle les lignes par tableau (1–10), `tokens ?`
  affiche l'aide ; un argument invalide n'affiche que l'aide et n'atteint jamais
  le modèle. Les rapports longs défilent avec `↑`/`↓` ou `j`/`k` (une ligne),
  `Espace`/`b` (une page) et `Début`/`Fin` ou `g`/`G` (début/fin) ; `Esc` la
  ferme. `PgUp`/`PgDn` ne sont pas utilisés, car l'hôte TUI les intercepte et
  ferme la boîte de dialogue. `/usage` n'est volontairement pas enregistré, car ce
  nom appartient à la commande intégrée d'OpenCode. Sans dialogue JSX,
  `dialog.alert` est utilisé.
- **Aucune commande texte** – le rapport passe uniquement par le panneau Desktop
  et la RPC `TokenUsage.report`. `/tokens-text` et `/usage-text` ne sont pas
  enregistrés, car ils créeraient des messages de session synthétiques.
- **SQLite d'abord** – le rapport vient en lecture seule de la base locale d'OpenCode ; l'API client et le script Python ne sont que des replis.
- **Filtre de modèle** – le panneau propose une liste (`All models` plus les modèles présents dans la session) ; `tokens model:<id>` filtre le TUI sur un modèle (`id` ou `providerID/id`, exact, insensible à la casse).
- **Sous-sessions** – case à cocher dans le panneau (activée par défaut) ou `tokens sub` dans le TUI : inclut toutes les sessions rattachées via `parent_id`.
- **Allemand/Anglais** – libellés, nombres et dates suivent la locale choisie.

![Token usage panel](docs/screenshots/OpenCode_Token-usage_Panel_DE.png)

*Panneau desktop (`/tokens`) avec les métriques par réponse, par tour et de session.*
![Token usage panel in the terminal](docs/screenshots/OpenCode_Token-usage_TUI-Panel_DE.png)

*Client terminal (`/tokens`) avec rapport défilant.*

## Prérequis

- OpenCode Desktop 2.4+ pour le panneau et les commandes GUI, ou le client terminal
  pour le dialogue TUI. La partie serveur fonctionne dans les deux.
- Un backend SQLite fourni par l'environnement d'exécution : `bun:sqlite` sous Bun,
  sinon `node:sqlite` (Node >= 22).
- La base locale dans `~/.local/share/opencode/opencode.db` (Windows :
  `C:\Users\vous\.local\share\opencode\opencode.db`), ouverte en lecture seule.
- **Python n'est pas nécessaire.** Python 3 et le `bin/token_usage.py` fourni dans le
  répertoire du plugin ne sont que le dernier repli.

## Installation

Le plugin est un répertoire de paquet, par exemple :

```text
C:\OpenCode\Public_Projects\OpenCode_Token-usage
```

Pour des options, enregistrez-le explicitement dans `opencode.jsonc` ; les entrées
peuvent être des objets avec `options` :

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": [
    {
      "package": "C:\\OpenCode\\Public_Projects\\OpenCode_Token-usage",
      "options": { "answers": 3 }
    }
  ]
}
```

Les chemins Windows utilisent des doubles barres obliques inverses ; les chemins
relatifs sont résolus depuis la configuration. Les mêmes options s'appliquent au
serveur et à la GUI. Le repli Python se trouve dans le projet sous
`bin/token_usage.py` et est résolu relativement au répertoire du plugin ;
`TOKEN_USAGE_SCRIPT` le remplace.

### Installation depuis GitHub

Le paquet npm n'est pas encore publié. Clonez plutôt le dépôt dans un dossier
quelconque :

```bash
git clone https://github.com/PURE-inSANE/OpenCode_Tokens.git
cd OpenCode_Tokens
npm install
npm run build
```

Référencez ensuite ce dossier dans `opencode.jsonc` :

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": [
    {
      "package": "file:///C:/OpenCode/Public_Projects/OpenCode_Token-usage",
      "options": { "answers": 3 }
    }
  ]
}
```

Le chemin doit être absolu et pointer vers le dossier du plugin ; le dossier doit
contenir le bundle GUI compilé `dist/gui-experimental.cjs` (créé par `npm run build`).

Pour le client terminal uniquement, les plugins TUI vont dans `cli.json` :

```json
{
  "$schema": "https://opencode.ai/v2/cli.json",
  "plugins": ["C:\\OpenCode\\Public_Projects\\OpenCode_Token-usage"]
}
```

Redémarrez OpenCode après une modification de configuration ; les configurations surveillées sont rechargées automatiquement.

## Utilisation

| Commande | Effet |
| --- | --- |
| `/tokens` | Ouvre ou actualise le rapport principal |
| `/tokens neu` / `/tokens new` | Panneau supplémentaire horodaté (Desktop) |
| `/tokens 1` à `/tokens 10` | Lignes par tableau (panneau Desktop et dialogue TUI) |
| `/tokens model:<id>` | Uniquement ce modèle (`id` ou `providerID/id`, exact) ; valeur vide = tous |
| `/tokens sub` | Active/désactive les sous-sessions (combinable avec un nombre et un modèle) |
| `/tokens ?` / `/tokens help` | Aide, sans panneau, sans RPC et sans tour de modèle (Desktop et TUI) |

L'entrée de la palette est **Token-Verbrauch anzeigen** (groupe `Token`). La
commande TUI n'enregistre que `/tokens` : `/usage` est réservé par OpenCode
lui-même, il n'y a donc pas d'alias court. Dans le client terminal, la session
vient de `OPENCODE_SESSION_ID`, sinon la ligne la plus récente de `session_v2` est
utilisée ; les panneaux GUI utilisent la session active.

Le rapport passe exclusivement par le panneau Desktop et la RPC
`TokenUsage.report`. Aucune commande texte synthétique n'est enregistrée.

## Options et environnement

Options dans l'entrée du plugin `opencode.jsonc` :

| Option | Défaut | Signification |
| --- | --- | --- |
| `answers` | `3` | Lignes dans `Last answers` et `Last turns` ; limité à 1–10 |
| `locale` | `de` | Langue et format des nombres (`de`/`en`) ; la GUI utilise la partie langue de `navigator.language` si absent |

Variables d'environnement :

| Variable | Défaut | Signification |
| --- | --- | --- |
| `OPENCODE_DB` | `~/.local/share/opencode/opencode.db` | Chemin de la base SQLite (TUI et partie serveur) |
| `TOKEN_USAGE_LOCALE` | `de` | Langue/format du rapport Python |
| `TOKEN_USAGE_ANSWERS` | `3` | Lignes pour `Last answers`/`Last turns` (1–10), chemin Python |
| `TOKEN_USAGE_MODEL` | non défini | Filtre de modèle du rapport Python (exact, `id` ou `providerID/id`) |
| `TOKEN_USAGE_CHILDREN` | `0` | `1` inclut les sous-sessions dans le rapport Python |
| `TOKEN_USAGE_PRICE` | non défini | Prix JSON en USD par 1M tokens pour `≈ Cost`, chemin Python uniquement |

Ordre de priorité : entrée RPC, puis options du plugin, puis environnement. Le repli Python accepte aussi `TOKEN_USAGE_PYTHON` et `TOKEN_USAGE_SCRIPT`.

```powershell
$env:OPENCODE_DB = "D:\opencode\opencode.db"
$env:TOKEN_USAGE_LOCALE = "en"
$env:TOKEN_USAGE_PRICE = '{"input":0.27,"output":1.1,"cacheRead":0.07,"cacheWrite":0.27}'
```

## Structure du rapport

Le rapport commence par `Session: titre (id)`, `As of: date heure` et
`Model: <filtre ou all>`. Si les sous-sessions sont incluses, la ligne
`Sessions: <n> (incl. sub-sessions)` suit ; si le filtre ne trouve aucun message
assistant, `No data for model <x>` s'ajoute et les tableaux restent vides. Il
n'existe qu'en allemand et en anglais ; les noms de colonnes ci-dessous sont ceux
de la locale anglaise.

### Last answers

Du plus récent au plus ancien, limité à `answers` lignes. Tous les messages assistant
bornés de la fenêtre de session sont listés, y compris le message encore en cours
(sans `completed`) et les étapes sans output (tool-only).

| Colonne | Signification |
| --- | --- |
| `Time` | Début de la réponse (`HH:MM:SS`) |
| `Duration` | Fin moins début |
| `to 1st token` | Début jusqu'au premier token streamé, `-` si inconnu |
| `Input`, `Cache-Read`, `Reasoning`, `Output` | Nombre de tokens du message |
| `tok/s` | Output / (fin − premier token) en secondes, une décimale ; `-` sous 200 ms de génération ou si le premier token/la fin est inconnu |
| `CR%` | Cache-Read / (Input + Cache-Read), une décimale |
| `Cache-Write` | Colonne supplémentaire uniquement si une valeur affichée est supérieure à 0 |

Sous le tableau, `max · ...` affiche la réponse la plus longue de **toute la session**, pas seulement les lignes affichées.

### Last turns

Un tour commence avec un message utilisateur et se termine avec la dernière réponse
assistant avant le message utilisateur suivant. Le tableau affiche les `answers`
derniers tours avec les mêmes colonnes de tokens, additionnées sur tous les
messages assistant du tour ; le tour en cours avec le message encore en streaming
est inclus. S'y ajoutent :

- `≈ Cost` – estimation en USD avec quatre décimales (`≈ 0.0760`) à partir des tokens du tour et du prix du modèle ; `-` si le modèle ou ses prix sont inconnus ou si un filtre de modèle est actif. Avec des sous-sessions, le prix du modèle parent s'applique.
- `tok/s` – output de tous les messages assistant du tour / durée du tour (à partir de 200 ms), une décimale ; `-` sous 200 ms ou si l'output est 0.
- `max · ...` – de nouveau le tour le plus long de toute la session ; la ligne reprend les mêmes colonnes, `tok/s` inclus.

### Session

`Duration`, `Compute`, `Idle`, `Compute share`, `Answers`, `Avg answer`, puis les totaux de tokens
dans un tableau avec colonne de libellé : la ligne `Total` (`Input`, `Cache-Read`, `Reasoning`,
`Output`, `CR%`, `Cost`) et la ligne `tok/s` avec les mêmes colonnes. `Cost` est le coût exact de la
session parente en USD issu de l'enregistrement de session, pas l'estimation – un filtre de modèle
actif le supprime (`-`), car il ne correspond pas au sous-ensemble filtré. La ligne `tok/s` affiche des
débits calculés sur les totaux : `Input`/`Cache-Read` = Σ tokens / Σ (`to 1st token` − début),
`Reasoning`/`Output` = Σ tokens / Σ (fin − premier token) ; `-` sans base temporelle ou sous 200 ms
de base temporelle. Les valeurs dès 100 s'affichent sans décimale, les plus petites avec une
(`4,949`, `46.7`) ; `CR%` et `Cost` restent vides sur cette ligne. `Compute` est l'union de toutes
les plages de réponses (plafonnée au temps réel), `Idle = wall - compute`, et `Compute share` vaut au
plus 100 %. `Answers` compte toutes les plages de réponse bornées de la fenêtre de session
(étapes tool-only et réponse en cours incluses) et `Avg answer` divise la durée cumulée de
toutes les plages de réponse bornées par ce nombre ; `Compute` et `Idle` utilisent ces
mêmes plages bornées.

Les totaux de tokens proviennent des messages assistant inclus (et éventuellement filtrés). Avec
les sous-sessions, chaque plage est bornée à la fenêtre de sa propre session
(`time_created`..`time_idle|time_updated`) ; `Duration` est la fenêtre de la session parente et
`Compute` la somme des unions par session. Les sessions enfants peuvent tourner en parallèle :
`Compute` est donc une borne supérieure du temps d'attente du parent (`Idle` reste au moins 0).

Trois notes de bas de page closent le rapport, une par ligne : `tok/s` (temps de préremplissage
contre temps de génération), `CR%` (Cache-Read / (Input + Cache-Read)) et `≈ Cost` (estimation à
partir des tokens × prix du modèle en USD par 1M, `-` sans prix). La note de coût n'apparaît que si
au moins une ligne de tour affiche un coût.

## Sources de données et ordre

La partie serveur renvoie le premier rapport non vide :

1. **SQLite directement** (`src/report-db.ts`) – `bun:sqlite` si disponible, sinon
   `node:sqlite` (Node >= 22). Le backend est détecté une fois par processus et mis en
   cache ; la base est ouverte en lecture seule et fermée dans `finally`.
2. **API client** (`src/report.ts`) – `session.get` pour les totaux de session et
   `session.context` pour les messages. `/context` ne renvoie que le contexte actif
   (« tous les messages depuis la dernière compaction »). Après une compaction, les
   anciennes réponses manquent : `Answers` et `Compute` peuvent donc être plus petits
   que dans le rapport SQLite ou Python ; les totaux de `session.get` restent inchangés.
3. **Python** (`bin/token_usage.py` dans le répertoire du plugin) - dernier repli avec un timeout
   de 15 s et une sortie UTF-8. Ce n'est que si les trois chemins échouent que la
   réponse contient une indication de source.

La partie TUI lit SQLite directement (`buildDbReport`) ; le panneau GUI utilise le même ordre via `TokenUsage.report`.

## Développement

```bash
npm install
npm run build
```

`npm run build` produit `dist/gui-experimental.cjs`. Reconstruire après chaque modification de `src/gui.tsx` ; Desktop charge le nouveau fichier ensuite. Vérification de types (deux commandes, GUI et TUI ayant des runtimes JSX différents) :

```bash
npx tsc --noEmit --skipLibCheck --allowImportingTsExtensions --module esnext --moduleResolution bundler --target es2022 --jsx preserve --jsxImportSource solid-js --types node index.ts src/gui.tsx src/rpc.ts src/render.ts src/report.ts src/report-db.ts
npx tsc --noEmit --skipLibCheck --allowImportingTsExtensions --module esnext --moduleResolution bundler --target es2022 --jsx preserve --jsxImportSource @opentui/solid --types node tui.tsx
```

`npm test` lance la suite de parité `test/parity.mjs` : de vraies sessions sont
rendues via le moteur TypeScript (`src/report-db.ts`) et via le fallback Python
(`bin/token_usage.py` dans le projet) avec un environnement identique, puis
la sortie Markdown est comparée pour les deux locales (`de`, `en`),
`TOKEN_USAGE_ANSWERS` 1 et 3, ainsi que par session avec sous-sessions
(`TOKEN_USAGE_CHILDREN=1`) et un filtre de modèle (`TOKEN_USAGE_MODEL`). Les
écarts sont affichés sous forme de diff et font échouer la commande (code de
sortie 1) ; les cas `children` d'une arborescence encore active sont marqués `SKIP`.

Prérequis : Node >= 22.6 (type stripping). Python est optionnel - si `python` ou
le script manque, les comparaisons sont marquées `SKIP` au lieu d'échouer. Les
sessions proviennent de `test/parity.sessions.json`, de `PARITY_SESSIONS`
(séparés par des virgules) ou des deux sessions mises à jour le plus récemment
avec au moins cinq messages assistant. La base est lue via `OPENCODE_DB` ou
`~/.local/share/opencode/opencode.db` ; `PARITY_PYTHON` / `PARITY_PYTHON_SCRIPT`
remplacent l'interpréteur ou le chemin du script.

## Publication

```bash
npm pack
npm publish
```

Le paquet exporte `.` (entrée serveur `index.ts`), `./tui` (`tui.tsx`), `./rpc`
(`src/rpc.ts`) et `./gui-experimental` (`dist/gui-experimental.cjs`).
`@opencode/plugin`, `@opentui/core`, `@opentui/solid` et `solid-js` sont des
peer-dependencies fournies par OpenCode. Exécuter `npm run build` avant le pack pour
inclure le bundle GUI. Version actuelle : `0.2.0` ; l'épingler via
`opencode-token-usage@0.2.0` ou suivre une plage. Après publication, le nom du paquet
suffit :

```jsonc
{ "plugins": ["opencode-token-usage"] }
```

## Intégration continue

`.github/workflows/ci.yml` est destiné à GitHub Actions : à chaque push et pull
request, l'installation se fait avec `npm ci` sous Node 22 et 24, puis suivent le
typecheck TypeScript, `npm run build`, `npm pack --dry-run` et `npm test`. La suite
de parité s'ignore elle-même lorsque Python ou la base de sessions est absente.

Le dépôt canonique est le miroir Forgejo
`https://jacs-nas.synology.me:8443/OpenCode/opencode-token-usage` ; Forgejo ignore
le workflow tant qu'aucun runner n'y est disponible.

## Dépannage

- **Panneau ou aide vide** – utiliser Desktop 2.4+, vérifier la partie serveur, puis ouvrir **Settings → Extensions → Plugins** et recharger ou redémarrer Desktop. L'aide doit utiliser le cadre de dialogue de l'app ; les dialogues HTML bruts restent vides.
- **« Keine Session gefunden »** – `OPENCODE_SESSION_ID` n'est pas défini et la base ne
  contient encore aucune session. Ouvrir ou créer une session, ou passer l'ID. Le
  message indique le chemin.
- **Base absente** – vérifier `~/.local/share/opencode/opencode.db` ou définir
  `OPENCODE_DB`. Le rapport indique le chemin essayé.
- **Format des nombres ou des dates incorrect** – définir `locale` (`de`/`en`) ou
  `TOKEN_USAGE_LOCALE`. L'allemand utilise `1.234,5` et `DD.MM.YYYY`, l'anglais
  `1,234.5` et `MM/DD/YYYY`.
- **Coût à 0 ou `-`** – les modèles gratuits ont des tarifs nuls : `≈ Cost` reste `-` et le coût exact de session est `0.0000 USD`. Les modèles inconnus ou sans tarif affichent aussi `-`.
