// Hand-picked product rows on the home page (seasonal tips). Pure data: the catalog loads the cards
// (getHomeCollections in src/lib/catalog.ts). Products are named by slug, in display order. A product that is
// not listed right now (sold out, archived, brand taken off the assortment) is skipped, which is why each list
// carries a few spares: the home page shows the first 6 available, or 3 when fewer than 6 are left, and hides
// the section when fewer than 3 are.

export interface HomeCollection {
  id: string;
  // short label on the tape above the heading
  label: string;
  title: string;
  lede: string;
  // "see more" link next to the heading
  href: string;
  hrefLabel: string;
  // last day the section is shown (YYYY-MM-DD, inclusive); without it the section stays
  until?: string;
  slugs: string[];
}

// The collection the hero button "Odporúčané produkty" jumps to.
export const RECOMMENDED_ID = "odporucane";

export const HOME_COLLECTIONS: HomeCollection[] = [
  {
    // Permanent section, seasonal content: the winter selection now, swap the slugs and the lede in spring.
    id: RECOMMENDED_ID,
    label: "Odporúčame",
    title: "Odporúčané stroje",
    lede: "Ohrievače, odvlhčovače a elektrocentrály, aby práca na stavbe ani v dielni nestála, keď vonku mrzne. A krížový laser v sete so statívom, ktorý vyjde lacnejšie ako po kusoch.",
    href: "/kategoria/ohrievace-a-odvlhcovace",
    hrefLabel: "Ohrievače a odvlhčovače",
    slugs: [
      "ohrievac-naftovy-s-priamym-spalovanim-master-b-70-ced-20kw-19l-ceg-b70ced",
      "ohrievac-plynovy-master-blp-33-m-18-33kw-ceg-blp33m",
      "ohrievac-elektricky-master-b-3-3-epb-230v-14-5a-ceg-b3-3it",
      // Nivel System set (laser + tripod), built by scripts/nivel-catalog.py from nivel-sets.json
      "nivel-system-cl3g-set-sjjm1ex",
      "odvlhcovac-master-dh-721-p-20l-24h-4-7l-ceg-dh721p",
      "elektrocentrala-jednofazova-ntc-tr-3-3-40kg-ceg-tr-3-3",
      "ohrievac-naftovy-s-nepriamym-spalovanim-master-bv-77-e-20kw-36l-ceg-bv77e",
      // spares
      "ohrievac-elektricky-master-b-9-epb-400v-13a-ceg-b9it",
      "ohrievac-plynovy-master-blp-17-m-10-16kw-ceg-blp17m",
      "odvlhcovac-master-dh-720-20l-24h-5-5l-ceg-dh720p",
    ],
  },
  {
    id: "vianoce",
    label: "Vianoce",
    title: "Darčeky pre zamestnancov a partnerov",
    lede: "Praktické vianočné darčeky pre váš tím aj obchodných partnerov: náradie, ktoré sa naozaj používa. Všetko z tohto výberu je skladom.",
    href: "/kategoria/rucne-naradie-a-dielna",
    hrefLabel: "Ručné náradie a dielňa",
    until: "2026-12-23",
    slugs: [
      "vrtacka-skrutkovac-aku-18v-bl-65nm-2x2ah-bat-kufor-dx1100-do-2026-dx11-2030244",
      "sada-profesionalneho-naradia-festa-crv-s2-122ks-17238-1996145",
      "sada-darcekova-multifunkcna-ct240358-2030140",
      "laser-zeleny-krizovy-26201-1996229",
      "sada-skrutkovacov-bitov-a-minibitov-s2-114ks-18434-1996539",
      "celovka-zaostrovacia-220lm-ct4200-2030012",
      // spares
      "sada-gola-94d-1-4-1-2-1991710",
      "merac-laserovy-distancecheck-1995214",
      "sada-multifunkcna-13-v1-ct980269-2030124",
    ],
  },
];

// 6 cards, or 3 when the selection has shrunk; never a ragged row.
export function fullRows<T>(items: T[]): T[] {
  return items.slice(0, items.length >= 6 ? 6 : items.length >= 3 ? 3 : 0);
}
