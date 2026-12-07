"""CEG range: the wholesaler's XML feed (Heureka format) -> one JSON for scripts/import-ceg.ts.

    python -X utf8 scripts/ceg-catalog.py            (downloads the feed when CEG_FEED_URL is set, else the cache)
    python -X utf8 scripts/ceg-catalog.py --dry-run  (no photo downloads and no ceg.json: prints the selection)

Inputs:
  CEG_FEED_URL                              in .env.local or the environment, never committed (optional: CEG
                                            sent the feed as a file so far)
  originals/ceg/FEED_B2B_ALL*.xml           cache of the feed; the newest file by name is used
  supabase/seed-data/ceg-config.json        markup, VAT rate, skipped names, weight guess
  supabase/seed-data/shop-assortment.json   the CEG brands the shop sells (only these are imported)
Output (git-ignored, rebuilt from the feed):
  supabase/seed-data/ceg.json               every product of an allowed brand that has a photo
  originals/ceg/img/*.webp                  photos, uploaded to the product-images bucket by scripts/import-ceg.ts

What the feed is (docs/05-sortiment-stroje.md, section "CEG"): every product twice (same ITEM_ID), PRICE_VAT is
the list price WITHOUT VAT, no stock, no parameters, no weights, and a category path that is only
"Najavo import | BRAND | subgroup". So the categories are mapped here by brand and subgroup (PLACES), with a
few name rules for mixed subgroups. Photos and texts belong to CEG and its suppliers.
"""

import concurrent.futures as cf
import html
import io
import json
import os
import re
import sys
import unicodedata
import urllib.request
import xml.etree.ElementTree as ET
from collections import Counter
from pathlib import Path

from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
CACHE = ROOT / "originals" / "ceg"
IMAGES = CACHE / "img"
OUT = ROOT / "supabase" / "seed-data" / "ceg.json"
CONFIG = json.loads((ROOT / "supabase" / "seed-data" / "ceg-config.json").read_text(encoding="utf-8"))
BRANDS = set(
    json.loads((ROOT / "supabase" / "seed-data" / "shop-assortment.json").read_text(encoding="utf-8"))["suppliers"][
        CONFIG["supplier_slug"]
    ]
)

UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/130 Safari/537.36"
IMAGE_PX = 1000


def fold(text: str) -> str:
    plain = unicodedata.normalize("NFKD", text).encode("ascii", "ignore").decode()
    return re.sub(r"[^a-z0-9]+", "-", plain.lower()).strip("-")


def env(name: str) -> str | None:
    if os.environ.get(name):
        return os.environ[name]
    file = ROOT / ".env.local"
    if file.exists():
        m = re.search(rf"^{name}=(.+)$", file.read_text(encoding="utf-8"), re.M)
        if m:
            return m.group(1).strip().strip('"')
    return None


def download(url: str, timeout: int = 120) -> bytes:
    req = urllib.request.Request(url, headers={"User-Agent": UA})
    return urllib.request.urlopen(req, timeout=timeout).read()


def feed_file() -> Path:
    CACHE.mkdir(parents=True, exist_ok=True)
    url = env("CEG_FEED_URL")
    if url:
        try:
            data = download(url, timeout=300)
            ET.fromstring(data)  # a half-written export must not replace a good cache
            (CACHE / "FEED_B2B_ALL.xml").write_bytes(data)
            print(f"downloaded FEED_B2B_ALL.xml: {len(data) // 1024} kB")
            return CACHE / "FEED_B2B_ALL.xml"
        except Exception as e:  # noqa: BLE001 - the cache is the fallback
            print(f"feed not downloaded ({e}), using the cache")
    files = sorted(CACHE.glob("FEED_B2B_ALL*.xml"), key=lambda f: f.stat().st_mtime)
    if not files:
        raise SystemExit(f"No feed: set CEG_FEED_URL or put FEED_B2B_ALL*.xml into {CACHE}")
    return files[-1]


# ───────────────────────────── text ─────────────────────────────

def unescape(text: str | None) -> str:
    """Feed text carries HTML entities written as text ("&Oslash;"), sometimes escaped twice."""
    return html.unescape(html.unescape(text or "")).replace("\xa0", " ").replace("\t", " ")


def tidy(line: str) -> str:
    return re.sub(r" {2,}", " ", line).strip()


KEY_VALUE = re.compile(r"^([^:\n]{2,40}):\s*(\S.*)$")
BULLET = re.compile(r"^(?:-{1,2}|[•·*])\s*")


def description(raw: str) -> tuple[str, list[dict]]:
    """HTML of the feed -> light markdown for the product page (paragraphs, "- " bullet lists) and the
    "Label: value" lines as specification rows."""
    text = unescape(raw)
    text = re.sub(r"<li[^>]*>", "\n- ", text, flags=re.I)
    text = re.sub(r"<br\s*/?>|</li>|</p>|</div>|</h\d>|</tr>|</?[uo]l[^>]*>", "\n", text, flags=re.I)
    text = re.sub(r"</t[dh]>", " ", text, flags=re.I)
    text = re.sub(r"<[^>]+>", "", text)
    specs, used, blocks, bullets = [], set(), [], []

    def flush() -> None:
        if bullets:
            blocks.append("\n".join(f"- {b}" for b in bullets))
            bullets.clear()

    for line in (tidy(ln) for ln in text.splitlines()):
        if not line or line == "-":
            continue
        pair = KEY_VALUE.match(BULLET.sub("", line))
        if pair and not line.endswith(":") and len(pair.group(2)) <= 80:
            key = fold(pair.group(1)).replace("-", "_")[:60]
            if key and key not in used:
                used.add(key)
                specs.append({"key": key, "label": pair.group(1).strip(), "value": pair.group(2).strip(), "unit": None, "is_filterable": False})
                continue
        if BULLET.match(line):
            bullets.append(BULLET.sub("", line))
        else:
            flush()
            blocks.append(line)
    flush()
    return "\n\n".join(blocks), specs


def short_description(text: str) -> str:
    first = re.sub(r"^- ", "", next((ln for ln in text.splitlines() if ln), ""))
    return first if len(first) <= 180 else first[:177].rsplit(" ", 1)[0] + "…"


# CEG writes names as "KLIEŠTE LISOVACIE REMS MINI-PRESS 22 V": the kind of product in capitals, then the brand
# and the model. Only the leading run of capital words that look Slovak is lowered ("Kliešte lisovacie REMS
# MINI-PRESS 22 V"). The run stops at the brand, at anything with a digit and at a word that looks like a model
# name ("SADA KLIEŠTÍ TWINGRIP" -> "Sada klieští TWINGRIP"), so models and sizes keep their spelling. A guess by
# spelling, not a dictionary: a few model words ending in a vowel get lowered too.
JOINERS = {"A", "NA", "DO", "PRE", "S", "SO", "Z", "ZO", "K", "KU", "PO", "ZA", "V", "VO", "O", "U", "OD", "BEZ", "PRI", "POD", "NAD"}
# Words of the leading run that are names, not Slovak words.
KEEP = {"REMS", "NTC", "CEDIMA", "MASTER", "RUBI", "KNIPEX", "GEDORE", "STANLEY", "LYRA", "GESIPA", "GEBOL", "BGS",
        "TRIUSO", "ATIKA", "BATTIPAV", "EIBENSTOCK", "HEDI", "MEDVEĎ", "MEDVED", "FATMAX", "VDE", "TORX", "SDS", "LED", "PVC",
        "DIA", "OOPP", "AKU", "HSS", "INOX", "COBRA", "ULTRA", "ORANGE", "ELITE", "EXTRA", "PRIME"}
DIACRITIC = re.compile(r"[ÁÄČĎÉÍĹĽŇÓÔŔŠŤÚÝŽ]")
ENDINGS = ("OV", "OM", "CH", "MI", "OK", "IK", "AK", "AC", "EC", "NY", "KY", "CI")


def looks_slovak(letters: str) -> bool:
    if letters in JOINERS or DIACRITIC.search(letters):
        return True
    return (len(letters) >= 5 and letters[-1] in "AEIOUY") or (len(letters) >= 4 and letters.endswith(ENDINGS))


def product_name(raw: str) -> str:
    words = tidy(unescape(raw).replace("\n", " ")).split(" ")
    out = []
    for i, word in enumerate(words):
        letters = re.sub(r"[^A-Za-zÀ-ž]", "", word)
        capitals = letters and letters == letters.upper() and not re.search(r"\d", word)
        if not capitals or word.strip(",.;:") in KEEP or (i > 0 and not looks_slovak(letters)):
            out.extend(words[i:])
            break
        out.append(word.lower())
    name = " ".join(out)
    return name[:1].upper() + name[1:]


# ───────────────────────────── categories ─────────────────────────────

GROUP = "rucne-naradie-a-dielna"
# Every category this import may put a product into: slug -> (name, parent slug). Categories that exist keep
# their name and place (scripts/import-ceg.ts adds only the missing ones), so the names here matter only for
# the new ones.
CATEGORIES: dict[str, tuple[str, str | None]] = {
    # machines (tree of catalog.json)
    "stolove-pily": ("Stolové a blokové píly", "rezacia-technika"),
    "diamantove-kotuce": ("Diamantové kotúče", "rezacia-technika"),
    "rezace-skar": ("Rezače škár", "rezacia-technika"),
    "drazkovacie-frezy": ("Drážkovacie frézy do muriva", "rezacia-technika"),
    "rezacky-dlazby": ("Rezačky dlažby", "rezacia-technika"),
    "diamantove-vrtanie": ("Diamantové vŕtanie", "rezacia-technika"),
    "jednosmerne-vibracne-dosky": ("Jednosmerné vibračné dosky", "vibracna-technika"),
    "reverzne-vibracne-dosky": ("Reverzné vibračné dosky", "vibracna-technika"),
    "vibracne-pechy": ("Vibračné pechy", "vibracna-technika"),
    "vibracne-valce": ("Vibračné valce", "vibracna-technika"),
    "betonarska-technika": ("Betonárska technika", "stavebne-stroje"),
    "ohrievace-a-odvlhcovace": ("Ohrievače, odvlhčovače a ventilácia", "stavebne-stroje"),
    "jednofazove-elektrocentraly": ("Jednofázové elektrocentrály", "elektrocentraly"),
    "trojfazove-elektrocentraly": ("Trojfázové elektrocentrály", "elektrocentraly"),
    "brusky-na-beton": ("Brúsky na betón", "brusky"),
    "lesticky": ("Leštičky", "brusky"),
    "miesadla": ("Miešadlá", "vrtacky-a-skrutkovace"),
    "vrtacky": ("Vŕtačky", "vrtacky-a-skrutkovace"),
    "vysavace": ("Vysávače", "elektricke-naradie"),
    "vysokotlakove-cistice": ("Vysokotlakové čističe", "zahradna-technika"),
    "ostatna-zahradna-technika": ("Ostatná záhradná technika", "zahradna-technika"),
    "prislusenstvo": ("Príslušenstvo", None),
    # hand tools and workshop (group created by the AG import)
    GROUP: ("Ručné náradie a dielňa", None),
    "rucne-naradie": ("Ručné náradie", GROUP),
    "rucne-naradie-klieste-hasaky": ("Kliešte, Hasáky", "rucne-naradie"),
    "klieste-cvikacie": ("Cvikacie a armovacie kliešte", "rucne-naradie-klieste-hasaky"),
    "klieste-kombinovane": ("Kombinované a multifunkčné kliešte", "rucne-naradie-klieste-hasaky"),
    "klieste-lisovacie": ("Lisovacie kliešte", "rucne-naradie-klieste-hasaky"),
    "klieste-poistne-kruzky": ("Kliešte na poistné krúžky", "rucne-naradie-klieste-hasaky"),
    "klieste-siko": ("Kliešte na vodné čerpadlá (siko) a hasáky", "rucne-naradie-klieste-hasaky"),
    "klieste-odizolovacie": ("Odizolovacie kliešte a nástroje", "rucne-naradie-klieste-hasaky"),
    "klieste-elektronika": ("Kliešte pre elektroniku a pinzety", "rucne-naradie-klieste-hasaky"),
    "klieste-uchopne": ("Úchopné a samosvorné kliešte", "rucne-naradie-klieste-hasaky"),
    "klieste-specialne": ("Špeciálne kliešte", "rucne-naradie-klieste-hasaky"),
    "rucne-naradie-kluce": ("Kľúče", "rucne-naradie"),
    "rucne-naradie-momentove-kluce": ("Momentové kľúče", "rucne-naradie"),
    "rucne-naradie-hlavice": ("Hlavice", "rucne-naradie"),
    "rucne-naradie-kladiva": ("Kladivá", "rucne-naradie"),
    "rucne-naradie-skrutkovace": ("Skrutkovače", "rucne-naradie"),
    "rucne-naradie-noziky-noze": ("Nožíky, Nože", "rucne-naradie"),
    "rucne-naradie-noznice": ("Nožnice", "rucne-naradie"),
    "rucne-naradie-zveraky-zvierky-stahovaky": ("Zveráky, Zvierky, Sťahováky", "rucne-naradie"),
    "rucne-naradie-izolovane-naradie": ("Izolované náradie VDE", "rucne-naradie"),
    "rucne-naradie-nitovanie": ("Nitovanie a sponkovanie", "rucne-naradie"),
    "rucne-naradie-meranie": ("Meradlá a vodováhy", "rucne-naradie"),
    "rucne-naradie-znackovanie": ("Značkovače a ceruzky", "rucne-naradie"),
    "rucne-naradie-sady-naradia": ("Sady ručného náradia", "rucne-naradie"),
    "instalaterske-naradie": ("Inštalatérske náradie", GROUP),
    "instalaterske-naradie-lisovanie-vyhrdlovanie": ("Lisovanie, Vyhrdlovanie", "instalaterske-naradie"),
    "instalaterske-naradie-delenie-odhrotovanie": ("Delenie, Odhrotovanie", "instalaterske-naradie"),
    "instalaterske-naradie-ohybanie-montaz": ("Ohýbanie, Montáž", "instalaterske-naradie"),
    "instalaterske-naradie-rezanie-zavitov": ("Rezanie závitov", "instalaterske-naradie"),
    "instalaterske-naradie-diamantove-vrtanie": ("Diamantové vŕtanie", "instalaterske-naradie"),
    "instalaterske-naradie-cistenie-inspekcia": ("Čistenie, Inšpekcia", "instalaterske-naradie"),
    "instalaterske-naradie-spajkovanie-zvaranie": ("Spájkovanie, zváranie a zmrazovanie trubiek", "instalaterske-naradie"),
    "rezne-naradie": ("Rezné náradie a brusivo", GROUP),
    "rezne-naradie-kotuce-diamantove": ("Kotúče diamantové", "rezne-naradie"),
    "rezne-naradie-vrtaky": ("Vrtáky", "rezne-naradie"),
    "stavebne-naradie": ("Stavebné náradie", GROUP),
    "stavebne-naradie-murarske-naradie": ("Murárske náradie", "stavebne-naradie"),
    "stavebne-naradie-potreby-pre-dlazdenie": ("Potreby pre dláždenie", "stavebne-naradie"),
    "stavebne-naradie-miesacky": ("Miešačky", "stavebne-naradie"),
    "dielenske-vybavenie": ("Dielenské vybavenie", GROUP),
    "dielenske-vybavenie-boxy-skrinky": ("Boxy, Skrinky", "dielenske-vybavenie"),
    "dielenske-vybavenie-autodielna": ("Autodielňa", "dielenske-vybavenie"),
    "dielenske-vybavenie-svietidla-kable-predlzovacie": ("Svietidlá, Káble predlžovacie", "dielenske-vybavenie"),
    "ochranne-pomocky": ("Ochranné pracovné pomôcky", GROUP),
    "ochranne-pomocky-rukavice": ("Pracovné rukavice", "ochranne-pomocky"),
}

# (folded brand, folded subgroup of CATEGORYTEXT or "") -> category slug
PLACES: dict[tuple[str, str], str] = {
    ("atika", ""): "prislusenstvo",
    ("battipav", ""): "stolove-pily",
    ("bgs", ""): "rucne-naradie-sady-naradia",
    ("cedima", "naradie-diamantove"): "diamantove-kotuce",
    ("cedima", "pily-stolove"): "stolove-pily",
    ("eibenstock", "brusenie-frezovanie-hladenie"): "brusky-na-beton",
    ("eibenstock", "diamantove-vrtanie"): "diamantove-vrtanie",
    ("eibenstock", "lestenie-kalandrovanie"): "lesticky",
    ("eibenstock", "miesanie"): "miesadla",
    ("eibenstock", "pilenie-rezanie"): "drazkovacie-frezy",
    ("eibenstock", "vysavace-vysavanie"): "vysavace",
    ("eibenstock", "vrtanie"): "vrtacky",
    ("gebol", "oopp"): "ochranne-pomocky",
    ("gebol", "rukavice-pracovne"): "ochranne-pomocky-rukavice",
    ("gebol", "rukavice-zahradne"): "ochranne-pomocky-rukavice",
    ("gebol", "ciapky"): "ochranne-pomocky",
    ("gedore-red", "1000-v"): "rucne-naradie-izolovane-naradie",
    ("gedore-red", "automotive"): "dielenske-vybavenie-autodielna",
    ("gedore-red", "hlavice-a-prislusenstvo"): "rucne-naradie-hlavice",
    ("gedore-red", "klieste"): "rucne-naradie-klieste-hasaky",
    ("gedore-red", "kluce"): "rucne-naradie-kluce",
    ("gedore-red", "kluce-momentove"): "rucne-naradie-momentove-kluce",
    ("gedore-red", "meranie-znacenie"): "rucne-naradie-meranie",
    ("gedore-red", "mobilne-vybavenie-dielne"): "dielenske-vybavenie-boxy-skrinky",
    ("gedore-red", "moduly-naradia"): "rucne-naradie-sady-naradia",
    ("gedore-red", "naradie-uderove"): "rucne-naradie-kladiva",
    ("gedore-red", "rezanie-pilenie-vrtanie"): "rucne-naradie-noziky-noze",
    ("gedore-red", "sady-naradia"): "rucne-naradie-sady-naradia",
    ("gedore-red", "skrutkovace-a-bity"): "rucne-naradie-skrutkovace",
    ("gedore", "hlavice-a-prislusenstvo"): "rucne-naradie-hlavice",
    ("gedore", "kladiva-naradie-uderove"): "rucne-naradie-kladiva",
    ("gedore", "klieste"): "rucne-naradie-klieste-hasaky",
    ("gedore", "kluce"): "rucne-naradie-kluce",
    ("gedore", "naradie-instalaterske-automobilove-specialne"): "dielenske-vybavenie-autodielna",
    ("gedore", "naradie-momentove"): "rucne-naradie-momentove-kluce",
    ("gedore", "skrutkovace-a-bity"): "rucne-naradie-skrutkovace",
    ("gedore", "stahovaky"): "rucne-naradie-zveraky-zvierky-stahovaky",
    ("gedore", "vde-izolovane-naradie"): "rucne-naradie-izolovane-naradie",
    ("gedore", "vybavenie-dielne"): "rucne-naradie-sady-naradia",
    ("gesipa", "matice-nitovacie"): "rucne-naradie-nitovanie",
    ("gesipa", "nity-trhacie"): "rucne-naradie-nitovanie",
    ("gesipa", "naradie-nitovacie-akumulatorove"): "rucne-naradie-nitovanie",
    ("gesipa", "naradie-nitovacie-pneumaticko-hydraulicke"): "rucne-naradie-nitovanie",
    ("gesipa", "naradie-nitovacie-rucne"): "rucne-naradie-nitovanie",
    ("hedi", "bubny-kablove"): "dielenske-vybavenie-svietidla-kable-predlzovacie",
    ("hedi", "kable-a-predlzovacky"): "dielenske-vybavenie-svietidla-kable-predlzovacie",
    ("hedi", "osvetlenie-pracovne"): "dielenske-vybavenie-svietidla-kable-predlzovacie",
    ("hedi", "prislusenstvo"): "dielenske-vybavenie-svietidla-kable-predlzovacie",
    ("knipex", "klieste-cvikacie"): "klieste-cvikacie",
    ("knipex", "klieste-cvikacie-a-armovacie"): "klieste-cvikacie",
    ("knipex", "klieste-kombinovane-a-multifunkcne"): "klieste-kombinovane",
    ("knipex", "klieste-lisovacie-a-prislusenstvo"): "klieste-lisovacie",
    ("knipex", "klieste-na-poistne-kruzky"): "klieste-poistne-kruzky",
    ("knipex", "klieste-na-vodne-cerpadla"): "klieste-siko",
    ("knipex", "klieste-odizolovacie-nastroje-pre-odstranovanie-oplastenia"): "klieste-odizolovacie",
    ("knipex", "klieste-pre-elektroniku-a-pinzety"): "klieste-elektronika",
    ("knipex", "klieste-pre-uchopenie-klieste-samosvorne"): "klieste-uchopne",
    ("knipex", "klieste-specialne-kluce-na-rozvodne-skrine"): "klieste-specialne",
    ("knipex", "noznice-na-kable-a-drotene-lana"): "rucne-naradie-noznice",
    ("knipex", "naradie-izolovane"): "rucne-naradie-izolovane-naradie",
    ("knipex", "naradie-so-zavesnym-okom"): "klieste-specialne",
    ("knipex", "sady-naradia-a-kufre-na-naradie"): "rucne-naradie-sady-naradia",
    ("lyra", "ceruzky-priemyselne"): "rucne-naradie-znackovanie",
    ("lyra", "voskovky-priemyselne"): "rucne-naradie-znackovanie",
    ("lyra", "znackovace-moderne"): "rucne-naradie-znackovanie",
    ("lyra", "znackovace-priemyselne"): "rucne-naradie-znackovanie",
    ("lyra", "znackovace-specialne-priemyselne"): "rucne-naradie-znackovanie",
    ("master", "chladenie"): "ohrievace-a-odvlhcovace",
    ("master", "kurenie"): "ohrievace-a-odvlhcovace",
    ("master", "prislusenstvo"): "ohrievace-a-odvlhcovace",
    ("master", "ventilacia"): "ohrievace-a-odvlhcovace",
    ("master", "vysusanie"): "ohrievace-a-odvlhcovace",
    ("medved", ""): "jednofazove-elektrocentraly",
    ("ntc", "dosky-vibracne-jednosmerne"): "jednosmerne-vibracne-dosky",
    ("ntc", "dosky-vibracne-reverzne"): "reverzne-vibracne-dosky",
    ("ntc", "elektrocentraly"): "jednofazove-elektrocentraly",
    ("ntc", "pechy-vibracne"): "vibracne-pechy",
    ("ntc", "prislusenstvo"): "prislusenstvo",
    ("ntc", "rezacky-spar"): "rezace-skar",
    ("ntc", "valce-vibracne"): "vibracne-valce",
    ("rems", "kontrola-trubiek-a-cistenie-trubiek"): "instalaterske-naradie-cistenie-inspekcia",
    ("rems", "lisovanie-radialne"): "instalaterske-naradie-lisovanie-vyhrdlovanie",
    ("rems", "montaz"): "instalaterske-naradie-ohybanie-montaz",
    ("rems", "odhrotovanie-zrazanie-hran"): "instalaterske-naradie-delenie-odhrotovanie",
    ("rems", "ohybanie"): "instalaterske-naradie-ohybanie-montaz",
    ("rems", "pajkovanie"): "instalaterske-naradie-spajkovanie-zvaranie",
    ("rems", "rezanie"): "instalaterske-naradie-delenie-odhrotovanie",
    ("rems", "rezanie-zavitov-vyroba-obvodovych-drazok"): "instalaterske-naradie-rezanie-zavitov",
    ("rems", "rozsirovanie-vyhrdlovanie"): "instalaterske-naradie-lisovanie-vyhrdlovanie",
    ("rems", "vysusanie-odvlhcovanie-vetranie"): "ohrievace-a-odvlhcovace",
    ("rems", "vrtanie-diamantove-jadrove"): "instalaterske-naradie-diamantove-vrtanie",
    ("rems", "zmrazovanie"): "instalaterske-naradie-spajkovanie-zvaranie",
    ("rems", "zvaranie-plastovych-trubiek"): "instalaterske-naradie-spajkovanie-zvaranie",
    ("rems", "cistenie-dezinfekcia-konzervovanie-preplach-plnenie"): "instalaterske-naradie-cistenie-inspekcia",
    ("rubi", "bezpecnost-pri-praci"): "ochranne-pomocky",
    ("rubi", "brusenie-a-lestenie"): "rezne-naradie-kotuce-diamantove",
    ("rubi", "diamantovy-program"): "rezne-naradie-kotuce-diamantove",
    ("rubi", "miesanie"): "miesadla",
    ("rubi", "nastroje-na-uchytenie-dlazby-a-povrchovu-upravu"): "stavebne-naradie-murarske-naradie",
    ("rubi", "prislusenstvo-na-cistenie-a-konecnu-upravu"): "stavebne-naradie-potreby-pre-dlazdenie",
    ("rubi", "prislusenstvo-pre-uchytenie-dlazby-a-povrchovu-upravu"): "stavebne-naradie-potreby-pre-dlazdenie",
    ("rubi", "rezacky-dlazby-elektricke"): "rezacky-dlazby",
    ("rubi", "rezacky-dlazby-rucne"): "rezacky-dlazby",
    ("rubi", "slab-system"): "stavebne-naradie-potreby-pre-dlazdenie",
    ("rubi", "vrtanie"): "diamantove-vrtanie",
    ("rubi", "zlaby-vedra-a-nadoby-na-sut"): "stavebne-naradie",
    ("stanley", "meranie-a-znacenie"): "rucne-naradie-meranie",
    ("stanley", "naradie-na-rezanie"): "rucne-naradie-noziky-noze",
    ("stanley", "naradie-pre-mechanikov"): "rucne-naradie-kluce",
    ("stanley", "naradie-stavebne"): "rucne-naradie",
    ("stanley", "naradie-tesarske"): "rucne-naradie-zveraky-zvierky-stahovaky",
    ("stanley", "prislusenstvo"): "rezne-naradie-vrtaky",
    ("stanley", "stanley-fatmax"): "rucne-naradie",
    ("stanley", "sponkovanie-nitovanie-a-lepenie"): "rucne-naradie-nitovanie",
    ("stanley", "systemy-ulozne"): "dielenske-vybavenie-boxy-skrinky",
    ("stanley", "cistice-vysokotlakove"): "vysokotlakove-cistice",
    ("triuso", "bezpecnost-pri-praci"): "ochranne-pomocky",
    ("triuso", "les-zahrada"): "rucne-naradie-znackovanie",
    ("triuso", "meranie-nivelacia"): "rucne-naradie-meranie",
    ("triuso", "naradie-murarske"): "stavebne-naradie-murarske-naradie",
    ("triuso", "naradie-pre-obkladacov"): "stavebne-naradie-potreby-pre-dlazdenie",
    ("triuso", "naradie-pre-sadrokartonove-dosky"): "stavebne-naradie-murarske-naradie",
    ("triuso", "naradie-pre-tesarov-pokryvacov"): "rucne-naradie-kladiva",
    ("triuso", "naradie-rucne"): "rucne-naradie",
    ("triuso", "naradie-stavebne"): "stavebne-naradie",
    ("triuso", "rezanie"): "rucne-naradie-noziky-noze",
    ("triuso", "vrtaky-bity-kotuce-frezy-kefy"): "rezne-naradie",
    ("triuso", "vybavenie-dielne"): "rucne-naradie-zveraky-zvierky-stahovaky",
}

# Name rules that win over the subgroup, for mixed subgroups: (brand or None, needles in the folded name, slug).
NAME_RULES: list[tuple[str | None, tuple[str, ...], str]] = [
    (None, ("elektrocentrala", "trojfazov"), "trojfazove-elektrocentraly"),
    (None, ("elektrocentrala", "400"), "trojfazove-elektrocentraly"),
    ("ntc", ("kotuc", "diamantov"), "diamantove-kotuce"),
    ("atika", ("miesack",), "stavebne-naradie-miesacky"),
    ("atika", ("stiepack",), "ostatna-zahradna-technika"),
    ("battipav", ("rezacka", "dlazby"), "rezacky-dlazby"),
    ("stanley", ("miesadlo",), "miesadla"),
    ("stanley", ("vysavac",), "vysavace"),
    ("gedore", ("momentov",), "rucne-naradie-momentove-kluce"),
]


def place(brand: str, path: list[str], name: str) -> str | None:
    name_slug = fold(name)
    for rule_brand, needles, slug in NAME_RULES:
        if rule_brand in (None, brand) and all(n in name_slug for n in needles):
            return slug
    sub = fold(path[2]) if len(path) > 2 else ""
    # a few products sit in another brand's folder (MANUFACTURER and the path disagree): the folder decides
    return PLACES.get((brand, sub)) or PLACES.get((fold(path[1]) if len(path) > 1 else "", sub))


# ───────────────────────────── weight ─────────────────────────────

NAME_KG = re.compile(r"(?<![\w,.])(\d{1,4}(?:[.,]\d)?)\s?kg\b", re.I)
TEXT_KG = re.compile(r"hmotnos[tť][^\n\d]{0,25}?(\d{1,4}(?:[.,]\d{1,2})?)\s*(?:kg\b|$)", re.I | re.M)


def weight_kg(name: str, text: str, specs: list[dict], net_eur: float) -> float | None:
    """Written weight (name "… 60kg", description "Hmotnosť (Kg) 5,1", spec "Hmotnosť: 12 kg"), else a guess
    from the list price (ceg-config.json)."""
    spec = next((s["value"] for s in specs if s["key"].startswith("hmotnost")), "")
    for found in (NAME_KG.search(name), re.match(r"(\d{1,4}(?:[.,]\d{1,2})?)\s*kg\b", spec, re.I), TEXT_KG.search(text)):
        if found:
            kg = float(found.group(1).replace(",", "."))
            if 0 < kg <= 3000:
                return round(kg, 2)
    return next((float(row["kg"]) for row in CONFIG["weight_guess"] if net_eur <= row["max_net_eur"]), None)


# ───────────────────────────── photos ─────────────────────────────

def save_image(source: str, target: Path) -> bool:
    if target.exists():
        return True
    try:
        img = Image.open(io.BytesIO(download(source.replace("http://", "https://", 1), timeout=40)))
        if img.mode in ("RGBA", "LA", "P"):
            img = img.convert("RGBA")
            white = Image.new("RGB", img.size, "white")
            white.paste(img, mask=img.split()[-1])
            img = white
        else:
            img = img.convert("RGB")
        img.thumbnail((IMAGE_PX, IMAGE_PX), Image.LANCZOS)
        img.save(target, "WEBP", quality=82, method=6)
        return True
    except Exception:  # noqa: BLE001 - a missing photo only drops that photo
        return False


def photos(file_code: str, urls: list[str]) -> list[str]:
    out = []
    for source in urls:
        name = f"{file_code}-{len(out) + 1}.webp"
        if save_image(source, IMAGES / name):
            # a copy retouched by scripts/ceg-white-background.py (black background -> white) replaces the original
            retouched = name.replace(".webp", "-w.webp")
            out.append(f"ceg/{retouched if (IMAGES / retouched).exists() else name}")
    return out


# ───────────────────────────── main ─────────────────────────────

def gross_cents(net_eur: float, markup: int, vat: int) -> int:
    """Selling price incl. markup and VAT, the same rounding as cegGrossCents in src/lib/ceg-feed.ts."""
    return int(int(net_eur * 100 + 0.5) * (100 + markup) * (100 + vat) / 10_000 + 0.5)


def main() -> None:
    dry_run = "--dry-run" in sys.argv
    source = feed_file()
    IMAGES.mkdir(parents=True, exist_ok=True)
    vat, markup = CONFIG["vat_rate"], CONFIG["markup_pct"]
    skip = tuple(fold(p) for p in CONFIG["skip_name_prefixes"])

    picked, seen, file_codes = [], set(), set()
    dropped = Counter()
    unplaced = Counter()
    for _, item in ET.iterparse(source):
        if item.tag != "SHOPITEM":
            continue
        code = (item.findtext("ITEM_ID") or "").strip()
        brand_name = tidy(unescape(item.findtext("MANUFACTURER")))
        brand = fold(brand_name)
        if code and code not in seen and brand in BRANDS:
            seen.add(code)  # every product is in the feed twice
            raw_name = item.findtext("PRODUCTNAME") or ""
            name = product_name(raw_name)
            path = [tidy(p) for p in unescape(item.findtext("CATEGORYTEXT")).split("|")]
            urls = [u.strip() for u in [item.findtext("IMGURL") or ""] + [e.text or "" for e in item.iter("IMGURL_ALTERNATIVE")] if u and u.strip()]
            try:
                net = float(item.findtext("PRICE_VAT") or 0)
            except ValueError:
                net = 0
            category = place(brand, path, name)
            if fold(raw_name).startswith(skip):
                dropped["skipped by name"] += 1
            elif not name or net <= 0:
                dropped["no name or price"] += 1
            elif not urls:
                dropped["no photo in the feed"] += 1
            elif not category:
                unplaced[" | ".join(path[1:])] += 1
            else:
                text, specs = description(item.findtext("DESCRIPTION") or "")
                file_code = fold(code)
                while file_code in file_codes:  # "A B" and "A-B" fold to the same file name
                    file_code += "-x"
                file_codes.add(file_code)
                ean = re.sub(r"\D", "", item.findtext("EAN") or "")
                picked.append({
                    "code": code,
                    "ean": ean or None,
                    "name": name,
                    "brand_slug": brand,
                    "brand_name": brand_name,
                    "category_slug": category,
                    "price_net_eur": net,
                    "weight_kg": weight_kg(name, text, specs, net),
                    "short_description": short_description(text) or name,
                    "description": text or None,
                    "specs": specs,
                    "file_code": file_code,
                    "sources": list(dict.fromkeys(urls))[: CONFIG["max_images"]],
                })
        item.clear()
    if unplaced:
        raise SystemExit("Subgroups without a category (add them to PLACES):\n" + "\n".join(f"  {n:5} {p}" for p, n in unplaced.most_common()))

    if dry_run:
        for product in picked:
            product["images"] = [f"ceg/{product['file_code']}-{i + 1}.webp" for i in range(len(product["sources"]))]
    else:
        with cf.ThreadPoolExecutor(6) as pool:
            for done, (product, images) in enumerate(zip(picked, pool.map(lambda p: photos(p["file_code"], p["sources"]), picked)), 1):
                product["images"] = images
                if done % 250 == 0:
                    print(f"  photos {done}/{len(picked)}")
    products = [p for p in picked if p["images"]]
    dropped["photo not downloadable"] = len(picked) - len(products)
    for p in products:
        del p["sources"], p["file_code"]

    # Brand names as CEG writes them, in a readable case ("RUBI" stays, "MEDVED" -> "Medved").
    brands = {}
    for p in products:
        name = p.pop("brand_name")
        brands.setdefault(p["brand_slug"], name if len(name) <= 4 or name != name.upper() else name.title())
    used = set()
    for p in products:
        slug = p["category_slug"]
        while slug and slug not in used:
            used.add(slug)
            slug = CATEGORIES[slug][1] if slug in CATEGORIES else None
    categories = [{"slug": s, "name": n, "parent_slug": parent} for s, (n, parent) in CATEGORIES.items() if s in used]

    products.sort(key=lambda p: p["code"])
    target = CACHE / "ceg-dry-run.json" if dry_run else OUT
    target.write_text(
        json.dumps(
            {"feed": source.name, "brands": [{"slug": s, "name": n} for s, n in sorted(brands.items())], "categories": categories, "products": products},
            ensure_ascii=False,
            indent=1,
        )
        + "\n",
        encoding="utf-8",
    )
    guessed = sum(1 for p in products if p["weight_kg"] in {float(r["kg"]) for r in CONFIG["weight_guess"]})
    print(f"{len(products)} products, {len(brands)} brands, {len(categories)} categories -> {target.relative_to(ROOT)}")
    print("left out: " + ", ".join(f"{n} {why}" for why, n in dropped.items() if n))
    print(f"weights: about {guessed} guessed from the price, {sum(1 for p in products if p['weight_kg'] is None)} empty (heaviest delivery band)")
    print(f"prices incl. VAT: {gross_cents(min(p['price_net_eur'] for p in products), markup, vat) / 100:.2f} to {gross_cents(max(p['price_net_eur'] for p in products), markup, vat) / 100:.2f} EUR")
    for slug, n in Counter(p["category_slug"] for p in products).most_common():
        print(f"  {n:5} {slug}")


if __name__ == "__main__":
    main()
