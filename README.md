<div align="center">

<img src="icons/icon-192.png" width="96" height="96" alt="">

# Pamatai Hills — le plan

**Le plan interactif du lotissement Pamatai Hills, à Faaʻa (Tahiti).**
Trouver un lot ou une voie, s’y rendre, partager l’emplacement de sa maison.

[**Ouvrir le plan → pamatai-hills.github.io/map**](https://pamatai-hills.github.io/map/)

[![Deploy](https://github.com/pamatai-hills/map/actions/workflows/pages.yml/badge.svg)](https://github.com/pamatai-hills/map/actions/workflows/pages.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-0b7d74.svg)](LICENSE)

<img src="docs/mobile-lot.jpg" width="250" alt="Le lot 75A sur le plan, sur un téléphone">
<img src="docs/mobile-dark.jpg" width="250" alt="Les façons de s’y rendre, en mode sombre">

</div>

*English below.*

## Pourquoi

Les voies du lotissement n’ont pas de nom dans Google Maps, et les numéros de lot n’y figurent pas.
Expliquer à un livreur, un taxi, un plombier ou des invités où se trouve sa maison tient souvent du jeu de piste.
Ce plan règle ça : chaque lot a sa page, son lien et son portail, et on y va en un toucher.

## Ce qu’on peut faire

- **Chercher** un lot (`75a`, `lot 75 B`, `IV-12`, `15-1`), une voie (`voie e`, `impasse c 2`) ou un lieu (`superette`, `garderie`).
- **Partager sa maison** : chaque lot a son adresse, par exemple [`/map/lot/75A/`](https://pamatai-hills.github.io/map/lot/75A/),
  avec un aperçu qui montre le lot sur le plan dans WhatsApp, Messenger, SMS… ; QR code à imprimer ; Plus Code et coordonnées GPS du portail.
- **S’y rendre** : à pied sur le plan (avec le dénivelé : ça monte !), ou dans Google Maps, Plans (Apple) ou Waze, guidés jusqu’au portail.
- **« Ma maison »** : son lot à un toucher, retenu sur l’appareil (rien n’est envoyé nulle part).
- **Se situer** : position et orientation du téléphone sur le plan.
- **Trois fonds** : le plan, les lots en couleur, la vue satellite ; relief en 3D ; mode sombre ; français et anglais.
- **Rapide et hors ligne** : carte vectorielle WebGL, application installable (PWA) qui s’ouvre sans réseau.

<img src="docs/desktop.jpg" alt="Le plan sur un ordinateur, avec la liste des voies">

## Données

| Quoi | D’où | Conditions |
| --- | --- | --- |
| Lots (contours, numéros), noms des voies, lieux | Plan VRD du lotissement, recalé sur les routes OpenStreetMap ([`tools/lots-map`](tools/lots-map)) | Repères indicatifs, sans valeur cadastrale |
| Tracé des voies, fond de carte | [OpenStreetMap](https://www.openstreetmap.org/copyright) via [OpenFreeMap](https://openfreemap.org) | ODbL |
| Vue satellite | Esri World Imagery (Maxar, Earthstar Geographics) | Conditions Esri |
| Relief, altitude | Mapzen Terrain Tiles (AWS Open Data) | Voir les sources du jeu de données |
| Itinéraires à pied | OSRM sur [routing.openstreetmap.de](https://routing.openstreetmap.de) | ODbL |

Les données du plan sont aussi téléchargeables en GeoJSON depuis le menu « À propos » de l’application.

**Une erreur ?** Le bouton « Signaler une erreur » de chaque lot ouvre une [demande de correction](https://github.com/pamatai-hills/map/issues/new?template=correction.yml).

## Et Google Maps, OpenStreetMap ?

- **OpenStreetMap** accepte les noms de voies et les adresses relevés sur place par les habitants : c’est le meilleur moyen
  pour que les applications de navigation finissent par connaître le lotissement. Les contours de lots (cadastre) n’y ont pas leur place.
  Recopier le plan entier dans OSM demanderait l’accord de son auteur et de suivre les règles d’import d’OSM.
- **Google Maps** n’accepte pas d’import de données de particuliers : chacun peut proposer son adresse ou corriger un nom de voie
  (« Suggérer une modification »). Le Plus Code affiché pour chaque lot fonctionne déjà dans Google Maps.

## Développement

Site statique, sans étape de build pour le servir : HTML, CSS et modules JavaScript, [MapLibre GL JS](https://maplibre.org) fourni dans [`vendor/`](vendor).

```sh
npm install
npm run serve          # http://localhost:8080/map/ (comme GitHub Pages : pages des lots, 404)
npm test               # données, recherche, Plus Codes, traductions, pages des lots
```

| Commande | Rôle |
| --- | --- |
| `node tools/build-data.mjs [--refresh]` | `data/pamatai-hills.json` à partir du plan et des routes OSM (`--refresh` : interroge à nouveau Overpass) |
| `node tools/og-images.mjs` | Aperçus de partage (`og/`) et vignettes des fonds de carte, dessinés par l’application elle-même |
| `node tools/build-pages.mjs` | Le site publié dans `_site/` : l’application, une page par lot, `sitemap.xml` |
| `node tools/render-icons.mjs` | Icônes PNG à partir de `icons/*.svg` |
| `node tools/shot.mjs <chemin> <image>` | Capture d’écran de l’application locale |
| `py tools/lots-map/lots_map.py build\|tiles\|calibrate` | Recalage du plan PDF (non publié) et tuiles `data/plan/tiles` |

Chaque push sur `main` est testé puis publié sur GitHub Pages ([`.github/workflows/pages.yml`](.github/workflows/pages.yml)).

## Vie privée

Pas de compte, pas de cookie, pas de mesure d’audience. La position du téléphone reste sur le téléphone ; seul un itinéraire à pied
envoie le départ et l’arrivée au service d’itinéraires OSRM.

---

## English

**The interactive map of the Pamatai Hills neighbourhood in Faaʻa, Tahiti** — [pamatai-hills.github.io/map](https://pamatai-hills.github.io/map/).

The streets of the neighbourhood have no names in Google Maps and the lot numbers are nowhere to be found, so telling a courier,
a taxi or friends where you live is a treasure hunt. Here every lot has its own page and link (`/map/lot/75A/`) with a map preview,
a QR code, a Plus Code and the GPS position of its gate; walking directions on the plan (with the climb), or one tap to Google Maps,
Apple Maps or Waze; search for lots, streets and places; your own home one tap away (stored on your device only); three base maps,
3D terrain, dark mode, French and English; fast WebGL vector map, installable and working offline.

Built as a static site (MapLibre GL JS, OpenFreeMap / OpenStreetMap, Esri imagery, AWS terrain tiles, OSRM), deployed to GitHub Pages.
Code under the [MIT license](LICENSE); data under the terms listed above.

<sub>Maintained by [@mayerwin](https://github.com/mayerwin).</sub>
