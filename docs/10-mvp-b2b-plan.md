# MVP fáza 1: B2B e-shop (plán nasadenia, 2. 12. 2026)

Orientačný termín spustenia: **15. 12. 2026**. Rozhodnutia foundera a používateľa z 2. 12. 2026. Nahrádzajú doterajší sortiment (Makita, Unicon, Gölz) a predaj spotrebiteľom.

## Rozhodnutia

| Téma | Rozhodnutie |
|---|---|
| Zákazníci | **Iba B2B** (právnické osoby / podnikatelia s IČO). Objednávku spotrebiteľa (rezervácia, odstúpenie, `customer_type = 'person'`) **skryť, nie mazať**: neskôr možno objednávky súkromných osôb na pobočke Royal stroje. |
| Minimálna objednávka | **50 € bez DPH** (košík aj server). Pravidlo „produkt od 50 € s DPH“ sa **ruší** (AG `min_price_gross_eur` → 0). |
| Ceny na webe | Hlavná cena **bez DPH**, s DPH menšie pod ňou. V databáze ostávajú ceny s DPH (`money.ts`, pravidlo projektu). |
| Platba | Len karta (Stripe) s **blokovaním sumy**: pri objednávke sa suma zablokuje (`capture_method: manual`), admin potvrdí dostupnosť u dodávateľa a tým peniaze stiahne (`captureHeldPayments` v `src/lib/admin/order-actions.ts` už existuje). Blokácia na karte vydrží ~7 dní: admin musí potvrdiť skôr, inak sa uvoľní. |
| Dodávatelia | **CEG, AG náradie, 3gon (Nivel)**. Makita, Honda, Gölz, Unicon (NTC, Bomag, Honda, Enar, Atlas Copco) **skryť** do fázy 2 (dáta ostávajú, importy tiež). |
| Prednosť | Rovnaký produkt / značka u CEG aj AG → **od CEG** (lepšie ceny). Zoznamy značiek sú disjunktné; navyše pri zhode EAN vyhráva CEG. |
| Cena CEG | Cena z feedu (`PRICE_VAT` je napriek názvu **bez DPH**, cenníková) **× 1,25 × 1,23**. |
| Cena AG | Bez zmeny: feed × 1,25 × 1,23. |
| Cena Nivel | Bez zmeny (3gonshop.sk s DPH). |
| Sklad CEG | Feed zatiaľ sklad nemá; CEG pravdepodobne dodá feed so skladom. Do vtedy `in_stock = null` („na objednávku“), sync doplníme neskôr. |
| Admin | Prehľad **všetkých produktov** s vyhľadávaním; pri každom produkte **dodávateľ + kód u dodávateľa** (CEG `ITEM_ID`, AG `IntKod`, 3gon kód / URL 3gonshop), aby sa dal hneď objednať. Aj v detaile objednávky pri každej položke. |
| Právne texty | Reklamačný poriadok a podmienky prevziať **podľa** webov CEG, AG náradie a 3gon (rovnaké lehoty a postupy). Pozor: doslovné skopírovanie cudzieho textu je autorskoprávne riziko a texty obsahujú ich firmy; agent pripraví vlastné znenie s rovnakými pravidlami a ukáže rozdiely. B2B = Obchodný zákonník, bez odstúpenia spotrebiteľa. |

## Značky (allow-list)

- **3gon:** Nivel System (bez zmeny, 66 produktov).
- **CEG (18):** Atika (**bez lešenia**: 2 položky „LEŠENIE POJAZDNÉ“), Medved, Battipav, Cedima, BGS, Eibenstock, Gebol, Gesipa, Gedore, Gedore RED, Knipex, Lyra, Master, NTC, REMS, Rubi, Stanley, Triuso. Spolu ~4 080 produktov (feed 30. 11.). Otvorené: či k Stanley patria aj „STANLEY - Kompresory“ (168), „STANLEY - Vysávače“ (31) a ST-* (17).
- **AG (11):** Festa, Tona Expert, Caterpillar, GCE, KS Tools, ESAB, Hozelock, Kinex, York, Kowax, GT Line Italy. Bez cenovej hranice 7 731 produktov, **6 191 skladom** (Festa sama 4 928). Otvorené: či „Festa“ zahŕňa aj FESTA AQUATIC a FESTA WESTBERG.
- Všetko ostatné skryť. Namiesto deny listu `HIDDEN_BRANDS` zaviesť **allow-list dodávateľ → značky** (jeden súbor v `supabase/seed-data/`, napr. `shop-assortment.json`), filtrovať podľa dvojice (dodávateľ, značka). NTC je potom viditeľné len od CEG, nie od Unicon.

## Technické riziká (riešiť ako prvé)

1. **Veľkosť katalógu:** ~10 300 viditeľných produktov (dnes 2 400). `getAllProducts()` drží celý katalóg v jednej položke `use cache` (~3 MB pri 2 400 → odhad 12 až 15 MB) a build pri 2 515 prerenderovaných stránkach vyčerpal pamäť (26. 11.). Výpisy, filtre, počty v kategóriách a vyhľadávanie treba presunúť do databázy (stránkovanie a filtre v SQL, prípadne view / RPC), nie filtrovať v JS nad celým katalógom. Najväčšia položka práce.
2. **Úložisko fotiek:** ~10 000 nových fotiek. Supabase Free má 1 GB Storage; overiť obsadenosť a zvážiť Pro, alebo fotky CEG nesťahovať a načítať priamo z `ceg.offeris.com` (verejné, cez `next/image` `remotePatterns`), ak to CEG dovolí.
3. **Čas importu:** stiahnutie ~10 000 fotiek trvá; importy spúšťať na pozadí a idempotentne (ako AG).

## Kroky (poradie pre ďalšie session)

1. **Katalóg do databázy** (riziko 1): stránkovaný výpis a filtre v SQL, `generateStaticParams` ostáva len pre odporúčané produkty. Overiť lokálne s ~10 000 produktmi (AG bez hranice stačí) a `next build` proti hosted.
2. **Allow-list sortimentu** (dodávateľ → značky), skrytie Makita / Unicon / Gölz, AG bez cenovej hranice, re-import AG s 11 značkami.
3. **CEG import:** `scripts/ceg-catalog.py` (feed → `ceg.json`, deduplikácia `ITEM_ID`, HTML entity v popise, fotky, mapovanie kategórií podľa značky + podskupiny ako `NAME_RULES` pri AG, vylúčiť Atika lešenie) → `scripts/import-ceg.ts` (`products.sku` = `ITEM_ID`, `in_stock = null`, cena feed × 1,25 × 1,23, archivuje zmiznuté). Zhoda EAN s AG → AG produkt skryť. Feed URL od CEG (ak bude) len v `.env.local` + Vercel.
4. **Admin: produkty:** nová sekcia `/admin/produkty` (vyhľadávanie podľa názvu, kódu, EAN; stĺpce dodávateľ, kód u dodávateľa, cena, sklad, viditeľnosť) + dodávateľ a kód pri položkách v detaile objednávky.
5. **B2B checkout:** skryť voľbu fyzickej osoby (povinné firma, IČO, DIČ / IČ DPH), minimálna objednávka 50 € bez DPH, Stripe `capture_method: manual` + overiť zachytenie pri potvrdení, ceny bez DPH ako hlavné (karta, detail, košík).
6. **Texty:** hero a USP pre B2B (dnes „Prémiové stroje“, „každý stroj odskúšame“, test pred odoslaním neplatí pre náradie), doprava, kategórie bez Makity/strojov.
7. **Právne stránky:** prečítať reklamačné poriadky a VOP na weboch CEG, AG náradie, 3gonshop; navrhnúť B2B VOP + reklamačný poriadok, skryť / upraviť odstúpenie, `LEGAL_VERSION`.
8. **Pred spustením:** Vercel Pro (DPA), doména `shop.royalstroje.sk` + `ADMIN_HOST`, Stripe live kľúče + webhook, `CRON_SECRET` + `AG_PRICE_FEED_URL` vo Verceli (denný sync AG), Resend e-maily (shop@royalstroje.sk), reset `document_counters`, `is_demo = false`, odstrániť `noindex`.

## Otvorené otázky

- CEG: náš rabat (portál Offeris), sklad / feed so skladom, URL feedu, súhlas s fotkami a textami, dodacia lehota, EPR.
- Stanley varianty v CEG, Festa varianty v AG (pozri vyššie).
- Doprava pre B2B (dnes hmotnostné pásma 9,90 / 49 / 89 / 149 €).
